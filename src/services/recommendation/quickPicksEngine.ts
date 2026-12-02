import type { Track } from '../../store/useAudioStore';
import {
  cleanArtistName,
  fetchYouTubeUpNextRadio,
  searchYouTubeMusicWithArtist,
} from '../youtubeMusicService';
import { getUniversalArtistAvatar, getUniversalStudioArtwork } from '../../utils/artworkHelper';
import { learnAdjacentArtists } from './tasteLearningEngine';
import type { HomeMoodFilter, UnifiedTasteVector } from './types';

const QUICK_PICKS_TARGET_COUNT = 9; // 3 lists x 3 songs = 9 picks
const QUICK_PICKS_CACHE_TTL_MS = 12 * 60 * 1000;

interface QuickPicksCacheEntry {
  tracks: Track[];
  seedVideoId: string;
  generatedAt: number;
}

const quickPicksCache = new Map<string, QuickPicksCacheEntry>();
const inFlightQuickPicks = new Map<string, Promise<Track[]>>();

function normalizePickTrack(t: Track): Track {
  return {
    ...t,
    thumbnail: getUniversalStudioArtwork(t.thumbnail, t.title, t.artist, t.videoId),
    artistAvatar: t.artistAvatar || getUniversalArtistAvatar(null, t.artist),
  };
}

function buildCompositeKey(
  scopeKey: string,
  seedVideoId: string,
  mood: HomeMoodFilter,
  nonce: number
): string {
  return `${scopeKey}::${seedVideoId || 'none'}::${mood}::${nonce % 4}`;
}

/**
 * Generates an exact 9-track (3 lists x 3 tracks) Quick Picks selection tightly tuned to:
 * - The active playing track OR currently swiped Hero CoverFlow card (`seedTrack`)
 * - User's decayed Deep Taste Vector & Horizon adjacent artists
 * - Explicit refresh rotation (`refreshNonce`)
 */
export async function generateReactiveQuickPicks(params: {
  seedTrack?: Track | null;
  taste: UnifiedTasteVector;
  mood?: HomeMoodFilter;
  fallbackPool?: Track[];
  refreshNonce?: number;
  forceRefresh?: boolean;
}): Promise<Track[]> {
  const {
    seedTrack,
    taste,
    mood = 'all',
    fallbackPool = [],
    refreshNonce = 0,
    forceRefresh = false,
  } = params;

  const effectiveSeedId = seedTrack?.videoId || taste.seedVideoIds[0] || '';
  const cacheKey = buildCompositeKey(taste.scopeKey, effectiveSeedId, mood, refreshNonce);

  if (!forceRefresh) {
    const cached = quickPicksCache.get(cacheKey);
    if (
      cached &&
      cached.tracks.length === QUICK_PICKS_TARGET_COUNT &&
      Date.now() - cached.generatedAt < QUICK_PICKS_CACHE_TTL_MS
    ) {
      return cached.tracks;
    }
  }

  const activeInFlight = inFlightQuickPicks.get(cacheKey);
  if (activeInFlight) {
    return activeInFlight;
  }

  const runPromise = (async (): Promise<Track[]> => {
    const candidates: Track[] = [];
    const seen = new Set<string>();
    if (seedTrack?.videoId) {
      seen.add(seedTrack.videoId);
    }

    const pushUnique = (list: Track[]) => {
      for (const item of list) {
        if (
          !item?.videoId ||
          seen.has(item.videoId) ||
          taste.excludedVideoIds.has(item.videoId)
        ) {
          continue;
        }
        seen.add(item.videoId);
        candidates.push(normalizePickTrack(item));
      }
    };

    try {
      const seedArtist = seedTrack?.artist ? cleanArtistName(seedTrack.artist) : '';
      const moodSuffix =
        mood === 'chill'
          ? 'chill acoustic'
          : mood === 'workout'
            ? 'energy workout'
            : mood === 'energize'
              ? 'upbeat mix'
              : mood === 'discover'
                ? 'similar artists'
                : 'mix';

      const secondaryQuery =
        forceRefresh && seedArtist && seedArtist !== 'Artist'
          ? `${seedArtist} ${moodSuffix}`
          : taste.horizonArtists.length > 0 && (forceRefresh || mood === 'discover')
            ? `${taste.horizonArtists[refreshNonce % taste.horizonArtists.length]} ${moodSuffix}`
            : seedArtist && seedArtist !== 'Artist'
              ? `${seedArtist} radio`
              : '';

      const [upNext, extraSearch] = await Promise.all([
        effectiveSeedId
          ? fetchYouTubeUpNextRadio(effectiveSeedId, 18).catch(() => [] as Track[])
          : Promise.resolve([] as Track[]),
        secondaryQuery
          ? searchYouTubeMusicWithArtist(secondaryQuery).catch(() => ({
              artist: null,
              tracks: [] as Track[],
            }))
          : Promise.resolve({ artist: null, tracks: [] as Track[] }),
      ]);

      pushUnique(upNext);
      pushUnique(extraSearch.tracks || []);

      if (upNext.length > 0) {
        learnAdjacentArtists(
          taste.scopeKey === 'guest' ? null : taste.scopeKey,
          seedArtist ? [seedArtist] : taste.topArtists.slice(0, 3),
          upNext
        ).catch(() => {});
      }
    } catch {
      // Non-fatal; fallback pool fills cleanly
    }

    // Pad safely from fallbackPool / familiarPool so we always target 9 diverse picks
    pushUnique(fallbackPool);
    pushUnique(taste.familiarPool);

    // Score candidates with affinity boost + controlled refresh variance
    const seedArtistLower = seedTrack?.artist
      ? cleanArtistName(seedTrack.artist).toLowerCase()
      : '';

    const scored = candidates.map((track, originalIdx) => {
      const artKey = cleanArtistName(track.artist || '').toLowerCase();
      const affinity = taste.artistWeights[artKey] || 0;
      const proximityBoost = Math.max(0, 4.5 - originalIdx * 0.25);
      const varietyBonus = artKey && artKey !== seedArtistLower ? 1.8 : 0.4;
      const jitter = Math.random() * (forceRefresh ? 4.8 : 2.6);
      return {
        track,
        artKey,
        score: proximityBoost + Math.min(8, affinity * 0.9) + varietyBonus + jitter,
      };
    });

    scored.sort((a, b) => b.score - a.score);

    // Interleave artists cleanly so the 3x3 lists never cluster identical artists back-to-back
    const picked: Track[] = [];
    const remaining = [...scored];
    let lastArtist = '';

    while (remaining.length > 0 && picked.length < QUICK_PICKS_TARGET_COUNT) {
      let pickIdx = remaining.findIndex((c) => c.artKey !== lastArtist);
      if (pickIdx === -1) pickIdx = 0;
      const [chosen] = remaining.splice(pickIdx, 1);
      picked.push(chosen.track);
      lastArtist = chosen.artKey;
    }

    const result = picked.slice(0, QUICK_PICKS_TARGET_COUNT);
    if (result.length > 0) {
      quickPicksCache.set(cacheKey, {
        tracks: result,
        seedVideoId: effectiveSeedId,
        generatedAt: Date.now(),
      });
    }
    return result;
  })();

  inFlightQuickPicks.set(cacheKey, runPromise);
  try {
    return await runPromise;
  } finally {
    inFlightQuickPicks.delete(cacheKey);
  }
}

export function getCachedReactiveQuickPicksSync(
  scopeKey: string,
  seedVideoId?: string,
  mood: HomeMoodFilter = 'all',
  refreshNonce: number = 0
): Track[] | null {
  if (!seedVideoId) return null;
  const key = buildCompositeKey(scopeKey, seedVideoId, mood, refreshNonce);
  const entry = quickPicksCache.get(key);
  if (!entry || Date.now() - entry.generatedAt >= QUICK_PICKS_CACHE_TTL_MS) {
    return null;
  }
  return entry.tracks;
}

export function clearQuickPicksCache(): void {
  quickPicksCache.clear();
  inFlightQuickPicks.clear();
}

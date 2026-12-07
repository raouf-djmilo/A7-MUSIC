import type { Track } from '../../store/useAudioStore';
import { getNativeMediaEngine } from '../../../modules/a7-media-engine/src';
import {
  cleanArtistName,
  fetchYouTubeUpNextRadio,
  searchYouTubeMusicWithArtist,
} from '../youtubeMusicService';
import { getUniversalArtistAvatar, getUniversalStudioArtwork } from '../../utils/artworkHelper';
import { getRegionProfile, getRegionSeedQueries } from '../regionService';
import { incrementHorizonCursor, learnAdjacentArtists } from './tasteLearningEngine';
import type { HomeRecommendationBatch, UnifiedTasteVector } from './types';
import {
  getHomeFeedCache,
  getInFlightHomeFetch,
  isHomeBatchFresh,
  saveHomeFeedCache,
  setInFlightHomeFetch,
} from './homeFeedCache';

interface ScoredCandidate {
  track: Track;
  artistKey: string;
  score: number;
}

const DEFAULT_FALLBACK_QUERIES = [
  'Global Top Music Hits Official 2026',
  'Top Pop & Electronic Official Mix',
  'Trending Acoustic & Chill Music',
];

function pickRandom<T>(arr: T[]): T | undefined {
  if (!arr || arr.length === 0) return undefined;
  return arr[Math.floor(Math.random() * arr.length)];
}

function deterministicScoreOffset(videoId: string, cursor: number): number {
  const input = `${videoId}::${cursor}`;
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 1000) / 1000;
}

/**
 * Picks a weighted-random distinct slice so reloads feel fresh while respecting user affinity.
 */
function sampleWeightedArtists(artists: string[], count: number): string[] {
  if (artists.length <= count) return [...artists];
  const pool = artists.slice(0, Math.min(artists.length, 12));
  const picked: string[] = [];
  const used = new Set<string>();

  while (picked.length < count && used.size < pool.length) {
    // Bias toward earlier (higher-ranked) items without locking to #1/#2 forever
    const biasIdx = Math.floor(Math.pow(Math.random(), 1.45) * pool.length);
    const candidate = pool[biasIdx];
    if (candidate && !used.has(candidate.toLowerCase())) {
      used.add(candidate.toLowerCase());
      picked.push(candidate);
    }
  }
  return picked;
}

/**
 * Normalizes, deduplicates, scores, injects familiar anchors, and interleaves artists
 * so consecutive Home cards feel fluid like YouTube Music Supermix / Radio.
 */
export function rankAndBlendHomeTracks(
  discovered: Track[],
  taste: UnifiedTasteVector,
  activeTrack?: Track | null,
  limit: number = 24
): Track[] {
  const seenIds = new Set<string>();
  const finalPrefix: Track[] = [];

  if (activeTrack?.videoId) {
    seenIds.add(activeTrack.videoId);
    finalPrefix.push(activeTrack);
  }

  const normalizeTrack = (t: Track): Track => ({
    ...t,
    thumbnail: getUniversalStudioArtwork(t.thumbnail, t.title, t.artist, t.videoId),
    artistAvatar: t.artistAvatar || getUniversalArtistAvatar(null, t.artist),
  });

  // Include ~20% familiar anchors from YouTube Likes / App Likes (Google or Guest) so Home feels personal
  const familiarAnchors = [...taste.familiarPool]
    .filter((t) => t?.videoId && !seenIds.has(t.videoId) && !taste.excludedVideoIds.has(t.videoId))
    .sort(
      (a, b) =>
        deterministicScoreOffset(b.videoId, taste.horizonCursor) -
        deterministicScoreOffset(a.videoId, taste.horizonCursor)
    )
    .slice(0, taste.mode === 'google_youtube' ? 4 : 2);

  const combinedCandidates: Array<{ track: Track; baseBoost: number }> = [];

  for (const t of discovered) {
    if (!t?.videoId || seenIds.has(t.videoId) || taste.excludedVideoIds.has(t.videoId)) continue;
    seenIds.add(t.videoId);
    combinedCandidates.push({ track: normalizeTrack(t), baseBoost: 1.5 });
  }

  for (const f of familiarAnchors) {
    if (!f?.videoId || seenIds.has(f.videoId)) continue;
    seenIds.add(f.videoId);
    combinedCandidates.push({ track: normalizeTrack(f), baseBoost: 2.8 });
  }

  const scored: ScoredCandidate[] = combinedCandidates.map(({ track, baseBoost }) => {
    const artistKey = (cleanArtistName(track.artist || '') || 'artist').toLowerCase();
    const affinityWeight = taste.artistWeights[artistKey] || 0;
    const deterministicSpread = deterministicScoreOffset(track.videoId, taste.horizonCursor) * 2.8;
    return {
      track,
      artistKey,
      score: baseBoost + Math.min(10, affinityWeight * 1.35) + deterministicSpread,
    };
  });

  scored.sort((a, b) => b.score - a.score);

  const interleaved: Track[] = [];
  const remaining = [...scored];
  let lastArtist = activeTrack?.artist ? cleanArtistName(activeTrack.artist).toLowerCase() : '';

  while (remaining.length > 0 && finalPrefix.length + interleaved.length < limit) {
    let pickIdx = remaining.findIndex((item) => item.artistKey !== lastArtist);
    if (pickIdx === -1) pickIdx = 0;
    const [picked] = remaining.splice(pickIdx, 1);
    interleaved.push(picked.track);
    lastArtist = picked.artistKey;
  }

  return [...finalPrefix, ...interleaved];
}

function normalizeBlendTrack(t: Track): Track {
  return {
    ...t,
    thumbnail: getUniversalStudioArtwork(t.thumbnail, t.title, t.artist, t.videoId),
    artistAvatar: t.artistAvatar || getUniversalArtistAvatar(null, t.artist),
  };
}

export async function rankAndBlendHomeTracksAsync(
  discovered: Track[],
  taste: UnifiedTasteVector,
  activeTrack?: Track | null,
  limit: number = 24
): Promise<Track[]> {
  const rust = getNativeMediaEngine();
  if (!rust?.rankHomeTracksJson) {
    return rankAndBlendHomeTracks(discovered, taste, activeTrack, limit);
  }

  try {
    const discoveredNorm = discovered
      .filter((t) => Boolean(t?.videoId))
      .map(normalizeBlendTrack);
    const familiarNorm = taste.familiarPool
      .filter((t) => Boolean(t?.videoId))
      .map(normalizeBlendTrack);
    const activeNorm = activeTrack?.videoId ? normalizeBlendTrack(activeTrack) : null;

    const rawOut = await rust.rankHomeTracksJson(
      JSON.stringify({
        discovered: discoveredNorm,
        familiar: familiarNorm,
        excludedIds: Array.from(taste.excludedVideoIds),
        artistWeights: taste.artistWeights,
        activeTrack: activeNorm,
        horizonCursor: taste.horizonCursor,
        limit,
        familiarQuota: taste.mode === 'google_youtube' ? 4 : 2,
      })
    );
    const parsed = JSON.parse(rawOut) as Track[];
    if (Array.isArray(parsed)) {
      return parsed;
    }
  } catch {
    // Fallback to JS ranking
  }

  return rankAndBlendHomeTracks(discovered, taste, activeTrack, limit);
}

/**
 * Generates a quota-safe, dual-mode Home Tab recommendation batch:
 * - Respects cached TTL unless `forceRefresh` is requested
 * - Deduplicates concurrent network calls
 * - Limits remote requests per refresh to prevent API bursts across concurrent users
 */
export async function generateHomeRecommendationBatch(
  taste: UnifiedTasteVector,
  options?: { activeTrack?: Track | null; forceRefresh?: boolean; skipHorizonIncrement?: boolean }
): Promise<HomeRecommendationBatch> {
  const existingInFlight = getInFlightHomeFetch(taste.scopeKey);
  if (existingInFlight) {
    const awaited = await existingInFlight;
    if (awaited) return awaited;
  }

  if (!options?.forceRefresh) {
    const cached = await getHomeFeedCache(taste.scopeKey);
    if (isHomeBatchFresh(cached)) {
      return cached!;
    }
  }

  const runPromise = (async (): Promise<HomeRecommendationBatch> => {
    if (options?.forceRefresh && !options?.skipHorizonIncrement) {
      incrementHorizonCursor(taste.scopeKey === 'guest' ? null : taste.scopeKey).catch(() => {});
    }

    // Rotate up to 2 Up-Next seed videos (YouTube Music Graph) + rotated exploit/explore queries
    const rotatedSeeds = [...taste.seedVideoIds]
      .sort(() => Math.random() - 0.5)
      .slice(0, 2);

    const queries: string[] = [];
    if (taste.topArtists.length > 0) {
      const pickedCore = sampleWeightedArtists(taste.topArtists, 1)[0];
      if (pickedCore) queries.push(`${pickedCore} official music`);
    }

    // Horizon expansion slot: explore an adjacent learned artist or recent search before falling back
    if (taste.horizonArtists.length > 0) {
      const horizonIdx = taste.horizonCursor % taste.horizonArtists.length;
      const horizonPick = taste.horizonArtists[horizonIdx];
      if (horizonPick) queries.push(`${horizonPick} official music`);
    } else if (taste.topArtists.length > 1) {
      const pickedSecond = sampleWeightedArtists(taste.topArtists.slice(1), 1)[0];
      if (pickedSecond) queries.push(`${pickedSecond} top songs`);
    } else if (taste.recentQueries.length > 0) {
      queries.push(taste.recentQueries[0]);
    }

    if (queries.length < 2) {
      const region = await getRegionProfile().catch(() => null);
      const regionSeeds = region ? getRegionSeedQueries(region) : null;
      const pool = regionSeeds?.trending?.length
        ? regionSeeds.trending
        : regionSeeds?.stations?.length
          ? regionSeeds.stations
          : DEFAULT_FALLBACK_QUERIES;
      const pickedRegionQuery = pickRandom(pool) || DEFAULT_FALLBACK_QUERIES[0];
      queries.push(pickedRegionQuery);
      if (queries.length < 2) {
        queries.push(pickRandom(DEFAULT_FALLBACK_QUERIES) || DEFAULT_FALLBACK_QUERIES[1]);
      }
    }

    const dedupQueries = Array.from(new Set(queries.filter(Boolean))).slice(0, 2);

    // Execute up to 2 Up-Next calls + 2 search calls (4 lightweight calls max)
    const [upNextResults, searchResults] = await Promise.all([
      Promise.all(
        rotatedSeeds.map((vid) => fetchYouTubeUpNextRadio(vid, 14).catch(() => [] as Track[]))
      ),
      Promise.all(
        dedupQueries.map((q) =>
          searchYouTubeMusicWithArtist(q).catch(() => ({ artist: null, tracks: [] as Track[] }))
        )
      ),
    ]);

    const discoveredPool: Track[] = [];
    for (const batch of upNextResults) {
      discoveredPool.push(...batch);
    }
    for (const res of searchResults) {
      discoveredPool.push(...(res?.tracks || []));
    }

    // Feed real newly discovered related artists back into the self-learning adjacent graph
    if (discoveredPool.length > 0) {
      learnAdjacentArtists(
        taste.scopeKey === 'guest' ? null : taste.scopeKey,
        taste.topArtists.slice(0, 6),
        discoveredPool
      ).catch(() => {});
    }

    const tracks = await rankAndBlendHomeTracksAsync(
      discoveredPool,
      taste,
      options?.activeTrack,
      24
    );

    const seedLabel =
      taste.mode === 'google_youtube' && taste.topArtists[0]
        ? `${taste.topArtists[0]} Radio`
        : taste.topArtists[0]
          ? `${taste.topArtists[0]} Mix`
          : 'Discovery Radio';

    const batch: HomeRecommendationBatch = {
      mode: taste.mode,
      scopeKey: taste.scopeKey,
      tracks,
      generatedAt: Date.now(),
      seedLabel,
    };

    if (tracks.length > 0) {
      await saveHomeFeedCache(batch);
    }

    return batch;
  })();

  setInFlightHomeFetch(taste.scopeKey, runPromise);
  try {
    return await runPromise;
  } finally {
    setInFlightHomeFetch(taste.scopeKey, null);
  }
}

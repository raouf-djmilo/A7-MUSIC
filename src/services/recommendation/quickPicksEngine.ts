import AsyncStorage from '@react-native-async-storage/async-storage';
import { getNativeMediaEngine } from '../../../modules/a7-media-engine/src';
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
const QUICK_PICKS_CACHE_TTL_MS = 18 * 60 * 1000;
const QUICK_PICKS_POOL_MAX = 64;
const RECENT_SHOWN_WINDOW = 27; // 3 full rotations before repeating a pick
const NETWORK_REFILL_COOLDOWN_MS = 45 * 1000;
const POOL_STORAGE_PREFIX = '@a7_qp_pool_v2_';

const MOOD_KEYWORDS: Record<HomeMoodFilter, RegExp | null> = {
  all: null,
  chill: /\b(chill|acoustic|lofi|lo-fi|unplugged|piano|slow|night|ambient)\b/i,
  workout: /\b(workout|phonk|gym|running|cardio|trap|bass|hard|drill|energy)\b/i,
  energize: /\b(dance|pop|upbeat|club|party|electronic|house|afro|hits)\b/i,
  discover: /\b(remix|session|live|indie|new|emerging|feat)\b/i,
};

interface QuickPicksCacheEntry {
  tracks: Track[];
  seedVideoId: string;
  generatedAt: number;
}

interface QuickPicksPoolState {
  candidates: Track[];
  recentShownIds: string[];
  epoch: number;
  lastNetworkRefillAt: number;
  updatedAt: number;
}

const quickPicksCache = new Map<string, QuickPicksCacheEntry>();
const poolStates = new Map<string, QuickPicksPoolState>();
const inFlightQuickPicks = new Map<string, Promise<Track[]>>();
const inFlightRefills = new Map<string, Promise<void>>();
const poolPersistTimers = new Map<string, ReturnType<typeof setTimeout>>();

function hashDeterministic(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % 10000;
}

function normalizePickTrack(t: Track): Track {
  return {
    ...t,
    thumbnail: getUniversalStudioArtwork(t.thumbnail, t.title, t.artist, t.videoId),
    artistAvatar: t.artistAvatar || getUniversalArtistAvatar(null, t.artist),
  };
}

function getPoolKey(scopeKey: string, mood: HomeMoodFilter): string {
  return `${scopeKey || 'guest'}::${mood || 'all'}`;
}

function getOrCreatePoolState(poolKey: string): QuickPicksPoolState {
  const existing = poolStates.get(poolKey);
  if (existing) return existing;
  const fresh: QuickPicksPoolState = {
    candidates: [],
    recentShownIds: [],
    epoch: 0,
    lastNetworkRefillAt: 0,
    updatedAt: 0,
  };
  poolStates.set(poolKey, fresh);
  return fresh;
}

function applyRecentShown(
  poolState: QuickPicksPoolState,
  result: Track[],
  epoch: number,
  recordShown: boolean
): void {
  if (!recordShown || result.length === 0) return;
  const chosenIds = result.map((t) => t.videoId).filter(Boolean);
  poolState.recentShownIds = [
    ...poolState.recentShownIds.filter((id) => !chosenIds.includes(id)),
    ...chosenIds,
  ].slice(-RECENT_SHOWN_WINDOW);
  poolState.epoch = epoch;
}

function firePrewarmHomeCovers(tracks: Track[]): void {
  const rust = getNativeMediaEngine();
  if (!rust?.prewarmHomeCovers || tracks.length === 0) return;
  const seeds = tracks.slice(0, 12).map((t) => ({
    videoId: t.videoId,
    thumbnailUrl: t.thumbnail || '',
    title: t.title || '',
    artist: t.artist || '',
  }));
  rust.prewarmHomeCovers(JSON.stringify(seeds)).catch(() => 0);
}

function schedulePoolPersist(poolKey: string): void {
  const prev = poolPersistTimers.get(poolKey);
  if (prev) clearTimeout(prev);

  const timer = setTimeout(() => {
    poolPersistTimers.delete(poolKey);
    const state = poolStates.get(poolKey);
    if (!state || state.candidates.length === 0) return;
    const compact = {
      candidates: state.candidates.slice(0, QUICK_PICKS_POOL_MAX),
      recentShownIds: state.recentShownIds.slice(-RECENT_SHOWN_WINDOW),
      epoch: state.epoch,
      updatedAt: Date.now(),
    };
    const json = JSON.stringify(compact);
    const rust = getNativeMediaEngine();
    if (rust?.saveHomeCache) {
      const scopeKey = poolKey.split('::')[0] || 'guest';
      rust
        .saveHomeCache(`qp_pool::${poolKey}`, scopeKey, 'quick_picks_pool', json, compact.updatedAt)
        .then((ok) => {
          if (!ok) {
            AsyncStorage.setItem(`${POOL_STORAGE_PREFIX}${poolKey}`, json).catch(() => {});
          }
        })
        .catch(() => {
          AsyncStorage.setItem(`${POOL_STORAGE_PREFIX}${poolKey}`, json).catch(() => {});
        });
      return;
    }
    AsyncStorage.setItem(`${POOL_STORAGE_PREFIX}${poolKey}`, json).catch(() => {});
  }, 450);

  poolPersistTimers.set(poolKey, timer);
}

async function hydratePoolFromStorage(poolKey: string): Promise<void> {
  const state = getOrCreatePoolState(poolKey);
  if (state.candidates.length > 0) return;

  const applyParsed = (parsed: any): boolean => {
    if (Array.isArray(parsed?.candidates) && parsed.candidates.length > 0) {
      mergeCandidatesIntoPool(state, parsed.candidates);
      if (Array.isArray(parsed.recentShownIds)) {
        state.recentShownIds = parsed.recentShownIds.slice(-RECENT_SHOWN_WINDOW);
      }
      if (typeof parsed.epoch === 'number') {
        state.epoch = parsed.epoch;
      }
      return true;
    }
    return false;
  };

  const rust = getNativeMediaEngine();
  if (rust?.getHomeCache) {
    try {
      const row = await rust.getHomeCache(`qp_pool::${poolKey}`);
      if (row?.payloadJson && applyParsed(JSON.parse(row.payloadJson))) {
        return;
      }
    } catch {
      // Fall through to legacy migration
    }
  }

  try {
    const legacyKey = `${POOL_STORAGE_PREFIX}${poolKey}`;
    const raw = await AsyncStorage.getItem(legacyKey);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (applyParsed(parsed) && rust?.saveHomeCache) {
      const scopeKey = poolKey.split('::')[0] || 'guest';
      rust
        .saveHomeCache(`qp_pool::${poolKey}`, scopeKey, 'quick_picks_pool', raw, Date.now())
        .then((saved) => {
          if (saved) AsyncStorage.removeItem(legacyKey).catch(() => {});
        })
        .catch(() => {});
    }
  } catch {
    // Non-fatal
  }
}

function mergeCandidatesIntoPool(state: QuickPicksPoolState, incoming: Track[]): void {
  if (!Array.isArray(incoming) || incoming.length === 0) return;
  const byId = new Map<string, Track>();
  for (const t of state.candidates) {
    if (t?.videoId && !byId.has(t.videoId)) {
      byId.set(t.videoId, t);
    }
  }
  for (const t of incoming) {
    if (t?.videoId && !byId.has(t.videoId)) {
      byId.set(t.videoId, normalizePickTrack(t));
    }
  }
  state.candidates = Array.from(byId.values()).slice(0, QUICK_PICKS_POOL_MAX);
  state.updatedAt = Date.now();
}

export function seedQuickPicksPool(
  scopeKey: string,
  mood: HomeMoodFilter = 'all',
  tracks: Track[]
): void {
  if (!Array.isArray(tracks) || tracks.length === 0) return;
  const poolKey = getPoolKey(scopeKey, mood);
  const state = getOrCreatePoolState(poolKey);
  const beforeLen = state.candidates.length;
  mergeCandidatesIntoPool(state, tracks);
  if (state.candidates.length !== beforeLen) {
    schedulePoolPersist(poolKey);
  }
}

function buildCompositeKey(
  scopeKey: string,
  seedVideoId: string,
  mood: HomeMoodFilter,
  epoch: number
): string {
  return `${scopeKey}::${seedVideoId || 'none'}::${mood}::e${epoch % 12}`;
}

function scoreAndSelectNine(params: {
  poolState: QuickPicksPoolState;
  extraCandidates: Track[];
  seedTrack?: Track | null;
  taste: UnifiedTasteVector;
  mood: HomeMoodFilter;
  epoch: number;
  recordShown: boolean;
}): Track[] {
  const { poolState, extraCandidates, seedTrack, taste, mood, epoch, recordShown } = params;

  const candidateMap = new Map<string, Track>();
  const addCandidate = (t?: Track | null) => {
    if (!t?.videoId || t.videoId === seedTrack?.videoId || taste.excludedVideoIds.has(t.videoId)) {
      return;
    }
    if (!candidateMap.has(t.videoId)) {
      candidateMap.set(t.videoId, normalizePickTrack(t));
    }
  };

  poolState.candidates.forEach(addCandidate);
  extraCandidates.forEach(addCandidate);
  taste.familiarPool.forEach(addCandidate);

  const allCandidates = Array.from(candidateMap.values());
  if (allCandidates.length === 0) return [];

  const recentSet = new Set(poolState.recentShownIds);
  const horizonSet = new Set(
    taste.horizonArtists.map((a) => cleanArtistName(a).toLowerCase()).filter(Boolean)
  );
  const seedArtistLower = seedTrack?.artist
    ? cleanArtistName(seedTrack.artist).toLowerCase()
    : '';
  const moodRegex = MOOD_KEYWORDS[mood];

  const scored = allCandidates.map((track, idx) => {
    const artKey = cleanArtistName(track.artist || '').toLowerCase();
    const affinity = taste.artistWeights[artKey] || 0;
    const affinityBoost = Math.min(7.5, affinity * 0.82);
    const horizonBonus = artKey && horizonSet.has(artKey) ? 2.1 : 0;
    const diversityBonus = artKey && artKey !== seedArtistLower ? 1.5 : 0.3;
    const moodBonus =
      moodRegex && moodRegex.test(`${track.title || ''} ${track.artist || ''}`) ? 1.8 : 0;
    const orderHint = Math.max(0, 2.2 - idx * 0.06);
    const cooldownPenalty = recentSet.has(track.videoId) ? -14.0 : 0;

    // Deterministic epoch spread: stable across re-renders, rotates smoothly on refresh
    const hashVal = hashDeterministic(`${track.videoId}::${mood}::${epoch}`);
    const deterministicSpread = (hashVal / 10000) * 2.4;

    return {
      track,
      artKey: artKey || `artist-${idx}`,
      score:
        affinityBoost +
        horizonBonus +
        diversityBonus +
        moodBonus +
        orderHint +
        deterministicSpread +
        cooldownPenalty,
    };
  });

  scored.sort((a, b) => b.score - a.score);

  // Select 9 tracks with strict artist cap (max 2 per artist) & non-adjacent interleaving
  const picked: Track[] = [];
  const remaining = [...scored];
  const artistCounts = new Map<string, number>();
  let lastArtist = '';

  while (remaining.length > 0 && picked.length < QUICK_PICKS_TARGET_COUNT) {
    let pickIdx = remaining.findIndex(
      (c) => c.artKey !== lastArtist && (artistCounts.get(c.artKey) || 0) < 2
    );
    if (pickIdx === -1) {
      pickIdx = remaining.findIndex((c) => c.artKey !== lastArtist);
    }
    if (pickIdx === -1) {
      pickIdx = 0;
    }

    const [chosen] = remaining.splice(pickIdx, 1);
    picked.push(chosen.track);
    artistCounts.set(chosen.artKey, (artistCounts.get(chosen.artKey) || 0) + 1);
    lastArtist = chosen.artKey;
  }

  const result = picked.slice(0, QUICK_PICKS_TARGET_COUNT);
  applyRecentShown(poolState, result, epoch, recordShown);
  return result;
}

async function scoreAndSelectNineAsync(params: {
  poolState: QuickPicksPoolState;
  extraCandidates: Track[];
  seedTrack?: Track | null;
  taste: UnifiedTasteVector;
  mood: HomeMoodFilter;
  epoch: number;
  recordShown: boolean;
}): Promise<Track[]> {
  const { poolState, extraCandidates, seedTrack, taste, mood, epoch, recordShown } = params;
  const rust = getNativeMediaEngine();
  if (!rust?.scoreQuickPicksJson) {
    return scoreAndSelectNine(params);
  }

  const candidateMap = new Map<string, Track>();
  const addCandidate = (t?: Track | null) => {
    if (!t?.videoId || t.videoId === seedTrack?.videoId || taste.excludedVideoIds.has(t.videoId)) {
      return;
    }
    if (!candidateMap.has(t.videoId)) {
      candidateMap.set(t.videoId, normalizePickTrack(t));
    }
  };

  poolState.candidates.forEach(addCandidate);
  extraCandidates.forEach(addCandidate);
  taste.familiarPool.forEach(addCandidate);

  const candidates = Array.from(candidateMap.values());
  if (candidates.length === 0) return [];

  try {
    const rawOut = await rust.scoreQuickPicksJson(
      JSON.stringify({
        candidates,
        recentShownIds: poolState.recentShownIds,
        excludedIds: Array.from(taste.excludedVideoIds),
        seedVideoId: seedTrack?.videoId || '',
        seedArtist: seedTrack?.artist || '',
        mood,
        epoch,
        artistWeights: taste.artistWeights,
        horizonArtists: taste.horizonArtists,
        limit: QUICK_PICKS_TARGET_COUNT,
      })
    );
    const parsed = JSON.parse(rawOut) as Track[];
    if (Array.isArray(parsed)) {
      const result = parsed.slice(0, QUICK_PICKS_TARGET_COUNT);
      applyRecentShown(poolState, result, epoch, recordShown);
      return result;
    }
  } catch {
    // Fallback to JS scoring
  }

  return scoreAndSelectNine(params);
}

async function fetchLightweightPoolBatch(params: {
  seedTrack?: Track | null;
  effectiveSeedId: string;
  taste: UnifiedTasteVector;
  mood: HomeMoodFilter;
  epoch: number;
}): Promise<Track[]> {
  const { seedTrack, effectiveSeedId, taste, mood, epoch } = params;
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
    taste.horizonArtists.length > 0
      ? `${taste.horizonArtists[epoch % taste.horizonArtists.length]} ${moodSuffix}`
      : seedArtist && seedArtist !== 'Artist'
        ? `${seedArtist} ${moodSuffix}`
        : '';

  const timeoutPromise = <T,>(p: Promise<T>, fallback: T, ms = 5500): Promise<T> =>
    Promise.race([p, new Promise<T>((resolve) => setTimeout(() => resolve(fallback), ms))]);

  const [upNext, extraSearch] = await Promise.all([
    effectiveSeedId
      ? timeoutPromise(
          fetchYouTubeUpNextRadio(effectiveSeedId, 20).catch(() => [] as Track[]),
          [] as Track[]
        )
      : Promise.resolve([] as Track[]),
    secondaryQuery
      ? timeoutPromise(
          searchYouTubeMusicWithArtist(secondaryQuery).catch(() => ({
            artist: null,
            tracks: [] as Track[],
          })),
          { artist: null, tracks: [] as Track[] }
        )
      : Promise.resolve({ artist: null, tracks: [] as Track[] }),
  ]);

  if (upNext.length > 0) {
    learnAdjacentArtists(
      taste.scopeKey === 'guest' ? null : taste.scopeKey,
      seedArtist ? [seedArtist] : taste.topArtists.slice(0, 3),
      upNext
    ).catch(() => {});
  }

  return [...upNext, ...(extraSearch.tracks || [])];
}

function triggerBackgroundPoolRefill(params: {
  poolKey: string;
  seedTrack?: Track | null;
  effectiveSeedId: string;
  taste: UnifiedTasteVector;
  mood: HomeMoodFilter;
  epoch: number;
}): void {
  const { poolKey } = params;
  const poolState = getOrCreatePoolState(poolKey);
  if (inFlightRefills.has(poolKey)) return;
  if (Date.now() - poolState.lastNetworkRefillAt < NETWORK_REFILL_COOLDOWN_MS) return;

  poolState.lastNetworkRefillAt = Date.now();
  const refillPromise = (async () => {
    try {
      const fresh = await fetchLightweightPoolBatch(params);
      if (fresh.length > 0) {
        mergeCandidatesIntoPool(poolState, fresh);
        schedulePoolPersist(poolKey);
      }
    } catch {
      // Non-fatal
    } finally {
      inFlightRefills.delete(poolKey);
    }
  })();

  inFlightRefills.set(poolKey, refillPromise);
}

/**
 * Generates an exact 9-track (3 lists x 3 tracks) Quick Picks selection using:
 * - Warm cached candidate pool (0ms instant response on refreshes)
 * - Sliding anti-repetition window (prevents repeating the same 9 picks)
 * - Deterministic algorithmic rotation (stable across re-renders, zero random thrashing)
 * - Cooldown-guarded background refill only when fresh candidates run low
 */
export async function generateReactiveQuickPicks(params: {
  seedTrack?: Track | null;
  taste: UnifiedTasteVector;
  mood?: HomeMoodFilter;
  fallbackPool?: Track[];
  refreshNonce?: number;
  forceRefresh?: boolean;
  advanceRotation?: boolean;
  skipNetwork?: boolean;
}): Promise<Track[]> {
  const {
    seedTrack,
    taste,
    mood = 'all',
    fallbackPool = [],
    refreshNonce,
    forceRefresh = false,
    advanceRotation = false,
    skipNetwork = false,
  } = params;

  const poolKey = getPoolKey(taste.scopeKey, mood);
  const poolState = getOrCreatePoolState(poolKey);
  await hydratePoolFromStorage(poolKey);

  if (fallbackPool.length > 0) {
    mergeCandidatesIntoPool(poolState, fallbackPool);
  }

  const effectiveEpoch =
    typeof refreshNonce === 'number'
      ? refreshNonce
      : advanceRotation
        ? poolState.epoch + 1
        : poolState.epoch;

  const effectiveSeedId = seedTrack?.videoId || taste.seedVideoIds[0] || '';
  const cacheKey = buildCompositeKey(taste.scopeKey, effectiveSeedId, mood, effectiveEpoch);

  if (!forceRefresh && !advanceRotation) {
    const cached = quickPicksCache.get(cacheKey);
    if (
      cached &&
      cached.tracks.length === QUICK_PICKS_TARGET_COUNT &&
      Date.now() - cached.generatedAt < QUICK_PICKS_CACHE_TTL_MS
    ) {
      return cached.tracks;
    }
  }

  const recentSet = new Set(poolState.recentShownIds);
  const unseenCount = poolState.candidates.filter(
    (c) =>
      c?.videoId &&
      c.videoId !== seedTrack?.videoId &&
      !taste.excludedVideoIds.has(c.videoId) &&
      !recentSet.has(c.videoId)
  ).length;

  // Fast 0ms path when warm pool already has enough candidates to produce a fresh 9-track set
  const totalEligible = poolState.candidates.length + fallbackPool.length + taste.familiarPool.length;
  if (unseenCount >= QUICK_PICKS_TARGET_COUNT || (skipNetwork && totalEligible > 0)) {
    const result = await scoreAndSelectNineAsync({
      poolState,
      extraCandidates: fallbackPool,
      seedTrack,
      taste,
      mood,
      epoch: effectiveEpoch,
      recordShown: advanceRotation || forceRefresh,
    });

    if (result.length > 0) {
      quickPicksCache.set(cacheKey, {
        tracks: result,
        seedVideoId: effectiveSeedId,
        generatedAt: Date.now(),
      });
      schedulePoolPersist(poolKey);
      firePrewarmHomeCovers(result);
    }

    // Quietly top up pool in background ONLY if unseen inventory is running low
    if (!skipNetwork && unseenCount < 18) {
      triggerBackgroundPoolRefill({
        poolKey,
        seedTrack,
        effectiveSeedId,
        taste,
        mood,
        epoch: effectiveEpoch + 1,
      });
    }

    return result;
  }

  const activeInFlight = inFlightQuickPicks.get(cacheKey);
  if (activeInFlight) {
    return activeInFlight;
  }

  const runPromise = (async (): Promise<Track[]> => {
    try {
      const withinCooldown =
        Date.now() - poolState.lastNetworkRefillAt < NETWORK_REFILL_COOLDOWN_MS &&
        totalEligible >= QUICK_PICKS_TARGET_COUNT;

      if (!skipNetwork && !withinCooldown) {
        poolState.lastNetworkRefillAt = Date.now();
        const fetched = await fetchLightweightPoolBatch({
          seedTrack,
          effectiveSeedId,
          taste,
          mood,
          epoch: effectiveEpoch,
        });
        if (fetched.length > 0) {
          mergeCandidatesIntoPool(poolState, fetched);
        }
      }
    } catch {
      // Non-fatal
    }

    const result = await scoreAndSelectNineAsync({
      poolState,
      extraCandidates: fallbackPool,
      seedTrack,
      taste,
      mood,
      epoch: effectiveEpoch,
      recordShown: true,
    });

    if (result.length > 0) {
      quickPicksCache.set(cacheKey, {
        tracks: result,
        seedVideoId: effectiveSeedId,
        generatedAt: Date.now(),
      });
      schedulePoolPersist(poolKey);
      firePrewarmHomeCovers(result);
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
  poolStates.clear();
  inFlightQuickPicks.clear();
  inFlightRefills.clear();
}

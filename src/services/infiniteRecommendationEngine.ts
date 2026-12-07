import AsyncStorage from '@react-native-async-storage/async-storage';
import type { Track } from '../store/useAudioStore';
import {
  searchYouTubeMusicWithArtist,
  cleanArtistName,
  fetchYouTubeUpNextRadio,
} from './youtubeMusicService';
import { getUniversalStudioArtwork, getUniversalArtistAvatar } from '../utils/artworkHelper';
import {
  getCachedYouTubeTasteProfile,
  getCachedYouTubeTasteProfileSync,
} from './youtubeAccountSyncService';
import { clearHomeFeedCache, getHomeRecommendations } from './recommendation';

const CACHE_KEY_INFINITE_RADIO_BASE = '@a7_infinite_coverflow_radio_v2';
const CACHE_KEY_LEARNED_TASTE_BASE = '@a7_user_learned_taste_v2';

// Strict per-account scope ('guest' when logged out, Firebase UID when signed in with Google)
let activeRecommendationScope: string = 'guest';

const getScopedRadioCacheKey = () =>
  `${CACHE_KEY_INFINITE_RADIO_BASE}_${activeRecommendationScope}`;

const getScopedTasteCacheKey = () =>
  `${CACHE_KEY_LEARNED_TASTE_BASE}_${activeRecommendationScope}`;

// Fast in-memory taste & warm lookahead buffer for 0ms card transitions
let inMemoryTasteCache: UserLearnedTasteProfile | null = null;
let warmPrefetchBuffer: Track[] = [];
let warmPrefetchInFlight: Promise<void> | null = null;
const sessionSeenVideoIds = new Set<string>();
const sessionSkippedVideoIds = new Set<string>();

export function resetInfiniteRadioSession(options?: {
  clearPersistedHomeCache?: boolean;
}): void {
  warmPrefetchBuffer = [];
  warmPrefetchInFlight = null;
  sessionSeenVideoIds.clear();
  sessionSkippedVideoIds.clear();
  inMemoryTasteCache = null;
  if (options?.clearPersistedHomeCache) {
    clearHomeFeedCache(activeRecommendationScope).catch(() => { });
  }
}

export async function setRecommendationUserScope(uid: string | null): Promise<void> {
  const nextScope = uid || 'guest';
  if (activeRecommendationScope !== nextScope) {
    activeRecommendationScope = nextScope;
    resetInfiniteRadioSession({ clearPersistedHomeCache: false });
  }
  await getLearnedTasteProfile().catch(() => null);
}

export type MusicVibeCategory =
  | 'algerian_rai'
  | 'rap_dz'
  | 'workout_energy'
  | 'running_cadence'
  | 'chill_acoustic'
  | 'global_trending';

export interface VibeAnalysisResult {
  vibe: MusicVibeCategory;
  primaryArtist: string;
  regionalPreference: 'DZ' | 'GLOBAL';
  seedQuery: string;
  relatedArtists: string[];
}

export interface UserLearnedTasteProfile {
  artistScores: Record<string, number>;
  genreScores: Record<MusicVibeCategory, number>;
  topLikedArtists: string[];
  totalListens: number;
  skipsCount: number;
  lastUpdated: number;
}

// ── Deep Musical Affinity Graph (Connected Musical Circles) ──
// Mimics YouTube Music's collaborative vector embeddings
export const ARTIST_AFFINITY_GRAPH: Record<string, string[]> = {
  'djalil palermo': ['Soolking', 'Didine Canon 16', 'Mouh Milano', 'Cheb Khaled', 'Cheb Bilal', 'Kader Japonais', 'Bilal Sghir'],
  'soolking': ['Djalil Palermo', 'Didine Canon 16', 'ElGrandeToto', 'Cheb Khaled', 'Heuss LEnfoire', 'Kendji Girac', 'Alonzo'],
  'didine canon 16': ['Phobia Isaac', 'Djalil Palermo', 'Soolking', 'ElGrandeToto', 'Inkonnu', 'Draganov', 'Morpheus'],
  'cheb khaled': ['Cheb Mami', 'Cheb Hasni', 'Cheb Bilal', 'Djalil Palermo', 'Faudel', 'Rachid Taha'],
  'cheb hasni': ['Cheb Nasro', 'Cheb Khaled', 'Cheb Mami', 'Cheb Bilal', 'Cheb Anouar', 'Cheb Hindi'],
  'cheb mami': ['Cheb Khaled', 'Cheb Hasni', 'Cheb Bilal', 'Cheb Faudel', 'Cheb Sahraoui'],
  'cheb bilal': ['Cheb Khaled', 'Cheb Hasni', 'Djalil Palermo', 'Kader Japonais', 'Reda Taliani', 'Cheb Akil'],
  'mouh milano': ['Djalil Palermo', 'Didine Canon 16', 'Soolking', 'Phobia Isaac', 'Amine Babylone'],
  'kordhell': ['Interworld', 'DVRST', 'Hensonn', 'PlayaPhonk', 'Ghostface Playa', 'Twisted', 'Dxrk'],
  'interworld': ['Kordhell', 'DVRST', 'Hensonn', 'Gravechill', 'PlayaPhonk', 'ShadowxFunk'],
  'the weeknd': ['Travis Scott', 'Drake', 'Post Malone', 'Kendrick Lamar', 'Metro Boomin'],
  'eminem': ['Dr. Dre', '50 Cent', 'NF', 'Tupac', 'Snoop Dogg'],
};

// ── Dynamic Live Query Vectors (Zero Hardcoded Injected Track Lists!) ──
const VIBE_ROTATING_QUERIES: Record<MusicVibeCategory, string[]> = {
  algerian_rai: [
    'Djalil Palermo nouveaux titres officiels',
    'Soolking official hits',
    'Top Rai Algerien 2026',
    'Cheb Khaled Cheb Hasni classiques rai',
    'Cheb Mami rai anthems',
    'Cheb Bilal top chansons',
    'Mouh Milano official music',
    'Rai algerien tendance ambiance',
  ],
  rap_dz: [
    'Didine Canon 16 official hits',
    'Rap DZ 2026 top titres',
    'Phobia Isaac rap dz workout',
    'ElGrandeToto rap hits',
    'Soolking rap algerien',
    'Rap DZ drill workout motivation',
  ],
  workout_energy: [
    'Gym Phonk Kordhell Interworld aggressive bass',
    'Workout motivation aggressive drill hits',
    'High energy gym bass boosted 2026',
    'Brazilian phonk workout gym motivation',
    'Hardstyle workout motivation beats',
  ],
  running_cadence: [
    '160 BPM running cadence cardio workout beats',
    'High cadence 165 bpm running stride music',
    'Marathon cardio workout running motivation',
    'Electronic cardio running workout 160 bpm',
  ],
  chill_acoustic: [
    'Babylone Zina acoustic rai',
    'Soolking acoustic chill sessions',
    'Algerian acoustic guitar chill vibes',
    'The Weeknd acoustic lofi beats',
    'Acoustic guitar workout cool down',
  ],
  global_trending: [
    'The Weeknd top official hits',
    'Eminem workout motivation hits',
    'Travis Scott bass energy',
    'Top global hits 2026',
  ],
};

function pickRandom<T>(items: T[]): T {
  return items[Math.floor(Math.random() * items.length)];
}

function normalizeKey(str?: string): string {
  if (!str) return '';
  return str.toLowerCase().replace(/[^a-z0-9]/g, ' ').trim();
}

/**
 * 🎓 Self-Training User Taste Memory Protocol
 * Learns and adapts continuously based on user engagement signals
 */
export async function getLearnedTasteProfile(): Promise<UserLearnedTasteProfile> {
  let baseProfile: UserLearnedTasteProfile | null = inMemoryTasteCache;
  if (!baseProfile) {
    try {
      const raw = await AsyncStorage.getItem(getScopedTasteCacheKey());
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          baseProfile = parsed;
        }
      }
    } catch (e) {
      if (__DEV__) console.warn('[InfiniteRadio] Failed to read learned taste:', e);
    }
  }

  if (!baseProfile) {
    baseProfile = {
      artistScores: {},
      genreScores: {
        algerian_rai: 2,
        rap_dz: 2,
        workout_energy: 1,
        running_cadence: 1,
        chill_acoustic: 2,
        global_trending: 3,
      },
      topLikedArtists: [],
      totalListens: 0,
      skipsCount: 0,
      lastUpdated: Date.now(),
    };
  }

  // Merge live YouTube account taste weights when signed in with Google
  if (activeRecommendationScope !== 'guest') {
    const ytTaste =
      getCachedYouTubeTasteProfileSync(activeRecommendationScope) ||
      (await getCachedYouTubeTasteProfile(activeRecommendationScope).catch(() => null));
    if (ytTaste) {
      const mergedScores: Record<string, number> = { ...(baseProfile.artistScores || {}) };
      for (const [artistKey, weight] of Object.entries(ytTaste.artistWeights || {})) {
        const cleanKey = cleanArtistName(artistKey).toLowerCase();
        if (!cleanKey) continue;
        mergedScores[cleanKey] = Math.max(mergedScores[cleanKey] || 0, weight * 5);
      }
      const ytTopLower = (ytTaste.topArtists || [])
        .map((a) => cleanArtistName(a).toLowerCase())
        .filter(Boolean);
      const mergedLikedArtists = Array.from(
        new Set([...ytTopLower, ...(baseProfile.topLikedArtists || [])])
      ).slice(0, 30);

      baseProfile = {
        ...baseProfile,
        artistScores: mergedScores,
        topLikedArtists: mergedLikedArtists,
      };
    }
  }

  inMemoryTasteCache = baseProfile;
  return baseProfile;
}

export async function recordUserSignal(
  track: Track,
  signal: 'play' | 'complete' | 'like' | 'skip'
): Promise<void> {
  if (!track?.artist) return;
  try {
    const profile = await getLearnedTasteProfile();
    const artistKey = cleanArtistName(track.artist).toLowerCase();

    const currentScore = profile.artistScores[artistKey] || 0;

    if (signal === 'play') {
      profile.artistScores[artistKey] = currentScore + 2;
      profile.totalListens += 1;
      if (track.videoId) sessionSkippedVideoIds.delete(track.videoId);
    } else if (signal === 'complete') {
      profile.artistScores[artistKey] = currentScore + 5;
    } else if (signal === 'like') {
      profile.artistScores[artistKey] = currentScore + 10;
      if (!profile.topLikedArtists.includes(artistKey)) {
        profile.topLikedArtists.push(artistKey);
      }
      if (track.videoId) sessionSkippedVideoIds.delete(track.videoId);
    } else if (signal === 'skip') {
      profile.artistScores[artistKey] = Math.max(0, currentScore - 2);
      profile.skipsCount += 1;
      if (track.videoId) sessionSkippedVideoIds.add(track.videoId);
    }

    profile.lastUpdated = Date.now();
    inMemoryTasteCache = profile;
    await AsyncStorage.setItem(getScopedTasteCacheKey(), JSON.stringify(profile));
  } catch (e) {
    if (__DEV__) console.warn('[InfiniteRadio] Failed to record user signal:', e);
  }
}

/**
 * 🧠 Analyzes user listening history, learned taste and current song
 * to identify musical DNA, regional preference, and related artist cluster.
 */
export function analyzeUserVibe(
  activeTrack?: Track | null,
  history: Track[] = [],
  likedIds: string[] = []
): VibeAnalysisResult {
  const recent = [activeTrack, ...history].filter(Boolean) as Track[];
  const candidatePool = recent.slice(0, 7);

  let algerianCount = 0;
  let rapCount = 0;
  let energyCount = 0;
  let runningCount = 0;
  let chillCount = 0;

  let leadingArtist = activeTrack?.artist ? cleanArtistName(activeTrack.artist) : '';
  if (!leadingArtist && history.length > 0) {
    leadingArtist = cleanArtistName(history[0]?.artist) || '';
  }

  const ytSync =
    activeRecommendationScope !== 'guest'
      ? getCachedYouTubeTasteProfileSync(activeRecommendationScope)
      : null;

  if (!leadingArtist && ytSync?.topArtists && ytSync.topArtists.length > 0) {
    leadingArtist = ytSync.topArtists[0];
  }
  if (!leadingArtist && inMemoryTasteCache) {
    const topLearned = Object.entries(inMemoryTasteCache.artistScores || {})
      .sort((a, b) => b[1] - a[1])[0]?.[0];
    if (topLearned) {
      leadingArtist = topLearned;
    }
  }

  for (const t of candidatePool) {
    const title = (t.title || '').toLowerCase();
    const artist = (t.artist || '').toLowerCase();

    if (
      artist.includes('khaled') ||
      artist.includes('palermo') ||
      artist.includes('soolking') ||
      artist.includes('hasni') ||
      artist.includes('mami') ||
      artist.includes('bilal') ||
      artist.includes('milano') ||
      title.includes('rai')
    ) {
      algerianCount += 3;
    }

    if (
      artist.includes('didine') ||
      artist.includes('phobia') ||
      artist.includes('toto') ||
      title.includes('rap dz') ||
      title.includes('drill')
    ) {
      rapCount += 3;
    }

    if (
      title.includes('phonk') ||
      title.includes('pump') ||
      title.includes('energy') ||
      title.includes('bass') ||
      title.includes('gym')
    ) {
      energyCount += 3;
    }

    if (
      title.includes('160') ||
      title.includes('bpm') ||
      title.includes('run') ||
      title.includes('cadence')
    ) {
      runningCount += 3;
    }

    if (
      title.includes('chill') ||
      title.includes('acoustic') ||
      title.includes('zina') ||
      title.includes('lofi')
    ) {
      chillCount += 3;
    }
  }

  // Determine dominant category without forced Algerian/Workout bias
  let vibe: MusicVibeCategory = 'global_trending';
  const scores = [
    { vibe: 'algerian_rai' as MusicVibeCategory, score: algerianCount },
    { vibe: 'rap_dz' as MusicVibeCategory, score: rapCount },
    { vibe: 'workout_energy' as MusicVibeCategory, score: energyCount },
    { vibe: 'running_cadence' as MusicVibeCategory, score: runningCount },
    { vibe: 'chill_acoustic' as MusicVibeCategory, score: chillCount },
  ];

  scores.sort((a, b) => b.score - a.score);
  vibe = scores[0].score > 0 ? scores[0].vibe : 'global_trending';

  const queries = VIBE_ROTATING_QUERIES[vibe] || VIBE_ROTATING_QUERIES.global_trending;
  const seedQuery = leadingArtist
    ? `${leadingArtist} official mix 2026`
    : ytSync?.seedQueries?.[0] || pickRandom(queries);

  // Find related artists from the affinity graph
  const normalizedArtist = normalizeKey(leadingArtist);
  let related = normalizedArtist ? ARTIST_AFFINITY_GRAPH[normalizedArtist] || [] : [];
  if (related.length === 0 && normalizedArtist) {
    // Search partial match in affinity graph
    for (const [key, list] of Object.entries(ARTIST_AFFINITY_GRAPH)) {
      if (normalizedArtist.includes(key) || key.includes(normalizedArtist)) {
        related = list;
        break;
      }
    }
  }

  if (related.length === 0) {
    const ytArtists = (ytSync?.topArtists || []).filter(
      (a) => a && a.toLowerCase() !== leadingArtist.toLowerCase()
    );
    const historyArtists = Array.from(
      new Set(
        history
          .map((t) => cleanArtistName(t.artist))
          .filter((a) => a && a !== 'Artist' && a.toLowerCase() !== leadingArtist.toLowerCase())
      )
    ).slice(0, 5);
    const learnedTop = inMemoryTasteCache
      ? Object.entries(inMemoryTasteCache.artistScores)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .map(([name]) => name)
      : [];
    related = Array.from(new Set([...ytArtists, ...historyArtists, ...learnedTop])).filter(Boolean);
  }

  if (related.length === 0) {
    related = ['The Weeknd', 'Billie Eilish', 'Soolking', 'Fred again..', 'Cheb Khaled'];
  }

  return {
    vibe,
    primaryArtist: leadingArtist,
    regionalPreference: vibe === 'algerian_rai' || vibe === 'rap_dz' ? 'DZ' : 'GLOBAL',
    seedQuery,
    relatedArtists: related,
  };
}

/**
 * ⚡ Instant Startup Cache Protocol (Strictly Isolated per Google User vs Guest)
 */
export async function getCachedInfiniteRadio(): Promise<Track[] | null> {
  try {
    const raw = await AsyncStorage.getItem(getScopedRadioCacheKey());
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length > 0) {
      return parsed;
    }
  } catch (e) {
    if (__DEV__) console.warn('[InfiniteRadio] Failed to load cache:', e);
  }
  return null;
}

export async function saveCachedInfiniteRadio(tracks: Track[]): Promise<void> {
  try {
    if (!tracks || tracks.length === 0) return;
    await AsyncStorage.setItem(
      getScopedRadioCacheKey(),
      JSON.stringify(tracks.slice(0, 30))
    );
  } catch (e) {
    if (__DEV__) console.warn('[InfiniteRadio] Failed to write cache:', e);
  }
}

/**
 * 🌟 Dual-Mode Initial Fetch (Modular Architecture):
 * - Signed-In Google User: YouTube Liked Music + Subscribed Channels + Playlists + on-device DNA
 * - Guest User: Local Guest history + Likes + Followed Artists + Region Discovery
 */
export async function fetchInitialInfiniteRadio(
  activeTrack?: Track | null,
  history: Track[] = [],
  likedIds: string[] = [],
  options?: {
    forceRefresh?: boolean;
    likedTracks?: Track[];
    followedArtists?: { id: string; name: string; avatar: string }[];
  }
): Promise<Track[]> {
  try {
    const uid = activeRecommendationScope !== 'guest' ? activeRecommendationScope : null;
    const [taste, ytTaste] = await Promise.all([
      getLearnedTasteProfile(),
      uid ? getCachedYouTubeTasteProfile(uid).catch(() => null) : Promise.resolve(null),
    ]);

    const { batch } = await getHomeRecommendations(
      {
        uid,
        activeTrack,
        history,
        likedTrackIds: likedIds,
        likedTracks: options?.likedTracks,
        followedArtists: options?.followedArtists,
        youtubeTaste: ytTaste,
        skippedVideoIds: sessionSkippedVideoIds,
      },
      {
        activeTrack,
        forceRefresh: options?.forceRefresh,
        learnedArtistScores: taste.artistScores,
      }
    );

    if (batch.tracks.length > 0) {
      saveCachedInfiniteRadio(batch.tracks);
      return batch.tracks;
    }
  } catch (e) {
    if (__DEV__) console.warn('[InfiniteRadio] Initial fetch error:', e);
  }

  return [];
}

/**
 * Fast O(N) smart ranking + artist interleaving so consecutive cards feel fresh & personalized.
 */
function scoreAndInterleaveBatch(
  candidates: Track[],
  taste: UserLearnedTasteProfile
): Track[] {
  const scored = candidates.map((t) => {
    const artistKey = cleanArtistName(t.artist).toLowerCase();
    const affinityBoost = (taste.artistScores[artistKey] || 0) * 1.4;
    const randomJitter = Math.random() * 4.5;
    return { track: t, artistKey, score: affinityBoost + randomJitter };
  });

  scored.sort((a, b) => b.score - a.score);

  // Interleave so two consecutive cards are never by the same artist when alternatives exist
  const result: Track[] = [];
  const remaining = [...scored];
  let lastArtist = '';

  while (remaining.length > 0) {
    let pickIdx = remaining.findIndex((item) => item.artistKey !== lastArtist);
    if (pickIdx === -1) pickIdx = 0;
    const [picked] = remaining.splice(pickIdx, 1);
    result.push(picked.track);
    lastArtist = picked.artistKey;
  }

  return result;
}

async function fillWarmPrefetchBuffer(
  activeTrack: Track,
  existingIds: Set<string>,
  vibe?: MusicVibeCategory
): Promise<void> {
  if (warmPrefetchInFlight) {
    return warmPrefetchInFlight;
  }

  warmPrefetchInFlight = (async () => {
    try {
      const taste = await getLearnedTasteProfile();
      const analysis = analyzeUserVibe(activeTrack);
      const effectiveVibe = vibe || analysis.vibe;
      const artist = cleanArtistName(activeTrack?.artist) || analysis.primaryArtist;

      const ytTaste =
        activeRecommendationScope !== 'guest'
          ? await getCachedYouTubeTasteProfile(activeRecommendationScope).catch(() => null)
          : null;

      // Pick a favorite learned or YouTube-synced artist if available
      const learnedArtists = Object.entries(taste.artistScores)
        .filter(([, score]) => score >= 3)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 6)
        .map(([name]) => name);

      const safeRelated = analysis.relatedArtists.filter((a) => Boolean(a && a.trim()));
      const relatedA = safeRelated.length > 0 ? pickRandom(safeRelated) : artist;
      const relatedB =
        ytTaste?.topArtists?.length
          ? pickRandom(ytTaste.topArtists)
          : learnedArtists.length > 0
            ? pickRandom(learnedArtists)
            : relatedA;

      // Fire 2 parallel diverse vectors so one overlapping result never causes a dry batch
      const primaryQueries = [
        artist ? `${artist} radio mix 2026` : pickRandom(VIBE_ROTATING_QUERIES.global_trending),
        relatedA ? `${relatedA} official music` : pickRandom(VIBE_ROTATING_QUERIES.global_trending),
        artist ? `${artist} feat` : pickRandom(VIBE_ROTATING_QUERIES[effectiveVibe] || VIBE_ROTATING_QUERIES.global_trending),
      ];
      const discoveryQueries = [
        relatedB ? `${relatedB} top hits` : pickRandom(VIBE_ROTATING_QUERIES.global_trending),
        ...(ytTaste?.seedQueries?.length ? [pickRandom(ytTaste.seedQueries)] : []),
        pickRandom(VIBE_ROTATING_QUERIES[effectiveVibe] || VIBE_ROTATING_QUERIES.global_trending),
      ];

      const [resA, resB, upNextTracks] = await Promise.all([
        searchYouTubeMusicWithArtist(pickRandom(primaryQueries)).catch(() => ({
          artist: null,
          tracks: [],
        })),
        searchYouTubeMusicWithArtist(pickRandom(discoveryQueries)).catch(() => ({
          artist: null,
          tracks: [],
        })),
        activeTrack?.videoId
          ? fetchYouTubeUpNextRadio(activeTrack.videoId, 14).catch(() => [] as Track[])
          : Promise.resolve([] as Track[]),
      ]);

      const combinedRaw: Track[] = [];
      const localSeen = new Set<string>();
      for (const t of [...upNextTracks, ...resA.tracks, ...resB.tracks]) {
        if (
          !t?.videoId ||
          existingIds.has(t.videoId) ||
          sessionSeenVideoIds.has(t.videoId) ||
          sessionSkippedVideoIds.has(t.videoId) ||
          localSeen.has(t.videoId)
        ) {
          continue;
        }
        localSeen.add(t.videoId);
        combinedRaw.push({
          ...t,
          thumbnail: getUniversalStudioArtwork(t.thumbnail, t.title, t.artist, t.videoId),
          artistAvatar: t.artistAvatar || getUniversalArtistAvatar(null, t.artist),
        });
      }

      if (combinedRaw.length > 0) {
        const ranked = scoreAndInterleaveBatch(combinedRaw, taste);
        for (const r of ranked) {
          if (r.videoId) sessionSeenVideoIds.add(r.videoId);
        }
        warmPrefetchBuffer.push(...ranked);
        if (warmPrefetchBuffer.length > 44) {
          warmPrefetchBuffer = warmPrefetchBuffer.slice(0, 44);
        }
      }
    } catch (err) {
      if (__DEV__) console.warn('[InfiniteRadio] Warm prefetch error:', err);
    } finally {
      warmPrefetchInFlight = null;
    }
  })();

  return warmPrefetchInFlight;
}

/**
 * ⚡ Synchronous 0ms drain from the warm predictive lookahead buffer.
 * Silently schedules background refill whenever inventory drops below 22 tracks.
 */
export function takeFromWarmBufferSync(
  existingIds: Set<string>,
  count: number = 10,
  seedTrack?: Track | null,
  vibe?: MusicVibeCategory
): Track[] {
  for (const id of existingIds) {
    sessionSeenVideoIds.add(id);
  }

  const picked: Track[] = [];
  const remaining: Track[] = [];
  for (const item of warmPrefetchBuffer) {
    if (picked.length < count && item.videoId && !existingIds.has(item.videoId)) {
      existingIds.add(item.videoId);
      picked.push(item);
    } else if (item.videoId && !existingIds.has(item.videoId)) {
      remaining.push(item);
    }
  }
  warmPrefetchBuffer = remaining;

  if (warmPrefetchBuffer.length < 22 && seedTrack?.videoId) {
    void fillWarmPrefetchBuffer(seedTrack, existingIds, vibe);
  }
  return picked;
}

/**
 * 🚀 Proactively stocks the ±10 swipe buffer in the background so rapid left/right
 * swiping drains from RAM in 0ms without hitting network loading stalls.
 */
export function prewarmInfiniteRadioBuffer(
  seedTrack?: Track | null,
  existingIds?: Set<string>,
  vibe?: MusicVibeCategory
): void {
  if (!seedTrack?.videoId) return;
  if (warmPrefetchBuffer.length >= 22) return;
  const ids = existingIds ? new Set(existingIds) : new Set<string>([seedTrack.videoId]);
  for (const id of ids) {
    sessionSeenVideoIds.add(id);
  }
  void fillWarmPrefetchBuffer(seedTrack, ids, vibe);
}

/**
 * 🔄 Infinite Swiping Batch Fetcher:
 * Serves instantly from the warm lookahead buffer when ready, while silently refilling in background.
 * Guarantees smooth, zero-drop discovery in both directions with personalized diversity.
 */
export async function fetchInfiniteRadioNextBatch(
  activeTrack: Track,
  existingIds: Set<string>,
  vibe?: MusicVibeCategory,
  count: number = 10
): Promise<Track[]> {
  const instant = takeFromWarmBufferSync(existingIds, count, activeTrack, vibe);
  if (instant.length >= Math.min(6, count)) {
    return instant;
  }

  await fillWarmPrefetchBuffer(activeTrack, existingIds, vibe);
  const more = takeFromWarmBufferSync(existingIds, count - instant.length, activeTrack, vibe);
  if (warmPrefetchBuffer.length < 20) {
    void fillWarmPrefetchBuffer(activeTrack, existingIds, vibe);
  }
  return [...instant, ...more];
}

/**
 * 🎯 YouTube Music Context-Aware Endless Navigation Engine
 * Intelligently extends playback based on where the track originated:
 * - 'Dashboard': Cover Flow dynamic Algerian / Workout vibe radio
 * - 'artist': Deep dive into artist's catalog and affinity peer artists
 * - 'Liked Songs' / 'Liked Anthems': Explores user's learned musical DNA
 * - 'Search' / 'Album' / custom clusters: Seeds dynamic radio from current track
 */
export async function fetchContextAwareNextBatch(
  currentTrack: Track,
  contextName: string | null,
  existingIds: Set<string>
): Promise<Track[]> {
  if (!currentTrack) return [];

  const artist = cleanArtistName(currentTrack.artist);
  const title = currentTrack.title || '';
  const newTracks: Track[] = [];

  try {
    let queryList: string[] = [];

    if (contextName === 'artist') {
      // 1. Artist screen context: explore artist catalog & affinity peer circle
      const artistKey = normalizeKey(artist);
      const peers = ARTIST_AFFINITY_GRAPH[artistKey] || [];
      const relatedPeer = peers.length > 0 ? pickRandom(peers) : null;

      queryList = [
        `${artist} official songs hits`,
        `${artist} radio mix 2026`,
        relatedPeer ? `${relatedPeer} top songs official` : `${artist} feat`,
      ];
    } else if (contextName === 'Liked Songs' || contextName === 'Liked Anthems') {
      // 2. Favorites context: explore user's YouTube + learned taste profile
      const profile = await getLearnedTasteProfile();
      const topArtists = profile.topLikedArtists;
      const topArtist = topArtists.length > 0 ? pickRandom(topArtists) : artist;

      queryList = [
        topArtist ? `${topArtist} hits official` : `${artist} hits official`,
        artist ? `${artist} ${title} radio mix` : pickRandom(VIBE_ROTATING_QUERIES.global_trending),
        pickRandom(VIBE_ROTATING_QUERIES.global_trending),
      ];
    } else if (contextName === 'Dashboard') {
      // 3. Home Dashboard Cover Flow: full multi-vector radio
      return await fetchInfiniteRadioNextBatch(currentTrack, existingIds);
    } else {
      // 4. General / Playlist / Search context: seed radio off current song
      queryList = [
        artist ? `${artist} ${title} radio mix` : `${title} radio mix`,
        artist ? `${artist} top hits` : pickRandom(VIBE_ROTATING_QUERIES.global_trending),
        pickRandom(VIBE_ROTATING_QUERIES.global_trending),
      ];
    }

    const selectedQuery = pickRandom(queryList);
    const [res, upNextTracks] = await Promise.all([
      searchYouTubeMusicWithArtist(selectedQuery).catch(() => ({ artist: null, tracks: [] as Track[] })),
      currentTrack?.videoId
        ? fetchYouTubeUpNextRadio(currentTrack.videoId, 12).catch(() => [] as Track[])
        : Promise.resolve([] as Track[]),
    ]);

    for (const t of [...upNextTracks, ...res.tracks]) {
      if (!t?.videoId || existingIds.has(t.videoId)) continue;
      existingIds.add(t.videoId);

      newTracks.push({
        ...t,
        thumbnail: getUniversalStudioArtwork(t.thumbnail, t.title, t.artist),
        artistAvatar: t.artistAvatar || getUniversalArtistAvatar(null, t.artist),
      });

      if (newTracks.length >= 10) break;
    }
  } catch (err) {
    if (__DEV__) console.warn('[InfiniteRadio] Context-aware batch fetch error:', err);
  }

  return newTracks;
}


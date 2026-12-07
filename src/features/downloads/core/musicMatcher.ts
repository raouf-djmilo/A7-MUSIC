import AsyncStorage from '@react-native-async-storage/async-storage';
import type { Track } from '../../../store/useAudioStore';
import {
  cleanArtistName,
  searchYouTubeMusic,
  searchYouTubeMusicSongs,
} from '../../../services/youtubeMusicService';
import {
  extractMirrorMediaStream,
  MOBILE_SAFARI_USER_AGENT,
  type ResolvedStreamCandidate,
} from '../../../services/streamProbeService';
import type { RawAudioVariant } from '../types/universalDownload.types';
import { getExtractorRulesSync } from './remoteRules';
import {
  selectBestRawAudioVariant,
  type RawAudioInput,
} from './qualityRanker';
import {
  computeTransliteratedSimilarity,
  expandMusicSearchQueries,
  stripMusicNoiseSuffixes,
} from './transliteration';

export interface MusicMatchSeed {
  sourceUrl: string;
  title?: string;
  artist?: string;
  album?: string;
  thumbnail?: string;
  durationMs?: number;
  isrc?: string;
}

export interface StudioMusicMatchResult {
  title: string;
  artist: string;
  album?: string;
  thumbnail: string;
  durationMs: number;
  matchedYoutubeId?: string;
  confidence: number;
  method: NonNullable<RawAudioVariant['matchMethod']>;
  bestAudio: RawAudioVariant;
}

const FALLBACK_TIMEOUT_MS = 3000;
const MATCH_CACHE_STORAGE_KEY = '@a7flow_music_match_cache_v1';
const MATCH_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const MAX_CACHED_MATCHES = 150;

interface CachedIdentityEntry {
  youtubeId?: string;
  title?: string;
  artist?: string;
  thumbnail?: string;
  durationMs?: number;
  method: NonNullable<RawAudioVariant['matchMethod']>;
  confidence: number;
  savedAt: number;
}

let matchCacheMap: Record<string, CachedIdentityEntry> | null = null;
let dynamicScClientCache: { clientId: string; fetchedAt: number } | null = null;

async function readMatchCache(): Promise<Record<string, CachedIdentityEntry>> {
  if (matchCacheMap) return matchCacheMap;
  try {
    const raw = await AsyncStorage.getItem(MATCH_CACHE_STORAGE_KEY);
    matchCacheMap = raw ? JSON.parse(raw) : {};
  } catch {
    matchCacheMap = {};
  }
  return matchCacheMap!;
}

async function getCachedIdentity(urlKey: string): Promise<CachedIdentityEntry | null> {
  const map = await readMatchCache();
  const entry = map[urlKey];
  if (!entry) return null;
  if (Date.now() - entry.savedAt > MATCH_CACHE_TTL_MS) {
    delete map[urlKey];
    return null;
  }
  return entry;
}

async function saveCachedIdentity(urlKey: string, entry: CachedIdentityEntry): Promise<void> {
  const map = await readMatchCache();
  const keys = Object.keys(map);
  if (keys.length >= MAX_CACHED_MATCHES) {
    const oldest = keys.sort((a, b) => (map[a].savedAt || 0) - (map[b].savedAt || 0))[0];
    if (oldest) delete map[oldest];
  }
  map[urlKey] = entry;
  await AsyncStorage.setItem(MATCH_CACHE_STORAGE_KEY, JSON.stringify(map)).catch(() => {});
}

const NEGATIVE_AUDIO_KEYWORDS = [
  'remix',
  'live',
  'cover',
  'karaoke',
  'instrumental',
  'slowed',
  'reverb',
  'sped up',
  'speed up',
  'nightcore',
  '8d ',
  'mashup',
  'reaction',
  'acapella',
  'a cappella',
  'type beat',
  'teaser',
  'trailer',
  'concert',
  'acoustic',
  'piano version',
  'lofi',
  'lo-fi',
];

const DESKTOP_CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

interface OdesliResolution {
  youtubeMusicId?: string;
  youtubeId?: string;
  title?: string;
  artist?: string;
  thumbnail?: string;
}

async function fetchJsonWithAbort(
  url: string,
  timeoutMs: number = FALLBACK_TIMEOUT_MS,
  signal?: AbortSignal,
  init: RequestInit = {}
): Promise<any | null> {
  const safeTimeout = Math.min(timeoutMs, FALLBACK_TIMEOUT_MS);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), safeTimeout);
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    const res = await fetch(url, {
      ...init,
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        'User-Agent':
          getExtractorRulesSync().userAgents?.mobileSafari || MOBILE_SAFARI_USER_AGENT,
        ...(init.headers || {}),
      },
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

function extractYtIdFromUrl(url?: string | null): string | undefined {
  if (!url) return undefined;
  const m = url.match(/(?:v=|youtu\.be\/)([a-zA-Z0-9_-]{11})/);
  return m?.[1];
}

/**
 * Queries Odesli / Songlink cross-platform identity graph (strict 3000ms cap).
 */
export async function resolveViaOdesli(
  sourceUrl: string,
  signal?: AbortSignal
): Promise<OdesliResolution | null> {
  const endpoint = getExtractorRulesSync().odesliEndpoint || 'https://api.song.link/v1-alpha.1/links';
  const queryUrl = `${endpoint}?url=${encodeURIComponent(sourceUrl)}&userCountry=US`;
  const data = await fetchJsonWithAbort(queryUrl, FALLBACK_TIMEOUT_MS, signal);
  if (!data || typeof data !== 'object') return null;

  const linksByPlatform = data.linksByPlatform || {};
  const ytMusicUrl = linksByPlatform?.youtubeMusic?.url as string | undefined;
  const ytUrl = linksByPlatform?.youtube?.url as string | undefined;

  const youtubeMusicId = extractYtIdFromUrl(ytMusicUrl);
  const youtubeId = extractYtIdFromUrl(ytUrl);

  const entities = data.entitiesByUniqueId || {};
  const primaryEntity =
    (data.entityUniqueId && entities[data.entityUniqueId]) ||
    (linksByPlatform?.youtubeMusic?.entityUniqueId &&
      entities[linksByPlatform.youtubeMusic.entityUniqueId]) ||
    Object.values(entities)[0];

  return {
    youtubeMusicId,
    youtubeId,
    title: primaryEntity?.title,
    artist: primaryEntity?.artistName,
    thumbnail: primaryEntity?.thumbnailUrl,
  };
}

/**
 * Enriches missing metadata via Deezer's open public API (strict 3000ms cap).
 */
async function enrichFromDeezerPublic(
  title: string,
  artist: string,
  signal?: AbortSignal
): Promise<{ title?: string; artist?: string; durationMs?: number; thumbnail?: string } | null> {
  const query = `${artist} ${title}`.trim();
  if (query.length < 3) return null;
  const data = await fetchJsonWithAbort(
    `https://api.deezer.com/search?q=${encodeURIComponent(query)}&limit=5`,
    FALLBACK_TIMEOUT_MS,
    signal
  );
  const items: any[] = data?.data || [];
  if (items.length === 0) return null;

  const best = items
    .map((item) => {
      const tSim = computeTransliteratedSimilarity(title, item.title || '');
      const aSim = artist ? computeTransliteratedSimilarity(artist, item.artist?.name || '') : 0.6;
      return { item, score: tSim * 0.6 + aSim * 0.4 };
    })
    .sort((a, b) => b.score - a.score)[0];

  if (!best || best.score < 0.55) return null;
  return {
    title: best.item.title,
    artist: best.item.artist?.name,
    durationMs: best.item.duration ? Number(best.item.duration) * 1000 : undefined,
    thumbnail: best.item.album?.cover_xl || best.item.album?.cover_big,
  };
}

/**
 * Scores a YouTube Music candidate strictly for Studio Master fidelity:
 * - Arabic/Maghrebi transliteration-resilient title & artist similarity
 * - Duration Lock (±4s max bonus, ±10s partial, >22s strong penalty)
 * - Strict Negative Filtering (rejects Live/Remix/Cover/Slowed/Karaoke unless requested)
 */
export function scoreStudioMasterCandidate(
  candidate: Track,
  targetTitle: string,
  targetArtist: string,
  targetDurationMs: number,
  isArtTrackSource: boolean
): number {
  const candTitle = candidate.title || '';
  const candArtist = cleanArtistName(candidate.artist || '');
  const hay = `${candTitle} ${candidate.artist || ''}`.toLowerCase();
  const targetOrig = `${targetTitle} ${targetArtist}`.toLowerCase();

  let score = isArtTrackSource ? 120 : 20;

  for (const kw of NEGATIVE_AUDIO_KEYWORDS) {
    if (hay.includes(kw) && !targetOrig.includes(kw)) {
      score -= 480;
    }
  }

  const rawArtistLower = (candidate.artist || '').toLowerCase();
  if (rawArtistLower.includes(' - topic')) score += 95;
  if (hay.includes('official music video') && !targetOrig.includes('video')) score -= 65;

  const titleSim = computeTransliteratedSimilarity(targetTitle, candTitle);
  const artistSim = targetArtist
    ? computeTransliteratedSimilarity(targetArtist, candArtist)
    : 0.6;

  score += Math.round(titleSim * 240);
  score += Math.round(artistSim * 180);

  const cleanTarget = stripMusicNoiseSuffixes(targetTitle).toLowerCase();
  if (cleanTarget.length >= 3 && candTitle.toLowerCase().includes(cleanTarget)) {
    score += 45;
  }

  const candDur = Number(candidate.duration) || 0;
  if (targetDurationMs > 20000 && candDur > 20000) {
    const diffMs = Math.abs(candDur - targetDurationMs);
    if (diffMs <= 4000) {
      score += 170;
    } else if (diffMs <= 10000) {
      score += 85;
    } else if (diffMs <= 22000) {
      score -= 40;
    } else {
      score -= 260;
    }
  }

  return score;
}

async function searchBestStudioMasterOnYTMusic(
  seed: MusicMatchSeed,
  signal?: AbortSignal
): Promise<{ track: Track; score: number } | null> {
  if (signal?.aborted) return null;
  const title = seed.title || '';
  const artist = seed.artist || '';
  if (!title && !artist) return null;

  const queries = expandMusicSearchQueries(title, artist);
  if (queries.length === 0) return null;

  const searchPromises = queries.slice(0, 3).flatMap((q, idx) => {
    const jobs: Array<Promise<{ list: Track[]; isArt: boolean }>> = [
      searchYouTubeMusicSongs(q)
        .then((list) => ({ list: list || [], isArt: true }))
        .catch(() => ({ list: [], isArt: true })),
    ];
    if (idx === 0) {
      jobs.push(
        searchYouTubeMusic(q)
          .then((list) => ({ list: list || [], isArt: false }))
          .catch(() => ({ list: [], isArt: false }))
      );
    }
    return jobs;
  });

  const batches = await Promise.race([
    Promise.all(searchPromises),
    new Promise<Array<{ list: Track[]; isArt: boolean }>>((resolve) =>
      setTimeout(() => resolve([]), FALLBACK_TIMEOUT_MS)
    ),
  ]);
  if (signal?.aborted) return null;

  const deduped = new Map<string, { track: Track; isArt: boolean }>();
  for (const batch of batches) {
    for (const tr of batch.list) {
      if (!tr?.videoId) continue;
      const prev = deduped.get(tr.videoId);
      if (!prev || (batch.isArt && !prev.isArt)) {
        deduped.set(tr.videoId, { track: tr, isArt: batch.isArt });
      }
    }
  }

  let best: { track: Track; score: number } | null = null;
  for (const { track, isArt } of deduped.values()) {
    const score = scoreStudioMasterCandidate(
      track,
      title,
      artist,
      seed.durationMs || 0,
      isArt
    );
    if (!best || score > best.score) {
      best = { track, score };
    }
  }

  if (!best || best.score < 160) return null;
  return best;
}

/**
 * SoundCloud Dynamic Full-Track Fallback (strict 3000ms cap, rejects 30s Go+ SNIP previews).
 */
async function extractSoundCloudFallbackInputs(
  title: string,
  artist: string,
  durationMs: number,
  signal?: AbortSignal
): Promise<RawAudioInput[]> {
  if (signal?.aborted || !title) return [];
  const queries = expandMusicSearchQueries(title, artist);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FALLBACK_TIMEOUT_MS);
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    let clientId =
      dynamicScClientCache && Date.now() - dynamicScClientCache.fetchedAt < 30 * 60 * 1000
        ? dynamicScClientCache.clientId
        : '';

    if (!clientId) {
      const homeRes = await fetch('https://soundcloud.com/', {
        headers: { 'User-Agent': DESKTOP_CHROME_UA },
        signal: controller.signal,
      });
      if (!homeRes.ok) return [];
      const html = await homeRes.text();
      const scripts = Array.from(
        html.matchAll(/src="(https:\/\/a-v2\.sndcdn\.com\/assets\/[^"]+\.js)"/g)
      ).map((m) => m[1]);

      for (const sUrl of scripts.slice(-3).reverse()) {
        const jsRes = await fetch(sUrl, {
          headers: { 'User-Agent': DESKTOP_CHROME_UA },
          signal: controller.signal,
        }).catch(() => null);
        if (!jsRes || !jsRes.ok) continue;
        const js = await jsRes.text();
        const match = js.match(/client_id\s*:\s*"([a-zA-Z0-9]{20,40})"/);
        if (match?.[1]) {
          dynamicScClientCache = { clientId: match[1], fetchedAt: Date.now() };
          clientId = match[1];
          break;
        }
      }
    }
    if (!clientId) return [];

    const out: RawAudioInput[] = [];
    for (const q of queries.slice(0, 1)) {
      const data = await fetchJsonWithAbort(
        `https://api-v2.soundcloud.com/search/tracks?q=${encodeURIComponent(q)}&client_id=${encodeURIComponent(clientId)}&limit=8`,
        FALLBACK_TIMEOUT_MS,
        controller.signal,
        { headers: { 'User-Agent': DESKTOP_CHROME_UA } }
      );
      const collection: any[] = data?.collection || [];
      const ranked = collection
        .filter((sc) => sc?.duration >= 45000 && sc?.policy !== 'SNIP' && sc?.policy !== 'BLOCK')
        .map((sc) => {
          const hay = `${sc.title || ''} ${sc.user?.username || ''}`.toLowerCase();
          const orig = `${title} ${artist}`.toLowerCase();
          let s = 0;
          for (const kw of NEGATIVE_AUDIO_KEYWORDS) {
            if (hay.includes(kw) && !orig.includes(kw)) s -= 400;
          }
          s += Math.round(computeTransliteratedSimilarity(title, sc.title || '') * 220);
          s += Math.round(computeTransliteratedSimilarity(artist, sc.user?.username || '') * 120);
          if (durationMs > 20000) {
            const diff = Math.abs(sc.duration - durationMs);
            if (diff <= 5000) s += 150;
            else if (diff <= 15000) s += 60;
            else if (diff > 35000) s -= 220;
          }
          return { sc, score: s };
        })
        .filter((x) => x.score >= 160)
        .sort((a, b) => b.score - a.score);

      for (const { sc } of ranked.slice(0, 1)) {
        const transcodings: any[] = sc.media?.transcodings || [];
        const progressive = transcodings.find(
          (t) => t?.format?.protocol === 'progressive' && !t?.snipped
        );
        if (!progressive?.url) continue;
        const authParam = sc.track_authorization
          ? `&track_authorization=${encodeURIComponent(sc.track_authorization)}`
          : '';
        const streamMeta = await fetchJsonWithAbort(
          `${progressive.url}?client_id=${encodeURIComponent(clientId)}${authParam}`,
          FALLBACK_TIMEOUT_MS,
          controller.signal,
          { headers: { 'User-Agent': DESKTOP_CHROME_UA } }
        );
        if (typeof streamMeta?.url === 'string' && streamMeta.url.startsWith('http')) {
          out.push({
            url: streamMeta.url,
            mimeType: 'audio/mpeg',
            codecHint: 'mp3',
            ext: 'mp3',
            bitrateKbps: 128,
            kind: 'direct',
            hasVideo: false,
            label: 'Raw MP3 • SoundCloud Master',
            headers: { 'User-Agent': DESKTOP_CHROME_UA },
          });
        }
      }
    }
    return out;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

/**
 * Lightweight backup resolver (strict 3000ms cap; no dead Cobalt/Piped defaults).
 */
export async function resolveAudioFallbackOn403(params: {
  title: string;
  artist: string;
  durationMs: number;
  youtubeId?: string;
  signal?: AbortSignal;
}): Promise<ResolvedStreamCandidate[]> {
  const { title, artist, durationMs, youtubeId, signal } = params;
  const [scInputs, mirrorUrl] = await Promise.all([
    extractSoundCloudFallbackInputs(title, artist, durationMs, signal).catch(() => []),
    youtubeId ? extractMirrorMediaStream(youtubeId, 'm4a').catch(() => '') : Promise.resolve(''),
  ]);

  const pool: RawAudioInput[] = [...scInputs];
  if (mirrorUrl && mirrorUrl.startsWith('http')) {
    pool.unshift({
      url: mirrorUrl,
      mimeType: 'audio/mp4',
      codecHint: 'aac',
      ext: 'm4a',
      bitrateKbps: 128,
      kind: 'direct',
      hasVideo: false,
      label: 'AAC Master',
      headers: { 'User-Agent': MOBILE_SAFARI_USER_AGENT },
    });
  }

  const ranked = selectBestRawAudioVariant(pool, {
    isStudioMaster: true,
    matchMethod: scInputs.length > 0 && !mirrorUrl ? 'soundcloud' : 'direct',
    matchedYoutubeId: youtubeId,
  });
  return ranked?.candidates || [];
}

/**
 * Clean, Fast Studio Master Identity Resolver (VideoId Handoff Architecture):
 * 1) Resolves the exact Official YouTube Music Art Track `matchedYoutubeId` via persistent cache,
 *    Odesli (3000ms cap), and Arabic/Maghrebi transliterated YT Music Search (Duration Lock ±4s + Negative Filter).
 * 2) Hands `matchedYoutubeId` cleanly to `downloadService.downloadTrack` (the exact proven single-stream
 *    `AAC Master` pipeline used by the app's native YouTube downloader — zero stale googlevideo.com URLs,
 *    zero dead Piped/Cobalt delays!).
 */
export async function resolveStudioMasterAudio(
  seed: MusicMatchSeed,
  signal?: AbortSignal,
  onStatus?: (ar: string, en: string) => void
): Promise<StudioMusicMatchResult> {
  const cacheKey = seed.sourceUrl.trim().toLowerCase();
  const cachedIdentity = await getCachedIdentity(cacheKey);

  let resolvedTitle = seed.title || cachedIdentity?.title || '';
  let resolvedArtist = cleanArtistName(seed.artist || cachedIdentity?.artist || '');
  let resolvedThumbnail = seed.thumbnail || cachedIdentity?.thumbnail || '';
  let resolvedDurationMs = seed.durationMs || cachedIdentity?.durationMs || 0;
  let chosenVideoId = cachedIdentity?.youtubeId;
  let method: NonNullable<RawAudioVariant['matchMethod']> = cachedIdentity?.method || 'normalized_search';
  let confidence = cachedIdentity?.confidence || 88;

  if (!chosenVideoId) {
    onStatus?.('جاري مطابقة النسخة الاستوديوهية الأصلية...', 'Matching official Studio Master...');

    const [odesliRes, searchRes, deezerRes] = await Promise.all([
      resolveViaOdesli(seed.sourceUrl, signal).catch(() => null),
      seed.title
        ? searchBestStudioMasterOnYTMusic(seed, signal).catch(() => null)
        : Promise.resolve(null),
      seed.title && (!seed.durationMs || !seed.thumbnail)
        ? enrichFromDeezerPublic(seed.title, seed.artist || '', signal).catch(() => null)
        : Promise.resolve(null),
    ]);

    if (signal?.aborted) {
      throw new Error('تم إلغاء عملية التحليل.');
    }

    resolvedTitle = resolvedTitle || odesliRes?.title || deezerRes?.title || searchRes?.track.title || 'Track';
    resolvedArtist = cleanArtistName(
      resolvedArtist || odesliRes?.artist || deezerRes?.artist || searchRes?.track.artist || 'Artist'
    );
    resolvedThumbnail =
      resolvedThumbnail || odesliRes?.thumbnail || deezerRes?.thumbnail || searchRes?.track.thumbnail || '';
    resolvedDurationMs =
      resolvedDurationMs || deezerRes?.durationMs || searchRes?.track.duration || 180000;

    let finalSearchRes = searchRes;
    const odesliYtId = odesliRes?.youtubeMusicId || odesliRes?.youtubeId;

    if (!odesliYtId && !finalSearchRes && resolvedTitle) {
      finalSearchRes = await searchBestStudioMasterOnYTMusic(
        {
          ...seed,
          title: resolvedTitle,
          artist: resolvedArtist,
          durationMs: resolvedDurationMs,
        },
        signal
      ).catch(() => null);
    }

    if (odesliRes?.youtubeMusicId) {
      chosenVideoId = odesliRes.youtubeMusicId;
      method = 'odesli';
      confidence = 99;
    } else if (finalSearchRes && finalSearchRes.score >= 340) {
      chosenVideoId = finalSearchRes.track.videoId;
      method = 'normalized_search';
      confidence = Math.min(97, Math.max(82, Math.round(finalSearchRes.score / 5.5)));
    } else if (odesliRes?.youtubeId) {
      chosenVideoId = odesliRes.youtubeId;
      method = 'odesli';
      confidence = 94;
    } else if (finalSearchRes?.track.videoId) {
      chosenVideoId = finalSearchRes.track.videoId;
      method = 'normalized_search';
      confidence = Math.min(92, Math.max(76, Math.round(finalSearchRes.score / 5.5)));
    }

    if (chosenVideoId) {
      saveCachedIdentity(cacheKey, {
        youtubeId: chosenVideoId,
        title: resolvedTitle,
        artist: resolvedArtist,
        thumbnail: resolvedThumbnail,
        durationMs: resolvedDurationMs,
        method,
        confidence,
        savedAt: Date.now(),
      }).catch(() => {});
    }
  }

  // Fast Path (99% of tracks): Hand matchedYoutubeId straight into the proven `downloadTrack` AAC Master pipeline!
  if (chosenVideoId) {
    return {
      title: resolvedTitle || 'Track',
      artist: resolvedArtist || 'Artist',
      album: seed.album,
      thumbnail: resolvedThumbnail,
      durationMs: resolvedDurationMs || 180000,
      matchedYoutubeId: chosenVideoId,
      confidence,
      method,
      bestAudio: {
        id: `yt_handoff_${chosenVideoId}`,
        label: 'AAC Master • Raw M4A',
        codec: 'aac',
        container: 'm4a',
        isStudioMaster: true,
        matchConfidence: confidence,
        matchMethod: method,
        matchedYoutubeId: chosenVideoId,
        candidates: [],
      },
    };
  }

  // Fallback only when no YouTube Art Track match exists at all: try SoundCloud full-track (3000ms cap)
  onStatus?.('جاري البحث في SoundCloud...', 'Searching SoundCloud...');
  const scInputs = await extractSoundCloudFallbackInputs(
    resolvedTitle,
    resolvedArtist,
    resolvedDurationMs,
    signal
  ).catch(() => []);

  const bestAudio = selectBestRawAudioVariant(scInputs, {
    isStudioMaster: true,
    matchConfidence: 82,
    matchMethod: 'soundcloud',
  });

  if (!bestAudio) {
    throw new Error('تعذر إيجاد نسخة صوتية مطابقة لهذا المسار حالياً.');
  }

  return {
    title: resolvedTitle || 'Track',
    artist: resolvedArtist || 'Artist',
    album: seed.album,
    thumbnail: resolvedThumbnail,
    durationMs: resolvedDurationMs || 180000,
    confidence: 82,
    method: 'soundcloud',
    bestAudio,
  };
}

import AsyncStorage from '@react-native-async-storage/async-storage';
import { useNetworkStore } from '../../services/networkService';
import type { Track } from '../../store/useAudioStore';
import { alignPlainTextToTimeline } from './dspAligner';
import {
  type LyricLine,
  type ParsedLyrics,
  parseLrc,
  parsePlainLyrics,
  parseVttOrSrt,
  parseYoutubeJson3,
  type YoutubeJson3Payload,
} from './lrcParser';
import {
  type SanitizedLyricsQuery,
  sanitizeTrackForLyrics,
  scoreLyricsCandidate,
} from './lyricsQueryCleaner';

const LYRICS_STORAGE_PREFIX = '@a7_lyrics_v2_';
const LYRICS_INDEX_KEY = '@a7_lyrics_lru_index_v2';
const MAX_RAM_ENTRIES = 60;
const MAX_DISK_ENTRIES = 80;
const CACHE_TTL_MS = 1000 * 60 * 60 * 24 * 30; // 30 days offline persistence
const YOUTUBE_ID_RE = /^[a-zA-Z0-9_-]{11}$/;
const PRIORITY_LANGS = new Set(['ar', 'fr', 'en', 'es', 'pt']);

export interface LrcLibRecord {
  id: number;
  name?: string;
  trackName?: string;
  artistName?: string;
  albumName?: string;
  duration?: number;
  instrumental?: boolean;
  plainLyrics?: string | null;
  syncedLyrics?: string | null;
}

export interface ManualLyricsCandidate {
  id: number;
  trackName: string;
  artistName: string;
  albumName: string;
  durationSec: number;
  durationLabel: string;
  synced: boolean;
  hasPlain: boolean;
  record: LrcLibRecord;
}

interface YtCaptionTrack {
  baseUrl?: string;
  languageCode?: string;
  kind?: string;
  vssId?: string;
}

// Bounded in-memory LRU caches (zero leak on long sessions)
const ramLyricsCache = new Map<string, ParsedLyrics | null>();
const inFlightRequests = new Map<string, Promise<ParsedLyrics | null>>();
const ramTranslationCache = new Map<string, string[]>();

function lruSet<T>(map: Map<string, T>, key: string, val: T, maxSize: number): void {
  if (map.has(key)) {
    map.delete(key);
  } else if (map.size >= maxSize) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, val);
}

function formatDurationLabel(sec: number): string {
  const s = Math.max(0, Math.round(sec || 0));
  if (s <= 0) return '';
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export function buildLyricsTrackKey(
  track: Pick<Track, 'videoId' | 'title' | 'artist'>
): string {
  const vid = (track.videoId || '').trim();
  if (vid && !vid.startsWith('resolve:') && !vid.startsWith('http')) {
    return `vid_${vid}`;
  }
  const sanitized = sanitizeTrackForLyrics(track.title || '', track.artist || '');
  const slug = (sanitized.scoringText || sanitized.displayQuery || 'unknown')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .slice(0, 48);
  return `meta_${slug}`;
}

async function fetchWithAbortTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  externalSignal?: AbortSignal
): Promise<Response | null> {
  if (externalSignal?.aborted) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onExternalAbort = () => controller.abort();
  externalSignal?.addEventListener('abort', onExternalAbort, { once: true });

  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}

async function readLyricsDiskCache(trackKey: string): Promise<ParsedLyrics | null> {
  try {
    const raw = await AsyncStorage.getItem(`${LYRICS_STORAGE_PREFIX}${trackKey}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ParsedLyrics;
    if (!parsed || !Array.isArray(parsed.lines)) return null;
    if (!parsed.manualSelection && Date.now() - (parsed.fetchedAt || 0) > CACHE_TTL_MS) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

async function writeLyricsDiskCache(trackKey: string, data: ParsedLyrics): Promise<void> {
  try {
    await AsyncStorage.setItem(`${LYRICS_STORAGE_PREFIX}${trackKey}`, JSON.stringify(data));
    // Maintain bounded disk LRU index so offline storage stays crisp & lightweight
    const rawIdx = await AsyncStorage.getItem(LYRICS_INDEX_KEY);
    const list: string[] = rawIdx ? JSON.parse(rawIdx) : [];
    const next = [trackKey, ...list.filter((k) => k !== trackKey)];
    if (next.length > MAX_DISK_ENTRIES) {
      const evicted = next.splice(MAX_DISK_ENTRIES);
      await AsyncStorage.multiRemove(evicted.map((k) => `${LYRICS_STORAGE_PREFIX}${k}`)).catch(() => {});
    }
    await AsyncStorage.setItem(LYRICS_INDEX_KEY, JSON.stringify(next));
  } catch {
    // Non-fatal storage guard
  }
}

// ─── Tier 1: LRCLIB Studio Synced Lyrics (Zero Server Load) ───

async function fetchLrcLibJson<T>(url: string, signal?: AbortSignal): Promise<T | null> {
  const res = await fetchWithAbortTimeout(
    url,
    { headers: { Accept: 'application/json' } },
    4800,
    signal
  );
  if (!res?.ok) return null;
  try {
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

function convertLrcLibRecord(record: LrcLibRecord, trackKey: string): ParsedLyrics | null {
  if (record.syncedLyrics?.trim()) {
    const parsed = parseLrc(record.syncedLyrics, trackKey, 'lrclib');
    if (parsed.lines.length > 0) return parsed;
  }
  if (record.plainLyrics?.trim()) {
    const parsed = parsePlainLyrics(record.plainLyrics, trackKey, 'plain');
    if (parsed.lines.length > 0) return parsed;
  }
  if (record.instrumental) {
    return {
      trackKey,
      synced: false,
      hasWordTimings: false,
      instrumental: true,
      source: 'lrclib',
      lines: [],
      plainText: '',
      fetchedAt: Date.now(),
    };
  }
  return null;
}

async function resolveFromLrcLib(
  track: Track,
  trackKey: string,
  sanitized: SanitizedLyricsQuery,
  signal?: AbortSignal
): Promise<{ synced: ParsedLyrics | null; plain: ParsedLyrics | null }> {
  const durationSec = Math.round((track.duration || 0) / 1000);
  let bestPlain: ParsedLyrics | null = null;

  // Step 1A: Fast exact match for non-live tracks with a trusted artist
  if (
    !sanitized.isLive &&
    !sanitized.artistWasNoisyChannel &&
    sanitized.cleanArtist &&
    sanitized.cleanTitle
  ) {
    const params = new URLSearchParams();
    params.set('track_name', sanitized.cleanTitle);
    params.set('artist_name', sanitized.cleanArtist);
    if (durationSec > 15 && durationSec < 1800) {
      params.set('duration', String(durationSec));
    }

    const exact = await fetchLrcLibJson<LrcLibRecord>(
      `https://lrclib.net/api/get?${params.toString()}`,
      signal
    );
    if (signal?.aborted) return { synced: null, plain: null };

    if (exact && scoreLyricsCandidate(exact, sanitized, durationSec, { enforceArtistGate: true }) >= 0) {
      const parsed = convertLrcLibRecord(exact, trackKey);
      if (parsed?.synced || parsed?.instrumental) {
        return { synced: parsed, plain: null };
      }
      if (parsed && parsed.lines.length > 0) {
        bestPlain = parsed;
      }
    }
  }

  // Step 1B: Top 2 sanitized fuzzy queries in parallel guarded by Strict Artist Identity Gate
  const variants = sanitized.fuzzyQueries.slice(0, 3);
  if (variants.length === 0) return { synced: null, plain: bestPlain };

  const batches = await Promise.all(
    variants.slice(0, 2).map((q) =>
      fetchLrcLibJson<LrcLibRecord[]>(
        `https://lrclib.net/api/search?q=${encodeURIComponent(q)}`,
        signal
      )
    )
  );
  if (signal?.aborted) return { synced: null, plain: null };

  const dedup = new Map<number, LrcLibRecord>();
  for (const list of batches) {
    if (!Array.isArray(list)) continue;
    for (const rec of list) {
      if (rec && typeof rec.id === 'number' && !dedup.has(rec.id)) {
        dedup.set(rec.id, rec);
      }
    }
  }

  const pickBest = (requireSynced: boolean): LrcLibRecord | null => {
    let bestRec: LrcLibRecord | null = null;
    let bestScore = -Infinity;
    for (const rec of dedup.values()) {
      if (requireSynced && !rec.syncedLyrics?.trim() && !rec.instrumental) continue;
      if (!requireSynced && !rec.plainLyrics?.trim()) continue;
      const sc = scoreLyricsCandidate(rec, sanitized, durationSec, { enforceArtistGate: true });
      if (sc > bestScore) {
        bestScore = sc;
        bestRec = rec;
      }
    }
    return bestScore >= (requireSynced ? 46 : 30) ? bestRec : null;
  };

  let bestSynced = pickBest(true);
  if (!bestSynced && variants.length > 2) {
    const extra = await fetchLrcLibJson<LrcLibRecord[]>(
      `https://lrclib.net/api/search?q=${encodeURIComponent(variants[2])}`,
      signal
    );
    if (signal?.aborted) return { synced: null, plain: null };
    if (Array.isArray(extra)) {
      for (const rec of extra) {
        if (rec && typeof rec.id === 'number' && !dedup.has(rec.id)) {
          dedup.set(rec.id, rec);
        }
      }
    }
    bestSynced = pickBest(true);
  }

  if (bestSynced) {
    const parsed = convertLrcLibRecord(bestSynced, trackKey);
    if (parsed && (parsed.synced || parsed.instrumental)) {
      if (sanitized.isLive) parsed.isLiveEstimated = true;
      return { synced: parsed, plain: bestPlain };
    }
  }

  if (!bestPlain) {
    const plainRec = pickBest(false);
    if (plainRec) {
      const parsedPlain = convertLrcLibRecord(plainRec, trackKey);
      if (parsedPlain && parsedPlain.lines.length > 0) {
        bestPlain = parsedPlain;
      }
    }
  }

  return { synced: null, plain: bestPlain };
}

// ─── Tier 2: YouTube Smart Timed Captions & Auto-Transcription (ASR) ───

function scoreYoutubeCaptionTrack(
  track: YtCaptionTrack,
  index: number,
  langHint: string | undefined,
  defaultIndex: number | undefined
): number {
  let score = 0;
  const isManual = track.kind !== 'asr';
  const lang = (track.languageCode || '').toLowerCase();
  const baseLang = lang.split(/[-_]/)[0] || '';

  // Strongly prefer human-authored captions, but gracefully allow YouTube ASR auto-transcription
  if (isManual) score += 100;
  if (langHint && (lang === langHint || lang.startsWith(`${langHint}-`) || baseLang === langHint)) {
    score += 65;
  }
  if (defaultIndex !== undefined && index === defaultIndex) {
    score += 30;
  }
  if (PRIORITY_LANGS.has(baseLang)) {
    score += 14;
  }
  if (track.vssId && !track.vssId.includes('t.')) {
    score += 4;
  }
  return score;
}

async function fetchYoutubeCaptionTracksForMode(
  videoId: string,
  langHint: string | undefined,
  mode: 'IOS' | 'ANDROID',
  signal?: AbortSignal
): Promise<{ tracks: YtCaptionTrack[]; defaultIndex?: number }> {
  const isIos = mode === 'IOS';
  const res = await fetchWithAbortTimeout(
    'https://www.youtube.com/youtubei/v1/player?prettyPrint=false',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': isIos
          ? 'com.google.ios.youtube/19.29.1 (iPhone16,2; U; CPU iOS 17_5_1 like Mac OS X;)'
          : 'com.google.android.youtube/19.29.37 (Linux; U; Android 14) gzip',
        'X-YouTube-Client-Name': isIos ? '5' : '3',
        'X-YouTube-Client-Version': isIos ? '19.29.1' : '19.29.37',
      },
      body: JSON.stringify({
        videoId,
        context: {
          client: isIos
            ? {
                clientName: 'IOS',
                clientVersion: '19.29.1',
                deviceMake: 'Apple',
                deviceModel: 'iPhone16,2',
                hl: langHint || 'en',
                gl: 'US',
              }
            : {
                clientName: 'ANDROID',
                clientVersion: '19.29.37',
                androidSdkVersion: 34,
                hl: langHint || 'en',
                gl: 'US',
              },
        },
      }),
    },
    5500,
    signal
  );

  if (!res?.ok) return { tracks: [] };
  const json = (await res.json().catch(() => null)) as any;
  const renderer = json?.captions?.playerCaptionsTracklistRenderer;
  return {
    tracks: Array.isArray(renderer?.captionTracks) ? renderer.captionTracks : [],
    defaultIndex: renderer?.audioTracks?.[0]?.defaultCaptionTrackIndex,
  };
}

const NON_SONG_VIDEO_TITLE_RE =
  /\b(?:interview|podcast|talks?\s+about|explains?|behind\s+the|making\s+of|documentary|review|reaction|commentary|q\s*&\s*a|story\s+behind|meaning\s+explained|breakdown|press\s+conference|conversation|radio\s+show|episode|ep\.?\s*\d+)\b/i;

const SPOKEN_INTERVIEW_FILLER_RE =
  /\b(?:uh+|um+|you\s+know|kind\s+of|sort\s+of|as\s+far\s+as|basically|i\s+mean|actually|honestly|in\s+terms\s+of)\b/gi;

/**
 * Rejects YouTube ASR transcripts that clearly come from spoken interviews, podcasts,
 * or commentary videos instead of actual sung song lyrics.
 */
function looksLikeSpokenInterviewTranscript(lines: readonly LyricLine[]): boolean {
  if (!lines || lines.length === 0) return true;
  const sample = lines.slice(0, 14).map((l) => l.text || '').join(' ');
  const fillerHits = (sample.match(SPOKEN_INTERVIEW_FILLER_RE) || []).length;
  if (fillerHits >= 2) return true;

  const avgLen =
    lines.slice(0, 12).reduce((acc, l) => acc + (l.text || '').trim().length, 0) /
    Math.max(1, Math.min(12, lines.length));
  // Spoken prose monologues average very long multi-clause lines with frequent commas/filler
  const commaCount = (sample.match(/,/g) || []).length;
  if (avgLen > 68 && commaCount >= 5) return true;

  return false;
}

async function resolveFromYoutubeCaptionsOrAsr(
  videoId: string,
  trackKey: string,
  langHint: string | undefined,
  signal?: AbortSignal
): Promise<ParsedLyrics | null> {
  if (!YOUTUBE_ID_RE.test(videoId)) return null;

  let tracks: YtCaptionTrack[] = [];
  let defaultIndex: number | undefined;

  for (const mode of ['IOS', 'ANDROID'] as const) {
    if (signal?.aborted) return null;
    const res = await fetchYoutubeCaptionTracksForMode(videoId, langHint, mode, signal);
    if (res.tracks.length > 0) {
      tracks = res.tracks;
      defaultIndex = res.defaultIndex;
      break;
    }
  }

  if (tracks.length > 0) {
    const ranked = tracks
      .map((t, idx) => ({
        track: t,
        score: scoreYoutubeCaptionTrack(t, idx, langHint, defaultIndex),
      }))
      .filter((entry) => Boolean(entry.track.baseUrl))
      .sort((a, b) => b.score - a.score);

    for (const candidate of ranked.slice(0, 2)) {
      if (signal?.aborted) return null;
      const baseUrl = candidate.track.baseUrl!;
      const isAsr = candidate.track.kind === 'asr';
      const lang = candidate.track.languageCode || 'und';

      // Primary: fmt=json3 (millisecond timestamps + word offsets, ~10KB payload)
      const json3Url = baseUrl.includes('fmt=')
        ? baseUrl.replace(/fmt=[^&]+/, 'fmt=json3')
        : `${baseUrl}&fmt=json3`;

      const jsonRes = await fetchWithAbortTimeout(
        json3Url,
        { headers: { Accept: 'application/json,text/plain,*/*' } },
        4500,
        signal
      );

      if (jsonRes?.ok) {
        const payload = (await jsonRes.json().catch(() => null)) as YoutubeJson3Payload | null;
        if (payload?.events?.length) {
          const parsed = parseYoutubeJson3(
            payload,
            trackKey,
            isAsr ? 'youtube-asr' : 'youtube-captions',
            isAsr
          );
          if (parsed.lines.length >= 2 && (!isAsr || !looksLikeSpokenInterviewTranscript(parsed.lines))) {
            parsed.language = lang;
            return parsed;
          }
        }
      }

      // Secondary: fmt=vtt
      const vttUrl = baseUrl.includes('fmt=')
        ? baseUrl.replace(/fmt=[^&]+/, 'fmt=vtt')
        : `${baseUrl}&fmt=vtt`;

      const vttRes = await fetchWithAbortTimeout(
        vttUrl,
        { headers: { Accept: 'text/vtt,text/plain,*/*' } },
        4000,
        signal
      );
      if (vttRes?.ok) {
        const vttText = await vttRes.text().catch(() => '');
        if (vttText.includes('-->')) {
          const parsed = parseVttOrSrt(
            vttText,
            trackKey,
            isAsr ? 'youtube-asr' : 'youtube-captions'
          );
          if (parsed.lines.length >= 2 && (!isAsr || !looksLikeSpokenInterviewTranscript(parsed.lines))) {
            parsed.language = lang;
            return parsed;
          }
        }
      }
    }
  }

  return null;
}

// ─── Tier 3: YouTube Music Official Lyrics Tab (`youtubei/v1/next` -> `MPLYt_...` `browse`) ───

async function resolveFromYoutubeMusicOfficialLyrics(
  videoId: string,
  trackKey: string,
  signal?: AbortSignal
): Promise<ParsedLyrics | null> {
  if (!YOUTUBE_ID_RE.test(videoId)) return null;

  const clientContext = {
    client: {
      clientName: 'WEB_REMIX',
      clientVersion: '1.20250101.01.00',
      hl: 'en',
      gl: 'US',
    },
  };

  const nextRes = await fetchWithAbortTimeout(
    'https://music.youtube.com/youtubei/v1/next?prettyPrint=false',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-YouTube-Client-Name': '67',
        'X-YouTube-Client-Version': '1.20250101.01.00',
      },
      body: JSON.stringify({ videoId, context: clientContext }),
    },
    4500,
    signal
  );

  if (!nextRes?.ok) return null;
  const nextJson = await nextRes.json().catch(() => null);
  const tabs: any[] =
    nextJson?.contents?.singleColumnMusicWatchNextResultsRenderer?.tabbedRenderer
      ?.watchNextTabbedResultsRenderer?.tabs ?? [];

  let lyricsBrowseId = '';
  for (const tab of tabs) {
    const bid = tab?.tabRenderer?.endpoint?.browseEndpoint?.browseId;
    if (typeof bid === 'string' && bid.startsWith('MPLYt')) {
      lyricsBrowseId = bid;
      break;
    }
  }
  if (!lyricsBrowseId || signal?.aborted) return null;

  const browseRes = await fetchWithAbortTimeout(
    'https://music.youtube.com/youtubei/v1/browse?prettyPrint=false',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-YouTube-Client-Name': '67',
        'X-YouTube-Client-Version': '1.20250101.01.00',
      },
      body: JSON.stringify({ browseId: lyricsBrowseId, context: clientContext }),
    },
    4500,
    signal
  );

  if (!browseRes?.ok) return null;
  const browseJson = await browseRes.json().catch(() => null);
  const runs: Array<{ text?: string }> =
    browseJson?.contents?.sectionListRenderer?.contents?.[0]?.musicDescriptionShelfRenderer
      ?.description?.runs ?? [];

  const fullText = runs.map((r) => r?.text || '').join('').trim();
  if (!fullText || fullText.length < 16) return null;

  const parsed = parsePlainLyrics(fullText, trackKey, 'youtube-music');
  return parsed.lines.length >= 2 ? parsed : null;
}

// ─── Tier 2B: YouTube Lyric-Video Caption Bridge (for Official Audio uploads missing captions) ───

function parseYoutubeDurationLabelSec(label: string): number {
  const parts = (label || '').trim().split(':').map((n) => Number.parseInt(n, 10));
  if (parts.some((n) => Number.isNaN(n))) return 0;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 0;
}

async function resolveFromYoutubeLyricVideoBridge(
  sanitized: SanitizedLyricsQuery,
  originalVideoId: string,
  durationSec: number,
  trackKey: string,
  signal?: AbortSignal
): Promise<ParsedLyrics | null> {
  const qBase = sanitized.displayQuery || sanitized.cleanTitle;
  if (!qBase || qBase.length < 3) return null;

  const searchRes = await fetchWithAbortTimeout(
    'https://www.youtube.com/youtubei/v1/search?prettyPrint=false',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-YouTube-Client-Name': '1',
        'X-YouTube-Client-Version': '2.20250101.00.00',
      },
      body: JSON.stringify({
        query: `${qBase} lyrics`,
        context: {
          client: {
            clientName: 'WEB',
            clientVersion: '2.20250101.00.00',
            hl: sanitized.languageHint || 'en',
            gl: 'US',
          },
        },
      }),
    },
    4800,
    signal
  );

  if (!searchRes?.ok || signal?.aborted) return null;
  const json = await searchRes.json().catch(() => null);
  const sections: any[] =
    json?.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer
      ?.contents ?? [];

  const cleanTitleTokens = (sanitized.cleanTitle || '')
    .toLowerCase()
    .replace(/[^a-z0-9\u0600-\u06FF\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3);

  const candidateIds: string[] = [];
  for (const sec of sections) {
    const items: any[] = sec?.itemSectionRenderer?.contents ?? [];
    for (const item of items) {
      const vr = item?.videoRenderer;
      const vid = typeof vr?.videoId === 'string' ? vr.videoId.trim() : '';
      if (!YOUTUBE_ID_RE.test(vid) || vid === originalVideoId) continue;

      const candTitle: string =
        vr?.title?.runs?.map((r: any) => r?.text || '').join('') ||
        vr?.title?.simpleText ||
        '';
      // Strictly reject interviews, podcasts, reviews, reactions, and commentary uploads
      if (NON_SONG_VIDEO_TITLE_RE.test(candTitle)) continue;

      // Require the candidate title to share at least one core token with the song title
      if (cleanTitleTokens.length > 0) {
        const lowCand = candTitle.toLowerCase();
        const titleMatched = cleanTitleTokens.some((tok) => lowCand.includes(tok));
        if (!titleMatched) continue;
      }

      const durText = vr?.lengthText?.simpleText || '';
      const candDur = parseYoutubeDurationLabelSec(durText);
      // Enforce reasonable duration proximity (±22s) so we never pull a 1-hour mix or short clip
      if (durationSec > 20 && candDur > 0 && Math.abs(candDur - durationSec) > 22) {
        continue;
      }
      if (!candidateIds.includes(vid)) {
        candidateIds.push(vid);
        if (candidateIds.length >= 2) break;
      }
    }
    if (candidateIds.length >= 2) break;
  }

  for (const altVid of candidateIds) {
    if (signal?.aborted) return null;
    const hit = await resolveFromYoutubeCaptionsOrAsr(
      altVid,
      trackKey,
      sanitized.languageHint,
      signal
    );
    if (hit && hit.lines.length >= 3) {
      return hit;
    }
  }
  return null;
}

// ─── Tier 3B: Lyrics.ovh Lightweight Plain Lyrics Fallback ───

async function resolveFromLyricsOvh(
  sanitized: SanitizedLyricsQuery,
  trackKey: string,
  signal?: AbortSignal
): Promise<ParsedLyrics | null> {
  if (!sanitized.cleanArtist || !sanitized.cleanTitle || sanitized.artistWasNoisyChannel) {
    return null;
  }
  const url = `https://api.lyrics.ovh/v1/${encodeURIComponent(
    sanitized.cleanArtist
  )}/${encodeURIComponent(sanitized.cleanTitle)}`;
  const res = await fetchWithAbortTimeout(
    url,
    { headers: { Accept: 'application/json' } },
    3500,
    signal
  );
  if (!res?.ok) return null;
  const data = (await res.json().catch(() => null)) as { lyrics?: string } | null;
  const rawText = (data?.lyrics || '').trim();
  if (!rawText || rawText.length < 24) return null;
  const cleaned = rawText.replace(/^Paroles de la chanson .+?\n/i, '').trim();
  const parsed = parsePlainLyrics(cleaned, trackKey, 'lyrics-ovh');
  return parsed.lines.length >= 3 ? parsed : null;
}

// ─── Public Smart Multi-Tier Lyrics API ───

export function getCachedLyricsSync(track: Track | null | undefined): ParsedLyrics | null | undefined {
  if (!track) return undefined;
  const key = buildLyricsTrackKey(track);
  return ramLyricsCache.has(key) ? ramLyricsCache.get(key) : undefined;
}

/**
 * Smart 4-Tier Zero-Bloat Lyrics & YouTube Auto-Transcription Resolver:
 * - Tier 0: 0ms RAM LRU + Offline AsyncStorage Cache
 * - Tier 1: LRCLIB Studio Synced Lyrics (Sanitized + Strict Artist Identity Gate)
 * - Tier 2: YouTube Smart Timed Captions & Server-Computed Auto-Transcription (ASR JSON3/VTT)
 * - Tier 3: YouTube Music Official Lyrics Tab + LRCLIB Plain Lyrics Fallback
 */
export async function resolveTrackLyricsAsync(
  track: Track,
  options?: { forceRefresh?: boolean; signal?: AbortSignal }
): Promise<ParsedLyrics | null> {
  const trackKey = buildLyricsTrackKey(track);
  const forceRefresh = Boolean(options?.forceRefresh);
  const signal = options?.signal;

  // Tier 0A: 0ms RAM LRU hit
  if (!forceRefresh && ramLyricsCache.has(trackKey)) {
    return ramLyricsCache.get(trackKey) ?? null;
  }

  // Coalesce identical concurrent fetches
  if (!forceRefresh && inFlightRequests.has(trackKey)) {
    return inFlightRequests.get(trackKey)!;
  }

  const work = (async (): Promise<ParsedLyrics | null> => {
    // Tier 0B: Persistent Offline Disk Cache (works 100% offline!)
    if (!forceRefresh) {
      const diskHit = await readLyricsDiskCache(trackKey);
      if (diskHit) {
        lruSet(ramLyricsCache, trackKey, diskHit, MAX_RAM_ENTRIES);
        return diskHit;
      }
    }

    if (signal?.aborted) return null;

    // Strictly skip all network tiers when device is offline
    if (!useNetworkStore.getState().isOnline) {
      return null;
    }

    const sanitized = sanitizeTrackForLyrics(track.title || '', track.artist || '');
    const cleanVideoId = (track.videoId || '').trim();
    const durationSec = Math.round((track.duration || 0) / 1000);

    // Tier 1: Studio Synced Lyrics (LRCLIB)
    const lrcResult = await resolveFromLrcLib(track, trackKey, sanitized, signal);
    if (signal?.aborted) return null;

    if (lrcResult.synced && (lrcResult.synced.lines.length > 0 || lrcResult.synced.instrumental)) {
      lruSet(ramLyricsCache, trackKey, lrcResult.synced, MAX_RAM_ENTRIES);
      writeLyricsDiskCache(trackKey, lrcResult.synced).catch(() => {});
      return lrcResult.synced;
    }

    // Tier 2A: Direct YouTube Timed Captions / Verified ASR on the exact track videoId
    if (YOUTUBE_ID_RE.test(cleanVideoId)) {
      const ytCaptions = await resolveFromYoutubeCaptionsOrAsr(
        cleanVideoId,
        trackKey,
        sanitized.languageHint,
        signal
      );
      if (signal?.aborted) return null;

      if (ytCaptions && ytCaptions.lines.length >= 2) {
        lruSet(ramLyricsCache, trackKey, ytCaptions, MAX_RAM_ENTRIES);
        writeLyricsDiskCache(trackKey, ytCaptions).catch(() => {});
        return ytCaptions;
      }
    }

    // Tier 2B: Official Studio Plain Lyrics FIRST (LRCLIB Plain -> YouTube Music Official -> Lyrics.ovh)
    // Auto-aligned mathematically in <1ms (0 MB RAM) — far cleaner & more accurate than random search ASR!
    let plainCandidate: ParsedLyrics | null = lrcResult.plain;

    if (!plainCandidate && YOUTUBE_ID_RE.test(cleanVideoId)) {
      plainCandidate = await resolveFromYoutubeMusicOfficialLyrics(
        cleanVideoId,
        trackKey,
        signal
      );
      if (signal?.aborted) return null;
    }

    if (!plainCandidate) {
      plainCandidate = await resolveFromLyricsOvh(sanitized, trackKey, signal);
      if (signal?.aborted) return null;
    }

    if (plainCandidate && plainCandidate.lines.length > 0) {
      const paced = alignPlainTextToTimeline(plainCandidate.plainText, durationSec, {
        trackKey,
        source: plainCandidate.source,
        language: plainCandidate.language,
      });
      if (paced.lines.length > 0) {
        lruSet(ramLyricsCache, trackKey, paced, MAX_RAM_ENTRIES);
        writeLyricsDiskCache(trackKey, paced).catch(() => {});
        return paced;
      }
    }

    // Tier 3 (Final Fallback): YouTube Lyric-Video Caption Bridge (strictly rejects interviews/podcasts)
    const bridgedCaptions = await resolveFromYoutubeLyricVideoBridge(
      sanitized,
      cleanVideoId,
      durationSec,
      trackKey,
      signal
    );
    if (signal?.aborted) return null;
    if (bridgedCaptions && bridgedCaptions.lines.length >= 3) {
      lruSet(ramLyricsCache, trackKey, bridgedCaptions, MAX_RAM_ENTRIES);
      writeLyricsDiskCache(trackKey, bridgedCaptions).catch(() => {});
      return bridgedCaptions;
    }

    // Cache negative result in RAM for this session so re-opening doesn't hammer APIs
    lruSet(ramLyricsCache, trackKey, null, MAX_RAM_ENTRIES);
    return null;
  })().finally(() => {
    inFlightRequests.delete(trackKey);
  });

  inFlightRequests.set(trackKey, work);
  return work;
}

export async function searchManualLyricsCandidates(
  rawQuery: string,
  targetDurationSec: number = 0,
  signal?: AbortSignal
): Promise<ManualLyricsCandidate[]> {
  const cleaned = rawQuery.trim();
  if (cleaned.length < 2 || !useNetworkStore.getState().isOnline) return [];

  const records = await fetchLrcLibJson<LrcLibRecord[]>(
    `https://lrclib.net/api/search?q=${encodeURIComponent(cleaned)}`,
    signal
  );
  if (!records || records.length === 0) return [];

  const queryInfo = sanitizeTrackForLyrics(cleaned, '');
  const seen = new Set<number>();
  const ranked: { score: number; item: ManualLyricsCandidate }[] = [];

  for (const rec of records) {
    if (seen.has(rec.id)) continue;
    if (!rec.syncedLyrics && !rec.plainLyrics) continue;
    seen.add(rec.id);

    const dur = typeof rec.duration === 'number' ? Math.round(rec.duration) : 0;
    const score = scoreLyricsCandidate(rec, queryInfo, targetDurationSec, {
      enforceArtistGate: false,
    });
    ranked.push({
      score,
      item: {
        id: rec.id,
        trackName: (rec.trackName || rec.name || 'Untitled').trim(),
        artistName: (rec.artistName || 'Unknown Artist').trim(),
        albumName: (rec.albumName || '').trim(),
        durationSec: dur,
        durationLabel: formatDurationLabel(dur),
        synced: Boolean(rec.syncedLyrics?.trim()),
        hasPlain: Boolean(rec.plainLyrics?.trim()),
        record: rec,
      },
    });
  }

  ranked.sort((a, b) => {
    if (a.item.synced !== b.item.synced) return a.item.synced ? -1 : 1;
    return b.score - a.score;
  });

  return ranked.slice(0, 8).map((r) => r.item);
}

export async function saveManualLyricsCandidate(
  track: Track,
  candidate: ManualLyricsCandidate
): Promise<ParsedLyrics | null> {
  const trackKey = buildLyricsTrackKey(track);
  let parsed = convertLrcLibRecord(candidate.record, trackKey);
  if (!parsed || parsed.lines.length === 0) return null;

  if (!parsed.synced && parsed.plainText) {
    const durationSec = Math.round((track.duration || 0) / 1000);
    parsed = alignPlainTextToTimeline(parsed.plainText, durationSec, {
      trackKey,
      source: parsed.source,
    });
  }

  parsed.manualSelection = true;
  parsed.offsetMs = 0;
  lruSet(ramLyricsCache, trackKey, parsed, MAX_RAM_ENTRIES);
  await writeLyricsDiskCache(trackKey, parsed);
  return parsed;
}

/**
 * Permanently saves user-pasted lyrics (supports both raw LRC timestamps and plain text
 * auto-paced via pure math) directly to offline AsyncStorage cache for 0ms instant reload.
 */
export async function saveCustomPastedLyrics(
  track: Track,
  rawText: string
): Promise<ParsedLyrics | null> {
  const cleaned = (rawText || '').trim();
  if (cleaned.length < 4) return null;

  const trackKey = buildLyricsTrackKey(track);
  const hasLrcTimestamps = /\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]/.test(cleaned);
  let parsed: ParsedLyrics;

  if (hasLrcTimestamps) {
    parsed = parseLrc(cleaned, trackKey, 'manual-studio');
  } else {
    const durationSec = Math.round((track.duration || 0) / 1000);
    parsed = alignPlainTextToTimeline(cleaned, durationSec, {
      trackKey,
      source: 'manual-studio',
    });
  }

  if (parsed.lines.length === 0) return null;
  parsed.manualSelection = true;
  parsed.offsetMs = 0;
  lruSet(ramLyricsCache, trackKey, parsed, MAX_RAM_ENTRIES);
  await writeLyricsDiskCache(trackKey, parsed);
  return parsed;
}

export async function saveLyricsSyncOffset(
  track: Track,
  offsetMs: number
): Promise<void> {
  const trackKey = buildLyricsTrackKey(track);
  const current = ramLyricsCache.get(trackKey) || (await readLyricsDiskCache(trackKey));
  if (!current) return;
  const updated: ParsedLyrics = { ...current, offsetMs };
  lruSet(ramLyricsCache, trackKey, updated, MAX_RAM_ENTRIES);
  await writeLyricsDiskCache(trackKey, updated);
}

/**
 * Lightweight on-demand line translation (ONLY invoked when user taps Translate).
 * Uses compact chunked requests with `AbortSignal` and in-memory caching.
 */
export async function translateLyricsLinesAsync(
  trackKey: string,
  lines: readonly LyricLine[],
  targetLang: string,
  signal?: AbortSignal
): Promise<string[] | null> {
  if (lines.length === 0 || !useNetworkStore.getState().isOnline) return null;

  const cacheKey = `${trackKey}::${targetLang}`;
  const cached = ramTranslationCache.get(cacheKey);
  if (cached && cached.length === lines.length) {
    return cached;
  }

  const out: string[] = new Array(lines.length).fill('');
  const chunkSize = 24;

  try {
    for (let start = 0; start < lines.length; start += chunkSize) {
      if (signal?.aborted) return null;
      const slice = lines.slice(start, start + chunkSize);
      const joined = slice.map((l) => l.text.replace(/\n/g, ' ')).join('\n');

      const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(
        targetLang
      )}&dt=t&q=${encodeURIComponent(joined)}`;

      const res = await fetchWithAbortTimeout(
        url,
        { headers: { Accept: 'application/json' } },
        5000,
        signal
      );
      if (!res?.ok) return null;
      const data = await res.json().catch(() => null);
      if (!Array.isArray(data?.[0])) return null;

      const translatedBlob = data[0]
        .map((seg: any) => (typeof seg?.[0] === 'string' ? seg[0] : ''))
        .join('');
      const parts = translatedBlob.split('\n');
      for (let i = 0; i < slice.length; i++) {
        out[start + i] = (parts[i] ?? '').trim();
      }
    }

    lruSet(ramTranslationCache, cacheKey, out, 40);
    return out;
  } catch {
    return null;
  }
}

export function detectSmartTranslationTarget(lines: readonly LyricLine[], isArUi: boolean): string {
  const sample = lines
    .slice(0, 8)
    .map((l) => l.text)
    .join(' ');
  const hasArabic = /[\u0600-\u06FF]/.test(sample);
  if (hasArabic) return 'en';
  return isArUi ? 'ar' : 'ar';
}

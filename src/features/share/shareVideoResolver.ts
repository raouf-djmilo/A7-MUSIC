import {
  isValidYouTubeId,
  MOBILE_SAFARI_USER_AGENT,
} from '../../services/streamProbeService';
import { cleanArtistName } from '../../services/youtubeMusicService';
import { resolveViaSilentFallback } from '../downloads/extractors/silentFallbackResolver';
import type { Track } from '../../store/useAudioStore';

export interface ShareMediaStreamTarget {
  uri: string;
  headers?: Record<string, string>;
  qualityLabel?: string;
}

export interface YouTubeClipExportPlan {
  mode: 'dash' | 'muxed' | 'audio_only';
  videoUrl?: string;
  videoContentLength?: number;
  audioUrl?: string;
  audioContentLength?: number;
  headers: Record<string, string>;
  qualityLabel: string;
}

export interface ResolvedShareClipMedia {
  /** Resolved YouTube ID for live online Video/Audio preview (may be bridged Official MV ID) */
  youtubeVideoId: string | null;
  /** True when a real motion video exists (local MP4 OR non-static YouTube video) */
  hasVideo: boolean;
  /** True when the track is audio-only / static YouTube Art Track -> defaults to Cover + Audio mode */
  isStaticArtTrack: boolean;
  /** Local offline MP4 path (plays in native expo-video with ZERO 403) */
  localVideoUri: string | null;
  /** Local offline audio path or direct non-googlevideo HTTP 200 audio URL */
  directAudioSource: ShareMediaStreamTarget | null;
  durationSec?: number;
  qualityLabel?: string;
  usedOfficialVideoBridge?: boolean;
}

const BROWSER_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36';
const VISIONOS_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15';
const IOS_YT_UA =
  'com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X)';
const ANDROID_UA =
  'com.google.android.youtube/20.10.38 (Linux; U; Android 14; en_US; Pixel 8 Pro) gzip';
const ANDROID_VR_UA =
  'com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip';

let cachedVisitorData: { value: string; expiresAt: number } | null = null;
const resolvedClipCache = new Map<string, { data: ResolvedShareClipMedia; expiresAt: number }>();

async function fetchFastYouTubeVisitorData(signal?: AbortSignal): Promise<string> {
  if (cachedVisitorData && cachedVisitorData.expiresAt > Date.now()) {
    return cachedVisitorData.value;
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 3200);
  const onAbort = () => ctrl.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const res = await fetch('https://www.youtube.com/sw.js_data', {
      signal: ctrl.signal,
      headers: { 'User-Agent': BROWSER_UA, 'Accept-Language': 'en-US,en;q=0.9' },
    });
    if (res.ok) {
      const txt = await res.text();
      const m = txt.match(/"(Cg[a-zA-Z0-9_%=-]{20,})"/);
      if (m?.[1]) {
        cachedVisitorData = { value: m[1], expiresAt: Date.now() + 10 * 60 * 1000 };
        return m[1];
      }
    }
  } catch {
    // Best-effort visitor data fetch
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
  return cachedVisitorData?.value || '';
}

async function fetchJsonWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<any | null> {
  if (signal?.aborted) return null;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const onAbort = () => ctrl.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const res = await fetch(url, { ...init, signal: ctrl.signal });
    if (!res.ok) return null;
    return await res.json().catch(() => null);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

/**
 * Verifies a remote stream is NOT PO-Token 403-trapped past 1 MB by probing a tiny 4 KB Range
 * past byte 1.5 MB (or near the tail for shorter files).
 */
async function verifyDownloadablePast1MB(
  url: string,
  headers: Record<string, string>,
  contentLength?: number,
  signal?: AbortSignal
): Promise<boolean> {
  if (!url || !url.startsWith('http') || signal?.aborted) return false;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 3600);
  const onAbort = () => ctrl.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const clen = Number(contentLength || 0);
    const probeEnd = clen > 1_800_000 ? 1_600_000 : clen > 8192 ? clen - 1 : 65_535;
    const probeStart = Math.max(0, probeEnd - 4095);
    const res = await fetch(url, {
      method: 'GET',
      signal: ctrl.signal,
      headers: { ...headers, Range: `bytes=${probeStart}-${probeEnd}` },
    });
    return res.status === 206 || res.status === 200;
  } catch {
    return false;
  } finally {
    ctrl.abort();
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

async function fetchYouTubeVideoMeta(
  videoId: string,
  signal?: AbortSignal
): Promise<{ ok: boolean; durationSec?: number; isStaticArtTrack: boolean }> {
  const json = await fetchJsonWithTimeout(
    'https://www.youtube.com/youtubei/v1/player?prettyPrint=false',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': IOS_YT_UA,
        'X-YouTube-Client-Name': '5',
        'X-YouTube-Client-Version': '20.03.2',
      },
      body: JSON.stringify({
        videoId,
        context: {
          client: {
            clientName: 'IOS',
            clientVersion: '20.03.2',
            deviceMake: 'Apple',
            deviceModel: 'iPhone16,2',
            osName: 'iPhone',
            osVersion: '18.2.0.22C152',
            hl: 'en',
            gl: 'US',
          },
        },
        contentCheckOk: true,
        racyCheckOk: true,
      }),
    },
    4500,
    signal
  );

  if (!json || json?.playabilityStatus?.status !== 'OK') {
    return { ok: false, isStaticArtTrack: false };
  }

  const vd = json.videoDetails || {};
  const len = Number(vd.lengthSeconds || 0);
  const author = String(vd.author || '');
  const desc = String(vd.shortDescription || '');
  const isStaticArtTrack =
    /\s-\s*Topic$/i.test(author) ||
    desc.includes('Auto-generated by YouTube') ||
    desc.startsWith('Provided to YouTube by');

  return {
    ok: true,
    durationSec: len > 5 ? len : undefined,
    isStaticArtTrack,
  };
}

async function searchOfficialMusicVideoId(
  track: Track,
  excludeId: string,
  signal?: AbortSignal
): Promise<string | null> {
  const title = (track.title || '').trim();
  const artist = cleanArtistName(track.artist || '');
  if (!title) return null;

  const json = await fetchJsonWithTimeout(
    'https://www.youtube.com/youtubei/v1/search?prettyPrint=false',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-YouTube-Client-Name': '1',
        'X-YouTube-Client-Version': '2.20250101.00.00',
      },
      body: JSON.stringify({
        query: `${artist} ${title} official video`.trim(),
        context: {
          client: {
            clientName: 'WEB',
            clientVersion: '2.20250101.00.00',
            hl: 'en',
            gl: 'US',
          },
        },
      }),
    },
    4200,
    signal
  );

  const sections: any[] =
    json?.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents ?? [];

  for (const sec of sections) {
    const items: any[] = sec?.itemSectionRenderer?.contents ?? [];
    for (const item of items) {
      const vr = item?.videoRenderer;
      const vid = typeof vr?.videoId === 'string' ? vr.videoId.trim() : '';
      if (!isValidYouTubeId(vid) || vid === excludeId) continue;
      const candTitle =
        vr?.title?.runs?.map((r: any) => r?.text || '').join('') || vr?.title?.simpleText || '';
      if (/\b(?:interview|reaction|review|podcast|1\s*hour|loop|slowed|karaoke|instrumental)\b/i.test(candTitle)) {
        continue;
      }
      return vid;
    }
  }
  return null;
}

/**
 * Zero-403 Dual-Mode Clip Media Resolver (`Video` | `Cover + Audio`):
 * - NEVER feeds PO-token-locked `googlevideo.com` URLs to iOS `AVPlayer` (eliminates CoreMedia -12660 HTTP 403!).
 * - Uses native `expo-video` (`AVPlayer`) for offline `file://` media & verified non-YouTube streams.
 * - Uses YouTube's official WebView IFrame player (`youtubeVideoId`) for instant, 0-403 online Video & Audio preview!
 * - Auto-bridges Official Music Videos for static `- Topic` Art Tracks, and seamlessly falls back to `Cover + Audio`
 *   when a song has no motion video.
 */
export async function resolveShareClipMediaForTrack(
  track: Track,
  localFiles: { videoLocalUri?: string | null; audioLocalUri?: string | null },
  isOnline: boolean,
  signal?: AbortSignal
): Promise<ResolvedShareClipMedia> {
  const rawId = (track.videoId || '').trim();
  const localVid = localFiles.videoLocalUri || (track.videoUrl?.startsWith('file://') ? track.videoUrl : null);
  const localAud = localFiles.audioLocalUri || (track.audioUrl?.startsWith('file://') ? track.audioUrl : null);
  const nonYtDirectAudio =
    track.audioUrl &&
    track.audioUrl.startsWith('http') &&
    !track.audioUrl.includes('googlevideo.com')
      ? { uri: track.audioUrl, headers: { 'User-Agent': MOBILE_SAFARI_USER_AGENT }, qualityLabel: 'Audio' }
      : null;

  // 0. Instant 0ms Offline Local Video
  if (localVid) {
    return {
      youtubeVideoId: isValidYouTubeId(rawId) ? rawId : null,
      hasVideo: true,
      isStaticArtTrack: false,
      localVideoUri: localVid,
      directAudioSource: localAud
        ? { uri: localAud, qualityLabel: 'Offline Audio' }
        : { uri: localVid, qualityLabel: 'Offline Audio' },
      durationSec: track.duration ? Math.round(track.duration / 1000) : undefined,
      qualityLabel: 'Offline HD',
    };
  }

  // Offline without downloaded video -> immediately open Cover + Audio mode!
  if (!isOnline) {
    return {
      youtubeVideoId: null,
      hasVideo: false,
      isStaticArtTrack: true,
      localVideoUri: null,
      directAudioSource: localAud ? { uri: localAud, qualityLabel: 'Offline AAC' } : null,
      durationSec: track.duration ? Math.round(track.duration / 1000) : undefined,
      qualityLabel: 'Offline Audio',
    };
  }

  const cacheKey = rawId || `${track.artist || ''}_${track.title || ''}`;
  const cached = resolvedClipCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return {
      ...cached.data,
      directAudioSource: localAud
        ? { uri: localAud, qualityLabel: 'Local AAC' }
        : cached.data.directAudioSource,
    };
  }

  let youtubeVideoId: string | null = isValidYouTubeId(rawId) ? rawId : null;
  let durationSec = track.duration ? Math.round(track.duration / 1000) : undefined;
  let isStaticArtTrack = false;
  let hasVideo = Boolean(youtubeVideoId);
  let usedBridge = false;

  if (youtubeVideoId) {
    const meta = await fetchYouTubeVideoMeta(youtubeVideoId, signal);
    if (meta.durationSec) durationSec = meta.durationSec;
    isStaticArtTrack = meta.isStaticArtTrack;

    // If this track is a static YouTube Topic Art Track (just a static square cover),
    // try bridging to the Official Music Video so the user gets real motion video too!
    if (isStaticArtTrack && !signal?.aborted) {
      const mvId = await searchOfficialMusicVideoId(track, youtubeVideoId, signal).catch(() => null);
      if (mvId && !signal?.aborted) {
        const mvMeta = await fetchYouTubeVideoMeta(mvId, signal);
        if (mvMeta.ok && !mvMeta.isStaticArtTrack) {
          youtubeVideoId = mvId;
          isStaticArtTrack = false;
          hasVideo = true;
          usedBridge = true;
          if (mvMeta.durationSec) durationSec = mvMeta.durationSec;
        }
      }
    }
  } else if (!signal?.aborted) {
    // Non-YouTube track (e.g., SoundCloud / imported): optionally locate Official MV on YouTube
    const mvId = await searchOfficialMusicVideoId(track, '', signal).catch(() => null);
    if (mvId && !signal?.aborted) {
      const mvMeta = await fetchYouTubeVideoMeta(mvId, signal);
      if (mvMeta.ok && !mvMeta.isStaticArtTrack) {
        youtubeVideoId = mvId;
        hasVideo = true;
        usedBridge = true;
        if (mvMeta.durationSec) durationSec = mvMeta.durationSec;
      }
    }
  }

  const bundle: ResolvedShareClipMedia = {
    youtubeVideoId,
    hasVideo: hasVideo && !isStaticArtTrack,
    isStaticArtTrack,
    localVideoUri: null,
    directAudioSource: localAud
      ? { uri: localAud, qualityLabel: 'Local AAC' }
      : nonYtDirectAudio,
    durationSec,
    qualityLabel: hasVideo && !isStaticArtTrack ? 'Live HD' : 'Live Audio',
    usedOfficialVideoBridge: usedBridge,
  };

  resolvedClipCache.set(cacheKey, { data: bundle, expiresAt: Date.now() + 25 * 60 * 1000 });
  return bundle;
}

interface InnerTubeExportClient {
  name: string;
  id: string;
  version: string;
  ua: string;
  extra: Record<string, unknown>;
}

const EXPORT_INNERTUBE_CLIENTS: readonly InnerTubeExportClient[] = [
  {
    name: 'VISIONOS',
    id: '101',
    version: '1.02',
    ua: VISIONOS_UA,
    extra: {
      deviceMake: 'Apple',
      deviceModel: 'RealityDevice17,1',
      osName: 'visionOS',
      osVersion: '26.5.23O471',
      userAgent: VISIONOS_UA,
    },
  },
  {
    name: 'ANDROID_VR',
    id: '28',
    version: '1.60.19',
    ua: ANDROID_VR_UA,
    extra: {
      deviceMake: 'Oculus',
      deviceModel: 'Quest 3',
      osName: 'Android',
      osVersion: '12L',
      androidSdkVersion: 32,
    },
  },
  {
    name: 'ANDROID',
    id: '3',
    version: '20.10.38',
    ua: ANDROID_UA,
    extra: { androidSdkVersion: 34 },
  },
];

/**
 * Resolves verified ZERO-403 highest-quality YouTube export streams (H.264 MP4 up to 1080p + AAC M4A)
 * using YouTube `VISIONOS` (primary — bypasses PO-Token 403 on 100% of tested music videos!),
 * with `ANDROID_VR` / `ANDROID` progressive+adaptive and OTA cloud fallbacks.
 */
export async function resolveYouTubeClipExportPlan(
  youtubeVideoId: string | null,
  kind: 'video' | 'audio',
  onStatus?: (msg: string) => void
): Promise<YouTubeClipExportPlan> {
  if (!youtubeVideoId || !isValidYouTubeId(youtubeVideoId)) {
    throw new Error('لا يوجد مصدر أونلين صالح للتصدير.');
  }

  onStatus?.(kind === 'video' ? 'جاري تجهيز أعلى جودة HD...' : 'جاري تجهيز الصوت...');
  const visitorData = await fetchFastYouTubeVisitorData();

  for (const client of EXPORT_INNERTUBE_CLIENTS) {
    const reqHeaders: Record<string, string> = {
      'Content-Type': 'application/json',
      'User-Agent': client.ua,
      'X-YouTube-Client-Name': client.id,
      'X-YouTube-Client-Version': client.version,
      Origin: 'https://www.youtube.com',
    };
    if (visitorData) reqHeaders['X-Goog-Visitor-Id'] = visitorData;

    const json = await fetchJsonWithTimeout(
      'https://www.youtube.com/youtubei/v1/player?prettyPrint=false',
      {
        method: 'POST',
        headers: reqHeaders,
        body: JSON.stringify({
          videoId: youtubeVideoId,
          context: {
            client: {
              clientName: client.name,
              clientVersion: client.version,
              hl: 'en',
              gl: 'US',
              visitorData: visitorData || undefined,
              ...client.extra,
            },
          },
          contentCheckOk: true,
          racyCheckOk: true,
        }),
      },
      4800
    );

    if (!json || json?.playabilityStatus?.status !== 'OK') continue;
    const sd = json.streamingData || {};
    const adaptive: any[] = Array.isArray(sd.adaptiveFormats)
      ? sd.adaptiveFormats.filter((f: any) => typeof f?.url === 'string' && f.url.startsWith('http'))
      : [];
    const formats: any[] = Array.isArray(sd.formats)
      ? sd.formats.filter((f: any) => typeof f?.url === 'string' && f.url.startsWith('http'))
      : [];
    const streamHeaders: Record<string, string> = { 'User-Agent': client.ua };

    // Pick best AAC M4A audio (itag 140 128k > itag 139 48k)
    const audioCandidates = adaptive
      .filter((f) => String(f.mimeType || '').toLowerCase().startsWith('audio/mp4'))
      .sort((a, b) => Number(b.averageBitrate || b.bitrate || 0) - Number(a.averageBitrate || a.bitrate || 0));

    if (kind === 'audio') {
      for (const aud of audioCandidates.slice(0, 2)) {
        const aLen = Number(aud.contentLength || 0);
        const ok = await verifyDownloadablePast1MB(aud.url, streamHeaders, aLen);
        if (ok) {
          return {
            mode: 'audio_only',
            audioUrl: aud.url,
            audioContentLength: aLen,
            headers: streamHeaders,
            qualityLabel: 'AAC M4A',
          };
        }
      }
      continue;
    }

    // Video mode: prefer highest iOS-native H.264 (`avc1`) MP4 up to 1080p + AAC audio (DASH sidx trimmed!)
    const h264Candidates = adaptive
      .filter((f) => {
        const mt = String(f.mimeType || '').toLowerCase();
        return mt.startsWith('video/mp4') && mt.includes('avc1') && Number(f.height || 0) <= 1080;
      })
      .sort((a, b) => Number(b.height || 0) - Number(a.height || 0));

    if (h264Candidates.length > 0 && audioCandidates.length > 0) {
      const bestAud = audioCandidates[0];
      const aLen = Number(bestAud.contentLength || 0);
      const audOk = await verifyDownloadablePast1MB(bestAud.url, streamHeaders, aLen);

      if (audOk) {
        for (const vid of h264Candidates.slice(0, 3)) {
          const vLen = Number(vid.contentLength || 0);
          const vidOk = await verifyDownloadablePast1MB(vid.url, streamHeaders, vLen);
          if (vidOk) {
            const h = Number(vid.height || 0);
            return {
              mode: 'dash',
              videoUrl: vid.url,
              videoContentLength: vLen,
              audioUrl: bestAud.url,
              audioContentLength: aLen,
              headers: streamHeaders,
              qualityLabel: h >= 720 ? `${h}p HD` : h > 0 ? `${h}p MP4` : 'HD MP4',
            };
          }
        }
      }
    }

    // Secondary: progressive muxed MP4 (`formats`, e.g. itag 18) if non-403
    const muxedCandidates = formats
      .filter((f) => String(f.mimeType || '').toLowerCase().includes('video/mp4'))
      .sort((a, b) => Number(b.height || 0) - Number(a.height || 0));
    for (const mux of muxedCandidates.slice(0, 2)) {
      const mLen = Number(mux.contentLength || 0);
      const ok = await verifyDownloadablePast1MB(mux.url, streamHeaders, mLen);
      if (ok) {
        return {
          mode: 'muxed',
          videoUrl: mux.url,
          videoContentLength: mLen,
          headers: streamHeaders,
          qualityLabel: mux.qualityLabel || 'MP4',
        };
      }
    }
  }

  // Optional OTA cloud fallback (0ms instant skip if no cloud instances are configured)
  const cloud = await resolveViaSilentFallback(
    `https://www.youtube.com/watch?v=${youtubeVideoId}`
  ).catch(() => null);
  if (cloud) {
    if (kind === 'video' && cloud.videos[0]?.url) {
      return {
        mode: 'muxed',
        videoUrl: cloud.videos[0].url,
        headers: cloud.videos[0].headers || { 'User-Agent': MOBILE_SAFARI_USER_AGENT },
        qualityLabel: cloud.videos[0].qualityLabel || 'HD MP4',
      };
    }
    if (kind === 'audio' && cloud.audioUrl) {
      return {
        mode: 'audio_only',
        audioUrl: cloud.audioUrl,
        headers: { 'User-Agent': MOBILE_SAFARI_USER_AGENT },
        qualityLabel: 'AAC M4A',
      };
    }
  }

  throw new Error('تعذر استخراج ملف الفيديو للتصدير حالياً. تحقق من الاتصال وحاول مجدداً.');
}

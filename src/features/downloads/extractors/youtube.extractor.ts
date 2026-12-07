import {
  MOBILE_SAFARI_USER_AGENT,
  streamProbeService,
} from '../../../services/streamProbeService';
import { cleanArtistName, getHighResThumbnail } from '../../../services/youtubeMusicService';
import {
  rankVideoVariantsForIOS,
  selectBestRawAudioVariant,
  type RawAudioInput,
  type RawVideoInput,
} from '../core/qualityRanker';
import { getExtractorRulesSync } from '../core/remoteRules';
import type {
  ExtractionContext,
  PlatformExtractor,
  ResolvedLinkMedia,
} from '../types/universalDownload.types';
import { fetchJsonSafe, getDefaultDesktopHeaders } from './baseExtractor';

const ANDROID_VR_UA =
  'com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip';
const IOS_YT_UA =
  'com.google.ios.youtube/20.03.2 (iPhone16,2; U; CPU iOS 18_2_0 like Mac OS X; en_US)';

export function extractYouTubeVideoIdFromUrl(urlStr: string): string | null {
  try {
    const parsed = new URL(urlStr);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');

    if (host === 'youtu.be') {
      const seg = parsed.pathname.split('/').filter(Boolean)[0];
      if (seg && /^[a-zA-Z0-9_-]{11}$/.test(seg)) return seg;
    }

    const vParam = parsed.searchParams.get('v');
    if (vParam && /^[a-zA-Z0-9_-]{11}$/.test(vParam)) return vParam;

    const pathMatch = parsed.pathname.match(/\/(?:shorts|embed|live|v)\/([a-zA-Z0-9_-]{11})/);
    if (pathMatch?.[1]) return pathMatch[1];
  } catch {
    // Fallback regex
  }

  const fallback = urlStr.match(/(?:v=|youtu\.be\/|shorts\/|embed\/)([a-zA-Z0-9_-]{11})/);
  return fallback?.[1] || null;
}

interface InnerTubeExtractedBundle {
  title?: string;
  artist?: string;
  thumbnail?: string;
  durationMs?: number;
  videos: RawVideoInput[];
  audios: RawAudioInput[];
}

async function queryYouTubeInnerTubeFull(
  videoId: string,
  signal?: AbortSignal
): Promise<InnerTubeExtractedBundle> {
  const clients = [
    {
      clientName: 'ANDROID_VR',
      clientVersion: '1.60.19',
      clientNameId: '28',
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
      clientName: 'IOS',
      clientVersion: '20.03.2',
      clientNameId: '5',
      ua: IOS_YT_UA,
      extra: {
        deviceMake: 'Apple',
        deviceModel: 'iPhone16,2',
        osName: 'iPhone',
        osVersion: '18.2.0.22C152',
      },
    },
  ];

  const results = await Promise.all(
    clients.map((c) =>
      fetchJsonSafe(
        'https://www.youtube.com/youtubei/v1/player?prettyPrint=false',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'User-Agent': c.ua,
            'X-YouTube-Client-Name': c.clientNameId,
            'X-YouTube-Client-Version': c.clientVersion,
          },
          body: JSON.stringify({
            videoId,
            context: {
              client: {
                clientName: c.clientName,
                clientVersion: c.clientVersion,
                hl: 'en',
                gl: 'US',
                ...c.extra,
              },
            },
            contentCheckOk: true,
            racyCheckOk: true,
          }),
        },
        6000,
        signal
      ).then((json) => ({ json, ua: c.ua }))
    )
  );

  let title: string | undefined;
  let artist: string | undefined;
  let thumbnail: string | undefined;
  let durationMs: number | undefined;
  const videos: RawVideoInput[] = [];
  const audios: RawAudioInput[] = [];

  for (const { json, ua } of results) {
    if (!json) continue;
    const vd = json.videoDetails;
    if (vd) {
      if (!title && vd.title) title = vd.title;
      if (!artist && vd.author) artist = cleanArtistName(vd.author);
      if (!durationMs && vd.lengthSeconds) {
        durationMs = Number(vd.lengthSeconds) * 1000;
      }
      const thumbs: any[] = vd.thumbnail?.thumbnails || [];
      if (!thumbnail && thumbs.length > 0) {
        thumbnail = thumbs[thumbs.length - 1]?.url;
      }
    }

    const sd = json.streamingData || {};

    // 1) Muxed progressive formats (contain both video + audio — 100% iOS native)
    for (const f of sd.formats || []) {
      if (typeof f?.url !== 'string' || !f.url.startsWith('http')) continue;
      const mime = String(f.mimeType || '');
      if (!mime.startsWith('video/')) continue;
      videos.push({
        url: f.url,
        height: Number(f.height) || undefined,
        width: Number(f.width) || undefined,
        fps: Number(f.fps) || undefined,
        mimeType: mime,
        bitrateBps: Number(f.bitrate) || undefined,
        fileSizeBytes: Number(f.contentLength) || undefined,
        hasAudio: true,
        needsMux: false,
        qualityLabel: f.qualityLabel || undefined,
        headers: { 'User-Agent': ua },
      });
    }

    // 2) Adaptive audio formats (raw M4A AAC preferred)
    for (const f of sd.adaptiveFormats || []) {
      if (typeof f?.url !== 'string' || !f.url.startsWith('http')) continue;
      const mime = String(f.mimeType || '');
      if (mime.startsWith('audio/')) {
        const isMp4 = mime.toLowerCase().includes('mp4');
        const kbps = Math.round((Number(f.averageBitrate || f.bitrate) || 128000) / 1000);
        audios.push({
          url: f.url,
          mimeType: mime,
          bitrateKbps: kbps,
          fileSizeBytes: Number(f.contentLength) || undefined,
          kind: 'direct',
          ext: isMp4 ? 'm4a' : 'mp3',
          hasVideo: false,
          headers: {
            'User-Agent': ua,
            Origin: 'https://www.youtube.com',
            Referer: 'https://www.youtube.com/',
            Accept: '*/*',
          },
        });
      }
    }
  }

  return { title, artist, thumbnail, durationMs, videos, audios };
}

async function queryPipedStreams(
  videoId: string,
  signal?: AbortSignal
): Promise<InnerTubeExtractedBundle> {
  const instances = getExtractorRulesSync().pipedInstances || [];
  const videos: RawVideoInput[] = [];
  const audios: RawAudioInput[] = [];
  let title: string | undefined;
  let artist: string | undefined;
  let thumbnail: string | undefined;
  let durationMs: number | undefined;

  for (const host of instances.slice(0, 3)) {
    if (signal?.aborted) break;
    const data = await fetchJsonSafe(
      `${host}/streams/${videoId}`,
      { headers: { Accept: 'application/json', 'User-Agent': MOBILE_SAFARI_USER_AGENT } },
      4500,
      signal
    );
    if (!data) continue;

    title = data.title || title;
    artist = data.uploader ? cleanArtistName(data.uploader) : artist;
    thumbnail = data.thumbnailUrl || thumbnail;
    if (data.duration) durationMs = Number(data.duration) * 1000;

    for (const v of data.videoStreams || []) {
      if (!v?.url || v.videoOnly === true) continue;
      videos.push({
        url: v.url,
        height: Number(v.height) || parseInt(String(v.quality || '0'), 10) || undefined,
        fps: Number(v.fps) || undefined,
        mimeType: v.mimeType || v.format || 'video/mp4',
        bitrateBps: Number(v.bitrate) || undefined,
        fileSizeBytes: Number(v.contentLength) || undefined,
        hasAudio: true,
        needsMux: false,
        qualityLabel: v.quality || undefined,
        headers: { 'User-Agent': MOBILE_SAFARI_USER_AGENT },
      });
    }

    for (const a of data.audioStreams || []) {
      if (!a?.url) continue;
      const mime = String(a.mimeType || a.format || '').toLowerCase();
      audios.push({
        url: a.url,
        mimeType: mime,
        bitrateKbps: Math.round((Number(a.bitrate) || 128000) / 1000),
        fileSizeBytes: Number(a.contentLength) || undefined,
        kind: 'direct',
        ext: mime.includes('mp4') || mime.includes('m4a') ? 'm4a' : 'mp3',
        headers: { 'User-Agent': MOBILE_SAFARI_USER_AGENT },
      });
    }

    if (videos.length > 0 || audios.length > 0) break;
  }

  return { title, artist, thumbnail, durationMs, videos, audios };
}

export const youtubeExtractor: PlatformExtractor = {
  id: 'youtube',
  supportedPlatforms: ['youtube', 'youtube_music'],

  canHandle(url: string, hostname: string): boolean {
    const h = hostname.toLowerCase();
    return (
      h === 'youtu.be' ||
      h === 'youtube.com' ||
      h === 'm.youtube.com' ||
      h === 'music.youtube.com' ||
      h.endsWith('.youtube.com')
    );
  },

  async extract(ctx: ExtractionContext): Promise<ResolvedLinkMedia> {
    const { normalized, signal, onStatus } = ctx;
    const isMusicSubdomain = normalized.platform === 'youtube_music';
    const videoId = extractYouTubeVideoIdFromUrl(normalized.finalUrl);

    if (!videoId) {
      throw new Error('لم يتم العثور على معرّف فيديو يوتيوب صالح في الرابط.');
    }

    onStatus?.(
      isMusicSubdomain ? 'جاري فحص مسار يوتيوب ميوزك الخام...' : 'جاري جلب جودات فيديو يوتيوب...',
      isMusicSubdomain ? 'Inspecting YouTube Music master...' : 'Fetching YouTube video qualities...'
    );

    const [innerTube, oembed] = await Promise.all([
      queryYouTubeInnerTubeFull(videoId, signal),
      fetchJsonSafe(
        `https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`)}&format=json`,
        { headers: getDefaultDesktopHeaders() },
        4000,
        signal
      ),
    ]);

    let videos = [...innerTube.videos];
    let audios = [...innerTube.audios];
    let title = innerTube.title || oembed?.title || 'YouTube Media';
    let artist = cleanArtistName(innerTube.artist || oembed?.author_name || 'YouTube');
    let thumbnail = innerTube.thumbnail || oembed?.thumbnail_url || getHighResThumbnail(videoId);
    let durationMs = innerTube.durationMs || 180000;

    // Fallback to Piped if InnerTube returned incomplete streams
    if ((videos.length === 0 && !isMusicSubdomain) || audios.length === 0) {
      const piped = await queryPipedStreams(videoId, signal);
      videos = [...videos, ...piped.videos];
      audios = [...audios, ...piped.audios];
      if (!innerTube.title && piped.title) title = piped.title;
      if (!innerTube.artist && piped.artist) artist = piped.artist;
      if (!innerTube.thumbnail && piped.thumbnail) thumbnail = piped.thumbnail;
      if (!innerTube.durationMs && piped.durationMs) durationMs = piped.durationMs;
    }

    // Guaranteed audio fallback via existing streamProbeService (InnerTube + Piped + Mirror + SoundCloud)
    if (audios.length === 0) {
      const probed = await streamProbeService
        .probeAudioStream(
          { videoId, title, artist, thumbnail, duration: durationMs },
          'high'
        )
        .catch(() => null);
      if (probed?.candidates?.length) {
        audios = probed.candidates.map((c) => ({
          url: c.url,
          kind: c.kind,
          ext: c.ext,
          headers: c.headers,
          bitrateKbps: c.ext === 'm4a' ? 256 : 192,
          label: c.qualityLabel || probed.bitrateLabel,
        }));
      }
    }

    // Guaranteed video fallback via existing streamProbeService when video mode
    if (!isMusicSubdomain && videos.length === 0) {
      const probedVid = await streamProbeService
        .probeVideoStream({ videoId, title, artist, thumbnail, duration: durationMs })
        .catch(() => null);
      if (probedVid?.candidates?.length) {
        videos = probedVid.candidates.map((c) => ({
          url: c.url,
          qualityLabel: c.qualityLabel || 'HD MP4',
          mimeType: 'video/mp4',
          hasAudio: true,
          headers: c.headers,
        }));
      }
    }

    const rankedVideos = isMusicSubdomain ? [] : rankVideoVariantsForIOS(videos);
    const bestAudio = selectBestRawAudioVariant(audios, {
      isStudioMaster: isMusicSubdomain,
      matchMethod: 'direct',
      matchedYoutubeId: videoId,
    });

    if (rankedVideos.length === 0 && !bestAudio) {
      throw new Error('تعذر استخراج الجودات المتاحة من رابط يوتيوب حالياً.');
    }

    const contentKind = isMusicSubdomain || rankedVideos.length === 0 ? 'music_only' : 'video_with_audio';
    const qualitySummary =
      contentKind === 'music_only'
        ? bestAudio?.label || 'Raw M4A Master'
        : `${rankedVideos.map((v) => v.shortLabel).slice(0, 4).join(' • ')}${bestAudio ? ' + Raw Audio' : ''}`;

    return {
      // Preserve 11-char YT ID for backward compatibility & deduplication with existing library downloads
      contentId: videoId,
      platform: isMusicSubdomain ? 'youtube_music' : 'youtube',
      sourceUrl: normalized.rawInput,
      canonicalUrl: isMusicSubdomain
        ? `https://music.youtube.com/watch?v=${videoId}`
        : `https://www.youtube.com/watch?v=${videoId}`,
      contentKind,
      title,
      artist,
      thumbnail,
      durationMs,
      videoVariants: rankedVideos,
      bestAudio,
      qualitySummary,
      resolvedAtMs: Date.now(),
    };
  },
};

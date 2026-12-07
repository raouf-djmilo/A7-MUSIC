import {
  rankVideoVariantsForIOS,
  selectBestRawAudioVariant,
  type RawVideoInput,
} from '../core/qualityRanker';
import type {
  ExtractionContext,
  PlatformExtractor,
  ResolvedLinkMedia,
} from '../types/universalDownload.types';
import {
  decodeHtmlEntities,
  fetchTextSafe,
  getDefaultDesktopHeaders,
  getDefaultMobileHeaders,
  safeShortHash,
} from './baseExtractor';

export function extractFacebookVideoId(urlStr: string): string | null {
  const patterns = [
    /facebook\.com\/reel\/(\d{8,24})/i,
    /facebook\.com\/watch\/?\?[^#]*\bv=(\d{8,24})/i,
    /facebook\.com\/[^/]+\/videos\/(?:[^/]+\/)?(\d{8,24})/i,
    /facebook\.com\/video\.php\?[^#]*\bv=(\d{8,24})/i,
    /facebook\.com\/share\/[vr]\/([A-Za-z0-9_-]{6,24})/i,
    /fb\.watch\/([A-Za-z0-9_-]{6,24})/i,
  ];
  for (const p of patterns) {
    const m = urlStr.match(p);
    if (m?.[1]) return m[1];
  }
  return null;
}

function unescapeFbUrl(raw?: string | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const cleaned = raw
    .replace(/\\u0026/gi, '&')
    .replace(/\\u002F/gi, '/')
    .replace(/\\\//g, '/')
    .replace(/&amp;/g, '&')
    .trim();
  return cleaned.startsWith('http') ? cleaned : null;
}

export function parseFacebookVideoHtml(
  html: string,
  headers: Record<string, string>
): {
  videos: RawVideoInput[];
  title?: string;
  artist?: string;
  thumbnail?: string;
  durationMs?: number;
  isPrivateOrLoginWall: boolean;
} {
  const videos: RawVideoInput[] = [];

  const hdPatterns = [
    /"browser_native_hd_url"\s*:\s*"((?:https?:\\?\/\\?\/)[^"]+)"/gi,
    /"playable_url_quality_hd"\s*:\s*"((?:https?:\\?\/\\?\/)[^"]+)"/gi,
    /"hd_src"\s*:\s*"((?:https?:\\?\/\\?\/)[^"]+)"/gi,
    /"hd_src_no_ratelimit"\s*:\s*"((?:https?:\\?\/\\?\/)[^"]+)"/gi,
  ];

  const sdPatterns = [
    /"browser_native_sd_url"\s*:\s*"((?:https?:\\?\/\\?\/)[^"]+)"/gi,
    /"playable_url"\s*:\s*"((?:https?:\\?\/\\?\/)[^"]+)"/gi,
    /"sd_src"\s*:\s*"((?:https?:\\?\/\\?\/)[^"]+)"/gi,
    /"sd_src_no_ratelimit"\s*:\s*"((?:https?:\\?\/\\?\/)[^"]+)"/gi,
  ];

  for (const pat of hdPatterns) {
    for (const m of html.matchAll(pat)) {
      const clean = unescapeFbUrl(m[1]);
      if (clean && !clean.includes('.m3u8')) {
        videos.push({
          url: clean,
          height: 1080,
          mimeType: 'video/mp4',
          codecHint: 'h264',
          hasAudio: true,
          qualityLabel: '1080p HD MP4',
          badge: 'HD',
          headers,
        });
      }
    }
  }

  for (const pat of sdPatterns) {
    for (const m of html.matchAll(pat)) {
      const clean = unescapeFbUrl(m[1]);
      if (clean && !clean.includes('.m3u8')) {
        videos.push({
          url: clean,
          height: 480,
          mimeType: 'video/mp4',
          codecHint: 'h264',
          hasAudio: true,
          qualityLabel: '480p SD MP4',
          headers,
        });
      }
    }
  }

  // Fallback og:video
  const ogVideo = html.match(/<meta[^>]+property=["']og:video(?::url)?["'][^>]+content=["']([^"']+)["']/i)?.[1];
  const cleanOgVid = unescapeFbUrl(ogVideo);
  if (cleanOgVid && cleanOgVid.includes('.mp4')) {
    videos.push({
      url: cleanOgVid,
      height: 720,
      mimeType: 'video/mp4',
      codecHint: 'h264',
      hasAudio: true,
      qualityLabel: '720p HD MP4',
      headers,
    });
  }

  const rawTitle =
    html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i)?.[1] ||
    html.match(/<title>([^<]+)<\/title>/i)?.[1];
  const title = rawTitle
    ? decodeHtmlEntities(rawTitle).replace(/\s*\|\s*Facebook$/i, '').trim()
    : undefined;

  const rawThumb =
    html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i)?.[1] ||
    html.match(/"preferred_thumbnail"\s*:\s*\{\s*"image"\s*:\s*\{\s*"uri"\s*:\s*"([^"]+)"/i)?.[1];
  const thumbnail = unescapeFbUrl(rawThumb) || undefined;

  const ownerMatch =
    html.match(/"owning_profile"\s*:\s*\{[^}]*"name"\s*:\s*"([^"]+)"/i)?.[1] ||
    html.match(/"owner"\s*:\s*\{[^}]*"name"\s*:\s*"([^"]+)"/i)?.[1] ||
    html.match(/"actor_name"\s*:\s*"([^"]+)"/i)?.[1];
  const artist = ownerMatch ? decodeHtmlEntities(ownerMatch) : undefined;

  const durMatch = html.match(/"playable_duration_in_ms"\s*:\s*(\d{4,8})/);
  const durationMs = durMatch?.[1] ? Number(durMatch[1]) : undefined;

  const lower = html.toLowerCase();
  const isPrivateOrLoginWall =
    videos.length === 0 &&
    (lower.includes('you must log in to continue') ||
      lower.includes('this content isn\'t available') ||
      lower.includes('login_form') ||
      lower.includes('private group'));

  return { videos, title, artist, thumbnail, durationMs, isPrivateOrLoginWall };
}

export const facebookExtractor: PlatformExtractor = {
  id: 'facebook',
  supportedPlatforms: ['facebook'],

  canHandle(_url: string, hostname: string): boolean {
    const h = hostname.toLowerCase();
    return (
      h === 'facebook.com' ||
      h === 'm.facebook.com' ||
      h === 'fb.watch' ||
      h.endsWith('.facebook.com')
    );
  },

  async extract(ctx: ExtractionContext): Promise<ResolvedLinkMedia> {
    const { normalized, signal, onStatus } = ctx;
    if (/facebook\.com\/stories\//i.test(normalized.finalUrl)) {
      throw new Error('قصص فيسبوك (Stories) تتطلب تسجيل الدخول ولا يمكن تحميلها برابط عام.');
    }

    onStatus?.('جاري استخراج جودات فيديو فيسبوك (HD / SD)...', 'Extracting Facebook HD & SD video...');

    const desktopHeaders = {
      ...getDefaultDesktopHeaders(),
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Sec-Fetch-Mode': 'navigate',
    };
    const mobileHeaders = getDefaultMobileHeaders();

    const targetUrl = normalized.finalUrl.replace('://m.facebook.com', '://www.facebook.com');
    const embedUrl = `https://www.facebook.com/plugins/video.php?href=${encodeURIComponent(targetUrl)}&show_text=0`;

    // Race Desktop Watch/Reel page + Facebook Embed Player page concurrently
    const [mainHtml, embedHtml] = await Promise.all([
      fetchTextSafe(targetUrl, { headers: desktopHeaders }, 6500, signal),
      fetchTextSafe(embedUrl, { headers: desktopHeaders }, 5500, signal),
    ]);

    const allVideos: RawVideoInput[] = [];
    let title = '';
    let artist = '';
    let thumbnail = '';
    let durationMs = 20000;
    let sawPrivateWall = false;

    for (const html of [mainHtml, embedHtml]) {
      if (!html) continue;
      const parsed = parseFacebookVideoHtml(html, mobileHeaders);
      allVideos.push(...parsed.videos);
      if (!title && parsed.title) title = parsed.title;
      if (!artist && parsed.artist) artist = parsed.artist;
      if (!thumbnail && parsed.thumbnail) thumbnail = parsed.thumbnail;
      if (parsed.durationMs) durationMs = parsed.durationMs;
      if (parsed.isPrivateOrLoginWall) sawPrivateWall = true;
    }

    const rankedVideos = rankVideoVariantsForIOS(allVideos);
    if (rankedVideos.length === 0) {
      if (sawPrivateWall) {
        throw new Error(
          'هذا الفيديو من حساب أو مجموعة خاصة على فيسبوك ويتطلب تسجيل الدخول، ولا يمكن تحميله برابط عام.'
        );
      }
      throw new Error(
        'تعذر العثور على فيديو عام قابل للتحميل في رابط فيسبوك. تأكد أن المنشور عام.'
      );
    }

    const topVid = rankedVideos[0];
    const bestAudio = selectBestRawAudioVariant(
      [
        {
          url: topVid.candidate.url,
          mimeType: 'video/mp4',
          ext: 'mp4',
          bitrateKbps: 128,
          label: 'Facebook Video Audio (Raw Track)',
          headers: mobileHeaders,
        },
      ],
      { isStudioMaster: false, matchMethod: 'direct' }
    );

    const fbId = extractFacebookVideoId(normalized.finalUrl) || safeShortHash(normalized.finalUrl);
    const safeTitle =
      title.length > 74 ? `${title.slice(0, 74).trim()}...` : title || `Facebook Video ${fbId.slice(-6)}`;

    return {
      contentId: `fb_${fbId}`,
      platform: 'facebook',
      sourceUrl: normalized.rawInput,
      canonicalUrl: targetUrl,
      contentKind: 'video_with_audio',
      title: safeTitle,
      artist: artist || 'Facebook',
      thumbnail,
      durationMs: Math.max(1000, durationMs),
      videoVariants: rankedVideos,
      bestAudio,
      qualitySummary: `${rankedVideos.map((v) => v.shortLabel).slice(0, 3).join(' • ')} + Raw Audio`,
      resolvedAtMs: Date.now(),
    };
  },
};

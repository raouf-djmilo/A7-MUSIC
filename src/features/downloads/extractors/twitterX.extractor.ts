import {
  rankVideoVariantsForIOS,
  selectBestRawAudioVariant,
  type RawVideoInput,
} from '../core/qualityRanker';
import { getExtractorRulesSync } from '../core/remoteRules';
import type {
  ExtractionContext,
  PlatformExtractor,
  ResolvedLinkMedia,
} from '../types/universalDownload.types';
import {
  decodeHtmlEntities,
  fetchJsonSafe,
  getDefaultMobileHeaders,
  safeShortHash,
} from './baseExtractor';

function parseTweetPath(urlStr: string): { username: string; tweetId: string } | null {
  const m = urlStr.match(/(?:x\.com|twitter\.com|fxtwitter\.com|vxtwitter\.com|fixvx\.com)\/([^/?#]+)\/status(?:es)?\/(\d{10,22})/i);
  if (m?.[1] && m?.[2]) {
    return { username: m[1], tweetId: m[2] };
  }
  const idOnly = urlStr.match(/\/status(?:es)?\/(\d{10,22})/i);
  if (idOnly?.[1]) {
    return { username: 'i', tweetId: idOnly[1] };
  }
  return null;
}

function estimateResolutionFromUrl(url: string): { width?: number; height?: number } {
  // Twitter/X CDN URLs typically encode resolution as /vid/avc1/1280x720/ or /vid/720x1280/
  const m = url.match(/\/(\d{3,4})x(\d{3,4})\//);
  if (!m) return {};
  const w = parseInt(m[1], 10);
  const h = parseInt(m[2], 10);
  // Use the smaller dimension as canonical vertical/horizontal quality tier (e.g. 720x1280 -> 720p, 1280x720 -> 720p)
  const tierHeight = Math.min(w, h) >= 1080 ? 1080 : Math.min(w, h) >= 720 ? 720 : Math.min(w, h);
  return { width: w, height: tierHeight };
}

export const twitterXExtractor: PlatformExtractor = {
  id: 'twitter_x',
  supportedPlatforms: ['twitter_x'],

  canHandle(_url: string, hostname: string): boolean {
    const h = hostname.toLowerCase();
    return (
      h === 'x.com' ||
      h === 'twitter.com' ||
      h === 'mobile.twitter.com' ||
      h === 'mobile.x.com' ||
      h === 'fxtwitter.com' ||
      h === 'vxtwitter.com' ||
      h === 'fixvx.com'
    );
  },

  async extract(ctx: ExtractionContext): Promise<ResolvedLinkMedia> {
    const { normalized, signal, onStatus } = ctx;
    const parsed = parseTweetPath(normalized.finalUrl);
    if (!parsed) {
      throw new Error('لم يتم العثور على معرّف تغريدة صالح في رابط منصة إكس.');
    }

    onStatus?.('جاري استخراج جودات فيديو X...', 'Fetching X (Twitter) video qualities...');

    const rules = getExtractorRulesSync();
    const fxHost = rules.fxTwitterHosts?.[0] || 'https://api.fxtwitter.com';
    const vxHost = rules.vxTwitterHosts?.[0] || 'https://api.vxtwitter.com';
    const headers = getDefaultMobileHeaders();

    // Parallel race fxtwitter + vxtwitter + syndication API
    const [fxJson, vxJson, syndJson] = await Promise.all([
      fetchJsonSafe(`${fxHost}/${parsed.username}/status/${parsed.tweetId}`, { headers }, 6500, signal),
      fetchJsonSafe(`${vxHost}/${parsed.username}/status/${parsed.tweetId}`, { headers }, 6500, signal),
      fetchJsonSafe(
        `https://cdn.syndication.twimg.com/tweet-result?id=${parsed.tweetId}&lang=en&token=4`,
        { headers },
        6000,
        signal
      ),
    ]);

    const videos: RawVideoInput[] = [];
    let title = '';
    let artist = '';
    let thumbnail = '';
    let durationMs = 15000;

    // 1. Parse FxTwitter response
    const fxTweet = fxJson?.tweet;
    if (fxTweet) {
      title = decodeHtmlEntities(fxTweet.text || '').replace(/https?:\/\/t\.co\/\S+/g, '').trim();
      artist = decodeHtmlEntities(fxTweet.author?.name || fxTweet.author?.screen_name || '');
      const fxVideos: any[] = fxTweet.media?.videos || [];
      for (const vid of fxVideos) {
        if (!thumbnail && vid.thumbnail_url) thumbnail = vid.thumbnail_url;
        if (vid.duration) durationMs = Math.round(Number(vid.duration) * 1000);

        const formats: any[] = Array.isArray(vid.formats) ? vid.formats : [];
        for (const f of formats) {
          if (typeof f?.url !== 'string' || !f.url.includes('.mp4')) continue;
          const dims = estimateResolutionFromUrl(f.url);
          videos.push({
            url: f.url,
            width: dims.width || Number(vid.width) || undefined,
            height: dims.height || Number(vid.height) || undefined,
            bitrateBps: Number(f.bitrate) || undefined,
            mimeType: f.content_type || 'video/mp4',
            codecHint: 'h264',
            hasAudio: true,
            headers,
          });
        }
        if (typeof vid.url === 'string' && vid.url.includes('.mp4')) {
          const dims = estimateResolutionFromUrl(vid.url);
          videos.push({
            url: vid.url,
            width: dims.width || Number(vid.width) || undefined,
            height: dims.height || Number(vid.height) || undefined,
            mimeType: 'video/mp4',
            codecHint: 'h264',
            hasAudio: true,
            headers,
          });
        }
      }
    }

    // 2. Parse VxTwitter response
    if (vxJson) {
      if (!title && vxJson.text) {
        title = decodeHtmlEntities(vxJson.text).replace(/https?:\/\/t\.co\/\S+/g, '').trim();
      }
      if (!artist && (vxJson.user_name || vxJson.user_screen_name)) {
        artist = decodeHtmlEntities(vxJson.user_name || vxJson.user_screen_name);
      }
      const mediaExt: any[] = vxJson.media_extended || [];
      for (const m of mediaExt) {
        if ((m.type === 'video' || m.type === 'gif') && typeof m.url === 'string' && m.url.includes('.mp4')) {
          if (!thumbnail && m.thumbnail_url) thumbnail = m.thumbnail_url;
          if (m.duration_millis) durationMs = Number(m.duration_millis);
          const dims = estimateResolutionFromUrl(m.url);
          videos.push({
            url: m.url,
            width: dims.width || m.size?.width,
            height: dims.height || m.size?.height,
            mimeType: 'video/mp4',
            codecHint: 'h264',
            hasAudio: true,
            headers,
          });
        }
      }
    }

    // 3. Parse Syndication API response (exposes all bitrate variants directly from X CDN)
    if (syndJson) {
      if (!title && syndJson.text) {
        title = decodeHtmlEntities(syndJson.text).replace(/https?:\/\/t\.co\/\S+/g, '').trim();
      }
      if (!artist && syndJson.user?.name) {
        artist = decodeHtmlEntities(syndJson.user.name);
      }
      const mediaDetails: any[] = syndJson.mediaDetails || [];
      for (const md of mediaDetails) {
        if (!thumbnail && md.media_url_https) thumbnail = md.media_url_https;
        const vInfo = md.video_info;
        if (vInfo?.duration_millis) durationMs = Number(vInfo.duration_millis);
        for (const variant of vInfo?.variants || []) {
          if (variant?.content_type === 'video/mp4' && typeof variant?.url === 'string') {
            const dims = estimateResolutionFromUrl(variant.url);
            videos.push({
              url: variant.url,
              width: dims.width,
              height: dims.height,
              bitrateBps: Number(variant.bitrate) || undefined,
              mimeType: 'video/mp4',
              codecHint: 'h264',
              hasAudio: true,
              headers,
            });
          }
        }
      }
    }

    const rankedVideos = rankVideoVariantsForIOS(videos);
    if (rankedVideos.length === 0) {
      throw new Error('لم يتم العثور على فيديو في هذا المنشور على منصة X (قد يكون صورة فقط أو حساباً خاصاً).');
    }

    const topVid = rankedVideos[0];
    const bestAudio = selectBestRawAudioVariant(
      [
        {
          url: topVid.candidate.url,
          mimeType: 'video/mp4',
          ext: 'mp4',
          bitrateKbps: 128,
          label: 'Original X Audio (Raw MP4 Track)',
          headers,
        },
      ],
      { isStudioMaster: false, matchMethod: 'direct' }
    );

    const safeTitle =
      title.length > 72
        ? `${title.slice(0, 72).trim()}...`
        : title || `X Video ${parsed.tweetId.slice(-6)}`;

    return {
      contentId: `x_${parsed.tweetId || safeShortHash(normalized.finalUrl)}`,
      platform: 'twitter_x',
      sourceUrl: normalized.rawInput,
      canonicalUrl: `https://x.com/${parsed.username}/status/${parsed.tweetId}`,
      contentKind: 'video_with_audio',
      title: safeTitle,
      artist: artist || `@${parsed.username}`,
      thumbnail,
      durationMs: Math.max(1000, durationMs),
      videoVariants: rankedVideos,
      bestAudio,
      qualitySummary: `${rankedVideos.map((v) => v.shortLabel).slice(0, 4).join(' • ')} + Raw Audio`,
      resolvedAtMs: Date.now(),
    };
  },
};

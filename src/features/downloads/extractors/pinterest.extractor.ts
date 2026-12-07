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

function extractPinId(urlStr: string): string | null {
  const m = urlStr.match(/\/pin\/(\d{8,24})/);
  if (m?.[1]) return m[1];
  const sent = urlStr.match(/\/sent\/.*?(\d{12,24})/);
  return sent?.[1] || null;
}

function parseMetaTag(html: string, property: string): string {
  const regex = new RegExp(
    `<meta[^>]+(?:property|name)=["']${property}["'][^>]+content=["']([^"']+)["']`,
    'i'
  );
  const m = html.match(regex);
  if (m?.[1]) return decodeHtmlEntities(m[1]);
  const rev = new RegExp(
    `<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${property}["']`,
    'i'
  );
  const m2 = html.match(rev);
  return m2?.[1] ? decodeHtmlEntities(m2[1]) : '';
}

function collectPinterestMp4FromJson(obj: any, out: RawVideoInput[], headers: Record<string, string>, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 9) return;
  if (Array.isArray(obj)) {
    for (const item of obj) {
      collectPinterestMp4FromJson(item, out, headers, depth + 1);
    }
    return;
  }

  // Pinterest video_list entries look like: { V_720P: { url, width, height, duration }, V_EXP7: ... }
  if (typeof obj.url === 'string' && obj.url.includes('v.pinimg.com') && obj.url.includes('.mp4')) {
    out.push({
      url: obj.url,
      width: Number(obj.width) || undefined,
      height: Number(obj.height) || undefined,
      mimeType: 'video/mp4',
      codecHint: 'h264',
      hasAudio: true,
      headers,
    });
  }

  for (const val of Object.values(obj)) {
    if (val && typeof val === 'object') {
      collectPinterestMp4FromJson(val, out, headers, depth + 1);
    }
  }
}

export const pinterestExtractor: PlatformExtractor = {
  id: 'pinterest',
  supportedPlatforms: ['pinterest'],

  canHandle(_url: string, hostname: string): boolean {
    const h = hostname.toLowerCase();
    return h === 'pin.it' || h === 'pinterest.com' || /(^|\.)pinterest\.[a-z.]+$/.test(h);
  },

  async extract(ctx: ExtractionContext): Promise<ResolvedLinkMedia> {
    const { normalized, signal, onStatus } = ctx;
    onStatus?.('جاري استخراج فيديو بنترست...', 'Extracting Pinterest video...');

    const desktopHeaders = getDefaultDesktopHeaders();
    const mobileHeaders = getDefaultMobileHeaders();
    const pinId = extractPinId(normalized.finalUrl);
    const targetUrl = pinId ? `https://www.pinterest.com/pin/${pinId}/` : normalized.finalUrl;

    const html = await fetchTextSafe(targetUrl, { headers: desktopHeaders }, 8000, signal);
    if (!html) {
      throw new Error('تعذر تحميل صفحة بنترست حالياً. حاول مرة أخرى.');
    }

    const videos: RawVideoInput[] = [];
    let title = parseMetaTag(html, 'og:title') || parseMetaTag(html, 'twitter:title') || '';
    let artist = parseMetaTag(html, 'pinterestapp:pinner') || 'Pinterest';
    let thumbnail = parseMetaTag(html, 'og:image') || parseMetaTag(html, 'twitter:image') || '';
    let durationMs = 15000;

    // 1. Inspect embedded JSON scripts (__PWS_DATA__, __PWS_INITIAL_PROPS__, ld+json)
    const scriptMatches = Array.from(
      html.matchAll(/<script[^>]+type=["']application\/(?:json|ld\+json)["'][^>]*>([\s\S]*?)<\/script>/gi)
    );
    for (const match of scriptMatches) {
      const rawJson = match[1]?.trim();
      if (!rawJson || rawJson.length < 20) continue;
      try {
        const parsed = JSON.parse(rawJson);
        collectPinterestMp4FromJson(parsed, videos, mobileHeaders);

        // Extract clean title / creator / duration if present in ld+json VideoObject
        if (parsed?.['@type'] === 'VideoObject') {
          if (parsed.name) title = decodeHtmlEntities(parsed.name);
          if (parsed.author?.name) artist = decodeHtmlEntities(parsed.author.name);
          if (parsed.thumbnailUrl) thumbnail = String(parsed.thumbnailUrl);
          if (typeof parsed.contentUrl === 'string' && parsed.contentUrl.includes('.mp4')) {
            videos.push({
              url: parsed.contentUrl,
              height: 720,
              mimeType: 'video/mp4',
              codecHint: 'h264',
              hasAudio: true,
              headers: mobileHeaders,
            });
          }
        }
      } catch {
        // Ignore malformed script block
      }
    }

    // 2. Direct regex fallback for v.pinimg.com/videos/mc/720p/*.mp4 or /expMp4/*.mp4
    const mp4Regex = /https:\/\/v\d*\.pinimg\.com\/videos\/[^"'\s\\<>]+?\.mp4/gi;
    const rawMatches = html.match(mp4Regex) || [];
    for (const rawUrl of rawMatches) {
      const cleanUrl = rawUrl.replace(/\\u002F/g, '/').replace(/\\/g, '');
      let height = 720;
      if (cleanUrl.includes('1080p')) height = 1080;
      else if (cleanUrl.includes('720p')) height = 720;
      else if (cleanUrl.includes('480p')) height = 480;
      else if (cleanUrl.includes('360p')) height = 360;
      else if (cleanUrl.includes('expMp4')) height = 720;

      videos.push({
        url: cleanUrl,
        height,
        mimeType: 'video/mp4',
        codecHint: 'h264',
        hasAudio: true,
        headers: mobileHeaders,
      });
    }

    // Try extracting duration hint from JSON text
    const durMatch = html.match(/"duration"\s*:\s*(\d{4,7})/);
    if (durMatch?.[1]) {
      const parsedDur = Number(durMatch[1]);
      if (parsedDur >= 1000 && parsedDur <= 3600000) durationMs = parsedDur;
    }

    const rankedVideos = rankVideoVariantsForIOS(videos);
    if (rankedVideos.length === 0) {
      throw new Error('لم يتم العثور على فيديو في رابط بنترست (قد يكون المنشور صورة ثابتة فقط).');
    }

    const topVid = rankedVideos[0];
    const bestAudio = selectBestRawAudioVariant(
      [
        {
          url: topVid.candidate.url,
          mimeType: 'video/mp4',
          ext: 'mp4',
          bitrateKbps: 128,
          label: 'Pinterest Original Audio',
          headers: mobileHeaders,
        },
      ],
      { isStudioMaster: false, matchMethod: 'direct' }
    );

    const finalPinId = pinId || safeShortHash(normalized.finalUrl);
    const cleanTitle = title.replace(/\s*\|\s*Pinterest$/i, '').trim() || `Pinterest Video ${finalPinId.slice(-6)}`;

    return {
      contentId: `pin_${finalPinId}`,
      platform: 'pinterest',
      sourceUrl: normalized.rawInput,
      canonicalUrl: targetUrl,
      contentKind: 'video_with_audio',
      title: cleanTitle,
      artist,
      thumbnail,
      durationMs,
      videoVariants: rankedVideos,
      bestAudio,
      qualitySummary: `${rankedVideos.map((v) => v.shortLabel).slice(0, 3).join(' • ')} + Raw Audio`,
      resolvedAtMs: Date.now(),
    };
  },
};

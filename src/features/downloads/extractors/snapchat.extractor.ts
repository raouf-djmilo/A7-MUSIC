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
import { resolveViaSilentFallback } from './silentFallbackResolver';

function unescapeSnapUrl(raw?: string | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const cleaned = raw
    .replace(/\\u0026/gi, '&')
    .replace(/\\u002F/gi, '/')
    .replace(/\\\//g, '/')
    .replace(/&amp;/g, '&')
    .trim();
  return cleaned.startsWith('http') ? cleaned : null;
}

function isLikelySnapchatVideoUrl(url: string): boolean {
  const lower = url.toLowerCase();
  if (
    lower.endsWith('.jpg') ||
    lower.endsWith('.jpeg') ||
    lower.endsWith('.png') ||
    lower.endsWith('.webp') ||
    lower.endsWith('.gif') ||
    lower.includes('/thumbnail') ||
    lower.includes('media_preview') ||
    lower.includes('.m3u8')
  ) {
    return false;
  }
  return (
    lower.includes('.mp4') ||
    lower.includes('sc-cdn.net') ||
    lower.includes('snapchat.com/') ||
    lower.includes('bolt-gcdn')
  );
}

function parseIsoDurationMs(iso?: string | null): number | undefined {
  if (!iso || typeof iso !== 'string') return undefined;
  const m = iso.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/i);
  if (!m) return undefined;
  const h = Number(m[1] || 0);
  const min = Number(m[2] || 0);
  const sec = Number(m[3] || 0);
  const total = Math.round((h * 3600 + min * 60 + sec) * 1000);
  return total > 0 ? total : undefined;
}

function collectSnapchatFromObject(
  node: any,
  videos: RawVideoInput[],
  meta: { title?: string; artist?: string; thumbnail?: string; durationMs?: number },
  headers: Record<string, string>,
  seenUrls: Set<string>,
  depth = 0
) {
  if (!node || typeof node !== 'object' || depth > 14) return;

  if (Array.isArray(node)) {
    for (const item of node) {
      collectSnapchatFromObject(item, videos, meta, headers, seenUrls, depth + 1);
    }
    return;
  }

  // Spotlight & Public Story videoMetadata / snapUrls
  const directVideoCandidates = [
    node.contentUrl,
    node.videoUrl,
    node.mediaUrl?.value,
    typeof node.mediaUrl === 'string' ? node.mediaUrl : undefined,
    node.snapUrls?.mediaUrl,
    node.snapUrls?.mediaUrl?.value,
    node.url && node.snapMediaType === 1 ? node.url : undefined,
  ];

  for (const rawCand of directVideoCandidates) {
    const clean = unescapeSnapUrl(rawCand);
    if (clean && !seenUrls.has(clean) && isLikelySnapchatVideoUrl(clean)) {
      // Skip explicit image-type snaps (snapMediaType === 0 is photo in Snapchat Next.js schema)
      if (node.snapMediaType === 0) continue;
      seenUrls.add(clean);
      videos.push({
        url: clean,
        width: Number(node.width) || 1080,
        height: Number(node.height) || 1920,
        mimeType: 'video/mp4',
        codecHint: 'h264',
        hasAudio: true,
        qualityLabel: '1080p HD MP4',
        badge: 'HD',
        headers,
      });
    }
  }

  // Cover / thumbnail image
  if (!meta.thumbnail) {
    const thumbCandidates = [
      node.thumbnailUrl,
      node.mediaPreviewUrl?.value,
      typeof node.mediaPreviewUrl === 'string' ? node.mediaPreviewUrl : undefined,
      node.snapUrls?.mediaPreviewUrl?.value,
      node.previewUrl?.value,
      typeof node.previewUrl === 'string' ? node.previewUrl : undefined,
      node.thumbnail?.value,
    ];
    for (const t of thumbCandidates) {
      const clean = unescapeSnapUrl(t);
      if (clean) {
        meta.thumbnail = clean;
        break;
      }
    }
  }

  // Creator / Artist name
  if (!meta.artist) {
    const artistCand =
      node.creator?.personCreator?.name ||
      node.creator?.personCreator?.username ||
      node.publicProfileInfo?.title ||
      node.publicProfileInfo?.username ||
      node.userProfile?.publicProfileInfo?.title ||
      node.userProfile?.userInfo?.displayName ||
      node.author?.name ||
      (typeof node.username === 'string' ? node.username : undefined);
    if (typeof artistCand === 'string' && artistCand.trim()) {
      meta.artist = decodeHtmlEntities(artistCand.trim());
    }
  }

  // Title / Caption
  if (!meta.title) {
    const titleCand =
      node.description ||
      node.storyTitle?.value ||
      (typeof node.storyTitle === 'string' ? node.storyTitle : undefined) ||
      node.captionText ||
      node.name ||
      (typeof node.title === 'string' ? node.title : undefined);
    if (
      typeof titleCand === 'string' &&
      titleCand.trim() &&
      !/^snapchat$/i.test(titleCand.trim())
    ) {
      meta.title = decodeHtmlEntities(titleCand.trim());
    }
  }

  // Duration
  if (!meta.durationMs) {
    if (typeof node.durationMs === 'number' && node.durationMs > 0) {
      meta.durationMs = Math.round(node.durationMs);
    } else if (typeof node.durationInMs === 'number' && node.durationInMs > 0) {
      meta.durationMs = Math.round(node.durationInMs);
    } else if (typeof node.durationSec === 'number' && node.durationSec > 0) {
      meta.durationMs = Math.round(node.durationSec * 1000);
    } else if (typeof node.duration === 'string') {
      const parsedDur = parseIsoDurationMs(node.duration);
      if (parsedDur) meta.durationMs = parsedDur;
    }
  }

  for (const val of Object.values(node)) {
    if (val && typeof val === 'object') {
      collectSnapchatFromObject(val, videos, meta, headers, seenUrls, depth + 1);
    }
  }
}

export function parseSnapchatHtml(
  html: string,
  headers: Record<string, string>
): {
  videos: RawVideoInput[];
  title?: string;
  artist?: string;
  thumbnail?: string;
  durationMs?: number;
} {
  const videos: RawVideoInput[] = [];
  const meta: { title?: string; artist?: string; thumbnail?: string; durationMs?: number } = {};
  const seenUrls = new Set<string>();

  // 1. Primary path: Next.js __NEXT_DATA__ JSON payload (Spotlight + Public Stories + Shared Snaps)
  const nextDataMatch = html.match(
    /<script[^>]+id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i
  );
  if (nextDataMatch?.[1]) {
    try {
      const nextJson = JSON.parse(nextDataMatch[1]);
      collectSnapchatFromObject(nextJson, videos, meta, headers, seenUrls);
    } catch {
      // Continue to JSON-LD and OpenGraph fallbacks
    }
  }

  // 2. JSON-LD VideoObject structured data
  const ldMatches = Array.from(
    html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)
  );
  for (const m of ldMatches) {
    if (!m[1]) continue;
    try {
      const parsed = JSON.parse(m[1]);
      collectSnapchatFromObject(parsed, videos, meta, headers, seenUrls);
    } catch {
      // Ignore malformed ld+json block
    }
  }

  // 3. OpenGraph meta tags fallback
  const ogVideo =
    html.match(/<meta[^>]+property=["']og:video(?::secure_url|:url)?["'][^>]+content=["']([^"']+)["']/i)?.[1] ||
    html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:video(?::secure_url|:url)?["']/i)?.[1];
  const cleanOgVid = unescapeSnapUrl(ogVideo);
  if (cleanOgVid && !seenUrls.has(cleanOgVid) && isLikelySnapchatVideoUrl(cleanOgVid)) {
    seenUrls.add(cleanOgVid);
    videos.push({
      url: cleanOgVid,
      height: 1080,
      mimeType: 'video/mp4',
      codecHint: 'h264',
      hasAudio: true,
      qualityLabel: '1080p HD MP4',
      headers,
    });
  }

  // 4. Direct regex scan for cf-st.sc-cdn.net / bolt-gcdn MP4 links in hydrated HTML
  if (videos.length === 0) {
    const cdnMatches = Array.from(
      html.matchAll(/https?:\/\/(?:cf-st|bolt-gcdn)\.sc-cdn\.net\/[^"'\s<>\\]+/gi)
    );
    for (const m of cdnMatches) {
      const clean = unescapeSnapUrl(m[0]);
      if (clean && !seenUrls.has(clean) && /\.mp4(?:\?|$)/i.test(clean)) {
        seenUrls.add(clean);
        videos.push({
          url: clean,
          height: 1080,
          mimeType: 'video/mp4',
          codecHint: 'h264',
          hasAudio: true,
          qualityLabel: '1080p HD MP4',
          headers,
        });
      }
    }
  }

  if (!meta.thumbnail) {
    const ogImg =
      html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i)?.[1] ||
      html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i)?.[1];
    const cleanImg = unescapeSnapUrl(ogImg);
    if (cleanImg) meta.thumbnail = cleanImg;
  }

  if (!meta.title) {
    const ogTitle =
      html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i)?.[1] ||
      html.match(/<title>([^<]+)<\/title>/i)?.[1];
    if (ogTitle) {
      const cleaned = decodeHtmlEntities(ogTitle)
        .replace(/\s*(?:\||on)\s*Snapchat$/i, '')
        .trim();
      if (cleaned) meta.title = cleaned;
    }
  }

  return { ...meta, videos };
}

export function extractSnapchatContentId(urlStr: string): string {
  const m = urlStr.match(
    /snapchat\.com\/(?:spotlight|t|p|s)\/([A-Za-z0-9_-]{5,48})/i
  ) || urlStr.match(/snapchat\.com\/add\/([^/?#]+)(?:\/([^/?#]+))?/i);
  if (m?.[2]) return `${m[1]}_${m[2]}`.slice(0, 32);
  if (m?.[1]) return m[1].slice(0, 32);
  return safeShortHash(urlStr);
}

export const snapchatExtractor: PlatformExtractor = {
  id: 'snapchat',
  supportedPlatforms: ['snapchat'],

  canHandle(_url: string, hostname: string): boolean {
    const h = hostname.toLowerCase();
    return h === 'snapchat.com' || h.endsWith('.snapchat.com');
  },

  async extract(ctx: ExtractionContext): Promise<ResolvedLinkMedia> {
    const { normalized, signal, onStatus } = ctx;
    onStatus?.('جاري استخراج فيديو سناب شات...', 'Extracting Snapchat Spotlight / Story...');

    const mobileHeaders = {
      ...getDefaultMobileHeaders(),
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    };
    const desktopHeaders = {
      ...getDefaultDesktopHeaders(),
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    };

    const [desktopHtml, mobileHtml] = await Promise.all([
      fetchTextSafe(normalized.finalUrl, { headers: desktopHeaders, redirect: 'follow' }, 7000, signal),
      fetchTextSafe(normalized.finalUrl, { headers: mobileHeaders, redirect: 'follow' }, 6500, signal),
    ]);

    const allVideos: RawVideoInput[] = [];
    let title = '';
    let artist = '';
    let thumbnail = '';
    let durationMs = 15000;
    let fallbackAudioUrl: string | undefined;

    for (const html of [desktopHtml, mobileHtml]) {
      if (!html) continue;
      const parsed = parseSnapchatHtml(html, mobileHeaders);
      allVideos.push(...parsed.videos);
      if (!title && parsed.title) title = parsed.title;
      if (!artist && parsed.artist) artist = parsed.artist;
      if (!thumbnail && parsed.thumbnail) thumbnail = parsed.thumbnail;
      if (parsed.durationMs) durationMs = parsed.durationMs;
    }

    // Silent cloud fallback if Snapchat returned an empty shell or geo/IP gate
    if (allVideos.length === 0) {
      const fallback = await resolveViaSilentFallback(normalized.finalUrl, signal);
      if (fallback) {
        allVideos.push(...fallback.videos);
        if (fallback.audioUrl) fallbackAudioUrl = fallback.audioUrl;
        if (!thumbnail && fallback.thumbnail) thumbnail = fallback.thumbnail;
        if (!title && fallback.title) title = fallback.title;
        if (!artist && fallback.artist) artist = fallback.artist;
      }
    }

    const rankedVideos = rankVideoVariantsForIOS(allVideos);
    if (rankedVideos.length === 0) {
      throw new Error(
        'تعذر استخراج فيديو عام من رابط سناب شات. تأكد أن المقطع Spotlight أو قصة عامة (Public Story).'
      );
    }

    const topVid = rankedVideos[0];
    const audioInputs = [
      ...(fallbackAudioUrl
        ? [
            {
              url: fallbackAudioUrl,
              mimeType: 'audio/mp4',
              ext: 'm4a' as const,
              bitrateKbps: 128,
              label: 'Raw M4A (AAC)',
              headers: mobileHeaders,
            },
          ]
        : []),
      {
        url: topVid.candidate.url,
        mimeType: 'video/mp4',
        ext: 'mp4' as const,
        bitrateKbps: 128,
        label: 'Snapchat Audio (AAC)',
        headers: mobileHeaders,
      },
    ];

    const bestAudio = selectBestRawAudioVariant(audioInputs, {
      isStudioMaster: false,
      matchMethod: 'direct',
    });

    const snapId = extractSnapchatContentId(normalized.finalUrl);
    const safeTitle =
      title.length > 74
        ? `${title.slice(0, 74).trim()}...`
        : title || `Snapchat Video ${snapId.slice(-6)}`;

    return {
      contentId: `sc_${snapId}`,
      platform: 'snapchat',
      sourceUrl: normalized.rawInput,
      canonicalUrl: normalized.finalUrl,
      contentKind: 'video_with_audio',
      title: safeTitle,
      artist: artist || 'Snapchat',
      thumbnail,
      durationMs: Math.max(1000, durationMs),
      videoVariants: rankedVideos,
      bestAudio,
      qualitySummary: `${rankedVideos.map((v) => v.shortLabel).slice(0, 2).join(' • ')} + Audio`,
      resolvedAtMs: Date.now(),
    };
  },
};

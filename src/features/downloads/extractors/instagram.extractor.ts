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
  fetchJsonSafe,
  fetchTextSafe,
  getDefaultDesktopHeaders,
  getDefaultMobileHeaders,
  safeShortHash,
} from './baseExtractor';

export function parseInstagramUrl(urlStr: string): {
  kind: 'reel' | 'post' | 'tv' | 'story' | 'unknown';
  shortcode: string | null;
} {
  if (/instagram\.com\/stories\//i.test(urlStr)) {
    return { kind: 'story', shortcode: null };
  }
  const m = urlStr.match(/instagram\.com\/(?:[^/]+\/)?(reel|reels|p|tv)\/([A-Za-z0-9_-]{5,24})/i);
  if (m?.[1] && m?.[2]) {
    const rawKind = m[1].toLowerCase();
    const kind = rawKind === 'reel' || rawKind === 'reels' ? 'reel' : rawKind === 'tv' ? 'tv' : 'post';
    return { kind, shortcode: m[2] };
  }
  return { kind: 'unknown', shortcode: null };
}

function unescapeEmbeddedUrl(raw?: string | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const cleaned = raw
    .replace(/\\u0026/gi, '&')
    .replace(/\\u002F/gi, '/')
    .replace(/\\\//g, '/')
    .replace(/&amp;/g, '&')
    .trim();
  return cleaned.startsWith('http') ? cleaned : null;
}

function collectInstagramMediaFromObject(
  obj: any,
  videos: RawVideoInput[],
  meta: { title?: string; artist?: string; thumbnail?: string; durationMs?: number },
  headers: Record<string, string>,
  depth = 0
) {
  if (!obj || typeof obj !== 'object' || depth > 10) return;
  if (Array.isArray(obj)) {
    for (const item of obj) {
      collectInstagramMediaFromObject(item, videos, meta, headers, depth + 1);
    }
    return;
  }

  // Direct video_url (Reels, Posts, Carousel items)
  if (typeof obj.video_url === 'string') {
    const clean = unescapeEmbeddedUrl(obj.video_url);
    if (clean) {
      videos.push({
        url: clean,
        width: Number(obj.dimensions?.width || obj.original_width) || undefined,
        height: Number(obj.dimensions?.height || obj.original_height) || 1080,
        mimeType: 'video/mp4',
        codecHint: 'h264',
        hasAudio: true,
        headers,
      });
    }
  }

  // video_versions array (multiple resolutions when exposed by GraphQL/embed)
  if (Array.isArray(obj.video_versions)) {
    for (const v of obj.video_versions) {
      const clean = unescapeEmbeddedUrl(v?.url);
      if (clean) {
        videos.push({
          url: clean,
          width: Number(v.width) || undefined,
          height: Number(v.height) || undefined,
          mimeType: 'video/mp4',
          codecHint: 'h264',
          hasAudio: true,
          headers,
        });
      }
    }
  }

  if (!meta.thumbnail) {
    const thumbCand = obj.display_url || obj.thumbnail_src || obj.image_versions2?.candidates?.[0]?.url;
    const cleanThumb = unescapeEmbeddedUrl(thumbCand);
    if (cleanThumb) meta.thumbnail = cleanThumb;
  }

  if (!meta.artist) {
    const userCand = obj.owner?.username || obj.user?.username || obj.owner?.full_name;
    if (typeof userCand === 'string' && userCand.trim()) {
      meta.artist = `@${userCand.trim().replace(/^@/, '')}`;
    }
  }

  if (!meta.title) {
    const capCand =
      obj.edge_media_to_caption?.edges?.[0]?.node?.text ||
      obj.caption?.text ||
      (typeof obj.title === 'string' ? obj.title : undefined);
    if (typeof capCand === 'string' && capCand.trim()) {
      meta.title = decodeHtmlEntities(capCand.trim());
    }
  }

  if (!meta.durationMs && typeof obj.video_duration === 'number' && obj.video_duration > 0) {
    meta.durationMs = Math.round(obj.video_duration * 1000);
  }

  for (const val of Object.values(obj)) {
    if (val && typeof val === 'object') {
      collectInstagramMediaFromObject(val, videos, meta, headers, depth + 1);
    }
  }
}

function extractBalancedJsonObject(source: string, openBraceIndex: number): string | null {
  if (source[openBraceIndex] !== '{') return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = openBraceIndex; i < source.length; i++) {
    const ch = source[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return source.slice(openBraceIndex, i + 1);
      }
    }
  }
  return null;
}

export function extractInstagramEmbedMedia(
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
  const meta: { title?: string; artist?: string; thumbnail?: string; durationMs?: number } = {};

  // 1. Parse balanced embedded JSON blocks (gql_data / shortcode_media) handling arbitrary nesting
  const gqlKeyRegex = /"(?:gql_data|shortcode_media)"\s*:\s*\{/g;
  let gqlMatch: RegExpExecArray | null;
  while ((gqlMatch = gqlKeyRegex.exec(html)) !== null) {
    const braceStart = gqlMatch.index + gqlMatch[0].length - 1;
    const rawJson = extractBalancedJsonObject(html, braceStart);
    if (!rawJson) continue;
    try {
      const parsed = JSON.parse(rawJson);
      collectInstagramMediaFromObject(parsed, videos, meta, headers);
    } catch {
      // Fallback to regex scan below
    }
  }

  // 2. Direct regex extraction for escaped or unescaped `video_url` in embed payload (covers Carousels too)
  const videoUrlMatches = Array.from(
    html.matchAll(/"video_url"\s*:\s*"((?:https?:\\?\/\\?\/)[^"]+)"/gi)
  );
  for (const m of videoUrlMatches) {
    const clean = unescapeEmbeddedUrl(m[1]);
    if (clean) {
      videos.push({
        url: clean,
        height: 1080,
        mimeType: 'video/mp4',
        codecHint: 'h264',
        hasAudio: true,
        headers,
      });
    }
  }

  if (!meta.durationMs) {
    const durMatch = html.match(/"video_duration"\s*:\s*([0-9]+(?:\.[0-9]+)?)/i);
    if (durMatch?.[1]) {
      const secs = Number(durMatch[1]);
      if (Number.isFinite(secs) && secs > 0) {
        meta.durationMs = Math.round(secs * 1000);
      }
    }
  }

  // 3. OpenGraph og:video / og:image / og:title fallback
  const ogVideo = html.match(/<meta[^>]+property=["']og:video(?::secure_url)?["'][^>]+content=["']([^"']+)["']/i);
  if (ogVideo?.[1]) {
    const clean = unescapeEmbeddedUrl(ogVideo[1]);
    if (clean) {
      videos.push({
        url: clean,
        height: 720,
        mimeType: 'video/mp4',
        codecHint: 'h264',
        hasAudio: true,
        headers,
      });
    }
  }

  if (!meta.thumbnail) {
    const ogImg =
      html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i)?.[1] ||
      html.match(/"display_url"\s*:\s*"((?:https?:\\?\/\\?\/)[^"]+)"/i)?.[1] ||
      html.match(/class=["']EmbeddedMediaImage["'][^>]+src=["']([^"']+)["']/i)?.[1];
    const cleanImg = unescapeEmbeddedUrl(ogImg);
    if (cleanImg) meta.thumbnail = cleanImg;
  }

  if (!meta.artist) {
    const userMatch =
      html.match(/"username"\s*:\s*"([^"]+)"/)?.[1] ||
      html.match(/class=["']UsernameText["'][^>]*>([^<]+)</i)?.[1];
    if (userMatch) meta.artist = `@${decodeHtmlEntities(userMatch).replace(/^@/, '')}`;
  }

  if (!meta.title) {
    const capMatch =
      html.match(/class=["']Caption["'][^>]*>[\s\S]*?<\/a>([\s\S]*?)<\/div>/i)?.[1] ||
      html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i)?.[1];
    if (capMatch) {
      const stripped = decodeHtmlEntities(capMatch.replace(/<[^>]+>/g, ' '));
      if (stripped) meta.title = stripped;
    }
  }

  const lowerHtml = html.toLowerCase();
  const isPrivateOrLoginWall =
    videos.length === 0 &&
    (lowerHtml.includes('this account is private') ||
      lowerHtml.includes('loginandregister') ||
      lowerHtml.includes('accounts/login') ||
      lowerHtml.includes('sorry, this page isn') ||
      lowerHtml.includes('watch on instagram'));

  return { ...meta, videos, isPrivateOrLoginWall };
}

export const instagramExtractor: PlatformExtractor = {
  id: 'instagram',
  supportedPlatforms: ['instagram'],

  canHandle(_url: string, hostname: string): boolean {
    const h = hostname.toLowerCase();
    return h === 'instagram.com' || h === 'instagr.am' || h.endsWith('.instagram.com');
  },

  async extract(ctx: ExtractionContext): Promise<ResolvedLinkMedia> {
    const { normalized, signal, onStatus } = ctx;
    const parsed = parseInstagramUrl(normalized.finalUrl);

    if (parsed.kind === 'story') {
      throw new Error(
        'القصص (Instagram Stories) مقيدة بتسجيل الدخول ولا يمكن تحميلها عبر رابط عام.'
      );
    }

    if (!parsed.shortcode) {
      throw new Error('لم يتم العثور على رابط Reel أو منشور Instagram صالح.');
    }

    onStatus?.('جاري استخراج فيديو إنستغرام...', 'Extracting Instagram Reel / Video...');

    const mobileHeaders = getDefaultMobileHeaders();
    const desktopHeaders = getDefaultDesktopHeaders();
    const embedSegment = parsed.kind === 'reel' ? 'reel' : 'p';
    const embedUrl = `https://www.instagram.com/${embedSegment}/${parsed.shortcode}/embed/captioned/`;
    const postUrl = `https://www.instagram.com/${embedSegment}/${parsed.shortcode}/`;

    // Race Embed captioned page + public JSON endpoint concurrently
    const [embedHtml, postJson, postHtml] = await Promise.all([
      fetchTextSafe(embedUrl, { headers: desktopHeaders }, 6500, signal),
      fetchJsonSafe(
        `https://www.instagram.com/p/${parsed.shortcode}/?__a=1&__d=dis`,
        {
          headers: {
            ...mobileHeaders,
            Accept: 'application/json',
            'X-IG-App-ID': '936619743392459',
          },
        },
        4500,
        signal
      ),
      fetchTextSafe(postUrl, { headers: mobileHeaders }, 5500, signal),
    ]);

    const allVideos: RawVideoInput[] = [];
    let title = '';
    let artist = '';
    let thumbnail = '';
    let durationMs = 20000;
    let sawPrivateWall = false;

    if (postJson) {
      const meta: { title?: string; artist?: string; thumbnail?: string; durationMs?: number } = {};
      collectInstagramMediaFromObject(postJson, allVideos, meta, mobileHeaders);
      if (meta.title) title = meta.title;
      if (meta.artist) artist = meta.artist;
      if (meta.thumbnail) thumbnail = meta.thumbnail;
      if (meta.durationMs) durationMs = meta.durationMs;
    }

    if (embedHtml) {
      const emb = extractInstagramEmbedMedia(embedHtml, mobileHeaders);
      allVideos.push(...emb.videos);
      if (!title && emb.title) title = emb.title;
      if (!artist && emb.artist) artist = emb.artist;
      if (!thumbnail && emb.thumbnail) thumbnail = emb.thumbnail;
      if (emb.durationMs) durationMs = emb.durationMs;
      if (emb.isPrivateOrLoginWall) sawPrivateWall = true;
    }

    if (allVideos.length === 0 && postHtml) {
      const pageRes = extractInstagramEmbedMedia(postHtml, mobileHeaders);
      allVideos.push(...pageRes.videos);
      if (!title && pageRes.title) title = pageRes.title;
      if (!artist && pageRes.artist) artist = pageRes.artist;
      if (!thumbnail && pageRes.thumbnail) thumbnail = pageRes.thumbnail;
      if (pageRes.isPrivateOrLoginWall) sawPrivateWall = true;
    }

    const rankedVideos = rankVideoVariantsForIOS(allVideos);
    if (rankedVideos.length === 0) {
      if (sawPrivateWall) {
        throw new Error(
          'هذا المنشور من حساب خاص أو يتطلب تسجيل الدخول في إنستغرام ولا يمكن سحبه برابط عام.'
        );
      }
      throw new Error(
        'لم يتم العثور على فيديو قابل للتحميل في رابط إنستغرام (قد يكون صورة ثابتة فقط أو حساباً خاصاً).'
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
          label: 'Instagram Reel Audio (Raw MP4 Track)',
          headers: mobileHeaders,
        },
      ],
      { isStudioMaster: false, matchMethod: 'direct' }
    );

    const safeTitle =
      title.length > 74
        ? `${title.slice(0, 74).trim()}...`
        : title || `Instagram Reel ${parsed.shortcode.slice(0, 6)}`;

    return {
      contentId: `ig_${parsed.shortcode || safeShortHash(normalized.finalUrl)}`,
      platform: 'instagram',
      sourceUrl: normalized.rawInput,
      canonicalUrl: postUrl,
      contentKind: 'video_with_audio',
      title: safeTitle,
      artist: artist || 'Instagram Creator',
      thumbnail,
      durationMs: Math.max(1000, durationMs),
      videoVariants: rankedVideos,
      bestAudio,
      qualitySummary: `${rankedVideos.map((v) => v.shortLabel).slice(0, 3).join(' • ')} + Raw Audio`,
      resolvedAtMs: Date.now(),
    };
  },
};

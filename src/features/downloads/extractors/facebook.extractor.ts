import {
  rankVideoVariantsForIOS,
  selectBestRawAudioVariant,
  type RawAudioInput,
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
  fetchWithAbort,
  getDefaultDesktopHeaders,
  getDefaultMobileHeaders,
  safeShortHash,
} from './baseExtractor';
import {
  extractDashStreamsFromXml,
  resolveViaSilentFallback,
} from './silentFallbackResolver';

export function extractFacebookVideoId(urlStr: string): string | null {
  const patterns = [
    /facebook\.com\/reels?\/(\d{8,24})/i,
    /facebook\.com\/watch\/?\?[^#]*\bv=(\d{8,24})/i,
    /facebook\.com\/[^/]+\/videos\/(?:[^/]+\/)?(\d{8,24})/i,
    /facebook\.com\/video\.php\?[^#]*\bv=(\d{8,24})/i,
    /facebook\.com\/share\/(?:[vrp]\/)?([A-Za-z0-9_-]{6,32})/i,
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
  let cleaned = raw
    .replace(/\\\\u0026/gi, '&')
    .replace(/\\u0026/gi, '&')
    .replace(/\\\\u002F/gi, '/')
    .replace(/\\u002F/gi, '/')
    .replace(/\\\\\//g, '/')
    .replace(/\\\//g, '/')
    .replace(/&amp;/g, '&')
    .replace(/\\"/g, '"')
    .trim();
  if (cleaned.startsWith('"') && cleaned.endsWith('"')) {
    cleaned = cleaned.slice(1, -1);
  }
  if (cleaned.includes('%3A%2F%2F')) {
    try {
      cleaned = decodeURIComponent(cleaned);
    } catch {
      // Keep original
    }
  }
  return cleaned.startsWith('http') ? cleaned : null;
}

function unwrapFacebookLoginRedirect(urlStr: string): string {
  try {
    const parsed = new URL(urlStr);
    if (/\/login/i.test(parsed.pathname)) {
      const next = parsed.searchParams.get('next');
      if (next) {
        const decoded = decodeURIComponent(next);
        if (decoded.startsWith('http')) return decoded;
        if (decoded.startsWith('/')) return `https://www.facebook.com${decoded}`;
      }
    }
  } catch {
    // Ignore
  }
  return urlStr;
}

/**
 * Unwraps modern Facebook share links (`/share/r/...`, `/share/v/...`, `fb.watch/...`)
 * across multi-hop HTTP redirects, login `?next=` traps, and HTML canonical tags.
 */
async function resolveFacebookCanonicalUrl(
  rawUrl: string,
  desktopHeaders: Record<string, string>,
  signal?: AbortSignal
): Promise<{ canonicalUrl: string; initialHtml: string | null }> {
  let target = unwrapFacebookLoginRedirect(rawUrl)
    .replace('://m.facebook.com', '://www.facebook.com')
    .replace('://web.facebook.com', '://www.facebook.com')
    .replace('://mbasic.facebook.com', '://www.facebook.com');

  try {
    const res = await fetchWithAbort(
      target,
      { method: 'GET', redirect: 'follow', headers: desktopHeaders },
      6800,
      signal
    );
    const landed = unwrapFacebookLoginRedirect(res.url || target);
    const html = res.ok ? await res.text() : null;

    if (landed && landed.startsWith('http') && !/\/login/i.test(landed)) {
      target = landed.replace('://m.facebook.com', '://www.facebook.com');
    }

    // If still a /share/ URL, inspect HTML canonical / og:url / reel link
    if (html && /\/share\//i.test(target)) {
      const canon =
        html.match(/<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)["']/i)?.[1] ||
        html.match(/<meta[^>]+property=["']og:url["'][^>]+content=["']([^"']+)["']/i)?.[1] ||
        html.match(/"canonical_url"\s*:\s*"((?:https?:\\?\/\\?\/)[^"]+)"/i)?.[1];
      const cleanCanon = unescapeFbUrl(canon);
      if (cleanCanon && !/\/login/i.test(cleanCanon) && !/\/share\//i.test(cleanCanon)) {
        target = cleanCanon;
      }
    }

    return { canonicalUrl: target, initialHtml: html };
  } catch {
    return { canonicalUrl: target, initialHtml: null };
  }
}

export function parseFacebookVideoHtml(
  html: string,
  headers: Record<string, string>
): {
  videos: RawVideoInput[];
  audios: RawAudioInput[];
  title?: string;
  artist?: string;
  thumbnail?: string;
  durationMs?: number;
  isPrivateOrLoginWall: boolean;
} {
  const videos: RawVideoInput[] = [];
  const audios: RawAudioInput[] = [];
  const seenVideoUrls = new Set<string>();

  const pushVideo = (v: RawVideoInput) => {
    if (!v.url || seenVideoUrls.has(v.url) || v.url.includes('.m3u8')) return;
    seenVideoUrls.add(v.url);
    videos.push(v);
  };

  // Pre-normalize double-escaped JSON strings if present
  const normalizedHtml = html.includes('\\"browser_native_')
    ? html.replace(/\\"/g, '"').replace(/\\\\\//g, '/')
    : html;

  const hdPatterns = [
    /"browser_native_hd_url"\s*:\s*"((?:https?:\\?\/\\?\/)[^"]+)"/gi,
    /"playable_url_quality_hd"\s*:\s*"((?:https?:\\?\/\\?\/)[^"]+)"/gi,
    /"hd_src"\s*:\s*"((?:https?:\\?\/\\?\/)[^"]+)"/gi,
    /"hd_src_no_ratelimit"\s*:\s*"((?:https?:\\?\/\\?\/)[^"]+)"/gi,
    /"progressive_url"\s*:\s*"((?:https?:\\?\/\\?\/)[^"]+)"[^}]{0,120}"quality"\s*:\s*"HD"/gi,
  ];

  const sdPatterns = [
    /"browser_native_sd_url"\s*:\s*"((?:https?:\\?\/\\?\/)[^"]+)"/gi,
    /"playable_url"\s*:\s*"((?:https?:\\?\/\\?\/)[^"]+)"/gi,
    /"sd_src"\s*:\s*"((?:https?:\\?\/\\?\/)[^"]+)"/gi,
    /"sd_src_no_ratelimit"\s*:\s*"((?:https?:\\?\/\\?\/)[^"]+)"/gi,
    /"progressive_url"\s*:\s*"((?:https?:\\?\/\\?\/)[^"]+)"/gi,
  ];

  for (const pat of hdPatterns) {
    for (const m of normalizedHtml.matchAll(pat)) {
      const clean = unescapeFbUrl(m[1]);
      if (clean) {
        pushVideo({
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
    for (const m of normalizedHtml.matchAll(pat)) {
      const clean = unescapeFbUrl(m[1]);
      if (clean) {
        pushVideo({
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

  // mbasic / video_redirect/?src= fallback (classic reliable public video link)
  const redirectMatches = Array.from(html.matchAll(/\/video_redirect\/\?src=([^"'\s&]+)/gi));
  for (const m of redirectMatches) {
    const clean = unescapeFbUrl(m[1]);
    if (clean) {
      pushVideo({
        url: clean,
        height: 720,
        mimeType: 'video/mp4',
        codecHint: 'h264',
        hasAudio: true,
        qualityLabel: '720p HD MP4',
        headers,
      });
    }
  }

  // DASH XML manifest (extracts raw .m4a audio stream separately from video!)
  const dashMatches = Array.from(
    html.matchAll(/"(?:dash_manifest|manifest_xml|video_dash_manifest)"\s*:\s*"((?:[^"\\]|\\.)+)"/gi)
  );
  for (const dm of dashMatches) {
    if (!dm[1]) continue;
    const dash = extractDashStreamsFromXml(dm[1], headers);
    for (const a of dash.audios) {
      audios.push({
        url: a.url,
        mimeType: 'audio/mp4',
        ext: 'm4a',
        bitrateKbps: a.bitrateKbps,
        label: `Raw M4A (AAC) • ${a.bitrateKbps} kbps`,
        headers,
      });
    }
  }

  // Fallback og:video
  const ogVideo = html.match(
    /<meta[^>]+property=["']og:video(?::secure_url|:url)?["'][^>]+content=["']([^"']+)["']/i
  )?.[1];
  const cleanOgVid = unescapeFbUrl(ogVideo);
  if (cleanOgVid && cleanOgVid.includes('.mp4')) {
    pushVideo({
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
    normalizedHtml.match(/"name"\s*:\s*"([^"]{3,120})"\s*,\s*"description"/i)?.[1] ||
    html.match(/<title>([^<]+)<\/title>/i)?.[1];
  const title = rawTitle
    ? decodeHtmlEntities(rawTitle)
        .replace(/\s*\|\s*Facebook$/i, '')
        .replace(/^Facebook$/i, '')
        .trim()
    : undefined;

  const rawThumb =
    normalizedHtml.match(/"preferred_thumbnail"\s*:\s*\{\s*"image"\s*:\s*\{\s*"uri"\s*:\s*"([^"]+)"/i)?.[1] ||
    normalizedHtml.match(/"thumbnailImage"\s*:\s*\{\s*"uri"\s*:\s*"([^"]+)"/i)?.[1] ||
    html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i)?.[1];
  const thumbnail = unescapeFbUrl(rawThumb) || undefined;

  const ownerMatch =
    normalizedHtml.match(/"owning_profile"\s*:\s*\{[^}]*"name"\s*:\s*"([^"]+)"/i)?.[1] ||
    normalizedHtml.match(/"owner"\s*:\s*\{[^}]*"name"\s*:\s*"([^"]+)"/i)?.[1] ||
    normalizedHtml.match(/"actor_name"\s*:\s*"([^"]+)"/i)?.[1];
  const artist = ownerMatch ? decodeHtmlEntities(ownerMatch) : undefined;

  const durMatch = normalizedHtml.match(/"playable_duration_in_ms"\s*:\s*(\d{4,8})/);
  const durationMs = durMatch?.[1] ? Number(durMatch[1]) : undefined;

  const lower = html.toLowerCase();
  const isPrivateOrLoginWall =
    videos.length === 0 &&
    (lower.includes('you must log in to continue') ||
      lower.includes("this content isn't available") ||
      lower.includes('login_form') ||
      lower.includes('private group'));

  return { videos, audios, title, artist, thumbnail, durationMs, isPrivateOrLoginWall };
}

export const facebookExtractor: PlatformExtractor = {
  id: 'facebook',
  supportedPlatforms: ['facebook'],

  canHandle(_url: string, hostname: string): boolean {
    const h = hostname.toLowerCase();
    return (
      h === 'facebook.com' ||
      h === 'm.facebook.com' ||
      h === 'web.facebook.com' ||
      h === 'mbasic.facebook.com' ||
      h === 'fb.watch' ||
      h.endsWith('.facebook.com')
    );
  },

  async extract(ctx: ExtractionContext): Promise<ResolvedLinkMedia> {
    const { normalized, signal, onStatus } = ctx;
    if (/facebook\.com\/stories\//i.test(normalized.finalUrl)) {
      throw new Error('قصص فيسبوك (Stories) تتطلب تسجيل الدخول ولا يمكن تحميلها برابط عام.');
    }

    onStatus?.(
      'جاري استخراج جودات فيديو فيسبوك (HD / SD)...',
      'Extracting Facebook HD & SD video...'
    );

    const desktopHeaders = {
      ...getDefaultDesktopHeaders(),
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
      'Sec-Fetch-Dest': 'document',
      'Sec-Fetch-Mode': 'navigate',
      'Sec-Fetch-Site': 'none',
      'Sec-Fetch-User': '?1',
      'Upgrade-Insecure-Requests': '1',
    };
    const mobileHeaders = getDefaultMobileHeaders();

    // Step 1: Resolve multi-hop /share/r/, /share/v/, fb.watch redirects cleanly
    const { canonicalUrl, initialHtml } = await resolveFacebookCanonicalUrl(
      normalized.finalUrl,
      desktopHeaders,
      signal
    );

    const embedUrl = `https://www.facebook.com/plugins/video.php?href=${encodeURIComponent(canonicalUrl)}&show_text=0`;

    // Fetch embed player in parallel (plus canonical page if initialHtml wasn't on canonicalUrl)
    const [embedHtml, canonicalHtml] = await Promise.all([
      fetchTextSafe(embedUrl, { headers: desktopHeaders }, 5500, signal),
      initialHtml && canonicalUrl === normalized.finalUrl
        ? Promise.resolve(null)
        : fetchTextSafe(canonicalUrl, { headers: desktopHeaders }, 6000, signal),
    ]);

    const allVideos: RawVideoInput[] = [];
    const allAudios: RawAudioInput[] = [];
    let title = '';
    let artist = '';
    let thumbnail = '';
    let durationMs = 20000;
    let sawPrivateWall = false;

    const ingestHtml = (html: string | null) => {
      if (!html) return;
      const parsed = parseFacebookVideoHtml(html, mobileHeaders);
      allVideos.push(...parsed.videos);
      allAudios.push(...parsed.audios);
      if (!title && parsed.title) title = parsed.title;
      if (!artist && parsed.artist) artist = parsed.artist;
      if (!thumbnail && parsed.thumbnail) thumbnail = parsed.thumbnail;
      if (parsed.durationMs) durationMs = parsed.durationMs;
      if (parsed.isPrivateOrLoginWall) sawPrivateWall = true;
    };

    ingestHtml(initialHtml);
    ingestHtml(canonicalHtml);
    ingestHtml(embedHtml);

    // Step 2: mbasic fallback if desktop/embed didn't expose stream URLs
    if (allVideos.length === 0) {
      const mbasicUrl = canonicalUrl.replace('://www.facebook.com', '://mbasic.facebook.com');
      const mbasicHtml = await fetchTextSafe(mbasicUrl, { headers: mobileHeaders }, 5000, signal);
      ingestHtml(mbasicHtml);
    }

    // Step 3: Silent cloud fallback when Facebook blocks residential/datacenter IP
    if (allVideos.length === 0) {
      const fallback = await resolveViaSilentFallback(canonicalUrl, signal);
      if (fallback) {
        allVideos.push(...fallback.videos);
        if (fallback.audioUrl) {
          allAudios.push({
            url: fallback.audioUrl,
            mimeType: 'audio/mp4',
            ext: 'm4a',
            bitrateKbps: 128,
            label: 'Raw M4A (AAC)',
            headers: mobileHeaders,
          });
        }
        if (!thumbnail && fallback.thumbnail) thumbnail = fallback.thumbnail;
        if (!title && fallback.title) title = fallback.title;
        if (!artist && fallback.artist) artist = fallback.artist;
      }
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
    const audioInputs: RawAudioInput[] = [
      ...allAudios,
      {
        url: topVid.candidate.url,
        mimeType: 'video/mp4',
        ext: 'mp4',
        bitrateKbps: 128,
        label: 'Raw Audio (AAC)',
        headers: mobileHeaders,
      },
    ];

    const bestAudio = selectBestRawAudioVariant(audioInputs, {
      isStudioMaster: false,
      matchMethod: 'direct',
    });

    const fbId = extractFacebookVideoId(canonicalUrl) || safeShortHash(canonicalUrl);
    const safeTitle =
      title.length > 74 ? `${title.slice(0, 74).trim()}...` : title || `Facebook Video ${fbId.slice(-6)}`;

    return {
      contentId: `fb_${fbId}`,
      platform: 'facebook',
      sourceUrl: normalized.rawInput,
      canonicalUrl,
      contentKind: 'video_with_audio',
      title: safeTitle,
      artist: artist || 'Facebook',
      thumbnail,
      durationMs: Math.max(1000, durationMs),
      videoVariants: rankedVideos,
      bestAudio,
      qualitySummary: `${rankedVideos.map((v) => v.shortLabel).slice(0, 2).join(' • ')} + Audio`,
      resolvedAtMs: Date.now(),
    };
  },
};

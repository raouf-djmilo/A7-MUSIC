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
  fetchJsonSafe,
  fetchTextSafe,
  getDefaultDesktopHeaders,
  getDefaultMobileHeaders,
  safeShortHash,
} from './baseExtractor';
import {
  extractDashStreamsFromXml,
  resolveViaSilentFallback,
} from './silentFallbackResolver';

export function parseInstagramUrl(urlStr: string): {
  kind: 'reel' | 'post' | 'tv' | 'story' | 'share' | 'unknown';
  shortcode: string | null;
} {
  if (/instagram\.com\/stories\//i.test(urlStr)) {
    const storyMatch = urlStr.match(/instagram\.com\/stories\/[^/]+\/(\d{8,24})/i);
    return { kind: 'story', shortcode: storyMatch?.[1] || null };
  }
  const shareMatch = urlStr.match(/instagram\.com\/share\/(?:(reel|p)\/)?([A-Za-z0-9_-]{5,32})/i);
  if (shareMatch?.[2]) {
    return { kind: shareMatch[1]?.toLowerCase() === 'reel' ? 'reel' : 'share', shortcode: shareMatch[2] };
  }
  const m = urlStr.match(
    /(?:instagram\.com|instagr\.am)\/(?:[^/]+\/)?(reel|reels|p|tv)\/([A-Za-z0-9_-]{5,24})/i
  );
  if (m?.[1] && m?.[2]) {
    const rawKind = m[1].toLowerCase();
    const kind = rawKind === 'reel' || rawKind === 'reels' ? 'reel' : rawKind === 'tv' ? 'tv' : 'post';
    return { kind, shortcode: m[2] };
  }
  return { kind: 'unknown', shortcode: null };
}

function unescapeEmbeddedUrl(raw?: string | null): string | null {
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
  return cleaned.startsWith('http') ? cleaned : null;
}

interface IgCollectedMeta {
  title?: string;
  artist?: string;
  thumbnail?: string;
  durationMs?: number;
  musicTitle?: string;
  musicArtist?: string;
}

function collectInstagramMediaFromObject(
  obj: any,
  videos: RawVideoInput[],
  audios: RawAudioInput[],
  meta: IgCollectedMeta,
  headers: Record<string, string>,
  depth = 0
) {
  if (!obj || typeof obj !== 'object' || depth > 12) return;
  if (Array.isArray(obj)) {
    for (const item of obj) {
      collectInstagramMediaFromObject(item, videos, audios, meta, headers, depth + 1);
    }
    return;
  }

  // Direct video_url (Reels, Posts, Carousel items, GraphQL xdt_shortcode_media)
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

  // DASH manifest (provides true raw .m4a audio stream separate from video!)
  const dashXml =
    typeof obj.video_dash_manifest === 'string'
      ? obj.video_dash_manifest
      : typeof obj.dash_info?.video_dash_manifest === 'string'
        ? obj.dash_info.video_dash_manifest
        : null;
  if (dashXml) {
    const dash = extractDashStreamsFromXml(dashXml, headers);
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

  // Music attribution info (Reels song title + artist)
  if (obj.clips_music_attribution_info && typeof obj.clips_music_attribution_info === 'object') {
    const songName = obj.clips_music_attribution_info.song_name;
    const artistName = obj.clips_music_attribution_info.artist_name;
    if (
      typeof songName === 'string' &&
      songName.trim() &&
      !/^original audio$/i.test(songName.trim())
    ) {
      meta.musicTitle = decodeHtmlEntities(songName.trim());
    }
    if (typeof artistName === 'string' && artistName.trim()) {
      meta.musicArtist = decodeHtmlEntities(artistName.trim());
    }
  }

  if (!meta.thumbnail) {
    const thumbCand =
      obj.display_url ||
      obj.thumbnail_src ||
      obj.image_versions2?.candidates?.[0]?.url ||
      obj.display_resources?.[obj.display_resources.length - 1]?.src;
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
      collectInstagramMediaFromObject(val, videos, audios, meta, headers, depth + 1);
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
  audios: RawAudioInput[];
  title?: string;
  artist?: string;
  thumbnail?: string;
  durationMs?: number;
  musicTitle?: string;
  musicArtist?: string;
  isPrivateOrLoginWall: boolean;
} {
  const videos: RawVideoInput[] = [];
  const audios: RawAudioInput[] = [];
  const meta: IgCollectedMeta = {};

  // Pre-create an unescaped view for JS-string-encoded embed payloads (\"video_url\":\"https:\\\/\\\/...\")
  const normalizedHtml = html.includes('\\"video_url\\"')
    ? html.replace(/\\"/g, '"').replace(/\\\\\//g, '/')
    : html;

  // 1. Parse balanced embedded JSON blocks (gql_data / shortcode_media / xdt_shortcode_media)
  const gqlKeyRegex = /"(?:gql_data|shortcode_media|xdt_shortcode_media)"\s*:\s*\{/g;
  for (const source of html === normalizedHtml ? [html] : [html, normalizedHtml]) {
    let gqlMatch: RegExpExecArray | null;
    gqlKeyRegex.lastIndex = 0;
    while ((gqlMatch = gqlKeyRegex.exec(source)) !== null) {
      const braceStart = gqlMatch.index + gqlMatch[0].length - 1;
      const rawJson = extractBalancedJsonObject(source, braceStart);
      if (!rawJson) continue;
      try {
        const parsed = JSON.parse(rawJson);
        collectInstagramMediaFromObject(parsed, videos, audios, meta, headers);
      } catch {
        // Fallback to regex scan below
      }
    }
  }

  // 2. Direct regex extraction for escaped or unescaped `video_url` & `video_versions`
  for (const source of html === normalizedHtml ? [html] : [html, normalizedHtml]) {
    const videoUrlMatches = Array.from(
      source.matchAll(/"video_url"\s*:\s*"((?:https?:\\?\/\\?\/)[^"]+)"/gi)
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
  }

  // Extract DASH XML manifest if present inline in HTML
  const dashMatch = html.match(/"video_dash_manifest"\s*:\s*"((?:[^"\\]|\\.)+)"/i);
  if (dashMatch?.[1]) {
    const dash = extractDashStreamsFromXml(dashMatch[1], headers);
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

  if (!meta.durationMs) {
    const durMatch = normalizedHtml.match(/"video_duration"\s*:\s*([0-9]+(?:\.[0-9]+)?)/i);
    if (durMatch?.[1]) {
      const secs = Number(durMatch[1]);
      if (Number.isFinite(secs) && secs > 0) {
        meta.durationMs = Math.round(secs * 1000);
      }
    }
  }

  // 3. OpenGraph og:video / og:image / og:title fallback
  const ogVideo = html.match(
    /<meta[^>]+property=["']og:video(?::secure_url)?["'][^>]+content=["']([^"']+)["']/i
  );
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
      normalizedHtml.match(/"display_url"\s*:\s*"((?:https?:\\?\/\\?\/)[^"]+)"/i)?.[1] ||
      normalizedHtml.match(/"thumbnail_src"\s*:\s*"((?:https?:\\?\/\\?\/)[^"]+)"/i)?.[1] ||
      html.match(/class=["']EmbeddedMediaImage["'][^>]+src=["']([^"']+)["']/i)?.[1];
    const cleanImg = unescapeEmbeddedUrl(ogImg);
    if (cleanImg) meta.thumbnail = cleanImg;
  }

  if (!meta.artist) {
    const userMatch =
      normalizedHtml.match(/"username"\s*:\s*"([^"]+)"/)?.[1] ||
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

  return { ...meta, videos, audios, isPrivateOrLoginWall };
}

async function fetchInstagramPublicGraphQL(
  shortcode: string,
  headers: Record<string, string>,
  signal?: AbortSignal
): Promise<any | null> {
  const docIds = ['8845758582119845', '10015901848480474'];
  const variables = JSON.stringify({
    shortcode,
    fetch_tagged_user_count: null,
    hoisted_comment_id: null,
    hoisted_reply_id: null,
  });

  for (const docId of docIds) {
    if (signal?.aborted) return null;
    const body = new URLSearchParams({
      av: '0',
      __d: 'www',
      __user: '0',
      __a: '1',
      lsd: 'AVqbxe3J_YA',
      fb_api_caller_class: 'RelayModern',
      fb_api_req_friendly_name: 'PolarisPostActionLoadPostQueryQuery',
      variables,
      doc_id: docId,
    }).toString();

    const json = await fetchJsonSafe(
      'https://www.instagram.com/graphql/query',
      {
        method: 'POST',
        headers: {
          ...headers,
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: '*/*',
          'X-IG-App-ID': '936619743392459',
          'X-FB-LSD': 'AVqbxe3J_YA',
          'X-ASBD-ID': '129477',
          Origin: 'https://www.instagram.com',
          Referer: `https://www.instagram.com/p/${shortcode}/`,
          'Sec-Fetch-Site': 'same-origin',
          'Sec-Fetch-Mode': 'cors',
        },
        body,
      },
      5200,
      signal
    );

    if (json?.data?.xdt_shortcode_media) {
      return json.data.xdt_shortcode_media;
    }
  }
  return null;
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

    const mobileHeaders = {
      ...getDefaultMobileHeaders(),
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    };
    const desktopHeaders = {
      ...getDefaultDesktopHeaders(),
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    };
    const embedSegment = parsed.kind === 'reel' ? 'reel' : 'p';
    const embedCaptionedUrl = `https://www.instagram.com/${embedSegment}/${parsed.shortcode}/embed/captioned/`;
    const postUrl = `https://www.instagram.com/${embedSegment}/${parsed.shortcode}/`;

    // Tier 1: Race Embed Captioned (mobile headers) + Public Web GraphQL + legacy ?__a=1 concurrently
    const [embedMobileHtml, graphqlMedia, postJson] = await Promise.all([
      fetchTextSafe(embedCaptionedUrl, { headers: mobileHeaders }, 6000, signal),
      fetchInstagramPublicGraphQL(parsed.shortcode, desktopHeaders, signal),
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
    ]);

    const allVideos: RawVideoInput[] = [];
    const allAudios: RawAudioInput[] = [];
    const meta: IgCollectedMeta = {};
    let sawPrivateWall = false;

    const mergeMeta = (src: IgCollectedMeta) => {
      if (!meta.title && src.title) meta.title = src.title;
      if (!meta.artist && src.artist) meta.artist = src.artist;
      if (!meta.thumbnail && src.thumbnail) meta.thumbnail = src.thumbnail;
      if (!meta.durationMs && src.durationMs) meta.durationMs = src.durationMs;
      if (!meta.musicTitle && src.musicTitle) meta.musicTitle = src.musicTitle;
      if (!meta.musicArtist && src.musicArtist) meta.musicArtist = src.musicArtist;
    };

    if (graphqlMedia) {
      const m: IgCollectedMeta = {};
      collectInstagramMediaFromObject(graphqlMedia, allVideos, allAudios, m, mobileHeaders);
      mergeMeta(m);
    }

    if (embedMobileHtml) {
      const emb = extractInstagramEmbedMedia(embedMobileHtml, mobileHeaders);
      allVideos.push(...emb.videos);
      allAudios.push(...emb.audios);
      mergeMeta(emb);
      if (emb.isPrivateOrLoginWall) sawPrivateWall = true;
    }

    if (postJson) {
      const m: IgCollectedMeta = {};
      collectInstagramMediaFromObject(postJson, allVideos, allAudios, m, mobileHeaders);
      mergeMeta(m);
    }

    // Tier 2: Desktop embed + mobile post HTML fallback if Tier 1 returned 0 videos
    if (allVideos.length === 0) {
      const [embedDesktopHtml, postHtml] = await Promise.all([
        fetchTextSafe(embedCaptionedUrl, { headers: desktopHeaders }, 5500, signal),
        fetchTextSafe(postUrl, { headers: mobileHeaders }, 5500, signal),
      ]);
      for (const html of [embedDesktopHtml, postHtml]) {
        if (!html) continue;
        const pageRes = extractInstagramEmbedMedia(html, mobileHeaders);
        allVideos.push(...pageRes.videos);
        allAudios.push(...pageRes.audios);
        mergeMeta(pageRes);
        if (pageRes.isPrivateOrLoginWall) sawPrivateWall = true;
      }
    }

    // Tier 3: Silent cloud fallback when Instagram enforces IP/auth blocks
    if (allVideos.length === 0) {
      const fallback = await resolveViaSilentFallback(postUrl, signal);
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
        if (!meta.thumbnail && fallback.thumbnail) meta.thumbnail = fallback.thumbnail;
        if (!meta.title && fallback.title) meta.title = fallback.title;
        if (!meta.artist && fallback.artist) meta.artist = fallback.artist;
      }
    }

    const rankedVideos = rankVideoVariantsForIOS(allVideos);
    if (rankedVideos.length === 0) {
      if (sawPrivateWall) {
        throw new Error(
          'هذا المنشور من حساب خاص أو مقيد بتسجيل الدخول في إنستغرام ولا يمكن سحبه برابط عام.'
        );
      }
      throw new Error(
        'لم يتم العثور على فيديو قابل للتحميل في رابط إنستغرام (قد يكون صورة ثابتة فقط أو حساباً خاصاً).'
      );
    }

    const topVid = rankedVideos[0];
    const audioCandidates: RawAudioInput[] = [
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

    const bestAudio = selectBestRawAudioVariant(audioCandidates, {
      isStudioMaster: false,
      matchMethod: 'direct',
    });

    const preferredTitle = meta.musicTitle || meta.title || '';
    const preferredArtist = meta.musicArtist || meta.artist || 'Instagram';
    const safeTitle =
      preferredTitle.length > 74
        ? `${preferredTitle.slice(0, 74).trim()}...`
        : preferredTitle || `Instagram Reel ${parsed.shortcode.slice(0, 6)}`;

    return {
      contentId: `ig_${parsed.shortcode || safeShortHash(normalized.finalUrl)}`,
      platform: 'instagram',
      sourceUrl: normalized.rawInput,
      canonicalUrl: postUrl,
      contentKind: 'video_with_audio',
      title: safeTitle,
      artist: preferredArtist,
      thumbnail: meta.thumbnail || '',
      durationMs: Math.max(1000, meta.durationMs || 20000),
      videoVariants: rankedVideos,
      bestAudio,
      qualitySummary: `${rankedVideos.map((v) => v.shortLabel).slice(0, 2).join(' • ')} + Audio`,
      resolvedAtMs: Date.now(),
    };
  },
};

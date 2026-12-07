import { resolveStudioMasterAudio } from '../core/musicMatcher';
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
  safeShortHash,
} from './baseExtractor';

interface ParsedAppleMusicUrl {
  country: string;
  trackId: string | null;
  collectionId: string | null;
}

/**
 * Parses regional Apple Music links cleanly:
 * - https://music.apple.com/jp/album/song-name/123456789?i=987654321
 * - https://music.apple.com/us/song/song-name/987654321
 * - https://music.apple.com/dz/music-video/name/987654321
 */
export function parseAppleMusicUrl(urlStr: string): ParsedAppleMusicUrl {
  let country = 'us';
  let trackId: string | null = null;
  let collectionId: string | null = null;

  try {
    const parsed = new URL(urlStr);
    const segments = parsed.pathname.split('/').filter(Boolean);

    // First segment is usually 2-letter storefront code (us, jp, dz, fr, gb, sa...)
    if (segments[0] && /^[a-z]{2}$/i.test(segments[0])) {
      country = segments[0].toLowerCase();
    }

    const iParam = parsed.searchParams.get('i');
    if (iParam && /^\d{5,15}$/.test(iParam)) {
      trackId = iParam;
    }

    const songMatch = parsed.pathname.match(/\/(?:song|music-video)\/(?:[^/]+\/)?(\d{5,15})/i);
    if (!trackId && songMatch?.[1]) {
      trackId = songMatch[1];
    }

    const albumMatch = parsed.pathname.match(/\/album\/(?:[^/]+\/)?(\d{5,15})/i);
    if (albumMatch?.[1]) {
      collectionId = albumMatch[1];
    }
  } catch {
    const fallbackI = urlStr.match(/[?&]i=(\d{5,15})/);
    if (fallbackI?.[1]) trackId = fallbackI[1];
  }

  return { country, trackId, collectionId };
}

function upgradeItunesArtworkUrl(url?: string | null): string {
  if (!url) return '';
  return url.replace(/\/\d+x\d+[^/]*\.(jpg|png|webp)$/i, '/1200x1200bb.jpg');
}

function parseMetaContent(html: string, key: string): string {
  const re1 = new RegExp(
    `<meta[^>]+(?:property|name)=["']${key}["'][^>]+content=["']([^"']+)["']`,
    'i'
  );
  const m1 = html.match(re1);
  if (m1?.[1]) return decodeHtmlEntities(m1[1]);

  const re2 = new RegExp(
    `<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${key}["']`,
    'i'
  );
  const m2 = html.match(re2);
  return m2?.[1] ? decodeHtmlEntities(m2[1]) : '';
}

interface AppleMusicMeta {
  title?: string;
  artist?: string;
  album?: string;
  thumbnail?: string;
  durationMs?: number;
  resolvedTrackId?: string;
}

async function fetchAppleMusicMetadata(
  parsed: ParsedAppleMusicUrl,
  canonicalUrl: string,
  signal?: AbortSignal
): Promise<AppleMusicMeta> {
  const headers = getDefaultDesktopHeaders();
  const lookupId = parsed.trackId || parsed.collectionId;

  // Race Official Apple iTunes Lookup API (exact title, artist, album, duration_ms, HD cover)
  // alongside Apple Music page meta tags for regions/songs without direct lookup match.
  const [itunesJson, itunesUsJson, html] = await Promise.all([
    lookupId
      ? fetchJsonSafe(
          `https://itunes.apple.com/lookup?id=${lookupId}&country=${parsed.country}&entity=song`,
          { headers },
          5000,
          signal
        )
      : Promise.resolve(null),
    lookupId && parsed.country !== 'us'
      ? fetchJsonSafe(
          `https://itunes.apple.com/lookup?id=${lookupId}&country=us&entity=song`,
          { headers },
          5000,
          signal
        )
      : Promise.resolve(null),
    fetchTextSafe(canonicalUrl, { headers }, 5500, signal),
  ]);

  let title: string | undefined;
  let artist: string | undefined;
  let album: string | undefined;
  let thumbnail: string | undefined;
  let durationMs: number | undefined;
  let resolvedTrackId = parsed.trackId || undefined;

  const lookupResults: any[] = [
    ...(Array.isArray(itunesJson?.results) ? itunesJson.results : []),
    ...(Array.isArray(itunesUsJson?.results) ? itunesUsJson.results : []),
  ];

  // Prefer explicit track match (wrapperType === 'track')
  const matchedTrack =
    lookupResults.find((r) => r?.wrapperType === 'track' && String(r?.trackId) === String(parsed.trackId)) ||
    lookupResults.find((r) => r?.wrapperType === 'track') ||
    lookupResults[0];

  if (matchedTrack) {
    title = decodeHtmlEntities(matchedTrack.trackName || matchedTrack.collectionName);
    artist = decodeHtmlEntities(matchedTrack.artistName);
    album = decodeHtmlEntities(matchedTrack.collectionName);
    thumbnail = upgradeItunesArtworkUrl(matchedTrack.artworkUrl100 || matchedTrack.artworkUrl60);
    if (matchedTrack.trackTimeMillis) {
      durationMs = Number(matchedTrack.trackTimeMillis);
    }
    if (!resolvedTrackId && matchedTrack.trackId) {
      resolvedTrackId = String(matchedTrack.trackId);
    }
  }

  // Fallback / enrichment from Apple Music HTML OpenGraph & JSON-LD
  if (html) {
    if (!thumbnail) {
      const ogImg = parseMetaContent(html, 'og:image');
      if (ogImg) thumbnail = upgradeItunesArtworkUrl(ogImg);
    }

    if (!durationMs) {
      const durStr = parseMetaContent(html, 'music:duration');
      if (durStr && /^\d+$/.test(durStr)) {
        durationMs = Number(durStr) * 1000;
      }
    }

    if (!title || !artist) {
      const appleTitle = parseMetaContent(html, 'apple:title');
      const ogTitle = parseMetaContent(html, 'og:title');
      const rawHeading = appleTitle || ogTitle;
      if (rawHeading) {
        // Formats: "Song Name by Artist on Apple Music" OR "Song Name - Single by Artist"
        const cleaned = rawHeading.replace(/\s+on\s+Apple\s+Music$/i, '').trim();
        const byMatch = cleaned.match(/^(.*?)\s+by\s+(.+)$/i);
        if (byMatch) {
          if (!title) title = byMatch[1].replace(/\s*-\s*(?:Single|EP)$/i, '').trim();
          if (!artist) artist = byMatch[2].trim();
        } else if (!title) {
          title = cleaned;
        }
      }
    }

    if (!title || !artist) {
      const ldMatch = html.match(
        /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/i
      );
      if (ldMatch?.[1]) {
        try {
          const ld = JSON.parse(ldMatch[1]);
          if (!title && ld?.name) title = decodeHtmlEntities(ld.name);
          if (!artist && ld?.byArtist) {
            const firstArtist = Array.isArray(ld.byArtist) ? ld.byArtist[0] : ld.byArtist;
            if (firstArtist?.name) artist = decodeHtmlEntities(firstArtist.name);
          }
        } catch {
          // Ignore malformed JSON-LD
        }
      }
    }
  }

  return { title, artist, album, thumbnail, durationMs, resolvedTrackId };
}

export const appleMusicExtractor: PlatformExtractor = {
  id: 'apple_music',
  supportedPlatforms: ['apple_music'],

  canHandle(_url: string, hostname: string): boolean {
    const h = hostname.toLowerCase();
    return h === 'music.apple.com' || h === 'itunes.apple.com';
  },

  async extract(ctx: ExtractionContext): Promise<ResolvedLinkMedia> {
    const { normalized, signal, onStatus } = ctx;
    const parsed = parseAppleMusicUrl(normalized.finalUrl);

    onStatus?.('جاري قراءة بيانات أغنية أبل ميوزك...', 'Reading Apple Music track metadata...');
    const meta = await fetchAppleMusicMetadata(parsed, normalized.finalUrl, signal);

    const matched = await resolveStudioMasterAudio(
      {
        sourceUrl: normalized.finalUrl,
        title: meta.title,
        artist: meta.artist,
        album: meta.album,
        thumbnail: meta.thumbnail,
        durationMs: meta.durationMs,
      },
      signal,
      onStatus
    );

    const cleanId =
      meta.resolvedTrackId || parsed.trackId || parsed.collectionId || safeShortHash(normalized.finalUrl);
    const confidenceBadge = matched.confidence >= 95 ? 'Studio Master • 99% Match' : 'Studio Master';

    return {
      contentId: `am_${cleanId}`,
      platform: 'apple_music',
      sourceUrl: normalized.rawInput,
      canonicalUrl: normalized.finalUrl,
      // Apple Music is ALWAYS music_only — hides video controls and delivers highest raw M4A audio!
      contentKind: 'music_only',
      title: meta.title || matched.title,
      artist: meta.artist || matched.artist,
      album: meta.album || matched.album,
      thumbnail: meta.thumbnail || matched.thumbnail,
      durationMs: meta.durationMs || matched.durationMs,
      videoVariants: [],
      bestAudio: matched.bestAudio,
      qualitySummary: `${matched.bestAudio.label} • ${confidenceBadge}`,
      resolvedAtMs: Date.now(),
    };
  },
};

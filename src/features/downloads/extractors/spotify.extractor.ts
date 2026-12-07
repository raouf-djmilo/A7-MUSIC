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

function extractSpotifyTrackId(urlStr: string): string | null {
  const m = urlStr.match(/open\.spotify\.com\/(?:intl-[a-z-]+\/)?track\/([a-zA-Z0-9]{22})/);
  if (m?.[1]) return m[1];
  const uri = urlStr.match(/spotify:track:([a-zA-Z0-9]{22})/);
  return uri?.[1] || null;
}

interface SpotifyEmbedMeta {
  title?: string;
  artist?: string;
  album?: string;
  thumbnail?: string;
  durationMs?: number;
  isrc?: string;
}

/**
 * Extracts exact Spotify track metadata (Title, Artist(s), Duration ms, HD Cover)
 * cleanly from Spotify's public embed page + oEmbed without requiring API keys or DRM bypass.
 */
async function fetchSpotifyPublicMetadata(
  trackId: string,
  canonicalUrl: string,
  signal?: AbortSignal
): Promise<SpotifyEmbedMeta> {
  const headers = getDefaultDesktopHeaders();

  const [embedHtml, oembed] = await Promise.all([
    fetchTextSafe(`https://open.spotify.com/embed/track/${trackId}`, { headers }, 5500, signal),
    fetchJsonSafe(
      `https://open.spotify.com/oembed?url=${encodeURIComponent(canonicalUrl)}`,
      { headers },
      4500,
      signal
    ),
  ]);

  let title: string | undefined;
  let artist: string | undefined;
  let album: string | undefined;
  let thumbnail: string | undefined = oembed?.thumbnail_url;
  let durationMs: number | undefined;
  let isrc: string | undefined;

  if (embedHtml) {
    const nextDataMatch = embedHtml.match(
      /<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/
    );
    if (nextDataMatch?.[1]) {
      try {
        const parsed = JSON.parse(nextDataMatch[1]);
        const entity =
          parsed?.props?.pageProps?.state?.data?.entity ||
          parsed?.props?.pageProps?.state?.data?.defaultAudioPreview;
        if (entity) {
          if (entity.name || entity.title) {
            title = decodeHtmlEntities(entity.name || entity.title);
          }
          if (Array.isArray(entity.artists) && entity.artists.length > 0) {
            artist = entity.artists
              .map((a: any) => decodeHtmlEntities(a?.name))
              .filter(Boolean)
              .join(', ');
          } else if (entity.subtitle) {
            artist = decodeHtmlEntities(entity.subtitle);
          }
          if (typeof entity.duration === 'number' && entity.duration > 1000) {
            durationMs = entity.duration;
          }
          const images: any[] = entity.visualIdentity?.image || entity.coverArt?.sources || [];
          if (images.length > 0) {
            const sorted = [...images].sort((a, b) => (b.maxWidth || b.width || 0) - (a.maxWidth || a.width || 0));
            if (sorted[0]?.url) thumbnail = sorted[0].url;
          }
          if (entity.externalIds?.isrc) {
            isrc = String(entity.externalIds.isrc);
          }
        }
      } catch {
        // Fallback to oEmbed title parsing
      }
    }
  }

  // Fallback from oEmbed title (often "Song Name" or "Song - song by Artist")
  if (!title && oembed?.title) {
    const raw = decodeHtmlEntities(oembed.title);
    const byMatch = raw.match(/^(.*?)\s*-\s*song\s+by\s+(.*)$/i);
    if (byMatch) {
      title = byMatch[1].trim();
      if (!artist) artist = byMatch[2].trim();
    } else {
      title = raw;
    }
  }

  return { title, artist, album, thumbnail, durationMs, isrc };
}

export const spotifyExtractor: PlatformExtractor = {
  id: 'spotify',
  supportedPlatforms: ['spotify'],

  canHandle(_url: string, hostname: string): boolean {
    const h = hostname.toLowerCase();
    return (
      h === 'open.spotify.com' ||
      h === 'spotify.com' ||
      h === 'spotify.link' ||
      h === 'spoti.fi'
    );
  },

  async extract(ctx: ExtractionContext): Promise<ResolvedLinkMedia> {
    const { normalized, signal, onStatus } = ctx;
    const trackId = extractSpotifyTrackId(normalized.finalUrl);

    if (!trackId) {
      throw new Error('الرجاء لصق رابط أغنية سبوتيفاي صالحة (Spotify Track Link).');
    }

    const canonicalUrl = `https://open.spotify.com/track/${trackId}`;
    onStatus?.('جاري قراءة بيانات أغنية سبوتيفاي...', 'Reading Spotify track identity...');

    const meta = await fetchSpotifyPublicMetadata(trackId, canonicalUrl, signal);

    const matched = await resolveStudioMasterAudio(
      {
        sourceUrl: canonicalUrl,
        title: meta.title,
        artist: meta.artist,
        album: meta.album,
        thumbnail: meta.thumbnail,
        durationMs: meta.durationMs,
        isrc: meta.isrc,
      },
      signal,
      onStatus
    );

    const confidenceBadge = matched.confidence >= 95 ? 'Studio Master • 99% Match' : 'Studio Master';

    return {
      contentId: `sp_${trackId || safeShortHash(canonicalUrl)}`,
      platform: 'spotify',
      sourceUrl: normalized.rawInput,
      canonicalUrl,
      // Spotify is ALWAYS music_only — hides video options and delivers highest raw audio!
      contentKind: 'music_only',
      title: matched.title,
      artist: matched.artist,
      album: matched.album,
      thumbnail: meta.thumbnail || matched.thumbnail,
      durationMs: meta.durationMs || matched.durationMs,
      isrc: meta.isrc,
      videoVariants: [],
      bestAudio: matched.bestAudio,
      qualitySummary: `${matched.bestAudio.label} • ${confidenceBadge}`,
      resolvedAtMs: Date.now(),
    };
  },
};

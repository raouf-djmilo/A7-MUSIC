import {
  fetchJsonSafe,
  fetchTextSafe,
  getDefaultMobileHeaders,
} from '../extractors/baseExtractor';
import type {
  CollectionItemKind,
  ResolvedCollectionTrack,
  ResolvedLinkCollection,
} from '../types/universalDownload.types';
import type { DetectedCollectionUrl } from './collectionUrlDetector';

function cleanSpotifyText(input?: string | null): string {
  return String(input || '')
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function pickBestCoverImage(sources?: any[]): string {
  if (!Array.isArray(sources) || sources.length === 0) return '';
  const sorted = [...sources]
    .filter((s) => typeof s?.url === 'string' && s.url.startsWith('http'))
    .sort((a, b) => (Number(b.maxWidth || b.width) || 0) - (Number(a.maxWidth || a.width) || 0));
  return sorted[0]?.url || '';
}

function extractSpotifyTrackId(trackObj: any): string | null {
  const uri = String(trackObj?.uri || '');
  const uriMatch = uri.match(/spotify:track:([A-Za-z0-9]{15,32})/i);
  if (uriMatch?.[1]) return uriMatch[1];

  const id = String(trackObj?.id || '').trim();
  if (/^[A-Za-z0-9]{15,32}$/.test(id)) return id;

  const uid = String(trackObj?.uid || '').trim();
  if (/^[A-Za-z0-9]{15,32}$/.test(uid)) return uid;

  return null;
}

function inferSpotifyCollectionKind(
  requestedType: 'album' | 'playlist',
  entity: any,
  trackCount: number
): CollectionItemKind {
  if (requestedType === 'playlist') return 'playlist';
  const rawType = String(entity?.albumType || entity?.type || '').toLowerCase();
  if (rawType === 'single' || trackCount === 1) return 'single';
  if (rawType === 'ep') return 'ep';
  return 'album';
}

/**
 * Pure parser for Spotify Embed (`open.spotify.com/embed/{album|playlist}/{id}`) HTML `__NEXT_DATA__` payload.
 * Requires zero API keys or user OAuth and returns up to 100 ordered tracks cleanly.
 * Exported for deterministic unit tests.
 */
export function parseSpotifyEmbedHtml(
  html: string,
  collectionType: 'album' | 'playlist',
  collectionIdRaw: string,
  sourceUrl: string,
  oembedFallback?: { title?: string; thumbnail_url?: string } | null
): ResolvedLinkCollection | null {
  if (!html) return null;

  const nextDataMatch = html.match(
    /<script[^>]+id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i
  );
  if (!nextDataMatch?.[1]) return null;

  let nextData: any;
  try {
    nextData = JSON.parse(nextDataMatch[1]);
  } catch {
    return null;
  }

  const entity =
    nextData?.props?.pageProps?.state?.data?.entity ||
    nextData?.props?.pageProps?.entity ||
    null;

  if (!entity || typeof entity !== 'object') return null;

  const rawTrackList: any[] = Array.isArray(entity.trackList)
    ? entity.trackList
    : Array.isArray(entity.tracks?.items)
      ? entity.tracks.items.map((it: any) => it?.track || it)
      : [];

  if (rawTrackList.length === 0) return null;

  const title =
    cleanSpotifyText(entity.name || entity.title || oembedFallback?.title) ||
    (collectionType === 'album' ? 'Spotify Album' : 'Spotify Playlist');

  const artistFromArray = Array.isArray(entity.artists)
    ? entity.artists.map((a: any) => cleanSpotifyText(a?.name)).filter(Boolean).join(', ')
    : '';

  const artist =
    artistFromArray ||
    cleanSpotifyText(entity.subtitle) ||
    cleanSpotifyText(entity.ownerV2?.data?.name) ||
    (collectionType === 'album' ? 'Spotify Artist' : 'Spotify Playlist');

  const coverUrl =
    pickBestCoverImage(entity.coverArt?.sources) ||
    pickBestCoverImage(entity.visualIdentity?.image) ||
    cleanSpotifyText(oembedFallback?.thumbnail_url) ||
    '';

  const releaseYear =
    typeof entity.releaseDate?.isoString === 'string'
      ? entity.releaseDate.isoString.slice(0, 4)
      : typeof entity.releaseDate?.year === 'number'
        ? String(entity.releaseDate.year)
        : undefined;

  const seenTrackIds = new Set<string>();
  const tracks: ResolvedCollectionTrack[] = [];

  for (const item of rawTrackList) {
    if (!item || typeof item !== 'object') continue;
    const trackId = extractSpotifyTrackId(item);
    const trackTitle = cleanSpotifyText(item.title || item.name);
    if (!trackId || !trackTitle || seenTrackIds.has(trackId)) continue;
    seenTrackIds.add(trackId);

    const itemArtists = Array.isArray(item.artists)
      ? item.artists.map((a: any) => cleanSpotifyText(a?.name)).filter(Boolean).join(', ')
      : '';
    const trackArtist =
      cleanSpotifyText(item.subtitle) || itemArtists || artist || 'Spotify';

    const ownCover =
      pickBestCoverImage(item.coverArt?.sources) ||
      pickBestCoverImage(item.albumOfTrack?.coverArt?.sources) ||
      '';
    const hasOwnArtwork = Boolean(ownCover && ownCover !== coverUrl);
    const trackCover = ownCover || coverUrl;

    const durationMs = Math.max(
      0,
      Number(item.duration) || Number(item.duration_ms) || 180000
    );

    tracks.push({
      contentId: `sp_${trackId}`,
      trackNumber: tracks.length + 1,
      title: trackTitle,
      artist: trackArtist,
      album: collectionType === 'album' ? title : cleanSpotifyText(item.albumOfTrack?.name) || undefined,
      thumbnail: trackCover,
      hasOwnArtwork,
      durationMs,
      sourceUrl: `https://open.spotify.com/track/${trackId}`,
    });
  }

  if (tracks.length === 0) return null;

  const totalDurationMs = tracks.reduce((sum, t) => sum + (t.durationMs || 0), 0);
  const prefix = collectionType === 'album' ? 'sp_alb_' : 'sp_pl_';

  return {
    collectionId: `${prefix}${collectionIdRaw}`,
    platform: 'spotify',
    collectionType: inferSpotifyCollectionKind(collectionType, entity, tracks.length),
    sourceUrl,
    canonicalUrl: `https://open.spotify.com/${collectionType}/${collectionIdRaw}`,
    title,
    artist,
    description: cleanSpotifyText(entity.description) || undefined,
    year: releaseYear,
    coverUrl,
    totalDurationMs,
    tracks,
    resolvedAtMs: Date.now(),
  };
}

export async function resolveSpotifyCollection(
  detected: DetectedCollectionUrl,
  sourceUrl: string,
  signal?: AbortSignal,
  onStatus?: (ar: string, en: string) => void
): Promise<ResolvedLinkCollection> {
  const isAlbum = detected.collectionType === 'album';
  onStatus?.(
    isAlbum
      ? 'جاري جلب أغاني الألبوم من Spotify...'
      : 'جاري جلب قائمة التشغيل من Spotify...',
    isAlbum
      ? 'Fetching Spotify album tracklist...'
      : 'Fetching Spotify playlist tracks...'
  );

  const embedUrl = `https://open.spotify.com/embed/${detected.collectionType}/${encodeURIComponent(detected.id)}`;
  const oembedUrl = `https://open.spotify.com/oembed?url=${encodeURIComponent(detected.canonicalUrl)}`;

  const [embedHtml, oembed] = await Promise.all([
    fetchTextSafe(
      embedUrl,
      {
        headers: {
          ...getDefaultMobileHeaders(),
          'Accept-Language': 'en-US,en;q=0.9',
        },
      },
      12000,
      signal
    ).then((v) => v || ''),
    fetchJsonSafe(oembedUrl, {}, 7000, signal) as Promise<{
      title?: string;
      thumbnail_url?: string;
    } | null>,
  ]);

  const parsed = parseSpotifyEmbedHtml(
    embedHtml,
    detected.collectionType,
    detected.id,
    sourceUrl,
    oembed
  );

  if (!parsed) {
    throw new Error(
      isAlbum
        ? 'تعذر قراءة أغاني هذا الألبوم من Spotify. تأكد أن الرابط عام وصحيح.'
        : 'تعذر قراءة قائمة التشغيل من Spotify. تأكد أن القائمة عامة (Public) وليست فارغة.'
    );
  }

  return parsed;
}

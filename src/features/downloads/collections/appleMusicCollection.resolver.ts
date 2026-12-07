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

function upgradeAppleArtworkUrl(url?: string | null, size = 1200): string {
  if (!url) return '';
  let out = String(url).trim();
  if (!out) return '';
  out = out
    .replace(/\{w\}/gi, String(size))
    .replace(/\{h\}/gi, String(size))
    .replace(/\{c\}/gi, 'bb')
    .replace(/\{f\}/gi, 'jpg')
    .replace(/\/\d+x\d+bb\.[a-z]+(\?.*)?$/i, `/${size}x${size}bb.jpg`);
  return out;
}

function decodeHtmlEntities(input: string): string {
  return (input || '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\u00a0/g, ' ')
    .trim();
}

function parseIso8601DurationMs(iso?: string | null): number {
  if (!iso || typeof iso !== 'string') return 0;
  const m = iso.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/i);
  if (!m) return 0;
  const hours = Number(m[1] || 0);
  const mins = Number(m[2] || 0);
  const secs = Number(m[3] || 0);
  return Math.round((hours * 3600 + mins * 60 + secs) * 1000);
}

function sanitizePlaylistStorageId(rawId: string): string {
  return (rawId || 'playlist').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48);
}

function inferAlbumKind(title: string, trackCount: number): CollectionItemKind {
  if (/\s*-\s*Single\s*$/i.test(title) || trackCount === 1) return 'single';
  if (/\s*-\s*EP\s*$/i.test(title)) return 'ep';
  return 'album';
}

function cleanAppleAlbumSuffix(title: string): string {
  return (title || '').replace(/\s*-\s*(Single|EP)\s*$/i, '').trim() || title;
}

/**
 * Pure parser for official iTunes Lookup API (`entity=song`) response.
 * Exported for deterministic unit tests.
 */
export function parseItunesAlbumLookupResponse(
  json: any,
  albumId: string,
  country: string,
  sourceUrl: string
): ResolvedLinkCollection | null {
  const results = Array.isArray(json?.results) ? json.results : [];
  if (results.length === 0) return null;

  const collectionRow =
    results.find(
      (r: any) =>
        r?.wrapperType === 'collection' ||
        String(r?.collectionType || '').toLowerCase() === 'album'
    ) || results[0];

  const rawTracks = results.filter(
    (r: any) =>
      r?.wrapperType === 'track' &&
      (r?.trackId || r?.trackName) &&
      (!r?.kind || String(r.kind).toLowerCase().includes('song') || String(r.kind).toLowerCase().includes('audio'))
  );

  if (rawTracks.length === 0) return null;

  // Preserve official discNumber + trackNumber ordering
  rawTracks.sort((a: any, b: any) => {
    const discDiff = (Number(a.discNumber) || 1) - (Number(b.discNumber) || 1);
    if (discDiff !== 0) return discDiff;
    return (Number(a.trackNumber) || 9999) - (Number(b.trackNumber) || 9999);
  });

  const rawAlbumTitle = String(
    collectionRow?.collectionName || rawTracks[0]?.collectionName || 'Apple Music Album'
  ).trim();
  const albumTitle = cleanAppleAlbumSuffix(rawAlbumTitle);
  const albumArtist = String(
    collectionRow?.artistName || rawTracks[0]?.artistName || 'Apple Music'
  ).trim();
  const albumCover = upgradeAppleArtworkUrl(
    collectionRow?.artworkUrl100 ||
      collectionRow?.artworkUrl60 ||
      rawTracks[0]?.artworkUrl100 ||
      ''
  );
  const releaseYear =
    typeof collectionRow?.releaseDate === 'string'
      ? collectionRow.releaseDate.slice(0, 4)
      : undefined;

  const seenTrackIds = new Set<string>();
  const tracks: ResolvedCollectionTrack[] = [];

  for (const row of rawTracks) {
    const tid = String(row.trackId || '').trim();
    if (!tid || seenTrackIds.has(tid)) continue;
    seenTrackIds.add(tid);

    const ownTrackCover = upgradeAppleArtworkUrl(row.artworkUrl100 || row.artworkUrl60 || '');
    const hasOwnArtwork = Boolean(ownTrackCover && ownTrackCover !== albumCover);
    const trackCover = ownTrackCover || albumCover;
    const durationMs = Math.max(0, Number(row.trackTimeMillis) || 180000);
    tracks.push({
      contentId: `am_${tid}`,
      trackNumber: tracks.length + 1,
      title: String(row.trackName || `Track ${tracks.length + 1}`).trim(),
      artist: String(row.artistName || albumArtist).trim(),
      album: albumTitle,
      thumbnail: trackCover,
      hasOwnArtwork,
      durationMs,
      sourceUrl:
        typeof row.trackViewUrl === 'string' && row.trackViewUrl.startsWith('http')
          ? row.trackViewUrl
          : `https://music.apple.com/${country}/album/${albumId}?i=${tid}`,
    });
  }

  if (tracks.length === 0) return null;

  const totalDurationMs = tracks.reduce((sum, t) => sum + (t.durationMs || 0), 0);

  return {
    collectionId: `am_alb_${albumId}`,
    platform: 'apple_music',
    collectionType: inferAlbumKind(rawAlbumTitle, tracks.length),
    sourceUrl,
    canonicalUrl: `https://music.apple.com/${country}/album/${albumId}`,
    title: albumTitle,
    artist: albumArtist,
    year: releaseYear,
    coverUrl: albumCover,
    totalDurationMs,
    tracks,
    resolvedAtMs: Date.now(),
  };
}

function extractAdamIdFromUrl(url?: string | null): string | null {
  if (!url || typeof url !== 'string') return null;
  const qMatch = url.match(/[?&]i=(\d{5,})/);
  if (qMatch?.[1]) return qMatch[1];
  const songMatch = url.match(/\/song\/(?:[^/]+\/)?(\d{5,})(?:[/?#]|$)/i);
  if (songMatch?.[1]) return songMatch[1];
  const tailNum = url.match(/\/(\d{7,})(?:[/?#]|$)/);
  if (tailNum?.[1]) return tailNum[1];
  return null;
}

function stableShortHash(input: string): string {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function extractArtworkFromNode(node: any): string {
  if (!node || typeof node !== 'object') return '';
  if (typeof node === 'string') return upgradeAppleArtworkUrl(node);
  const template =
    node?.dictionary?.url ||
    node?.template ||
    node?.url ||
    node?.artwork?.dictionary?.url ||
    node?.artwork?.template ||
    node?.artwork?.url;
  return typeof template === 'string' ? upgradeAppleArtworkUrl(template) : '';
}

function collectTracksFromSerializedData(
  root: any,
  playlistCover: string,
  country: string
): {
  title?: string;
  artist?: string;
  description?: string;
  coverUrl?: string;
  tracks: ResolvedCollectionTrack[];
} {
  let title = '';
  let artist = '';
  let description = '';
  let coverUrl = playlistCover;
  const tracks: ResolvedCollectionTrack[] = [];
  const seenIds = new Set<string>();
  const visited = new Set<any>();

  const walk = (node: any, depth: number) => {
    if (!node || typeof node !== 'object' || depth > 14 || visited.has(node)) return;
    visited.add(node);

    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1);
      return;
    }

    // Header / Playlist metadata node
    if (
      !title &&
      (node.itemKind === 'playlistHeaderDetail' ||
        node.kind === 'playlist' ||
        node.contentType === 'playlist' ||
        (typeof node.curatorName === 'string' && typeof node.title === 'string'))
    ) {
      if (typeof node.title === 'string' && node.title.trim()) {
        title = decodeHtmlEntities(node.title);
      } else if (typeof node.name === 'string' && node.name.trim()) {
        title = decodeHtmlEntities(node.name);
      }
      if (typeof node.curatorName === 'string' && node.curatorName.trim()) {
        artist = decodeHtmlEntities(node.curatorName);
      } else if (Array.isArray(node.subtitleLinks) && node.subtitleLinks[0]?.title) {
        artist = decodeHtmlEntities(String(node.subtitleLinks[0].title));
      }
      if (typeof node.description?.standard === 'string') {
        description = decodeHtmlEntities(node.description.standard);
      } else if (typeof node.description?.short === 'string') {
        description = decodeHtmlEntities(node.description.short);
      }
      const art = extractArtworkFromNode(node.artwork || node);
      if (art) coverUrl = art;
    }

    // Track lockup / song node inside Apple Music SSR `serialized-server-data`
    const adamId =
      node?.contentDescriptor?.identifiers?.storeAdamID ||
      node?.playParams?.catalogId ||
      node?.playParams?.id ||
      (node?.type === 'songs' ? node?.id : null) ||
      extractAdamIdFromUrl(node?.contentDescriptor?.url || node?.url);

    const hasChildItems = Array.isArray(node?.items);
    const isSongLike =
      !hasChildItems &&
      (node?.itemKind === 'trackLockup' ||
        node?.contentDescriptor?.kind === 'song' ||
        node?.type === 'songs' ||
        (Boolean(adamId) &&
          typeof (node?.title || node?.attributes?.name) === 'string' &&
          (typeof node?.duration === 'number' ||
            typeof node?.attributes?.durationInMillis === 'number' ||
            Array.isArray(node?.subtitleLinks))));

    if (isSongLike) {
      const trackTitle = decodeHtmlEntities(
        String(node?.title || node?.attributes?.name || '')
      );
      if (trackTitle) {
        const artistFromLinks = Array.isArray(node?.subtitleLinks)
          ? node.subtitleLinks
              .map((l: any) => String(l?.title || '').trim())
              .filter(Boolean)
              .join(', ')
          : '';
        const trackArtist = decodeHtmlEntities(
          artistFromLinks ||
            String(node?.artistName || node?.attributes?.artistName || artist || 'Apple Music')
        );
        const albumFromLinks = Array.isArray(node?.tertiaryLinks)
          ? String(node.tertiaryLinks[0]?.title || '').trim()
          : '';
        const trackAlbum = decodeHtmlEntities(
          albumFromLinks || String(node?.attributes?.albumName || '')
        );
        const rawDuration =
          Number(node?.duration) ||
          Number(node?.attributes?.durationInMillis) ||
          180000;
        const durationMs = rawDuration > 0 && rawDuration < 1000 ? rawDuration * 1000 : rawDuration;
        const ownArt = extractArtworkFromNode(node?.artwork || node?.attributes?.artwork);
        const hasOwnArtwork = Boolean(ownArt && ownArt !== coverUrl);
        const trackArt = ownArt || coverUrl;
        const cleanId = adamId
          ? String(adamId).replace(/[^0-9A-Za-z_-]/g, '')
          : stableShortHash(`${trackTitle}|${trackArtist}`);

        if (cleanId && !seenIds.has(cleanId)) {
          seenIds.add(cleanId);
          tracks.push({
            contentId: `am_${cleanId}`,
            trackNumber: tracks.length + 1,
            title: trackTitle,
            artist: trackArtist,
            album: trackAlbum || undefined,
            thumbnail: trackArt,
            hasOwnArtwork,
            durationMs,
            sourceUrl:
              typeof node?.contentDescriptor?.url === 'string' &&
              node.contentDescriptor.url.startsWith('http')
                ? node.contentDescriptor.url
                : `https://music.apple.com/${country}/song/${cleanId}`,
          });
        }
        return; // Do not recurse inside already-captured track lockup
      }
    }

    for (const key of Object.keys(node)) {
      walk(node[key], depth + 1);
    }
  };

  walk(root, 0);
  return { title: title || undefined, artist: artist || undefined, description: description || undefined, coverUrl: coverUrl || undefined, tracks };
}

/**
 * Pure parser for public Apple Music Playlist HTML (`serialized-server-data` + JSON-LD `MusicPlaylist` + OG fallback).
 * Exported for deterministic unit tests.
 */
export function parseAppleMusicPlaylistHtml(
  html: string,
  playlistId: string,
  country: string,
  sourceUrl: string
): ResolvedLinkCollection | null {
  if (!html) return null;

  const ogTitle = decodeHtmlEntities(
    html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i)?.[1] || ''
  ).replace(/\s+by\s+.+?\s+on\s+Apple\s+Music$/i, '').replace(/\s+on\s+Apple\s+Music$/i, '').trim();

  const ogImage = upgradeAppleArtworkUrl(
    html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i)?.[1] || ''
  );

  let title = ogTitle;
  let artist = 'Apple Music';
  let description = '';
  let coverUrl = ogImage;
  let tracks: ResolvedCollectionTrack[] = [];

  // Layer 1: Apple Music SSR `serialized-server-data`
  const ssrMatch = html.match(
    /<script[^>]+id=["']serialized-server-data["'][^>]*>([\s\S]*?)<\/script>/i
  );
  if (ssrMatch?.[1]) {
    try {
      const parsedSsr = JSON.parse(ssrMatch[1]);
      const extracted = collectTracksFromSerializedData(parsedSsr, coverUrl, country);
      if (extracted.title) title = extracted.title;
      if (extracted.artist) artist = extracted.artist;
      if (extracted.description) description = extracted.description;
      if (extracted.coverUrl) coverUrl = extracted.coverUrl;
      if (extracted.tracks.length > 0) {
        tracks = extracted.tracks;
      }
    } catch {
      // Fall through to JSON-LD
    }
  }

  // Layer 2: Schema.org JSON-LD (`MusicPlaylist`)
  if (tracks.length === 0) {
    const ldRegex = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
    let match: RegExpExecArray | null;
    while ((match = ldRegex.exec(html)) !== null) {
      try {
        const ld = JSON.parse(match[1]);
        const candidates = Array.isArray(ld) ? ld : [ld];
        for (const obj of candidates) {
          if (!obj || typeof obj !== 'object') continue;
          const typeVal = String(obj['@type'] || '').toLowerCase();
          if (typeVal !== 'musicplaylist' && typeVal !== 'musicalbum') continue;

          if (!title && typeof obj.name === 'string') {
            title = decodeHtmlEntities(obj.name);
          }
          if (typeof obj.author?.name === 'string' && obj.author.name.trim()) {
            artist = decodeHtmlEntities(obj.author.name);
          } else if (Array.isArray(obj.byArtist) && obj.byArtist[0]?.name) {
            artist = decodeHtmlEntities(String(obj.byArtist[0].name));
          }
          if (!coverUrl && typeof obj.image === 'string') {
            coverUrl = upgradeAppleArtworkUrl(obj.image);
          }
          if (typeof obj.description === 'string') {
            description = decodeHtmlEntities(obj.description);
          }

          const rawTracks = Array.isArray(obj.track)
            ? obj.track
            : Array.isArray(obj.tracks)
              ? obj.tracks
              : [];

          const seen = new Set<string>();
          for (const item of rawTracks) {
            const tName = decodeHtmlEntities(String(item?.name || ''));
            if (!tName) continue;
            const byArtist = Array.isArray(item?.byArtist)
              ? item.byArtist.map((a: any) => String(a?.name || '').trim()).filter(Boolean).join(', ')
              : typeof item?.byArtist?.name === 'string'
                ? item.byArtist.name
                : '';
            const tArtist = decodeHtmlEntities(byArtist || artist || 'Apple Music');
            const tUrl = typeof item?.url === 'string' ? item.url : '';
            const adamId = extractAdamIdFromUrl(tUrl) || stableShortHash(`${tName}|${tArtist}`);
            if (seen.has(adamId)) continue;
            seen.add(adamId);

            tracks.push({
              contentId: `am_${adamId}`,
              trackNumber: tracks.length + 1,
              title: tName,
              artist: tArtist,
              album: typeof item?.inAlbum?.name === 'string' ? decodeHtmlEntities(item.inAlbum.name) : undefined,
              thumbnail: coverUrl,
              hasOwnArtwork: false,
              durationMs: parseIso8601DurationMs(item?.duration) || 180000,
              sourceUrl: tUrl.startsWith('http')
                ? tUrl
                : `https://music.apple.com/${country}/song/${adamId}`,
            });
          }
          if (tracks.length > 0) break;
        }
      } catch {
        // Continue checking remaining JSON-LD scripts
      }
      if (tracks.length > 0) break;
    }
  }

  if (tracks.length === 0) return null;

  // Fill any missing per-track thumbnail with playlist cover
  const normalizedTracks = tracks.map((t, idx) => ({
    ...t,
    trackNumber: idx + 1,
    thumbnail: t.thumbnail || coverUrl,
  }));

  const totalDurationMs = normalizedTracks.reduce((sum, t) => sum + (t.durationMs || 0), 0);

  return {
    collectionId: `am_pl_${sanitizePlaylistStorageId(playlistId)}`,
    platform: 'apple_music',
    collectionType: 'playlist',
    sourceUrl,
    canonicalUrl: `https://music.apple.com/${country}/playlist/${playlistId}`,
    title: title || 'Apple Music Playlist',
    artist: artist || 'Apple Music',
    description: description || undefined,
    coverUrl,
    totalDurationMs,
    tracks: normalizedTracks,
    resolvedAtMs: Date.now(),
  };
}

export async function resolveAppleMusicCollection(
  detected: DetectedCollectionUrl,
  sourceUrl: string,
  signal?: AbortSignal,
  onStatus?: (ar: string, en: string) => void
): Promise<ResolvedLinkCollection> {
  const country = detected.country || 'us';

  if (detected.collectionType === 'album') {
    onStatus?.(
      'جاري جلب قائمة أغاني الألبوم من Apple Music...',
      'Fetching Apple Music album tracklist...'
    );

    const lookupUrls = [
      `https://itunes.apple.com/lookup?id=${encodeURIComponent(detected.id)}&country=${encodeURIComponent(country)}&entity=song&limit=200`,
    ];
    if (country !== 'us') {
      lookupUrls.push(
        `https://itunes.apple.com/lookup?id=${encodeURIComponent(detected.id)}&country=us&entity=song&limit=200`
      );
    }

    for (const url of lookupUrls) {
      const json = await fetchJsonSafe(url, {}, 10000, signal);
      if (json) {
        const parsed = parseItunesAlbumLookupResponse(json, detected.id, country, sourceUrl);
        if (parsed) return parsed;
      }
    }

    throw new Error(
      'تعذر جلب قائمة أغاني هذا الألبوم من Apple Music. تأكد أن الرابط عام وصحيح.'
    );
  }

  // Apple Music Playlist
  onStatus?.(
    'جاري قراءة قائمة التشغيل من Apple Music...',
    'Reading Apple Music playlist tracks...'
  );

  const pageUrl = sourceUrl.includes('music.apple.com')
    ? sourceUrl
    : detected.canonicalUrl;

  const html =
    (await fetchTextSafe(
      pageUrl,
      {
        headers: {
          ...getDefaultMobileHeaders(),
          'Accept-Language': 'en-US,en;q=0.9,ar;q=0.8',
        },
      },
      12000,
      signal
    )) || '';

  const parsed = parseAppleMusicPlaylistHtml(html, detected.id, country, sourceUrl);
  if (!parsed) {
    throw new Error(
      'تعذر قراءة قائمة التشغيل من Apple Music. تأكد أن القائمة عامة (Public) وليست خاصة.'
    );
  }

  return parsed;
}

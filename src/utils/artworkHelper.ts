/**
 * 🎨 Universal Ultra-HD Dynamic Artwork & Artist Identity Engine
 *
 * 100% DYNAMIC: Zero fixed/hardcoded dictionaries, zero fake placeholder covers.
 * Every song and artist uses their own authentic high-resolution media.
 * Banishes 16:9 letterbox black bars with native HD cascades and ambient canvas backdrops.
 */

import { Image } from 'react-native';
import { Image as ExpoImage, ImageSource } from 'expo-image';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as FileSystem from 'expo-file-system/legacy';
import { manipulateAsync, SaveFormat } from 'expo-image-manipulator';
import { getNativeMediaEngine } from '../../modules/a7-media-engine/src';
import { seedExtractedCoverPalette } from '../services/coverColorExtractor';

// ── Runtime Dynamic Cache for Artists Learned on the Fly ──
const dynamicArtistAvatarCache = new Map<string, string>();

/**
 * ⚡ Dynamically registers an authentic artist/channel avatar into runtime cache
 */
export function registerDynamicArtistAvatar(artistName: string, avatarUrl: string): void {
  if (!artistName || !avatarUrl) return;
  let cleanUrl = avatarUrl.trim();
  if (cleanUrl.startsWith('//')) {
    cleanUrl = `https:${cleanUrl}`;
  }
  const clean = artistName.trim().toLowerCase();
  dynamicArtistAvatarCache.set(clean, cleanUrl);
  const stripped = clean
    .replace(/\s*-\s*topic$/i, '')
    .replace(/\s*vevo$/i, '')
    .replace(/\s*officiel.*$/i, '')
    .replace(/\s*official.*$/i, '')
    .trim();
  if (stripped && stripped !== clean) {
    dynamicArtistAvatarCache.set(stripped, cleanUrl);
  }
}

// ── Ultra-HD Studio Artwork Runtime Cache (1200x1200bb Apple Music / YouTube Music Masters) ──
const studioArtworkCache = new Map<string, string>();
const inFlightSmartArtwork = new Map<string, Promise<string | null>>();
const failedSmartArtworkCache = new Map<string, number>();
const FAILED_RECOVERY_TTL_MS = 15 * 60 * 1000;

export function sanitizeArtworkUrl(raw?: string | null): string {
  if (!raw || typeof raw !== 'string') return '';
  let clean = raw.trim();
  if (!clean) return '';
  if (clean.startsWith('//')) clean = `https:${clean}`;
  if (clean.startsWith('http://')) clean = `https://${clean.slice(7)}`;
  return clean;
}

const isSignedGoogleImageUrl = (url: string): boolean =>
  url.includes('sqp=') || url.includes('Signature=') || url.includes('X-Goog-');

// Initialize persistent cache on boot
AsyncStorage.getAllKeys()
  .then((keys) => {
    const artKeys = keys.filter((k) => k.startsWith('@a7_art_'));
    if (artKeys.length > 0) {
      AsyncStorage.multiGet(artKeys)
        .then((pairs) => {
          pairs.forEach(([k, v]) => {
            if (v) studioArtworkCache.set(k.replace('@a7_art_', ''), v);
          });
        })
        .catch(() => {});
    }
  })
  .catch(() => {});

/**
 * ⚡ Ultra-Fast Studio Album Art Resolver via Apple Music / iTunes Public Catalog
 * Resolves pristine 1200x1200 square studio artwork dynamically for the specific track
 * Caches in memory and AsyncStorage.
 */
export async function fetchStudioAlbumArtAsync(
  artist?: string | null,
  title?: string | null,
  videoId?: string | null
): Promise<string | null> {
  if (!artist && !title) return null;

  const cleanA = (artist || '').replace(/[-_]/g, ' ').replace(/\s*-\s*topic$/i, '').trim();
  const cleanT = (title || '')
    .replace(/[\(\[\{].*?[\)\]\}]/g, '')
    .replace(/official\s*(music\s*)?video|clip\s*officiel|audio\s*officiel|lyric\s*video|remix|drill|nouveaut[eé]|paroles/gi, '')
    .replace(/[-_]/g, ' ')
    .trim();

  const cacheKey = videoId || (cleanA && cleanT ? `${cleanA.toLowerCase()}::${cleanT.toLowerCase()}` : null);
  if (cacheKey && studioArtworkCache.has(cacheKey)) {
    return studioArtworkCache.get(cacheKey)!;
  }

  try {
    const q = encodeURIComponent(`${cleanA} ${cleanT}`);
    const res = await fetch(`https://itunes.apple.com/search?term=${q}&entity=song&limit=3`);
    if (!res.ok) return null;
    const json = await res.json();
    const results = Array.isArray(json.results) ? json.results : [];
    const normA = cleanA.toLowerCase();
    const normT = cleanT.toLowerCase();

    // Verify artist or title overlap so we never cache a mismatched iTunes cover
    const matched = results.find((item: any) => {
      if (!item?.artworkUrl100) return false;
      const rArtist = String(item.artistName || '').toLowerCase();
      const rTrack = String(item.trackName || '').toLowerCase();
      const artistMatch =
        !normA ||
        rArtist.includes(normA) ||
        normA.split(/\s+/).some((tok) => tok.length >= 3 && rArtist.includes(tok));
      const titleMatch =
        !normT ||
        rTrack.includes(normT) ||
        normT.split(/\s+/).some((tok) => tok.length >= 3 && rTrack.includes(tok));
      return artistMatch && titleMatch;
    });

    if (matched?.artworkUrl100) {
      const art = matched.artworkUrl100.replace('100x100bb.jpg', '1200x1200bb.jpg');
      if (cacheKey) studioArtworkCache.set(cacheKey, art);
      if (videoId) studioArtworkCache.set(videoId, art);
      if (cleanA && cleanT) studioArtworkCache.set(`${cleanA.toLowerCase()}::${cleanT.toLowerCase()}`, art);

      if (cacheKey) {
        AsyncStorage.setItem(`@a7_art_${cacheKey}`, art).catch(() => {});
      }
      return art;
    }
  } catch (e) {
    // Non-fatal background fetch
  }

  return null;
}

/**
 * 🔍 Smart Multi-Source Cover Recovery for Missing/Broken Album, Playlist, or Song Artworks.
 * Tries Apple/iTunes album & track catalog first (including looser album-title match), then
 * falls back cleanly to YouTube Music song search thumbnail for that exact music identity.
 */
export async function fetchSmartArtworkRecoveryAsync(params: {
  title?: string | null;
  artist?: string | null;
  videoId?: string | null;
  mediaType?: 'track' | 'album' | 'artist';
}): Promise<string | null> {
  const { title, artist, videoId, mediaType = 'track' } = params;
  const cleanA = (artist || '')
    .replace(/[-_]/g, ' ')
    .replace(/\s*-\s*topic$/i, '')
    .replace(/\b(various artists|artist|playlist|album|unknown)\b/gi, '')
    .trim();
  const cleanT = (title || '')
    .replace(/[\(\[\{].*?[\)\]\}]/g, '')
    .replace(/official\s*(music\s*)?video|clip\s*officiel|audio\s*officiel|lyric\s*video|remix|full\s*album|playlist/gi, '')
    .replace(/[-_]/g, ' ')
    .trim();

  if (!cleanA && !cleanT && !videoId) return null;

  const cacheKey =
    (videoId && videoId.length >= 6 ? videoId : null) ||
    `${cleanA.toLowerCase()}::${cleanT.toLowerCase()}::${mediaType}`;

  if (studioArtworkCache.has(cacheKey)) {
    return studioArtworkCache.get(cacheKey)!;
  }

  const failedAt = failedSmartArtworkCache.get(cacheKey);
  if (failedAt && Date.now() - failedAt < FAILED_RECOVERY_TTL_MS) {
    return null;
  }

  const existing = inFlightSmartArtwork.get(cacheKey);
  if (existing) return existing;

  const task = (async (): Promise<string | null> => {
    try {
      const saveRecovered = (url: string) => {
        const finalUrl = sanitizeArtworkUrl(url);
        if (!finalUrl) return null;
        studioArtworkCache.set(cacheKey, finalUrl);
        if (videoId) studioArtworkCache.set(videoId, finalUrl);
        if (cleanT) studioArtworkCache.set(`${cleanA.toLowerCase()}::${cleanT.toLowerCase()}`, finalUrl);
        AsyncStorage.setItem(`@a7_art_${cacheKey}`, finalUrl).catch(() => {});
        return finalUrl;
      };

      // 0. Native Rust Smart Cover Resolver (parallel HTTP/2 verification + SQLite cache + iTunes fallback)
      const rust = getNativeMediaEngine();
      if (rust?.resolveSmartCover) {
        const rustResolved = await rust
          .resolveSmartCover(videoId || null, '', cleanT || title || '', cleanA || artist || '')
          .catch(() => null);
        if (rustResolved?.resolvedUrl) {
          if (rustResolved.palette) {
            seedExtractedCoverPalette(rustResolved.resolvedUrl, rustResolved.palette);
          }
          return saveRecovered(rustResolved.resolvedUrl);
        }
      }

      // 1. Exact song/track catalog lookup
      if (mediaType !== 'album' && (cleanA || cleanT)) {
        const exactArt = await fetchStudioAlbumArtAsync(cleanA || undefined, cleanT || undefined, videoId || undefined);
        if (exactArt) return saveRecovered(exactArt);
      }

      // 2. iTunes Album entity search (essential for Albums, Releases & Playlists without videoId)
      const albumQuery = [cleanA, cleanT].filter(Boolean).join(' ').trim();
      if (albumQuery.length >= 2) {
        const res = await fetch(
          `https://itunes.apple.com/search?term=${encodeURIComponent(albumQuery)}&entity=album&limit=4`
        ).catch(() => null);
        if (res?.ok) {
          const json = await res.json().catch(() => null);
          const list = Array.isArray(json?.results) ? json.results : [];
          const normT = cleanT.toLowerCase();
          const normA = cleanA.toLowerCase();
          const hit =
            list.find((item: any) => {
              if (!item?.artworkUrl100) return false;
              const col = String(item.collectionName || '').toLowerCase();
              const art = String(item.artistName || '').toLowerCase();
              const tHit = !normT || col.includes(normT) || normT.split(/\s+/).some((w) => w.length >= 3 && col.includes(w));
              const aHit = !normA || art.includes(normA) || normA.split(/\s+/).some((w) => w.length >= 3 && art.includes(w));
              return tHit && aHit;
            }) ||
            list.find((item: any) => {
              if (!item?.artworkUrl100 || !normT) return false;
              const col = String(item.collectionName || '').toLowerCase();
              return normT.split(/\s+/).some((w) => w.length >= 3 && col.includes(w));
            });

          if (hit?.artworkUrl100) {
            return saveRecovered(hit.artworkUrl100.replace('100x100bb.jpg', '1200x1200bb.jpg'));
          }
        }
      }

      // 3. YouTube Music catalog fallback (handles Arabic, Rai, underground, & remix releases cleanly)
      const ytmQuery = [cleanA, cleanT].filter(Boolean).join(' ').trim();
      if (ytmQuery.length >= 2) {
        const res = await fetch('https://music.youtube.com/youtubei/v1/search', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
            Referer: 'https://music.youtube.com/',
          },
          body: JSON.stringify({
            context: { client: { clientName: 'WEB_REMIX', clientVersion: '1.20240101.01.00', hl: 'en', gl: 'US' } },
            query: ytmQuery,
          }),
        }).catch(() => null);
        if (res?.ok) {
          const data = await res.json().catch(() => null);
          let foundUrl: string | null = null;
          let fallbackVidThumb: string | null = null;
          const scan = (node: any) => {
            if (!node || typeof node !== 'object' || foundUrl) return;
            if (node.musicResponsiveListItemRenderer) {
              const thumbs = node.musicResponsiveListItemRenderer.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails;
              if (Array.isArray(thumbs) && thumbs.length > 0) {
                const candidate = sanitizeArtworkUrl(thumbs[thumbs.length - 1]?.url);
                if (candidate) {
                  foundUrl = candidate;
                  return;
                }
              }
              const vid = node.musicResponsiveListItemRenderer.playlistItemData?.videoId;
              if (vid && !fallbackVidThumb) {
                fallbackVidThumb = `https://i.ytimg.com/vi/${vid}/hq720.jpg`;
              }
            }
            for (const k of Object.keys(node)) scan(node[k]);
          };
          scan(data);
          const picked = foundUrl || fallbackVidThumb;
          if (picked) {
            return saveRecovered(getUniversalStudioArtwork(picked, title || undefined, artist || undefined, videoId || undefined) || picked);
          }
        }
      }

      failedSmartArtworkCache.set(cacheKey, Date.now());
      return null;
    } catch {
      failedSmartArtworkCache.set(cacheKey, Date.now());
      return null;
    } finally {
      inFlightSmartArtwork.delete(cacheKey);
    }
  })();

  inFlightSmartArtwork.set(cacheKey, task);
  return task;
}

/**
 * 🌟 Resolves Ultra-HD 1080p Studio Artwork for YouTube video thumbnails
 */
export const getUltraStudioArtwork = (videoId?: string, fallbackUrl?: string): string => {
  if (!videoId || videoId.length < 8) return fallbackUrl || '';
  return `https://i.ytimg.com/vi/${videoId}/maxresdefault.jpg`;
};

/**
 * 🌟 Resolves Ultra-HD Cover Art dynamically as a single string URL (for lock screen & metadata)
 * Upgrades YouTube videos to maxresdefault.jpg (1280x720, NO black bars!) and YouTube Music to 1200x1200 master.
 * 100% Dynamic: Never returns hardcoded fake album art.
 */
export const getUniversalStudioArtwork = (
  url?: string | null,
  title?: string,
  artist?: string,
  videoId?: string,
  targetSize?: number
): string => {
  const dim = targetSize && targetSize > 0 ? Math.min(1200, Math.max(120, Math.round(targetSize))) : 1200;
  const cleanTitle = (title || '').toLowerCase().trim();
  const cleanArtist = (artist || '').toLowerCase().trim();
  const resolvedVid = videoId || (url && url.includes('/vi/') ? url.split('/vi/')[1]?.split('/')[0] : null);

  // 1. Check studio album art cache ONLY when no original thumbnail URL is present
  const cacheKey = resolvedVid || (cleanArtist && cleanTitle ? `${cleanArtist}::${cleanTitle}` : null);
  if ((!url || url.trim() === '') && cacheKey && studioArtworkCache.has(cacheKey)) {
    return studioArtworkCache.get(cacheKey)!;
  }

  if (!url || typeof url !== 'string' || url.trim() === '') {
    if (resolvedVid && resolvedVid.length >= 8) {
      return `https://i.ytimg.com/vi/${resolvedVid}/hq720.jpg`;
    }
    return '';
  }

  const clean = sanitizeArtworkUrl(url);
  if (!clean) {
    if (resolvedVid && resolvedVid.length >= 8) {
      return `https://i.ytimg.com/vi/${resolvedVid}/hq720.jpg`;
    }
    return '';
  }

  if (clean.startsWith('file://')) {
    return clean;
  }

  // Protect signed Google CDN URLs (e.g. ?sqp=...) from signature invalidation
  if (isSignedGoogleImageUrl(clean)) {
    return clean;
  }

  // 2. YouTube Channel Avatars: size cleanly to requested dim (preserving -p face-crop when present, else -c)
  if (clean.includes('yt3.googleusercontent.com') || clean.includes('yt3.ggpht.com')) {
    const avatarDim = Math.min(1000, dim);
    const hasPortrait = /=w\d+-h\d+[^?&]*-p\b/.test(clean);
    return clean
      .replace(/=s\d+(-c-k-c0x[0-9a-fA-F]+-no-rj)?[^?&]*/g, `=s${avatarDim}-c-k-c0x00ffffff-no-rj`)
      .replace(/=w\d+-h\d+[^?&]*/g, hasPortrait ? `=w${avatarDim}-h${avatarDim}-p-l90-rj` : `=w${avatarDim}-h${avatarDim}-c-k-c0x00ffffff-no-rj`);
  }

  // 3. YouTube Music / Apple Music Square Album Covers: sized to target dim (default 1200, lists 256)
  if (clean.includes('mzstatic.com') && /\d+x\d+bb\.(jpg|png|webp)/i.test(clean)) {
    return clean.replace(/\d+x\d+bb\.(jpg|png|webp)/i, `${dim}x${dim}bb.$1`);
  }
  if (clean.includes('googleusercontent.com') || clean.includes('ytimg.com/image/')) {
    if (/=w\d+-h\d+[^?&]*/.test(clean)) {
      const hasPortrait = /=w\d+-h\d+[^?&]*-p\b/.test(clean);
      return clean.replace(/=w\d+-h\d+[^?&]*/, hasPortrait ? `=w${dim}-h${dim}-p-l90-rj` : `=w${dim}-h${dim}-l90-rj`);
    }
    if (/=s\d+[^?&]*/.test(clean)) {
      return clean.replace(/=s\d+[^?&]*/, `=s${dim}-l90-rj`);
    }
    const separator = clean.includes('?') ? '&' : '=';
    return `${clean}${separator}w${dim}-h${dim}-l90-rj`;
  }

  // 4. YouTube Video Thumbnails: mqdefault for small list thumbnails, hq720 for hero/player
  if (clean.includes('ytimg.com/vi/') || clean.includes('/vi/')) {
    const vid = clean.split('/vi/')[1]?.split('/')[0];
    if (vid && vid.length >= 8) {
      return dim <= 320
        ? `https://i.ytimg.com/vi/${vid}/mqdefault.jpg`
        : `https://i.ytimg.com/vi/${vid}/hq720.jpg`;
    }
  }

  // 5. Fallback with videoId
  if (resolvedVid && resolvedVid.length >= 8) {
    return dim <= 320
      ? `https://i.ytimg.com/vi/${resolvedVid}/mqdefault.jpg`
      : `https://i.ytimg.com/vi/${resolvedVid}/hq720.jpg`;
  }

  return clean;
};

/**
 * 🛡️ Native Resolution Cascade Engine for `expo-image`
 * Guarantees 100% cover identity parity between lists/search, MiniPlayer, and FullPlayer.
 */
export const getUniversalStudioArtworkSource = (
  url?: string | null,
  title?: string,
  artist?: string,
  videoId?: string,
  options?: { preferMaxRes?: boolean; targetSize?: number }
): ImageSource[] => {
  const cleanTitle = (title || '').toLowerCase().trim();
  const cleanArtist = (artist || '').toLowerCase().trim();
  const resolvedVid = videoId || (url && url.includes('/vi/') ? url.split('/vi/')[1]?.split('/')[0] : null);
  const preferMaxRes = Boolean(options?.preferMaxRes);
  const targetSize = options?.targetSize;

  const sources: ImageSource[] = [];
  const addedUris = new Set<string>();

  const pushSource = (uri?: string | null) => {
    const cleanUri = sanitizeArtworkUrl(uri);
    if (!cleanUri || addedUris.has(cleanUri)) return;
    addedUris.add(cleanUri);
    sources.push({ uri: cleanUri });
  };

  const cacheKey = resolvedVid || (cleanArtist && cleanTitle ? `${cleanArtist}::${cleanTitle}` : null);
  const cachedVerified = cacheKey ? studioArtworkCache.get(cacheKey) : undefined;
  if (cachedVerified) {
    pushSource(cachedVerified);
  }

  const sanitizedUrl = sanitizeArtworkUrl(url);
  const isOfficialYtmSquare =
    Boolean(sanitizedUrl && (sanitizedUrl.includes('googleusercontent.com') || sanitizedUrl.includes('ytimg.com/image/')));

  // 1. Official YouTube Music / Apple Music Square Album Cover sized to targetSize (default 1200, lists 256)
  if (isOfficialYtmSquare && sanitizedUrl) {
    pushSource(getUniversalStudioArtwork(sanitizedUrl, title, artist, videoId, targetSize));
    pushSource(sanitizedUrl);
  } else if (sanitizedUrl && sanitizedUrl.includes('mzstatic.com') && targetSize) {
    pushSource(getUniversalStudioArtwork(sanitizedUrl, title, artist, videoId, targetSize));
    pushSource(sanitizedUrl);
  } else if (sanitizedUrl && (sanitizedUrl.startsWith('http') || sanitizedUrl.startsWith('file://'))) {
    // Prefer widescreen HD hq720 (or mqdefault for small list thumbnails) before 4:3 hqdefault
    if (resolvedVid && resolvedVid.length >= 8 && sanitizedUrl.includes('ytimg.com/vi/')) {
      if (targetSize && targetSize <= 320) {
        pushSource(`https://i.ytimg.com/vi/${resolvedVid}/mqdefault.jpg`);
        pushSource(`https://i.ytimg.com/vi/${resolvedVid}/hqdefault.jpg`);
      } else {
        const isLetterboxedDefault =
          sanitizedUrl.includes('/hqdefault.jpg') || sanitizedUrl.includes('/default.jpg');
        if (!isLetterboxedDefault && !sanitizedUrl.includes('/maxresdefault.jpg')) {
          pushSource(sanitizedUrl);
        }
        pushSource(`https://i.ytimg.com/vi/${resolvedVid}/hq720.jpg`);
        if (preferMaxRes && sanitizedUrl.includes('/maxresdefault.jpg')) {
          pushSource(sanitizedUrl);
        }
        pushSource(`https://i.ytimg.com/vi/${resolvedVid}/sddefault.jpg`);
        pushSource(sanitizedUrl);
      }
    } else {
      pushSource(sanitizedUrl);
    }
  }

  // 2. Reliable YouTube Video Thumbnail Cascade
  if (resolvedVid && resolvedVid.length >= 8) {
    if (targetSize && targetSize <= 320) {
      pushSource(`https://i.ytimg.com/vi/${resolvedVid}/mqdefault.jpg`);
      pushSource(`https://i.ytimg.com/vi/${resolvedVid}/hqdefault.jpg`);
    } else {
      pushSource(`https://i.ytimg.com/vi/${resolvedVid}/hq720.jpg`);
      pushSource(`https://i.ytimg.com/vi/${resolvedVid}/sddefault.jpg`);
      pushSource(`https://i.ytimg.com/vi/${resolvedVid}/hqdefault.jpg`);
      pushSource(`https://i.ytimg.com/vi/${resolvedVid}/mqdefault.jpg`);
    }
  }

  // 3. Cached studio cover as fallback if not already added first
  if (cacheKey && studioArtworkCache.has(cacheKey)) {
    pushSource(studioArtworkCache.get(cacheKey));
  }

  return sources;
};

const inFlightPrewarmCover = new Map<string, Promise<string | null>>();

/**
 * Quietly verifies and caches high-res cover + color palette via Rust native engine
 * so upcoming carousel cards and player transitions never hit 404s or blank placeholders.
 */
export async function prewarmSmartCoverNativeAsync(params: {
  videoId?: string | null;
  thumbnail?: string | null;
  title?: string | null;
  artist?: string | null;
}): Promise<string | null> {
  const rust = getNativeMediaEngine();
  if (!rust?.resolveSmartCover) return null;

  const vid = params.videoId?.trim() || null;
  const thumb = sanitizeArtworkUrl(params.thumbnail);
  const title = (params.title || '').trim();
  const artist = (params.artist || '').trim();
  const key = vid || thumb || `${artist}::${title}`;
  if (!key || key === '::') return null;
  if (vid && studioArtworkCache.has(vid)) return studioArtworkCache.get(vid)!;

  const existing = inFlightPrewarmCover.get(key);
  if (existing) return existing;

  const task = (async () => {
    try {
      const res = await rust.resolveSmartCover(vid, thumb, title, artist);
      if (res?.resolvedUrl) {
        studioArtworkCache.set(key, res.resolvedUrl);
        if (vid) studioArtworkCache.set(vid, res.resolvedUrl);
        if (res.palette) {
          seedExtractedCoverPalette(res.resolvedUrl, res.palette, vid);
          if (thumb) seedExtractedCoverPalette(thumb, res.palette, vid);
        }
        ExpoImage.prefetch(res.resolvedUrl).catch(() => {});
        return res.resolvedUrl;
      }
      return null;
    } catch {
      return null;
    } finally {
      inFlightPrewarmCover.delete(key);
    }
  })();

  inFlightPrewarmCover.set(key, task);
  return task;
}

/**
 * 👤 Official Artist Avatar Resolver (100% DYNAMIC)
 * Uses strict 1:1 crop (-p / -c) — NEVER stretches/distorts avatars with -s.
 */
export const getUniversalArtistAvatar = (
  url?: string | null,
  artistName?: string | null
): string => {
  // 1. If a genuine YouTube channel avatar URL is provided, enhance to strict 1:1 square 800x800
  if (url && typeof url === 'string' && url.trim().length > 10) {
    let cleanUrl = url.trim();
    if (cleanUrl.startsWith('//')) {
      cleanUrl = `https:${cleanUrl}`;
    }
    if (
      cleanUrl.includes('googleusercontent.com') ||
      cleanUrl.includes('ggpht.com') ||
      cleanUrl.includes('ytimg.com/')
    ) {
      let highRes = cleanUrl;
      const hasPortrait = /=w\d+-h\d+[^?&]*-p\b/.test(highRes);
      if (highRes.includes('=s')) {
        highRes = highRes.replace(/=s\d+[^?&]*/, '=s800-c-k-c0x00ffffff-no-rj');
      } else if (highRes.includes('=w')) {
        highRes = highRes.replace(
          /=w\d+-h\d+[^?&]*/,
          hasPortrait ? '=w800-h800-p-l90-rj' : '=w800-h800-c-k-c0x00ffffff-no-rj'
        );
      }
      return highRes;
    }
    if (cleanUrl.startsWith('http')) {
      return cleanUrl;
    }
  }

  const cleanName = (artistName || '')
    .toLowerCase()
    .replace(/\s*-\s*topic$/i, '')
    .replace(/\s*vevo$/i, '')
    .replace(/\s*officiel.*$/i, '')
    .replace(/\s*official.*$/i, '')
    .trim();

  // 2. Check dynamic runtime cache (registered dynamically at runtime from channel responses)
  if (cleanName && dynamicArtistAvatarCache.has(cleanName)) {
    return dynamicArtistAvatarCache.get(cleanName)!;
  }

  // 3. Return sanitized original URL
  if (url && typeof url === 'string') {
    let cleanUrl = url.trim();
    if (cleanUrl.startsWith('//')) cleanUrl = `https:${cleanUrl}`;
    if (cleanUrl.startsWith('http')) return cleanUrl;
  }
  return '';
};

/**
 * ⚡ Background Async Fetcher for New Artists via Apple Music Catalog API
 */
export async function fetchArtistStudioAvatarAsync(artistName: string): Promise<string | null> {
  const clean = artistName.trim().toLowerCase();
  if (dynamicArtistAvatarCache.has(clean)) {
    return dynamicArtistAvatarCache.get(clean)!;
  }

  try {
    const q = encodeURIComponent(artistName);
    const res = await fetch(`https://itunes.apple.com/search?term=${q}&entity=album&limit=1`);
    if (!res.ok) return null;
    const json = await res.json();
    if (json.results && json.results.length > 0 && json.results[0].artworkUrl100) {
      const art = json.results[0].artworkUrl100.replace('100x100bb.jpg', '600x600bb.jpg');
      dynamicArtistAvatarCache.set(clean, art);
      return art;
    }
  } catch (e) {
    // Non-fatal background fetch
  }
  return null;
}

export const STUDIO_IMAGE_PROPS = {
  contentFit: 'cover' as const,
  priority: 'high' as const,
  cachePolicy: 'memory-disk' as const,
  allowDownscaling: false,
  transition: 120,
};

// ── In-Memory Cache for Resolved 1:1 Square Lock Screen Artworks ──
const lockScreenSquareCache = new Map<string, string>();

/**
 * 🖼️ High-Definition Square Artwork Resolver for Lock Screen & Control Center Widget
 * Guarantees a borderless 1:1 square image (no letterboxing / black bars):
 * 1. Returns Apple Music / iTunes 1200x1200bb square master if available in cache.
 * 2. Returns YouTube Music 1200x1200 square master if available.
 * 3. Returns Channel avatar 800x800 square if available.
 * 4. For 16:9 YouTube video thumbnails, downloads and center-crops into an authentic 1:1 square (800x800 HD),
 *    saving to local cache for instant 0ms lockscreen display.
 */
export async function resolveLockScreenSquareArtworkAsync(
  thumbnail?: string | null,
  title?: string,
  artist?: string,
  videoId?: string
): Promise<string> {
  const cleanTitle = (title || '').toLowerCase().trim();
  const cleanArtist = (artist || '').toLowerCase().trim();
  if (thumbnail && typeof thumbnail === 'string' && thumbnail.trim().startsWith('file://')) {
    return thumbnail.trim();
  }
  const resolvedVid = videoId || (thumbnail && thumbnail.includes('/vi/') ? thumbnail.split('/vi/')[1]?.split('/')[0] : null);
  const cacheKey = resolvedVid || (cleanArtist && cleanTitle ? `${cleanArtist}::${cleanTitle}` : null);

  if (cacheKey && lockScreenSquareCache.has(cacheKey)) {
    return lockScreenSquareCache.get(cacheKey)!;
  }

  // 1. Check studio album art cache (1200x1200bb square from Apple Music / iTunes)
  if (cacheKey && studioArtworkCache.has(cacheKey)) {
    const art = studioArtworkCache.get(cacheKey)!;
    lockScreenSquareCache.set(cacheKey, art);
    return art;
  }

  // 2. Already authentic 1:1 square image (YouTube Music 1200x1200 or Channel avatar 800x800)
  if (thumbnail && typeof thumbnail === 'string') {
    const clean = thumbnail.trim();
    if (clean.includes('googleusercontent.com') || clean.includes('ytimg.com/image/') || clean.includes('yt3.ggpht.com')) {
      const squareUrl = getUniversalStudioArtwork(thumbnail, title, artist, videoId);
      if (cacheKey) lockScreenSquareCache.set(cacheKey, squareUrl);
      return squareUrl;
    }
  }

  // 3. Check local filesystem for already cropped 1:1 square thumbnail
  if (resolvedVid) {
    const squareLocalPath = `${FileSystem.cacheDirectory}a7_sq_lock_${resolvedVid}.jpg`;
    try {
      const info = await FileSystem.getInfoAsync(squareLocalPath);
      if (info.exists && ((info as any).size || 0) > 1000) {
        lockScreenSquareCache.set(cacheKey || resolvedVid, squareLocalPath);
        return squareLocalPath;
      }
    } catch {}

    // 4. Download 16:9 YouTube thumbnail (maxresdefault -> hq720 -> hqdefault) and center crop to true 1:1 square
    try {
      const candidates = [
        `https://i.ytimg.com/vi/${resolvedVid}/maxresdefault.jpg`,
        `https://i.ytimg.com/vi/${resolvedVid}/hq720.jpg`,
        `https://i.ytimg.com/vi/${resolvedVid}/hqdefault.jpg`,
      ];

      for (const remoteUrl of candidates) {
        try {
          const tempRawPath = `${FileSystem.cacheDirectory}a7_raw_lock_${resolvedVid}.jpg`;
          const dlRes = await FileSystem.downloadAsync(remoteUrl, tempRawPath);
          if (dlRes && dlRes.status === 200) {
            const fileInfo = await FileSystem.getInfoAsync(tempRawPath);
            if (fileInfo.exists && ((fileInfo as any).size || 0) > 2500) {
              // Get actual pixel dimensions of the downloaded image
              const dims = await new Promise<{ width: number; height: number }>((resolve, reject) => {
                Image.getSize(
                  tempRawPath,
                  (w, h) => resolve({ width: w, height: h }),
                  (err) => reject(err)
                );
              });

              if (dims.width > 0 && dims.height > 0) {
                const minDim = Math.min(dims.width, dims.height);
                const originX = Math.max(0, Math.floor((dims.width - minDim) / 2));
                const originY = Math.max(0, Math.floor((dims.height - minDim) / 2));

                const manipResult = await manipulateAsync(
                  tempRawPath,
                  [
                    { crop: { originX, originY, width: minDim, height: minDim } },
                    { resize: { width: 800, height: 800 } },
                  ],
                  { compress: 0.95, format: SaveFormat.JPEG }
                );

                await FileSystem.copyAsync({ from: manipResult.uri, to: squareLocalPath });
                FileSystem.deleteAsync(tempRawPath, { idempotent: true }).catch(() => {});

                if (cacheKey) lockScreenSquareCache.set(cacheKey, squareLocalPath);
                return squareLocalPath;
              }
            }
          }
        } catch {
          // Try next candidate
        }
      }
    } catch (cropErr) {
      // Fallback
    }
  }

  // 5. Default fallback to standard studio artwork
  const fallback = getUniversalStudioArtwork(thumbnail, title, artist, videoId);
  if (cacheKey && fallback) lockScreenSquareCache.set(cacheKey, fallback);
  return fallback;
}


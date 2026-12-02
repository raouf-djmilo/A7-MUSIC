import AsyncStorage from '@react-native-async-storage/async-storage';
import { getValidGoogleAccessToken } from '../config/googleAuth';
import {
  addFirebaseLikedSong,
  addTrackToFirebasePlaylist,
  createFirebasePlaylist,
  getFirebasePlaylists,
  saveFirebaseMusicDna,
} from './firebaseMusicDb';
import {
  cleanArtistName,
  extractGenuineArtist,
  getHighResThumbnail,
  getHighResYouTubeAvatar,
  isFakeArtistChannel,
} from './youtubeMusicService';
import { getUniversalStudioArtwork } from '../utils/artworkHelper';
import type { Track } from '../store/useAudioStore';

const YT_API_BASE = 'https://www.googleapis.com/youtube/v3';
const YT_TASTE_CACHE_PREFIX = '@a7_youtube_taste_v1_';
const YT_QUOTA_BACKOFF_PREFIX = '@a7_yt_quota_backoff_v1_';
const YT_SYNC_FRESH_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours quota-safe auto-sync cooldown
const YT_QUOTA_BACKOFF_MS = 2 * 60 * 60 * 1000; // 2 hours backoff on quota/rate limit

const inFlightSyncByUid = new Map<string, Promise<YouTubeAccountTasteProfile>>();

export type YouTubeSyncStatus =
  | 'idle'
  | 'syncing'
  | 'synced'
  | 'scope_missing'
  | 'api_disabled'
  | 'token_expired'
  | 'error';

export interface YouTubeSubscribedArtist {
  name: string;
  channelId: string;
  avatar: string;
}

export interface YouTubeSyncedPlaylist {
  id: string;
  title: string;
  description?: string;
  cover?: string;
  trackCount: number;
  tracks: Track[];
}

export interface YouTubeAccountTasteProfile {
  uid: string;
  channelId?: string;
  channelTitle?: string;
  channelAvatar?: string;
  syncedAt: number;
  syncStatus: YouTubeSyncStatus;
  errorMessage?: string;
  likedMusicTracks: Track[];
  playlists: YouTubeSyncedPlaylist[];
  subscribedArtists: YouTubeSubscribedArtist[];
  topArtists: string[];
  artistWeights: Record<string, number>;
  seedQueries: string[];
}

const tasteMemoryCache = new Map<string, YouTubeAccountTasteProfile>();

function parseIsoDurationToMs(iso?: string): number {
  if (!iso || typeof iso !== 'string') return 180000;
  const match = iso.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i);
  if (!match) return 180000;
  const hours = Number(match[1] || 0);
  const mins = Number(match[2] || 0);
  const secs = Number(match[3] || 0);
  const totalMs = (hours * 3600 + mins * 60 + secs) * 1000;
  return totalMs > 0 ? totalMs : 180000;
}

function isMusicYouTubeVideo(item: any): boolean {
  const snippet = item?.snippet;
  if (!snippet) return false;
  const title = String(snippet.title || '').toLowerCase();
  const channel = String(snippet.channelTitle || '').toLowerCase();
  const categoryId = String(snippet.categoryId || '');

  if (title === 'deleted video' || title === 'private video') return false;

  // YouTube official Music category ID = 10
  if (categoryId === '10') return true;

  // Reject clear non-music uploads when category is missing/other
  const nonMusicNoise =
    /\b(tutorial|how to|unboxing|gameplay|walkthrough|review|podcast|vlog|reaction|trailer|episode|shorts|highlights)\b/i;
  if (nonMusicNoise.test(title) && !channel.includes('topic') && !channel.includes('vevo')) {
    return false;
  }

  // Strong music artist/title signals
  if (
    channel.endsWith('- topic') ||
    channel.includes('vevo') ||
    /\b(official audio|official music video|official video|lyric video|lyrics|remix|feat\.|ft\.|album|prod\.|acoustic|live session|ost)\b/i.test(
      title
    )
  ) {
    return true;
  }

  // Filter overly long non-music videos (> 15 mins without mix/album cue)
  const durationMs = parseIsoDurationToMs(item?.contentDetails?.duration);
  if (durationMs > 15 * 60 * 1000 && !/\b(mix|album|set|live|concert|dj)\b/i.test(title)) {
    return false;
  }

  return categoryId === '' || categoryId === '24' || categoryId === '22';
}

function extractTrackArtistAndTitle(
  rawTitle: string,
  rawChannel: string
): { title: string; artist: string; isOfficial: boolean } {
  const cleanedChannel = cleanArtistName(rawChannel || '');
  const isTopicOrVevo =
    /-\s*topic$/i.test(rawChannel || '') || /vevo/i.test(rawChannel || '');

  const sepMatch = rawTitle.match(/^(.{2,60}?)\s[-–—]\s(.+)$/);
  if (sepMatch && isFakeArtistChannel(cleanedChannel)) {
    return {
      artist: cleanArtistName(sepMatch[1].trim()),
      title: sepMatch[2].trim(),
      isOfficial: isTopicOrVevo,
    };
  }

  const derivedArtist = extractGenuineArtist(rawTitle, rawChannel) || cleanedChannel || 'Artist';
  return {
    artist: derivedArtist,
    title: rawTitle.trim(),
    isOfficial: isTopicOrVevo || !isFakeArtistChannel(derivedArtist),
  };
}

function pickBestYtThumb(thumbnails: any, videoId: string): string {
  const raw =
    thumbnails?.maxres?.url ||
    thumbnails?.standard?.url ||
    thumbnails?.high?.url ||
    thumbnails?.medium?.url ||
    thumbnails?.default?.url ||
    getHighResThumbnail(videoId);
  return raw;
}

class YouTubeApiHttpError extends Error {
  status: number;
  reason?: string;
  constructor(status: number, message: string, reason?: string) {
    super(message);
    this.status = status;
    this.reason = reason;
  }
}

async function ytGet(
  path: string,
  params: Record<string, string>,
  accessToken: string
): Promise<any> {
  const qs = new URLSearchParams(params).toString();
  const url = `${YT_API_BASE}${path}?${qs}`;
  const resp = await fetch(url, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/json',
    },
  });

  if (!resp.ok) {
    let reason = '';
    let message = `YouTube HTTP ${resp.status}`;
    try {
      const errJson = await resp.json();
      message = errJson?.error?.message || message;
      reason = errJson?.error?.errors?.[0]?.reason || '';
    } catch {}
    throw new YouTubeApiHttpError(resp.status, message, reason);
  }
  return resp.json();
}

export async function getCachedYouTubeTasteProfile(
  uid: string
): Promise<YouTubeAccountTasteProfile | null> {
  if (!uid || uid === 'guest') return null;
  const mem = tasteMemoryCache.get(uid);
  if (mem) return mem;
  try {
    const raw = await AsyncStorage.getItem(`${YT_TASTE_CACHE_PREFIX}${uid}`);
    if (raw) {
      const parsed = JSON.parse(raw) as YouTubeAccountTasteProfile;
      if (parsed && parsed.uid === uid) {
        tasteMemoryCache.set(uid, parsed);
        return parsed;
      }
    }
  } catch {}
  return null;
}

export function getCachedYouTubeTasteProfileSync(
  uid?: string | null
): YouTubeAccountTasteProfile | null {
  if (!uid || uid === 'guest') return null;
  return tasteMemoryCache.get(uid) || null;
}

export async function clearYouTubeTasteCache(uid?: string | null): Promise<void> {
  if (uid && uid !== 'guest') {
    tasteMemoryCache.delete(uid);
    await AsyncStorage.removeItem(`${YT_TASTE_CACHE_PREFIX}${uid}`).catch(() => {});
  }
}

export async function syncYouTubeAccountData(
  uid: string,
  options?: { syncPlaylistsToFirestore?: boolean; force?: boolean }
): Promise<YouTubeAccountTasteProfile> {
  const emptyResult = (
    syncStatus: YouTubeSyncStatus,
    errorMessage?: string
  ): YouTubeAccountTasteProfile => ({
    uid,
    syncedAt: Date.now(),
    syncStatus,
    errorMessage,
    likedMusicTracks: [],
    playlists: [],
    subscribedArtists: [],
    topArtists: [],
    artistWeights: {},
    seedQueries: [],
  });

  if (!uid || uid === 'guest') {
    return emptyResult('idle');
  }

  // 1. Respect 6-hour quota-safe cache TTL unless user manually requests force refresh
  const existingCached = await getCachedYouTubeTasteProfile(uid);
  if (
    !options?.force &&
    existingCached &&
    existingCached.syncStatus === 'synced' &&
    Date.now() - existingCached.syncedAt < YT_SYNC_FRESH_TTL_MS
  ) {
    return existingCached;
  }

  // 2. Respect quota backoff window if Google rate-limited or quota was hot recently
  try {
    const backoffRaw = await AsyncStorage.getItem(`${YT_QUOTA_BACKOFF_PREFIX}${uid}`);
    if (backoffRaw) {
      const backoffUntil = Number(backoffRaw) || 0;
      if (!options?.force && Date.now() < backoffUntil) {
        return existingCached || emptyResult('idle');
      }
    }
  } catch {}

  // 3. Deduplicate concurrent calls per UID
  const activePromise = inFlightSyncByUid.get(uid);
  if (activePromise) {
    return activePromise;
  }

  const runPromise = (async (): Promise<YouTubeAccountTasteProfile> => {
    const { accessToken, hasYouTubeScope } = await getValidGoogleAccessToken(uid);
    if (!accessToken) {
      return existingCached
        ? { ...existingCached, syncStatus: 'token_expired' }
        : emptyResult('token_expired', 'Please reconnect your Google account to sync.');
    }

    if (!hasYouTubeScope) {
      return emptyResult('scope_missing', 'YouTube read permission was not granted.');
    }

    try {
      // Lightweight batch: 1 unit each for channel, likes page 1, playlists list, subscriptions
      const [channelRes, likesPage1, playlistsRes, subsRes] = await Promise.all([
        ytGet('/channels', { part: 'snippet,contentDetails', mine: 'true' }, accessToken).catch(
          (e) => {
            if (e instanceof YouTubeApiHttpError && (e.status === 401 || e.status === 403 || e.status === 429)) throw e;
            return null;
          }
        ),
        ytGet(
          '/videos',
          { part: 'snippet,contentDetails', myRating: 'like', maxResults: '50' },
          accessToken
        ),
        ytGet(
          '/playlists',
          { part: 'snippet,contentDetails', mine: 'true', maxResults: '15' },
          accessToken
        ).catch(() => ({ items: [] })),
        ytGet(
          '/subscriptions',
          { part: 'snippet', mine: 'true', maxResults: '40', order: 'relevance' },
          accessToken
        ).catch(() => ({ items: [] })),
      ]);

      const channelItem = channelRes?.items?.[0];
      const channelId: string | undefined = channelItem?.id;
      const channelTitle: string | undefined = channelItem?.snippet?.title;
      const channelAvatarRaw: string | undefined =
        channelItem?.snippet?.thumbnails?.high?.url || channelItem?.snippet?.thumbnails?.default?.url;
      const channelAvatar = channelAvatarRaw ? getHighResYouTubeAvatar(channelAvatarRaw) : undefined;

      // Only pull page 2 when explicitly forced by the user (keeps daily YouTube API cost minimal)
      const rawLikeItems: any[] = [...(likesPage1?.items || [])];
      if (options?.force && likesPage1?.nextPageToken) {
        const nextPage = await ytGet(
          '/videos',
          {
            part: 'snippet,contentDetails',
            myRating: 'like',
            maxResults: '50',
            pageToken: likesPage1.nextPageToken,
          },
          accessToken
        ).catch(() => null);
        if (nextPage?.items?.length) {
          rawLikeItems.push(...nextPage.items);
        }
      }

    // Filter & normalize Liked Music
    const seenVideoIds = new Set<string>();
    const likedMusicTracks: Track[] = [];
    for (const item of rawLikeItems) {
      if (!isMusicYouTubeVideo(item)) continue;
      const vid = String(item.id || '').trim();
      if (!vid || seenVideoIds.has(vid)) continue;
      seenVideoIds.add(vid);

      const snippet = item.snippet || {};
      const { title, artist, isOfficial } = extractTrackArtistAndTitle(
        String(snippet.title || 'Untitled'),
        String(snippet.channelTitle || '')
      );
      const rawThumb = pickBestYtThumb(snippet.thumbnails, vid);
      likedMusicTracks.push({
        videoId: vid,
        title,
        artist,
        thumbnail: getUniversalStudioArtwork(rawThumb, title, artist, vid),
        duration: parseIsoDurationToMs(item?.contentDetails?.duration),
        channelId: snippet.channelId || undefined,
        category: snippet.categoryId === '10' ? 'music' : undefined,
        isOfficial,
      });
    }

    // Extract Subscribed Music Channels / Artists
    const subscribedArtists: YouTubeSubscribedArtist[] = [];
    const seenSubArtists = new Set<string>();
    for (const sub of subsRes?.items || []) {
      const sn = sub?.snippet;
      const rawName = String(sn?.title || '').trim();
      const chId = String(sn?.resourceId?.channelId || '').trim();
      if (!rawName || !chId) continue;

      const cleaned = cleanArtistName(rawName);
      const likelyMusic =
        /-\s*topic$/i.test(rawName) ||
        /vevo/i.test(rawName) ||
        /\b(music|official|records|prod|studio)\b/i.test(rawName) ||
        !isFakeArtistChannel(cleaned);

      if (!likelyMusic || cleaned.length < 2) continue;
      const key = cleaned.toLowerCase();
      if (seenSubArtists.has(key)) continue;
      seenSubArtists.add(key);

      const thumb =
        sn?.thumbnails?.high?.url || sn?.thumbnails?.medium?.url || sn?.thumbnails?.default?.url;
      subscribedArtists.push({
        name: cleaned,
        channelId: chId,
        avatar: getHighResYouTubeAvatar(thumb),
      });
    }

    // Fetch non-empty User YouTube Playlists (bounded to protect daily YouTube API quota)
    const maxPlaylistsToFetch = options?.force ? 5 : 3;
    const rawPlaylists = (playlistsRes?.items || [])
      .filter((pl: any) => (pl?.contentDetails?.itemCount || 0) > 0)
      .slice(0, maxPlaylistsToFetch);

    const syncedPlaylists: YouTubeSyncedPlaylist[] = [];
    for (const pl of rawPlaylists) {
      const plId = String(pl.id || '');
      const plTitle = String(pl?.snippet?.title || 'YouTube Playlist').trim();
      if (!plId) continue;

      const plItemsRes = await ytGet(
        '/playlistItems',
        { part: 'snippet,contentDetails', playlistId: plId, maxResults: options?.force ? '40' : '25' },
        accessToken
      ).catch(() => ({ items: [] }));

      const tracks: Track[] = [];
      for (const pItem of plItemsRes?.items || []) {
        const sn = pItem?.snippet;
        const vid = String(pItem?.contentDetails?.videoId || sn?.resourceId?.videoId || '').trim();
        if (!vid || sn?.title === 'Deleted video' || sn?.title === 'Private video') continue;
        const { title, artist, isOfficial } = extractTrackArtistAndTitle(
          String(sn?.title || 'Untitled'),
          String(sn?.videoOwnerChannelTitle || '')
        );
        const thumb = pickBestYtThumb(sn?.thumbnails, vid);
        tracks.push({
          videoId: vid,
          title,
          artist,
          thumbnail: getUniversalStudioArtwork(thumb, title, artist, vid),
          duration: 180000,
          channelId: sn?.videoOwnerChannelId || undefined,
          isOfficial,
        });
      }

      if (tracks.length > 0) {
        const plThumb =
          pl?.snippet?.thumbnails?.high?.url ||
          pl?.snippet?.thumbnails?.medium?.url ||
          tracks[0]?.thumbnail ||
          '';
        syncedPlaylists.push({
          id: plId,
          title: plTitle,
          description: String(pl?.snippet?.description || ''),
          cover: plThumb,
          trackCount: tracks.length,
          tracks,
        });
      }
    }

    // Compute Weighted Taste Graph (Exact YouTube Music Signal Ranking)
    const artistWeights: Record<string, number> = {};
    const displayArtistByKey = new Map<string, string>();

    const bumpArtist = (rawArtist: string, weight: number) => {
      const clean = cleanArtistName(rawArtist || '');
      if (!clean || clean === 'Artist' || isFakeArtistChannel(clean)) return;
      const k = clean.toLowerCase();
      artistWeights[k] = (artistWeights[k] || 0) + weight;
      if (!displayArtistByKey.has(k)) {
        displayArtistByKey.set(k, clean);
      }
    };

    likedMusicTracks.forEach((tr, idx) => {
      // Recency-weighted: latest YouTube likes carry higher affinity
      const recencyMultiplier = idx < 15 ? 3.5 : idx < 40 ? 2.2 : 1.4;
      bumpArtist(tr.artist, recencyMultiplier);
    });
    subscribedArtists.forEach((sub) => bumpArtist(sub.name, 2.5));
    syncedPlaylists.forEach((pl) => {
      pl.tracks.slice(0, 20).forEach((tr) => bumpArtist(tr.artist, 1.2));
    });

    const topArtists = Object.entries(artistWeights)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 25)
      .map(([k]) => displayArtistByKey.get(k) || k);

    // Build dynamic personalized YouTube Music discovery seed queries
    const seedSet = new Set<string>();
    for (const artist of topArtists.slice(0, 10)) {
      seedSet.add(`${artist} official music`);
      seedSet.add(`${artist} radio mix`);
    }
    for (const liked of likedMusicTracks.slice(0, 8)) {
      if (liked.title && liked.artist && liked.artist !== 'Artist') {
        seedSet.add(`${liked.artist} ${liked.title} mix`);
      }
    }

    const profile: YouTubeAccountTasteProfile = {
      uid,
      channelId,
      channelTitle,
      channelAvatar,
      syncedAt: Date.now(),
      syncStatus: 'synced',
      likedMusicTracks,
      playlists: syncedPlaylists,
      subscribedArtists,
      topArtists,
      artistWeights,
      seedQueries: Array.from(seedSet),
    };

    tasteMemoryCache.set(uid, profile);
    await AsyncStorage.setItem(`${YT_TASTE_CACHE_PREFIX}${uid}`, JSON.stringify(profile)).catch(
      () => {}
    );

    const unchangedSinceLastSync =
      !options?.force &&
      !!existingCached &&
      existingCached.syncStatus === 'synced' &&
      existingCached.likedMusicTracks.length === likedMusicTracks.length &&
      existingCached.likedMusicTracks[0]?.videoId === likedMusicTracks[0]?.videoId &&
      existingCached.playlists.length === syncedPlaylists.length &&
      existingCached.subscribedArtists.length === subscribedArtists.length;

    if (!unchangedSinceLastSync) {
      // Persist top liked music tracks (bounded batch) into Firestore `users/{uid}/liked_songs`
      const likesToPersist = likedMusicTracks.slice(0, 60);
      for (let i = 0; i < likesToPersist.length; i += 6) {
        await Promise.all(
          likesToPersist.slice(i, i + 6).map((tr) => addFirebaseLikedSong(uid, tr).catch(() => {}))
        );
      }

      // Optionally import user's non-empty YouTube playlists into Firestore if not already synced
      if (options?.syncPlaylistsToFirestore !== false && syncedPlaylists.length > 0) {
        const existingPl = await getFirebasePlaylists(uid).catch(() => []);
        const existingNames = new Set(existingPl.map((p) => p.name.trim().toLowerCase()));
        for (const ytPl of syncedPlaylists.slice(0, 5)) {
          if (!existingNames.has(ytPl.title.trim().toLowerCase()) && ytPl.tracks.length > 0) {
            const created = await createFirebasePlaylist(
              uid,
              ytPl.title,
              ytPl.description || 'Synced from YouTube Music',
              ytPl.tracks[0]
            ).catch(() => null);
            if (created && ytPl.tracks.length > 1) {
              for (const extraTrack of ytPl.tracks.slice(1, 25)) {
                await addTrackToFirebasePlaylist(uid, created.id, extraTrack).catch(() => {});
              }
            }
          }
        }
      }

      // Update Firestore Music DNA profile (strictly allowed fields under firestore.rules)
      if (topArtists.length > 0 || likedMusicTracks.length > 0) {
        await saveFirebaseMusicDna(uid, {
          telemetry: [],
          top_artist_ids: topArtists.slice(0, 20),
          top_track_ids: likedMusicTracks.slice(0, 50).map((t) => t.videoId),
        }).catch(() => {});
      }
    }

    await AsyncStorage.removeItem(`${YT_QUOTA_BACKOFF_PREFIX}${uid}`).catch(() => {});
    return profile;
  } catch (err: any) {
    if (err instanceof YouTubeApiHttpError) {
      const reasonLower = String(err.reason || err.message || '').toLowerCase();
      if (err.status === 401) {
        return emptyResult('token_expired', 'Google session expired. Sign in again to sync YouTube.');
      }
      if (
        err.status === 429 ||
        reasonLower.includes('quota') ||
        reasonLower.includes('ratelimit')
      ) {
        await AsyncStorage.setItem(
          `${YT_QUOTA_BACKOFF_PREFIX}${uid}`,
          String(Date.now() + YT_QUOTA_BACKOFF_MS)
        ).catch(() => {});
        return existingCached
          ? { ...existingCached, syncStatus: 'synced' }
          : emptyResult('error', 'YouTube sync is temporarily busy. Using local taste.');
      }
      if (
        reasonLower.includes('accessnotconfigured') ||
        reasonLower.includes('not been used') ||
        reasonLower.includes('disabled')
      ) {
        return emptyResult(
          'api_disabled',
          'YouTube sync service is temporarily unavailable.'
        );
      }
      if (err.status === 403 && reasonLower.includes('insufficient')) {
        return emptyResult('scope_missing', 'YouTube read scope permission required.');
      }
    }
    return existingCached
      ? { ...existingCached, syncStatus: 'synced' }
      : emptyResult('error', 'Could not sync YouTube account right now.');
  }
  })();

  inFlightSyncByUid.set(uid, runPromise);
  try {
    return await runPromise;
  } finally {
    inFlightSyncByUid.delete(uid);
  }
}

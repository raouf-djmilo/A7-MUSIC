import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Track, useAudioStore } from '../../../store/useAudioStore';
import { useAuth } from '../../../providers/AuthProvider';
import {
  addTrackToFirebasePlaylist,
  createFirebasePlaylist,
  deleteFirebasePlaylist,
  DownloadedCatalogItem,
  getFirebaseDownloadedCatalog,
  getFirebaseLikedSongs,
  getFirebasePlaylists,
  removeFirebaseDownloadedCatalogItem,
  UserPlaylist,
} from '../../../services/firebaseMusicDb';
import {
  downloadService,
  DownloadedTrack,
  useDownloadStore,
} from '../../../services/downloadService';
import { useNetworkStore } from '../../../services/networkService';
import { cleanArtistName } from '../../../services/youtubeMusicService';
import { getUniversalArtistAvatar } from '../../../utils/artworkHelper';
import { ToastManager } from '../../../components/InAppToast';
import type {
  LibraryAlbumItem,
  LibraryArtistItem,
  LibraryPlaylistItem,
  LibrarySortMode,
} from '../types/library.types';

/**
 * Unified reactive data layer for all Library sections:
 * Playlists, Artists, Albums, Songs (liked + saved), and Downloaded (local + cloud catalog).
 */
export function useLibraryData(isAr: boolean) {
  const { user, youtubeProfile } = useAuth();
  const isOnline = useNetworkStore((s) => s.isOnline);

  const likedTrackIds = useAudioStore((s) => s.likedTrackIds);
  const guestLikedTracks = useAudioStore((s) => s.guestLikedTracks);
  const savedLibraryTracks = useAudioStore((s) => s.savedLibraryTracks);
  const followedArtists = useAudioStore((s) => s.followedArtists);
  const savedCollections = useAudioStore((s) => s.savedCollections);

  const downloadedTracks = useDownloadStore((s) => s.downloadedTracks);
  const totalStorageMB = useDownloadStore((s) => s.totalStorageMB);
  const loadManifest = useDownloadStore((s) => s.loadManifest);

  const [firebaseSavedTracks, setFirebaseSavedTracks] = useState<Track[]>([]);
  const [firebaseLikesSynced, setFirebaseLikesSynced] = useState(false);
  const [cloudDownloadCatalog, setCloudDownloadCatalog] = useState<DownloadedCatalogItem[]>([]);
  const [playlists, setPlaylists] = useState<UserPlaylist[]>([]);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [sortMode, setSortMode] = useState<LibrarySortMode>('recent');

  useEffect(() => {
    loadManifest();
  }, [loadManifest]);

  const fetchLibrary = useCallback(async () => {
    if (!user?.id) {
      setFirebaseSavedTracks([]);
      setPlaylists([]);
      setCloudDownloadCatalog([]);
      setFirebaseLikesSynced(false);
      setLoading(false);
      setRefreshing(false);
      return;
    }

    if (!useNetworkStore.getState().isOnline) {
      setLoading(false);
      setRefreshing(false);
      return;
    }

    try {
      const [likes, userPlaylists, catalogItems] = await Promise.all([
        getFirebaseLikedSongs(user.id),
        getFirebasePlaylists(user.id),
        getFirebaseDownloadedCatalog(user.id).catch(() => []),
      ]);
      setCloudDownloadCatalog(catalogItems);
      setFirebaseSavedTracks(
        likes.map((item) => ({
          videoId: item.videoId,
          title: item.title,
          artist: item.artist,
          thumbnail: item.thumbnail,
          duration: item.duration || 0,
        }))
      );
      if (likes.length > 0) {
        const curIds = useAudioStore.getState().likedTrackIds;
        const merged = Array.from(new Set([...likes.map((l) => l.videoId), ...curIds]));
        if (merged.length !== curIds.length) {
          useAudioStore.setState({ likedTrackIds: merged });
        }
      }
      setFirebaseLikesSynced(true);
      setPlaylists(userPlaylists);
    } catch {
      // Keep local cached/store data untouched on transient errors
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [user?.id]);

  const wasOfflineRef = useRef(!isOnline);
  useEffect(() => {
    if (!isOnline) {
      wasOfflineRef.current = true;
    } else if (wasOfflineRef.current && user?.id) {
      wasOfflineRef.current = false;
      fetchLibrary();
    }
  }, [isOnline, user?.id, fetchLibrary]);

  useEffect(() => {
    fetchLibrary();
  }, [fetchLibrary]);

  const onRefresh = useCallback(() => {
    setRefreshing(true);
    fetchLibrary();
    loadManifest();
  }, [fetchLibrary, loadManifest]);

  // ── 1. Songs (unified '+' library-saved + liked songs) ──
  const songs = useMemo<Track[]>(() => {
    const map = new Map<string, Track>();

    for (const tr of savedLibraryTracks) {
      if (!tr?.videoId) continue;
      map.set(tr.videoId, tr);
    }

    for (const tr of guestLikedTracks) {
      if (!tr?.videoId) continue;
      if (!likedTrackIds.includes(tr.videoId)) continue;
      if (!map.has(tr.videoId)) {
        map.set(tr.videoId, tr);
      }
    }

    for (const fb of firebaseSavedTracks) {
      if (!fb?.videoId) continue;
      if ((firebaseLikesSynced || likedTrackIds.length > 0) && !likedTrackIds.includes(fb.videoId)) {
        continue;
      }
      if (!map.has(fb.videoId)) {
        map.set(fb.videoId, fb);
      }
    }

    if (user?.id && youtubeProfile?.likedMusicTracks?.length) {
      for (const yt of youtubeProfile.likedMusicTracks) {
        if (!yt?.videoId) continue;
        if (likedTrackIds.length > 0 && !likedTrackIds.includes(yt.videoId)) {
          continue;
        }
        if (!map.has(yt.videoId)) {
          map.set(yt.videoId, yt);
        }
      }
    }

    const list = Array.from(map.values());
    if (sortMode === 'title') {
      return [...list].sort((a, b) => (a.title || '').localeCompare(b.title || ''));
    }
    if (sortMode === 'artist') {
      return [...list].sort((a, b) =>
        cleanArtistName(a.artist || '').localeCompare(cleanArtistName(b.artist || ''))
      );
    }
    return list;
  }, [savedLibraryTracks, guestLikedTracks, firebaseSavedTracks, likedTrackIds, firebaseLikesSynced, sortMode, user?.id, youtubeProfile]);

  // Helper to identify Spotify/Apple Music imported collections (show ONLY downloaded tracks)
  const isImportedCollectionId = (id?: string | null): boolean =>
    Boolean(
      id &&
        (id.startsWith('sp_alb_') ||
          id.startsWith('sp_pl_') ||
          id.startsWith('am_alb_') ||
          id.startsWith('am_pl_'))
    );

  const downloadedAudioMap = useMemo(() => {
    const map = new Map<string, DownloadedTrack>();
    for (const d of downloadedTracks) {
      if (d?.videoId && d.audioLocalUri) {
        map.set(d.videoId, d);
      }
    }
    return map;
  }, [downloadedTracks]);

  // ── 2. Playlists (saved playlists + custom user playlists) ──
  const allPlaylists = useMemo<LibraryPlaylistItem[]>(() => {
    const seenIds = new Set<string>();
    const merged: LibraryPlaylistItem[] = [];

    for (const sc of savedCollections) {
      if (sc.type !== 'playlist' && sc.type !== 'mix') continue;
      if (seenIds.has(sc.id)) continue;

      let resolvedTracks = Array.isArray(sc.tracks) ? sc.tracks : [];
      if (isImportedCollectionId(sc.id)) {
        // Show ONLY tracks actually downloaded on device, each with its own individual cover art!
        resolvedTracks = resolvedTracks
          .filter((tr) => Boolean(tr?.videoId && downloadedAudioMap.has(tr.videoId)))
          .map((tr) => {
            const dl = downloadedAudioMap.get(tr.videoId)!;
            return {
              ...tr,
              title: dl.title || tr.title,
              artist: dl.artist || tr.artist,
              album: dl.album || tr.album,
              thumbnail: dl.artworkLocalUri || dl.thumbnail || tr.thumbnail,
              audioUrl: dl.audioLocalUri,
              offlineMode: 'audio' as const,
              duration: dl.duration || tr.duration,
            };
          });
        if (resolvedTracks.length === 0) continue;
      }

      seenIds.add(sc.id);
      merged.push({
        id: sc.id,
        name: sc.title,
        artist: sc.artist,
        cover: sc.cover || resolvedTracks[0]?.thumbnail || '',
        coverSpec: sc.coverSpec,
        mixKind: sc.mixKind,
        tracks: resolvedTracks,
        isCustomFirebase: false,
      });
    }

    for (const pl of playlists) {
      if (seenIds.has(pl.id)) continue;
      seenIds.add(pl.id);
      merged.push({
        id: pl.id,
        name: pl.name,
        cover: pl.cover || pl.tracks?.[0]?.thumbnail || '',
        tracks: Array.isArray(pl.tracks) ? pl.tracks : [],
        isCustomFirebase: true,
      });
    }

    if (user?.id && youtubeProfile?.playlists?.length) {
      const seenTitles = new Set(merged.map((m) => (m.name || '').toLowerCase().trim()));
      for (const ytp of youtubeProfile.playlists) {
        if (!ytp?.id || seenIds.has(ytp.id)) continue;
        const normTitle = (ytp.title || '').toLowerCase().trim();
        if (normTitle && seenTitles.has(normTitle)) continue;
        seenIds.add(ytp.id);
        if (normTitle) seenTitles.add(normTitle);
        merged.push({
          id: ytp.id,
          name: ytp.title,
          artist: isAr ? 'قائمة يوتيوب' : 'YouTube Playlist',
          cover: ytp.cover || ytp.tracks?.[0]?.thumbnail || '',
          tracks: Array.isArray(ytp.tracks) ? ytp.tracks : [],
          isCustomFirebase: false,
        });
      }
    }

    if (sortMode === 'title') {
      return [...merged].sort((a, b) => a.name.localeCompare(b.name));
    }
    return merged;
  }, [savedCollections, playlists, sortMode, user?.id, youtubeProfile, isAr, downloadedAudioMap]);

  // ── 3. Albums (explicitly '+' saved collections + albums grouped from liked songs) ──
  const albums = useMemo<LibraryAlbumItem[]>(() => {
    const items: LibraryAlbumItem[] = [];
    const seenKeys = new Set<string>();

    for (const sc of savedCollections) {
      if (sc.type !== 'album' && sc.type !== 'single' && sc.type !== 'ep') continue;
      const normKey = `${sc.title.toLowerCase().trim()}::${sc.artist.toLowerCase().trim()}`;
      if (seenKeys.has(sc.id) || seenKeys.has(normKey)) continue;

      let resolvedTracks = Array.isArray(sc.tracks) ? sc.tracks : [];
      if (isImportedCollectionId(sc.id)) {
        // Show ONLY tracks actually downloaded on device, keeping official Album cover & identity!
        resolvedTracks = resolvedTracks
          .filter((tr) => Boolean(tr?.videoId && downloadedAudioMap.has(tr.videoId)))
          .map((tr) => {
            const dl = downloadedAudioMap.get(tr.videoId)!;
            return {
              ...tr,
              title: dl.title || tr.title,
              artist: dl.artist || tr.artist,
              album: dl.album || tr.album,
              thumbnail: dl.artworkLocalUri || dl.thumbnail || tr.thumbnail,
              audioUrl: dl.audioLocalUri,
              offlineMode: 'audio' as const,
              duration: dl.duration || tr.duration,
            };
          });
        if (resolvedTracks.length === 0) continue;
      }

      seenKeys.add(sc.id);
      seenKeys.add(normKey);
      items.push({
        id: sc.id,
        title: sc.title,
        artist: sc.artist,
        cover: sc.cover || resolvedTracks[0]?.thumbnail || '',
        type: sc.type,
        year: sc.year,
        tracks: resolvedTracks,
      });
    }

    const stableUnicodeId = (prefix: string, raw: string): string => {
      let h = 2166136261;
      for (let i = 0; i < raw.length; i++) {
        h ^= raw.charCodeAt(i);
        h = Math.imul(h, 16777619);
      }
      const slug = raw
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 24);
      return `${prefix}-${slug || 'u'}-${(h >>> 0).toString(36)}`;
    };

    const groupedByArtist = new Map<string, LibraryAlbumItem>();
    for (const tr of songs) {
      const artistName = cleanArtistName(tr.artist || '') || 'A7 Music';
      const albumTitle = tr.album?.trim()
        ? tr.album.trim()
        : isAr
          ? `مختارات ${artistName}`
          : `${artistName} Essentials`;
      const key = `${albumTitle.toLowerCase()}::${artistName.toLowerCase()}`;
      if (!groupedByArtist.has(key)) {
        groupedByArtist.set(key, {
          id: tr.albumId || stableUnicodeId('alb', key),
          title: albumTitle,
          artist: artistName,
          cover: tr.thumbnail || '',
          type: 'album',
          year: tr.year,
          tracks: [tr],
        });
      } else {
        groupedByArtist.get(key)!.tracks.push(tr);
      }
    }

    for (const derived of groupedByArtist.values()) {
      const normKey = `${derived.title.toLowerCase().trim()}::${derived.artist.toLowerCase().trim()}`;
      if (seenKeys.has(derived.id) || seenKeys.has(normKey)) continue;
      seenKeys.add(derived.id);
      seenKeys.add(normKey);
      items.push(derived);
    }

    if (sortMode === 'title') {
      return [...items].sort((a, b) => a.title.localeCompare(b.title));
    }
    if (sortMode === 'artist') {
      return [...items].sort((a, b) => a.artist.localeCompare(b.artist));
    }
    return items;
  }, [savedCollections, songs, isAr, sortMode, downloadedAudioMap]);

  // ── 4. Artists (followed artists + deduplicated artists present in library songs & albums) ──
  const artists = useMemo<LibraryArtistItem[]>(() => {
    const artistMap = new Map<string, LibraryArtistItem>();

    const upsertArtist = (
      nameRaw: string,
      opts: { id?: string; avatar?: string; followed?: boolean; track?: Track }
    ) => {
      const clean = cleanArtistName(nameRaw || '');
      if (!clean || /^(various artists|artist|a7 music)$/i.test(clean)) return;
      const key = clean.toLowerCase();
      const existing = artistMap.get(key);
      if (!existing) {
        const tracksArr = opts.track ? [opts.track] : [];
        artistMap.set(key, {
          id: opts.id || `art-${key}`,
          name: clean,
          avatar: getUniversalArtistAvatar(opts.avatar, clean) || opts.avatar || opts.track?.thumbnail || '',
          songCount: tracksArr.length,
          isFollowed: Boolean(opts.followed),
          tracks: tracksArr,
        });
      } else {
        if (opts.followed) existing.isFollowed = true;
        if (!existing.avatar && opts.avatar) {
          existing.avatar = getUniversalArtistAvatar(opts.avatar, clean) || opts.avatar;
        }
        if (opts.track && !existing.tracks.some((t) => t.videoId === opts.track!.videoId)) {
          existing.tracks.push(opts.track);
          existing.songCount = existing.tracks.length;
        }
      }
    };

    for (const art of followedArtists || []) {
      upsertArtist(art.name, { id: art.id, avatar: art.avatar, followed: true });
    }
    if (user?.id && youtubeProfile?.subscribedArtists?.length) {
      for (const ytArt of youtubeProfile.subscribedArtists) {
        upsertArtist(ytArt.name, {
          id: ytArt.channelId,
          avatar: ytArt.avatar || '',
          followed: true,
        });
      }
    }
    for (const tr of songs) {
      upsertArtist(tr.artist || '', { avatar: tr.artistAvatar || tr.thumbnail || '', track: tr });
    }
    for (const alb of albums) {
      upsertArtist(alb.artist, { avatar: alb.cover });
    }

    const list = Array.from(artistMap.values());
    if (sortMode === 'title' || sortMode === 'artist') {
      return list.sort((a, b) => a.name.localeCompare(b.name));
    }
    return list;
  }, [followedArtists, songs, albums, sortMode, user?.id, youtubeProfile]);

  // ── 5. Downloaded + Cloud Redownload Catalog ──
  const sortedDownloads = useMemo<DownloadedTrack[]>(() => {
    if (sortMode === 'title') {
      return [...downloadedTracks].sort((a, b) => (a.title || '').localeCompare(b.title || ''));
    }
    if (sortMode === 'artist') {
      return [...downloadedTracks].sort((a, b) => (a.artist || '').localeCompare(b.artist || ''));
    }
    return downloadedTracks;
  }, [downloadedTracks, sortMode]);

  const missingCloudDownloads = useMemo<DownloadedCatalogItem[]>(() => {
    const localIds = new Set(downloadedTracks.map((d) => d.videoId));
    return cloudDownloadCatalog.filter((item) => item?.videoId && !localIds.has(item.videoId));
  }, [cloudDownloadCatalog, downloadedTracks]);

  const cycleSortMode = useCallback(() => {
    setSortMode((prev) => (prev === 'recent' ? 'title' : prev === 'title' ? 'artist' : 'recent'));
  }, []);

  const createPlaylist = useCallback(
    async (name: string, pickedTrackIds: string[]): Promise<boolean> => {
      const cleanName = name.trim();
      if (!user?.id || !cleanName) return false;
      const created = await createFirebasePlaylist(user.id, cleanName);
      if (!created) return false;

      const pickedTracks = songs.filter((s) => pickedTrackIds.includes(s.videoId));
      for (const trk of pickedTracks) {
        await addTrackToFirebasePlaylist(user.id, created.id, trk);
      }

      const finalPlaylist: UserPlaylist = {
        ...created,
        tracks: pickedTracks,
        cover: pickedTracks[0]?.thumbnail || created.cover,
      };
      setPlaylists((prev) => [finalPlaylist, ...prev]);
      return true;
    },
    [user?.id, songs]
  );

  const deletePlaylist = useCallback(
    async (playlistId: string) => {
      if (!user?.id || !playlistId) return;
      setPlaylists((prev) => prev.filter((p) => p.id !== playlistId));
      await deleteFirebasePlaylist(user.id, playlistId).catch(() => {});
    },
    [user?.id]
  );

  const redownloadCatalogItem = useCallback(
    async (item: DownloadedCatalogItem) => {
      if (!isOnline) {
        ToastManager.show({
          title: isAr ? 'أنت في وضع الأوفلاين' : 'Offline Mode',
          subtitle: isAr ? 'يتطلب التحميل اتصالاً بالإنترنت' : 'Connect to internet to download',
          icon: 'cloud-offline-outline',
          duration: 2400,
        });
        return;
      }
      try {
        await downloadService.downloadTrack(
          {
            videoId: item.videoId,
            title: item.title,
            artist: item.artist,
            album: item.album,
            thumbnail: item.thumbnail,
            duration: item.duration,
          },
          { mode: item.mediaType || 'audio', quality: 'auto' }
        );
        ToastManager.show({
          title: isAr ? 'تم التنزيل على الهاتف' : 'Downloaded to Device',
          subtitle: item.title,
          icon: 'checkmark-circle',
          duration: 2200,
        });
      } catch (e: any) {
        ToastManager.show({
          title: isAr ? 'تعذر التحميل' : 'Download Failed',
          subtitle: e?.message || '',
          icon: 'alert-circle',
          duration: 2400,
        });
      }
    },
    [isOnline, isAr]
  );

  const redownloadAllCloud = useCallback(async () => {
    if (!isOnline || missingCloudDownloads.length === 0) return;
    ToastManager.show({
      title: isAr ? 'جاري تنزيل القائمة' : 'Downloading Cloud Library',
      subtitle: `${missingCloudDownloads.length}`,
      icon: 'cloud-download-outline',
      duration: 2400,
    });
    for (const item of missingCloudDownloads) {
      await downloadService
        .downloadTrack(
          {
            videoId: item.videoId,
            title: item.title,
            artist: item.artist,
            album: item.album,
            thumbnail: item.thumbnail,
            duration: item.duration,
          },
          { mode: item.mediaType || 'audio', quality: 'auto' }
        )
        .catch(() => {});
    }
  }, [isOnline, missingCloudDownloads, isAr]);

  const removeFromCloudCatalog = useCallback(
    async (videoId: string) => {
      if (!user?.id) return;
      setCloudDownloadCatalog((prev) => prev.filter((x) => x.videoId !== videoId));
      await removeFirebaseDownloadedCatalogItem(user.id, videoId).catch(() => {});
    },
    [user?.id]
  );

  return {
    user,
    isOnline,
    loading,
    refreshing,
    onRefresh,
    sortMode,
    setSortMode,
    cycleSortMode,
    playlists: allPlaylists,
    rawPlaylists: playlists,
    artists,
    albums,
    songs,
    downloadedTracks: sortedDownloads,
    totalStorageMB,
    missingCloudDownloads,
    createPlaylist,
    deletePlaylist,
    redownloadCatalogItem,
    redownloadAllCloud,
    removeFromCloudCatalog,
  };
}

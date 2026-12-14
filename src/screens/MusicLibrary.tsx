import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Image } from 'expo-image';
import { BlurView } from 'expo-blur';
import { Ionicons } from '@expo/vector-icons';
import { useNavigation } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Haptics from 'expo-haptics';
import { useTheme } from '../theme/ThemeContext';
import { useLanguageStore } from '../store/useLanguageStore';
import { Track, useAudioStore } from '../store/useAudioStore';
import { usePlaybackProgressStore } from '../store/usePlaybackProgressStore';
import {
  addTrackToFirebasePlaylist,
  UserPlaylist,
} from '../services/firebaseMusicDb';
import {
  downloadService,
  DownloadedTrack,
  downloadedTrackToQueueTrack,
  isDownloadInterruptedError,
  resolveDownloadedMediaMode,
} from '../services/downloadService';
import { AdaptiveMediaSheet } from '../features/downloads/components/AdaptiveMediaSheet';
import { CollectionDownloadSheet } from '../features/downloads/components/CollectionDownloadSheet';
import { DownloadOptionsModal } from '../features/downloads/components/DownloadOptionsModal';
import { LinkDownloaderModal } from '../features/downloads/components/LinkDownloaderModal';
import { QueueManagerModal } from '../features/downloads/components/QueueManagerModal';
import { hydratePersistentDownloadQueueOnBoot } from '../features/downloads/collections/collectionDownloadManager';
import { isDownloadedAudioTrack } from '../features/downloads/core/sourceMetadataStore';
import { useClipboardLinkDetector } from '../features/downloads/hooks/useClipboardLinkDetector';
import { useUniversalLinkDownloader } from '../features/downloads/hooks/useUniversalLinkDownloader';
import type { DownloadSegmentTab } from '../features/downloads/types/universalDownload.types';
import { DynamicBottomSheet } from '../components/DynamicBottomSheet';
import { LiquidGlassSurface } from '../components/LiquidGlassSurface';
import { ToastManager } from '../components/InAppToast';
import { useDynamicOrientationMotion } from '../hooks/useDynamicOrientationMotion';
import { getUniversalStudioArtwork } from '../utils/artworkHelper';
import { cleanArtistName } from '../services/youtubeMusicService';
import { useLibraryData } from '../features/library/hooks/useLibraryData';
import { LibraryRootView } from '../features/library/components/LibraryRootView';
import { LibrarySectionScreen } from '../features/library/components/LibrarySectionViews';
import { LibrarySubScreenDeck } from '../features/library/components/LibrarySubScreenDeck';
import type {
  LibraryAlbumItem,
  LibraryArtistItem,
  LibraryPalette,
  LibraryPlaylistItem,
  LibrarySectionRoute,
} from '../features/library/types/library.types';

export const MusicLibrary = () => {
  const navigation = useNavigation<any>();
  const insets = useSafeAreaInsets();
  const { isLandscape } = useDynamicOrientationMotion();
  const { isDark } = useTheme();
  const language = useLanguageStore((s) => s.language);
  const isAr = language === 'ar';
  const rowDirection = isAr ? 'row-reverse' : 'row';
  const textAlign = isAr ? 'right' : 'left';
  const writingDirection = isAr ? 'rtl' : 'ltr';

  const currentTrack = useAudioStore((s) => s.currentTrack);
  const isPlaying = useAudioStore((s) => s.isPlaying);
  const likedTrackIds = useAudioStore((s) => s.likedTrackIds);
  const playTrack = useAudioStore((s) => s.playTrack);
  const togglePlay = useAudioStore((s) => s.togglePlay);
  const playAlbumContext = useAudioStore((s) => s.playAlbumContext);
  const toggleLike = useAudioStore((s) => s.toggleLike);
  const toggleSaveCollection = useAudioStore((s) => s.toggleSaveCollection);
  const setPlayerModalVisible = useAudioStore((s) => s.setPlayerModalVisible);
  const requestedTabSwitch = useAudioStore((s) => s.requestedTabSwitch);

  const lib = useLibraryData(isAr);

  const [activeSection, setActiveSection] = useState<LibrarySectionRoute | null>(null);
  const [isQueueManagerOpen, setIsQueueManagerOpen] = useState(false);
  const [requestedDownloadTab, setRequestedDownloadTab] = useState<{
    tab: DownloadSegmentTab;
    nonce: number;
  } | null>(null);
  const rootClipboard = useClipboardLinkDetector(activeSection === null);

  const linkDownloader = useUniversalLinkDownloader(isAr, (targetTab) => {
    setRequestedDownloadTab({ tab: targetTab, nonce: Date.now() });
  });

  // Hydrate unfinished persistent download queue cleanly on App Boot
  useEffect(() => {
    hydratePersistentDownloadQueueOnBoot().catch(() => { });
  }, []);

  // Create Playlist Sheet
  const [showCreatePlaylist, setShowCreatePlaylist] = useState(false);
  const [newPlaylistName, setNewPlaylistName] = useState('');
  const [selectedTrackIds, setSelectedTrackIds] = useState<string[]>([]);
  const [creatingPlaylist, setCreatingPlaylist] = useState(false);

  // Action Modals
  const [songMenuTarget, setSongMenuTarget] = useState<Track | null>(null);
  const [showPlaylistPicker, setShowPlaylistPicker] = useState(false);
  const [playlistMenuTarget, setPlaylistMenuTarget] = useState<LibraryPlaylistItem | null>(null);
  const [downloadModalTrack, setDownloadModalTrack] = useState<Track | null>(null);
  const [manageDownloadItem, setManageDownloadItem] = useState<DownloadedTrack | null>(null);

  // Auto-open Downloaded once if user goes offline while on Library
  const prevOnlineRef = useRef(lib.isOnline);
  useEffect(() => {
    const wasOnline = prevOnlineRef.current;
    prevOnlineRef.current = lib.isOnline;
    if (wasOnline && !lib.isOnline && activeSection === null) {
      setActiveSection('downloaded');
    }
  }, [lib.isOnline, activeSection]);

  // Pop back to Library Root when explicitly re-navigated via Quick Dock
  useEffect(() => {
    if (requestedTabSwitch?.key === 'LibraryTab' && activeSection) {
      setActiveSection(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestedTabSwitch?.nonce]);

  const palette = useMemo<LibraryPalette>(
    () =>
      isDark
        ? {
          baseBg: '#090B10',
          surface: '#141720',
          surfaceSubtle: 'rgba(255, 255, 255, 0.08)',
          glassBg: 'rgba(255, 255, 255, 0.12)',
          glassBorder: 'rgba(255, 255, 255, 0.18)',
          hairline: 'rgba(255, 255, 255, 0.11)',
          textPrimary: '#FFFFFF',
          textSecondary: 'rgba(255, 255, 255, 0.64)',
          textMuted: 'rgba(255, 255, 255, 0.44)',
          accent: '#38BDF8',
          accentSoft: 'rgba(56, 189, 248, 0.16)',
          activeHighlight: 'rgba(255, 255, 255, 0.08)',
          downloadGreen: '#38BDF8',
        }
        : {
          baseBg: '#FFFFFF',
          surface: '#FFFFFF',
          surfaceSubtle: 'rgba(15, 23, 42, 0.055)',
          glassBg: 'rgba(255, 255, 255, 0.80)',
          glassBorder: 'rgba(15, 23, 42, 0.10)',
          hairline: 'rgba(15, 23, 42, 0.10)',
          textPrimary: '#0F172A',
          textSecondary: 'rgba(15, 23, 42, 0.62)',
          textMuted: 'rgba(15, 23, 42, 0.42)',
          accent: '#0EA5E9',
          accentSoft: 'rgba(14, 165, 233, 0.11)',
          activeHighlight: 'rgba(15, 23, 42, 0.055)',
          downloadGreen: '#0EA5E9',
        },
    [isDark]
  );

  // ── Navigation Handlers ──
  const handleOpenPlaylist = useCallback(
    (pl: LibraryPlaylistItem) => {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => { });
      const resolvedType = pl.coverSpec ? 'mix' : 'playlist';
      navigation.navigate('AlbumDetails', {
        playlistId: pl.id,
        albumTitle: pl.name,
        artistName:
          pl.artist ||
          `${pl.tracks.length} ${isAr ? 'أغاني' : pl.tracks.length === 1 ? 'song' : 'songs'}`,
        cover: pl.cover || pl.tracks[0]?.thumbnail || '',
        coverSpec: pl.coverSpec,
        mixKind: pl.mixKind,
        mixArtistName: pl.coverSpec?.artistName,
        type: resolvedType,
        album: {
          id: pl.id,
          title: pl.name,
          artist: pl.artist || '',
          thumbnail: pl.cover || pl.tracks[0]?.thumbnail || '',
          coverSpec: pl.coverSpec,
          mixKind: pl.mixKind,
          mixArtistName: pl.coverSpec?.artistName,
          type: resolvedType,
          tracks: pl.tracks,
        },
      });
    },
    [navigation, isAr]
  );

  const handleOpenAlbum = useCallback(
    (alb: LibraryAlbumItem) => {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => { });
      navigation.navigate('AlbumDetails', {
        playlistId: alb.id,
        albumTitle: alb.title,
        artistName: alb.artist,
        cover: alb.cover,
        type: alb.type || 'album',
        album: {
          id: alb.id,
          title: alb.title,
          artist: alb.artist,
          thumbnail: alb.cover,
          year: alb.year,
          tracks: alb.tracks,
        },
      });
    },
    [navigation]
  );

  const handleOpenArtist = useCallback(
    (artist: LibraryArtistItem) => {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => { });
      navigation.navigate('ArtistDetail', {
        artistName: artist.name,
        artist: {
          name: artist.name,
          avatar: artist.avatar,
        },
      });
    },
    [navigation]
  );

  // ── Playback Handlers ──
  const handlePlaySong = useCallback(
    (track: Track, idx: number, queue: Track[]) => {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => { });
      const isCurrent = currentTrack?.videoId === track.videoId;
      if (isCurrent) {
        const s = useAudioStore.getState();
        if (!s.isPlaying && s.activeEngine === 'youtube' && usePlaybackProgressStore.getState().positionMillis <= 1200) {
          playTrack(track, queue, idx, 'LibrarySongs');
        } else {
          togglePlay();
        }
      } else {
        playTrack(track, queue, idx, 'LibrarySongs');
      }
    },
    [currentTrack?.videoId, playTrack, togglePlay]
  );

  const handlePlayAllSongs = useCallback(
    (list: Track[], shuffle = false) => {
      if (list.length === 0) return;
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => { });
      const nextQueue = [...list];
      if (shuffle) {
        for (let i = nextQueue.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [nextQueue[i], nextQueue[j]] = [nextQueue[j], nextQueue[i]];
        }
        useAudioStore.setState({ isShuffle: true });
      }
      playAlbumContext(nextQueue, 0, isAr ? 'أغاني المكتبة' : 'Library Songs');
    },
    [playAlbumContext, isAr]
  );

  const handlePlayDownload = useCallback(
    (item: DownloadedTrack, idx: number, list: DownloadedTrack[]) => {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => { });
      const isCurrent = currentTrack?.videoId === item.videoId;
      const itemMode = resolveDownloadedMediaMode(item);
      if (isCurrent) {
        if (!useAudioStore.getState().isPlaying) {
          useAudioStore.getState().resumeTrack();
        }
        if (itemMode === 'video') {
          useAudioStore.getState().setPlayerMediaMode('video');
        }
        setPlayerModalVisible(true);
      } else {
        const offlineQueue = list.map(downloadedTrackToQueueTrack);
        useAudioStore.setState({ isOfflinePlayback: true });
        playTrack(offlineQueue[idx], offlineQueue, idx, 'OfflineDownloads');
      }
    },
    [currentTrack?.videoId, playTrack, setPlayerModalVisible]
  );

  const handlePlayAllDownloads = useCallback(
    (list?: DownloadedTrack[], shuffle = false) => {
      // Strictly isolate Audio tracks so TikTok / X / Pinterest videos NEVER leak into Music Shuffle
      const audioOnly = (list ?? lib.downloadedTracks).filter(isDownloadedAudioTrack);
      if (audioOnly.length === 0) return;
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => { });
      const queue = audioOnly.map(downloadedTrackToQueueTrack);
      if (shuffle) {
        for (let i = queue.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [queue[i], queue[j]] = [queue[j], queue[i]];
        }
        useAudioStore.setState({ isShuffle: true });
      }
      useAudioStore.setState({ isOfflinePlayback: true });
      playAlbumContext(queue, 0, isAr ? 'الموسيقى المحمّلة' : 'Downloaded Music');
      setPlayerModalVisible(true);
    },
    [lib.downloadedTracks, playAlbumContext, setPlayerModalVisible, isAr]
  );

  const handleOpenLinkDownloader = useCallback(() => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => { });
    linkDownloader.openLinkModal();
  }, [linkDownloader]);

  const handleAnalyzeClipboardFromRoot = useCallback(
    (url: string) => {
      rootClipboard.dismissDetectedLink();
      linkDownloader.openLinkModal(url);
      linkDownloader.analyzeUrl(url);
    },
    [rootClipboard, linkDownloader]
  );

  // ── Create Playlist Handlers ──
  const handleOpenCreatePlaylist = useCallback(() => {
    if (!lib.user?.id) {
      Alert.alert(
        isAr ? 'تسجيل الدخول مطلوب' : 'Sign In Required',
        isAr
          ? 'سجّل الدخول لإنشاء قوائم تشغيل وحفظها في حسابك.'
          : 'Sign in to create and save custom playlists.'
      );
      return;
    }
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => { });
    setNewPlaylistName('');
    setSelectedTrackIds([]);
    setShowCreatePlaylist(true);
  }, [lib.user?.id, isAr]);

  const handleConfirmCreatePlaylist = useCallback(async () => {
    if (!newPlaylistName.trim() || creatingPlaylist) return;
    setCreatingPlaylist(true);
    try {
      const ok = await lib.createPlaylist(newPlaylistName, selectedTrackIds);
      if (ok) {
        setShowCreatePlaylist(false);
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => { });
        ToastManager.show({
          title: isAr ? 'تم إنشاء القائمة' : 'Playlist Created',
          subtitle: newPlaylistName.trim(),
          icon: 'checkmark-circle',
        });
      }
    } catch {
      Alert.alert(
        isAr ? 'تنبيه' : 'Notice',
        isAr ? 'تعذر إنشاء القائمة.' : 'Could not create playlist.'
      );
    } finally {
      setCreatingPlaylist(false);
    }
  }, [newPlaylistName, creatingPlaylist, lib, selectedTrackIds, isAr]);

  // ── Song Menu Actions ──
  const handlePlayNext = useCallback((track: Track) => {
    const state = useAudioStore.getState();
    const { queue, currentIndex } = state;
    if (!queue || queue.length === 0 || currentIndex < 0) {
      playTrack(track, [track], 0, 'LibrarySongs');
      return;
    }
    const cleanQueue = queue.filter((t) => t.videoId !== track.videoId);
    const insertIdx = Math.min(currentIndex + 1, cleanQueue.length);
    cleanQueue.splice(insertIdx, 0, track);
    useAudioStore.setState({ queue: cleanQueue, currentQueue: cleanQueue });
    ToastManager.show({
      title: isAr ? 'سيُشغّل تالياً' : 'Playing Next',
      subtitle: track.title,
      icon: 'play-skip-forward',
      duration: 2000,
    });
  }, [playTrack, isAr]);

  const handleAddTrackToExistingPlaylist = useCallback(
    async (pl: UserPlaylist) => {
      if (!lib.user?.id || !songMenuTarget) return;
      const target = songMenuTarget;
      setShowPlaylistPicker(false);
      setSongMenuTarget(null);
      await addTrackToFirebasePlaylist(lib.user.id, pl.id, target).catch(() => { });
      lib.onRefresh();
      ToastManager.show({
        title: isAr ? 'أُضيف إلى القائمة' : 'Added to Playlist',
        subtitle: pl.name,
        icon: 'checkmark-circle',
        duration: 2100,
      });
    },
    [lib, songMenuTarget, isAr]
  );

  const handleDeletePlaylistConfirm = useCallback(
    (pl: LibraryPlaylistItem) => {
      setPlaylistMenuTarget(null);
      if (pl.isCustomFirebase) {
        Alert.alert(
          isAr ? 'حذف القائمة' : 'Delete Playlist',
          isAr ? `هل تريد حذف "${pl.name}"؟` : `Delete "${pl.name}" from your library?`,
          [
            { text: isAr ? 'إلغاء' : 'Cancel', style: 'cancel' },
            {
              text: isAr ? 'حذف' : 'Delete',
              style: 'destructive',
              onPress: () => {
                lib.deletePlaylist(pl.id);
                Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => { });
              },
            },
          ]
        );
      } else {
        toggleSaveCollection({
          id: pl.id,
          title: pl.name,
          artist: pl.artist || '',
          cover: pl.cover || '',
          type: 'playlist',
          tracks: pl.tracks,
        });
      }
    },
    [isAr, lib, toggleSaveCollection]
  );

  const songMenuDownloaded = songMenuTarget
    ? lib.downloadedTracks.find((d) => d.videoId === songMenuTarget.videoId)
    : undefined;

  return (
    <View style={[styles.root, { backgroundColor: palette.baseBg }]}>
      <LibraryRootView
        isDark={isDark}
        isAr={isAr}
        palette={palette}
        refreshing={lib.refreshing}
        onRefresh={lib.onRefresh}
        playlists={lib.playlists}
        artists={lib.artists}
        albums={lib.albums}
        songs={lib.songs}
        downloadedTracks={lib.downloadedTracks}
        totalStorageMB={lib.totalStorageMB}
        currentTrack={currentTrack}
        isPlaying={isPlaying}
        onOpenSection={(section) => setActiveSection(section)}
        onOpenCreatePlaylist={handleOpenCreatePlaylist}
        onPlaySong={handlePlaySong}
        onOpenAlbum={handleOpenAlbum}
        onOpenArtist={handleOpenArtist}
        onOpenPlaylist={handleOpenPlaylist}
        clipboardLink={rootClipboard.detectedLink}
        onAnalyzeClipboardLink={handleAnalyzeClipboardFromRoot}
        onDismissClipboardLink={rootClipboard.dismissDetectedLink}
        onOpenLinkDownloader={handleOpenLinkDownloader}
        onOpenQueueManager={() => setIsQueueManagerOpen(true)}
      />

      <LibrarySubScreenDeck
        activeSection={activeSection}
        isAr={isAr}
        onClose={() => setActiveSection(null)}
        renderSection={(section) => (
          <LibrarySectionScreen
            section={section}
            isDark={isDark}
            isAr={isAr}
            palette={palette}
            isOnline={lib.isOnline}
            refreshing={lib.refreshing}
            onRefresh={lib.onRefresh}
            sortMode={lib.sortMode}
            onCycleSort={lib.cycleSortMode}
            onBack={() => setActiveSection(null)}
            playlists={lib.playlists}
            artists={lib.artists}
            albums={lib.albums}
            songs={lib.songs}
            downloadedTracks={lib.downloadedTracks}
            totalStorageMB={lib.totalStorageMB}
            missingCloudDownloads={lib.missingCloudDownloads}
            currentTrack={currentTrack}
            isPlaying={isPlaying}
            onOpenCreatePlaylist={handleOpenCreatePlaylist}
            onPlaylistMorePress={(pl) => {
              Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => { });
              setPlaylistMenuTarget(pl);
            }}
            onOpenPlaylist={handleOpenPlaylist}
            onOpenArtist={handleOpenArtist}
            onOpenAlbum={handleOpenAlbum}
            onPlaySong={handlePlaySong}
            onPlayAllSongs={handlePlayAllSongs}
            onSongMorePress={(trk) => {
              Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => { });
              setShowPlaylistPicker(false);
              setSongMenuTarget(trk);
            }}
            onPlayDownload={handlePlayDownload}
            onPlayAllDownloads={handlePlayAllDownloads}
            onManageDownload={(item) => {
              Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => { });
              setManageDownloadItem(item);
            }}
            onDeleteDownloadsBatch={(ids) => downloadService.deleteDownloadedTracksBatch(ids)}
            onRedownloadCatalogItem={lib.redownloadCatalogItem}
            onRedownloadAllCloud={lib.redownloadAllCloud}
            onRemoveFromCloudCatalog={lib.removeFromCloudCatalog}
            onOpenLinkDownloader={handleOpenLinkDownloader}
            onOpenQueueManager={() => setIsQueueManagerOpen(true)}
            requestedDownloadTab={requestedDownloadTab}
          />
        )}
      />

      {lib.loading && (
        <View style={styles.loaderOverlay} pointerEvents="none">
          <ActivityIndicator color={palette.accent} size="large" />
        </View>
      )}

      {/* ── Song Options Matte Liquid Glass Modal ── */}
      <Modal
        visible={songMenuTarget !== null}
        transparent
        animationType="fade"
        supportedOrientations={['portrait', 'landscape', 'landscape-left', 'landscape-right']}
        onRequestClose={() => {
          setShowPlaylistPicker(false);
          setSongMenuTarget(null);
        }}
      >
        <Pressable
          style={styles.modalBackdrop}
          onPress={() => {
            setShowPlaylistPicker(false);
            setSongMenuTarget(null);
          }}
        >
          {songMenuTarget && (
            <Pressable
              onPress={(e) => e.stopPropagation()}
              style={[
                styles.sheetCard,
                {
                  maxWidth: isLandscape ? 460 : undefined,
                  alignSelf: isLandscape ? 'center' : 'stretch',
                  width: isLandscape ? '86%' : '100%',
                  borderColor: palette.glassBorder,
                  paddingBottom: Math.max(insets.bottom, 16) + 8,
                },
              ]}
            >
              <BlurView
                intensity={Platform.OS === 'ios' ? 70 : 40}
                tint={isDark ? 'systemMaterialDark' : 'systemMaterialLight'}
                style={StyleSheet.absoluteFill}
              />
              <View
                style={[
                  StyleSheet.absoluteFill,
                  {
                    backgroundColor: isDark
                      ? 'rgba(20, 22, 28, 0.72)'
                      : 'rgba(255, 255, 255, 0.82)',
                  },
                ]}
              />

              <View
                style={[
                  styles.sheetHeader,
                  { flexDirection: rowDirection, borderBottomColor: palette.hairline },
                ]}
              >
                <Image
                  source={{
                    uri: getUniversalStudioArtwork(
                      songMenuTarget.thumbnail,
                      songMenuTarget.title,
                      songMenuTarget.artist,
                      songMenuTarget.videoId
                    ),
                  }}
                  style={styles.sheetThumb}
                  contentFit="cover"
                />
                <View style={{ flex: 1 }}>
                  <Text style={[styles.sheetTitle, { color: palette.textPrimary, textAlign }]} numberOfLines={1}>
                    {songMenuTarget.title}
                  </Text>
                  <Text style={[styles.sheetSub, { color: palette.textSecondary, textAlign }]} numberOfLines={1}>
                    {cleanArtistName(songMenuTarget.artist || '')}
                  </Text>
                </View>
              </View>

              {showPlaylistPicker ? (
                <ScrollView style={{ maxHeight: 240 }} showsVerticalScrollIndicator={false}>
                  {lib.rawPlaylists.length === 0 ? (
                    <Text style={[styles.pickerEmpty, { color: palette.textMuted }]}>
                      {isAr ? 'لا توجد قوائم تشغيل مخصصة بعد.' : 'No custom playlists yet.'}
                    </Text>
                  ) : (
                    lib.rawPlaylists.map((pl) => (
                      <TouchableOpacity
                        key={`pick-pl-${pl.id}`}
                        style={[styles.sheetAction, { flexDirection: rowDirection }]}
                        onPress={() => handleAddTrackToExistingPlaylist(pl)}
                      >
                        <Ionicons name="musical-notes-outline" size={21} color={palette.textPrimary} />
                        <Text style={[styles.sheetActionTxt, { color: palette.textPrimary }]}>
                          {pl.name}
                        </Text>
                      </TouchableOpacity>
                    ))
                  )}
                </ScrollView>
              ) : (
                <>
                  <TouchableOpacity
                    style={[styles.sheetAction, { flexDirection: rowDirection }]}
                    onPress={() => {
                      const target = songMenuTarget;
                      setSongMenuTarget(null);
                      handlePlayNext(target);
                    }}
                  >
                    <Ionicons name="play-skip-forward-outline" size={21} color={palette.textPrimary} />
                    <Text style={[styles.sheetActionTxt, { color: palette.textPrimary }]}>
                      {isAr ? 'تشغيل تالياً' : 'Play Next'}
                    </Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={[styles.sheetAction, { flexDirection: rowDirection }]}
                    onPress={() => {
                      toggleLike(songMenuTarget);
                      setSongMenuTarget(null);
                    }}
                  >
                    <Ionicons
                      name={likedTrackIds.includes(songMenuTarget.videoId) ? 'heart' : 'heart-outline'}
                      size={21}
                      color={likedTrackIds.includes(songMenuTarget.videoId) ? palette.accent : palette.textPrimary}
                    />
                    <Text style={[styles.sheetActionTxt, { color: palette.textPrimary }]}>
                      {likedTrackIds.includes(songMenuTarget.videoId)
                        ? isAr
                          ? 'إزالة من الأغاني المفضلة'
                          : 'Remove from Favorites'
                        : isAr
                          ? 'إضافة إلى المفضلة'
                          : 'Favorite'}
                    </Text>
                  </TouchableOpacity>

                  {lib.user?.id && (
                    <TouchableOpacity
                      style={[styles.sheetAction, { flexDirection: rowDirection }]}
                      onPress={() => setShowPlaylistPicker(true)}
                    >
                      <Ionicons name="list-outline" size={21} color={palette.textPrimary} />
                      <Text style={[styles.sheetActionTxt, { color: palette.textPrimary }]}>
                        {isAr ? 'إضافة إلى قائمة تشغيل' : 'Add to a Playlist'}
                      </Text>
                    </TouchableOpacity>
                  )}

                  <TouchableOpacity
                    style={[styles.sheetAction, { flexDirection: rowDirection }]}
                    onPress={() => {
                      const artName = cleanArtistName(songMenuTarget.artist || '');
                      setSongMenuTarget(null);
                      if (artName) {
                        navigation.navigate('ArtistDetail', { artistName: artName });
                      }
                    }}
                  >
                    <Ionicons name="mic-outline" size={21} color={palette.textPrimary} />
                    <Text style={[styles.sheetActionTxt, { color: palette.textPrimary }]}>
                      {isAr ? 'الانتقال إلى الفنان' : 'Go to Artist'}
                    </Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={[styles.sheetAction, { flexDirection: rowDirection }]}
                    onPress={() => {
                      const target = songMenuTarget;
                      setSongMenuTarget(null);
                      setDownloadModalTrack(target);
                    }}
                  >
                    <Ionicons
                      name={songMenuDownloaded ? 'checkmark-circle-outline' : 'arrow-down-circle-outline'}
                      size={21}
                      color={songMenuDownloaded ? palette.downloadGreen : palette.textPrimary}
                    />
                    <Text style={[styles.sheetActionTxt, { color: palette.textPrimary }]}>
                      {songMenuDownloaded
                        ? isAr
                          ? 'إدارة التحميل'
                          : 'Manage Download'
                        : isAr
                          ? 'تحميل'
                          : 'Download'}
                    </Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={[styles.sheetAction, { flexDirection: rowDirection }]}
                    onPress={() => {
                      const target = songMenuTarget;
                      setSongMenuTarget(null);
                      Share.share({
                        message: `${target.title} — ${target.artist}\nhttps://music.youtube.com/watch?v=${target.videoId}`,
                      }).catch(() => { });
                    }}
                  >
                    <Ionicons name="share-outline" size={21} color={palette.textPrimary} />
                    <Text style={[styles.sheetActionTxt, { color: palette.textPrimary }]}>
                      {isAr ? 'مشاركة' : 'Share'}
                    </Text>
                  </TouchableOpacity>
                </>
              )}
            </Pressable>
          )}
        </Pressable>
      </Modal>

      {/* ── Playlist Options Modal ── */}
      <Modal
        visible={playlistMenuTarget !== null}
        transparent
        animationType="fade"
        supportedOrientations={['portrait', 'landscape', 'landscape-left', 'landscape-right']}
        onRequestClose={() => setPlaylistMenuTarget(null)}
      >
        <Pressable style={styles.modalBackdrop} onPress={() => setPlaylistMenuTarget(null)}>
          {playlistMenuTarget && (
            <Pressable
              onPress={(e) => e.stopPropagation()}
              style={[
                styles.sheetCard,
                {
                  maxWidth: isLandscape ? 460 : undefined,
                  alignSelf: isLandscape ? 'center' : 'stretch',
                  width: isLandscape ? '86%' : '100%',
                  borderColor: palette.glassBorder,
                  paddingBottom: Math.max(insets.bottom, 16) + 8,
                },
              ]}
            >
              <BlurView
                intensity={Platform.OS === 'ios' ? 70 : 40}
                tint={isDark ? 'systemMaterialDark' : 'systemMaterialLight'}
                style={StyleSheet.absoluteFill}
              />
              <View
                style={[
                  StyleSheet.absoluteFill,
                  {
                    backgroundColor: isDark
                      ? 'rgba(20, 22, 28, 0.72)'
                      : 'rgba(255, 255, 255, 0.82)',
                  },
                ]}
              />

              <View
                style={[
                  styles.sheetHeader,
                  { flexDirection: rowDirection, borderBottomColor: palette.hairline },
                ]}
              >
                <View style={{ flex: 1 }}>
                  <Text style={[styles.sheetTitle, { color: palette.textPrimary, textAlign }]} numberOfLines={1}>
                    {playlistMenuTarget.name}
                  </Text>
                  <Text style={[styles.sheetSub, { color: palette.textSecondary, textAlign }]} numberOfLines={1}>
                    {playlistMenuTarget.tracks.length} {isAr ? 'أغاني' : 'songs'}
                  </Text>
                </View>
              </View>

              <TouchableOpacity
                style={[styles.sheetAction, { flexDirection: rowDirection }]}
                onPress={() => {
                  const target = playlistMenuTarget;
                  setPlaylistMenuTarget(null);
                  if (target.tracks.length > 0) {
                    playAlbumContext(target.tracks, 0, target.name);
                  } else {
                    handleOpenPlaylist(target);
                  }
                }}
              >
                <Ionicons name="play-outline" size={21} color={palette.textPrimary} />
                <Text style={[styles.sheetActionTxt, { color: palette.textPrimary }]}>
                  {isAr ? 'تشغيل القائمة' : 'Play Playlist'}
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.sheetAction, { flexDirection: rowDirection }]}
                onPress={() => {
                  const target = playlistMenuTarget;
                  setPlaylistMenuTarget(null);
                  handleOpenPlaylist(target);
                }}
              >
                <Ionicons name="open-outline" size={21} color={palette.textPrimary} />
                <Text style={[styles.sheetActionTxt, { color: palette.textPrimary }]}>
                  {isAr ? 'فتح' : 'Open Playlist'}
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.sheetAction, { flexDirection: rowDirection }]}
                onPress={() => handleDeletePlaylistConfirm(playlistMenuTarget)}
              >
                <Ionicons name="trash-outline" size={21} color="#EF4444" />
                <Text style={[styles.sheetActionTxt, { color: '#EF4444' }]}>
                  {playlistMenuTarget.isCustomFirebase
                    ? isAr
                      ? 'حذف القائمة'
                      : 'Delete Playlist'
                    : isAr
                      ? 'إزالة من المكتبة'
                      : 'Remove from Library'}
                </Text>
              </TouchableOpacity>
            </Pressable>
          )}
        </Pressable>
      </Modal>

      {/* ── Create Custom Playlist Sheet ── */}
      <DynamicBottomSheet
        isVisible={showCreatePlaylist}
        onClose={() => setShowCreatePlaylist(false)}
        title={isAr ? 'قائمة تشغيل جديدة' : 'New Playlist'}
        initialSnap={isLandscape ? 0.88 : 0.72}
      >
        <View style={{ flex: 1, paddingHorizontal: 18, paddingBottom: insets.bottom + 20 }}>
          <Text style={[styles.createLabel, { color: palette.textSecondary, textAlign, writingDirection }]}>
            {isAr ? 'اسم القائمة' : 'Playlist Name'}
          </Text>
          <TextInput
            style={[
              styles.createInput,
              {
                color: palette.textPrimary,
                backgroundColor: palette.surfaceSubtle,
                borderColor: palette.hairline,
                textAlign,
                writingDirection,
              },
            ]}
            value={newPlaylistName}
            onChangeText={setNewPlaylistName}
            placeholder={isAr ? 'مثال: مختارات المساء' : 'e.g. Evening Vibes'}
            placeholderTextColor={palette.textMuted}
          />

          {lib.songs.length > 0 && (
            <>
              <Text
                style={[
                  styles.createLabel,
                  { color: palette.textSecondary, textAlign, writingDirection, marginTop: 14 },
                ]}
              >
                {isAr ? 'أضف من أغانيك (اختياري)' : 'Add Songs (optional)'}
              </Text>
              <ScrollView style={{ flex: 1, marginTop: 6 }} showsVerticalScrollIndicator={false}>
                {lib.songs.map((item) => {
                  const selected = selectedTrackIds.includes(item.videoId);
                  return (
                    <TouchableOpacity
                      key={`pick-${item.videoId}`}
                      activeOpacity={0.75}
                      onPress={() => {
                        Haptics.selectionAsync().catch(() => { });
                        setSelectedTrackIds((prev) =>
                          prev.includes(item.videoId)
                            ? prev.filter((id) => id !== item.videoId)
                            : [...prev, item.videoId]
                        );
                      }}
                      style={[
                        styles.pickRow,
                        {
                          flexDirection: rowDirection,
                          borderBottomColor: palette.hairline,
                        },
                      ]}
                    >
                      <Image
                        source={{ uri: getUniversalStudioArtwork(item.thumbnail) }}
                        style={styles.pickThumb}
                        contentFit="cover"
                      />
                      <View style={{ flex: 1 }}>
                        <Text
                          style={[styles.pickTitle, { color: palette.textPrimary, textAlign, writingDirection }]}
                          numberOfLines={1}
                        >
                          {item.title}
                        </Text>
                        <Text
                          style={[styles.pickSub, { color: palette.textSecondary, textAlign, writingDirection }]}
                          numberOfLines={1}
                        >
                          {cleanArtistName(item.artist || '')}
                        </Text>
                      </View>
                      <Ionicons
                        name={selected ? 'checkmark-circle' : 'add-circle-outline'}
                        size={22}
                        color={selected ? palette.accent : palette.textMuted}
                      />
                    </TouchableOpacity>
                  );
                })}
              </ScrollView>
            </>
          )}

          <TouchableOpacity
            disabled={!newPlaylistName.trim() || creatingPlaylist}
            onPress={handleConfirmCreatePlaylist}
            activeOpacity={0.85}
            style={[
              styles.createConfirmBtn,
              {
                backgroundColor: palette.accent,
                opacity: !newPlaylistName.trim() || creatingPlaylist ? 0.5 : 1,
              },
            ]}
          >
            <Text style={styles.createConfirmTxt}>
              {creatingPlaylist
                ? isAr
                  ? 'جاري الإنشاء...'
                  : 'Creating...'
                : isAr
                  ? 'إنشاء'
                  : 'Create'}
            </Text>
          </TouchableOpacity>
        </View>
      </DynamicBottomSheet>

      {/* ── Download Options Modal (from Downloaded section OR Songs menu) ── */}
      <DownloadOptionsModal
        visible={Boolean(manageDownloadItem || downloadModalTrack)}
        onClose={() => {
          setManageDownloadItem(null);
          setDownloadModalTrack(null);
        }}
        track={
          manageDownloadItem
            ? downloadedTrackToQueueTrack(manageDownloadItem)
            : downloadModalTrack
        }
        sourceContext={
          manageDownloadItem && resolveDownloadedMediaMode(manageDownloadItem) === 'video'
            ? 'video'
            : 'music'
        }
        downloadedTrack={
          manageDownloadItem ||
          (downloadModalTrack?.videoId
            ? lib.downloadedTracks.find((d) => d.videoId === downloadModalTrack.videoId)
            : undefined)
        }
        isDark={isDark}
        isAr={isAr}
        onSelectDownload={(mode) => {
          const targetTrack = manageDownloadItem
            ? downloadedTrackToQueueTrack(manageDownloadItem)
            : downloadModalTrack;
          if (!targetTrack) return;
          if (!lib.isOnline) {
            ToastManager.show({
              title: isAr ? 'أنت في وضع الأوفلاين' : 'Offline Mode',
              subtitle: isAr ? 'يتطلب التحميل اتصالاً بالإنترنت' : 'Connect to internet to download',
              icon: 'cloud-offline-outline',
              duration: 2400,
            });
            return;
          }
          downloadService
            .downloadTrack(targetTrack, { mode, quality: 'auto' })
            .then(() => {
              ToastManager.show({
                title: isAr ? 'تم التنزيل' : 'Downloaded',
                subtitle: targetTrack.title,
                icon: 'checkmark-circle',
                duration: 2200,
              });
            })
            .catch((err: any) => {
              if (isDownloadInterruptedError(err)) return;
              ToastManager.show({
                title: isAr ? 'تعذر التحميل' : 'Download Failed',
                subtitle: err?.message || '',
                icon: 'alert-circle',
                duration: 2400,
              });
            });
        }}
        onSelectRemove={async (removeMode) => {
          const vid = manageDownloadItem?.videoId || downloadModalTrack?.videoId;
          const title = manageDownloadItem?.title || downloadModalTrack?.title || '';
          if (!vid) return;
          await downloadService.deleteDownloadedTrack(vid, removeMode);
          ToastManager.show({
            title: isAr ? 'تم تحديث التحميلات' : 'Download Removed',
            subtitle: title,
            icon: 'trash-outline',
            duration: 2200,
          });
        }}
      />

      {/* Dedicated Smart Link Hub Modal (opened from Library Root or Downloaded '+' button) */}
      <LinkDownloaderModal
        visible={linkDownloader.isLinkModalVisible}
        urlInput={linkDownloader.urlInput}
        onChangeUrl={linkDownloader.setUrlInput}
        detectedPlatform={linkDownloader.detectedPlatform}
        isResolving={linkDownloader.isResolving}
        statusMessage={linkDownloader.statusMessage}
        errorMessage={linkDownloader.errorMessage}
        isDark={isDark}
        isAr={isAr}
        palette={palette}
        onClose={linkDownloader.closeLinkModal}
        onPressAnalyze={() => linkDownloader.analyzeUrl()}
        onPressCancel={linkDownloader.cancelResolve}
        onPressPaste={async () => {
          const clip = await rootClipboard.readClipboardForPaste();
          if (clip) {
            linkDownloader.setUrlInput(clip);
          }
        }}
        onPressClear={linkDownloader.clearInput}
      />

      {/* Adaptive Quality Sheet (Music Raw Master OR Multi-Quality Video + Photos/Files) */}
      <AdaptiveMediaSheet
        visible={linkDownloader.isSheetVisible}
        media={linkDownloader.resolvedMedia}
        isDark={isDark}
        isAr={isAr}
        palette={palette}
        onClose={linkDownloader.closeSheet}
        onConfirmDownload={linkDownloader.startDownload}
      />

      {/* Full Album & Playlist Preview Sheet (Spotify & Apple Music) */}
      <CollectionDownloadSheet
        visible={linkDownloader.isCollectionSheetVisible}
        collection={linkDownloader.resolvedCollection}
        isDark={isDark}
        isAr={isAr}
        palette={palette}
        onClose={linkDownloader.closeCollectionSheet}
        onConfirmDownload={linkDownloader.startCollectionDownloadAction}
      />

      {/* Virtualized Queue Manager Modal (1-by-1 / Fast 2x, Pause/Resume, Retry Failed) */}
      <QueueManagerModal
        visible={isQueueManagerOpen}
        isDark={isDark}
        isAr={isAr}
        palette={palette}
        onClose={() => setIsQueueManagerOpen(false)}
      />
    </View>
  );
};

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  loaderOverlay: {
    ...StyleSheet.absoluteFill,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: 'rgba(0,0,0,0.08)',
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.42)',
    justifyContent: 'flex-end',
  },
  sheetCard: {
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    borderWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: 0,
    paddingTop: 18,
    paddingHorizontal: 20,
    overflow: 'hidden',
  },
  sheetHeader: {
    alignItems: 'center',
    gap: 12,
    paddingBottom: 14,
    marginBottom: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  sheetThumb: {
    width: 46,
    height: 46,
    borderRadius: 8,
  },
  sheetTitle: {
    fontSize: 16,
    fontWeight: '700',
  },
  sheetSub: {
    fontSize: 13,
    fontWeight: '500',
    marginTop: 2,
  },
  sheetAction: {
    alignItems: 'center',
    gap: 14,
    paddingVertical: 13,
  },
  sheetActionTxt: {
    fontSize: 16,
    fontWeight: '600',
  },
  pickerEmpty: {
    fontSize: 14,
    textAlign: 'center',
    paddingVertical: 24,
  },
  createLabel: {
    fontSize: 13,
    fontWeight: '600',
    marginBottom: 6,
  },
  createInput: {
    height: 46,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 14,
    fontSize: 15.5,
    fontWeight: '600',
  },
  pickRow: {
    paddingVertical: 9,
    alignItems: 'center',
    gap: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  pickThumb: {
    width: 42,
    height: 42,
    borderRadius: 8,
  },
  pickTitle: {
    fontSize: 15,
    fontWeight: '600',
  },
  pickSub: {
    fontSize: 12.5,
    fontWeight: '400',
    marginTop: 1,
  },
  createConfirmBtn: {
    marginTop: 14,
    height: 48,
    borderRadius: 24,
    justifyContent: 'center',
    alignItems: 'center',
  },
  createConfirmTxt: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '700',
  },
});

export default MusicLibrary;

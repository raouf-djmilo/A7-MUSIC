import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  FlatList,
  Platform,
  RefreshControl,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { RotationMotionContainer } from '../../../components/RotationMotionContainer';
import { CircularDownloadProgress } from '../../../components/CircularDownloadProgress';
import { CachedArtwork } from '../../music/components/CachedArtwork';
import { useDynamicOrientationMotion } from '../../../hooks/useDynamicOrientationMotion';
import { useMiniPlayerBottomGap } from '../../../hooks/useMiniPlayerBottomGap';
import { useDockScrollTracker } from '../../../utils/scrollDockTracker';
import { getTrackAtmosphericTint } from '../../../services/atmosphericColorEngine';
import {
  getUniversalArtistAvatar,
  getUniversalStudioArtwork,
  getUniversalStudioArtworkSource,
} from '../../../utils/artworkHelper';
import {
  downloadService,
  DownloadedTrack,
  resolveDownloadedMediaMode,
  useDownloadStore,
} from '../../../services/downloadService';
import type { DownloadedCatalogItem } from '../../../services/firebaseMusicDb';
import type { Track } from '../../../store/useAudioStore';
import type {
  LibraryAlbumItem,
  LibraryArtistItem,
  LibraryPalette,
  LibraryPlaylistItem,
  LibrarySectionRoute,
  LibrarySortMode,
} from '../types/library.types';
import { LibrarySubHeader } from './LibrarySubHeader';
import { LibraryTrackRow } from './LibraryTrackRow';
import { MixEditorialCover } from '../../home/components/MixEditorialCover';

export interface LibrarySectionScreenProps {
  section: LibrarySectionRoute;
  isDark: boolean;
  isAr: boolean;
  palette: LibraryPalette;
  isOnline: boolean;
  refreshing: boolean;
  onRefresh: () => void;
  sortMode: LibrarySortMode;
  onCycleSort: () => void;
  onBack: () => void;
  playlists: LibraryPlaylistItem[];
  artists: LibraryArtistItem[];
  albums: LibraryAlbumItem[];
  songs: Track[];
  downloadedTracks: DownloadedTrack[];
  totalStorageMB: string;
  missingCloudDownloads: DownloadedCatalogItem[];
  currentTrack: Track | null;
  isPlaying: boolean;
  onOpenCreatePlaylist: () => void;
  onPlaylistMorePress: (pl: LibraryPlaylistItem) => void;
  onOpenPlaylist: (pl: LibraryPlaylistItem) => void;
  onOpenArtist: (artist: LibraryArtistItem) => void;
  onOpenAlbum: (album: LibraryAlbumItem) => void;
  onPlaySong: (track: Track, index: number, list: Track[]) => void;
  onPlayAllSongs: (list: Track[], shuffle?: boolean) => void;
  onSongMorePress: (track: Track) => void;
  onPlayDownload: (item: DownloadedTrack, index: number, list: DownloadedTrack[]) => void;
  onPlayAllDownloads: () => void;
  onManageDownload: (item: DownloadedTrack) => void;
  onDeleteDownloadsBatch: (videoIds: string[]) => Promise<number>;
  onRedownloadCatalogItem: (item: DownloadedCatalogItem) => void;
  onRedownloadAllCloud: () => void;
  onRemoveFromCloudCatalog: (videoId: string) => void;
}

const EmptyStateBlock: React.FC<{
  icon: keyof typeof Ionicons.glyphMap;
  title?: string;
  message: string;
  ctaLabel?: string;
  onPressCta?: () => void;
  palette: LibraryPalette;
  writingDirection: 'rtl' | 'ltr';
}> = React.memo(({ icon, title, message, ctaLabel, onPressCta, palette, writingDirection }) => (
  <View style={styles.emptyWrap}>
    <Ionicons name={icon} size={52} color={palette.textMuted} />
    {Boolean(title) && (
      <Text style={[styles.emptyTitle, { color: palette.textPrimary, writingDirection }]}>
        {title}
      </Text>
    )}
    <Text style={[styles.emptyMessage, { color: palette.textMuted, writingDirection }]}>
      {message}
    </Text>
    {ctaLabel && onPressCta && (
      <TouchableOpacity
        activeOpacity={0.8}
        onPress={onPressCta}
        style={[styles.emptyCtaBtn, { backgroundColor: palette.accent }]}
      >
        <Text style={styles.emptyCtaText}>{ctaLabel}</Text>
      </TouchableOpacity>
    )}
  </View>
));

/**
 * Isolated per-row download indicator so background progress ticks ONLY update that cell.
 */
const DownloadedTrailingBadge: React.FC<{
  videoId: string;
  palette: LibraryPalette;
}> = React.memo(({ videoId, palette }) => {
  const dlState = useDownloadStore((s) => s.activeDownloads[videoId]);
  const isUpgrading =
    dlState?.status === 'probing' ||
    dlState?.status === 'downloading' ||
    dlState?.status === 'paused';

  if (isUpgrading) {
    return (
      <CircularDownloadProgress
        status={dlState.status as 'probing' | 'downloading' | 'paused'}
        progress={dlState.progress || 0}
        size={20}
        activeColor={palette.accent}
        trackColor={palette.hairline}
      />
    );
  }
  return <Ionicons name="checkmark-circle" size={16} color={palette.accent} />;
});

/**
 * Isolated active/paused download queue rendered cleanly at the top of Downloaded screen
 * with 1-tap Pause, Resume (Start), and Cancel controls.
 */
const ActiveDownloadsQueue: React.FC<{
  isDark: boolean;
  isAr: boolean;
  palette: LibraryPalette;
}> = React.memo(({ isDark, isAr, palette }) => {
  const activeMap = useDownloadStore((s) => s.activeDownloads);
  const downloadedTracks = useDownloadStore((s) => s.downloadedTracks);
  const downloadedIds = useMemo(
    () => new Set(downloadedTracks.map((d) => d.videoId)),
    [downloadedTracks]
  );

  const inProgressItems = useMemo(
    () =>
      Object.values(activeMap).filter(
        (item) =>
          (item.status === 'probing' ||
            item.status === 'downloading' ||
            item.status === 'paused') &&
          !downloadedIds.has(item.videoId)
      ),
    [activeMap, downloadedIds]
  );

  if (inProgressItems.length === 0) return null;

  const rowDirection = isAr ? 'row-reverse' : 'row';
  const textAlign = isAr ? 'right' : 'left';
  const writingDirection = isAr ? 'rtl' : 'ltr';

  return (
    <View style={styles.queueWrap}>
      <Text style={[styles.queueSectionTitle, { color: palette.textSecondary, textAlign, writingDirection }]}>
        {isAr ? 'التنزيلات النشطة' : 'Downloads in Progress'}
      </Text>

      {inProgressItems.map((item, idx) => {
        const isPaused = item.status === 'paused';
        const pct = Math.round((item.progress || 0) * 100);
        const statusSub = isPaused
          ? isAr
            ? `متوقف مؤقتاً • ${pct}%`
            : `Paused • ${pct}%`
          : item.status === 'probing'
            ? isAr
              ? 'جاري التحضير...'
              : 'Preparing...'
            : isAr
              ? `جاري التحميل • ${pct}%`
              : `Downloading • ${pct}%`;

        return (
          <View key={`active-dl-${item.videoId}`}>
            <View style={[styles.queueRow, { flexDirection: rowDirection }]}>
              <View style={[styles.thumbWrapSmall, { borderColor: palette.hairline }]}>
                <CachedArtwork
                  source={getUniversalStudioArtworkSource(
                    item.thumbnail,
                    item.title || '',
                    item.artist || '',
                    item.videoId
                  )}
                  uri={item.thumbnail}
                  recyclingKey={`active-dl-art-${item.videoId}`}
                  style={styles.thumbSmall}
                  borderRadius={8}
                  isDark={isDark}
                  fallbackIcon="musical-note"
                  fallbackIconSize={18}
                />
              </View>

              <View style={styles.queueMetaCol}>
                <Text
                  style={[styles.rowTitle, { color: palette.textPrimary, textAlign, writingDirection }]}
                  numberOfLines={1}
                >
                  {item.title || (isAr ? 'مقطع صوتي' : 'Track')}
                </Text>
                <Text
                  style={[styles.queueSub, { color: isPaused ? palette.textMuted : palette.accent, textAlign, writingDirection }]}
                  numberOfLines={1}
                >
                  {item.artist ? `${item.artist} • ${statusSub}` : statusSub}
                </Text>
                <View style={[styles.progressTrack, { backgroundColor: palette.hairline }]}>
                  <View
                    style={[
                      styles.progressFill,
                      {
                        width: `${Math.max(4, Math.min(100, pct))}%`,
                        backgroundColor: isPaused ? palette.textMuted : palette.accent,
                      },
                    ]}
                  />
                </View>
              </View>

              <CircularDownloadProgress
                status={item.status as 'probing' | 'downloading' | 'paused'}
                progress={item.progress || 0}
                size={22}
                activeColor={palette.accent}
                trackColor={palette.hairline}
              />

              <TouchableOpacity
                activeOpacity={0.72}
                hitSlop={{ top: 10, bottom: 10, left: 6, right: 6 }}
                onPress={() => {
                  Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                  if (isPaused) {
                    downloadService.resumeDownload(item.videoId).catch(() => {});
                  } else {
                    downloadService.pauseDownload(item.videoId);
                  }
                }}
                style={[styles.queueActionBtn, { backgroundColor: palette.surfaceSubtle }]}
                accessibilityLabel={isPaused ? (isAr ? 'استئناف' : 'Resume') : isAr ? 'إيقاف مؤقت' : 'Pause'}
              >
                <Ionicons
                  name={isPaused ? 'play' : 'pause'}
                  size={15}
                  color={isPaused ? palette.accent : palette.textPrimary}
                />
              </TouchableOpacity>

              <TouchableOpacity
                activeOpacity={0.72}
                hitSlop={{ top: 10, bottom: 10, left: 6, right: 6 }}
                onPress={() => {
                  Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                  downloadService.cancelDownload(item.videoId);
                }}
                style={styles.iconBtn}
                accessibilityLabel={isAr ? 'إلغاء' : 'Cancel'}
              >
                <Ionicons name="close" size={18} color={palette.textMuted} />
              </TouchableOpacity>
            </View>

            {idx < inProgressItems.length - 1 && (
              <View
                style={[
                  styles.hairline,
                  {
                    backgroundColor: palette.hairline,
                    marginLeft: isAr ? 0 : 64,
                    marginRight: isAr ? 64 : 0,
                  },
                ]}
              />
            )}
          </View>
        );
      })}
    </View>
  );
});

const CloudItemTrailing: React.FC<{
  item: DownloadedCatalogItem;
  palette: LibraryPalette;
  onRedownload: (item: DownloadedCatalogItem) => void;
  onRemove: (videoId: string) => void;
}> = React.memo(({ item, palette, onRedownload, onRemove }) => {
  const dlState = useDownloadStore((s) => s.activeDownloads[item.videoId]);
  const isActive =
    dlState?.status === 'probing' ||
    dlState?.status === 'downloading' ||
    dlState?.status === 'paused';

  if (isActive) {
    return (
      <CircularDownloadProgress
        status={dlState.status as 'probing' | 'downloading' | 'paused'}
        progress={dlState.progress || 0}
        size={20}
        activeColor={palette.accent}
        trackColor={palette.hairline}
      />
    );
  }
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
      <TouchableOpacity
        onPress={() => onRedownload(item)}
        hitSlop={{ top: 10, bottom: 10, left: 8, right: 8 }}
      >
        <Ionicons name="cloud-download-outline" size={20} color={palette.accent} />
      </TouchableOpacity>
      <TouchableOpacity
        onPress={() => onRemove(item.videoId)}
        hitSlop={{ top: 10, bottom: 10, left: 8, right: 8 }}
      >
        <Ionicons name="close" size={18} color={palette.textMuted} />
      </TouchableOpacity>
    </View>
  );
});

/**
 * Clean simple Library Section Views:
 * Playlists, Artists, Albums, Songs, and Downloaded (with Multi-Select Delete & Pause/Resume).
 */
export const LibrarySectionScreen: React.FC<LibrarySectionScreenProps> = React.memo(
  ({
    section,
    isDark,
    isAr,
    palette,
    isOnline,
    refreshing,
    onRefresh,
    sortMode,
    onCycleSort,
    onBack,
    playlists,
    artists,
    albums,
    songs,
    downloadedTracks,
    totalStorageMB,
    missingCloudDownloads,
    currentTrack,
    isPlaying,
    onOpenCreatePlaylist,
    onPlaylistMorePress,
    onOpenPlaylist,
    onOpenArtist,
    onOpenAlbum,
    onPlaySong,
    onPlayAllSongs,
    onSongMorePress,
    onPlayDownload,
    onPlayAllDownloads,
    onManageDownload,
    onDeleteDownloadsBatch,
    onRedownloadCatalogItem,
    onRedownloadAllCloud,
    onRemoveFromCloudCatalog,
  }) => {
    const { isLandscape, safeInsets } = useDynamicOrientationMotion();
    const miniPlayerBottomGap = useMiniPlayerBottomGap();
    const { onScroll: onDockScroll } = useDockScrollTracker();
    const hasInFlightDownloads = useDownloadStore(
      (s) =>
        section === 'downloaded' &&
        Object.values(s.activeDownloads).some(
          (d) =>
            d.status === 'probing' ||
            d.status === 'downloading' ||
            d.status === 'paused'
        )
    );

    const [searchOpen, setSearchOpen] = useState(false);
    const [searchQuery, setSearchQuery] = useState('');
    const [isSelectMode, setIsSelectMode] = useState(false);
    const [selectedIds, setSelectedIds] = useState<string[]>([]);

    // Reset transient select/search UI when changing sections
    useEffect(() => {
      setIsSelectMode(false);
      setSelectedIds([]);
      setSearchOpen(false);
      setSearchQuery('');
    }, [section]);

    const rowDirection = isAr ? 'row-reverse' : 'row';
    const textAlign = isAr ? 'right' : 'left';
    const writingDirection = isAr ? 'rtl' : 'ltr';
    const horizontalPad = isLandscape ? Math.max(safeInsets.horizontalEdge, 22) : 18;
    const normalizedQ = searchOpen ? searchQuery.trim().toLowerCase() : '';

    const filteredPlaylists = useMemo(() => {
      if (!normalizedQ) return playlists;
      return playlists.filter((p) => p.name.toLowerCase().includes(normalizedQ));
    }, [playlists, normalizedQ]);

    const filteredArtists = useMemo(() => {
      if (!normalizedQ) return artists;
      return artists.filter((a) => a.name.toLowerCase().includes(normalizedQ));
    }, [artists, normalizedQ]);

    const filteredAlbums = useMemo(() => {
      if (!normalizedQ) return albums;
      return albums.filter(
        (a) =>
          a.title.toLowerCase().includes(normalizedQ) ||
          a.artist.toLowerCase().includes(normalizedQ)
      );
    }, [albums, normalizedQ]);

    const filteredSongs = useMemo(() => {
      if (!normalizedQ) return songs;
      return songs.filter(
        (s) =>
          s.title?.toLowerCase().includes(normalizedQ) ||
          s.artist?.toLowerCase().includes(normalizedQ)
      );
    }, [songs, normalizedQ]);

    const filteredDownloads = useMemo(() => {
      if (!normalizedQ) return downloadedTracks;
      return downloadedTracks.filter(
        (d) =>
          d.title?.toLowerCase().includes(normalizedQ) ||
          d.artist?.toLowerCase().includes(normalizedQ)
      );
    }, [downloadedTracks, normalizedQ]);

    const filteredCloudDownloads = useMemo(() => {
      if (!isOnline || missingCloudDownloads.length === 0) return [];
      if (!normalizedQ) return missingCloudDownloads;
      return missingCloudDownloads.filter(
        (d) =>
          d.title?.toLowerCase().includes(normalizedQ) ||
          d.artist?.toLowerCase().includes(normalizedQ)
      );
    }, [isOnline, missingCloudDownloads, normalizedQ]);

    const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
    const isAllSelected =
      filteredDownloads.length > 0 &&
      filteredDownloads.every((d) => selectedSet.has(d.videoId));

    const toggleSelectId = useCallback((videoId: string) => {
      Haptics.selectionAsync().catch(() => {});
      setSelectedIds((prev) =>
        prev.includes(videoId) ? prev.filter((id) => id !== videoId) : [...prev, videoId]
      );
    }, []);

    const handleToggleSelectAll = useCallback(() => {
      Haptics.selectionAsync().catch(() => {});
      if (isAllSelected) {
        setSelectedIds([]);
      } else {
        setSelectedIds(filteredDownloads.map((d) => d.videoId));
      }
    }, [isAllSelected, filteredDownloads]);

    const handleBatchDelete = useCallback(() => {
      if (selectedIds.length === 0) return;
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
      Alert.alert(
        isAr ? 'حذف التنزيلات المحددة' : 'Delete Selected Downloads',
        isAr
          ? `هل تريد حذف ${selectedIds.length} مقاطع من الهاتف؟`
          : `Remove ${selectedIds.length} selected download${selectedIds.length > 1 ? 's' : ''} from this device?`,
        [
          { text: isAr ? 'إلغاء' : 'Cancel', style: 'cancel' },
          {
            text: isAr ? 'حذف' : 'Delete',
            style: 'destructive',
            onPress: async () => {
              const deleted = await onDeleteDownloadsBatch(selectedIds);
              setSelectedIds([]);
              setIsSelectMode(false);
              if (deleted > 0) {
                Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
              }
            },
          },
        ]
      );
    }, [selectedIds, isAr, onDeleteDownloadsBatch]);

    const handleToggleSelectMode = useCallback(() => {
      setIsSelectMode((prev) => {
        if (prev) setSelectedIds([]);
        return !prev;
      });
    }, []);

    const headerTitle = useMemo(() => {
      switch (section) {
        case 'playlists':
          return isAr ? 'قوائم التشغيل' : 'Playlists';
        case 'artists':
          return isAr ? 'الفنانون' : 'Artists';
        case 'albums':
          return isAr ? 'الألبومات' : 'Albums';
        case 'songs':
          return isAr ? 'الأغاني' : 'Songs';
        case 'downloaded':
          return isAr ? 'المحمّلة' : 'Downloaded';
      }
    }, [section, isAr]);

    const headerSubtitle = useMemo(() => {
      if (section === 'downloaded' && downloadedTracks.length > 0) {
        return isAr
          ? `${downloadedTracks.length} أغنية • ${totalStorageMB}`
          : `${downloadedTracks.length} songs • ${totalStorageMB}`;
      }
      return undefined;
    }, [section, downloadedTracks.length, totalStorageMB, isAr]);

    const gridCols = isLandscape && (section === 'artists' || section === 'albums') ? 2 : 1;

    const backdropTrack = useMemo(() => {
      if (currentTrack?.videoId) return currentTrack;
      if (section === 'songs' && filteredSongs[0]) return filteredSongs[0];
      if (section === 'downloaded' && filteredDownloads[0]) {
        const d = filteredDownloads[0];
        return {
          videoId: d.videoId,
          title: d.title,
          artist: d.artist,
          thumbnail: d.artworkLocalUri || d.thumbnail || '',
          duration: 0,
        };
      }
      if (section === 'albums' && filteredAlbums[0]) {
        const a = filteredAlbums[0];
        return {
          videoId: a.id,
          title: a.title,
          artist: a.artist,
          thumbnail: a.cover || a.tracks?.[0]?.thumbnail || '',
          duration: 0,
        };
      }
      if (section === 'playlists' && filteredPlaylists[0]) {
        const p = filteredPlaylists[0];
        return {
          videoId: p.id,
          title: p.name,
          artist: p.artist || '',
          thumbnail: p.cover || p.tracks?.[0]?.thumbnail || '',
          duration: 0,
        };
      }
      if (section === 'artists' && filteredArtists[0]) {
        const art = filteredArtists[0];
        return {
          videoId: art.id,
          title: art.name,
          artist: art.name,
          thumbnail: art.avatar || art.tracks?.[0]?.thumbnail || '',
          duration: 0,
        };
      }
      return null;
    }, [
      currentTrack,
      section,
      filteredSongs,
      filteredDownloads,
      filteredAlbums,
      filteredPlaylists,
      filteredArtists,
    ]);

    const backdropTint = useMemo(
      () => getTrackAtmosphericTint(backdropTrack, isDark),
      [backdropTrack?.videoId, backdropTrack?.thumbnail, isDark]
    );

    const backdropCoverUri = useMemo(() => {
      if (!backdropTrack?.thumbnail) return '';
      return (
        getUniversalStudioArtwork(
          backdropTrack.thumbnail,
          backdropTrack.title,
          backdropTrack.artist,
          backdropTrack.videoId
        ) || backdropTrack.thumbnail
      );
    }, [backdropTrack]);

    return (
      <View style={[styles.container, { backgroundColor: palette.baseBg }]}>
        {/* ── Fixed Cover-Derived Studio Backdrop across All List Screens ── */}
        <View style={StyleSheet.absoluteFill} pointerEvents="none">
          {backdropCoverUri ? (
            <Image
              source={{ uri: backdropCoverUri }}
              style={[styles.listBackdropArt, { opacity: isDark ? 0.32 : 0.16 }]}
              blurRadius={Platform.OS === 'ios' ? 48 : 32}
              allowDownscaling={false}
              contentFit="cover"
            />
          ) : null}
          <LinearGradient
            colors={[backdropTint.accentGlow, backdropTint.top, palette.baseBg]}
            locations={[0, 0.34, 0.85]}
            start={{ x: 0.25, y: 0 }}
            end={{ x: 0.75, y: 1 }}
            style={[StyleSheet.absoluteFill, { opacity: isDark ? 0.42 : 0.26 }]}
          />
          <LinearGradient
            colors={
              isDark
                ? ['rgba(9, 11, 16, 0.36)', 'rgba(9, 11, 16, 0.72)', 'rgba(9, 11, 16, 0.92)']
                : ['rgba(246, 248, 252, 0.56)', 'rgba(245, 246, 250, 0.84)', 'rgba(245, 246, 250, 0.96)']
            }
            locations={[0, 0.42, 1]}
            style={StyleSheet.absoluteFill}
          />
        </View>
        <LibrarySubHeader
          title={headerTitle}
          subtitle={headerSubtitle}
          isDark={isDark}
          isAr={isAr}
          palette={palette}
          onBack={onBack}
          sortMode={sortMode}
          onCycleSort={onCycleSort}
          showSearchToggle={section !== 'playlists'}
          searchOpen={searchOpen}
          onToggleSearch={() => {
            setSearchOpen((prev) => {
              if (prev) setSearchQuery('');
              return !prev;
            });
          }}
          searchQuery={searchQuery}
          onChangeSearch={setSearchQuery}
          onPrimaryAddPress={section === 'playlists' ? onOpenCreatePlaylist : undefined}
          onPlayAllPress={
            section === 'downloaded' && downloadedTracks.length > 0
              ? onPlayAllDownloads
              : undefined
          }
          showSelectToggle={section === 'downloaded' && downloadedTracks.length > 0}
          isSelectMode={isSelectMode}
          onToggleSelectMode={handleToggleSelectMode}
        />

        {/* Slim Multi-Select Bar on Downloaded Screen */}
        {section === 'downloaded' && isSelectMode && (
          <View
            style={[
              styles.selectActionBar,
              {
                marginHorizontal: horizontalPad,
                backgroundColor: palette.surfaceSubtle,
                borderColor: palette.hairline,
                flexDirection: rowDirection,
              },
            ]}
          >
            <TouchableOpacity activeOpacity={0.72} onPress={handleToggleSelectAll}>
              <Text style={[styles.selectActionLink, { color: palette.accent }]}>
                {isAllSelected
                  ? isAr
                    ? 'إلغاء الكل'
                    : 'Deselect All'
                  : isAr
                    ? 'تحديد الكل'
                    : 'Select All'}
              </Text>
            </TouchableOpacity>

            <Text style={[styles.selectCountLabel, { color: palette.textSecondary }]}>
              {isAr ? `${selectedIds.length} محدد` : `${selectedIds.length} selected`}
            </Text>

            <TouchableOpacity
              activeOpacity={0.75}
              disabled={selectedIds.length === 0}
              onPress={handleBatchDelete}
              style={[
                styles.deleteSelectedPill,
                { opacity: selectedIds.length === 0 ? 0.38 : 1 },
              ]}
            >
              <Ionicons name="trash-outline" size={15} color="#EF4444" />
              <Text style={styles.deleteSelectedTxt}>
                {isAr ? 'حذف' : 'Delete'}
              </Text>
            </TouchableOpacity>
          </View>
        )}

        <RotationMotionContainer>
          {section === 'playlists' && (
            <FlatList
              data={filteredPlaylists}
              keyExtractor={(item) => `pl-${item.id}`}
              showsVerticalScrollIndicator={false}
              scrollEventThrottle={16}
              initialNumToRender={14}
              maxToRenderPerBatch={10}
              windowSize={7}
              onScroll={onDockScroll}
              contentContainerStyle={[
                styles.listContent,
                {
                  paddingHorizontal: horizontalPad,
                  paddingBottom: miniPlayerBottomGap + 24,
                  flexGrow: filteredPlaylists.length === 0 ? 1 : 0,
                },
              ]}
              refreshControl={
                <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={palette.textPrimary} />
              }
              ListEmptyComponent={
                <EmptyStateBlock
                  icon="musical-notes-outline"
                  message={
                    isAr
                      ? 'قوائم التشغيل التي تنشئها أو تحفظها ستظهر هنا.'
                      : 'Playlists you create or add will appear here.'
                  }
                  ctaLabel={isAr ? 'إنشاء قائمة تشغيل' : 'New Playlist'}
                  onPressCta={onOpenCreatePlaylist}
                  palette={palette}
                  writingDirection={writingDirection}
                />
              }
              renderItem={({ item, index }) => {
                const coverUri = item.cover || item.tracks?.[0]?.thumbnail || '';
                const countLabel = isAr
                  ? `${item.tracks.length} أغاني`
                  : `${item.tracks.length} ${item.tracks.length === 1 ? 'song' : 'songs'}`;
                return (
                  <View>
                    <TouchableOpacity
                      activeOpacity={0.72}
                      onPress={() => onOpenPlaylist(item)}
                      style={[styles.collectionRow, { flexDirection: rowDirection }]}
                    >
                      <View style={[styles.squareThumbWrap, { borderColor: palette.hairline }]}>
                        {item.coverSpec ? (
                          <MixEditorialCover
                            spec={item.coverSpec}
                            fallbackUri={coverUri}
                            size={50}
                          />
                        ) : (
                          <CachedArtwork
                            uri={coverUri}
                            title={item.name}
                            artist={item.artist}
                            mediaType="track"
                            recyclingKey={`lib-pl-${item.id}`}
                            style={styles.squareThumb}
                            borderRadius={7}
                            isDark={isDark}
                            fallbackIcon="musical-notes"
                          />
                        )}
                      </View>

                      <View style={styles.rowTextCol}>
                        <Text
                          style={[styles.rowTitle, { color: palette.textPrimary, textAlign, writingDirection }]}
                          numberOfLines={1}
                        >
                          {item.name}
                        </Text>
                        <Text
                          style={[styles.rowSubtitle, { color: palette.textSecondary, textAlign, writingDirection }]}
                          numberOfLines={1}
                        >
                          {countLabel}
                        </Text>
                      </View>

                      <TouchableOpacity
                        onPress={(e) => {
                          e?.stopPropagation?.();
                          onPlaylistMorePress(item);
                        }}
                        hitSlop={{ top: 10, bottom: 10, left: 8, right: 8 }}
                        style={styles.iconBtn}
                      >
                        <Ionicons name="ellipsis-horizontal" size={18} color={palette.textMuted} />
                      </TouchableOpacity>
                      <Ionicons
                        name={isAr ? 'chevron-back' : 'chevron-forward'}
                        size={17}
                        color={palette.textMuted}
                      />
                    </TouchableOpacity>
                    {index < filteredPlaylists.length - 1 && (
                      <View
                        style={[
                          styles.hairline,
                          {
                            backgroundColor: palette.hairline,
                            marginLeft: isAr ? 0 : 66,
                            marginRight: isAr ? 66 : 0,
                          },
                        ]}
                      />
                    )}
                  </View>
                );
              }}
            />
          )}

          {section === 'artists' && (
            <FlatList
              key={`artists-grid-${gridCols}`}
              data={filteredArtists}
              numColumns={gridCols}
              keyExtractor={(item) => `art-${item.id}`}
              showsVerticalScrollIndicator={false}
              scrollEventThrottle={16}
              initialNumToRender={14}
              maxToRenderPerBatch={10}
              windowSize={7}
              onScroll={onDockScroll}
              columnWrapperStyle={
                gridCols === 2 ? { gap: 18, justifyContent: 'space-between' } : undefined
              }
              contentContainerStyle={[
                styles.listContent,
                {
                  paddingHorizontal: horizontalPad,
                  paddingBottom: miniPlayerBottomGap + 24,
                  flexGrow: filteredArtists.length === 0 ? 1 : 0,
                },
              ]}
              refreshControl={
                <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={palette.textPrimary} />
              }
              ListEmptyComponent={
                <EmptyStateBlock
                  icon="mic"
                  message={
                    isAr
                      ? 'أضف موسيقى لأي فنان ليظهر هنا.'
                      : "Add an artist's music and they will appear here."
                  }
                  palette={palette}
                  writingDirection={writingDirection}
                />
              }
              renderItem={({ item, index }) => {
                const avatarUri = getUniversalArtistAvatar(item.avatar, item.name) || item.avatar;
                const subText =
                  item.songCount > 0
                    ? isAr
                      ? `${item.songCount} أغاني`
                      : `${item.songCount} ${item.songCount === 1 ? 'song' : 'songs'}`
                    : isAr
                      ? 'فنان'
                      : 'Artist';
                const showDivider = gridCols === 1 ? index < filteredArtists.length - 1 : true;
                return (
                  <View style={gridCols === 2 ? { flex: 1 } : undefined}>
                    <TouchableOpacity
                      activeOpacity={0.72}
                      onPress={() => {
                        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                        onOpenArtist(item);
                      }}
                      style={[styles.artistRow, { flexDirection: rowDirection }]}
                    >
                      <View
                        style={[
                          styles.artistAvatarWrap,
                          { borderColor: palette.hairline, backgroundColor: palette.surfaceSubtle },
                        ]}
                      >
                        <CachedArtwork
                          uri={avatarUri}
                          recyclingKey={`lib-art-${item.id}`}
                          style={styles.artistAvatar}
                          borderRadius={26}
                          isDark={isDark}
                          fallbackIcon="mic-outline"
                          fallbackIconSize={22}
                        />
                      </View>
                      <View style={styles.rowTextCol}>
                        <Text
                          style={[styles.artistName, { color: palette.textPrimary, textAlign, writingDirection }]}
                          numberOfLines={1}
                        >
                          {item.name}
                        </Text>
                        <Text
                          style={[styles.rowSubtitle, { color: palette.textSecondary, textAlign, writingDirection }]}
                          numberOfLines={1}
                        >
                          {subText}
                        </Text>
                      </View>
                      <Ionicons
                        name={isAr ? 'chevron-back' : 'chevron-forward'}
                        size={17}
                        color={palette.textMuted}
                      />
                    </TouchableOpacity>
                    {showDivider && (
                      <View
                        style={[
                          styles.hairline,
                          {
                            backgroundColor: palette.hairline,
                            marginLeft: isAr ? 0 : 66,
                            marginRight: isAr ? 66 : 0,
                          },
                        ]}
                      />
                    )}
                  </View>
                );
              }}
            />
          )}

          {section === 'albums' && (
            <FlatList
              key={`albums-grid-${gridCols}`}
              data={filteredAlbums}
              numColumns={gridCols}
              keyExtractor={(item) => `alb-${item.id}`}
              showsVerticalScrollIndicator={false}
              scrollEventThrottle={16}
              initialNumToRender={14}
              maxToRenderPerBatch={10}
              windowSize={7}
              onScroll={onDockScroll}
              columnWrapperStyle={
                gridCols === 2 ? { gap: 18, justifyContent: 'space-between' } : undefined
              }
              contentContainerStyle={[
                styles.listContent,
                {
                  paddingHorizontal: horizontalPad,
                  paddingBottom: miniPlayerBottomGap + 24,
                  flexGrow: filteredAlbums.length === 0 ? 1 : 0,
                },
              ]}
              refreshControl={
                <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={palette.textPrimary} />
              }
              ListEmptyComponent={
                <EmptyStateBlock
                  icon="musical-notes"
                  message={
                    isAr
                      ? 'الألبومات التي تضيفها أو تفضلها ستظهر هنا.'
                      : 'Albums from your saved music and collections will appear here.'
                  }
                  palette={palette}
                  writingDirection={writingDirection}
                />
              }
              renderItem={({ item, index }) => {
                const subText = `${item.artist} • ${item.tracks.length} ${
                  isAr ? 'أغاني' : item.tracks.length === 1 ? 'song' : 'songs'
                }`;
                const showDivider = gridCols === 1 ? index < filteredAlbums.length - 1 : true;
                return (
                  <View style={gridCols === 2 ? { flex: 1 } : undefined}>
                    <TouchableOpacity
                      activeOpacity={0.72}
                      onPress={() => {
                        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                        onOpenAlbum(item);
                      }}
                      style={[styles.collectionRow, { flexDirection: rowDirection }]}
                    >
                      <Text style={[styles.orderNum, { color: palette.textMuted }]}>
                        {index + 1}
                      </Text>

                      <View style={[styles.squareThumbWrap, { borderColor: palette.hairline }]}>
                        <CachedArtwork
                          source={getUniversalStudioArtworkSource(item.cover, item.title, item.artist)}
                          uri={item.cover}
                          title={item.title}
                          artist={item.artist}
                          mediaType="album"
                          recyclingKey={`lib-alb-${item.id}`}
                          style={styles.squareThumb}
                          borderRadius={7}
                          isDark={isDark}
                          fallbackIcon="albums-outline"
                        />
                      </View>

                      <View style={styles.rowTextCol}>
                        <Text
                          style={[styles.rowTitle, { color: palette.textPrimary, textAlign, writingDirection }]}
                          numberOfLines={1}
                        >
                          {item.title}
                        </Text>
                        <Text
                          style={[styles.rowSubtitle, { color: palette.textSecondary, textAlign, writingDirection }]}
                          numberOfLines={1}
                        >
                          {subText}
                        </Text>
                      </View>

                      <Ionicons
                        name={isAr ? 'chevron-back' : 'chevron-forward'}
                        size={17}
                        color={palette.textMuted}
                      />
                    </TouchableOpacity>
                    {showDivider && (
                      <View
                        style={[
                          styles.hairline,
                          {
                            backgroundColor: palette.hairline,
                            marginLeft: isAr ? 0 : 94,
                            marginRight: isAr ? 94 : 0,
                          },
                        ]}
                      />
                    )}
                  </View>
                );
              }}
            />
          )}

          {section === 'songs' && (
            <FlatList
              data={filteredSongs}
              keyExtractor={(item, idx) => `lib-song-${item.videoId}-${idx}`}
              showsVerticalScrollIndicator={false}
              scrollEventThrottle={16}
              initialNumToRender={14}
              maxToRenderPerBatch={10}
              windowSize={7}
              onScroll={onDockScroll}
              contentContainerStyle={[
                styles.listContent,
                {
                  paddingHorizontal: horizontalPad,
                  paddingBottom: miniPlayerBottomGap + 24,
                  flexGrow: filteredSongs.length === 0 ? 1 : 0,
                },
              ]}
              refreshControl={
                <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={palette.textPrimary} />
              }
              ListHeaderComponent={
                filteredSongs.length > 0 ? (
                  <View style={[styles.quickPlayRow, { flexDirection: rowDirection }]}>
                    <TouchableOpacity
                      activeOpacity={0.78}
                      onPress={() => onPlayAllSongs(filteredSongs, false)}
                      style={[
                        styles.quickPlayBtn,
                        { backgroundColor: palette.surfaceSubtle, flexDirection: rowDirection },
                      ]}
                    >
                      <Ionicons name="play" size={16} color={palette.accent} />
                      <Text style={[styles.quickPlayTxt, { color: palette.accent }]}>
                        {isAr ? 'تشغيل' : 'Play'}
                      </Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                      activeOpacity={0.78}
                      onPress={() => onPlayAllSongs(filteredSongs, true)}
                      style={[
                        styles.quickPlayBtn,
                        { backgroundColor: palette.surfaceSubtle, flexDirection: rowDirection },
                      ]}
                    >
                      <Ionicons name="shuffle" size={16} color={palette.accent} />
                      <Text style={[styles.quickPlayTxt, { color: palette.accent }]}>
                        {isAr ? 'عشوائي' : 'Shuffle'}
                      </Text>
                    </TouchableOpacity>
                  </View>
                ) : undefined
              }
              ListEmptyComponent={
                <EmptyStateBlock
                  icon="musical-note"
                  message={
                    isAr
                      ? 'الأغاني التي تعجبك أو تضيفها إلى مكتبتك ستظهر هنا.'
                      : 'Songs you like or add to your library will appear here.'
                  }
                  palette={palette}
                  writingDirection={writingDirection}
                />
              }
              renderItem={({ item, index }) => (
                <LibraryTrackRow
                  title={item.title}
                  subtitle={item.artist}
                  artworkUri={item.thumbnail}
                  videoId={item.videoId}
                  isCurrent={currentTrack?.videoId === item.videoId}
                  isPlaying={isPlaying}
                  isAr={isAr}
                  isDark={isDark}
                  palette={palette}
                  showDivider={index < filteredSongs.length - 1}
                  onPress={() => onPlaySong(item, index, filteredSongs)}
                  onMorePress={() => onSongMorePress(item)}
                />
              )}
            />
          )}

          {section === 'downloaded' && (
            <FlatList
              data={filteredDownloads}
              keyExtractor={(item) => `dl-${item.videoId}`}
              extraData={isSelectMode ? selectedIds : undefined}
              showsVerticalScrollIndicator={false}
              scrollEventThrottle={16}
              initialNumToRender={14}
              maxToRenderPerBatch={10}
              windowSize={7}
              onScroll={onDockScroll}
              contentContainerStyle={[
                styles.listContent,
                {
                  paddingHorizontal: horizontalPad,
                  paddingBottom: miniPlayerBottomGap + 24,
                  flexGrow:
                    filteredDownloads.length === 0 &&
                    filteredCloudDownloads.length === 0 &&
                    !hasInFlightDownloads
                      ? 1
                      : 0,
                },
              ]}
              refreshControl={
                <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={palette.textPrimary} />
              }
              ListHeaderComponent={
                <ActiveDownloadsQueue isDark={isDark} isAr={isAr} palette={palette} />
              }
              ListEmptyComponent={
                filteredCloudDownloads.length === 0 && !hasInFlightDownloads ? (
                  <EmptyStateBlock
                    icon="arrow-down-circle-outline"
                    title={isAr ? 'لا توجد مقاطع محمّلة' : 'No Downloaded Music'}
                    message={
                      isAr
                        ? 'قم بتحميل أغانيك المفضلة للاستماع إليها بدون اتصال.'
                        : 'Music you download for offline listening will appear here.'
                    }
                    palette={palette}
                    writingDirection={writingDirection}
                  />
                ) : undefined
              }
              renderItem={({ item, index }) => {
                const isCurrent = currentTrack?.videoId === item.videoId;
                const itemMode = resolveDownloadedMediaMode(item);
                const modeLabel =
                  itemMode === 'full'
                    ? isAr
                      ? 'موسيقى + فيديو'
                      : 'Audio + Video'
                    : itemMode === 'video'
                      ? isAr
                        ? 'فيديو'
                        : 'Video'
                      : isAr
                        ? 'صوت'
                        : 'Audio';
                const subtitleLine = `${item.artist} • ${modeLabel} • ${item.fileSizeMB}`;

                return (
                  <LibraryTrackRow
                    title={item.title}
                    subtitle={subtitleLine}
                    artworkUri={item.artworkLocalUri || item.thumbnail}
                    videoId={item.videoId}
                    isCurrent={isCurrent}
                    isPlaying={isPlaying}
                    selectable={isSelectMode}
                    selected={selectedSet.has(item.videoId)}
                    isAr={isAr}
                    isDark={isDark}
                    palette={palette}
                    showDivider={index < filteredDownloads.length - 1}
                    trailingAccessory={
                      <DownloadedTrailingBadge videoId={item.videoId} palette={palette} />
                    }
                    onPress={() => {
                      if (isSelectMode) {
                        toggleSelectId(item.videoId);
                      } else {
                        onPlayDownload(item, index, filteredDownloads);
                      }
                    }}
                    onMorePress={() => onManageDownload(item)}
                  />
                );
              }}
              ListFooterComponent={
                filteredCloudDownloads.length > 0 ? (
                  <View style={styles.cloudFooterWrap}>
                    <View style={[styles.cloudHeaderRow, { flexDirection: rowDirection }]}>
                      <Text
                        style={[
                          styles.cloudSectionTitle,
                          { color: palette.textSecondary, writingDirection },
                        ]}
                      >
                        {isAr ? 'متوفر على حسابك لإعادة التحميل' : 'Available on Your Account'}
                      </Text>
                      <TouchableOpacity onPress={onRedownloadAllCloud} activeOpacity={0.75}>
                        <Text style={[styles.cloudAllBtn, { color: palette.accent }]}>
                          {isAr ? 'تحميل الكل' : 'Download All'}
                        </Text>
                      </TouchableOpacity>
                    </View>

                    {filteredCloudDownloads.map((item, idx) => (
                      <LibraryTrackRow
                        key={`cloud-${item.videoId}`}
                        title={item.title}
                        subtitle={item.artist}
                        artworkUri={item.thumbnail}
                        videoId={item.videoId}
                        isAr={isAr}
                        isDark={isDark}
                        palette={palette}
                        showDivider={idx < filteredCloudDownloads.length - 1}
                        trailingAccessory={
                          <CloudItemTrailing
                            item={item}
                            palette={palette}
                            onRedownload={onRedownloadCatalogItem}
                            onRemove={onRemoveFromCloudCatalog}
                          />
                        }
                        onPress={() => onRedownloadCatalogItem(item)}
                      />
                    ))}
                  </View>
                ) : undefined
              }
            />
          )}
        </RotationMotionContainer>
      </View>
    );
  }
);

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  listBackdropArt: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: '62%',
    transform: [{ scale: 1.3 }],
  },
  listContent: {
    paddingTop: 6,
  },
  selectActionBar: {
    marginTop: 6,
    marginBottom: 4,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  selectActionLink: {
    fontSize: 14,
    fontWeight: '700',
  },
  selectCountLabel: {
    fontSize: 13,
    fontWeight: '600',
  },
  deleteSelectedPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 12,
    backgroundColor: 'rgba(239, 68, 68, 0.12)',
  },
  deleteSelectedTxt: {
    color: '#EF4444',
    fontSize: 13.5,
    fontWeight: '700',
  },
  queueWrap: {
    marginBottom: 14,
  },
  queueSectionTitle: {
    fontSize: 13,
    fontWeight: '700',
    marginBottom: 6,
    letterSpacing: 0.1,
  },
  queueRow: {
    minHeight: 62,
    paddingVertical: 8,
    alignItems: 'center',
    gap: 12,
  },
  thumbWrapSmall: {
    width: 48,
    height: 48,
    borderRadius: 8,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  thumbSmall: {
    width: 48,
    height: 48,
  },
  queueMetaCol: {
    flex: 1,
    justifyContent: 'center',
    gap: 3,
  },
  queueSub: {
    fontSize: 12.5,
    fontWeight: '600',
  },
  progressTrack: {
    height: 2.5,
    borderRadius: 2,
    overflow: 'hidden',
    marginTop: 2,
  },
  progressFill: {
    height: '100%',
    borderRadius: 2,
  },
  queueActionBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  collectionRow: {
    minHeight: 66,
    paddingVertical: 8,
    alignItems: 'center',
    gap: 12,
  },
  artistRow: {
    minHeight: 68,
    paddingVertical: 9,
    alignItems: 'center',
    gap: 14,
  },
  orderNum: {
    width: 22,
    fontSize: 13.5,
    fontWeight: '600',
    textAlign: 'center',
  },
  squareThumbWrap: {
    width: 50,
    height: 50,
    borderRadius: 7,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  squareThumb: {
    width: 50,
    height: 50,
  },
  centerBox: {
    justifyContent: 'center',
    alignItems: 'center',
  },
  artistAvatarWrap: {
    width: 52,
    height: 52,
    borderRadius: 26,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  artistAvatar: {
    width: 52,
    height: 52,
  },
  rowTextCol: {
    flex: 1,
    justifyContent: 'center',
    gap: 2,
  },
  artistName: {
    fontSize: 17,
    fontWeight: '600',
    letterSpacing: -0.25,
  },
  rowTitle: {
    fontSize: 16,
    fontWeight: '600',
    letterSpacing: -0.2,
  },
  rowSubtitle: {
    fontSize: 13,
    fontWeight: '400',
  },
  iconBtn: {
    padding: 6,
  },
  hairline: {
    height: StyleSheet.hairlineWidth,
  },
  quickPlayRow: {
    gap: 10,
    marginTop: 4,
    marginBottom: 10,
  },
  quickPlayBtn: {
    flex: 1,
    height: 40,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  quickPlayTxt: {
    fontSize: 15,
    fontWeight: '600',
  },
  emptyWrap: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 36,
    paddingBottom: 60,
    gap: 10,
  },
  emptyTitle: {
    fontSize: 17,
    fontWeight: '700',
    textAlign: 'center',
  },
  emptyMessage: {
    fontSize: 15.5,
    lineHeight: 22,
    fontWeight: '400',
    textAlign: 'center',
  },
  emptyCtaBtn: {
    marginTop: 8,
    paddingHorizontal: 20,
    paddingVertical: 10,
    borderRadius: 20,
  },
  emptyCtaText: {
    color: '#FFFFFF',
    fontSize: 14.5,
    fontWeight: '700',
  },
  cloudFooterWrap: {
    marginTop: 24,
  },
  cloudHeaderRow: {
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  cloudSectionTitle: {
    fontSize: 14,
    fontWeight: '700',
  },
  cloudAllBtn: {
    fontSize: 14,
    fontWeight: '700',
  },
});

export default LibrarySectionScreen;

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  FlatList,
  NativeScrollEvent,
  NativeSyntheticEvent,
  RefreshControl,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import Animated, {
  useAnimatedScrollHandler,
  useSharedValue,
} from 'react-native-reanimated';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { RotationMotionContainer } from '../../../components/RotationMotionContainer';
import { CircularDownloadProgress } from '../../../components/CircularDownloadProgress';
import { CachedArtwork } from '../../music/components/CachedArtwork';
import { useDynamicOrientationMotion } from '../../../hooks/useDynamicOrientationMotion';
import { useMiniPlayerBottomGap } from '../../../hooks/useMiniPlayerBottomGap';
import { useDockScrollTracker } from '../../../utils/scrollDockTracker';
import {
  getUniversalArtistAvatar,
  getUniversalStudioArtworkSource,
} from '../../../utils/artworkHelper';
import {
  DownloadedTrack,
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
import { CompactQueuePill } from '../../downloads/components/CompactQueuePill';
import {
  DOWNLOAD_TAB_ORDER,
  DownloadedLiquidGlassBar,
} from '../../downloads/components/DownloadedLiquidGlassBar';
import { DownloadedVideoPlayerModal } from '../../downloads/components/DownloadedVideoPlayerModal';
import { DownloadedVideoRow } from '../../downloads/components/DownloadedVideoRow';
import { getPlatformMeta } from '../../downloads/core/platformMetadata';
import {
  inferSourcePlatform,
  isAppMusicTrack,
  isDownloadedAudioTrack,
  isDownloadedVideoItem,
  isImportedAudioTrack,
} from '../../downloads/core/sourceMetadataStore';
import type { DownloadSegmentTab } from '../../downloads/types/universalDownload.types';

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
  onPlayAllDownloads: (list?: DownloadedTrack[], shuffle?: boolean) => void;
  onManageDownload: (item: DownloadedTrack) => void;
  onDeleteDownloadsBatch: (videoIds: string[]) => Promise<number>;
  onRedownloadCatalogItem: (item: DownloadedCatalogItem) => void;
  onRedownloadAllCloud: () => void;
  onRemoveFromCloudCatalog: (videoId: string) => void;
  onOpenLinkDownloader?: () => void;
  onOpenQueueManager?: () => void;
  requestedDownloadTab?: { tab: DownloadSegmentTab; nonce: number } | null;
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
 * Seamless Apple Liquid Glass Atmospheric Canvas for ALL Library Sub-Screens
 * (Playlists, Artists, Albums, Songs, Downloaded):
 * - Eliminates stretched/blurred cover-art cutoff seams
 * - Calibrated for pure OLED Dark Mode & crisp Alabaster Light Mode
 */
const LibraryLiquidCanvas: React.FC<{
  isDark: boolean;
  section: LibrarySectionRoute;
}> = React.memo(({ isDark, section }) => {
  const darkTint =
    section === 'downloaded'
      ? 'rgba(56, 189, 248, 0.085)'
      : section === 'playlists'
        ? 'rgba(99, 102, 241, 0.075)'
        : section === 'albums'
          ? 'rgba(14, 165, 233, 0.075)'
          : section === 'artists'
            ? 'rgba(139, 92, 246, 0.070)'
            : 'rgba(56, 189, 248, 0.065)';

  const lightTint =
    section === 'downloaded'
      ? 'rgba(14, 165, 233, 0.075)'
      : section === 'playlists'
        ? 'rgba(99, 102, 241, 0.065)'
        : section === 'albums'
          ? 'rgba(14, 165, 233, 0.065)'
          : section === 'artists'
            ? 'rgba(139, 92, 246, 0.060)'
            : 'rgba(56, 189, 248, 0.055)';

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      {/* Seamless base canvas */}
      <LinearGradient
        colors={
          isDark
            ? ['#090C13', '#07090F', '#06080D']
            : ['#F4F7FB', '#F9FBFE', '#FFFFFF']
        }
        locations={[0, 0.42, 1]}
        style={StyleSheet.absoluteFill}
      />

      {/* Soft top Liquid Glass ambient sheen (fades seamlessly with zero seam) */}
      <LinearGradient
        colors={
          isDark
            ? [darkTint, 'rgba(255, 255, 255, 0.02)', 'rgba(7, 9, 15, 0)']
            : [lightTint, 'rgba(255, 255, 255, 0.30)', 'rgba(255, 255, 255, 0)']
        }
        locations={[0, 0.22, 0.52]}
        start={{ x: 0.2, y: 0 }}
        end={{ x: 0.8, y: 1 }}
        style={StyleSheet.absoluteFill}
      />
    </View>
  );
});

/**
 * Clean Apple Music Liquid Glass Library Section Views:
 * Playlists, Artists, Albums, Songs, and Downloaded (3-Tab Liquid Glass Bar + Compact Queue Pill).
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
    onOpenLinkDownloader,
    onOpenQueueManager,
    requestedDownloadTab,
  }) => {
    const { width: screenWidth, isLandscape, safeInsets } = useDynamicOrientationMotion();
    const miniPlayerBottomGap = useMiniPlayerBottomGap();
    const { onScroll: onDockScroll } = useDockScrollTracker();

    const [searchOpen, setSearchOpen] = useState(false);
    const [searchQuery, setSearchQuery] = useState('');
    const [isSelectMode, setIsSelectMode] = useState(false);
    const [selectedIds, setSelectedIds] = useState<string[]>([]);
    const [downloadTab, setDownloadTab] = useState<DownloadSegmentTab>('app_music');
    const [activeVideoPreview, setActiveVideoPreview] = useState<DownloadedTrack | null>(null);

    const pageWidth = Math.max(320, screenWidth);
    const pagerRef = useRef<any>(null);
    const pagerProgressSV = useSharedValue(0);
    const pageWidthSV = useSharedValue(pageWidth);
    const downloadTabRef = useRef<DownloadSegmentTab>(downloadTab);
    downloadTabRef.current = downloadTab;

    useEffect(() => {
      pageWidthSV.value = pageWidth;
      if (section === 'downloaded') {
        const idx = Math.max(0, DOWNLOAD_TAB_ORDER.indexOf(downloadTabRef.current));
        pagerProgressSV.value = idx;
        pagerRef.current?.scrollTo?.({ x: idx * pageWidth, animated: false });
      }
    }, [pageWidth, pageWidthSV, section, pagerProgressSV]);

    const handleSelectDownloadTab = useCallback(
      (nextTab: DownloadSegmentTab) => {
        const idx = Math.max(0, DOWNLOAD_TAB_ORDER.indexOf(nextTab));
        setIsSelectMode(false);
        setSelectedIds([]);
        setDownloadTab(nextTab);
        pagerRef.current?.scrollTo?.({ x: idx * pageWidth, animated: true });
      },
      [pageWidth]
    );

    const handlePagerScroll = useAnimatedScrollHandler({
      onScroll: (event: any) => {
        const w = Math.max(1, pageWidthSV.value);
        const raw = event.contentOffset.x / w;
        pagerProgressSV.value = Math.max(0, Math.min(DOWNLOAD_TAB_ORDER.length - 1, raw));
      },
    });

    const handlePagerMomentumEnd = useCallback(
      (e: NativeSyntheticEvent<NativeScrollEvent>) => {
        const w = Math.max(1, pageWidth);
        const idx = Math.max(
          0,
          Math.min(DOWNLOAD_TAB_ORDER.length - 1, Math.round(e.nativeEvent.contentOffset.x / w))
        );
        const nextTab = DOWNLOAD_TAB_ORDER[idx];
        if (nextTab && nextTab !== downloadTab) {
          Haptics.selectionAsync().catch(() => {});
          setIsSelectMode(false);
          setSelectedIds([]);
          setDownloadTab(nextTab);
        }
      },
      [pageWidth, downloadTab]
    );

    // Sync target segment tab when a download completes from Link Hub
    useEffect(() => {
      if (requestedDownloadTab?.tab) {
        handleSelectDownloadTab(requestedDownloadTab.tab);
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [requestedDownloadTab?.nonce]);

    // Reset transient select/search UI when changing sections
    useEffect(() => {
      setIsSelectMode(false);
      setSelectedIds([]);
      setSearchOpen(false);
      setSearchQuery('');
      setActiveVideoPreview(null);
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

    // Clean 3-tab separation inside Downloaded:
    // 1) App Music (native A7 Music downloads)
    // 2) Imported (Spotify, Apple Music & external link audio)
    // 3) Videos (TikTok, Instagram, Facebook, X, Pinterest, YouTube videos)
    const appMusicTracks = useMemo(
      () => filteredDownloads.filter(isAppMusicTrack),
      [filteredDownloads]
    );

    const importedAudioTracks = useMemo(
      () => filteredDownloads.filter(isImportedAudioTrack),
      [filteredDownloads]
    );

    const downloadedVideoItems = useMemo(
      () => filteredDownloads.filter(isDownloadedVideoItem),
      [filteredDownloads]
    );

    const activeSegmentDownloads = useMemo(() => {
      if (downloadTab === 'videos') return downloadedVideoItems;
      if (downloadTab === 'imported') return importedAudioTracks;
      return appMusicTracks;
    }, [downloadTab, appMusicTracks, importedAudioTracks, downloadedVideoItems]);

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
      activeSegmentDownloads.length > 0 &&
      activeSegmentDownloads.every((d) => selectedSet.has(d.videoId));

    const toggleSelectId = useCallback((videoId: string) => {
      Haptics.selectionAsync().catch(() => { });
      setSelectedIds((prev) =>
        prev.includes(videoId) ? prev.filter((id) => id !== videoId) : [...prev, videoId]
      );
    }, []);

    const handleToggleSelectAll = useCallback(() => {
      Haptics.selectionAsync().catch(() => { });
      if (isAllSelected) {
        setSelectedIds([]);
      } else {
        setSelectedIds(activeSegmentDownloads.map((d) => d.videoId));
      }
    }, [isAllSelected, activeSegmentDownloads]);

    const handleBatchDelete = useCallback(() => {
      if (selectedIds.length === 0) return;
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => { });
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
                Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => { });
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

    const downloadedFooterSummary = useMemo(() => {
      if (section !== 'downloaded' || downloadedTracks.length === 0) return null;
      const audioCount = downloadedTracks.filter(isDownloadedAudioTrack).length;
      const videoCount = downloadedTracks.filter(isDownloadedVideoItem).length;
      const totalBytes = downloadedTracks.reduce((acc, d) => acc + (d.fileSizeBytes || 0), 0);
      const formattedSize =
        totalBytes >= 1024 * 1024 * 1024
          ? `${(totalBytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
          : totalBytes > 0
            ? `${(totalBytes / (1024 * 1024)).toFixed(1)} MB`
            : totalStorageMB;

      const parts: string[] = [];
      if (audioCount > 0) {
        parts.push(
          isAr ? `${audioCount} موسيقى` : `${audioCount} Music`
        );
      }
      if (videoCount > 0) {
        parts.push(
          isAr
            ? `${videoCount} فيديو`
            : `${videoCount} ${videoCount === 1 ? 'Video' : 'Videos'}`
        );
      }
      if (formattedSize) parts.push(formattedSize);
      return parts.join(' • ');
    }, [section, downloadedTracks, totalStorageMB, isAr]);

    const gridCols = isLandscape && (section === 'artists' || section === 'albums') ? 2 : 1;

    return (
      <View style={[styles.container, { backgroundColor: palette.baseBg }]}>
        {/* Seamless Apple Liquid Glass Atmospheric Canvas (Dark & Light calibrated) */}
        <LibraryLiquidCanvas isDark={isDark} section={section} />

        <LibrarySubHeader
          title={headerTitle}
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
          onPrimaryAddPress={
            section === 'downloaded'
              ? onOpenLinkDownloader
              : section === 'playlists'
                ? onOpenCreatePlaylist
                : undefined
          }
          primaryAddIcon="add"
          primaryAddTint={section === 'downloaded' ? palette.accent : undefined}
          showSelectToggle={section === 'downloaded' && activeSegmentDownloads.length > 0}
          isSelectMode={isSelectMode}
          onToggleSelectMode={handleToggleSelectMode}
          hideLargeTitle={section === 'downloaded'}
          compactMenuMode={section === 'downloaded'}
          centerComponent={
            section === 'downloaded' ? (
              <DownloadedLiquidGlassBar
                inlineInHeader
                activeTab={downloadTab}
                onChangeTab={handleSelectDownloadTab}
                scrollProgressSV={pagerProgressSV}
                isDark={isDark}
                isAr={isAr}
                isLandscape={isLandscape}
              />
            ) : undefined
          }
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
              activeOpacity={selectedIds.length > 0 ? 0.72 : 1}
              disabled={selectedIds.length === 0}
              onPress={handleBatchDelete}
              style={[
                styles.deleteSelectedPill,
                { opacity: selectedIds.length > 0 ? 1 : 0.4 },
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
              keyExtractor={(item, idx) => `pl-${item.id}-${idx}`}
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
                      ? 'قوائم التشغيل التي تنشئها أو تستوردها ستظهر هنا.'
                      : 'Playlists you create or import will appear here.'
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
              keyExtractor={(item, idx) => `art-${item.id}-${idx}`}
              showsVerticalScrollIndicator={false}
              scrollEventThrottle={16}
              initialNumToRender={10}
              maxToRenderPerBatch={8}
              windowSize={5}
              removeClippedSubviews={true}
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
                        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => { });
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
              keyExtractor={(item, idx) => `alb-${item.id}-${idx}`}
              showsVerticalScrollIndicator={false}
              scrollEventThrottle={16}
              initialNumToRender={10}
              maxToRenderPerBatch={8}
              windowSize={5}
              removeClippedSubviews={true}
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
                      ? 'الألبومات التي تضيفها أو تحملها ستظهر هنا.'
                      : 'Albums from your saved music and downloads will appear here.'
                  }
                  palette={palette}
                  writingDirection={writingDirection}
                />
              }
              renderItem={({ item, index }) => {
                const subText = `${item.artist} • ${item.tracks.length} ${isAr ? 'أغاني' : item.tracks.length === 1 ? 'song' : 'songs'
                  }`;
                const showDivider = gridCols === 1 ? index < filteredAlbums.length - 1 : true;
                return (
                  <View style={gridCols === 2 ? { flex: 1 } : undefined}>
                    <TouchableOpacity
                      activeOpacity={0.72}
                      onPress={() => {
                        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => { });
                        onOpenAlbum(item);
                      }}
                      style={[styles.collectionRow, { flexDirection: rowDirection }]}
                    >
                      <Text style={[styles.orderNum, { color: palette.textMuted }]}>
                        {index + 1}
                      </Text>

                      <View style={[styles.squareThumbWrap, { borderColor: palette.hairline }]}>
                        <CachedArtwork
                          source={getUniversalStudioArtworkSource(item.cover, item.title, item.artist, undefined, { targetSize: 256 })}
                          uri={item.cover}
                          title={item.title}
                          artist={item.artist}
                          mediaType="album"
                          recyclingKey={`lib-alb-${item.id}`}
                          style={styles.squareThumb}
                          borderRadius={7}
                          isDark={isDark}
                          allowDownscaling={true}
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
              initialNumToRender={10}
              maxToRenderPerBatch={8}
              windowSize={5}
              removeClippedSubviews={true}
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
            <View style={styles.downloadedPagerRoot}>
              {/* Isolated 250ms-throttled Compact Queue Pill shared cleanly above all 3 Downloaded tabs */}
              <View style={{ paddingHorizontal: horizontalPad }}>
                <CompactQueuePill
                  isDark={isDark}
                  isAr={isAr}
                  palette={palette}
                  onOpenQueueManager={() => onOpenQueueManager?.()}
                />
              </View>

              {/* Silky 3-Page Horizontal Swipeable Pager (Music | Import | Video) synced 2-way with top bar */}
              <Animated.ScrollView
                ref={pagerRef}
                horizontal
                pagingEnabled
                directionalLockEnabled
                bounces={false}
                showsHorizontalScrollIndicator={false}
                keyboardDismissMode="on-drag"
                keyboardShouldPersistTaps="handled"
                scrollEventThrottle={16}
                onScroll={handlePagerScroll}
                onMomentumScrollEnd={handlePagerMomentumEnd}
                style={styles.downloadedPagerScroll}
              >
                {DOWNLOAD_TAB_ORDER.map((tabKey) => {
                  const pageItems =
                    tabKey === 'videos'
                      ? downloadedVideoItems
                      : tabKey === 'imported'
                        ? importedAudioTracks
                        : appMusicTracks;
                  const isVideoPage = tabKey === 'videos';
                  const isMusicPage = tabKey === 'app_music';
                  const isActivePage = downloadTab === tabKey;

                  return (
                    <View key={tabKey} style={[styles.downloadedPage, { width: pageWidth }]}>
                      <FlatList
                        data={pageItems}
                        keyExtractor={(item, idx) => `dl-${tabKey}-${item.videoId}-${idx}`}
                        extraData={
                          isSelectMode && isActivePage
                            ? `${tabKey}-${selectedIds.join(',')}`
                            : `${tabKey}-${currentTrack?.videoId || ''}-${isPlaying ? 1 : 0}`
                        }
                        showsVerticalScrollIndicator={false}
                        directionalLockEnabled
                        nestedScrollEnabled
                        keyboardDismissMode="on-drag"
                        keyboardShouldPersistTaps="handled"
                        scrollEventThrottle={16}
                        initialNumToRender={10}
                        maxToRenderPerBatch={8}
                        windowSize={5}
                        removeClippedSubviews={true}
                        onScroll={onDockScroll}
                        contentContainerStyle={[
                          styles.listContent,
                          {
                            paddingHorizontal: horizontalPad,
                            paddingBottom: miniPlayerBottomGap + 24,
                            flexGrow: pageItems.length === 0 ? 1 : 0,
                          },
                        ]}
                        refreshControl={
                          <RefreshControl
                            refreshing={refreshing}
                            onRefresh={onRefresh}
                            tintColor={palette.textPrimary}
                          />
                        }
                        ListHeaderComponent={
                          !isVideoPage && pageItems.length > 0 && !(isSelectMode && isActivePage) ? (
                            <View style={[styles.quickPlayRow, { flexDirection: rowDirection }]}>
                              <TouchableOpacity
                                activeOpacity={0.78}
                                onPress={() => onPlayAllDownloads(pageItems, false)}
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
                                onPress={() => onPlayAllDownloads(pageItems, true)}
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
                          !isMusicPage || filteredCloudDownloads.length === 0 ? (
                            <View style={styles.compactEmptyWrap}>
                              <Ionicons
                                name={
                                  isVideoPage
                                    ? 'videocam-outline'
                                    : tabKey === 'imported'
                                      ? 'cloud-download-outline'
                                      : 'musical-notes-outline'
                                }
                                size={40}
                                color={palette.textMuted}
                              />
                              <Text
                                style={[
                                  styles.emptyTitle,
                                  { color: palette.textPrimary, writingDirection },
                                ]}
                              >
                                {isMusicPage
                                  ? isAr
                                    ? 'لا توجد أغاني محمّلة من التطبيق'
                                    : 'No App Music Downloaded'
                                  : tabKey === 'imported'
                                    ? isAr
                                      ? 'لا توجد موسيقى مستوردة'
                                      : 'No Imported Music'
                                    : isAr
                                      ? 'لا توجد فيديوهات محمّلة'
                                      : 'No Downloaded Videos'}
                              </Text>
                              <Text
                                style={[
                                  styles.emptyMessage,
                                  { color: palette.textMuted, writingDirection },
                                ]}
                              >
                                {isMusicPage
                                  ? isAr
                                    ? 'الأغاني التي تحمّلها من داخل A7 Music ستظهر هنا للاستماع أوفلاين.'
                                    : 'Songs you download inside A7 Music appear here for offline playback.'
                                  : tabKey === 'imported'
                                    ? isAr
                                      ? 'اضغط زر (⋯) في الأعلى لاستيراد أغنية أو ألبوم أو قائمة من Spotify أو Apple Music.'
                                      : 'Tap (⋯) in the top bar to import songs, albums, or playlists from Spotify or Apple Music.'
                                    : isAr
                                      ? 'اضغط زر (⋯) في الأعلى لتحميل فيديوهات من Instagram أو Facebook أو Snapchat أو TikTok أو X أو Pinterest.'
                                      : 'Tap (⋯) in the top bar to save videos from Instagram, Facebook, Snapchat, TikTok, X, or Pinterest.'}
                              </Text>
                              {!isMusicPage && onOpenLinkDownloader && (
                                <TouchableOpacity
                                  activeOpacity={0.82}
                                  onPress={onOpenLinkDownloader}
                                  style={[styles.emptyCtaBtn, { backgroundColor: palette.accent }]}
                                >
                                  <Text style={styles.emptyCtaText}>
                                    {isAr ? 'استيراد عبر رابط' : 'Import from Link'}
                                  </Text>
                                </TouchableOpacity>
                              )}
                            </View>
                          ) : undefined
                        }
                        renderItem={({ item, index }) => {
                          if (isVideoPage) {
                            return (
                              <DownloadedVideoRow
                                item={item}
                                isDark={isDark}
                                isAr={isAr}
                                palette={palette}
                                selectable={isSelectMode && isActivePage}
                                selected={selectedSet.has(item.videoId)}
                                showDivider={index < pageItems.length - 1}
                                onPress={() => {
                                  if (isSelectMode && isActivePage) {
                                    toggleSelectId(item.videoId);
                                  } else {
                                    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                                    setActiveVideoPreview(item);
                                  }
                                }}
                                onMorePress={() => onManageDownload(item)}
                              />
                            );
                          }

                          const isCurrent = currentTrack?.videoId === item.videoId;
                          const platMeta = getPlatformMeta(item.sourcePlatform || inferSourcePlatform(item));
                          const sourceBadge =
                            platMeta && platMeta.id !== 'youtube'
                              ? isAr
                                ? platMeta.nameAr
                                : platMeta.name
                              : item.bitrateLabel || (isAr ? 'صوت خام' : 'Raw Audio');
                          const subtitleLine = `${item.artist} • ${sourceBadge} • ${item.fileSizeMB}`;

                          return (
                            <LibraryTrackRow
                              title={item.title}
                              subtitle={subtitleLine}
                              artworkUri={item.artworkLocalUri || item.thumbnail}
                              videoId={item.videoId}
                              isCurrent={isCurrent}
                              isPlaying={isPlaying}
                              selectable={isSelectMode && isActivePage}
                              selected={selectedSet.has(item.videoId)}
                              isAr={isAr}
                              isDark={isDark}
                              palette={palette}
                              showDivider={index < pageItems.length - 1}
                              trailingAccessory={
                                <DownloadedTrailingBadge videoId={item.videoId} palette={palette} />
                              }
                              onPress={() => {
                                if (isSelectMode && isActivePage) {
                                  toggleSelectId(item.videoId);
                                } else {
                                  onPlayDownload(item, index, pageItems);
                                }
                              }}
                              onMorePress={() => onManageDownload(item)}
                            />
                          );
                        }}
                        ListFooterComponent={
                          <View>
                            {isMusicPage && filteredCloudDownloads.length > 0 && (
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
                                    key={`cloud-${item.videoId}-${idx}`}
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
                            )}

                            {/* Minimal Apple Photos / Files-style bottom storage & count summary */}
                            {Boolean(downloadedFooterSummary) && (
                              <View
                                style={[
                                  styles.storageFooterWrap,
                                  { borderTopColor: palette.hairline },
                                ]}
                              >
                                <Text
                                  style={[
                                    styles.storageFooterTxt,
                                    { color: palette.textMuted, writingDirection },
                                  ]}
                                  numberOfLines={1}
                                >
                                  {downloadedFooterSummary}
                                </Text>
                              </View>
                            )}
                          </View>
                        }
                      />
                    </View>
                  );
                })}
              </Animated.ScrollView>
            </View>
          )}
        </RotationMotionContainer>

        {/* Isolated Fullscreen Offline Video Player (never disturbs Music Audio queue) */}
        <DownloadedVideoPlayerModal
          item={activeVideoPreview}
          videos={downloadedVideoItems}
          onSelectVideo={(nextVideo) => setActiveVideoPreview(nextVideo)}
          isAr={isAr}
          onClose={() => setActiveVideoPreview(null)}
        />
      </View>
    );
  }
);

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  downloadedPagerRoot: {
    flex: 1,
  },
  downloadedPagerScroll: {
    flex: 1,
    direction: 'ltr',
  },
  downloadedPage: {
    flex: 1,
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
    marginTop: 2,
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
  compactEmptyWrap: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 28,
    paddingVertical: 32,
    gap: 8,
  },
  emptyTitle: {
    fontSize: 17,
    fontWeight: '700',
    textAlign: 'center',
  },
  emptyMessage: {
    fontSize: 14.5,
    lineHeight: 21,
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
  storageFooterWrap: {
    marginTop: 18,
    paddingTop: 14,
    paddingBottom: 6,
    borderTopWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  storageFooterTxt: {
    fontSize: 12.5,
    fontWeight: '500',
    letterSpacing: -0.1,
  },
});

export default LibrarySectionScreen;

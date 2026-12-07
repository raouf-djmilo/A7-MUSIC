import React, { useMemo, useState } from 'react';
import {
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { LiquidTabHeader } from '../../../components/LiquidTabHeader';
import { LiquidGlassSurface } from '../../../components/LiquidGlassSurface';
import { RotationMotionContainer } from '../../../components/RotationMotionContainer';
import { useDynamicOrientationMotion } from '../../../hooks/useDynamicOrientationMotion';
import { useMiniPlayerBottomGap } from '../../../hooks/useMiniPlayerBottomGap';
import { useDockScrollTracker } from '../../../utils/scrollDockTracker';
import { cleanArtistName } from '../../../services/youtubeMusicService';
import type { Track } from '../../../store/useAudioStore';
import type {
  LibraryAlbumItem,
  LibraryArtistItem,
  LibraryPalette,
  LibraryPlaylistItem,
  LibrarySectionRoute,
} from '../types/library.types';
import { LibraryTrackRow } from './LibraryTrackRow';
import type { DownloadedTrack } from '../../../services/downloadService';
import { ClipboardLinkPill } from '../../downloads/components/ClipboardLinkPill';
import { CompactQueuePill } from '../../downloads/components/CompactQueuePill';
import type { DetectedClipboardLink } from '../../downloads/hooks/useClipboardLinkDetector';

interface LibraryRootViewProps {
  isDark: boolean;
  isAr: boolean;
  palette: LibraryPalette;
  refreshing: boolean;
  onRefresh: () => void;
  playlists: LibraryPlaylistItem[];
  artists: LibraryArtistItem[];
  albums: LibraryAlbumItem[];
  songs: Track[];
  downloadedTracks: DownloadedTrack[];
  totalStorageMB: string;
  currentTrack: Track | null;
  isPlaying: boolean;
  onOpenSection: (section: LibrarySectionRoute) => void;
  onOpenCreatePlaylist: () => void;
  onPlaySong: (track: Track, idx: number, queue: Track[]) => void;
  onOpenAlbum: (album: LibraryAlbumItem) => void;
  onOpenArtist: (artist: LibraryArtistItem) => void;
  onOpenPlaylist: (pl: LibraryPlaylistItem) => void;
  clipboardLink?: DetectedClipboardLink | null;
  onAnalyzeClipboardLink?: (url: string) => void;
  onDismissClipboardLink?: () => void;
  onOpenLinkDownloader?: () => void;
  onOpenQueueManager?: () => void;
}

interface MenuEntry {
  key: LibrarySectionRoute;
  label: string;
  icon: keyof typeof Ionicons.glyphMap;
  countText?: string;
}

/**
 * Clean Apple Music Library Root Screen (Image 1 aesthetic):
 * - Header: Large title + Liquid Glass capsule [New Playlist | Quick Search] + Profile Avatar
 * - Clean minimal rows: Playlists, Artists, Albums, Songs, Downloaded
 * - Responsive 2-column grid in Landscape + GPU 120fps RotationMotionContainer
 */
export const LibraryRootView: React.FC<LibraryRootViewProps> = React.memo(
  ({
    isDark,
    isAr,
    palette,
    refreshing,
    onRefresh,
    playlists,
    artists,
    albums,
    songs,
    downloadedTracks,
    totalStorageMB,
    currentTrack,
    isPlaying,
    onOpenSection,
    onOpenCreatePlaylist,
    onPlaySong,
    onOpenAlbum,
    onOpenArtist,
    onOpenPlaylist,
    clipboardLink,
    onAnalyzeClipboardLink,
    onDismissClipboardLink,
    onOpenLinkDownloader,
    onOpenQueueManager,
  }) => {
    const { isLandscape, safeInsets } = useDynamicOrientationMotion();
    const miniPlayerBottomGap = useMiniPlayerBottomGap();
    const { onScroll: onDockScroll } = useDockScrollTracker();
    const [searchOpen, setSearchOpen] = useState(false);
    const [quickQuery, setQuickQuery] = useState('');

    const rowDirection = isAr ? 'row-reverse' : 'row';
    const textAlign = isAr ? 'right' : 'left';
    const writingDirection = isAr ? 'rtl' : 'ltr';
    const horizontalPad = isLandscape ? Math.max(safeInsets.horizontalEdge, 22) : 18;

    const menuItems = useMemo<MenuEntry[]>(
      () => [
        {
          key: 'playlists',
          label: isAr ? 'قوائم التشغيل' : 'Playlists',
          icon: 'musical-notes-outline',
          countText: playlists.length > 0 ? String(playlists.length) : undefined,
        },
        {
          key: 'artists',
          label: isAr ? 'الفنانون' : 'Artists',
          icon: 'mic-outline',
          countText: artists.length > 0 ? String(artists.length) : undefined,
        },
        {
          key: 'albums',
          label: isAr ? 'الألبومات' : 'Albums',
          icon: 'albums-outline',
          countText: albums.length > 0 ? String(albums.length) : undefined,
        },
        {
          key: 'songs',
          label: isAr ? 'الأغاني' : 'Songs',
          icon: 'musical-note',
          countText: songs.length > 0 ? String(songs.length) : undefined,
        },
        {
          key: 'downloaded',
          label: isAr ? 'المحمّلة' : 'Downloaded',
          icon: 'arrow-down-circle-outline',
          countText:
            downloadedTracks.length > 0
              ? `${downloadedTracks.length} • ${totalStorageMB}`
              : undefined,
        },
      ],
      [isAr, playlists.length, artists.length, albums.length, songs.length, downloadedTracks.length, totalStorageMB]
    );

    const normalizedQuery = quickQuery.trim().toLowerCase();
    const quickResults = useMemo(() => {
      if (!searchOpen || !normalizedQuery) return null;
      return {
        songs: songs
          .filter(
            (s) =>
              s.title?.toLowerCase().includes(normalizedQuery) ||
              s.artist?.toLowerCase().includes(normalizedQuery)
          )
          .slice(0, 8),
        artists: artists
          .filter((a) => a.name.toLowerCase().includes(normalizedQuery))
          .slice(0, 5),
        albums: albums
          .filter(
            (a) =>
              a.title.toLowerCase().includes(normalizedQuery) ||
              a.artist.toLowerCase().includes(normalizedQuery)
          )
          .slice(0, 5),
        playlists: playlists
          .filter((p) => p.name.toLowerCase().includes(normalizedQuery))
          .slice(0, 5),
      };
    }, [searchOpen, normalizedQuery, songs, artists, albums, playlists]);

    const headerActionCapsule = (
      <LiquidGlassSurface
        glassStyle="regular"
        isDark={isDark}
        isInteractive
        borderRadius={19}
        style={[
          styles.headerCapsule,
          {
            height: isLandscape ? 34 : 38,
            flexDirection: rowDirection,
            backgroundColor: palette.glassBg,
            borderColor: palette.glassBorder,
          },
        ]}
      >
        {onOpenLinkDownloader && (
          <>
            <TouchableOpacity
              activeOpacity={0.75}
              onPress={() => {
                Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                onOpenLinkDownloader();
              }}
              hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
              style={styles.capsuleBtn}
              accessibilityLabel={isAr ? 'تحميل عبر رابط' : 'Download from Link'}
            >
              <Ionicons name="link-outline" size={19} color={palette.accent} />
            </TouchableOpacity>
            <View style={[styles.capsuleDivider, { backgroundColor: palette.hairline }]} />
          </>
        )}

        <TouchableOpacity
          activeOpacity={0.75}
          onPress={onOpenCreatePlaylist}
          hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
          style={styles.capsuleBtn}
          accessibilityLabel={isAr ? 'إنشاء قائمة تشغيل' : 'New Playlist'}
        >
          <Ionicons name="add" size={21} color={palette.textPrimary} />
        </TouchableOpacity>

        <View style={[styles.capsuleDivider, { backgroundColor: palette.hairline }]} />

        <TouchableOpacity
          activeOpacity={0.75}
          onPress={() => {
            Haptics.selectionAsync().catch(() => {});
            setSearchOpen((prev) => {
              if (prev) setQuickQuery('');
              return !prev;
            });
          }}
          hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
          style={styles.capsuleBtn}
          accessibilityLabel={isAr ? 'بحث في المكتبة' : 'Search Library'}
        >
          <Ionicons
            name={searchOpen ? 'close' : 'search'}
            size={17}
            color={searchOpen ? palette.accent : palette.textPrimary}
          />
        </TouchableOpacity>
      </LiquidGlassSurface>
    );

    const renderMenuRow = (entry: MenuEntry, showDivider: boolean) => (
      <View key={entry.key}>
        <TouchableOpacity
          activeOpacity={0.68}
          onPress={() => {
            Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
            onOpenSection(entry.key);
          }}
          style={[styles.menuRow, { flexDirection: rowDirection }]}
        >
          <View style={styles.menuIconWrap}>
            <Ionicons name={entry.icon} size={23} color={palette.textPrimary} />
          </View>
          <Text
            style={[
              styles.menuLabel,
              {
                color: palette.textPrimary,
                textAlign,
                writingDirection,
              },
            ]}
            numberOfLines={1}
          >
            {entry.label}
          </Text>
          {Boolean(entry.countText) && (
            <Text style={[styles.menuCount, { color: palette.textMuted }]} numberOfLines={1}>
              {entry.countText}
            </Text>
          )}
          <Ionicons
            name={isAr ? 'chevron-back' : 'chevron-forward'}
            size={18}
            color={palette.textMuted}
          />
        </TouchableOpacity>
        {showDivider && (
          <View
            style={[
              styles.menuDivider,
              {
                backgroundColor: palette.hairline,
                marginLeft: isAr ? 0 : 42,
                marginRight: isAr ? 42 : 0,
              },
            ]}
          />
        )}
      </View>
    );

    return (
      <View style={[styles.container, { backgroundColor: palette.baseBg }]}>
        <LiquidTabHeader
          title={isAr ? 'المكتبة' : 'Library'}
          rightAccessory={headerActionCapsule}
        />

        <RotationMotionContainer>
          <ScrollView
            showsVerticalScrollIndicator={false}
            scrollEventThrottle={16}
            onScroll={onDockScroll}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{
              paddingHorizontal: horizontalPad,
              paddingTop: isLandscape ? 4 : 6,
              paddingBottom: miniPlayerBottomGap + 24,
            }}
            refreshControl={
              <RefreshControl
                refreshing={refreshing}
                onRefresh={onRefresh}
                tintColor={palette.textPrimary}
              />
            }
          >
            {!searchOpen && clipboardLink && onAnalyzeClipboardLink && onDismissClipboardLink && (
              <ClipboardLinkPill
                detected={clipboardLink}
                isDark={isDark}
                isAr={isAr}
                palette={palette}
                onPressAnalyze={onAnalyzeClipboardLink}
                onDismiss={onDismissClipboardLink}
              />
            )}

            {!searchOpen && onOpenQueueManager && (
              <CompactQueuePill
                isDark={isDark}
                isAr={isAr}
                palette={palette}
                onOpenQueueManager={onOpenQueueManager}
              />
            )}

            {searchOpen && (
              <View
                style={[
                  styles.searchWrap,
                  {
                    backgroundColor: palette.surfaceSubtle,
                    borderColor: palette.hairline,
                    flexDirection: rowDirection,
                  },
                ]}
              >
                <Ionicons name="search" size={17} color={palette.textMuted} />
                <TextInput
                  autoFocus
                  value={quickQuery}
                  onChangeText={setQuickQuery}
                  placeholder={
                    isAr
                      ? 'ابحث في الأغاني، الألبومات، الفنانين...'
                      : 'Search songs, albums, artists...'
                  }
                  placeholderTextColor={palette.textMuted}
                  style={[
                    styles.searchInput,
                    { color: palette.textPrimary, textAlign, writingDirection },
                  ]}
                  returnKeyType="search"
                />
                {quickQuery.length > 0 && (
                  <TouchableOpacity onPress={() => setQuickQuery('')}>
                    <Ionicons name="close-circle" size={18} color={palette.textMuted} />
                  </TouchableOpacity>
                )}
              </View>
            )}

            {quickResults ? (
              <View style={styles.searchResultsWrap}>
                {quickResults.playlists.length > 0 && (
                  <View style={styles.resultSection}>
                    <Text style={[styles.resultHeading, { color: palette.textMuted, textAlign }]}>
                      {isAr ? 'قوائم التشغيل' : 'Playlists'}
                    </Text>
                    {quickResults.playlists.map((pl, idx) => (
                      <LibraryTrackRow
                        key={`qs-pl-${pl.id}`}
                        title={pl.name}
                        subtitle={`${pl.tracks.length} ${isAr ? 'أغاني' : 'songs'}`}
                        artworkUri={pl.cover || pl.tracks[0]?.thumbnail}
                        isAr={isAr}
                        isDark={isDark}
                        palette={palette}
                        showDivider={idx < quickResults.playlists.length - 1}
                        onPress={() => onOpenPlaylist(pl)}
                      />
                    ))}
                  </View>
                )}

                {quickResults.artists.length > 0 && (
                  <View style={styles.resultSection}>
                    <Text style={[styles.resultHeading, { color: palette.textMuted, textAlign }]}>
                      {isAr ? 'الفنانون' : 'Artists'}
                    </Text>
                    {quickResults.artists.map((art, idx) => (
                      <LibraryTrackRow
                        key={`qs-art-${art.id}`}
                        title={art.name}
                        subtitle={
                          art.songCount > 0
                            ? `${art.songCount} ${isAr ? 'أغاني' : 'songs'}`
                            : isAr
                              ? 'فنان'
                              : 'Artist'
                        }
                        artworkUri={art.avatar}
                        isAr={isAr}
                        isDark={isDark}
                        palette={palette}
                        showDivider={idx < quickResults.artists.length - 1}
                        onPress={() => onOpenArtist(art)}
                      />
                    ))}
                  </View>
                )}

                {quickResults.albums.length > 0 && (
                  <View style={styles.resultSection}>
                    <Text style={[styles.resultHeading, { color: palette.textMuted, textAlign }]}>
                      {isAr ? 'الألبومات' : 'Albums'}
                    </Text>
                    {quickResults.albums.map((alb, idx) => (
                      <LibraryTrackRow
                        key={`qs-alb-${alb.id}`}
                        title={alb.title}
                        subtitle={`${cleanArtistName(alb.artist)} • ${alb.tracks.length} ${isAr ? 'أغاني' : 'songs'}`}
                        artworkUri={alb.cover}
                        isAr={isAr}
                        isDark={isDark}
                        palette={palette}
                        showDivider={idx < quickResults.albums.length - 1}
                        onPress={() => onOpenAlbum(alb)}
                      />
                    ))}
                  </View>
                )}

                {quickResults.songs.length > 0 && (
                  <View style={styles.resultSection}>
                    <Text style={[styles.resultHeading, { color: palette.textMuted, textAlign }]}>
                      {isAr ? 'الأغاني' : 'Songs'}
                    </Text>
                    {quickResults.songs.map((trk, idx) => (
                      <LibraryTrackRow
                        key={`qs-song-${trk.videoId}`}
                        title={trk.title}
                        subtitle={trk.artist}
                        artworkUri={trk.thumbnail}
                        videoId={trk.videoId}
                        isCurrent={currentTrack?.videoId === trk.videoId}
                        isPlaying={isPlaying}
                        isAr={isAr}
                        isDark={isDark}
                        palette={palette}
                        showDivider={idx < quickResults.songs.length - 1}
                        onPress={() => onPlaySong(trk, idx, quickResults.songs)}
                      />
                    ))}
                  </View>
                )}

                {quickResults.playlists.length === 0 &&
                  quickResults.artists.length === 0 &&
                  quickResults.albums.length === 0 &&
                  quickResults.songs.length === 0 && (
                    <View style={styles.emptySearchWrap}>
                      <Ionicons name="search-outline" size={38} color={palette.textMuted} />
                      <Text style={[styles.emptySearchTxt, { color: palette.textSecondary }]}>
                        {isAr ? 'لا توجد نتائج مطابقة' : 'No matching items in your Library'}
                      </Text>
                    </View>
                  )}
              </View>
            ) : isLandscape ? (
              <View style={[styles.landscapeCols, { flexDirection: rowDirection }]}>
                <View style={styles.landscapeCol}>
                  {menuItems.slice(0, 3).map((item, i) => renderMenuRow(item, i < 2))}
                </View>
                <View style={[styles.colHairline, { backgroundColor: palette.hairline }]} />
                <View style={styles.landscapeCol}>
                  {menuItems.slice(3).map((item, i) => renderMenuRow(item, i < 1))}
                </View>
              </View>
            ) : (
              <View style={styles.menuList}>
                {menuItems.map((item, idx) => renderMenuRow(item, idx < menuItems.length - 1))}
              </View>
            )}
          </ScrollView>
        </RotationMotionContainer>
      </View>
    );
  }
);

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  headerCapsule: {
    alignItems: 'center',
    borderRadius: 19,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 4,
    overflow: 'hidden',
  },
  capsuleBtn: {
    width: 34,
    height: 34,
    justifyContent: 'center',
    alignItems: 'center',
  },
  capsuleDivider: {
    width: StyleSheet.hairlineWidth,
    height: 16,
  },
  menuList: {
    marginTop: 4,
  },
  menuRow: {
    minHeight: 58,
    alignItems: 'center',
    paddingVertical: 12,
    gap: 14,
  },
  menuIconWrap: {
    width: 28,
    alignItems: 'center',
    justifyContent: 'center',
  },
  menuLabel: {
    flex: 1,
    fontSize: 19.5,
    fontWeight: '500',
    letterSpacing: -0.3,
  },
  menuCount: {
    fontSize: 13.5,
    fontWeight: '500',
  },
  menuDivider: {
    height: StyleSheet.hairlineWidth,
  },
  landscapeCols: {
    alignItems: 'flex-start',
    gap: 24,
    marginTop: 6,
  },
  landscapeCol: {
    flex: 1,
  },
  colHairline: {
    width: StyleSheet.hairlineWidth,
    alignSelf: 'stretch',
    marginVertical: 8,
  },
  searchWrap: {
    height: 40,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    alignItems: 'center',
    gap: 8,
    marginBottom: 14,
  },
  searchInput: {
    flex: 1,
    fontSize: 15,
    fontWeight: '500',
  },
  searchResultsWrap: {
    gap: 18,
    paddingBottom: 12,
  },
  resultSection: {
    gap: 2,
  },
  resultHeading: {
    fontSize: 12.5,
    fontWeight: '700',
    letterSpacing: 0.2,
    marginBottom: 4,
    textTransform: 'uppercase',
  },
  emptySearchWrap: {
    paddingVertical: 48,
    alignItems: 'center',
    gap: 10,
  },
  emptySearchTxt: {
    fontSize: 15,
    fontWeight: '500',
  },
});

export default LibraryRootView;

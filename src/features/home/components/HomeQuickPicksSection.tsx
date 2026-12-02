import React, { memo, useMemo, useCallback } from 'react';
import {
  View,
  Text,
  FlatList,
  TouchableOpacity,
  StyleSheet,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { Track, useAudioStore } from '../../../store/useAudioStore';
import { useTheme } from '../../../theme/ThemeContext';
import { useDynamicOrientationMotion } from '../../../hooks/useDynamicOrientationMotion';
import { LiquidGlassSurface } from '../../../components/LiquidGlassSurface';
import { CachedArtwork } from '../../music/components/CachedArtwork';
import { getUniversalStudioArtworkSource } from '../../../utils/artworkHelper';
import { cleanCardText } from '../utils/homeTrackUtils';
import { AppleWaveformBadge } from './AppleWaveformBadge';

interface HomeQuickPicksSectionProps {
  tracks: Track[];
  seedTrackTitle?: string;
  refreshing?: boolean;
  isAr: boolean;
  onPlayTrack: (track: Track, queue: Track[], index: number) => void;
  onRefreshPicks?: () => void;
  onShufflePlayAll?: () => void;
}

const QuickPickPlayingBadge = memo(({ videoId, isDark }: { videoId: string; isDark: boolean }) => {
  const isPlaying = useAudioStore(
    (s) => s.isPlaying && s.currentTrack?.videoId === videoId
  );
  if (!isPlaying) return null;
  return (
    <View style={styles.playingBadge}>
      <AppleWaveformBadge color={isDark ? '#FFFFFF' : '#0F172A'} size={13} />
    </View>
  );
});

interface QuickPickRowProps {
  track: Track;
  globalIdx: number;
  showDivider: boolean;
  isDark: boolean;
  isAr: boolean;
  textPrimary: string;
  textSecondary: string;
  onSelect: (track: Track, index: number) => void;
}

const QuickPickRow: React.FC<QuickPickRowProps> = memo(
  ({
    track,
    globalIdx,
    showDivider,
    isDark,
    isAr,
    textPrimary,
    textSecondary,
    onSelect,
  }) => {
    const source = useMemo(
      () =>
        getUniversalStudioArtworkSource(
          track.thumbnail,
          track.title,
          track.artist,
          track.videoId,
          { preferMaxRes: false }
        ),
      [track.thumbnail, track.title, track.artist, track.videoId]
    );

    const rowDirection = isAr ? 'row-reverse' : 'row';
    const textAlign = isAr ? 'right' : 'left';
    const writingDirection = isAr ? 'rtl' : 'ltr';
    const cleanTitle = useMemo(() => cleanCardText(track.title), [track.title]);
    const cleanArtist = useMemo(() => cleanCardText(track.artist), [track.artist]);

    const handlePress = useCallback(() => {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
      onSelect(track, globalIdx);
    }, [track, globalIdx, onSelect]);

    return (
      <TouchableOpacity
        activeOpacity={0.78}
        onPress={handlePress}
        style={[
          styles.rowItem,
          {
            flexDirection: rowDirection,
            borderBottomWidth: showDivider ? StyleSheet.hairlineWidth : 0,
            borderBottomColor: isDark
              ? 'rgba(255,255,255,0.10)'
              : 'rgba(15,23,42,0.07)',
          },
        ]}
      >
        <CachedArtwork
          source={source}
          uri={track.thumbnail}
          title={cleanTitle}
          artist={track.artist}
          videoId={track.videoId}
          style={styles.thumb}
          borderRadius={6}
          priority="normal"
          allowDownscaling
          recyclingKey={track.videoId}
        />
        <View
          style={[
            styles.rowMeta,
            { alignItems: isAr ? 'flex-end' : 'flex-start' },
          ]}
        >
          <Text
            style={[
              styles.rowTitle,
              { color: textPrimary, textAlign, writingDirection },
            ]}
            numberOfLines={1}
          >
            {cleanTitle}
          </Text>
          <Text
            style={[
              styles.rowArtist,
              { color: textSecondary, textAlign, writingDirection },
            ]}
            numberOfLines={1}
          >
            {cleanArtist}
          </Text>
        </View>
        <QuickPickPlayingBadge videoId={track.videoId} isDark={isDark} />
      </TouchableOpacity>
    );
  }
);

/**
 * Modular 3 x 3 = 9 Tracks Quick Picks component.
 * Displays 3 swipeable Liquid Glass lists (3 songs per list = 9 picks) with
 * memoized rows, downscaled 48px thumbnails, and zero-drop precomputed FlatList layout.
 */
export const HomeQuickPicksSection: React.FC<HomeQuickPicksSectionProps> = memo(
  ({
    tracks,
    seedTrackTitle,
    refreshing = false,
    isAr,
    onPlayTrack,
    onRefreshPicks,
    onShufflePlayAll,
  }) => {
    const { theme, isDark } = useTheme();
    const { width } = useDynamicOrientationMotion();

    const columnWidth = Math.min(312, Math.max(252, Math.round(width * 0.78)));
    const itemStride = columnWidth + 12;
    const nineTracks = useMemo(() => (tracks || []).slice(0, 9), [tracks]);
    const rowDirection = isAr ? 'row-reverse' : 'row';
    const textAlign = isAr ? 'right' : 'left';
    const writingDirection = isAr ? 'rtl' : 'ltr';

    // Always build 3 lists x 3 items (up to 9 music tracks)
    const columns = useMemo(() => {
      const grouped: Array<{ key: string; items: Array<{ track: Track; globalIdx: number }> }> = [];
      for (let i = 0; i < nineTracks.length && grouped.length < 3; i += 3) {
        grouped.push({
          key: `qp-list-${grouped.length + 1}`,
          items: nineTracks.slice(i, i + 3).map((track, offset) => ({
            track,
            globalIdx: i + offset,
          })),
        });
      }
      return grouped;
    }, [nineTracks]);

    const handleRowSelect = useCallback(
      (track: Track, globalIdx: number) => {
        onPlayTrack(track, nineTracks, globalIdx);
      },
      [nineTracks, onPlayTrack]
    );

    const renderColumn = useCallback(
      ({ item }: { item: { key: string; items: Array<{ track: Track; globalIdx: number }> } }) => (
        <View style={{ width: columnWidth, marginRight: 12 }}>
          <LiquidGlassSurface
            glassStyle="regular"
            isDark={isDark}
            isInteractive={false}
            borderRadius={20}
            style={[
              styles.columnCard,
              {
                borderColor: isDark ? 'rgba(255,255,255,0.16)' : 'rgba(255,255,255,0.75)',
                backgroundColor: isDark
                  ? 'rgba(255,255,255,0.06)'
                  : 'rgba(255,255,255,0.68)',
              },
            ]}
          >
            {item.items.map(({ track, globalIdx }, rowIdx) => (
              <QuickPickRow
                key={track.videoId || `${globalIdx}`}
                track={track}
                globalIdx={globalIdx}
                showDivider={rowIdx < item.items.length - 1}
                isDark={isDark}
                isAr={isAr}
                textPrimary={theme.textPrimary}
                textSecondary={theme.textSecondary}
                onSelect={handleRowSelect}
              />
            ))}
          </LiquidGlassSurface>
        </View>
      ),
      [
        columnWidth,
        isDark,
        isAr,
        theme.textPrimary,
        theme.textSecondary,
        handleRowSelect,
      ]
    );

    const getItemLayout = useCallback(
      (_: any, index: number) => ({
        length: itemStride,
        offset: itemStride * index,
        index,
      }),
      [itemStride]
    );

    if (!nineTracks || nineTracks.length === 0) return null;

    return (
      <View style={styles.section}>
        <View style={[styles.headerRow, { flexDirection: rowDirection }]}>
          <TouchableOpacity
            onPress={() => {
              if (!onRefreshPicks || refreshing) return;
              Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
              onRefreshPicks();
            }}
            disabled={!onRefreshPicks || refreshing}
            activeOpacity={0.62}
            hitSlop={{ top: 8, bottom: 8, left: 6, right: 12 }}
            style={{ flex: 1, alignItems: isAr ? 'flex-end' : 'flex-start' }}
          >
            <Text
              style={[
                styles.headerTitle,
                {
                  color: theme.textPrimary,
                  textAlign,
                  writingDirection,
                  opacity: refreshing ? 0.65 : 1,
                },
              ]}
              numberOfLines={1}
            >
              {isAr ? 'اختيارات سريعة' : 'Quick Picks'}
            </Text>
          </TouchableOpacity>

          <View style={[styles.headerActions, { flexDirection: rowDirection }]}>
            {onShufflePlayAll ? (
              <TouchableOpacity
                onPress={() => {
                  Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                  onShufflePlayAll();
                }}
                activeOpacity={0.8}
              >
                <LiquidGlassSurface
                  glassStyle="clear"
                  isDark={isDark}
                  isInteractive
                  borderRadius={15}
                  style={[
                    styles.playAllBtn,
                    {
                      flexDirection: rowDirection,
                      borderColor: isDark
                        ? 'rgba(255,255,255,0.22)'
                        : 'rgba(15,23,42,0.12)',
                    },
                  ]}
                >
                  <Ionicons
                    name="play"
                    size={12}
                    color={isDark ? '#FFFFFF' : '#0F172A'}
                  />
                  <Text style={[styles.playAllTxt, { color: isDark ? '#FFFFFF' : '#0F172A' }]}>
                    {isAr ? 'تشغيل' : 'Play'}
                  </Text>
                </LiquidGlassSurface>
              </TouchableOpacity>
            ) : null}
          </View>
        </View>

        <FlatList
          horizontal
          data={columns}
          keyExtractor={(item) => item.key}
          renderItem={renderColumn}
          getItemLayout={getItemLayout}
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.listContent}
          snapToInterval={itemStride}
          decelerationRate="fast"
          initialNumToRender={3}
          maxToRenderPerBatch={3}
          windowSize={3}
        />
      </View>
    );
  }
);

const styles = StyleSheet.create({
  section: {
    marginTop: 14,
  },
  headerRow: {
    paddingHorizontal: 16,
    marginBottom: 10,
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  headerTitle: {
    fontSize: 20,
    fontWeight: '800',
    letterSpacing: -0.4,
  },
  headerActions: {
    alignItems: 'center',
    gap: 8,
  },
  playAllBtn: {
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 11,
    height: 30,
    borderRadius: 15,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  playAllTxt: {
    color: '#FFFFFF',
    fontSize: 12.5,
    fontWeight: '700',
  },
  listContent: {
    paddingHorizontal: 16,
  },
  columnCard: {
    borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  rowItem: {
    alignItems: 'center',
    gap: 11,
    paddingVertical: 9,
  },
  thumb: {
    width: 48,
    height: 48,
    borderRadius: 6,
  },
  rowMeta: {
    flex: 1,
  },
  rowTitle: {
    fontSize: 14.5,
    fontWeight: '700',
  },
  rowArtist: {
    fontSize: 12.5,
    fontWeight: '500',
    marginTop: 2,
  },
  playingBadge: {
    paddingHorizontal: 6,
  },
});

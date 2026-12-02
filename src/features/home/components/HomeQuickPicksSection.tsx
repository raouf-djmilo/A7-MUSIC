import React, { memo, useMemo, useCallback } from 'react';
import {
  View,
  Text,
  FlatList,
  TouchableOpacity,
  StyleSheet,
  ActivityIndicator,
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

/**
 * Modular 3 x 3 = 9 Tracks Quick Picks component.
 * Displays exactly 3 swipeable Liquid Glass lists (3 songs per list = 9 picks)
 * that continuously adapt to the currently playing or swiped Hero card.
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
            {item.items.map(({ track, globalIdx }, rowIdx) => {
              const source = getUniversalStudioArtworkSource(
                track.thumbnail,
                track.title,
                track.artist,
                track.videoId
              );
              return (
                <TouchableOpacity
                  key={`${track.videoId}-${globalIdx}`}
                  activeOpacity={0.78}
                  onPress={() => {
                    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                    onPlayTrack(track, nineTracks, globalIdx);
                  }}
                  style={[
                    styles.rowItem,
                    {
                      flexDirection: rowDirection,
                      borderBottomWidth:
                        rowIdx < item.items.length - 1 ? StyleSheet.hairlineWidth : 0,
                      borderBottomColor: isDark
                        ? 'rgba(255,255,255,0.10)'
                        : 'rgba(15,23,42,0.07)',
                    },
                  ]}
                >
                  <CachedArtwork
                    source={source}
                    uri={track.thumbnail}
                    title={cleanCardText(track.title)}
                    artist={track.artist}
                    videoId={track.videoId}
                    style={styles.thumb}
                    borderRadius={6}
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
                        { color: theme.textPrimary, textAlign, writingDirection },
                      ]}
                      numberOfLines={1}
                    >
                      {cleanCardText(track.title)}
                    </Text>
                    <Text
                      style={[
                        styles.rowArtist,
                        { color: theme.textSecondary, textAlign, writingDirection },
                      ]}
                      numberOfLines={1}
                    >
                      {cleanCardText(track.artist)}
                    </Text>
                  </View>
                  <QuickPickPlayingBadge videoId={track.videoId} isDark={isDark} />
                </TouchableOpacity>
              );
            })}
          </LiquidGlassSurface>
        </View>
      ),
      [
        columnWidth,
        isDark,
        isAr,
        rowDirection,
        textAlign,
        writingDirection,
        theme.textPrimary,
        theme.textSecondary,
        nineTracks,
        onPlayTrack,
      ]
    );

    if (!nineTracks || nineTracks.length === 0) return null;

    const cleanSeed = seedTrackTitle ? cleanCardText(seedTrackTitle) : '';
    const subtitleText = cleanSeed
      ? isAr
        ? `مقترحة حسب: ${cleanSeed}`
        : `Tuned to: ${cleanSeed}`
      : isAr
        ? '٩ اختيارات سريعة تتجدد مع ذوقك'
        : '9 fresh picks tailored to your vibe';

    return (
      <View style={styles.section}>
        <View style={[styles.headerRow, { flexDirection: rowDirection }]}>
          <View style={{ flex: 1, alignItems: isAr ? 'flex-end' : 'flex-start' }}>
            <Text
              style={[
                styles.headerTitle,
                { color: theme.textPrimary, textAlign, writingDirection },
              ]}
              numberOfLines={1}
            >
              {isAr ? 'اختيارات سريعة' : 'Quick Picks'}
            </Text>
            <Text
              style={[
                styles.headerSub,
                { color: theme.textSecondary, textAlign, writingDirection },
              ]}
              numberOfLines={1}
            >
              {subtitleText}
            </Text>
          </View>

          <View style={[styles.headerActions, { flexDirection: rowDirection }]}>
            {onRefreshPicks ? (
              <TouchableOpacity
                onPress={() => {
                  Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                  onRefreshPicks();
                }}
                disabled={refreshing}
                activeOpacity={0.8}
              >
                <LiquidGlassSurface
                  glassStyle="clear"
                  isDark={isDark}
                  isInteractive
                  borderRadius={15}
                  style={[
                    styles.refreshIconBtn,
                    {
                      borderColor: isDark
                        ? 'rgba(255,255,255,0.18)'
                        : 'rgba(15,23,42,0.1)',
                    },
                  ]}
                >
                  {refreshing ? (
                    <ActivityIndicator size="small" color={isDark ? '#FFFFFF' : '#0F172A'} />
                  ) : (
                    <Ionicons
                      name="refresh"
                      size={14}
                      color={isDark ? '#FFFFFF' : '#0F172A'}
                    />
                  )}
                </LiquidGlassSurface>
              </TouchableOpacity>
            ) : null}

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
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.listContent}
          snapToInterval={columnWidth + 12}
          decelerationRate="fast"
          initialNumToRender={3}
          maxToRenderPerBatch={3}
          windowSize={4}
          removeClippedSubviews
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
  headerSub: {
    fontSize: 12.5,
    fontWeight: '500',
    marginTop: 2,
  },
  headerActions: {
    alignItems: 'center',
    gap: 8,
  },
  refreshIconBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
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

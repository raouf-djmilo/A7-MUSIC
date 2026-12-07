import React, { useMemo, useState } from 'react';
import {
  FlatList,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { Image } from 'expo-image';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { useAudioStore, Track } from '../../../store/useAudioStore';
import { useTheme } from '../../../theme/ThemeContext';
import { cleanArtistName } from '../../../services/youtubeMusicService';
import { getUniversalStudioArtworkSource } from '../../../utils/artworkHelper';

export interface QueueHistoryInlinePanelProps {
  isAr: boolean;
  isLandscape?: boolean;
  isDark?: boolean;
  onTrackSelected?: () => void;
}

/**
 * Apple Music In-Place History & Playing Next List Panel (Image 2 style).
 * Replaces the large center cover smoothly inside the Full Player window
 * while keeping the player controls, timeline scrubber, and volume slider intact.
 */
export const QueueHistoryInlinePanel: React.FC<QueueHistoryInlinePanelProps> = React.memo(
  ({ isAr, isLandscape = false, isDark: isDarkProp, onTrackSelected }) => {
    const { isDark: themeDark } = useTheme();
    const isDark = isDarkProp ?? themeDark;
    const textPrimary = isDark ? '#FFFFFF' : '#0F172A';
    const textRow = isDark ? 'rgba(255, 255, 255, 0.92)' : '#0F172A';
    const textInactive = isDark ? 'rgba(255, 255, 255, 0.45)' : 'rgba(15, 23, 42, 0.45)';
    const textMuted = isDark ? 'rgba(255, 255, 255, 0.56)' : 'rgba(15, 23, 42, 0.62)';
    const textClear = isDark ? 'rgba(255, 255, 255, 0.78)' : 'rgba(15, 23, 42, 0.76)';
    const thumbBg = isDark ? 'rgba(255, 255, 255, 0.12)' : 'rgba(15, 23, 42, 0.08)';
    const emptyIconColor = isDark ? 'rgba(255, 255, 255, 0.36)' : 'rgba(15, 23, 42, 0.34)';

    const history = useAudioStore((s) => s.history);
    const queue = useAudioStore((s) => s.queue);
    const currentIndex = useAudioStore((s) => s.currentIndex);
    const currentTrack = useAudioStore((s) => s.currentTrack);
    const currentContextName = useAudioStore((s) => s.currentContextName);
    const playTrack = useAudioStore((s) => s.playTrack);
    const clearHistory = useAudioStore((s) => s.clearHistory);

    const [activeSection, setActiveSection] = useState<'history' | 'queue'>(
      history.length > 0 ? 'history' : 'queue'
    );

    const listData = useMemo(() => {
      if (activeSection === 'history') {
        return history;
      }
      if (currentIndex >= 0 && currentIndex + 1 < queue.length) {
        return queue.slice(currentIndex + 1);
      }
      return queue;
    }, [activeSection, history, queue, currentIndex]);

    const handlePressRow = (item: Track, listIdx: number) => {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
      if (activeSection === 'queue') {
        const realIdx =
          currentIndex >= 0 && currentIndex + 1 < queue.length
            ? currentIndex + 1 + listIdx
            : listIdx;
        playTrack(item, queue, realIdx, currentContextName || 'Queue');
      } else {
        playTrack(item, history, listIdx, 'History');
      }
      onTrackSelected?.();
    };

    return (
      <View
        style={[
          styles.container,
          isLandscape && styles.containerLandscape,
        ]}
      >
        {/* Top Apple Header: History / Playing Next + Clear */}
        <View
          style={[
            styles.headerRow,
            { flexDirection: isAr ? 'row-reverse' : 'row' },
          ]}
        >
          <View
            style={[
              styles.tabsGroup,
              { flexDirection: isAr ? 'row-reverse' : 'row' },
            ]}
          >
            <TouchableOpacity
              activeOpacity={0.7}
              onPress={() => {
                Haptics.selectionAsync().catch(() => {});
                setActiveSection('history');
              }}
              hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
            >
              <Text
                style={[
                  styles.sectionTabText,
                  activeSection === 'history'
                    ? [styles.sectionTabActive, { color: textPrimary }]
                    : [styles.sectionTabInactive, { color: textInactive }],
                ]}
              >
                {isAr ? 'السجل' : 'History'}
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              activeOpacity={0.7}
              onPress={() => {
                Haptics.selectionAsync().catch(() => {});
                setActiveSection('queue');
              }}
              hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
            >
              <Text
                style={[
                  styles.sectionTabText,
                  activeSection === 'queue'
                    ? [styles.sectionTabActive, { color: textPrimary }]
                    : [styles.sectionTabInactive, { color: textInactive }],
                ]}
              >
                {isAr ? 'التالي' : 'Playing Next'}
              </Text>
            </TouchableOpacity>
          </View>

          {activeSection === 'history' && history.length > 0 ? (
            <TouchableOpacity
              activeOpacity={0.7}
              onPress={() => {
                Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                clearHistory();
              }}
              hitSlop={{ top: 8, bottom: 8, left: 10, right: 6 }}
            >
              <Text style={[styles.clearBtnText, { color: textClear }]}>{isAr ? 'مسح' : 'Clear'}</Text>
            </TouchableOpacity>
          ) : (
            <Text style={[styles.countText, { color: textMuted }]}>{listData.length}</Text>
          )}
        </View>

        <FlatList
          data={listData}
          keyExtractor={(item, idx) => `${activeSection}-${item.videoId || 'trk'}-${idx}`}
          showsVerticalScrollIndicator={false}
          contentContainerStyle={styles.listContent}
          ListEmptyComponent={
            <View style={styles.emptyWrap}>
              <Ionicons
                name={activeSection === 'history' ? 'time-outline' : 'musical-notes-outline'}
                size={28}
                color={emptyIconColor}
              />
              <Text style={[styles.emptyText, { color: textMuted }]}>
                {activeSection === 'history'
                  ? isAr
                    ? 'السجل فارغ حالياً'
                    : 'No recently played tracks yet'
                  : isAr
                    ? 'لا توجد مقاطع تالية حالياً'
                    : 'No upcoming tracks in queue'}
              </Text>
            </View>
          }
          renderItem={({ item, index }) => {
            const isPlayingThis = item.videoId && item.videoId === currentTrack?.videoId;
            const artSrc = getUniversalStudioArtworkSource(
              item.thumbnail,
              item.title,
              item.artist,
              item.videoId
            );
            return (
              <TouchableOpacity
                activeOpacity={0.72}
                onPress={() => handlePressRow(item, index)}
                style={[
                  styles.trackRow,
                  { flexDirection: isAr ? 'row-reverse' : 'row' },
                ]}
              >
                <Image
                  source={artSrc}
                  style={[styles.trackThumb, { backgroundColor: thumbBg }]}
                  contentFit="cover"
                  cachePolicy="memory-disk"
                />
                <View style={styles.trackTextCol}>
                  <Text
                    style={[
                      styles.trackTitle,
                      { color: textRow },
                      isPlayingThis && [styles.trackTitleActive, { color: textPrimary }],
                      { textAlign: isAr ? 'right' : 'left' },
                    ]}
                    numberOfLines={1}
                  >
                    {item.title}
                  </Text>
                  <Text
                    style={[
                      styles.trackArtist,
                      { color: textMuted, textAlign: isAr ? 'right' : 'left' },
                    ]}
                    numberOfLines={1}
                  >
                    {cleanArtistName(item.artist)}
                  </Text>
                </View>
                {isPlayingThis && (
                  <Ionicons name="volume-high" size={16} color={textPrimary} />
                )}
              </TouchableOpacity>
            );
          }}
        />
      </View>
    );
  }
);

const styles = StyleSheet.create({
  container: {
    flex: 1,
    width: '100%',
    paddingTop: 4,
  },
  containerLandscape: {
    paddingTop: 0,
  },
  headerRow: {
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 10,
    paddingHorizontal: 2,
  },
  tabsGroup: {
    alignItems: 'center',
    gap: 16,
  },
  sectionTabText: {
    fontSize: 16,
    letterSpacing: -0.25,
  },
  sectionTabActive: {
    color: '#FFFFFF',
    fontWeight: '700',
  },
  sectionTabInactive: {
    color: 'rgba(255, 255, 255, 0.45)',
    fontWeight: '600',
  },
  clearBtnText: {
    color: 'rgba(255, 255, 255, 0.78)',
    fontSize: 15,
    fontWeight: '500',
  },
  countText: {
    color: 'rgba(255, 255, 255, 0.48)',
    fontSize: 13,
    fontWeight: '600',
  },
  listContent: {
    paddingBottom: 10,
  },
  trackRow: {
    height: 54,
    alignItems: 'center',
    gap: 12,
    paddingVertical: 4,
  },
  trackThumb: {
    width: 44,
    height: 44,
    borderRadius: 7,
    backgroundColor: 'rgba(255, 255, 255, 0.12)',
  },
  trackTextCol: {
    flex: 1,
    gap: 2,
  },
  trackTitle: {
    color: 'rgba(255, 255, 255, 0.92)',
    fontSize: 15.5,
    fontWeight: '600',
    letterSpacing: -0.2,
  },
  trackTitleActive: {
    color: '#FFFFFF',
    fontWeight: '700',
  },
  trackArtist: {
    color: 'rgba(255, 255, 255, 0.56)',
    fontSize: 13,
    fontWeight: '400',
  },
  emptyWrap: {
    paddingVertical: 44,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
  emptyText: {
    color: 'rgba(255, 255, 255, 0.54)',
    fontSize: 13.5,
    fontWeight: '500',
  },
});

export default QueueHistoryInlinePanel;

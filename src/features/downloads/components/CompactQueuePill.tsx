import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { LiquidGlassSurface } from '../../../components/LiquidGlassSurface';
import { CachedArtwork } from '../../music/components/CachedArtwork';
import type { LibraryPalette } from '../../library/types/library.types';
import {
  pausePersistentDownloadQueue,
  resumePersistentDownloadQueue,
} from '../collections/collectionDownloadManager';
import { useDownloadProgressStore } from '../core/useDownloadProgressStore';

export interface CompactQueuePillProps {
  isDark: boolean;
  isAr: boolean;
  palette: LibraryPalette;
  onOpenQueueManager: () => void;
}

/**
 * Isolated Compact Liquid Glass Queue Pill:
 * - Subscribes ONLY to the 250ms throttled `useDownloadProgressStore` so Library / Downloaded
 *   lists NEVER re-render while downloads stream!
 * - Replaces 50+ stacked "Downloads in Progress" rows with ONE sleek bar showing the active track
 *   (`Downloading 3/45 • 68%`) or a 1-tap Resume capsule after app restart.
 */
export const CompactQueuePill: React.FC<CompactQueuePillProps> = React.memo(
  ({ isDark, isAr, palette, onOpenQueueManager }) => {
    const tasks = useDownloadProgressStore((s) => s.tasks);
    const queueItems = useDownloadProgressStore((s) => s.queueItems);
    const sessionCompletedCount = useDownloadProgressStore((s) => s.sessionCompletedCount);
    const isQueuePaused = useDownloadProgressStore((s) => s.isQueuePaused);
    const hasRestoredPendingQueue = useDownloadProgressStore((s) => s.hasRestoredPendingQueue);

    const activeTaskList = Object.values(tasks).filter(
      (t) => t.status === 'probing' || t.status === 'downloading' || t.status === 'paused'
    );
    const pendingQueueItems = queueItems.filter(
      (it) => it.status !== 'completed' && it.status !== 'failed'
    );
    const failedCount = queueItems.filter((it) => it.status === 'failed').length;

    if (activeTaskList.length === 0 && pendingQueueItems.length === 0 && failedCount === 0) {
      return null;
    }

    const rowDirection = isAr ? 'row-reverse' : 'row';
    const textAlign = isAr ? 'right' : 'left';
    const writingDirection = isAr ? 'rtl' : 'ltr';

    // Case 1: App Boot restored unfinished queue from disk -> show 1-tap Resume capsule
    if (hasRestoredPendingQueue && pendingQueueItems.length > 0 && activeTaskList.length === 0) {
      return (
        <LiquidGlassSurface
          glassStyle="regular"
          isDark={isDark}
          isInteractive
          borderRadius={18}
          style={[
            styles.card,
            {
              backgroundColor: palette.glassBg,
              borderColor: `${palette.accent}55`,
            },
          ]}
        >
          <TouchableOpacity
            activeOpacity={0.8}
            onPress={onOpenQueueManager}
            style={[styles.innerRow, { flexDirection: rowDirection }]}
          >
            <View style={[styles.iconCircle, { backgroundColor: palette.accentSoft }]}>
              <Ionicons name="cloud-download-outline" size={19} color={palette.accent} />
            </View>

            <View style={styles.metaCol}>
              <Text
                style={[styles.title, { color: palette.textPrimary, textAlign, writingDirection }]}
                numberOfLines={1}
              >
                {isAr
                  ? `استكمال التحميلات المتبقية (${pendingQueueItems.length})`
                  : `Resume Remaining Downloads (${pendingQueueItems.length})`}
              </Text>
              <Text
                style={[styles.sub, { color: palette.textSecondary, textAlign, writingDirection }]}
                numberOfLines={1}
              >
                {isAr
                  ? 'محفوظة بأمان — اضغط للاستكمال من حيث توقفت'
                  : 'Safely preserved — tap to continue where you left off'}
              </Text>
            </View>

            <TouchableOpacity
              activeOpacity={0.82}
              onPress={(e) => {
                e?.stopPropagation?.();
                Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
                resumePersistentDownloadQueue();
              }}
              style={[styles.resumePill, { backgroundColor: palette.accent }]}
            >
              <Text style={styles.resumePillTxt}>{isAr ? 'استكمال' : 'Resume'}</Text>
            </TouchableOpacity>
          </TouchableOpacity>
        </LiquidGlassSurface>
      );
    }

    // Case 2: Active, Paused, or Failed-Only Queue Pill
    const primaryTask =
      activeTaskList.find((t) => t.status === 'downloading') ||
      activeTaskList.find((t) => t.status === 'probing') ||
      activeTaskList[0] ||
      null;

    const firstQueueItem =
      queueItems.find((i) => i.status === 'downloading' || i.status === 'probing') ||
      pendingQueueItems[0] ||
      queueItems[0] ||
      null;

    const totalBatch =
      pendingQueueItems.length > 0
        ? sessionCompletedCount + pendingQueueItems.length
        : activeTaskList.length;
    const currentNumber = Math.min(totalBatch, sessionCompletedCount + 1);

    const displayTitle =
      primaryTask?.title ||
      firstQueueItem?.title ||
      (failedCount > 0
        ? isAr
          ? `تعذر تحميل ${failedCount} مقاطع`
          : `${failedCount} downloads failed`
        : isAr
          ? 'جاري التحميل'
          : 'Downloading');

    const displayThumb = primaryTask?.thumbnail || firstQueueItem?.thumbnail || '';
    const isProbing = primaryTask?.status === 'probing';
    const pct = isProbing ? 0 : Math.round((primaryTask?.progress || 0) * 100);

    let statusLine = '';
    if (isQueuePaused && pendingQueueItems.length > 0 && !primaryTask) {
      statusLine = isAr
        ? `متوقف مؤقتاً • متبقي ${pendingQueueItems.length}`
        : `Paused • ${pendingQueueItems.length} remaining`;
    } else if (!primaryTask && failedCount > 0) {
      statusLine = isAr
        ? 'اضغط لعرض الطابور وإعادة المحاولة'
        : 'Tap to inspect & retry failed tracks';
    } else if (isProbing) {
      statusLine =
        totalBatch > 1
          ? isAr
            ? `جاري التجهيز ${currentNumber}/${totalBatch}...`
            : `Finding stream ${currentNumber}/${totalBatch}...`
          : isAr
            ? 'جاري اختيار أفضل مصدر...'
            : 'Finding best stream...';
    } else {
      statusLine =
        totalBatch > 1
          ? isAr
            ? `جاري التحميل ${currentNumber}/${totalBatch} • ${pct}%`
            : `Downloading ${currentNumber}/${totalBatch} • ${pct}%`
          : isAr
            ? `جاري التحميل • ${pct}%`
            : `Downloading • ${pct}%`;
    }

    const canTogglePause = pendingQueueItems.length > 0;

    return (
      <LiquidGlassSurface
        glassStyle="regular"
        isDark={isDark}
        isInteractive
        borderRadius={18}
        style={[
          styles.card,
          {
            backgroundColor: palette.glassBg,
            borderColor: failedCount > 0 && !primaryTask ? 'rgba(239,68,68,0.45)' : palette.glassBorder,
          },
        ]}
      >
        <TouchableOpacity
          activeOpacity={0.8}
          onPress={() => {
            Haptics.selectionAsync().catch(() => {});
            onOpenQueueManager();
          }}
          style={[styles.innerRow, { flexDirection: rowDirection }]}
        >
          <View style={[styles.thumbWrap, { borderColor: palette.hairline }]}>
            <CachedArtwork
              uri={displayThumb}
              recyclingKey={`queue-pill-${primaryTask?.videoId || firstQueueItem?.contentId || 'q'}`}
              style={styles.thumb}
              borderRadius={9}
              isDark={isDark}
              fallbackIcon="musical-note"
              fallbackIconSize={16}
            />
          </View>

          <View style={styles.metaCol}>
            <Text
              style={[styles.title, { color: palette.textPrimary, textAlign, writingDirection }]}
              numberOfLines={1}
            >
              {displayTitle}
            </Text>
            <Text
              style={[
                styles.sub,
                {
                  color:
                    failedCount > 0 && !primaryTask
                      ? '#EF4444'
                      : isQueuePaused && !primaryTask
                        ? palette.textSecondary
                        : palette.accent,
                  textAlign,
                  writingDirection,
                },
              ]}
              numberOfLines={1}
            >
              {statusLine}
            </Text>
            {Boolean(primaryTask) && (
              <View style={[styles.progressTrack, { backgroundColor: palette.hairline }]}>
                <View
                  style={[
                    styles.progressFill,
                    {
                      width: isProbing ? '0%' : `${Math.max(3, Math.min(100, pct))}%`,
                      backgroundColor: palette.accent,
                    },
                  ]}
                />
              </View>
            )}
          </View>

          {canTogglePause && (
            <TouchableOpacity
              activeOpacity={0.75}
              onPress={(e) => {
                e?.stopPropagation?.();
                Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                if (isQueuePaused) {
                  resumePersistentDownloadQueue();
                } else {
                  pausePersistentDownloadQueue();
                }
              }}
              hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
              style={[styles.actionCircle, { backgroundColor: palette.surfaceSubtle }]}
              accessibilityLabel={isQueuePaused ? (isAr ? 'استئناف' : 'Resume') : isAr ? 'إيقاف مؤقت' : 'Pause'}
            >
              <Ionicons
                name={isQueuePaused ? 'play' : 'pause'}
                size={14}
                color={isQueuePaused ? palette.accent : palette.textPrimary}
              />
            </TouchableOpacity>
          )}

          <Ionicons
            name={isAr ? 'chevron-back' : 'chevron-forward'}
            size={16}
            color={palette.textMuted}
          />
        </TouchableOpacity>
      </LiquidGlassSurface>
    );
  }
);

const styles = StyleSheet.create({
  card: {
    borderWidth: StyleSheet.hairlineWidth,
    marginBottom: 12,
    overflow: 'hidden',
  },
  innerRow: {
    paddingHorizontal: 12,
    paddingVertical: 10,
    alignItems: 'center',
    gap: 10,
  },
  iconCircle: {
    width: 38,
    height: 38,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  thumbWrap: {
    width: 40,
    height: 40,
    borderRadius: 9,
    overflow: 'hidden',
    borderWidth: StyleSheet.hairlineWidth,
  },
  thumb: {
    width: 40,
    height: 40,
  },
  metaCol: {
    flex: 1,
    gap: 2.5,
  },
  title: {
    fontSize: 13.5,
    fontWeight: '700',
    letterSpacing: -0.15,
  },
  sub: {
    fontSize: 11.5,
    fontWeight: '600',
  },
  progressTrack: {
    height: 3,
    borderRadius: 1.5,
    overflow: 'hidden',
    marginTop: 3,
  },
  progressFill: {
    height: '100%',
    borderRadius: 1.5,
  },
  actionCircle: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
  },
  resumePill: {
    paddingHorizontal: 12,
    paddingVertical: 6.5,
    borderRadius: 12,
  },
  resumePillTxt: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '800',
  },
});

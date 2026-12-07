import React, { useMemo } from 'react';
import {
  FlatList,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from 'react-native';
import { BlurView } from 'expo-blur';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { LiquidGlassSegmentedControl } from '../../../components/liquidGlass/LiquidGlassSegmentedControl';
import { CachedArtwork } from '../../music/components/CachedArtwork';
import { downloadService } from '../../../services/downloadService';
import type { LibraryPalette } from '../../library/types/library.types';
import {
  cancelPersistentQueueItem,
  clearPersistentDownloadQueue,
  pausePersistentDownloadQueue,
  resumePersistentDownloadQueue,
  retryFailedPersistentQueueItems,
  setPersistentQueueConcurrency,
} from '../collections/collectionDownloadManager';
import { useDownloadProgressStore } from '../core/useDownloadProgressStore';

export interface QueueManagerModalProps {
  visible: boolean;
  isDark: boolean;
  isAr: boolean;
  palette: LibraryPalette;
  onClose: () => void;
}

interface UnifiedQueueRow {
  id: string;
  title: string;
  artist: string;
  thumbnail: string;
  status: 'queued' | 'probing' | 'downloading' | 'paused' | 'failed';
  progress: number;
  errorMessage?: string;
  isPersistent: boolean;
}

/**
 * Virtualized Apple Liquid Glass Queue Manager Modal:
 * - Lets user inspect 50–100+ queued tracks smoothly at 60/120fps without crowding Downloaded
 * - Exposes 1-by-1 (Stable) vs Fast 2x concurrency switch (persisted across restarts)
 * - Supports Pause All, Resume All, Retry Failed, Clear Queue, and single-item Cancel
 */
export const QueueManagerModal: React.FC<QueueManagerModalProps> = React.memo(
  ({ visible, isDark, isAr, palette, onClose }) => {
    const insets = useSafeAreaInsets();
    const { width, height } = useWindowDimensions();
    const isLandscape = width > height;

    const tasks = useDownloadProgressStore((s) => s.tasks);
    const queueItems = useDownloadProgressStore((s) => s.queueItems);
    const concurrencyMode = useDownloadProgressStore((s) => s.concurrencyMode);
    const isQueuePaused = useDownloadProgressStore((s) => s.isQueuePaused);

    const rows = useMemo<UnifiedQueueRow[]>(() => {
      const seen = new Set<string>();
      const out: UnifiedQueueRow[] = [];

      // 1) All persistent playlist/album queue items in official order
      for (const item of queueItems) {
        if (item.status === 'completed') continue;
        seen.add(item.contentId);
        const live = tasks[item.contentId];
        const status: UnifiedQueueRow['status'] =
          live?.status === 'downloading'
            ? 'downloading'
            : live?.status === 'probing'
              ? 'probing'
              : live?.status === 'paused'
                ? 'paused'
                : item.status === 'failed'
                  ? 'failed'
                  : item.status;

        out.push({
          id: item.contentId,
          title: item.title,
          artist: item.artist,
          thumbnail: item.thumbnail,
          status,
          progress: live?.progress || 0,
          errorMessage: item.errorMessage || live?.error,
          isPersistent: true,
        });
      }

      // 2) Any standalone single-link downloads currently active
      for (const task of Object.values(tasks)) {
        if (seen.has(task.videoId)) continue;
        if (task.status === 'completed' || task.status === 'error') continue;
        out.unshift({
          id: task.videoId,
          title: task.title || (isAr ? 'ملف وسائط' : 'Media'),
          artist: task.artist || '',
          thumbnail: task.thumbnail || '',
          status: task.status,
          progress: task.progress || 0,
          errorMessage: task.error,
          isPersistent: false,
        });
      }

      return out;
    }, [queueItems, tasks, isAr]);

    if (!visible) return null;

    const rowDirection = isAr ? 'row-reverse' : 'row';
    const textAlign = isAr ? 'right' : 'left';
    const writingDirection = isAr ? 'rtl' : 'ltr';

    const activeCount = rows.filter(
      (r) => r.status === 'downloading' || r.status === 'probing'
    ).length;
    const waitingCount = rows.filter((r) => r.status === 'queued' || r.status === 'paused').length;
    const failedCount = rows.filter((r) => r.status === 'failed').length;
    const hasPendingPersistent = queueItems.some(
      (i) => i.status === 'queued' || i.status === 'paused' || i.status === 'probing' || i.status === 'downloading'
    );

    const renderItem = ({ item }: { item: UnifiedQueueRow }) => {
      const pct = item.status === 'probing' ? 0 : Math.round((item.progress || 0) * 100);
      const statusLabel =
        item.status === 'downloading'
          ? isAr
            ? `جاري التحميل • ${pct}%`
            : `Downloading • ${pct}%`
          : item.status === 'probing'
            ? isAr
              ? 'جاري اختيار أفضل مصدر...'
              : 'Finding best stream...'
            : item.status === 'paused'
              ? isAr
                ? 'متوقف مؤقتاً'
                : 'Paused'
              : item.status === 'failed'
                ? item.errorMessage || (isAr ? 'فشل التحميل' : 'Download failed')
                : isAr
                  ? 'في الانتظار (ساكن)'
                  : 'Waiting in queue';

      const statusColor =
        item.status === 'downloading' || item.status === 'probing'
          ? palette.accent
          : item.status === 'failed'
            ? '#EF4444'
            : palette.textMuted;

      return (
        <View
          style={[
            styles.itemRow,
            { flexDirection: rowDirection, borderBottomColor: palette.hairline },
          ]}
        >
          <View style={[styles.itemThumbWrap, { borderColor: palette.hairline }]}>
            <CachedArtwork
              uri={item.thumbnail}
              recyclingKey={`qm-${item.id}`}
              style={styles.itemThumb}
              borderRadius={8}
              isDark={isDark}
              fallbackIcon="musical-note"
              fallbackIconSize={15}
            />
          </View>

          <View style={styles.itemMetaCol}>
            <Text
              style={[styles.itemTitle, { color: palette.textPrimary, textAlign, writingDirection }]}
              numberOfLines={1}
            >
              {item.title}
            </Text>
            <Text
              style={[styles.itemStatus, { color: statusColor, textAlign, writingDirection }]}
              numberOfLines={1}
            >
              {item.artist ? `${item.artist} • ${statusLabel}` : statusLabel}
            </Text>
            {item.status === 'downloading' && (
              <View style={[styles.miniTrack, { backgroundColor: palette.hairline }]}>
                <View
                  style={[
                    styles.miniFill,
                    {
                      width: `${Math.max(3, Math.min(100, pct))}%`,
                      backgroundColor: palette.accent,
                    },
                  ]}
                />
              </View>
            )}
          </View>

          <TouchableOpacity
            activeOpacity={0.72}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            onPress={() => {
              Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
              if (item.isPersistent) {
                cancelPersistentQueueItem(item.id);
              } else {
                downloadService.cancelDownload(item.id);
              }
            }}
            style={styles.cancelRowBtn}
          >
            <Ionicons name="close" size={17} color={palette.textMuted} />
          </TouchableOpacity>
        </View>
      );
    };

    return (
      <Modal
        visible={visible}
        transparent
        animationType="fade"
        supportedOrientations={['portrait', 'landscape', 'landscape-left', 'landscape-right']}
        onRequestClose={onClose}
      >
        <Pressable style={styles.backdrop} onPress={onClose}>
          <Pressable
            onPress={(e) => e.stopPropagation()}
            style={[
              styles.sheet,
              {
                maxWidth: isLandscape ? 520 : undefined,
                width: isLandscape ? '88%' : '100%',
                alignSelf: isLandscape ? 'center' : 'stretch',
                maxHeight: Math.min(height * 0.84, 680),
                borderColor: palette.glassBorder,
                paddingBottom: Math.max(insets.bottom, 16) + 8,
              },
            ]}
          >
            <BlurView
              intensity={Platform.OS === 'ios' ? 80 : 42}
              tint={isDark ? 'systemMaterialDark' : 'systemMaterialLight'}
              style={StyleSheet.absoluteFill}
            />
            <View
              style={[
                StyleSheet.absoluteFill,
                {
                  backgroundColor: isDark
                    ? 'rgba(16, 18, 26, 0.84)'
                    : 'rgba(255, 255, 255, 0.92)',
                },
              ]}
            />

            {/* Handle */}
            <View style={styles.handleWrap}>
              <View style={[styles.handleBar, { backgroundColor: palette.hairline }]} />
            </View>

            {/* Header */}
            <View
              style={[
                styles.headerRow,
                { flexDirection: rowDirection, borderBottomColor: palette.hairline },
              ]}
            >
              <View style={{ flex: 1 }}>
                <Text
                  style={[styles.title, { color: palette.textPrimary, textAlign, writingDirection }]}
                >
                  {isAr ? 'مدير طابور التحميل' : 'Download Queue'}
                </Text>
                <Text
                  style={[styles.subtitle, { color: palette.textSecondary, textAlign, writingDirection }]}
                >
                  {isAr
                    ? `${activeCount} نشط • ${waitingCount} في الانتظار${failedCount > 0 ? ` • ${failedCount} فشل` : ''}`
                    : `${activeCount} active • ${waitingCount} waiting${failedCount > 0 ? ` • ${failedCount} failed` : ''}`}
                </Text>
              </View>

              <TouchableOpacity
                onPress={onClose}
                hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                style={[styles.closeBtn, { backgroundColor: palette.surfaceSubtle }]}
              >
                <Ionicons name="close" size={17} color={palette.textSecondary} />
              </TouchableOpacity>
            </View>

            {/* Concurrency Mode Switch (1-by-1 Stable vs Fast 2x) */}
            <View style={styles.speedSection}>
              <Text
                style={[styles.speedLabel, { color: palette.textSecondary, textAlign, writingDirection }]}
              >
                {isAr ? 'وضع سرعة الطابور' : 'Queue Mode'}
              </Text>
              <LiquidGlassSegmentedControl
                options={[
                  isAr ? 'واحد تلو الآخر (مستقر)' : '1-by-1 (Stable)',
                  isAr ? 'سريع 2×' : 'Fast 2x',
                ]}
                selectedIndex={concurrencyMode === 2 ? 1 : 0}
                onChange={(idx) => {
                  setPersistentQueueConcurrency(idx === 1 ? 2 : 1);
                }}
                height={38}
              />
            </View>

            {/* Quick Action Controls */}
            {rows.length > 0 && (
              <View style={[styles.controlsRow, { flexDirection: rowDirection }]}>
                {hasPendingPersistent && (
                  <TouchableOpacity
                    activeOpacity={0.78}
                    onPress={() => {
                      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                      if (isQueuePaused) {
                        resumePersistentDownloadQueue();
                      } else {
                        pausePersistentDownloadQueue();
                      }
                    }}
                    style={[
                      styles.controlChip,
                      { backgroundColor: palette.accentSoft, flexDirection: rowDirection },
                    ]}
                  >
                    <Ionicons
                      name={isQueuePaused ? 'play' : 'pause'}
                      size={14}
                      color={palette.accent}
                    />
                    <Text style={[styles.controlChipTxt, { color: palette.accent }]}>
                      {isQueuePaused
                        ? isAr
                          ? 'استئناف الكل'
                          : 'Resume All'
                        : isAr
                          ? 'إيقاف مؤقت'
                          : 'Pause All'}
                    </Text>
                  </TouchableOpacity>
                )}

                {failedCount > 0 && (
                  <TouchableOpacity
                    activeOpacity={0.78}
                    onPress={() => {
                      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                      retryFailedPersistentQueueItems();
                    }}
                    style={[
                      styles.controlChip,
                      { backgroundColor: palette.surfaceSubtle, flexDirection: rowDirection },
                    ]}
                  >
                    <Ionicons name="refresh" size={14} color={palette.textPrimary} />
                    <Text style={[styles.controlChipTxt, { color: palette.textPrimary }]}>
                      {isAr ? `إعادة الفاشل (${failedCount})` : `Retry (${failedCount})`}
                    </Text>
                  </TouchableOpacity>
                )}

                <TouchableOpacity
                  activeOpacity={0.78}
                  onPress={() => {
                    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
                    clearPersistentDownloadQueue();
                  }}
                  style={[
                    styles.controlChip,
                    { backgroundColor: 'rgba(239, 68, 68, 0.12)', flexDirection: rowDirection },
                  ]}
                >
                  <Ionicons name="trash-outline" size={14} color="#EF4444" />
                  <Text style={[styles.controlChipTxt, { color: '#EF4444' }]}>
                    {isAr ? 'مسح الطابور' : 'Clear'}
                  </Text>
                </TouchableOpacity>
              </View>
            )}

            {/* Virtualized Queue List */}
            {rows.length === 0 ? (
              <View style={styles.emptyWrap}>
                <Ionicons name="checkmark-done-circle-outline" size={40} color={palette.accent} />
                <Text style={[styles.emptyTxt, { color: palette.textSecondary }]}>
                  {isAr ? 'لا توجد تنزيلات في الطابور حالياً.' : 'No downloads currently in queue.'}
                </Text>
              </View>
            ) : (
              <FlatList
                data={rows}
                keyExtractor={(it) => it.id}
                renderItem={renderItem}
                showsVerticalScrollIndicator={false}
                initialNumToRender={14}
                maxToRenderPerBatch={14}
                windowSize={7}
                style={styles.list}
                contentContainerStyle={styles.listContent}
              />
            )}
          </Pressable>
        </Pressable>
      </Modal>
    );
  }
);

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.56)',
    justifyContent: 'flex-end',
    padding: 12,
  },
  sheet: {
    borderRadius: 28,
    overflow: 'hidden',
    borderWidth: StyleSheet.hairlineWidth,
  },
  handleWrap: {
    alignItems: 'center',
    paddingTop: 10,
    paddingBottom: 4,
  },
  handleBar: {
    width: 38,
    height: 4,
    borderRadius: 2,
  },
  headerRow: {
    paddingHorizontal: 18,
    paddingBottom: 12,
    paddingTop: 4,
    borderBottomWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  title: {
    fontSize: 17.5,
    fontWeight: '800',
    letterSpacing: -0.25,
  },
  subtitle: {
    fontSize: 12,
    fontWeight: '500',
    marginTop: 2,
  },
  closeBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
  },
  speedSection: {
    paddingHorizontal: 18,
    paddingTop: 12,
    gap: 6,
  },
  speedLabel: {
    fontSize: 12,
    fontWeight: '700',
  },
  controlsRow: {
    paddingHorizontal: 18,
    paddingTop: 10,
    paddingBottom: 6,
    gap: 8,
    flexWrap: 'wrap',
  },
  controlChip: {
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: 11,
    alignItems: 'center',
    gap: 5,
  },
  controlChipTxt: {
    fontSize: 12,
    fontWeight: '700',
  },
  list: {
    maxHeight: 360,
  },
  listContent: {
    paddingHorizontal: 18,
    paddingBottom: 8,
  },
  itemRow: {
    minHeight: 58,
    paddingVertical: 8,
    alignItems: 'center',
    gap: 11,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  itemThumbWrap: {
    width: 40,
    height: 40,
    borderRadius: 8,
    overflow: 'hidden',
    borderWidth: StyleSheet.hairlineWidth,
  },
  itemThumb: {
    width: 40,
    height: 40,
  },
  itemMetaCol: {
    flex: 1,
    gap: 2.5,
  },
  itemTitle: {
    fontSize: 14,
    fontWeight: '600',
  },
  itemStatus: {
    fontSize: 11.5,
    fontWeight: '600',
  },
  miniTrack: {
    height: 3,
    borderRadius: 1.5,
    overflow: 'hidden',
    marginTop: 2,
  },
  miniFill: {
    height: '100%',
    borderRadius: 1.5,
  },
  cancelRowBtn: {
    padding: 6,
  },
  emptyWrap: {
    paddingVertical: 36,
    alignItems: 'center',
    gap: 8,
  },
  emptyTxt: {
    fontSize: 13.5,
    fontWeight: '600',
  },
});

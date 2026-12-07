import React, { useEffect, useMemo, useState } from 'react';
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
import { Image } from 'expo-image';
import { BlurView } from 'expo-blur';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useDownloadStore } from '../../../services/downloadService';
import type { LibraryPalette } from '../../library/types/library.types';
import { getPlatformMeta } from '../core/platformMetadata';
import type {
  ResolvedCollectionTrack,
  ResolvedLinkCollection,
} from '../types/universalDownload.types';

export interface CollectionDownloadSheetProps {
  visible: boolean;
  collection: ResolvedLinkCollection | null;
  isDark: boolean;
  isAr: boolean;
  palette: LibraryPalette;
  onClose: () => void;
  onConfirmDownload: (params: {
    collection: ResolvedLinkCollection;
    selectedTrackIds: string[];
  }) => void;
}

function formatTrackDuration(ms: number): string {
  const totalSec = Math.max(0, Math.round((ms || 0) / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${s < 10 ? '0' : ''}${s}`;
}

function formatTotalDuration(ms: number, isAr: boolean): string {
  const totalMin = Math.max(1, Math.round((ms || 0) / 60000));
  const hours = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  if (hours > 0) {
    return isAr ? `${hours} س ${mins} د` : `${hours}h ${mins}m`;
  }
  return isAr ? `${totalMin} د` : `${totalMin} min`;
}

/**
 * Apple Liquid Glass Album & Playlist Preview Sheet (Spotify & Apple Music):
 * - Displays official HD cover, metadata, track count & total duration
 * - Lets user select all tracks or pick individual songs in exact official order
 * - Persists directly into Library -> Albums or Library -> Playlists with offline playback
 */
export const CollectionDownloadSheet: React.FC<CollectionDownloadSheetProps> = React.memo(
  ({ visible, collection, isDark, isAr, palette, onClose, onConfirmDownload }) => {
    const insets = useSafeAreaInsets();
    const { width, height } = useWindowDimensions();
    const isLandscape = width > height;

    const downloadedTracks = useDownloadStore((s) => s.downloadedTracks);
    const downloadedSet = useMemo(
      () => new Set(downloadedTracks.filter((d) => d.audioLocalUri).map((d) => d.videoId)),
      [downloadedTracks]
    );

    const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

    useEffect(() => {
      if (!collection) return;
      setSelectedIds(new Set(collection.tracks.map((t) => t.contentId)));
    }, [collection]);

    if (!visible || !collection) return null;

    const platformMeta = getPlatformMeta(collection.platform);
    const accent = platformMeta?.accentColor || palette.accent;
    const rowDirection = isAr ? 'row-reverse' : 'row';
    const textAlign = isAr ? 'right' : 'left';
    const writingDirection = isAr ? 'rtl' : 'ltr';

    const isPlaylist = collection.collectionType === 'playlist';
    const typeLabel = isPlaylist
      ? isAr
        ? 'قائمة تشغيل'
        : 'Playlist'
      : collection.collectionType === 'ep'
        ? 'EP'
        : collection.collectionType === 'single'
          ? isAr
            ? 'أغنية منفردة'
            : 'Single'
          : isAr
            ? 'ألبوم'
            : 'Album';

    const totalCount = collection.tracks.length;
    const selectedCount = selectedIds.size;
    const allSelected = selectedCount === totalCount && totalCount > 0;

    const toggleAll = () => {
      Haptics.selectionAsync().catch(() => {});
      if (allSelected) {
        setSelectedIds(new Set());
      } else {
        setSelectedIds(new Set(collection.tracks.map((t) => t.contentId)));
      }
    };

    const toggleTrack = (contentId: string) => {
      Haptics.selectionAsync().catch(() => {});
      setSelectedIds((prev) => {
        const next = new Set(prev);
        if (next.has(contentId)) {
          next.delete(contentId);
        } else {
          next.add(contentId);
        }
        return next;
      });
    };

    const handleConfirm = () => {
      if (selectedCount === 0) return;
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
      const orderedSelected = collection.tracks
        .filter((t) => selectedIds.has(t.contentId))
        .map((t) => t.contentId);
      onConfirmDownload({
        collection,
        selectedTrackIds: orderedSelected,
      });
    };

    const ctaLabel = isPlaylist
      ? isAr
        ? `تحميل القائمة (${selectedCount})`
        : `Download Playlist (${selectedCount})`
      : isAr
        ? `تحميل الألبوم (${selectedCount})`
        : `Download Album (${selectedCount})`;

    const destinationHint = isPlaylist
      ? isAr
        ? 'سيُحفظ تلقائياً في المكتبة ← قوائم التشغيل مع الغلاف الأصلي والترتيب الكامل'
        : 'Saved automatically inside Library → Playlists with official HD cover & track order'
      : isAr
        ? 'سيُحفظ تلقائياً في المكتبة ← الألبومات مع الغلاف الأصلي والترتيب الكامل'
        : 'Saved automatically inside Library → Albums with official HD cover & track order';

    const renderTrackItem = ({ item }: { item: ResolvedCollectionTrack }) => {
      const checked = selectedIds.has(item.contentId);
      const isAlreadyDownloaded = downloadedSet.has(item.contentId);

      return (
        <TouchableOpacity
          activeOpacity={0.72}
          onPress={() => toggleTrack(item.contentId)}
          style={[
            styles.trackRow,
            {
              flexDirection: rowDirection,
              borderBottomColor: palette.hairline,
              opacity: checked ? 1 : 0.56,
            },
          ]}
        >
          <Ionicons
            name={checked ? 'checkmark-circle' : 'ellipse-outline'}
            size={20}
            color={checked ? palette.accent : palette.textMuted}
          />

          <Text style={[styles.trackNum, { color: palette.textMuted }]}>
            {item.trackNumber < 10 ? `0${item.trackNumber}` : String(item.trackNumber)}
          </Text>

          <View style={styles.trackMetaCol}>
            <Text
              style={[
                styles.trackTitle,
                { color: palette.textPrimary, textAlign, writingDirection },
              ]}
              numberOfLines={1}
            >
              {item.title}
            </Text>
            <Text
              style={[
                styles.trackArtist,
                { color: palette.textSecondary, textAlign, writingDirection },
              ]}
              numberOfLines={1}
            >
              {item.artist}
            </Text>
          </View>

          {isAlreadyDownloaded && (
            <Ionicons
              name="cloud-done-outline"
              size={15}
              color={palette.accent}
              style={{ marginHorizontal: 2 }}
            />
          )}

          <Text style={[styles.trackDur, { color: palette.textMuted }]}>
            {formatTrackDuration(item.durationMs)}
          </Text>
        </TouchableOpacity>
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
                maxHeight: Math.min(height * 0.88, 720),
                borderColor: palette.glassBorder,
                paddingBottom: Math.max(insets.bottom, 16) + 8,
              },
            ]}
          >
            <BlurView
              intensity={Platform.OS === 'ios' ? 78 : 42}
              tint={isDark ? 'systemMaterialDark' : 'systemMaterialLight'}
              style={StyleSheet.absoluteFill}
            />
            <View
              style={[
                StyleSheet.absoluteFill,
                {
                  backgroundColor: isDark
                    ? 'rgba(16, 18, 26, 0.82)'
                    : 'rgba(255, 255, 255, 0.90)',
                },
              ]}
            />

            {/* Drag Handle */}
            <View style={styles.handleWrap}>
              <View style={[styles.handleBar, { backgroundColor: palette.hairline }]} />
            </View>

            {/* Hero Header */}
            <View
              style={[
                styles.heroHeader,
                { flexDirection: rowDirection, borderBottomColor: palette.hairline },
              ]}
            >
              <View
                style={[
                  styles.coverWrap,
                  {
                    borderColor: palette.hairline,
                    backgroundColor: palette.surfaceSubtle,
                  },
                ]}
              >
                {collection.coverUrl ? (
                  <Image
                    source={{ uri: collection.coverUrl }}
                    style={StyleSheet.absoluteFill}
                    contentFit="cover"
                  />
                ) : (
                  <Ionicons name="albums-outline" size={30} color={palette.textMuted} />
                )}
              </View>

              <View style={styles.heroMetaCol}>
                <View style={[styles.badgeRow, { flexDirection: rowDirection }]}>
                  <View style={[styles.sourcePill, { backgroundColor: `${accent}22` }]}>
                    <Ionicons
                      name={(platformMeta?.icon as keyof typeof Ionicons.glyphMap) || 'musical-notes'}
                      size={11}
                      color={accent}
                    />
                    <Text style={[styles.sourcePillTxt, { color: accent }]}>
                      {isAr ? platformMeta?.nameAr || collection.platform : platformMeta?.name || collection.platform}
                    </Text>
                  </View>

                  <View style={[styles.kindPill, { backgroundColor: palette.surfaceSubtle }]}>
                    <Text style={[styles.kindPillTxt, { color: palette.textSecondary }]}>
                      {typeLabel}
                    </Text>
                  </View>

                  {Boolean(collection.year) && (
                    <Text style={[styles.metaSmall, { color: palette.textMuted }]}>
                      {collection.year}
                    </Text>
                  )}
                </View>

                <Text
                  style={[
                    styles.collectionTitle,
                    { color: palette.textPrimary, textAlign, writingDirection },
                  ]}
                  numberOfLines={2}
                >
                  {collection.title}
                </Text>

                <Text
                  style={[
                    styles.collectionSub,
                    { color: palette.textSecondary, textAlign, writingDirection },
                  ]}
                  numberOfLines={1}
                >
                  {[
                    collection.artist,
                    isAr ? `${totalCount} أغنية` : `${totalCount} songs`,
                    formatTotalDuration(collection.totalDurationMs, isAr),
                  ]
                    .filter(Boolean)
                    .join(' • ')}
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

            {/* Destination Banner */}
            <View
              style={[
                styles.destBanner,
                {
                  flexDirection: rowDirection,
                  backgroundColor: palette.accentSoft,
                  borderColor: `${palette.accent}35`,
                },
              ]}
            >
              <Ionicons
                name={isPlaylist ? 'list-circle-outline' : 'disc-outline'}
                size={16}
                color={palette.accent}
              />
              <Text
                style={[
                  styles.destBannerTxt,
                  { color: palette.textSecondary, textAlign, writingDirection },
                ]}
                numberOfLines={2}
              >
                {destinationHint}
              </Text>
            </View>

            {/* Select All Bar */}
            <View
              style={[
                styles.selectBar,
                { flexDirection: rowDirection, borderBottomColor: palette.hairline },
              ]}
            >
              <TouchableOpacity
                activeOpacity={0.75}
                onPress={toggleAll}
                style={[styles.selectAllBtn, { flexDirection: rowDirection }]}
              >
                <Ionicons
                  name={allSelected ? 'checkbox' : 'square-outline'}
                  size={18}
                  color={palette.accent}
                />
                <Text style={[styles.selectAllTxt, { color: palette.accent }]}>
                  {allSelected
                    ? isAr
                      ? 'إلغاء تحديد الكل'
                      : 'Deselect All'
                    : isAr
                      ? 'تحديد الكل'
                      : 'Select All'}
                </Text>
              </TouchableOpacity>

              <Text style={[styles.selectedCounter, { color: palette.textMuted }]}>
                {isAr
                  ? `المحدد: ${selectedCount} من ${totalCount}`
                  : `${selectedCount} of ${totalCount} selected`}
              </Text>
            </View>

            {/* Virtualized Ordered Tracklist */}
            <FlatList
              data={collection.tracks}
              keyExtractor={(item) => item.contentId}
              renderItem={renderTrackItem}
              showsVerticalScrollIndicator={false}
              initialNumToRender={16}
              maxToRenderPerBatch={16}
              windowSize={7}
              style={styles.trackList}
              contentContainerStyle={styles.trackListContent}
            />

            {/* Primary CTA */}
            <View style={styles.footerWrap}>
              <TouchableOpacity
                activeOpacity={0.85}
                disabled={selectedCount === 0}
                onPress={handleConfirm}
                style={[
                  styles.primaryCta,
                  {
                    backgroundColor: selectedCount > 0 ? palette.accent : palette.hairline,
                    flexDirection: rowDirection,
                  },
                ]}
              >
                <Ionicons
                  name="arrow-down-circle"
                  size={20}
                  color={selectedCount > 0 ? '#FFFFFF' : palette.textMuted}
                />
                <Text
                  style={[
                    styles.primaryCtaTxt,
                    { color: selectedCount > 0 ? '#FFFFFF' : palette.textMuted },
                  ]}
                  numberOfLines={1}
                >
                  {ctaLabel}
                </Text>
              </TouchableOpacity>
            </View>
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
    paddingBottom: 6,
  },
  handleBar: {
    width: 38,
    height: 4,
    borderRadius: 2,
  },
  heroHeader: {
    paddingHorizontal: 16,
    paddingBottom: 14,
    paddingTop: 4,
    borderBottomWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    gap: 12,
  },
  coverWrap: {
    width: 74,
    height: 74,
    borderRadius: 14,
    overflow: 'hidden',
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  heroMetaCol: {
    flex: 1,
    gap: 4,
  },
  badgeRow: {
    alignItems: 'center',
    gap: 6,
    flexWrap: 'wrap',
  },
  sourcePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 7,
    paddingVertical: 2.5,
    borderRadius: 8,
  },
  sourcePillTxt: {
    fontSize: 11,
    fontWeight: '700',
  },
  kindPill: {
    paddingHorizontal: 7,
    paddingVertical: 2.5,
    borderRadius: 8,
  },
  kindPillTxt: {
    fontSize: 11,
    fontWeight: '600',
  },
  metaSmall: {
    fontSize: 11,
    fontWeight: '600',
  },
  collectionTitle: {
    fontSize: 16,
    fontWeight: '800',
    letterSpacing: -0.2,
    lineHeight: 21,
  },
  collectionSub: {
    fontSize: 12.5,
    fontWeight: '500',
  },
  closeBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
    alignSelf: 'flex-start',
  },
  destBanner: {
    marginHorizontal: 16,
    marginTop: 10,
    paddingHorizontal: 11,
    paddingVertical: 8,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    gap: 8,
  },
  destBannerTxt: {
    flex: 1,
    fontSize: 11.5,
    fontWeight: '600',
    lineHeight: 16,
  },
  selectBar: {
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  selectAllBtn: {
    alignItems: 'center',
    gap: 6,
  },
  selectAllTxt: {
    fontSize: 13,
    fontWeight: '700',
  },
  selectedCounter: {
    fontSize: 12,
    fontWeight: '600',
  },
  trackList: {
    maxHeight: 310,
  },
  trackListContent: {
    paddingHorizontal: 16,
    paddingBottom: 6,
  },
  trackRow: {
    minHeight: 52,
    paddingVertical: 8,
    alignItems: 'center',
    gap: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  trackNum: {
    width: 22,
    fontSize: 12,
    fontWeight: '700',
    textAlign: 'center',
  },
  trackMetaCol: {
    flex: 1,
    gap: 2,
  },
  trackTitle: {
    fontSize: 14,
    fontWeight: '600',
  },
  trackArtist: {
    fontSize: 12,
    fontWeight: '400',
  },
  trackDur: {
    fontSize: 11.5,
    fontWeight: '600',
  },
  footerWrap: {
    paddingHorizontal: 16,
    paddingTop: 10,
  },
  primaryCta: {
    height: 50,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 16,
  },
  primaryCtaTxt: {
    fontSize: 15.5,
    fontWeight: '800',
  },
});

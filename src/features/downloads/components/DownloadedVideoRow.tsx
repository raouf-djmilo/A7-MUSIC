import React, { useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { CachedArtwork } from '../../music/components/CachedArtwork';
import { getUniversalStudioArtworkSource } from '../../../utils/artworkHelper';
import { ToastManager } from '../../../components/InAppToast';
import {
  downloadService,
  type DownloadedTrack,
} from '../../../services/downloadService';
import type { LibraryPalette } from '../../library/types/library.types';
import { getPlatformMeta } from '../core/platformMetadata';
import { inferSourcePlatform } from '../core/sourceMetadataStore';

export interface DownloadedVideoRowProps {
  item: DownloadedTrack;
  isDark: boolean;
  isAr: boolean;
  palette: LibraryPalette;
  selectable?: boolean;
  selected?: boolean;
  showDivider?: boolean;
  onPress: () => void;
  onMorePress: () => void;
}

/**
 * Dedicated Video Card Row for the Downloaded -> Videos tab:
 * - Widescreen video preview thumbnail with play overlay & quality pill
 * - Platform badge (TikTok, X, Pinterest, YouTube) + file size
 * - 1-tap Save to iPhone Photos button right on the row
 */
export const DownloadedVideoRow: React.FC<DownloadedVideoRowProps> = React.memo(
  ({
    item,
    isDark,
    isAr,
    palette,
    selectable = false,
    selected = false,
    showDivider = true,
    onPress,
    onMorePress,
  }) => {
    const [exporting, setExporting] = useState(false);

    const rowDirection = isAr ? 'row-reverse' : 'row';
    const textAlign = isAr ? 'right' : 'left';
    const writingDirection = isAr ? 'rtl' : 'ltr';

    const platformId = item.sourcePlatform || inferSourcePlatform(item);
    const platformMeta = getPlatformMeta(platformId);
    const accent = platformMeta?.accentColor || palette.accent;
    const qualityShort = item.videoQualityLabel
      ? item.videoQualityLabel.split(' ')[0]
      : 'MP4';

    const handleQuickSaveToPhotos = async () => {
      if (exporting) return;
      setExporting(true);
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
      try {
        await downloadService.exportDownloadedVideoToPhotos(item);
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
        ToastManager.show({
          title: isAr ? 'تم الحفظ في الصور' : 'Saved to Photos',
          subtitle: item.title,
          icon: 'images-outline',
          duration: 2400,
        });
      } catch (err: any) {
        ToastManager.show({
          title: isAr ? 'تعذر الحفظ في الصور' : 'Could Not Save',
          subtitle: String(err?.message || ''),
          icon: 'alert-circle-outline',
          duration: 2800,
        });
      } finally {
        setExporting(false);
      }
    };

    const subtitleParts = [
      item.artist,
      isAr ? platformMeta?.nameAr : platformMeta?.name,
      item.fileSizeMB,
    ].filter(Boolean);

    return (
      <View>
        <TouchableOpacity
          activeOpacity={0.72}
          onPress={onPress}
          style={[styles.row, { flexDirection: rowDirection }]}
        >
          {selectable && (
            <Ionicons
              name={selected ? 'checkmark-circle' : 'ellipse-outline'}
              size={22}
              color={selected ? palette.accent : palette.textMuted}
            />
          )}

          {/* Video Thumbnail with Play Overlay & Quality Badge */}
          <View
            style={[
              styles.videoThumbWrap,
              {
                borderColor: palette.hairline,
                backgroundColor: palette.surfaceSubtle,
              },
            ]}
          >
            <CachedArtwork
              source={getUniversalStudioArtworkSource(
                item.artworkLocalUri || item.thumbnail,
                item.title,
                item.artist,
                item.videoId,
                { targetSize: 256 }
              )}
              uri={item.artworkLocalUri || item.thumbnail}
              recyclingKey={`dl-vid-${item.videoId}`}
              style={styles.videoThumb}
              borderRadius={9}
              isDark={isDark}
              allowDownscaling={true}
              fallbackIcon="videocam-outline"
              fallbackIconSize={20}
            />
            <View style={styles.playOverlay}>
              <Ionicons name="play" size={14} color="#FFFFFF" />
            </View>
            <View style={styles.qualityOverlayBadge}>
              <Text style={styles.qualityOverlayTxt}>{qualityShort}</Text>
            </View>
          </View>

          {/* Meta Column */}
          <View style={styles.metaCol}>
            <Text
              style={[
                styles.title,
                { color: palette.textPrimary, textAlign, writingDirection },
              ]}
              numberOfLines={1}
            >
              {item.title}
            </Text>

            <View style={[styles.subRow, { flexDirection: rowDirection }]}>
              {platformMeta && (
                <View style={[styles.platDot, { backgroundColor: accent }]} />
              )}
              <Text
                style={[
                  styles.subtitle,
                  { color: palette.textSecondary, textAlign, writingDirection },
                ]}
                numberOfLines={1}
              >
                {subtitleParts.join(' • ')}
              </Text>
            </View>
          </View>

          {/* Quick Save to Photos Button (hidden during multi-select) */}
          {!selectable && (
            <>
              <TouchableOpacity
                activeOpacity={0.75}
                onPress={(e) => {
                  e?.stopPropagation?.();
                  handleQuickSaveToPhotos();
                }}
                hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
                style={[styles.photosBtn, { backgroundColor: palette.surfaceSubtle }]}
                accessibilityLabel={isAr ? 'حفظ في الصور' : 'Save to Photos'}
              >
                {exporting ? (
                  <ActivityIndicator size="small" color={palette.accent} />
                ) : (
                  <Ionicons name="images-outline" size={16} color={palette.accent} />
                )}
              </TouchableOpacity>

              <TouchableOpacity
                activeOpacity={0.72}
                onPress={(e) => {
                  e?.stopPropagation?.();
                  onMorePress();
                }}
                hitSlop={{ top: 10, bottom: 10, left: 8, right: 8 }}
                style={styles.moreBtn}
              >
                <Ionicons name="ellipsis-horizontal" size={18} color={palette.textMuted} />
              </TouchableOpacity>
            </>
          )}
        </TouchableOpacity>

        {showDivider && (
          <View
            style={[
              styles.hairline,
              {
                backgroundColor: palette.hairline,
                marginLeft: isAr ? 0 : 88,
                marginRight: isAr ? 88 : 0,
              },
            ]}
          />
        )}
      </View>
    );
  }
);

const styles = StyleSheet.create({
  row: {
    minHeight: 68,
    paddingVertical: 9,
    alignItems: 'center',
    gap: 12,
  },
  videoThumbWrap: {
    width: 76,
    height: 48,
    borderRadius: 9,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
    position: 'relative',
  },
  videoThumb: {
    width: 76,
    height: 48,
  },
  playOverlay: {
    position: 'absolute',
    top: '50%',
    left: '50%',
    marginTop: -12,
    marginLeft: -12,
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: 'rgba(0, 0, 0, 0.56)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  qualityOverlayBadge: {
    position: 'absolute',
    bottom: 3,
    right: 3,
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 5,
    backgroundColor: 'rgba(0, 0, 0, 0.72)',
  },
  qualityOverlayTxt: {
    color: '#FFFFFF',
    fontSize: 9,
    fontWeight: '800',
  },
  metaCol: {
    flex: 1,
    justifyContent: 'center',
    gap: 3,
  },
  title: {
    fontSize: 15,
    fontWeight: '600',
    letterSpacing: -0.2,
  },
  subRow: {
    alignItems: 'center',
    gap: 6,
  },
  platDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  subtitle: {
    flex: 1,
    fontSize: 12.5,
    fontWeight: '400',
  },
  photosBtn: {
    width: 32,
    height: 32,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  moreBtn: {
    padding: 6,
  },
  hairline: {
    height: StyleSheet.hairlineWidth,
  },
});

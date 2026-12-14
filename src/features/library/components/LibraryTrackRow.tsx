import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { CachedArtwork } from '../../music/components/CachedArtwork';
import { getUniversalStudioArtworkSource } from '../../../utils/artworkHelper';
import { cleanArtistName } from '../../../services/youtubeMusicService';
import type { LibraryPalette } from '../types/library.types';

export interface LibraryTrackRowProps {
  title: string;
  subtitle?: string;
  artworkUri?: string | null;
  videoId?: string;
  indexNumber?: number;
  showArtwork?: boolean;
  isCurrent?: boolean;
  isPlaying?: boolean;
  selectable?: boolean;
  selected?: boolean;
  isAr: boolean;
  isDark: boolean;
  palette: LibraryPalette;
  showDivider?: boolean;
  trailingAccessory?: React.ReactNode;
  onPress: () => void;
  onMorePress?: () => void;
}

/**
 * Clean simple A7 MUSIC Library track row:
 * - Clean neutral grey selection highlight (never Apple Music red)
 * - Blue Sky accents for active indicators & multi-select checkmarks
 * - Hairline separator aligned past artwork thumbnail
 */
export const LibraryTrackRow: React.FC<LibraryTrackRowProps> = React.memo(
  ({
    title,
    subtitle,
    artworkUri,
    videoId,
    indexNumber,
    showArtwork = true,
    isCurrent = false,
    isPlaying = false,
    selectable = false,
    selected = false,
    isAr,
    isDark,
    palette,
    showDivider = true,
    trailingAccessory,
    onPress,
    onMorePress,
  }) => {
    const rowDirection = isAr ? 'row-reverse' : 'row';
    const textAlign = isAr ? 'right' : 'left';
    const writingDirection = isAr ? 'rtl' : 'ltr';

    const artSource = showArtwork
      ? getUniversalStudioArtworkSource(artworkUri, title, subtitle || '', videoId, { targetSize: 200 })
      : null;

    const dividerIndent =
      (selectable ? 34 : 0) +
      (showArtwork ? (indexNumber !== undefined ? 88 : 64) : indexNumber !== undefined ? 34 : 0);

    const rowBg =
      selectable && selected
        ? palette.activeHighlight
        : isCurrent
          ? palette.activeHighlight
          : 'transparent';

    return (
      <View>
        <TouchableOpacity
          activeOpacity={0.72}
          onPress={onPress}
          style={[
            styles.row,
            {
              flexDirection: rowDirection,
              backgroundColor: rowBg,
            },
          ]}
        >
          {selectable && (
            <View style={styles.selectCol}>
              <Ionicons
                name={selected ? 'checkmark-circle' : 'ellipse-outline'}
                size={22}
                color={selected ? palette.accent : palette.textMuted}
              />
            </View>
          )}

          {indexNumber !== undefined && (
            <View style={styles.indexCol}>
              {isCurrent ? (
                <Ionicons
                  name={isPlaying ? 'volume-high' : 'pause'}
                  size={15}
                  color={palette.accent}
                />
              ) : (
                <Text style={[styles.indexText, { color: palette.textMuted }]}>
                  {indexNumber}
                </Text>
              )}
            </View>
          )}

          {showArtwork && (
            <View style={[styles.thumbWrap, { borderColor: palette.hairline }]}>
              <CachedArtwork
                source={artSource}
                uri={artworkUri}
                title={title}
                artist={subtitle}
                videoId={videoId}
                recyclingKey={videoId ? `lib-row-${videoId}` : undefined}
                style={styles.thumb}
                borderRadius={6}
                isDark={isDark}
                allowDownscaling={true}
                fallbackIcon="musical-note"
                fallbackIconSize={18}
              />
            </View>
          )}

          <View style={styles.textCol}>
            <Text
              style={[
                styles.title,
                {
                  color: palette.textPrimary,
                  fontWeight: isCurrent ? '700' : '600',
                  textAlign,
                  writingDirection,
                },
              ]}
              numberOfLines={1}
            >
              {title}
            </Text>
            {Boolean(subtitle) && (
              <Text
                style={[
                  styles.subtitle,
                  {
                    color: palette.textSecondary,
                    textAlign,
                    writingDirection,
                  },
                ]}
                numberOfLines={1}
              >
                {cleanArtistName(subtitle || '') || subtitle}
              </Text>
            )}
          </View>

          {!selectable && trailingAccessory}

          {!selectable && onMorePress && (
            <TouchableOpacity
              onPress={(e) => {
                e?.stopPropagation?.();
                onMorePress();
              }}
              hitSlop={{ top: 12, bottom: 12, left: 10, right: 10 }}
              style={styles.moreBtn}
            >
              <Ionicons
                name="ellipsis-horizontal"
                size={18}
                color={palette.textMuted}
              />
            </TouchableOpacity>
          )}
        </TouchableOpacity>

        {showDivider && (
          <View
            style={[
              styles.hairline,
              {
                backgroundColor: palette.hairline,
                marginLeft: isAr ? 0 : dividerIndent,
                marginRight: isAr ? dividerIndent : 0,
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
    minHeight: 62,
    paddingVertical: 8,
    paddingHorizontal: 6,
    borderRadius: 12,
    alignItems: 'center',
    gap: 12,
  },
  selectCol: {
    width: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  indexCol: {
    width: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  indexText: {
    fontSize: 13.5,
    fontWeight: '600',
  },
  thumbWrap: {
    width: 48,
    height: 48,
    borderRadius: 8,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  thumb: {
    width: 48,
    height: 48,
  },
  textCol: {
    flex: 1,
    justifyContent: 'center',
    gap: 2,
  },
  title: {
    fontSize: 15.5,
    letterSpacing: -0.2,
  },
  subtitle: {
    fontSize: 13,
    fontWeight: '400',
  },
  moreBtn: {
    padding: 6,
  },
  hairline: {
    height: StyleSheet.hairlineWidth,
  },
});

export default LibraryTrackRow;

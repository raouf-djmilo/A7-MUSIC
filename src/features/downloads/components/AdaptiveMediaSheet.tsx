import React, { useEffect, useMemo, useState } from 'react';
import {
  Modal,
  Platform,
  Pressable,
  ScrollView,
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
import type { DownloadMediaMode } from '../../../services/downloadService';
import type { LibraryPalette } from '../../library/types/library.types';
import { getPlatformMeta } from '../core/platformMetadata';
import { buildDownloadGlassTokens } from '../theme/downloadGlassTokens';
import type {
  ResolvedLinkMedia,
  SaveDestination,
  VideoQualityVariant,
} from '../types/universalDownload.types';

export interface AdaptiveMediaSheetProps {
  visible: boolean;
  media: ResolvedLinkMedia | null;
  isDark: boolean;
  isAr: boolean;
  palette: LibraryPalette;
  onClose: () => void;
  onConfirmDownload: (params: {
    media: ResolvedLinkMedia;
    mode: DownloadMediaMode;
    selectedVideoVariant?: VideoQualityVariant | null;
    saveDestination: SaveDestination;
  }) => void;
}

function formatDurationMs(ms: number): string {
  const totalSec = Math.max(0, Math.round((ms || 0) / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${s < 10 ? '0' : ''}${s}`;
}

/**
 * Minimalist Apple Liquid Glass Download Sheet (Light & Dark Mode calibrated):
 * - Zero verbose paragraphs: cover art, single-line title, platform badge
 * - Compact icon-only Video / Audio toggle (automatically hidden for audio-only links)
 * - Compact 3-way Save Destination bar for video (Photos • Files • Both)
 * - Direct .m4a + official cover art save into A7 Music Library for audio
 */
export const AdaptiveMediaSheet: React.FC<AdaptiveMediaSheetProps> = React.memo(
  ({ visible, media, isDark, isAr, onClose, onConfirmDownload }) => {
    const insets = useSafeAreaInsets();
    const { width, height } = useWindowDimensions();
    const isLandscape = width > height;

    const [activeModeTab, setActiveModeTab] = useState<'video' | 'audio'>('video');
    const [selectedVideoId, setSelectedVideoId] = useState<string>('');
    const [saveDestination, setSaveDestination] = useState<SaveDestination>('photos');

    useEffect(() => {
      if (!media) return;
      if (media.contentKind === 'music_only' || media.videoVariants.length === 0) {
        setActiveModeTab('audio');
        setSelectedVideoId('');
        setSaveDestination('library');
      } else {
        setActiveModeTab('video');
        setSelectedVideoId(media.videoVariants[0]?.id || '');
        setSaveDestination('photos');
      }
    }, [media]);

    const platformMeta = useMemo(
      () => getPlatformMeta(media?.platform),
      [media?.platform]
    );

    const glass = useMemo(
      () => buildDownloadGlassTokens(isDark, media?.platform, platformMeta?.accentColor),
      [isDark, media?.platform, platformMeta?.accentColor]
    );

    if (!visible || !media) return null;

    const isMusicOnly = media.contentKind === 'music_only' || media.videoVariants.length === 0;
    const isAudioSelected = isMusicOnly || activeModeTab === 'audio';
    const rowDirection = isAr ? 'row-reverse' : 'row';
    const textAlign = isAr ? 'right' : 'left';
    const writingDirection = isAr ? 'rtl' : 'ltr';

    const selectedVideoVariant =
      media.videoVariants.find((v) => v.id === selectedVideoId) || media.videoVariants[0] || null;

    const handleConfirm = () => {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
      if (isAudioSelected) {
        onConfirmDownload({
          media,
          mode: 'audio',
          selectedVideoVariant: null,
          saveDestination: 'library',
        });
      } else {
        onConfirmDownload({
          media,
          mode: 'video',
          selectedVideoVariant,
          saveDestination,
        });
      }
    };

    const videoDestinations: Array<{
      id: SaveDestination;
      label: string;
      icon: keyof typeof Ionicons.glyphMap;
    }> = [
      { id: 'photos', label: isAr ? 'الصور' : 'Photos', icon: 'images-outline' },
      { id: 'files', label: isAr ? 'الملفات' : 'Files', icon: 'folder-outline' },
      { id: 'both', label: isAr ? 'كلاهما' : 'Both', icon: 'layers-outline' },
    ];

    const audioFormatChip = media.bestAudio?.bitrateKbps
      ? `M4A • ${media.bestAudio.bitrateKbps} kbps`
      : 'M4A • AAC';

    const primaryButtonLabel = isAudioSelected
      ? isAr
        ? 'تحميل الصوت'
        : 'Download Audio'
      : isAr
        ? `تحميل ${selectedVideoVariant?.shortLabel || 'HD'}`
        : `Download ${selectedVideoVariant?.shortLabel || 'HD'}`;

    return (
      <Modal
        visible={visible}
        transparent
        animationType="fade"
        supportedOrientations={['portrait', 'landscape', 'landscape-left', 'landscape-right']}
        onRequestClose={onClose}
      >
        <Pressable
          style={[styles.backdrop, { backgroundColor: glass.backdropScrim }]}
          onPress={onClose}
        >
          <Pressable
            onPress={(e) => e.stopPropagation()}
            style={[
              styles.sheet,
              {
                maxWidth: isLandscape ? 460 : 420,
                width: '100%',
                alignSelf: 'center',
                borderColor: glass.sheetBorder,
                paddingTop: 18,
                paddingBottom: 18,
              },
            ]}
          >
            <BlurView
              intensity={glass.blurIntensity}
              tint={glass.blurTint}
              style={StyleSheet.absoluteFill}
            />
            <View
              style={[
                StyleSheet.absoluteFill,
                { backgroundColor: glass.sheetFill },
              ]}
            />
            {/* Specular Liquid Glass Top Edge */}
            <View
              pointerEvents="none"
              style={[styles.topSpecularLine, { backgroundColor: glass.sheetTopHighlight }]}
            />

            {/* Compact Media Preview Row (Cover + 1-Line Title + Platform Badge) */}
            <View style={[styles.headerRow, { flexDirection: rowDirection }]}>
              <View
                style={[
                  styles.coverWrap,
                  {
                    backgroundColor: glass.controlBg,
                    borderColor: glass.controlBorder,
                  },
                ]}
              >
                {media.thumbnail ? (
                  <Image
                    source={{ uri: media.thumbnail }}
                    style={StyleSheet.absoluteFill}
                    contentFit="cover"
                  />
                ) : (
                  <Ionicons
                    name={isAudioSelected ? 'musical-notes' : 'videocam'}
                    size={24}
                    color={glass.textMuted}
                  />
                )}
              </View>

              <View style={styles.metaCol}>
                <View style={[styles.badgeLine, { flexDirection: rowDirection }]}>
                  <View
                    style={[
                      styles.platformPill,
                      {
                        backgroundColor: glass.accentSoft,
                        borderColor: `${glass.accent}40`,
                      },
                    ]}
                  >
                    <Ionicons
                      name={(platformMeta?.icon as keyof typeof Ionicons.glyphMap) || 'link'}
                      size={11}
                      color={glass.accent}
                    />
                    <Text style={[styles.platformPillTxt, { color: glass.accent }]}>
                      {isAr ? platformMeta?.nameAr || media.platform : platformMeta?.name || media.platform}
                    </Text>
                  </View>

                  {media.durationMs > 0 && (
                    <Text style={[styles.durationTxt, { color: glass.textMuted }]}>
                      {formatDurationMs(media.durationMs)}
                    </Text>
                  )}
                </View>

                <Text
                  style={[
                    styles.title,
                    { color: glass.textPrimary, textAlign, writingDirection },
                  ]}
                  numberOfLines={1}
                >
                  {media.title}
                </Text>

                <Text
                  style={[
                    styles.artist,
                    { color: glass.textSecondary, textAlign, writingDirection },
                  ]}
                  numberOfLines={1}
                >
                  {media.artist}
                </Text>
              </View>

              <TouchableOpacity
                onPress={onClose}
                hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                style={[styles.closeBtn, { backgroundColor: glass.closeBg }]}
              >
                <Ionicons name="close" size={16} color={glass.textSecondary} />
              </TouchableOpacity>
            </View>

            {/* Controls Stack */}
            <View style={styles.controlsStack}>
              {/* Icon-Only Mode Toggle ([ 📹 | ♫ ]) — hidden automatically for Music-Only links */}
              {!isMusicOnly && media.bestAudio ? (
                <View style={styles.modeToggleRow}>
                  <View
                    style={[
                      styles.modePillTrack,
                      {
                        backgroundColor: glass.pillTrackBg,
                        borderColor: glass.pillTrackBorder,
                      },
                    ]}
                  >
                    <TouchableOpacity
                      activeOpacity={0.82}
                      onPress={() => {
                        if (activeModeTab !== 'video') {
                          Haptics.selectionAsync().catch(() => {});
                          setActiveModeTab('video');
                          setSaveDestination((prev) => (prev === 'library' ? 'photos' : prev));
                        }
                      }}
                      style={[
                        styles.modeIconTab,
                        activeModeTab === 'video' && [
                          styles.modeIconTabActive,
                          {
                            backgroundColor: glass.pillActiveBg,
                            borderColor: glass.pillActiveBorder,
                          },
                        ],
                      ]}
                      accessibilityLabel="Video"
                    >
                      <Ionicons
                        name="videocam"
                        size={18}
                        color={activeModeTab === 'video' ? glass.textPrimary : glass.textMuted}
                      />
                    </TouchableOpacity>

                    <TouchableOpacity
                      activeOpacity={0.82}
                      onPress={() => {
                        if (activeModeTab !== 'audio') {
                          Haptics.selectionAsync().catch(() => {});
                          setActiveModeTab('audio');
                        }
                      }}
                      style={[
                        styles.modeIconTab,
                        activeModeTab === 'audio' && [
                          styles.modeIconTabActive,
                          {
                            backgroundColor: glass.pillActiveBg,
                            borderColor: glass.pillActiveBorder,
                          },
                        ],
                      ]}
                      accessibilityLabel="Audio"
                    >
                      <Ionicons
                        name="musical-notes"
                        size={18}
                        color={activeModeTab === 'audio' ? glass.textPrimary : glass.textMuted}
                      />
                    </TouchableOpacity>
                  </View>

                  <View
                    style={[
                      styles.formatTag,
                      {
                        backgroundColor: glass.controlBg,
                        borderColor: glass.controlBorder,
                      },
                    ]}
                  >
                    <Text style={[styles.formatTagTxt, { color: glass.textSecondary }]}>
                      {activeModeTab === 'video'
                        ? selectedVideoVariant?.shortLabel || 'HD MP4'
                        : audioFormatChip}
                    </Text>
                  </View>
                </View>
              ) : (
                /* Music-Only compact badge row */
                <View style={[styles.musicOnlyBar, { flexDirection: rowDirection }]}>
                  <View
                    style={[
                      styles.formatTag,
                      {
                        backgroundColor: glass.accentSoft,
                        borderColor: `${glass.accent}35`,
                      },
                    ]}
                  >
                    <Ionicons name="musical-notes" size={13} color={glass.accent} />
                    <Text style={[styles.formatTagTxt, { color: glass.accent }]}>
                      {audioFormatChip}
                    </Text>
                  </View>
                  <View
                    style={[
                      styles.formatTag,
                      {
                        backgroundColor: glass.controlBg,
                        borderColor: glass.controlBorder,
                      },
                    ]}
                  >
                    <Ionicons name="albums-outline" size={12} color={glass.textSecondary} />
                    <Text style={[styles.formatTagTxt, { color: glass.textSecondary }]}>
                      {isAr ? 'مكتبة A7' : 'A7 Library'}
                    </Text>
                  </View>
                </View>
              )}

              {/* Compact Video Quality Chips (only when Video mode & >1 resolution available) */}
              {!isAudioSelected && media.videoVariants.length > 1 && (
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={[
                    styles.qualityRow,
                    isAr && { flexDirection: 'row-reverse' },
                  ]}
                >
                  {media.videoVariants.slice(0, 5).map((variant) => {
                    const selected = selectedVideoVariant?.id === variant.id;
                    return (
                      <TouchableOpacity
                        key={variant.id}
                        activeOpacity={0.78}
                        onPress={() => {
                          Haptics.selectionAsync().catch(() => {});
                          setSelectedVideoId(variant.id);
                        }}
                        style={[
                          styles.qualityChip,
                          {
                            backgroundColor: selected ? glass.accentSoft : glass.controlBg,
                            borderColor: selected ? glass.accent : glass.controlBorder,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.qualityChipTxt,
                            { color: selected ? glass.accent : glass.textSecondary },
                          ]}
                        >
                          {variant.shortLabel}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </ScrollView>
              )}

              {/* Triple Save Destination Bar for Video: Photos • Files • Both */}
              {!isAudioSelected && (
                <View style={[styles.destRow, { flexDirection: rowDirection }]}>
                  {videoDestinations.map((dest) => {
                    const active = saveDestination === dest.id;
                    return (
                      <TouchableOpacity
                        key={dest.id}
                        activeOpacity={0.78}
                        onPress={() => {
                          Haptics.selectionAsync().catch(() => {});
                          setSaveDestination(dest.id);
                        }}
                        style={[
                          styles.destPill,
                          {
                            backgroundColor: active ? glass.pillActiveBg : glass.controlBg,
                            borderColor: active ? glass.accent : glass.controlBorder,
                          },
                        ]}
                      >
                        <Ionicons
                          name={dest.icon}
                          size={16}
                          color={active ? glass.accent : glass.textSecondary}
                        />
                        <Text
                          style={[
                            styles.destPillTxt,
                            { color: active ? glass.textPrimary : glass.textSecondary },
                          ]}
                          numberOfLines={1}
                        >
                          {dest.label}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              )}

              {/* Single Clean Primary Download Button */}
              <TouchableOpacity
                activeOpacity={0.86}
                onPress={handleConfirm}
                style={[
                  styles.ctaBtn,
                  {
                    backgroundColor: glass.ctaBg,
                    flexDirection: rowDirection,
                  },
                ]}
              >
                <Ionicons
                  name={isAudioSelected ? 'musical-note' : 'arrow-down-circle'}
                  size={20}
                  color={glass.ctaText}
                />
                <Text style={[styles.ctaTxt, { color: glass.ctaText }]}>
                  {primaryButtonLabel}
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
    justifyContent: 'center',
    paddingHorizontal: 20,
  },
  sheet: {
    borderRadius: 26,
    borderCurve: 'continuous',
    borderWidth: 1,
    overflow: 'hidden',
    paddingHorizontal: 18,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 14 },
    shadowOpacity: 0.28,
    shadowRadius: 28,
    elevation: 16,
  },
  topSpecularLine: {
    position: 'absolute',
    top: 0,
    left: 28,
    right: 28,
    height: StyleSheet.hairlineWidth * 1.4,
    opacity: 0.65,
  },
  handleWrap: {
    alignItems: 'center',
    paddingTop: 10,
    paddingBottom: 12,
  },
  handleBar: {
    width: 36,
    height: 4,
    borderRadius: 2,
  },
  headerRow: {
    alignItems: 'center',
    gap: 12,
    paddingBottom: 14,
  },
  coverWrap: {
    width: 58,
    height: 58,
    borderRadius: 15,
    borderWidth: StyleSheet.hairlineWidth * 1.4,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  metaCol: {
    flex: 1,
    minWidth: 0,
    gap: 3,
  },
  badgeLine: {
    alignItems: 'center',
    gap: 7,
  },
  platformPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 2.5,
    borderRadius: 99,
    borderWidth: StyleSheet.hairlineWidth,
  },
  platformPillTxt: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: -0.1,
  },
  durationTxt: {
    fontSize: 11.5,
    fontWeight: '600',
  },
  title: {
    fontSize: 15.5,
    fontWeight: '700',
    letterSpacing: -0.25,
  },
  artist: {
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
  controlsStack: {
    gap: 12,
    paddingBottom: 4,
  },
  modeToggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  modePillTrack: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 3,
    borderRadius: 99,
    borderWidth: StyleSheet.hairlineWidth * 1.4,
    gap: 4,
  },
  modeIconTab: {
    width: 54,
    height: 34,
    borderRadius: 99,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'transparent',
  },
  modeIconTabActive: {
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.12,
    shadowRadius: 6,
    elevation: 2,
  },
  musicOnlyBar: {
    alignItems: 'center',
    gap: 8,
  },
  formatTag: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 99,
    borderWidth: StyleSheet.hairlineWidth * 1.2,
  },
  formatTagTxt: {
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: -0.1,
  },
  qualityRow: {
    gap: 8,
    paddingVertical: 1,
  },
  qualityChip: {
    paddingHorizontal: 13,
    paddingVertical: 7,
    borderRadius: 99,
    borderWidth: 1,
  },
  qualityChipTxt: {
    fontSize: 12.5,
    fontWeight: '700',
    letterSpacing: -0.1,
  },
  destRow: {
    gap: 8,
  },
  destPill: {
    flex: 1,
    height: 44,
    borderRadius: 15,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 8,
  },
  destPillTxt: {
    fontSize: 12.5,
    fontWeight: '700',
    letterSpacing: -0.1,
  },
  ctaBtn: {
    height: 50,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    marginTop: 2,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.2,
    shadowRadius: 12,
    elevation: 4,
  },
  ctaTxt: {
    fontSize: 15.5,
    fontWeight: '700',
    letterSpacing: -0.2,
  },
});

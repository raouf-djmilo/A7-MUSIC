import React, { useEffect, useState } from 'react';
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
import { LiquidGlassSegmentedControl } from '../../../components/liquidGlass/LiquidGlassSegmentedControl';
import type { DownloadMediaMode } from '../../../services/downloadService';
import type { LibraryPalette } from '../../library/types/library.types';
import { getPlatformMeta } from '../core/platformMetadata';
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
 * Adaptive Liquid Glass Quality Sheet:
 * - Music-only links (Spotify / YouTube Music): Automatically hides video controls and presents
 *   a single 1-tap Studio Master Raw Audio download directly into the Music (Audio) section.
 * - Video links (YouTube / TikTok / X / Pinterest): Displays all available video qualities
 *   (iOS-first H.264/HEVC MP4), Save Destination toggle (A7 Library / iPhone Photos / Both),
 *   plus a Raw Audio Only extraction tab that always auto-picks the highest raw audio bitrate.
 */
export const AdaptiveMediaSheet: React.FC<AdaptiveMediaSheetProps> = React.memo(
  ({ visible, media, isDark, isAr, palette, onClose, onConfirmDownload }) => {
    const insets = useSafeAreaInsets();
    const { width, height } = useWindowDimensions();
    const isLandscape = width > height;

    const [activeModeTab, setActiveModeTab] = useState<'video' | 'audio'>('video');
    const [selectedVideoId, setSelectedVideoId] = useState<string>('');
    const [saveDestination, setSaveDestination] = useState<SaveDestination>('library');

    useEffect(() => {
      if (!media) return;
      if (media.contentKind === 'music_only' || media.videoVariants.length === 0) {
        setActiveModeTab('audio');
        setSelectedVideoId('');
        setSaveDestination('library');
      } else {
        setActiveModeTab('video');
        setSelectedVideoId(media.videoVariants[0]?.id || '');
        setSaveDestination('library');
      }
    }, [media]);

    if (!visible || !media) return null;

    const isMusicOnly = media.contentKind === 'music_only' || media.videoVariants.length === 0;
    const platformMeta = getPlatformMeta(media.platform);
    const accent = platformMeta?.accentColor || palette.accent;
    const rowDirection = isAr ? 'row-reverse' : 'row';
    const textAlign = isAr ? 'right' : 'left';
    const writingDirection = isAr ? 'rtl' : 'ltr';

    const selectedVideoVariant =
      media.videoVariants.find((v) => v.id === selectedVideoId) || media.videoVariants[0] || null;

    const handleConfirm = () => {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
      if (isMusicOnly || activeModeTab === 'audio') {
        onConfirmDownload({
          media,
          mode: 'audio',
          selectedVideoVariant: null,
          saveDestination: saveDestination === 'files' ? 'files' : 'library',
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

    const destinationOptions: Array<{
      id: SaveDestination;
      label: string;
      icon: keyof typeof Ionicons.glyphMap;
    }> = [
      { id: 'library', label: isAr ? 'مكتبة A7' : 'A7 Library', icon: 'albums-outline' },
      { id: 'photos', label: isAr ? 'معرض الصور' : 'Photos', icon: 'images-outline' },
      { id: 'files', label: isAr ? 'الملفات' : 'Files', icon: 'folder-outline' },
      { id: 'both', label: isAr ? 'المكتبة + الصور' : 'Library + Photos', icon: 'checkmark-done-outline' },
    ];

    const audioDestinationOptions: Array<{
      id: SaveDestination;
      label: string;
      icon: keyof typeof Ionicons.glyphMap;
    }> = [
      { id: 'library', label: isAr ? 'مكتبة A7' : 'A7 Library', icon: 'musical-notes-outline' },
      { id: 'files', label: isAr ? 'حفظ في الملفات' : 'Save to Files', icon: 'folder-outline' },
    ];

    const primaryCtaLabel =
      isMusicOnly || activeModeTab === 'audio'
        ? saveDestination === 'files'
          ? isAr
            ? 'حفظ الصوت الخام في الملفات'
            : 'Save Raw Audio to Files'
          : isAr
            ? 'تحميل بأعلى جودة صوت خام'
            : 'Download Highest Raw Audio'
        : saveDestination === 'photos'
          ? isAr
            ? `حفظ في معرض الصور (${selectedVideoVariant?.shortLabel || 'HD'})`
            : `Save to iPhone Photos (${selectedVideoVariant?.shortLabel || 'HD'})`
          : saveDestination === 'files'
            ? isAr
              ? `حفظ في تطبيق الملفات (${selectedVideoVariant?.shortLabel || 'HD'})`
              : `Save to Files (${selectedVideoVariant?.shortLabel || 'HD'})`
            : saveDestination === 'both'
              ? isAr
                ? `تحميل وحفظ في الصور (${selectedVideoVariant?.shortLabel || 'HD'})`
                : `Download & Save to Photos (${selectedVideoVariant?.shortLabel || 'HD'})`
              : isAr
                ? `تحميل الفيديو (${selectedVideoVariant?.shortLabel || 'HD'})`
                : `Download Video (${selectedVideoVariant?.shortLabel || 'HD'})`;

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
                maxWidth: isLandscape ? 490 : undefined,
                width: isLandscape ? '88%' : '100%',
                alignSelf: isLandscape ? 'center' : 'stretch',
                maxHeight: Math.min(height * 0.86, 680),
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
                    ? 'rgba(16, 18, 26, 0.78)'
                    : 'rgba(255, 255, 255, 0.88)',
                },
              ]}
            />

            {/* Drag Handle */}
            <View style={styles.handleWrap}>
              <View style={[styles.handleBar, { backgroundColor: palette.hairline }]} />
            </View>

            {/* Media Preview Header */}
            <View
              style={[
                styles.previewHeader,
                { flexDirection: rowDirection, borderBottomColor: palette.hairline },
              ]}
            >
              <View
                style={[
                  styles.thumbWrap,
                  {
                    width: isMusicOnly ? 64 : 74,
                    height: isMusicOnly ? 64 : 56,
                    borderColor: palette.hairline,
                    backgroundColor: palette.surfaceSubtle,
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
                    name={isMusicOnly ? 'musical-notes' : 'videocam'}
                    size={26}
                    color={palette.textMuted}
                  />
                )}
              </View>

              <View style={styles.metaCol}>
                <View style={[styles.badgeRow, { flexDirection: rowDirection }]}>
                  <View style={[styles.sourcePill, { backgroundColor: `${accent}22` }]}>
                    <Ionicons
                      name={(platformMeta?.icon as keyof typeof Ionicons.glyphMap) || 'link'}
                      size={11}
                      color={accent}
                    />
                    <Text style={[styles.sourcePillTxt, { color: accent }]}>
                      {isAr ? platformMeta?.nameAr || media.platform : platformMeta?.name || media.platform}
                    </Text>
                  </View>

                  <View style={[styles.kindPill, { backgroundColor: palette.surfaceSubtle }]}>
                    <Text style={[styles.kindPillTxt, { color: palette.textSecondary }]}>
                      {isMusicOnly
                        ? isAr
                          ? 'موسيقى خام'
                          : 'Music Only'
                        : isAr
                          ? 'فيديو + صوت'
                          : 'Video & Audio'}
                    </Text>
                  </View>

                  {media.durationMs > 0 && (
                    <Text style={[styles.durationTxt, { color: palette.textMuted }]}>
                      {formatDurationMs(media.durationMs)}
                    </Text>
                  )}
                </View>

                <Text
                  style={[styles.mediaTitle, { color: palette.textPrimary, textAlign, writingDirection }]}
                  numberOfLines={2}
                >
                  {media.title}
                </Text>

                <Text
                  style={[styles.mediaArtist, { color: palette.textSecondary, textAlign, writingDirection }]}
                  numberOfLines={1}
                >
                  {media.artist}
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

            <ScrollView
              showsVerticalScrollIndicator={false}
              contentContainerStyle={styles.scrollBody}
            >
              {/* Mode Switcher — ONLY shown when video is available (hidden for Spotify / YT Music) */}
              {!isMusicOnly && media.bestAudio && (
                <View style={styles.modeSwitchWrap}>
                  <LiquidGlassSegmentedControl
                    options={[
                      isAr ? 'فيديو (جميع الجودات)' : 'Video (All Qualities)',
                      isAr ? 'صوت خام فقط' : 'Raw Audio Only',
                    ]}
                    selectedIndex={activeModeTab === 'video' ? 0 : 1}
                    onChange={(idx) => setActiveModeTab(idx === 0 ? 'video' : 'audio')}
                    height={40}
                  />
                </View>
              )}

              {/* VIDEO MODE: All Available Qualities + Destination */}
              {!isMusicOnly && activeModeTab === 'video' ? (
                <>
                  <Text
                    style={[
                      styles.sectionLabel,
                      { color: palette.textSecondary, textAlign, writingDirection },
                    ]}
                  >
                    {isAr ? 'اختر جودة الفيديو المتاحة' : 'Select Available Video Quality'}
                  </Text>

                  <View style={styles.variantsList}>
                    {media.videoVariants.map((variant) => {
                      const isSelected = selectedVideoVariant?.id === variant.id;
                      const codecLabel =
                        variant.codec === 'hevc'
                          ? 'HEVC MP4'
                          : variant.codec === 'h264' || variant.codec === 'mp4'
                            ? 'H.264 MP4'
                            : variant.codec.toUpperCase();

                      return (
                        <TouchableOpacity
                          key={variant.id}
                          activeOpacity={0.78}
                          onPress={() => {
                            Haptics.selectionAsync().catch(() => {});
                            setSelectedVideoId(variant.id);
                          }}
                          style={[
                            styles.variantRow,
                            {
                              flexDirection: rowDirection,
                              backgroundColor: isSelected
                                ? palette.accentSoft
                                : palette.surfaceSubtle,
                              borderColor: isSelected ? palette.accent : palette.hairline,
                            },
                          ]}
                        >
                          <View
                            style={[
                              styles.resBadge,
                              {
                                backgroundColor: isSelected
                                  ? palette.accent
                                  : isDark
                                    ? 'rgba(255,255,255,0.10)'
                                    : 'rgba(15,23,42,0.08)',
                              },
                            ]}
                          >
                            <Text
                              style={[
                                styles.resBadgeTxt,
                                { color: isSelected ? '#FFFFFF' : palette.textPrimary },
                              ]}
                            >
                              {variant.shortLabel}
                            </Text>
                          </View>

                          <View style={styles.variantInfoCol}>
                            <Text
                              style={[
                                styles.variantTitle,
                                { color: palette.textPrimary, textAlign, writingDirection },
                              ]}
                              numberOfLines={1}
                            >
                              {variant.label}
                            </Text>
                            <Text
                              style={[
                                styles.variantSub,
                                { color: palette.textSecondary, textAlign, writingDirection },
                              ]}
                              numberOfLines={1}
                            >
                              {[
                                codecLabel,
                                variant.fileSizeLabel,
                                variant.badge,
                              ]
                                .filter(Boolean)
                                .join(' • ')}
                            </Text>
                          </View>

                          <Ionicons
                            name={isSelected ? 'checkmark-circle' : 'ellipse-outline'}
                            size={21}
                            color={isSelected ? palette.accent : palette.textMuted}
                          />
                        </TouchableOpacity>
                      );
                    })}
                  </View>

                  {/* Save Destination Picker */}
                  <Text
                    style={[
                      styles.sectionLabel,
                      {
                        color: palette.textSecondary,
                        textAlign,
                        writingDirection,
                        marginTop: 14,
                      },
                    ]}
                  >
                    {isAr ? 'مكان الحفظ' : 'Save Destination'}
                  </Text>

                  <View style={[styles.destGrid, { flexDirection: rowDirection }]}>
                    {destinationOptions.map((opt) => {
                      const active = saveDestination === opt.id;
                      return (
                        <TouchableOpacity
                          key={opt.id}
                          activeOpacity={0.78}
                          onPress={() => {
                            Haptics.selectionAsync().catch(() => {});
                            setSaveDestination(opt.id);
                          }}
                          style={[
                            styles.destChip,
                            {
                              flexDirection: rowDirection,
                              backgroundColor: active
                                ? palette.accentSoft
                                : palette.surfaceSubtle,
                              borderColor: active ? palette.accent : palette.hairline,
                            },
                          ]}
                        >
                          <Ionicons
                            name={opt.icon}
                            size={15}
                            color={active ? palette.accent : palette.textSecondary}
                          />
                          <Text
                            style={[
                              styles.destChipTxt,
                              { color: active ? palette.accent : palette.textPrimary },
                            ]}
                            numberOfLines={1}
                          >
                            {opt.label}
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                  </View>
                </>
              ) : (
                /* MUSIC / RAW AUDIO MODE: Auto-Highest Raw Studio Master */
                <>
                  <View
                    style={[
                      styles.masterAudioCard,
                      {
                        backgroundColor: palette.accentSoft,
                        borderColor: `${palette.accent}55`,
                      },
                    ]}
                  >
                    <View style={[styles.masterTopRow, { flexDirection: rowDirection }]}>
                      <View style={[styles.masterIconCircle, { backgroundColor: palette.accent }]}>
                        <Ionicons name="sparkles" size={18} color="#FFFFFF" />
                      </View>
                      <View style={{ flex: 1 }}>
                        <Text
                          style={[
                            styles.masterTitle,
                            { color: palette.textPrimary, textAlign, writingDirection },
                          ]}
                        >
                          {isAr ? 'أعلى جودة صوت خام تلقائياً' : 'Highest Raw Quality Auto-Selected'}
                        </Text>
                        <Text
                          style={[
                            styles.masterQualityBadge,
                            { color: palette.accent, textAlign, writingDirection },
                          ]}
                        >
                          {media.bestAudio?.label || 'Raw M4A • Studio Master'}
                        </Text>
                      </View>
                    </View>

                    <Text
                      style={[
                        styles.masterNote,
                        { color: palette.textSecondary, textAlign, writingDirection },
                      ]}
                    >
                      {saveDestination === 'files'
                        ? isAr
                          ? 'سيتم حفظ ملف الصوت الخام بصيغته الأصلية مباشرة عبر نافذة تطبيق الملفات على هاتفك.'
                          : 'Exports the original raw audio file directly to your iPhone Files app or iCloud Drive.'
                        : isAr
                          ? 'يُحفظ المسار بصيغته الخام الأصلية بدون إعادة ضغط MP3، مع الغلاف والبيانات الوصفية مباشرة داخل قسم الموسيقى المحمّلة.'
                          : 'Saved directly in its original raw stream with zero lossy MP3 re-encoding, complete with HD artwork and tags inside Downloaded Music.'}
                    </Text>
                  </View>

                  <Text
                    style={[
                      styles.sectionLabel,
                      {
                        color: palette.textSecondary,
                        textAlign,
                        writingDirection,
                        marginTop: 14,
                      },
                    ]}
                  >
                    {isAr ? 'مكان الحفظ' : 'Save Destination'}
                  </Text>

                  <View style={[styles.destRow, { flexDirection: rowDirection }]}>
                    {audioDestinationOptions.map((opt) => {
                      const active =
                        opt.id === 'files' ? saveDestination === 'files' : saveDestination !== 'files';
                      return (
                        <TouchableOpacity
                          key={opt.id}
                          activeOpacity={0.78}
                          onPress={() => {
                            Haptics.selectionAsync().catch(() => {});
                            setSaveDestination(opt.id);
                          }}
                          style={[
                            styles.destRowChip,
                            {
                              flexDirection: rowDirection,
                              backgroundColor: active
                                ? palette.accentSoft
                                : palette.surfaceSubtle,
                              borderColor: active ? palette.accent : palette.hairline,
                            },
                          ]}
                        >
                          <Ionicons
                            name={opt.icon}
                            size={15}
                            color={active ? palette.accent : palette.textSecondary}
                          />
                          <Text
                            style={[
                              styles.destChipTxt,
                              { color: active ? palette.accent : palette.textPrimary },
                            ]}
                            numberOfLines={1}
                          >
                            {opt.label}
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                  </View>
                </>
              )}
            </ScrollView>

            {/* Primary Download CTA */}
            <View style={styles.footerWrap}>
              <TouchableOpacity
                activeOpacity={0.85}
                onPress={handleConfirm}
                style={[styles.primaryCta, { backgroundColor: palette.accent, flexDirection: rowDirection }]}
              >
                <Ionicons
                  name={
                    saveDestination === 'files'
                      ? 'folder-outline'
                      : !isMusicOnly && activeModeTab === 'video' && saveDestination === 'photos'
                        ? 'images-outline'
                        : 'arrow-down-circle'
                  }
                  size={20}
                  color="#FFFFFF"
                />
                <Text style={styles.primaryCtaTxt} numberOfLines={1}>
                  {primaryCtaLabel}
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
  previewHeader: {
    paddingHorizontal: 16,
    paddingBottom: 14,
    paddingTop: 4,
    borderBottomWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    gap: 12,
  },
  thumbWrap: {
    borderRadius: 12,
    overflow: 'hidden',
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  metaCol: {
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
  durationTxt: {
    fontSize: 11,
    fontWeight: '600',
  },
  mediaTitle: {
    fontSize: 15.5,
    fontWeight: '700',
    letterSpacing: -0.2,
    lineHeight: 20,
  },
  mediaArtist: {
    fontSize: 13,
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
  scrollBody: {
    paddingHorizontal: 16,
    paddingTop: 14,
    paddingBottom: 8,
  },
  modeSwitchWrap: {
    marginBottom: 14,
  },
  sectionLabel: {
    fontSize: 12.5,
    fontWeight: '700',
    marginBottom: 8,
    letterSpacing: 0.1,
  },
  variantsList: {
    gap: 8,
  },
  variantRow: {
    borderRadius: 15,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 11,
    paddingVertical: 10,
    alignItems: 'center',
    gap: 11,
  },
  resBadge: {
    minWidth: 52,
    paddingHorizontal: 8,
    paddingVertical: 6,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  resBadgeTxt: {
    fontSize: 12.5,
    fontWeight: '800',
  },
  variantInfoCol: {
    flex: 1,
    gap: 2,
  },
  variantTitle: {
    fontSize: 14.5,
    fontWeight: '700',
  },
  variantSub: {
    fontSize: 12,
    fontWeight: '500',
  },
  destRow: {
    gap: 8,
  },
  destGrid: {
    flexWrap: 'wrap',
    gap: 8,
  },
  destChip: {
    flexBasis: '48%',
    flexGrow: 1,
    height: 38,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingHorizontal: 8,
  },
  destRowChip: {
    flex: 1,
    height: 38,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingHorizontal: 8,
  },
  destChipTxt: {
    fontSize: 12,
    fontWeight: '700',
  },
  masterAudioCard: {
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 14,
    gap: 10,
  },
  masterTopRow: {
    alignItems: 'center',
    gap: 12,
  },
  masterIconCircle: {
    width: 38,
    height: 38,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  masterTitle: {
    fontSize: 14.5,
    fontWeight: '700',
  },
  masterQualityBadge: {
    fontSize: 13,
    fontWeight: '700',
    marginTop: 2,
  },
  masterNote: {
    fontSize: 12.5,
    lineHeight: 18,
    fontWeight: '400',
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
    color: '#FFFFFF',
    fontSize: 15.5,
    fontWeight: '800',
  },
});

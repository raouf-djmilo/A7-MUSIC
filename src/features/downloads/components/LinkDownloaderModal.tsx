import React from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from 'react-native';
import { BlurView } from 'expo-blur';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { LibraryPalette } from '../../library/types/library.types';
import { getPlatformMeta } from '../core/platformMetadata';
import type { SupportedPlatformId } from '../types/universalDownload.types';

export interface LinkDownloaderModalProps {
  visible: boolean;
  urlInput: string;
  onChangeUrl: (val: string) => void;
  detectedPlatform: SupportedPlatformId | null;
  isResolving: boolean;
  statusMessage: string;
  errorMessage: string | null;
  isDark: boolean;
  isAr: boolean;
  palette: LibraryPalette;
  onClose: () => void;
  onPressAnalyze: () => void;
  onPressCancel: () => void;
  onPressPaste: () => void;
  onPressClear: () => void;
}

/**
 * Dedicated Apple Liquid Glass Smart Link Hub Modal:
 * - Decouples link importing from the offline Library -> Downloaded screen
 * - Minimalist single smart paste bar with zero crowded platform-chip clutter;
 *   platform icon & subtle accent glow morph automatically inside the field on paste
 */
export const LinkDownloaderModal: React.FC<LinkDownloaderModalProps> = React.memo(
  ({
    visible,
    urlInput,
    onChangeUrl,
    detectedPlatform,
    isResolving,
    statusMessage,
    errorMessage,
    isDark,
    isAr,
    palette,
    onClose,
    onPressAnalyze,
    onPressCancel,
    onPressPaste,
    onPressClear,
  }) => {
    const insets = useSafeAreaInsets();
    const { width, height } = useWindowDimensions();
    const isLandscape = width > height;

    if (!visible) return null;

    const rowDirection = isAr ? 'row-reverse' : 'row';
    const textAlign = isAr ? 'right' : 'left';
    const writingDirection = isAr ? 'rtl' : 'ltr';

    const activeMeta = getPlatformMeta(detectedPlatform);
    const badgeColor = activeMeta?.accentColor || palette.accent;
    const badgeIcon =
      (activeMeta?.icon as keyof typeof Ionicons.glyphMap) || 'link-outline';
    const hasText = urlInput.trim().length > 0;

    return (
      <Modal
        visible={visible}
        transparent
        animationType="fade"
        supportedOrientations={['portrait', 'landscape', 'landscape-left', 'landscape-right']}
        onRequestClose={onClose}
      >
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          style={styles.kbWrap}
        >
          <Pressable style={styles.backdrop} onPress={onClose}>
            <Pressable
              onPress={(e) => e.stopPropagation()}
              style={[
                styles.sheet,
                {
                  maxWidth: isLandscape ? 480 : undefined,
                  width: isLandscape ? '86%' : '100%',
                  alignSelf: isLandscape ? 'center' : 'stretch',
                  borderColor: activeMeta ? `${badgeColor}55` : palette.glassBorder,
                  paddingBottom: Math.max(insets.bottom, 16) + 10,
                },
              ]}
            >
              <BlurView
                intensity={Platform.OS === 'ios' ? 82 : 44}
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

              {/* Drag Handle */}
              <View style={styles.handleWrap}>
                <View style={[styles.handleBar, { backgroundColor: palette.hairline }]} />
              </View>

              {/* Header */}
              <View style={[styles.headerRow, { flexDirection: rowDirection }]}>
                <View style={{ flex: 1 }}>
                  <View style={[styles.titleLine, { flexDirection: rowDirection }]}>
                    <Text
                      style={[
                        styles.title,
                        { color: palette.textPrimary, textAlign, writingDirection },
                      ]}
                      numberOfLines={1}
                    >
                      {isAr ? 'استيراد عبر رابط' : 'Import from Link'}
                    </Text>

                    {activeMeta && (
                      <View
                        style={[
                          styles.platformPill,
                          { backgroundColor: `${badgeColor}22`, borderColor: `${badgeColor}45` },
                        ]}
                      >
                        <Ionicons name={badgeIcon} size={11} color={badgeColor} />
                        <Text style={[styles.platformPillTxt, { color: badgeColor }]}>
                          {isAr ? activeMeta.nameAr : activeMeta.name}
                        </Text>
                      </View>
                    )}
                  </View>

                  <Text
                    style={[
                      styles.subtitle,
                      { color: palette.textSecondary, textAlign, writingDirection },
                    ]}
                    numberOfLines={1}
                  >
                    {isAr
                      ? 'أغنية، ألبوم، قائمة تشغيل، أو فيديو من أي منصة مدعومة'
                      : 'Paste any song, album, playlist, or video URL'}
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

              {/* Single Clean Smart Input Bar */}
              <View
                style={[
                  styles.inputShell,
                  {
                    flexDirection: rowDirection,
                    backgroundColor: palette.surfaceSubtle,
                    borderColor: activeMeta ? `${badgeColor}55` : palette.hairline,
                  },
                ]}
              >
                <View style={[styles.inputIconWrap, { backgroundColor: `${badgeColor}1E` }]}>
                  <Ionicons name={badgeIcon} size={18} color={badgeColor} />
                </View>

                <TextInput
                  value={urlInput}
                  onChangeText={onChangeUrl}
                  placeholder={isAr ? 'الصق الرابط هنا...' : 'Paste link here...'}
                  placeholderTextColor={palette.textMuted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  keyboardType="url"
                  returnKeyType="go"
                  editable={!isResolving}
                  onSubmitEditing={onPressAnalyze}
                  style={[
                    styles.input,
                    {
                      color: palette.textPrimary,
                      textAlign,
                      writingDirection,
                    },
                  ]}
                />

                {hasText && !isResolving ? (
                  <TouchableOpacity
                    onPress={() => {
                      Haptics.selectionAsync().catch(() => {});
                      onPressClear();
                    }}
                    hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
                    style={styles.inlineIconBtn}
                  >
                    <Ionicons name="close-circle" size={19} color={palette.textMuted} />
                  </TouchableOpacity>
                ) : !hasText && !isResolving ? (
                  <TouchableOpacity
                    onPress={() => {
                      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                      onPressPaste();
                    }}
                    hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
                    style={[styles.pasteChip, { backgroundColor: palette.accentSoft }]}
                  >
                    <Ionicons name="clipboard-outline" size={14} color={palette.accent} />
                    <Text style={[styles.pasteChipTxt, { color: palette.accent }]}>
                      {isAr ? 'لصق' : 'Paste'}
                    </Text>
                  </TouchableOpacity>
                ) : null}
              </View>

              {/* Live Resolving Status */}
              {isResolving && (
                <View style={[styles.statusRow, { flexDirection: rowDirection }]}>
                  <ActivityIndicator size="small" color={badgeColor} />
                  <Text
                    style={[
                      styles.statusText,
                      { color: palette.textSecondary, textAlign, writingDirection },
                    ]}
                    numberOfLines={1}
                  >
                    {statusMessage || (isAr ? 'جاري تحليل الرابط...' : 'Analyzing link...')}
                  </Text>
                </View>
              )}

              {/* Inline Error Notice */}
              {!isResolving && Boolean(errorMessage) && (
                <View style={[styles.errorRow, { flexDirection: rowDirection }]}>
                  <Ionicons name="alert-circle-outline" size={16} color="#EF4444" />
                  <Text
                    style={[styles.errorText, { textAlign, writingDirection }]}
                    numberOfLines={3}
                  >
                    {errorMessage}
                  </Text>
                </View>
              )}

              {/* Primary Action CTA */}
              <TouchableOpacity
                activeOpacity={0.85}
                disabled={!hasText && !isResolving}
                onPress={() => {
                  if (isResolving) {
                    onPressCancel();
                  } else {
                    onPressAnalyze();
                  }
                }}
                style={[
                  styles.ctaBtn,
                  {
                    flexDirection: rowDirection,
                    backgroundColor: isResolving
                      ? 'rgba(239, 68, 68, 0.16)'
                      : hasText
                        ? palette.accent
                        : palette.hairline,
                  },
                ]}
              >
                <Ionicons
                  name={isResolving ? 'stop-circle-outline' : 'sparkles-outline'}
                  size={19}
                  color={isResolving ? '#EF4444' : hasText ? '#FFFFFF' : palette.textMuted}
                />
                <Text
                  style={[
                    styles.ctaTxt,
                    {
                      color: isResolving ? '#EF4444' : hasText ? '#FFFFFF' : palette.textMuted,
                    },
                  ]}
                >
                  {isResolving
                    ? isAr
                      ? 'إلغاء التحليل'
                      : 'Cancel'
                    : isAr
                      ? 'تحليل الرابط'
                      : 'Analyze Link'}
                </Text>
              </TouchableOpacity>
            </Pressable>
          </Pressable>
        </KeyboardAvoidingView>
      </Modal>
    );
  }
);

const styles = StyleSheet.create({
  kbWrap: {
    flex: 1,
  },
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.54)',
    justifyContent: 'flex-end',
    padding: 12,
  },
  sheet: {
    borderRadius: 28,
    overflow: 'hidden',
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 18,
    gap: 14,
  },
  handleWrap: {
    alignItems: 'center',
    paddingTop: 10,
    paddingBottom: 2,
  },
  handleBar: {
    width: 38,
    height: 4,
    borderRadius: 2,
  },
  headerRow: {
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  titleLine: {
    alignItems: 'center',
    gap: 8,
    flexWrap: 'wrap',
  },
  title: {
    fontSize: 18,
    fontWeight: '800',
    letterSpacing: -0.3,
  },
  subtitle: {
    fontSize: 12.5,
    fontWeight: '500',
    marginTop: 2,
  },
  platformPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 2.5,
    borderRadius: 9,
    borderWidth: StyleSheet.hairlineWidth,
  },
  platformPillTxt: {
    fontSize: 11,
    fontWeight: '700',
  },
  closeBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
    alignSelf: 'flex-start',
  },
  inputShell: {
    height: 50,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 8,
    alignItems: 'center',
    gap: 9,
  },
  inputIconWrap: {
    width: 34,
    height: 34,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  input: {
    flex: 1,
    fontSize: 14.5,
    fontWeight: '500',
    paddingVertical: 0,
  },
  inlineIconBtn: {
    padding: 4,
  },
  pasteChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 11,
  },
  pasteChipTxt: {
    fontSize: 12.5,
    fontWeight: '700',
  },
  statusRow: {
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 2,
  },
  statusText: {
    flex: 1,
    fontSize: 12.5,
    fontWeight: '600',
  },
  errorRow: {
    alignItems: 'center',
    gap: 7,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 13,
    backgroundColor: 'rgba(239, 68, 68, 0.11)',
  },
  errorText: {
    flex: 1,
    fontSize: 12.5,
    fontWeight: '600',
    color: '#EF4444',
    lineHeight: 17,
  },
  ctaBtn: {
    height: 48,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  ctaTxt: {
    fontSize: 15,
    fontWeight: '800',
  },
});

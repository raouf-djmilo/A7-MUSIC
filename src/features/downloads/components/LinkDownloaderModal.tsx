import React, { useEffect, useRef } from 'react';
import {
  ActivityIndicator,
  Animated,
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
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { LiquidGlassSurface } from '../../../components/LiquidGlassSurface';
import type { LibraryPalette } from '../../library/types/library.types';
import { getPlatformMeta } from '../core/platformMetadata';
import { buildDownloadGlassTokens } from '../theme/downloadGlassTokens';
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

const FOOTER_PLATFORM_ICONS: Array<{
  id: string;
  icon: keyof typeof Ionicons.glyphMap;
}> = [
  { id: 'youtube', icon: 'logo-youtube' },
  { id: 'tiktok', icon: 'logo-tiktok' },
  { id: 'spotify', icon: 'musical-note' },
  { id: 'apple_music', icon: 'logo-apple' },
  { id: 'instagram', icon: 'logo-instagram' },
  { id: 'facebook', icon: 'logo-facebook' },
  { id: 'twitter_x', icon: 'logo-twitter' },
  { id: 'pinterest', icon: 'logo-pinterest' },
];

/**
 * Centered Floating Apple Liquid Glass Smart Link Hub Modal:
 * - Keyboard-aware centered card with smooth spring scale/opacity entrance
 * - Auto-detects platform icon & accent on URL paste
 * - Compact footer row of supported platform icons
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
    const { width, height } = useWindowDimensions();
    const isLandscape = width > height;

    const scaleAnim = useRef(new Animated.Value(0.94)).current;
    const opacityAnim = useRef(new Animated.Value(0)).current;

    useEffect(() => {
      if (visible) {
        scaleAnim.setValue(0.94);
        opacityAnim.setValue(0);
        Animated.parallel([
          Animated.spring(scaleAnim, {
            toValue: 1,
            damping: 22,
            stiffness: 260,
            mass: 0.9,
            useNativeDriver: true,
          }),
          Animated.timing(opacityAnim, {
            toValue: 1,
            duration: 180,
            useNativeDriver: true,
          }),
        ]).start();
      }
    }, [visible, scaleAnim, opacityAnim]);

    if (!visible) return null;

    const rowDirection = isAr ? 'row-reverse' : 'row';
    const textAlign = isAr ? 'right' : 'left';
    const writingDirection = isAr ? 'rtl' : 'ltr';

    const activeMeta = getPlatformMeta(detectedPlatform);
    const glass = buildDownloadGlassTokens(isDark, detectedPlatform, activeMeta?.accentColor);
    const badgeColor = activeMeta ? glass.accent : palette.accent;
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
                styles.cardWrap,
                {
                  maxWidth: isLandscape ? 460 : 420,
                },
              ]}
            >
              <Animated.View
                style={{
                  opacity: opacityAnim,
                  transform: [{ scale: scaleAnim }],
                }}
              >
                <LiquidGlassSurface
                  glassStyle="regular"
                  isDark={isDark}
                  borderRadius={26}
                  ambientColor={activeMeta ? `${badgeColor}28` : undefined}
                  style={[
                    styles.card,
                    {
                      borderCurve: 'continuous',
                      borderColor: activeMeta
                        ? `${badgeColor}55`
                        : isDark
                          ? 'rgba(255, 255, 255, 0.10)'
                          : 'rgba(255, 255, 255, 0.45)',
                    },
                  ]}
                >
                  {/* Top Row: Title + Subtitle + Close */}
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

                  {/* Smart URL Input Bar */}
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

                  {/* Primary Action CTA Pill */}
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

                  {/* Compact Supported Platforms Footer */}
                  <View style={[styles.footerRow, { borderTopColor: palette.hairline }]}>
                    {FOOTER_PLATFORM_ICONS.map((item) => (
                      <Ionicons
                        key={item.id}
                        name={item.icon}
                        size={15}
                        color={palette.textMuted}
                        style={styles.footerIcon}
                      />
                    ))}
                  </View>
                </LiquidGlassSurface>
              </Animated.View>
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
    backgroundColor: 'rgba(0, 0, 0, 0.56)',
    justifyContent: 'center',
    paddingHorizontal: 20,
  },
  cardWrap: {
    width: '100%',
    alignSelf: 'center',
  },
  card: {
    borderRadius: 26,
    padding: 18,
    gap: 14,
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
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  ctaTxt: {
    fontSize: 15,
    fontWeight: '800',
  },
  footerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 14,
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  footerIcon: {
    opacity: 0.72,
  },
});

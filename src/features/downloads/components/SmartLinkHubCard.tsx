import React from 'react';
import {
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { LiquidGlassSurface } from '../../../components/LiquidGlassSurface';
import type { LibraryPalette } from '../../library/types/library.types';
import { getPlatformMeta, PHASE_ONE_PLATFORMS } from '../core/platformMetadata';
import type { SupportedPlatformId } from '../types/universalDownload.types';

export interface SmartLinkHubCardProps {
  urlInput: string;
  onChangeUrl: (val: string) => void;
  detectedPlatform: SupportedPlatformId | null;
  isResolving: boolean;
  statusMessage: string;
  errorMessage: string | null;
  isDark: boolean;
  isAr: boolean;
  palette: LibraryPalette;
  onPressAnalyze: () => void;
  onPressCancel: () => void;
  onPressPaste: () => void;
  onPressClear: () => void;
}

/**
 * Smart Link Hub Card (Top of Library -> Downloaded):
 * - Liquid Glass input bar that morphs platform icon & accent live as you paste/type
 * - 1-tap Paste, Clear, Analyze, and Cancel controls
 * - Supported Phase-1 platform strip (YouTube, TikTok, Spotify, X, Pinterest)
 */
export const SmartLinkHubCard: React.FC<SmartLinkHubCardProps> = React.memo(
  ({
    urlInput,
    onChangeUrl,
    detectedPlatform,
    isResolving,
    statusMessage,
    errorMessage,
    isDark,
    isAr,
    palette,
    onPressAnalyze,
    onPressCancel,
    onPressPaste,
    onPressClear,
  }) => {
    const rowDirection = isAr ? 'row-reverse' : 'row';
    const textAlign = isAr ? 'right' : 'left';
    const writingDirection = isAr ? 'rtl' : 'ltr';

    const activeMeta = getPlatformMeta(detectedPlatform);
    const badgeColor = activeMeta?.accentColor || palette.accent;
    const badgeIcon =
      (activeMeta?.icon as keyof typeof Ionicons.glyphMap) || 'link-outline';
    const hasText = urlInput.trim().length > 0;

    return (
      <LiquidGlassSurface
        glassStyle="regular"
        isDark={isDark}
        borderRadius={22}
        style={[
          styles.card,
          {
            backgroundColor: isDark
              ? 'rgba(255, 255, 255, 0.07)'
              : 'rgba(255, 255, 255, 0.85)',
            borderColor: activeMeta ? `${badgeColor}55` : palette.glassBorder,
          },
        ]}
      >
        {/* Header Row */}
        <View style={[styles.headerRow, { flexDirection: rowDirection }]}>
          <View style={[styles.titleCluster, { flexDirection: rowDirection }]}>
            <View style={[styles.miniGlowDot, { backgroundColor: badgeColor }]} />
            <Text
              style={[styles.cardTitle, { color: palette.textPrimary, writingDirection }]}
              numberOfLines={1}
            >
              {isAr ? 'التحميل الذكي عبر الرابط' : 'Smart Link Downloader'}
            </Text>
          </View>

          {activeMeta && (
            <View
              style={[
                styles.platformPill,
                { backgroundColor: `${badgeColor}20`, borderColor: `${badgeColor}45` },
              ]}
            >
              <Ionicons name={badgeIcon} size={12} color={badgeColor} />
              <Text style={[styles.platformPillTxt, { color: badgeColor }]}>
                {isAr ? activeMeta.nameAr : activeMeta.name}
              </Text>
            </View>
          )}
        </View>

        {/* Input Row */}
        <View
          style={[
            styles.inputShell,
            {
              flexDirection: rowDirection,
              backgroundColor: palette.surfaceSubtle,
              borderColor: palette.hairline,
            },
          ]}
        >
          <View style={[styles.inputIconWrap, { backgroundColor: `${badgeColor}18` }]}>
            <Ionicons name={badgeIcon} size={17} color={badgeColor} />
          </View>

          <TextInput
            value={urlInput}
            onChangeText={onChangeUrl}
            placeholder={
              isAr
                ? 'الصق رابط أغنية، ألبوم، بلاي ليست أو فيديو (Instagram, Facebook, Spotify...)'
                : 'Paste song, album, playlist or video link (Instagram, Facebook, Spotify...)'
            }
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
              accessibilityLabel={isAr ? 'مسح' : 'Clear'}
            >
              <Ionicons name="close-circle" size={18} color={palette.textMuted} />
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

          <TouchableOpacity
            activeOpacity={0.82}
            disabled={!hasText && !isResolving}
            onPress={() => {
              if (isResolving) {
                onPressCancel();
              } else {
                onPressAnalyze();
              }
            }}
            style={[
              styles.goBtn,
              {
                backgroundColor: isResolving
                  ? 'rgba(239, 68, 68, 0.16)'
                  : hasText
                    ? palette.accent
                    : palette.hairline,
              },
            ]}
          >
            {isResolving ? (
              <Ionicons name="stop" size={15} color="#EF4444" />
            ) : (
              <Ionicons
                name={isAr ? 'arrow-back' : 'arrow-forward'}
                size={16}
                color={hasText ? '#FFFFFF' : palette.textMuted}
              />
            )}
          </TouchableOpacity>
        </View>

        {/* Live Resolving Status */}
        {isResolving && (
          <View style={[styles.statusRow, { flexDirection: rowDirection }]}>
            <ActivityIndicator size="small" color={badgeColor} />
            <Text
              style={[styles.statusText, { color: palette.textSecondary, textAlign, writingDirection }]}
              numberOfLines={1}
            >
              {statusMessage || (isAr ? 'جاري التحليل...' : 'Analyzing...')}
            </Text>
          </View>
        )}

        {/* Inline Error Notice */}
        {!isResolving && Boolean(errorMessage) && (
          <View style={[styles.errorRow, { flexDirection: rowDirection }]}>
            <Ionicons name="alert-circle-outline" size={15} color="#EF4444" />
            <Text
              style={[styles.errorText, { textAlign, writingDirection }]}
              numberOfLines={3}
            >
              {errorMessage}
            </Text>
          </View>
        )}

        {/* Supported Platform Chips Strip */}
        <ScrollView
          horizontal
          nestedScrollEnabled
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={[
            styles.chipsStrip,
            { flexDirection: rowDirection },
          ]}
        >
          {PHASE_ONE_PLATFORMS.map((p) => {
            const isActive =
              detectedPlatform === p.id ||
              (p.id === 'youtube' && detectedPlatform === 'youtube_music');
            return (
              <View
                key={`chip-${p.id}`}
                style={[
                  styles.miniChip,
                  {
                    backgroundColor: isActive ? `${p.accentColor}22` : palette.surfaceSubtle,
                    borderColor: isActive ? `${p.accentColor}66` : 'transparent',
                    flexDirection: rowDirection,
                  },
                ]}
              >
                <Ionicons
                  name={p.icon as keyof typeof Ionicons.glyphMap}
                  size={11}
                  color={isActive ? p.accentColor : palette.textSecondary}
                />
                <Text
                  style={[
                    styles.miniChipTxt,
                    { color: isActive ? palette.textPrimary : palette.textSecondary },
                  ]}
                  numberOfLines={1}
                >
                  {p.name}
                </Text>
              </View>
            );
          })}
        </ScrollView>
      </LiquidGlassSurface>
    );
  }
);

const styles = StyleSheet.create({
  card: {
    borderWidth: StyleSheet.hairlineWidth,
    padding: 13,
    marginBottom: 14,
    gap: 10,
  },
  headerRow: {
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  titleCluster: {
    alignItems: 'center',
    gap: 7,
    flex: 1,
  },
  miniGlowDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  cardTitle: {
    fontSize: 14,
    fontWeight: '700',
    letterSpacing: -0.15,
  },
  platformPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
  },
  platformPillTxt: {
    fontSize: 11.5,
    fontWeight: '700',
  },
  inputShell: {
    height: 44,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 6,
    alignItems: 'center',
    gap: 8,
  },
  inputIconWrap: {
    width: 30,
    height: 30,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  input: {
    flex: 1,
    fontSize: 13.5,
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
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 10,
  },
  pasteChipTxt: {
    fontSize: 12,
    fontWeight: '700',
  },
  goBtn: {
    width: 32,
    height: 32,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  statusRow: {
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 4,
  },
  statusText: {
    flex: 1,
    fontSize: 12.5,
    fontWeight: '600',
  },
  errorRow: {
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 11,
    backgroundColor: 'rgba(239, 68, 68, 0.11)',
  },
  errorText: {
    flex: 1,
    fontSize: 12,
    fontWeight: '600',
    color: '#EF4444',
    lineHeight: 17,
  },
  chipsStrip: {
    gap: 5,
    paddingVertical: 1,
    paddingEnd: 14,
  },
  miniChip: {
    alignItems: 'center',
    gap: 3.5,
    paddingHorizontal: 7,
    paddingVertical: 4,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
  },
  miniChipTxt: {
    fontSize: 10.5,
    fontWeight: '600',
  },
});

import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { LiquidGlassSurface } from '../../../components/LiquidGlassSurface';
import type { LibraryPalette } from '../../library/types/library.types';
import { getPlatformMeta } from '../core/platformMetadata';
import type { DetectedClipboardLink } from '../hooks/useClipboardLinkDetector';

export interface ClipboardLinkPillProps {
  detected: DetectedClipboardLink | null;
  isDark: boolean;
  isAr: boolean;
  palette: LibraryPalette;
  onPressAnalyze: (url: string) => void;
  onDismiss: () => void;
}

/**
 * Floating Auto-Clipboard Pill (Apple Liquid Glass):
 * Appears automatically when a supported media link is detected in the iPhone clipboard,
 * offering 1-tap instant analysis from either Library Root or Downloaded.
 */
export const ClipboardLinkPill: React.FC<ClipboardLinkPillProps> = React.memo(
  ({ detected, isDark, isAr, palette, onPressAnalyze, onDismiss }) => {
    if (!detected) return null;

    const meta = getPlatformMeta(detected.platform);
    const rowDirection = isAr ? 'row-reverse' : 'row';
    const textAlign = isAr ? 'right' : 'left';
    const writingDirection = isAr ? 'rtl' : 'ltr';
    const accent = meta?.accentColor || palette.accent;
    const platformLabel = isAr ? meta?.nameAr || 'رابط' : meta?.name || 'Link';

    return (
      <LiquidGlassSurface
        glassStyle="regular"
        isDark={isDark}
        isInteractive
        borderRadius={18}
        style={[
          styles.container,
          {
            backgroundColor: palette.glassBg,
            borderColor: `${accent}55`,
          },
        ]}
      >
        <TouchableOpacity
          activeOpacity={0.8}
          onPress={() => {
            Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
            onPressAnalyze(detected.url);
          }}
          style={[styles.innerRow, { flexDirection: rowDirection }]}
        >
          <View style={[styles.iconBadge, { backgroundColor: `${accent}22` }]}>
            <Ionicons
              name={(meta?.icon as keyof typeof Ionicons.glyphMap) || 'link-outline'}
              size={18}
              color={accent}
            />
          </View>

          <View style={styles.textCol}>
            <Text
              style={[styles.title, { color: palette.textPrimary, textAlign, writingDirection }]}
              numberOfLines={1}
            >
              {isAr
                ? `تم اكتشاف رابط ${platformLabel} في الحافظة`
                : `${platformLabel} link copied`}
            </Text>
            <Text
              style={[styles.urlPreview, { color: palette.textSecondary, textAlign }]}
              numberOfLines={1}
            >
              {detected.url.replace(/^https?:\/\/(www\.)?/i, '')}
            </Text>
          </View>

          <View style={[styles.ctaPill, { backgroundColor: palette.accent }]}>
            <Text style={styles.ctaText}>{isAr ? 'تحليل' : 'Analyze'}</Text>
          </View>

          <TouchableOpacity
            onPress={(e) => {
              e?.stopPropagation?.();
              Haptics.selectionAsync().catch(() => {});
              onDismiss();
            }}
            hitSlop={{ top: 10, bottom: 10, left: 6, right: 6 }}
            style={styles.dismissBtn}
          >
            <Ionicons name="close" size={16} color={palette.textMuted} />
          </TouchableOpacity>
        </TouchableOpacity>
      </LiquidGlassSurface>
    );
  }
);

const styles = StyleSheet.create({
  container: {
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
  iconBadge: {
    width: 34,
    height: 34,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  textCol: {
    flex: 1,
    gap: 1,
  },
  title: {
    fontSize: 13.5,
    fontWeight: '700',
  },
  urlPreview: {
    fontSize: 11.5,
    fontWeight: '400',
  },
  ctaPill: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 12,
  },
  ctaText: {
    color: '#FFFFFF',
    fontSize: 12.5,
    fontWeight: '700',
  },
  dismissBtn: {
    padding: 4,
  },
});

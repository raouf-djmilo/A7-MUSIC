import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import Animated from 'react-native-reanimated';

import { useTheme } from '../theme/ThemeContext';
import { useLanguageStore } from '../store/useLanguageStore';
import { APPLE_HEADER_METRICS } from '../theme/AppleLiquidTokens';
import { useDynamicOrientationMotion } from '../hooks/useDynamicOrientationMotion';
import { LiquidProfileAvatar } from './LiquidProfileAvatar';

export interface LiquidTabHeaderProps {
  /** Screen/Tab title displayed in iOS Large Title style */
  title: string;
  /** Skip safe-area top padding if parent already handles it */
  noTopPadding?: boolean;
  /** Optional custom horizontal padding (defaults to APPLE_HEADER_METRICS.horizontalPadding) */
  horizontalPadding?: number;
  /** Optional bottom margin/padding override */
  bottomPadding?: number;
  /** Optional tap handler override for profile avatar */
  onAvatarPress?: () => void;
  /** Optional trailing accessory rendered beside profile avatar (e.g. Library glass action capsule) */
  rightAccessory?: React.ReactNode;
}

/**
 * Unified Apple Music-style Tab Header across Home, Music, Library, and Search.
 * Automatically adapts smoothly to:
 * - Selected language (LTR in English / RTL in Arabic).
 * - Device orientation (stabilized safe-area insets + 120fps GPU rotation settle).
 */
export const LiquidTabHeader: React.FC<LiquidTabHeaderProps> = React.memo(
  ({
    title,
    noTopPadding = false,
    horizontalPadding = APPLE_HEADER_METRICS.horizontalPadding,
    bottomPadding = APPLE_HEADER_METRICS.bottomPadding,
    onAvatarPress,
    rightAccessory,
  }) => {
    const { isLandscape, safeInsets, rotationStageStyle } = useDynamicOrientationMotion();
    const { theme } = useTheme();
    const language = useLanguageStore((s) => s.language);
    const isAr = language === 'ar';

    const resolvedHorizontalPadding = isLandscape
      ? Math.max(safeInsets.horizontalEdge, horizontalPadding)
      : horizontalPadding;
    const resolvedTopPadding = noTopPadding
      ? 0
      : isLandscape
        ? Math.max(safeInsets.top, 8)
        : safeInsets.top + APPLE_HEADER_METRICS.topPaddingExtra;
    const resolvedBottomPadding = isLandscape ? Math.min(bottomPadding, 4) : bottomPadding;
    const resolvedTitleSize = isLandscape ? 24 : APPLE_HEADER_METRICS.titleSize;
    const resolvedAvatarSize = isLandscape ? 34 : APPLE_HEADER_METRICS.avatarSize;

    return (
      <Animated.View
        style={[
          styles.container,
          {
            paddingTop: resolvedTopPadding,
            paddingHorizontal: resolvedHorizontalPadding,
            paddingBottom: resolvedBottomPadding,
            flexDirection: isAr ? 'row-reverse' : 'row',
          },
          rotationStageStyle,
        ]}
      >
        <Text
          style={[
            styles.title,
            {
              fontSize: resolvedTitleSize,
              color: theme.textPrimary,
              textAlign: isAr ? 'right' : 'left',
              writingDirection: isAr ? 'rtl' : 'ltr',
            },
          ]}
          numberOfLines={1}
        >
          {title}
        </Text>

        <View
          style={[
            styles.rightCluster,
            { flexDirection: isAr ? 'row-reverse' : 'row' },
          ]}
        >
          {rightAccessory}
          <LiquidProfileAvatar size={resolvedAvatarSize} onPress={onAvatarPress} />
        </View>
      </Animated.View>
    );
  }
);

const styles = StyleSheet.create({
  container: {
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  rightCluster: {
    alignItems: 'center',
    gap: 10,
  },
  title: {
    flex: 1,
    fontWeight: '800',
    letterSpacing: -0.6,
  },
});

export default LiquidTabHeader;

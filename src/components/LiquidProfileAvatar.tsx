import React, { useMemo, useCallback } from 'react';
import { TouchableOpacity, Text, View, StyleSheet, Platform } from 'react-native';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from '@expo/vector-icons';
import { useNavigation } from '@react-navigation/native';
import * as Haptics from 'expo-haptics';

import { useAuth } from '../providers/AuthProvider';
import { useTheme } from '../theme/ThemeContext';
import { APPLE_HEADER_METRICS } from '../theme/AppleLiquidTokens';
import { LiquidGlassSurface } from './LiquidGlassSurface';

interface LiquidProfileAvatarProps {
  size?: number;
  onPress?: () => void;
}

/**
 * Extracts crisp 1-2 character monogram initials (Apple Music header style).
 */
function getInitials(fullName?: string, username?: string): string {
  const source = (fullName || username || '').trim();
  if (!source) return '';

  const words = source.split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return `${words[0][0]}${words[1][0]}`.toUpperCase();
  }
  const single = words[0];
  if (single.length >= 2) {
    return single.slice(0, 2).toUpperCase();
  }
  return single.toUpperCase();
}

/**
 * Circular Apple Music-inspired Liquid Glass profile avatar trigger.
 * Opens the Profile screen from any main tab header.
 */
export const LiquidProfileAvatar: React.FC<LiquidProfileAvatarProps> = React.memo(
  ({ size = APPLE_HEADER_METRICS.avatarSize, onPress }) => {
    const { user } = useAuth();
    const { isDark } = useTheme();
    const navigation = useNavigation<any>();

    const initials = useMemo(
      () => getInitials(user?.full_name, user?.username),
      [user?.full_name, user?.username]
    );

    const handlePress = useCallback(() => {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
      if (onPress) {
        onPress();
        return;
      }
      navigation.navigate('Profile');
    }, [navigation, onPress]);

    const radius = size / 2;

    return (
      <TouchableOpacity
        activeOpacity={0.78}
        onPress={handlePress}
        hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
        accessibilityRole="button"
        accessibilityLabel="Profile"
        style={[
          styles.shadowWrap,
          {
            width: size,
            height: size,
            borderRadius: radius,
            borderCurve: 'circular',
            shadowOpacity: isDark ? 0.35 : 0.14,
          },
        ]}
      >
        <LiquidGlassSurface
          glassStyle="regular"
          isDark={isDark}
          isInteractive
          borderRadius={radius}
          style={[
            styles.glassOuter,
            {
              width: size,
              height: size,
              borderRadius: radius,
              borderCurve: 'circular',
              overflow: 'hidden',
              borderColor: isDark
                ? 'rgba(255, 255, 255, 0.10)'
                : 'rgba(255, 255, 255, 0.45)',
            },
          ]}
        >
          {user?.avatar_url ? (
            <Image
              source={{ uri: user.avatar_url }}
              style={[styles.avatarImage, { borderRadius: radius }]}
              contentFit="cover"
              cachePolicy="memory-disk"
              transition={150}
            />
          ) : (
            <LinearGradient
              colors={
                isDark
                  ? ['rgba(125, 165, 235, 0.72)', 'rgba(84, 118, 198, 0.86)']
                  : ['rgba(147, 178, 232, 0.88)', 'rgba(112, 141, 206, 0.96)']
              }
              start={{ x: 0.15, y: 0 }}
              end={{ x: 0.85, y: 1 }}
              style={[styles.monogramFill, { borderRadius: radius }]}
            >
              {initials ? (
                <Text
                  style={[
                    styles.initialsText,
                    { fontSize: Math.round(size * 0.38) },
                  ]}
                  numberOfLines={1}
                >
                  {initials}
                </Text>
              ) : (
                <Ionicons
                  name="person"
                  size={Math.round(size * 0.46)}
                  color="#FFFFFF"
                />
              )}
            </LinearGradient>
          )}

          {/* Subtle top specular glass sheen */}
          <LinearGradient
            colors={[isDark ? 'rgba(255,255,255,0.10)' : 'rgba(255,255,255,0.35)', 'transparent']}
            locations={[0, 0.5]}
            style={[StyleSheet.absoluteFill, { borderRadius: radius }]}
            pointerEvents="none"
          />

          <View
            style={[
              StyleSheet.absoluteFill,
              styles.innerRim,
              {
                borderRadius: radius,
                borderCurve: 'circular',
                borderColor: isDark
                  ? 'rgba(255, 255, 255, 0.10)'
                  : 'rgba(0, 0, 0, 0.08)',
              },
            ]}
            pointerEvents="none"
          />
        </LiquidGlassSurface>
      </TouchableOpacity>
    );
  }
);

const styles = StyleSheet.create({
  shadowWrap: {
    ...Platform.select({
      ios: {
        shadowColor: '#000000',
        shadowOffset: { width: 0, height: 4 },
        shadowRadius: 10,
      },
      android: {
        elevation: 4,
      },
    }),
  },
  glassOuter: {
    overflow: 'hidden',
    borderWidth: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  avatarImage: {
    width: '100%',
    height: '100%',
  },
  monogramFill: {
    width: '100%',
    height: '100%',
    justifyContent: 'center',
    alignItems: 'center',
  },
  initialsText: {
    color: '#FFFFFF',
    fontWeight: '700',
    letterSpacing: -0.3,
  },
  innerRim: {
    borderWidth: StyleSheet.hairlineWidth,
  },
});

export default LiquidProfileAvatar;

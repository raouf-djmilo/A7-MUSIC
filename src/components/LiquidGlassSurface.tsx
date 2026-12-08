import React, { useContext, useEffect, useMemo, useState } from 'react';
import {
  AppState,
  Platform,
  StyleProp,
  StyleSheet,
  View,
  ViewStyle,
} from 'react-native';
import { NavigationContext } from '@react-navigation/native';
import { BlurView } from 'expo-blur';
import { LinearGradient } from 'expo-linear-gradient';
import {
  GlassStyle,
  GlassView,
  isLiquidGlassAvailable,
} from 'expo-glass-effect';

export interface LiquidGlassSurfaceProps {
  children?: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  /**
   * Apple Liquid Glass style:
   * - 'regular': balanced legible Liquid Glass (matches bottom tab bar)
   * - 'clear': ultra-translucent glass with high backdrop pass-through
   */
  glassStyle?: GlassStyle;
  /** Enables Apple's interactive touch light refraction on iOS 26+ */
  isInteractive?: boolean;
  /** Optional subtle tint color */
  tintColor?: string;
  /** Optional bottom-edge ambient color reflection */
  ambientColor?: string;
  /** Synchronizes dark vs light specular glass optics */
  isDark?: boolean;
  borderRadius?: number;
}

let cachedSupport: boolean | null = null;
const isNativeLiquidGlassSupported = (): boolean => {
  if (cachedSupport !== null) return cachedSupport;
  if (Platform.OS !== 'ios') {
    cachedSupport = false;
    return false;
  }
  try {
    cachedSupport = typeof isLiquidGlassAvailable === 'function' && isLiquidGlassAvailable();
  } catch {
    cachedSupport = false;
  }
  return cachedSupport;
};

/**
 * Separates outer layout/shadow/border props from inner content layout props
 * so shadows and luminous specular rims are NEVER clipped by `overflow: 'hidden'`.
 */
function splitShellAndContentStyles(flatStyle: ViewStyle): {
  shellStyle: ViewStyle;
  contentStyle: ViewStyle;
} {
  const shellStyle: ViewStyle = {};
  const contentStyle: ViewStyle = {};

  const contentKeys = new Set([
    'flexDirection',
    'justifyContent',
    'alignItems',
    'alignContent',
    'flexWrap',
    'gap',
    'rowGap',
    'columnGap',
    'padding',
    'paddingTop',
    'paddingBottom',
    'paddingLeft',
    'paddingRight',
    'paddingHorizontal',
    'paddingVertical',
    'paddingStart',
    'paddingEnd',
  ]);

  const ignoredKeys = new Set([
    'backgroundColor',
    'overflow',
  ]);

  for (const [key, value] of Object.entries(flatStyle)) {
    if (value === undefined || ignoredKeys.has(key)) continue;
    if (contentKeys.has(key)) {
      (contentStyle as Record<string, any>)[key] = value;
    } else {
      (shellStyle as Record<string, any>)[key] = value;
    }
  }

  return { shellStyle, contentStyle };
}

/**
 * LiquidGlassSurface: Resilient Apple Liquid Glass Container (iOS 26+ & Fallback)
 * - Outer Shell holds soft elevation shadow + luminous specular border (NO overflow clipping)
 * - Inner Clip holds `overflow: 'hidden'`, native `GlassView` / `BlurView`, and a subtle
 *   permanent top-to-bottom specular `LinearGradient` sheen so the glass NEVER flattens
 *   when iOS pauses `UIVisualEffectView` during screen transitions or Low Power Mode
 * - Auto-resyncs the native backdrop layer on screen focus, theme switch, and app resume
 */
export const LiquidGlassSurface: React.FC<LiquidGlassSurfaceProps> = ({
  children,
  style,
  glassStyle = 'regular',
  isInteractive = true,
  tintColor,
  ambientColor,
  isDark = false,
  borderRadius,
}) => {
  const navigation = useContext(NavigationContext);
  const [backdropEpoch, setBackdropEpoch] = useState(0);

  // Re-synchronize native UIVisualEffectView / UIGlassEffect whenever screen regains focus or app resumes
  useEffect(() => {
    if (Platform.OS !== 'ios') return;

    const bump = () => setBackdropEpoch((n) => (n + 1) % 10000);
    const unsubFocus =
      navigation && typeof navigation.addListener === 'function'
        ? navigation.addListener('focus', bump)
        : undefined;

    const appSub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') bump();
    });

    return () => {
      unsubFocus?.();
      appSub.remove();
    };
  }, [navigation]);

  const flatStyle = useMemo<ViewStyle>(() => StyleSheet.flatten(style) || {}, [style]);
  const { shellStyle, contentStyle } = useMemo(
    () => splitShellAndContentStyles(flatStyle),
    [flatStyle]
  );

  const resolvedRadius = useMemo(() => {
    if (borderRadius !== undefined) return borderRadius;
    if (typeof flatStyle.borderRadius === 'number') return flatStyle.borderRadius;
    return 18;
  }, [borderRadius, flatStyle.borderRadius]);

  const supportsNative = isNativeLiquidGlassSupported();
  const backdropKey = `${isDark ? 'd' : 'l'}-${glassStyle}-${backdropEpoch}`;

  // Subtle optical reflection gradient — deep obsidian in Dark Mode, crisp frosted in Light Mode
  const gradientColors = useMemo<[string, string, string]>(() => {
    if (isDark) {
      return glassStyle === 'clear'
        ? ['rgba(20, 20, 24, 0.56)', 'rgba(20, 20, 24, 0.64)', 'rgba(14, 14, 18, 0.72)']
        : ['rgba(20, 20, 24, 0.72)', 'rgba(20, 20, 24, 0.72)', 'rgba(14, 14, 18, 0.78)'];
    }
    return glassStyle === 'clear'
      ? ['rgba(255, 255, 255, 0.72)', 'rgba(255, 255, 255, 0.36)', 'rgba(255, 255, 255, 0.54)']
      : ['rgba(255, 255, 255, 0.80)', 'rgba(248, 250, 255, 0.46)', 'rgba(255, 255, 255, 0.62)'];
  }, [isDark, glassStyle]);

  const resolvedAmbientColor = ambientColor ?? (isDark ? 'rgba(110, 86, 207, 0.16)' : 'rgba(0, 122, 255, 0.05)');
  const defaultRimColor = isDark
    ? 'rgba(255, 255, 255, 0.10)'
    : 'rgba(255, 255, 255, 0.45)';

  const innerRadius = Math.max(0, resolvedRadius - 1);
  const isCircular =
    shellStyle.width !== undefined &&
    shellStyle.height !== undefined &&
    shellStyle.width === shellStyle.height &&
    typeof shellStyle.width === 'number' &&
    resolvedRadius >= shellStyle.width / 2 - 1;
  const curveMode = isCircular ? 'circular' : 'continuous';

  const hasExplicitHeight = shellStyle.height !== undefined || shellStyle.flex !== undefined;
  const hasExplicitWidth = shellStyle.width !== undefined || shellStyle.flex !== undefined;

  return (
    <View
      style={[
        styles.outerShell,
        isDark ? styles.shadowDark : styles.shadowLight,
        {
          borderWidth: 1,
          borderRadius: resolvedRadius,
          borderCurve: curveMode,
          borderColor: defaultRimColor,
        },
        shellStyle,
        {
          backgroundColor: 'transparent',
          overflow: 'visible',
        },
      ]}
    >
      {/* Inner Clipped Glass + Deep Obsidian Base + Ambient Glow */}
      <View
        pointerEvents="none"
        style={[
          StyleSheet.absoluteFill,
          styles.innerClip,
          { borderRadius: innerRadius, borderCurve: curveMode },
        ]}
      >
        {supportsNative ? (
          <GlassView
            key={backdropKey}
            glassEffectStyle={glassStyle}
            isInteractive={isInteractive}
            tintColor={tintColor ?? (isDark ? 'rgba(20, 20, 24, 0.72)' : undefined)}
            colorScheme={isDark ? 'dark' : 'light'}
            style={StyleSheet.absoluteFill}
          />
        ) : (
          <BlurView
            key={backdropKey}
            intensity={Platform.OS === 'ios' ? (isDark ? 68 : 84) : 45}
            tint={isDark ? 'systemChromeMaterialDark' : 'systemMaterialLight'}
            style={StyleSheet.absoluteFill}
          />
        )}

        {/* Base tint / reflection gradient */}
        <LinearGradient
          colors={gradientColors}
          locations={[0, 0.55, 1]}
          start={{ x: 0.5, y: 0 }}
          end={{ x: 0.5, y: 1 }}
          style={StyleSheet.absoluteFill}
        />

        {/* Subtle bottom-edge ambient color interaction */}
        <LinearGradient
          colors={['transparent', resolvedAmbientColor]}
          locations={[0.45, 1]}
          start={{ x: 0.5, y: 0 }}
          end={{ x: 0.5, y: 1 }}
          style={StyleSheet.absoluteFill}
        />

        {Boolean(tintColor) && !supportsNative && (
          <View style={[StyleSheet.absoluteFill, { backgroundColor: tintColor }]} />
        )}
      </View>

      {/* Content Layer (clips children cleanly to the glass corner radius / circle) */}
      <View
        style={[
          styles.contentFill,
          hasExplicitHeight && { flex: 1 },
          hasExplicitWidth && { width: '100%' },
          {
            borderRadius: innerRadius,
            borderCurve: curveMode,
            overflow: 'hidden',
          },
          contentStyle,
        ]}
      >
        {children}
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  outerShell: {
    position: 'relative',
    borderWidth: 1,
    borderCurve: 'continuous',
  },
  shadowDark: {
    ...Platform.select({
      ios: {
        shadowColor: '#000000',
        shadowOffset: { width: 0, height: 4 },
        shadowOpacity: 0.30,
        shadowRadius: 10,
      },
      android: {
        elevation: 4,
      },
    }),
  },
  shadowLight: {
    ...Platform.select({
      ios: {
        shadowColor: '#0F172A',
        shadowOffset: { width: 0, height: 4 },
        shadowOpacity: 0.09,
        shadowRadius: 10,
      },
      android: {
        elevation: 3,
      },
    }),
  },
  innerClip: {
    overflow: 'hidden',
    borderCurve: 'continuous',
  },
  contentFill: {
    zIndex: 1,
    overflow: 'hidden',
  },
});

export default LiquidGlassSurface;

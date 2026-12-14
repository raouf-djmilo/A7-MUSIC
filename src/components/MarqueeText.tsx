import React, { useEffect, useId, useMemo, useState } from 'react';
import {
  AppState,
  StyleProp,
  StyleSheet,
  Text,
  TextStyle,
  View,
  ViewStyle,
} from 'react-native';
import Animated, {
  Easing,
  Extrapolation,
  cancelAnimation,
  interpolate,
  useAnimatedProps,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import Svg, {
  Defs,
  G,
  Mask,
  Rect,
  Stop,
  LinearGradient as SvgLinearGradient,
  Text as SvgText,
} from 'react-native-svg';
import { LinearGradient } from 'expo-linear-gradient';

const AnimatedG = Animated.createAnimatedComponent(G);
const AnimatedRect = Animated.createAnimatedComponent(Rect);

const RTL_CHAR_RE = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;

const parseHueRgb = (
  ambientHue?: string | number,
  isDark = true
): [number, number, number] | null => {
  if (ambientHue === undefined || ambientHue === null) return null;
  if (typeof ambientHue === 'number' && !Number.isNaN(ambientHue)) {
    const h = (((ambientHue % 360) + 360) % 360) / 360;
    const s = 0.34;
    const l = isDark ? 0.14 : 0.9;
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    const hue2rgb = (t: number) => {
      let nt = t;
      if (nt < 0) nt += 1;
      if (nt > 1) nt -= 1;
      if (nt < 1 / 6) return p + (q - p) * 6 * nt;
      if (nt < 1 / 2) return q;
      if (nt < 2 / 3) return p + (q - p) * (2 / 3 - nt) * 6;
      return p;
    };
    return [
      Math.round(hue2rgb(h + 1 / 3) * 255),
      Math.round(hue2rgb(h) * 255),
      Math.round(hue2rgb(h - 1 / 3) * 255),
    ];
  }
  const strHue = String(ambientHue);
  const rgbMatch = strHue.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (rgbMatch) {
    return [Number(rgbMatch[1]), Number(rgbMatch[2]), Number(rgbMatch[3])];
  }
  const hslMatch = strHue.match(/hsla?\(\s*([\d.]+)\s*,\s*([\d.]+)%\s*,\s*([\d.]+)%/i);
  if (hslMatch) {
    const h = ((Number(hslMatch[1]) % 360) + 360) % 360 / 360;
    const s = Math.min(1, Math.max(0, Number(hslMatch[2]) / 100));
    const l = Math.min(1, Math.max(0, Number(hslMatch[3]) / 100));
    if (s === 0) {
      const v = Math.round(l * 255);
      return [v, v, v];
    }
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    const hue2rgb = (t: number) => {
      let nt = t;
      if (nt < 0) nt += 1;
      if (nt > 1) nt -= 1;
      if (nt < 1 / 6) return p + (q - p) * 6 * nt;
      if (nt < 1 / 2) return q;
      if (nt < 2 / 3) return p + (q - p) * (2 / 3 - nt) * 6;
      return p;
    };
    return [
      Math.round(hue2rgb(h + 1 / 3) * 255),
      Math.round(hue2rgb(h) * 255),
      Math.round(hue2rgb(h - 1 / 3) * 255),
    ];
  }
  return null;
};

export interface MarqueeTextProps {
  text: string;
  style?: StyleProp<TextStyle>;
  containerStyle?: StyleProp<ViewStyle>;
  pauseStartMs?: number;
  pauseEndMs?: number;
  speedPxPerSec?: number;
  writingDirection?: 'ltr' | 'rtl' | 'auto';
  loopMode?: 'circular' | 'bounce';
  fadePx?: number;
  gapPx?: number;
  centered?: boolean;
  isDark?: boolean;
  ambientHue?: string | number;
  isVisible?: boolean;
  isActive?: boolean;
}

/**
 * Unified Apple Music style transparent-feather ticker marquee.
 *
 * Uses an SVG luminance `<Mask>` with cubic alpha stops over CoreText `<SvgText>`
 * for non-RTL titles so edges dissolve purely into the underlying Liquid Glass
 * surface with zero opaque gradient smudges. Leading edge stays 100% sharp at
 * rest and only feathers while actively scrolling — matching Apple Music iOS 26.
 * Falls back cleanly to native GPU-translated RN `<Text>` for RTL/Arabic titles
 * so UIKit BiDi ligature shaping remains intact.
 */
export const MarqueeText: React.FC<MarqueeTextProps> = React.memo(
  ({
    text,
    style,
    containerStyle,
    pauseStartMs = 1600,
    pauseEndMs = 1200,
    speedPxPerSec = 28,
    writingDirection = 'auto',
    loopMode = 'circular',
    fadePx = 18,
    gapPx = 52,
    centered = false,
    isDark = true,
    ambientHue,
    isVisible = true,
    isActive = true,
  }) => {
    const [isAppActive, setIsAppActive] = useState(() => AppState.currentState === 'active');

    useEffect(() => {
      const sub = AppState.addEventListener('change', (nextState) => {
        setIsAppActive(nextState === 'active');
      });
      return () => sub.remove();
    }, []);
    const rawId = useId();
    const safeUid = useMemo(() => rawId.replace(/[^a-zA-Z0-9_-]/g, ''), [rawId]);
    const maskGradId = `mq_grad_${safeUid}`;
    const maskId = `mq_mask_${safeUid}`;

    const [containerWidth, setContainerWidth] = useState(0);
    const [textWidth, setTextWidth] = useState(0);

    const flatStyle = useMemo<TextStyle>(() => StyleSheet.flatten(style) || {}, [style]);
    const fontSize = typeof flatStyle.fontSize === 'number' ? flatStyle.fontSize : 15;
    const lineHeight =
      typeof flatStyle.lineHeight === 'number'
        ? flatStyle.lineHeight
        : Math.ceil(fontSize * 1.28);
    const letterSpacing =
      typeof flatStyle.letterSpacing === 'number' ? flatStyle.letterSpacing : undefined;
    const fontFamily = flatStyle.fontFamily;
    const fontWeight = flatStyle.fontWeight
      ? String(flatStyle.fontWeight)
      : '600';
    const textColor =
      typeof flatStyle.color === 'string'
        ? flatStyle.color
        : isDark
          ? '#FFFFFF'
          : '#0A0D14';

    const hasRTL = useMemo(() => {
      if (writingDirection === 'rtl') return true;
      if (writingDirection === 'ltr') return false;
      return RTL_CHAR_RE.test(text);
    }, [text, writingDirection]);

    const resolvedDir: 'rtl' | 'ltr' = hasRTL ? 'rtl' : 'ltr';

    useEffect(() => {
      setTextWidth(0);
    }, [text, fontSize, fontWeight, fontFamily, letterSpacing]);

    const overflow =
      containerWidth > 16 && textWidth > containerWidth + 2
        ? textWidth - containerWidth
        : 0;
    const shouldScroll = overflow > 0;
    const cycleWidth = textWidth + gapPx;

    const offsetX = useSharedValue(0);

    useEffect(() => {
      cancelAnimation(offsetX);
      offsetX.value = 0;

      if (!shouldScroll || !isVisible || !isActive || !isAppActive) return;

      const travelPx = loopMode === 'circular' ? cycleWidth : overflow + 10;
      const travelMs = Math.max(2000, Math.round((travelPx / Math.max(12, speedPxPerSec)) * 1000));

      if (loopMode === 'circular') {
        offsetX.value = withRepeat(
          withSequence(
            withDelay(
              pauseStartMs,
              withTiming(-cycleWidth, {
                duration: travelMs,
                easing: Easing.linear,
              })
            ),
            withTiming(0, { duration: 0 })
          ),
          -1,
          false
        );
      } else {
        offsetX.value = withRepeat(
          withSequence(
            withDelay(
              pauseStartMs,
              withTiming(hasRTL ? travelPx : -travelPx, {
                duration: travelMs,
                easing: Easing.inOut(Easing.sin),
              })
            ),
            withDelay(
              pauseEndMs,
              withTiming(0, {
                duration: Math.max(900, Math.round(travelMs * 0.55)),
                easing: Easing.inOut(Easing.cubic),
              })
            )
          ),
          -1,
          false
        );
      }

      return () => {
        cancelAnimation(offsetX);
      };
    }, [
      shouldScroll,
      cycleWidth,
      overflow,
      loopMode,
      speedPxPerSec,
      pauseStartMs,
      pauseEndMs,
      hasRTL,
      text,
      offsetX,
      isVisible,
      isActive,
      isAppActive,
    ]);

    const animatedGroupProps = useAnimatedProps(() => ({
      matrix: [1, 0, 0, 1, offsetX.value, 0],
    }));

    // Leading edge stays sharp while paused at rest, softening only once text scrolls.
    const leftCapAnimatedProps = useAnimatedProps(() => {
      if (loopMode !== 'circular') {
        const op = interpolate(
          Math.abs(offsetX.value),
          [0, 1.5, 10],
          [1, 1, 0],
          Extrapolation.CLAMP
        );
        return { opacity: op };
      }
      const distFromCycleEnd = cycleWidth + offsetX.value;
      const startSharp = interpolate(
        Math.abs(offsetX.value),
        [0, 1.5, 10],
        [1, 1, 0],
        Extrapolation.CLAMP
      );
      const endSharp = interpolate(
        distFromCycleEnd,
        [0, 1.5, 10],
        [1, 1, 0],
        Extrapolation.CLAMP
      );
      return { opacity: Math.max(startSharp, endSharp) };
    });

    const rtlAnimatedStyle = useAnimatedStyle(() => ({
      transform: [{ translateX: offsetX.value }],
    }));

    const svgHeight = Math.max(Math.ceil(lineHeight), Math.ceil(fontSize * 1.4));
    const baselineY = Number((svgHeight * 0.5 + fontSize * 0.35).toFixed(2));
    const effectiveFade = Math.min(fadePx, Math.max(10, containerWidth * 0.14));
    const fadeFrac =
      containerWidth > 0
        ? Math.min(0.16, Math.max(0.04, effectiveFade / containerWidth))
        : 0.08;

    const rtlFeatherStops = useMemo(() => {
      const rgb = parseHueRgb(ambientHue, isDark);
      const base = rgb
        ? `${rgb[0]},${rgb[1]},${rgb[2]}`
        : isDark
          ? '18,22,30'
          : '240,244,248';
      return {
        left: [`rgba(${base},0.72)`, `rgba(${base},0.22)`, `rgba(${base},0)`] as const,
        right: [`rgba(${base},0)`, `rgba(${base},0.22)`, `rgba(${base},0.72)`] as const,
      };
    }, [ambientHue, isDark]);

    return (
      <View
        style={[styles.outerContainer, containerStyle]}
        onLayout={(e) => {
          const w = Math.round(e.nativeEvent.layout.width);
          if (w > 0 && Math.abs(w - containerWidth) > 1) {
            setContainerWidth(w);
          }
        }}
      >
        {/* Offscreen full-width probe to measure intrinsic single-line text width */}
        <View style={styles.measureStage} pointerEvents="none" accessible={false}>
          <Text
            style={[style, styles.measureText]}
            numberOfLines={1}
            allowFontScaling={false}
            onLayout={(e) => {
              const w = Math.ceil(e.nativeEvent.layout.width);
              if (w > 0 && Math.abs(w - textWidth) > 1) {
                setTextWidth(w);
              }
            }}
          >
            {text}
          </Text>
        </View>

        {!shouldScroll ? (
          <Text
            style={[
              style,
              centered && styles.centeredText,
              { writingDirection: resolvedDir },
            ]}
            numberOfLines={1}
            ellipsizeMode="tail"
          >
            {text}
          </Text>
        ) : !hasRTL ? (
          <View style={[styles.svgRow, { height: svgHeight }]}>
            <Svg width={containerWidth} height={svgHeight}>
              <Defs>
                <SvgLinearGradient id={maskGradId} x1="0" y1="0" x2="1" y2="0">
                  <Stop offset="0" stopColor="#000000" stopOpacity="1" />
                  <Stop offset={String((fadeFrac * 0.35).toFixed(4))} stopColor="#424242" stopOpacity="1" />
                  <Stop offset={String((fadeFrac * 0.72).toFixed(4))} stopColor="#B8B8B8" stopOpacity="1" />
                  <Stop offset={String(fadeFrac.toFixed(4))} stopColor="#FFFFFF" stopOpacity="1" />
                  <Stop offset={String((1 - fadeFrac).toFixed(4))} stopColor="#FFFFFF" stopOpacity="1" />
                  <Stop offset={String((1 - fadeFrac * 0.72).toFixed(4))} stopColor="#B8B8B8" stopOpacity="1" />
                  <Stop offset={String((1 - fadeFrac * 0.35).toFixed(4))} stopColor="#424242" stopOpacity="1" />
                  <Stop offset="1" stopColor="#000000" stopOpacity="1" />
                </SvgLinearGradient>
                <Mask
                  id={maskId}
                  maskUnits="userSpaceOnUse"
                  x="0"
                  y="0"
                  width={containerWidth}
                  height={svgHeight}
                >
                  <Rect
                    x="0"
                    y="0"
                    width={containerWidth}
                    height={svgHeight}
                    fill={`url(#${maskGradId})`}
                  />
                  <AnimatedRect
                    x="0"
                    y="0"
                    width={effectiveFade + 2}
                    height={svgHeight}
                    fill="#FFFFFF"
                    animatedProps={leftCapAnimatedProps}
                  />
                </Mask>
              </Defs>

              <G mask={`url(#${maskId})`}>
                <AnimatedG animatedProps={animatedGroupProps}>
                  <SvgText
                    x={0}
                    y={baselineY}
                    fill={textColor}
                    fontSize={fontSize}
                    fontWeight={fontWeight as any}
                    fontFamily={fontFamily}
                    letterSpacing={letterSpacing}
                  >
                    {text}
                  </SvgText>
                  {loopMode === 'circular' && (
                    <SvgText
                      x={cycleWidth}
                      y={baselineY}
                      fill={textColor}
                      fontSize={fontSize}
                      fontWeight={fontWeight as any}
                      fontFamily={fontFamily}
                      letterSpacing={letterSpacing}
                    >
                      {text}
                    </SvgText>
                  )}
                </AnimatedG>
              </G>
            </Svg>
          </View>
        ) : (
          <View style={styles.rtlClipStage}>
            <Animated.View style={[styles.rtlTrack, rtlAnimatedStyle]}>
              <Text
                style={[style, { width: textWidth + 6, writingDirection: 'rtl' }]}
                numberOfLines={1}
              >
                {text}
              </Text>
              {loopMode === 'circular' && (
                <Text
                  style={[
                    style,
                    { width: textWidth + 6, marginLeft: gapPx, writingDirection: 'rtl' },
                  ]}
                  numberOfLines={1}
                >
                  {text}
                </Text>
              )}
            </Animated.View>
            <LinearGradient
              colors={rtlFeatherStops.left}
              start={{ x: 0, y: 0.5 }}
              end={{ x: 1, y: 0.5 }}
              style={[styles.rtlEdgeFade, styles.rtlLeftFade]}
              pointerEvents="none"
            />
            <LinearGradient
              colors={rtlFeatherStops.right}
              start={{ x: 0, y: 0.5 }}
              end={{ x: 1, y: 0.5 }}
              style={[styles.rtlEdgeFade, styles.rtlRightFade]}
              pointerEvents="none"
            />
          </View>
        )}
      </View>
    );
  }
);

const styles = StyleSheet.create({
  outerContainer: {
    width: '100%',
    overflow: 'hidden',
    position: 'relative',
    justifyContent: 'center',
  },
  measureStage: {
    position: 'absolute',
    left: 0,
    top: 0,
    width: 8000,
    opacity: 0,
    flexDirection: 'row',
  },
  measureText: {
    flexShrink: 0,
    alignSelf: 'flex-start',
  },
  centeredText: {
    textAlign: 'center',
    width: '100%',
  },
  svgRow: {
    width: '100%',
    direction: 'ltr',
    justifyContent: 'center',
  },
  rtlClipStage: {
    width: '100%',
    direction: 'ltr',
    overflow: 'hidden',
    position: 'relative',
  },
  rtlTrack: {
    flexDirection: 'row',
    direction: 'ltr',
    alignItems: 'center',
  },
  rtlEdgeFade: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: 14,
  },
  rtlLeftFade: {
    left: 0,
  },
  rtlRightFade: {
    right: 0,
  },
});

export default MarqueeText;

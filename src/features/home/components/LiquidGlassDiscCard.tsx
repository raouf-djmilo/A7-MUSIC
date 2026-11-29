import React, { useMemo, useCallback, useEffect } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Dimensions,
  TouchableOpacity,
  Platform,
} from 'react-native';
import Animated, {
  cancelAnimation,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  interpolate,
} from 'react-native-reanimated';

const FAN_SPRING = {
  stiffness: 320,
  damping: 28,
  mass: 0.74,
};
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';

import { useTheme } from '../../../theme/ThemeContext';
import { APPLE_HEADER_METRICS } from '../../../theme/AppleLiquidTokens';
import { getUniversalStudioArtworkSource } from '../../../utils/artworkHelper';
import { getTrackAtmosphericTint } from '../../../services/atmosphericColorEngine';
import { cleanArtistName } from '../../../services/youtubeMusicService';
import type { LiquidGlassDiscCardProps } from '../types/home.types';
import { cleanCardText } from '../utils/homeTrackUtils';

const { width: INITIAL_SCREEN_WIDTH } = Dimensions.get('window');

export const HERO_CARD_WIDTH = Math.min(
  INITIAL_SCREEN_WIDTH - APPLE_HEADER_METRICS.horizontalPadding * 2,
  420
);
export const HERO_CARD_HEIGHT = Math.round(HERO_CARD_WIDTH * 1.18);
export const HERO_CARD_SPACING = HERO_CARD_WIDTH + 24;

const PORTRAIT_CARD_RADIUS = 26;
const LANDSCAPE_CARD_RADIUS = 22;

// 3 ultra-light feathered blurred-artwork slices restricted to bottom ~18-22% (zero seams, low GPU cost)
const PORTRAIT_BLUR_SLICES: ReadonlyArray<{ heightPct: `${number}%`; opacity: number }> = [
  { heightPct: '20%', opacity: 0.14 },
  { heightPct: '14%', opacity: 0.34 },
  { heightPct: '8%', opacity: 0.66 },
];

const LANDSCAPE_BLUR_SLICES: ReadonlyArray<{ heightPct: `${number}%`; opacity: number }> = [
  { heightPct: '26%', opacity: 0.16 },
  { heightPct: '18%', opacity: 0.40 },
  { heightPct: '10%', opacity: 0.72 },
];

/**
 * 120fps Apple Liquid Glass Hero Card with butter-smooth Portrait <-> Landscape GPU morphing.
 */
export const LiquidGlassDiscCard: React.FC<LiquidGlassDiscCardProps> = React.memo(
  ({
    track,
    cardVirtualPos,
    virtualIndex,
    onPress,
    isCenter,
    isLandscape,
    cardWidth,
    cardHeight,
    cardSpacing,
    screenWidth,
  }) => {
    const { isDark } = useTheme();

    const slotPos = useSharedValue(cardVirtualPos);
    const spacingSV = useSharedValue(cardSpacing);
    const isLandscapeSV = useSharedValue(isLandscape ? 1 : 0);

    useEffect(() => {
      slotPos.value = cardVirtualPos;
    }, [cardVirtualPos, slotPos]);

    useEffect(() => {
      cancelAnimation(spacingSV);
      cancelAnimation(isLandscapeSV);
      spacingSV.value = withSpring(cardSpacing, FAN_SPRING);
      isLandscapeSV.value = withSpring(isLandscape ? 1 : 0, FAN_SPRING);
    }, [isLandscape, cardSpacing, spacingSV, isLandscapeSV]);

    const handlePress = useCallback(() => {
      onPress(cardVirtualPos);
    }, [onPress, cardVirtualPos]);

    const artworkSources = useMemo(
      () =>
        getUniversalStudioArtworkSource(
          track?.thumbnail,
          track?.title,
          track?.artist,
          track?.videoId
        ),
      [track?.thumbnail, track?.title, track?.artist, track?.videoId]
    );

    const atmosphericFadeColors = useMemo(() => {
      const tint = getTrackAtmosphericTint(track, true);
      const hue = tint.baseHue;
      return [
        'transparent',
        `hsla(${hue}, 22%, 8%, 0.16)`,
        `hsla(${hue}, 26%, 6%, 0.52)`,
        `hsla(${hue}, 30%, 5%, 0.84)`,
      ] as const;
    }, [track?.videoId, track?.title, track?.artist]);

    const animatedStyle = useAnimatedStyle(() => {
      const p = slotPos.value - virtualIndex.value;
      const absP = Math.abs(p);
      const step = spacingSV.value;
      const lFactor = isLandscapeSV.value;

      const scaleP = interpolate(absP, [0, 0.5, 1, 1.8], [1.0, 0.97, 0.94, 0.88], 'clamp');
      const scaleL = interpolate(absP, [0, 1, 2, 2.5], [1.0, 0.84, 0.70, 0.58], 'clamp');
      const scale = interpolate(lFactor, [0, 1], [scaleP, scaleL]);

      const txP = interpolate(p, [-2, -1, 0, 1, 2], [-step * 2, -step, 0, step, step * 2], 'clamp');
      const txL = interpolate(p, [-2, -1, 0, 1, 2], [-step * 1.82, -step, 0, step, step * 1.82], 'clamp');
      const translateX = interpolate(lFactor, [0, 1], [txP, txL]);

      const tyL = interpolate(absP, [0, 1, 2], [0, 7, 15], 'clamp');
      const translateY = interpolate(lFactor, [0, 1], [0, tyL]);

      const rotL = interpolate(p, [-2, -1, 0, 1, 2], [-6.5, -3.2, 0, 3.2, 6.5], 'clamp');
      const rotateDeg = interpolate(lFactor, [0, 1], [0, rotL]);

      const opP = interpolate(absP, [0, 0.85, 1.35, 2], [1.0, 0.94, 0.55, 0], 'clamp');
      const opL = interpolate(absP, [0, 1, 2, 2.4], [1.0, 0.94, 0.76, 0], 'clamp');
      const opacity = interpolate(lFactor, [0, 1], [opP, opL]);

      const zIndex = Math.max(0, Math.round(500 - absP * 150));

      return {
        transform: [
          { translateX },
          { translateY },
          { scale },
          { rotate: `${rotateDeg}deg` },
        ],
        opacity,
        zIndex,
      };
    });

    const depthDimStyle = useAnimatedStyle(() => {
      const lFactor = isLandscapeSV.value;
      if (lFactor <= 0.02) return { opacity: 0 };
      const absP = Math.abs(slotPos.value - virtualIndex.value);
      const dimOpacity = interpolate(absP, [0, 0.6, 1.6], [0, 0.20, 0.44], 'clamp');
      return { opacity: dimOpacity * lFactor };
    });

    const centerRimStyle = useAnimatedStyle(() => {
      const absP = Math.abs(slotPos.value - virtualIndex.value);
      const focus = interpolate(absP, [0, 0.7], [1, 0], 'clamp');
      return { opacity: focus };
    });

    const blurSlices = isLandscape ? LANDSCAPE_BLUR_SLICES : PORTRAIT_BLUR_SLICES;
    const cardRadius = isLandscape ? LANDSCAPE_CARD_RADIUS : PORTRAIT_CARD_RADIUS;
    const staticLeft = Math.round((screenWidth - cardWidth) / 2);

    return (
      <Animated.View
        style={[
          styles.cardAbsoluteWrap,
          {
            width: cardWidth,
            height: cardHeight,
            left: staticLeft,
          },
          animatedStyle,
        ]}
      >
        <TouchableOpacity
          activeOpacity={0.96}
          onPress={handlePress}
          style={[
            styles.cardShadowWrap,
            {
              shadowOpacity: isDark ? 0.46 : 0.18,
              shadowRadius: isDark ? 20 : 15,
            },
          ]}
        >
          <View
            style={[
              styles.cardFrame,
              {
                borderRadius: cardRadius,
                borderCurve: 'continuous',
                borderWidth: 1,
                borderColor: isDark
                  ? 'rgba(255, 255, 255, 0.18)'
                  : 'rgba(255, 255, 255, 0.68)',
                borderTopColor: isDark
                  ? 'rgba(255, 255, 255, 0.30)'
                  : 'rgba(255, 255, 255, 0.94)',
              },
            ]}
          >
            {/* 1. Full-Bleed HD Cover Artwork */}
            <Image
              source={artworkSources}
              style={StyleSheet.absoluteFill}
              contentFit="cover"
              contentPosition={isLandscape ? 'center' : 'top'}
              priority={isCenter ? 'high' : 'normal'}
              cachePolicy="memory-disk"
              recyclingKey={`art-${track?.videoId || cardVirtualPos}`}
              transition={0}
            />

            {/* 2. Subtle Glossy Top Specular Sheen */}
            <LinearGradient
              colors={['rgba(255, 255, 255, 0.16)', 'transparent']}
              locations={[0, 1]}
              start={{ x: 0.5, y: 0 }}
              end={{ x: 0.5, y: 1 }}
              style={styles.topGlossHighlight}
              pointerEvents="none"
            />

            {/* 3. Seamless Feathered Bottom Blur (Center card only for 120fps rotation) */}
            {isCenter &&
              blurSlices.map((slice, idx) => (
                <View
                  key={`blur-slice-${idx}`}
                  style={[
                    styles.blurSliceClip,
                    { height: slice.heightPct, opacity: slice.opacity },
                  ]}
                  pointerEvents="none"
                >
                  <Image
                    source={artworkSources}
                    style={{
                      position: 'absolute',
                      bottom: 0,
                      left: 0,
                      width: cardWidth,
                      height: cardHeight,
                    }}
                    contentFit="cover"
                    contentPosition={isLandscape ? 'center' : 'top'}
                    blurRadius={Platform.OS === 'ios' ? 20 : 14}
                    priority="high"
                    cachePolicy="memory-disk"
                    transition={0}
                  />
                </View>
              ))}

            <LinearGradient
              colors={atmosphericFadeColors}
              locations={[0, 0.28, 0.62, 1]}
              start={{ x: 0.5, y: 0 }}
              end={{ x: 0.5, y: 1 }}
              style={[
                styles.bottomGradientOverlay,
                isLandscape
                  ? { height: '30%', paddingHorizontal: 14, paddingBottom: 11 }
                  : { height: '24%', paddingHorizontal: 18, paddingBottom: 15 },
              ]}
              pointerEvents="none"
            >
              <View style={styles.metaTextBlock}>
                <Text
                  style={[
                    styles.cardTitle,
                    isLandscape && styles.cardTitleLandscape,
                  ]}
                  numberOfLines={isLandscape ? 1 : 2}
                >
                  {cleanCardText(track?.title) || 'Untitled'}
                </Text>
                <Text
                  style={[
                    styles.cardArtist,
                    isLandscape && styles.cardArtistLandscape,
                  ]}
                  numberOfLines={1}
                >
                  {cleanArtistName(track?.artist)}
                </Text>
              </View>
            </LinearGradient>

            {/* 4. Depth Dimming Veil for Background Cards in Landscape */}
            <Animated.View
              style={[
                StyleSheet.absoluteFill,
                {
                  backgroundColor: isDark ? '#07090E' : '#E2E6EF',
                },
                depthDimStyle,
              ]}
              pointerEvents="none"
            />

            {/* 5. Crisp Specular Rim on Active Card */}
            <Animated.View
              style={[
                StyleSheet.absoluteFill,
                styles.centerSpecularRim,
                {
                  borderRadius: cardRadius,
                  borderCurve: 'continuous',
                  borderColor: isDark
                    ? 'rgba(255, 255, 255, 0.30)'
                    : 'rgba(255, 255, 255, 0.88)',
                },
                centerRimStyle,
              ]}
              pointerEvents="none"
            />
          </View>
        </TouchableOpacity>
      </Animated.View>
    );
  },
  (prev, next) =>
    prev.track?.videoId === next.track?.videoId &&
    prev.cardVirtualPos === next.cardVirtualPos &&
    prev.isCenter === next.isCenter &&
    prev.isLandscape === next.isLandscape &&
    prev.cardWidth === next.cardWidth &&
    prev.cardHeight === next.cardHeight &&
    prev.cardSpacing === next.cardSpacing &&
    prev.screenWidth === next.screenWidth &&
    prev.onPress === next.onPress
);

const styles = StyleSheet.create({
  cardAbsoluteWrap: {
    position: 'absolute',
    top: 4,
  },
  cardShadowWrap: {
    width: '100%',
    height: '100%',
    ...Platform.select({
      ios: {
        shadowColor: '#000000',
        shadowOffset: { width: 0, height: 14 },
      },
      android: {
        elevation: 10,
      },
    }),
  },
  cardFrame: {
    width: '100%',
    height: '100%',
    overflow: 'hidden',
    backgroundColor: '#101218',
    position: 'relative',
  },
  topGlossHighlight: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: '12%',
    zIndex: 2,
  },
  blurSliceClip: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    overflow: 'hidden',
    zIndex: 3,
  },
  bottomGradientOverlay: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    justifyContent: 'flex-end',
    zIndex: 4,
  },
  metaTextBlock: {
    alignItems: 'center',
  },
  cardTitle: {
    color: '#FFFFFF',
    fontSize: 19,
    fontWeight: '800',
    textAlign: 'center',
    letterSpacing: -0.4,
    lineHeight: 23,
    textShadowColor: 'rgba(0, 0, 0, 0.25)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 5,
  },
  cardTitleLandscape: {
    fontSize: 15.5,
    lineHeight: 19,
    letterSpacing: -0.3,
  },
  cardArtist: {
    color: 'rgba(255, 255, 255, 0.85)',
    fontSize: 13.5,
    fontWeight: '400',
    textAlign: 'center',
    letterSpacing: -0.1,
    marginTop: 2.5,
  },
  cardArtistLandscape: {
    fontSize: 12,
    marginTop: 1.5,
  },
  centerSpecularRim: {
    borderWidth: StyleSheet.hairlineWidth,
    zIndex: 5,
  },
});

export default LiquidGlassDiscCard;

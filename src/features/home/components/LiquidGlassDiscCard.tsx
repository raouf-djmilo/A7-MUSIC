import React, { useMemo, useCallback, useEffect, useLayoutEffect } from 'react';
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

import { useTheme } from '../../../theme/ThemeContext';
import { useAudioStore } from '../../../store/useAudioStore';
import { LiquidGlassSurface } from '../../../components/LiquidGlassSurface';
import { CachedArtwork } from '../../music/components/CachedArtwork';
import { getUniversalStudioArtworkSource } from '../../../utils/artworkHelper';
import { getTrackAtmosphericTint } from '../../../services/atmosphericColorEngine';
import { cleanArtistName } from '../../../services/youtubeMusicService';
import type { LiquidGlassDiscCardProps } from '../types/home.types';
import { cleanCardText } from '../utils/homeTrackUtils';
import { CircularBlurMarquee } from './CircularBlurMarquee';
import { AppleWaveformBadge } from './AppleWaveformBadge';

const CardPlayingWaveform = React.memo(
  ({
    trackVideoId,
    color,
    size,
  }: {
    trackVideoId?: string;
    color: string;
    size: number;
  }) => {
    const isPlayingThis = useAudioStore(
      (s) => Boolean(trackVideoId && s.isPlaying && s.currentTrack?.videoId === trackVideoId)
    );
    if (!isPlayingThis) return null;
    return <AppleWaveformBadge color={color} size={size} />;
  }
);

const FAN_SPRING = {
  stiffness: 320,
  damping: 28,
  mass: 0.74,
};

const { width: INITIAL_SCREEN_WIDTH } = Dimensions.get('window');

export const HERO_CARD_WIDTH = Math.min(INITIAL_SCREEN_WIDTH - 48, 356);
export const HERO_CARD_HEIGHT = HERO_CARD_WIDTH + 72;
export const HERO_CARD_SPACING = HERO_CARD_WIDTH + 22;

const PORTRAIT_COVER_RADIUS = 16;
const LANDSCAPE_COVER_RADIUS = 14;

/**
 * 120fps Apple Music Player-proportioned Square Artwork + Centered Liquid Glass Meta Bar.
 * - Zero oversized blue circles.
 * - Centered song title with seamless circular blurred-edge marquee when long.
 * - Crisp Apple Music animated white waveform equalizer when playing.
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
    const { theme, isDark } = useTheme();

    const slotPos = useSharedValue(cardVirtualPos);
    const spacingSV = useSharedValue(cardSpacing);
    const isLandscapeSV = useSharedValue(isLandscape ? 1 : 0);

    // Sync recycled slot position BEFORE native frame commit to prevent 1-frame flickers on fast swipes
    useLayoutEffect(() => {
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
          track?.videoId,
          { preferMaxRes: isCenter }
        ),
      [track?.thumbnail, track?.title, track?.artist, track?.videoId, isCenter]
    );

    const atmosphericTint = useMemo(
      () => getTrackAtmosphericTint(track, isDark),
      [track?.videoId, track?.title, track?.artist, isDark]
    );
    const ambientHue = atmosphericTint.baseHue;

    const animatedStyle = useAnimatedStyle(() => {
      const p = slotPos.value - virtualIndex.value;
      const absP = Math.abs(p);
      const step = spacingSV.value;
      const lFactor = isLandscapeSV.value;

      const scaleP = interpolate(absP, [0, 0.5, 1, 1.8], [1.0, 0.96, 0.92, 0.86], 'clamp');
      const scaleL = interpolate(absP, [0, 1, 2, 3, 4], [1.0, 0.85, 0.72, 0.60, 0.48], 'clamp');
      const scale = interpolate(lFactor, [0, 1], [scaleP, scaleL]);

      const txP = interpolate(
        p,
        [-4, -3, -2, -1, 0, 1, 2, 3, 4],
        [-step * 4, -step * 3, -step * 2, -step, 0, step, step * 2, step * 3, step * 4],
        'clamp'
      );
      const txL = interpolate(
        p,
        [-4, -3, -2, -1, 0, 1, 2, 3, 4],
        [-step * 3.12, -step * 2.48, -step * 1.76, -step, 0, step, step * 1.76, step * 2.48, step * 3.12],
        'clamp'
      );
      const translateX = interpolate(lFactor, [0, 1], [txP, txL]);

      const tyL = interpolate(absP, [0, 1, 2, 3, 4], [0, 6, 13, 21, 28], 'clamp');
      const translateY = interpolate(lFactor, [0, 1], [0, tyL]);

      const rotL = interpolate(
        p,
        [-4, -3, -2, -1, 0, 1, 2, 3, 4],
        [-10.8, -8.4, -5.6, -2.8, 0, 2.8, 5.6, 8.4, 10.8],
        'clamp'
      );
      const rotateDeg = interpolate(lFactor, [0, 1], [0, rotL]);

      const opP = interpolate(absP, [0, 0.85, 1.35, 2.1], [1.0, 0.94, 0.55, 0], 'clamp');
      const opL = interpolate(absP, [0, 1, 2, 3, 3.85], [1.0, 0.95, 0.82, 0.62, 0], 'clamp');
      const opacity = interpolate(lFactor, [0, 1], [opP, opL]);

      const zIndex = Math.max(0, Math.round(500 - absP * 120));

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
      const dimOpacity = interpolate(absP, [0, 0.8, 2.0, 3.0], [0, 0.14, 0.28, 0.42], 'clamp');
      return { opacity: dimOpacity * lFactor };
    });

    const coverRadius = isLandscape ? LANDSCAPE_COVER_RADIUS : PORTRAIT_COVER_RADIUS;
    const coverSize = cardWidth;
    const staticLeft = Math.round((screenWidth - cardWidth) / 2);
    const titleStr = cleanCardText(track?.title) || 'Untitled';
    const artistStr = cleanArtistName(track?.artist);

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
          activeOpacity={0.95}
          onPress={handlePress}
          style={styles.cardTouchableColumn}
        >
          {/* 1. True 1:1 Player Artwork Stage */}
          <View
            style={[
              styles.coverShadowBox,
              {
                width: coverSize,
                height: coverSize,
                borderRadius: coverRadius,
                shadowOpacity: isDark ? 0.44 : 0.2,
                shadowRadius: isDark ? 24 : 16,
              },
            ]}
          >
            <View
              style={[
                styles.coverClip,
                {
                  borderRadius: coverRadius,
                  borderCurve: 'continuous',
                  backgroundColor: atmosphericTint.mid,
                  borderColor: isDark
                    ? 'rgba(255, 255, 255, 0.18)'
                    : 'rgba(255, 255, 255, 0.85)',
                },
              ]}
            >
              <CachedArtwork
                uri={track?.thumbnail}
                source={artworkSources}
                title={titleStr || track?.title}
                artist={artistStr || track?.artist}
                videoId={track?.videoId}
                mediaType="track"
                style={StyleSheet.absoluteFill}
                borderRadius={coverRadius}
                contentFit="cover"
                isDark={isDark}
                priority={isCenter ? 'high' : 'low'}
                allowDownscaling={!isCenter}
                recyclingKey={`art-${track?.videoId || cardVirtualPos}`}
                transition={0}
                fallbackIconSize={Math.max(24, Math.round(coverSize * 0.22))}
              />

              <Animated.View
                style={[
                  StyleSheet.absoluteFill,
                  { backgroundColor: isDark ? '#07090E' : '#E2E6EF' },
                  depthDimStyle,
                ]}
                pointerEvents="none"
              />
            </View>
          </View>

          {/* 2. Centered Optical Liquid Glass Bottom Caption Bar (Portrait only for clean Landscape covers) */}
          {!isLandscape && (
            <LiquidGlassSurface
              glassStyle="regular"
              isDark={isDark}
              isInteractive
              borderRadius={18}
              style={[
                styles.glassMetaPill,
                {
                  marginTop: 10,
                  paddingVertical: 10,
                  paddingHorizontal: 16,
                  borderColor: isDark
                    ? 'rgba(255, 255, 255, 0.20)'
                    : 'rgba(255, 255, 255, 0.72)',
                  backgroundColor: isDark
                    ? 'rgba(255, 255, 255, 0.08)'
                    : 'rgba(255, 255, 255, 0.56)',
                },
              ]}
            >
              {isCenter ? (
                <CircularBlurMarquee
                  text={titleStr}
                  isDark={isDark}
                  ambientHue={ambientHue}
                  centered
                  writingDirection="auto"
                  style={[
                    styles.cardTitle,
                    { color: isDark ? '#FFFFFF' : theme.textPrimary },
                  ]}
                />
              ) : (
                <Text
                  style={[
                    styles.cardTitle,
                    {
                      color: isDark ? '#FFFFFF' : theme.textPrimary,
                      textAlign: 'center',
                      width: '100%',
                    },
                  ]}
                  numberOfLines={1}
                  ellipsizeMode="tail"
                >
                  {titleStr}
                </Text>
              )}

              <View style={styles.artistRow}>
                <CardPlayingWaveform
                  trackVideoId={track?.videoId}
                  color={isDark ? '#FFFFFF' : theme.textPrimary}
                  size={12}
                />
                <Text
                  style={[
                    styles.cardArtist,
                    {
                      color: isDark
                        ? 'rgba(255, 255, 255, 0.74)'
                        : theme.textSecondary,
                    },
                  ]}
                  numberOfLines={1}
                >
                  {artistStr}
                </Text>
              </View>
            </LiquidGlassSurface>
          )}
        </TouchableOpacity>
      </Animated.View>
    );
  },
  (prev, next) =>
    prev.track?.videoId === next.track?.videoId &&
    prev.track?.thumbnail === next.track?.thumbnail &&
    prev.track?.title === next.track?.title &&
    prev.cardVirtualPos === next.cardVirtualPos &&
    prev.isCenter === next.isCenter &&
    prev.isLandscape === next.isLandscape &&
    prev.cardWidth === next.cardWidth &&
    prev.cardHeight === next.cardHeight &&
    prev.cardSpacing === next.cardSpacing &&
    prev.screenWidth === next.screenWidth &&
    prev.isPlayingThisTrack === next.isPlayingThisTrack &&
    prev.onPress === next.onPress
);

const styles = StyleSheet.create({
  cardAbsoluteWrap: {
    position: 'absolute',
    top: 4,
  },
  cardTouchableColumn: {
    width: '100%',
    height: '100%',
    alignItems: 'center',
  },
  coverShadowBox: {
    ...Platform.select({
      ios: {
        shadowColor: '#000000',
        shadowOffset: { width: 0, height: 16 },
      },
      android: {
        elevation: 14,
      },
    }),
  },
  coverClip: {
    width: '100%',
    height: '100%',
    overflow: 'hidden',
    backgroundColor: 'rgba(128, 128, 128, 0.12)',
    borderWidth: StyleSheet.hairlineWidth,
  },
  glassMetaPill: {
    width: '100%',
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardTitle: {
    fontSize: 16,
    fontWeight: '700',
    letterSpacing: -0.3,
    lineHeight: 20,
  },
  cardTitleLandscape: {
    fontSize: 13.5,
    lineHeight: 17,
  },
  artistRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    marginTop: 2.5,
    maxWidth: '100%',
  },
  cardArtist: {
    fontSize: 13,
    fontWeight: '500',
    letterSpacing: -0.1,
    textAlign: 'center',
  },
  cardArtistLandscape: {
    fontSize: 11.5,
  },
});

export default LiquidGlassDiscCard;

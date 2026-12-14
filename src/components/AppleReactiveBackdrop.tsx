import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, {
  cancelAnimation,
  Easing,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { LinearGradient } from 'expo-linear-gradient';
import type { Track } from '../store/useAudioStore';
import { buildFallbackReactivePalette } from '../services/atmosphericColorEngine';
import {
  buildPaletteFromMixCoverSpec,
  extractCoverPaletteAsync,
  getExtractedCoverPaletteSync,
  type ReactiveCoverPalette,
} from '../services/coverColorExtractor';
import type { MixCoverSpec } from '../services/recommendation/types';

export type AppleBackdropVariant = 'home' | 'collection' | 'artist' | 'player';

interface AppleReactiveBackdropProps {
  imageUri?: string | null;
  fallbackTrack?: Partial<Track> | null;
  mixCoverSpec?: MixCoverSpec | null;
  isDark: boolean;
  variant?: AppleBackdropVariant;
  /** Retained for API compatibility; heavy blurRadius={92} diffusion is intentionally disabled for GPU efficiency */
  showArtworkDiffusion?: boolean;
  onPaletteChange?: (palette: ReactiveCoverPalette) => void;
}

const SINGLE_SKIP_DELAY_MS = 45;
const RAPID_SKIP_DEBOUNCE_MS = 190;
const RAPID_SKIP_WINDOW_MS = 260;
const CROSSFADE_DURATION_MS = 170;

function getGradientStops(
  palette: ReactiveCoverPalette,
  variant: AppleBackdropVariant
): { colors: [string, string, string]; locations: [number, number, number] } {
  if (palette.isDark) {
    if (variant === 'player') {
      // Vivid full-height Apple Music / A7 Flow cover color canvas (never washed-out flat black)
      return {
        colors: [palette.gradientTop, palette.gradientMid, palette.gradientBottom],
        locations: [0, 0.50, 1],
      };
    }
    if (variant === 'collection') {
      return {
        colors: [palette.gradientTop, palette.gradientMid, '#0B0C10'],
        locations: [0, 0.44, 0.92],
      };
    }
    return {
      colors: [palette.gradientTop, palette.gradientMid, '#0A0B0F'],
      locations: [0, 0.42, 0.88],
    };
  }

  // Crisp Light Mode: luminous cover-matched pastel wash with clear hue fidelity
  if (variant === 'player') {
    return {
      colors: [palette.gradientTop, palette.gradientMid, palette.gradientBottom],
      locations: [0, 0.52, 1],
    };
  }
  if (variant === 'collection') {
    return {
      colors: [palette.gradientTop, palette.gradientMid, '#F8FAFC'],
      locations: [0, 0.46, 0.92],
    };
  }
  return {
    colors: [palette.gradientTop, palette.gradientMid, '#FFFFFF'],
    locations: [0, 0.42, 0.86],
  };
}

const StaticGradientLayer: React.FC<{
  palette: ReactiveCoverPalette;
  variant: AppleBackdropVariant;
}> = React.memo(({ palette, variant }) => {
  const { colors, locations } = getGradientStops(palette, variant);
  const isPlayer = variant === 'player';

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      {/* 1. Primary native GPU linear gradient (0% CPU idle cost, crisp high-clarity pigment) */}
      <LinearGradient
        colors={colors}
        locations={locations}
        start={{ x: 0.10, y: 0 }}
        end={{ x: 0.90, y: 1 }}
        style={StyleSheet.absoluteFill}
      />

      {/* 2. Opposing-diagonal 4-corner cover harmony sheen (Top-Right -> Bottom-Left pigment) */}
      {isPlayer && (
        <LinearGradient
          colors={[palette.orbSecondary, 'rgba(0,0,0,0)', palette.orbTertiary]}
          locations={[0, 0.50, 1]}
          start={{ x: 0.96, y: 0.04 }}
          end={{ x: 0.06, y: 0.94 }}
          style={StyleSheet.absoluteFill}
        />
      )}

      {/* 3. Top-Left luminous cover bloom + adaptive bottom legibility grounding */}
      {isPlayer && (
        <LinearGradient
          colors={[
            palette.orbPrimary,
            'rgba(0,0,0,0)',
            palette.isDark ? 'rgba(6, 8, 12, 0.28)' : 'rgba(255, 255, 255, 0.16)',
          ]}
          locations={[0, 0.44, 1]}
          start={{ x: 0.04, y: 0.02 }}
          end={{ x: 0.52, y: 0.98 }}
          style={StyleSheet.absoluteFill}
        />
      )}
    </View>
  );
});

/**
 * Ultra-Lightweight Spotify-Philosophy Reactive Backdrop:
 * - Zero `blurRadius={92}` full-screen image layers, zero `<Svg>` radial meshes.
 * - Single native 3-stop `LinearGradient` at rest (~0 GPU idle drain, zero black flash on sheet expand).
 * - O(1) in-memory LRU palette lookup keyed by `trackId` + URL for instant 0ms color harmony.
 * - Monotonic sequence guard + 220ms rapid-skip debounce prevents stale race conditions and stuck colors.
 */
export const AppleReactiveBackdrop: React.FC<AppleReactiveBackdropProps> = React.memo(
  ({
    imageUri,
    fallbackTrack,
    mixCoverSpec,
    isDark,
    variant = 'home',
    onPaletteChange,
  }) => {
    const cleanUri = typeof imageUri === 'string' ? imageUri.trim() : '';
    const trackId = fallbackTrack?.videoId?.trim() || '';
    const portraitUri = mixCoverSpec?.artistPortraitUri?.trim() || '';

    const mixSpecKey = useMemo(() => {
      if (!mixCoverSpec) return '';
      return `mix_${(mixCoverSpec.palette || []).join('_')}_${mixCoverSpec.accentBlob || ''}_${portraitUri}`;
    }, [mixCoverSpec, portraitUri]);

    const activeSourceKey = mixCoverSpec
      ? `mix::${mixSpecKey}::${isDark}`
      : `trk::${trackId}::${cleanUri}::${isDark}`;

    const resolveSyncHit = useCallback((): ReactiveCoverPalette | null => {
      if (mixCoverSpec) {
        const baseSpec = buildPaletteFromMixCoverSpec(mixCoverSpec, isDark, mixSpecKey);
        if (baseSpec) return baseSpec;
      }
      return getExtractedCoverPaletteSync(cleanUri || portraitUri, isDark, trackId);
    }, [mixCoverSpec, mixSpecKey, cleanUri, portraitUri, isDark, trackId]);

    const fallbackPalette = useMemo(
      () =>
        buildFallbackReactivePalette(
          fallbackTrack || { videoId: trackId || cleanUri || 'home', thumbnail: cleanUri },
          isDark
        ),
      [fallbackTrack?.videoId, fallbackTrack?.title, fallbackTrack?.artist, trackId, cleanUri, isDark]
    );

    const initialPalette = useMemo(
      () => resolveSyncHit() || fallbackPalette,
      // eslint-disable-next-line react-hooks/exhaustive-deps
      []
    );

    const [basePalette, setBasePalette] = useState<ReactiveCoverPalette>(initialPalette);
    const [incomingPalette, setIncomingPalette] = useState<ReactiveCoverPalette | null>(null);

    const committedKeyRef = useRef<string>(initialPalette.key);
    const prevIsDarkRef = useRef<boolean>(isDark);
    const hasMountedOnceRef = useRef<boolean>(false);
    const requestSeqRef = useRef<number>(0);
    const lastChangeAtRef = useRef<number>(0);

    const incomingOpacity = useSharedValue(0);

    const finishCrossfade = useCallback((settledPalette: ReactiveCoverPalette) => {
      setBasePalette(settledPalette);
      setIncomingPalette(null);
    }, []);

    const commitPalette = useCallback(
      (nextPalette: ReactiveCoverPalette, instant: boolean = false) => {
        if (nextPalette.key === committedKeyRef.current) return;
        committedKeyRef.current = nextPalette.key;
        onPaletteChange?.(nextPalette);

        if (instant) {
          cancelAnimation(incomingOpacity);
          incomingOpacity.value = 0;
          setBasePalette(nextPalette);
          setIncomingPalette(null);
          return;
        }

        cancelAnimation(incomingOpacity);
        incomingOpacity.value = 0;
        setIncomingPalette(nextPalette);
        incomingOpacity.value = withTiming(
          1,
          { duration: CROSSFADE_DURATION_MS, easing: Easing.out(Easing.cubic) },
          (finished?: boolean) => {
            if (finished) {
              runOnJS(finishCrossfade)(nextPalette);
            }
          }
        );
      },
      [finishCrossfade, incomingOpacity, onPaletteChange]
    );

    useEffect(() => {
      onPaletteChange?.(initialPalette);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => {
      const seq = ++requestSeqRef.current;
      const cancelToken = { aborted: false };
      let debounceTimer: ReturnType<typeof setTimeout> | null = null;

      const themeFlipped = prevIsDarkRef.current !== isDark;
      prevIsDarkRef.current = isDark;
      const isFirstEffect = !hasMountedOnceRef.current;
      hasMountedOnceRef.current = true;

      // 1. Instant 0ms LRU cache hit (exact cover color, zero delay!)
      const syncHit = resolveSyncHit();
      if (syncHit) {
        commitPalette(syncHit, themeFlipped || isFirstEffect);
        return () => {
          cancelToken.aborted = true;
        };
      }

      // 2. Theme switched on uncached track: immediately update base surface to match Light/Dark mode
      if (themeFlipped) {
        commitPalette(fallbackPalette, true);
      }

      const targetUri = mixCoverSpec ? portraitUri || cleanUri : cleanUri;
      const hasUrl = Boolean(targetUri && (targetUri.startsWith('http') || targetUri.startsWith('file://')));
      const hasHints = Boolean(trackId || fallbackTrack?.title);

      if (!hasUrl && !hasHints) {
        commitPalette(fallbackPalette, themeFlipped);
        return () => {
          cancelToken.aborted = true;
        };
      }

      const runExtraction = () => {
        if (cancelToken.aborted || seq !== requestSeqRef.current) return;

        extractCoverPaletteAsync(
          hasUrl ? targetUri : null,
          isDark,
          {
            videoId: trackId || undefined,
            title: fallbackTrack?.title,
            artist: fallbackTrack?.artist,
          },
          cancelToken
        )
          .then((extracted) => {
            if (cancelToken.aborted || seq !== requestSeqRef.current) return;
            if (extracted) {
              commitPalette(extracted, false);
            } else {
              commitPalette(fallbackPalette, false);
            }
          })
          .catch(() => {
            if (cancelToken.aborted || seq !== requestSeqRef.current) return;
            commitPalette(fallbackPalette, false);
          });
      };

      // Adaptive debounce: single song skips extract almost immediately (45ms) so the user
      // never notices a slow transition, while rapid Next-Next-Next bursts (<260ms apart)
      // escalate to 190ms and cancel intermediate extractions cleanly.
      const now = Date.now();
      const isRapidBurst = now - lastChangeAtRef.current < RAPID_SKIP_WINDOW_MS;
      lastChangeAtRef.current = now;

      if (isFirstEffect) {
        runExtraction();
      } else {
        debounceTimer = setTimeout(
          runExtraction,
          isRapidBurst ? RAPID_SKIP_DEBOUNCE_MS : SINGLE_SKIP_DELAY_MS
        );
      }

      return () => {
        cancelToken.aborted = true;
        if (debounceTimer) clearTimeout(debounceTimer);
      };
    }, [
      activeSourceKey,
      cleanUri,
      portraitUri,
      trackId,
      fallbackTrack?.title,
      fallbackTrack?.artist,
      mixCoverSpec,
      isDark,
      fallbackPalette,
      resolveSyncHit,
      commitPalette,
    ]);

    const incomingAnimatedStyle = useAnimatedStyle(() => ({
      opacity: incomingOpacity.value,
    }));

    return (
      <View
        style={[StyleSheet.absoluteFill, { backgroundColor: basePalette.baseBg }]}
        pointerEvents="none"
      >
        <StaticGradientLayer palette={basePalette} variant={variant} />
        {incomingPalette && (
          <Animated.View style={[StyleSheet.absoluteFill, incomingAnimatedStyle]}>
            <StaticGradientLayer palette={incomingPalette} variant={variant} />
          </Animated.View>
        )}
      </View>
    );
  }
);

export default AppleReactiveBackdrop;

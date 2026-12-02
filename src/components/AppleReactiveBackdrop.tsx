import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Animated, StyleSheet, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import Svg, { Defs, Ellipse, RadialGradient, Stop } from 'react-native-svg';
import type { Track } from '../store/useAudioStore';
import { buildFallbackReactivePalette } from '../services/atmosphericColorEngine';
import {
  buildPaletteFromMixCoverSpec,
  extractCoverPaletteAsync,
  getExtractedCoverPaletteSync,
  type ReactiveCoverPalette,
} from '../services/coverColorExtractor';
import type { MixCoverSpec } from '../services/recommendation/types';

export type AppleBackdropVariant = 'home' | 'collection' | 'artist';

interface AppleReactiveBackdropProps {
  imageUri?: string | null;
  fallbackTrack?: Partial<Track> | null;
  mixCoverSpec?: MixCoverSpec | null;
  isDark: boolean;
  variant?: AppleBackdropVariant;
  onPaletteChange?: (palette: ReactiveCoverPalette) => void;
}

function getOrbLayout(variant: AppleBackdropVariant) {
  if (variant === 'collection') {
    return {
      orb1: { cx: '46%', cy: '23%', rx: '78%', ry: '42%' },
      orb2: { cx: '82%', cy: '44%', rx: '60%', ry: '38%' },
      orb3: { cx: '22%', cy: '76%', rx: '74%', ry: '38%' },
      opacities: { dark: [0.60, 0.46, 0.25], light: [0.54, 0.44, 0.28] },
    };
  }
  if (variant === 'artist') {
    return {
      orb1: { cx: '32%', cy: '48%', rx: '76%', ry: '36%' },
      orb2: { cx: '78%', cy: '64%', rx: '64%', ry: '38%' },
      orb3: { cx: '44%', cy: '86%', rx: '78%', ry: '34%' },
      opacities: { dark: [0.54, 0.44, 0.26], light: [0.48, 0.42, 0.28] },
    };
  }
  return {
    orb1: { cx: '28%', cy: '22%', rx: '70%', ry: '44%' },
    orb2: { cx: '78%', cy: '35%', rx: '64%', ry: '42%' },
    orb3: { cx: '44%', cy: '72%', rx: '76%', ry: '40%' },
    opacities: { dark: [0.58, 0.48, 0.26], light: [0.52, 0.44, 0.30] },
  };
}

const PaletteSurfaceLayer: React.FC<{
  palette: ReactiveCoverPalette;
  variant: AppleBackdropVariant;
  gradPrefix: string;
}> = React.memo(({ palette, variant, gradPrefix }) => {
  const layout = getOrbLayout(variant);
  const ops = palette.isDark ? layout.opacities.dark : layout.opacities.light;

  const id1 = `${gradPrefix}_orb1`;
  const id2 = `${gradPrefix}_orb2`;
  const id3 = `${gradPrefix}_orb3`;

  return (
    <View style={[StyleSheet.absoluteFill, { backgroundColor: palette.baseBg }]}>
      <LinearGradient
        colors={[palette.gradientTop, palette.gradientMid, palette.gradientBottom]}
        locations={[0, 0.46, 1]}
        start={{ x: 0.14, y: 0 }}
        end={{ x: 0.86, y: 1 }}
        style={StyleSheet.absoluteFill}
      />

      <Svg
        width="100%"
        height="100%"
        preserveAspectRatio="none"
        style={StyleSheet.absoluteFill}
      >
        <Defs>
          <RadialGradient
            id={id1}
            cx={layout.orb1.cx}
            cy={layout.orb1.cy}
            rx={layout.orb1.rx}
            ry={layout.orb1.ry}
          >
            <Stop offset="0%" stopColor={palette.orbPrimaryHex} stopOpacity={ops[0]} />
            <Stop offset="52%" stopColor={palette.orbPrimaryHex} stopOpacity={ops[0] * 0.42} />
            <Stop offset="100%" stopColor={palette.orbPrimaryHex} stopOpacity={0} />
          </RadialGradient>

          <RadialGradient
            id={id2}
            cx={layout.orb2.cx}
            cy={layout.orb2.cy}
            rx={layout.orb2.rx}
            ry={layout.orb2.ry}
          >
            <Stop offset="0%" stopColor={palette.orbSecondaryHex} stopOpacity={ops[1]} />
            <Stop offset="54%" stopColor={palette.orbSecondaryHex} stopOpacity={ops[1] * 0.4} />
            <Stop offset="100%" stopColor={palette.orbSecondaryHex} stopOpacity={0} />
          </RadialGradient>

          <RadialGradient
            id={id3}
            cx={layout.orb3.cx}
            cy={layout.orb3.cy}
            rx={layout.orb3.rx}
            ry={layout.orb3.ry}
          >
            <Stop offset="0%" stopColor={palette.orbTertiaryHex} stopOpacity={ops[2]} />
            <Stop offset="58%" stopColor={palette.orbTertiaryHex} stopOpacity={ops[2] * 0.35} />
            <Stop offset="100%" stopColor={palette.orbTertiaryHex} stopOpacity={0} />
          </RadialGradient>
        </Defs>

        <Ellipse
          cx={layout.orb1.cx}
          cy={layout.orb1.cy}
          rx={layout.orb1.rx}
          ry={layout.orb1.ry}
          fill={`url(#${id1})`}
        />
        <Ellipse
          cx={layout.orb2.cx}
          cy={layout.orb2.cy}
          rx={layout.orb2.rx}
          ry={layout.orb2.ry}
          fill={`url(#${id2})`}
        />
        <Ellipse
          cx={layout.orb3.cx}
          cy={layout.orb3.cy}
          rx={layout.orb3.rx}
          ry={layout.orb3.ry}
          fill={`url(#${id3})`}
        />
      </Svg>
    </View>
  );
});

export const AppleReactiveBackdrop: React.FC<AppleReactiveBackdropProps> = React.memo(
  ({
    imageUri,
    fallbackTrack,
    mixCoverSpec,
    isDark,
    variant = 'home',
    onPaletteChange,
  }) => {
    const reactId = useId().replace(/[^a-zA-Z0-9_]/g, '');
    const cleanUri = typeof imageUri === 'string' ? imageUri.trim() : '';
    const portraitUri = mixCoverSpec?.artistPortraitUri?.trim() || '';

    const mixSpecKey = useMemo(() => {
      if (!mixCoverSpec) return '';
      return `mix_${(mixCoverSpec.palette || []).join('_')}_${mixCoverSpec.accentBlob || ''}_${portraitUri}`;
    }, [mixCoverSpec, portraitUri]);

    // 1. Instant 0ms synchronous seed (memory pixel hit -> mixCoverSpec -> track tint fallback)
    const syncPalette = useMemo<ReactiveCoverPalette>(() => {
      if (mixCoverSpec) {
        const baseSpec = buildPaletteFromMixCoverSpec(mixCoverSpec, isDark, mixSpecKey);
        if (baseSpec) {
          if (portraitUri) {
            const portraitMem = getExtractedCoverPaletteSync(portraitUri, isDark);
            if (portraitMem) {
              return {
                ...baseSpec,
                key: `${baseSpec.key}_p_${portraitMem.key}`,
                orbSecondary: portraitMem.orbPrimary,
                orbSecondaryHex: portraitMem.orbPrimaryHex,
                orbTertiary: portraitMem.orbSecondary,
                orbTertiaryHex: portraitMem.orbSecondaryHex,
              };
            }
          }
          return baseSpec;
        }
      }

      if (cleanUri) {
        const memHit = getExtractedCoverPaletteSync(cleanUri, isDark);
        if (memHit) return memHit;
      }

      return buildFallbackReactivePalette(
        fallbackTrack || { videoId: cleanUri || 'home', thumbnail: cleanUri },
        isDark
      );
    }, [mixCoverSpec, mixSpecKey, portraitUri, cleanUri, fallbackTrack?.videoId, fallbackTrack?.title, isDark]);

    const [extractedState, setExtractedState] = useState<{
      sourceKey: string;
      palette: ReactiveCoverPalette;
    } | null>(null);

    const activeSourceKey = mixCoverSpec
      ? `mix::${mixSpecKey}::${isDark}`
      : `img::${cleanUri}::${isDark}`;

    useEffect(() => {
      let alive = true;
      const targetUri = mixCoverSpec ? portraitUri : cleanUri;
      if (!targetUri || (!targetUri.startsWith('http') && !targetUri.startsWith('file://'))) {
        return;
      }

      // Skip async work if RAM already gave us the exact pixel hit for this image
      if (getExtractedCoverPaletteSync(targetUri, isDark)) {
        return;
      }

      extractCoverPaletteAsync(targetUri, isDark).then((extracted) => {
        if (!alive || !extracted) return;
        if (mixCoverSpec) {
          const baseSpec = buildPaletteFromMixCoverSpec(mixCoverSpec, isDark, mixSpecKey);
          if (baseSpec) {
            setExtractedState({
              sourceKey: activeSourceKey,
              palette: {
                ...baseSpec,
                key: `${baseSpec.key}_p_${extracted.key}`,
                orbSecondary: extracted.orbPrimary,
                orbSecondaryHex: extracted.orbPrimaryHex,
                orbTertiary: extracted.orbSecondary,
                orbTertiaryHex: extracted.orbSecondaryHex,
              },
            });
            return;
          }
        }
        setExtractedState({ sourceKey: activeSourceKey, palette: extracted });
      });

      return () => {
        alive = false;
      };
    }, [activeSourceKey, cleanUri, portraitUri, mixCoverSpec, mixSpecKey, isDark]);

    const targetPalette =
      extractedState && extractedState.sourceKey === activeSourceKey
        ? extractedState.palette
        : syncPalette;

    // 2. Smooth native-driver opacity crossfade between previous palette and new palette
    const [renderPair, setRenderPair] = useState<{
      prev: ReactiveCoverPalette | null;
      curr: ReactiveCoverPalette;
    }>({ prev: null, curr: targetPalette });

    const fadeAnim = useRef(new Animated.Value(1)).current;
    const latestCurrRef = useRef<ReactiveCoverPalette>(targetPalette);

    useEffect(() => {
      onPaletteChange?.(targetPalette);
    }, [targetPalette, onPaletteChange]);

    useEffect(() => {
      if (targetPalette.key === latestCurrRef.current.key) return;
      const previous = latestCurrRef.current;
      latestCurrRef.current = targetPalette;

      setRenderPair({ prev: previous, curr: targetPalette });
      fadeAnim.stopAnimation();
      fadeAnim.setValue(0);

      Animated.timing(fadeAnim, {
        toValue: 1,
        duration: variant === 'home' ? 280 : 340,
        useNativeDriver: true,
      }).start(({ finished }) => {
        if (finished && latestCurrRef.current.key === targetPalette.key) {
          setRenderPair({ prev: null, curr: targetPalette });
        }
      });
    }, [targetPalette, variant, fadeAnim]);

    const veilColors: [string, string, string] = isDark
      ? ['rgba(5, 7, 11, 0.08)', 'rgba(6, 8, 13, 0.24)', 'rgba(6, 8, 12, 0.52)']
      : ['rgba(255, 255, 255, 0.03)', 'rgba(255, 255, 255, 0.14)', 'rgba(255, 255, 255, 0.34)'];

    return (
      <View style={StyleSheet.absoluteFill} pointerEvents="none">
        {renderPair.prev ? (
          <PaletteSurfaceLayer
            palette={renderPair.prev}
            variant={variant}
            gradPrefix={`${reactId}_p`}
          />
        ) : null}

        <Animated.View style={[StyleSheet.absoluteFill, { opacity: fadeAnim }]}>
          <PaletteSurfaceLayer
            palette={renderPair.curr}
            variant={variant}
            gradPrefix={`${reactId}_c`}
          />
        </Animated.View>

        {/* Subtle legibility veil that preserves cover colors & enhances Liquid Glass contrast */}
        <LinearGradient
          colors={veilColors}
          locations={[0, 0.54, 1]}
          start={{ x: 0.5, y: 0 }}
          end={{ x: 0.5, y: 1 }}
          style={StyleSheet.absoluteFill}
        />
      </View>
    );
  }
);

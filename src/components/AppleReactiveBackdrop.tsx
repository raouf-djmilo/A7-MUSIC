import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Platform, StyleSheet, useWindowDimensions, View } from 'react-native';
import Animated, {
  Easing,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { Image } from 'expo-image';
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
  showArtworkDiffusion?: boolean;
  onPaletteChange?: (palette: ReactiveCoverPalette) => void;
}

interface BackdropLayerEntry {
  id: number;
  palette: ReactiveCoverPalette;
  artworkUri: string;
}

function getResponsiveOrbLayout(variant: AppleBackdropVariant, isLandscape: boolean) {
  if (variant === 'collection') {
    if (isLandscape) {
      return {
        tl: { cx: '16%', cy: '16%', rx: '72%', ry: '92%' },
        tr: { cx: '84%', cy: '16%', rx: '72%', ry: '92%' },
        bl: { cx: '16%', cy: '84%', rx: '72%', ry: '92%' },
        br: { cx: '84%', cy: '84%', rx: '72%', ry: '92%' },
        opacities: { dark: [0.50, 0.46, 0.44, 0.42], light: [0.44, 0.40, 0.36, 0.36] },
      };
    }
    return {
      tl: { cx: '18%', cy: '16%', rx: '86%', ry: '58%' },
      tr: { cx: '84%', cy: '18%', rx: '86%', ry: '58%' },
      bl: { cx: '18%', cy: '82%', rx: '88%', ry: '56%' },
      br: { cx: '84%', cy: '82%', rx: '88%', ry: '56%' },
      opacities: { dark: [0.52, 0.48, 0.44, 0.44], light: [0.46, 0.42, 0.38, 0.38] },
    };
  }
  if (variant === 'artist') {
    if (isLandscape) {
      return {
        tl: { cx: '18%', cy: '22%', rx: '70%', ry: '88%' },
        tr: { cx: '82%', cy: '22%', rx: '70%', ry: '88%' },
        bl: { cx: '20%', cy: '82%', rx: '74%', ry: '88%' },
        br: { cx: '82%', cy: '82%', rx: '74%', ry: '88%' },
        opacities: { dark: [0.48, 0.44, 0.40, 0.38], light: [0.42, 0.38, 0.34, 0.34] },
      };
    }
    return {
      tl: { cx: '20%', cy: '38%', rx: '84%', ry: '52%' },
      tr: { cx: '82%', cy: '42%', rx: '84%', ry: '52%' },
      bl: { cx: '22%', cy: '84%', rx: '86%', ry: '50%' },
      br: { cx: '80%', cy: '84%', rx: '86%', ry: '50%' },
      opacities: { dark: [0.48, 0.44, 0.40, 0.38], light: [0.42, 0.38, 0.36, 0.34] },
    };
  }
  // home
  if (isLandscape) {
    return {
      tl: { cx: '16%', cy: '18%', rx: '72%', ry: '92%' },
      tr: { cx: '84%', cy: '18%', rx: '72%', ry: '92%' },
      bl: { cx: '18%', cy: '84%', rx: '74%', ry: '90%' },
      br: { cx: '82%', cy: '84%', rx: '74%', ry: '90%' },
      opacities: { dark: [0.50, 0.46, 0.42, 0.40], light: [0.44, 0.40, 0.34, 0.34] },
    };
  }
  return {
    tl: { cx: '16%', cy: '16%', rx: '86%', ry: '58%' },
    tr: { cx: '84%', cy: '16%', rx: '86%', ry: '58%' },
    bl: { cx: '18%', cy: '80%', rx: '88%', ry: '56%' },
    br: { cx: '82%', cy: '80%', rx: '88%', ry: '56%' },
    opacities: { dark: [0.50, 0.46, 0.42, 0.40], light: [0.44, 0.40, 0.34, 0.34] },
  };
}

function buildDiffusionCandidates(
  primaryUri: string,
  fallbackTrack?: Partial<Track> | null
): string[] {
  const urls: string[] = [];
  const seen = new Set<string>();
  const push = (u?: string | null) => {
    if (!u || typeof u !== 'string') return;
    const clean = u.trim();
    if (!clean || (!clean.startsWith('http') && !clean.startsWith('file://'))) return;
    if (!seen.has(clean)) {
      seen.add(clean);
      urls.push(clean);
    }
  };
  push(primaryUri);
  push(fallbackTrack?.thumbnail);
  const vid =
    fallbackTrack?.videoId ||
    (primaryUri.includes('/vi/') ? primaryUri.split('/vi/')[1]?.split('/')[0] : undefined);
  if (vid && vid.length >= 8 && !vid.startsWith('http')) {
    push(`https://i.ytimg.com/vi/${vid}/mqdefault.jpg`);
  }
  return urls;
}

const DiffusedArtworkUnderlay: React.FC<{
  artworkUri: string;
  fallbackTrack?: Partial<Track> | null;
  opacity: number;
  scale: number;
}> = React.memo(({ artworkUri, fallbackTrack, opacity, scale }) => {
  const candidates = useMemo(
    () => buildDiffusionCandidates(artworkUri, fallbackTrack),
    [artworkUri, fallbackTrack?.thumbnail, fallbackTrack?.videoId]
  );
  const [idx, setIdx] = useState(0);

  useEffect(() => {
    setIdx(0);
  }, [candidates.join('|')]);

  const currentUrl = candidates[idx];
  if (!currentUrl || opacity <= 0) return null;

  return (
    <Image
      source={{ uri: currentUrl }}
      style={[
        StyleSheet.absoluteFill,
        {
          opacity,
          transform: [{ scale }],
        },
      ]}
      contentFit="cover"
      allowDownscaling
      cachePolicy="memory-disk"
      blurRadius={Platform.OS === 'ios' ? 92 : 70}
      transition={0}
      onError={() => {
        if (idx < candidates.length - 1) {
          setIdx((p) => p + 1);
        }
      }}
    />
  );
});

const PaletteSurfaceLayer: React.FC<{
  palette: ReactiveCoverPalette;
  artworkUri: string;
  fallbackTrack?: Partial<Track> | null;
  variant: AppleBackdropVariant;
  isLandscape: boolean;
  showArtworkDiffusion: boolean;
  gradId: string;
}> = React.memo(
  ({
    palette,
    artworkUri,
    fallbackTrack,
    variant,
    isLandscape,
    showArtworkDiffusion,
    gradId,
  }) => {
    const layout = getResponsiveOrbLayout(variant, isLandscape);
    const ops = palette.isDark ? layout.opacities.dark : layout.opacities.light;

    const idTL = `${gradId}_tl`;
    const idTR = `${gradId}_tr`;
    const idBL = `${gradId}_bl`;
    const idBR = `${gradId}_br`;

    const cTL = palette.cornerTopLeftHex || palette.orbPrimaryHex;
    const cTR = palette.cornerTopRightHex || palette.orbSecondaryHex;
    const cBL = palette.cornerBottomLeftHex || palette.orbSecondaryHex;
    const cBR = palette.cornerBottomRightHex || palette.orbTertiaryHex;

    const artOpacity = !showArtworkDiffusion
      ? 0
      : variant === 'collection'
        ? palette.isDark
          ? 0.56
          : 0.40
        : palette.isDark
          ? 0.42
          : 0.32;
    const artScale = isLandscape ? 1.50 : 1.38;

    const renderGaussianStops = (hex: string, peak: number) => [
      <Stop key="s0" offset="0%" stopColor={hex} stopOpacity={peak} />,
      <Stop key="s1" offset="18%" stopColor={hex} stopOpacity={peak * 0.78} />,
      <Stop key="s2" offset="38%" stopColor={hex} stopOpacity={peak * 0.48} />,
      <Stop key="s3" offset="58%" stopColor={hex} stopOpacity={peak * 0.22} />,
      <Stop key="s4" offset="78%" stopColor={hex} stopOpacity={peak * 0.06} />,
      <Stop key="s5" offset="100%" stopColor={hex} stopOpacity={0} />,
    ];

    return (
      <View style={[StyleSheet.absoluteFill, { backgroundColor: palette.baseBg }]}>
        <LinearGradient
          colors={[palette.gradientTop, palette.gradientMid, palette.gradientBottom]}
          locations={[0, 0.48, 1]}
          start={{ x: isLandscape ? 0.08 : 0.14, y: 0 }}
          end={{ x: isLandscape ? 0.92 : 0.86, y: 1 }}
          style={StyleSheet.absoluteFill}
        />

        {showArtworkDiffusion && artworkUri ? (
          <DiffusedArtworkUnderlay
            artworkUri={artworkUri}
            fallbackTrack={fallbackTrack}
            opacity={artOpacity}
            scale={artScale}
          />
        ) : null}

        <Svg
          width="100%"
          height="100%"
          preserveAspectRatio="none"
          style={StyleSheet.absoluteFill}
        >
          <Defs>
            <RadialGradient id={idTL} cx={layout.tl.cx} cy={layout.tl.cy} rx={layout.tl.rx} ry={layout.tl.ry}>
              {renderGaussianStops(cTL, ops[0])}
            </RadialGradient>
            <RadialGradient id={idTR} cx={layout.tr.cx} cy={layout.tr.cy} rx={layout.tr.rx} ry={layout.tr.ry}>
              {renderGaussianStops(cTR, ops[1])}
            </RadialGradient>
            <RadialGradient id={idBL} cx={layout.bl.cx} cy={layout.bl.cy} rx={layout.bl.rx} ry={layout.bl.ry}>
              {renderGaussianStops(cBL, ops[2])}
            </RadialGradient>
            <RadialGradient id={idBR} cx={layout.br.cx} cy={layout.br.cy} rx={layout.br.rx} ry={layout.br.ry}>
              {renderGaussianStops(cBR, ops[3])}
            </RadialGradient>
          </Defs>

          <Ellipse cx={layout.tl.cx} cy={layout.tl.cy} rx={layout.tl.rx} ry={layout.tl.ry} fill={`url(#${idTL})`} />
          <Ellipse cx={layout.tr.cx} cy={layout.tr.cy} rx={layout.tr.rx} ry={layout.tr.ry} fill={`url(#${idTR})`} />
          <Ellipse cx={layout.bl.cx} cy={layout.bl.cy} rx={layout.bl.rx} ry={layout.bl.ry} fill={`url(#${idBL})`} />
          <Ellipse cx={layout.br.cx} cy={layout.br.cy} rx={layout.br.rx} ry={layout.br.ry} fill={`url(#${idBR})`} />
        </Svg>
      </View>
    );
  }
);

const FadeBackdropSlot: React.FC<{
  entry: BackdropLayerEntry;
  isBase: boolean;
  durationMs: number;
  variant: AppleBackdropVariant;
  isLandscape: boolean;
  showArtworkDiffusion: boolean;
  fallbackTrack?: Partial<Track> | null;
  gradPrefix: string;
  onSettled: (id: number) => void;
}> = React.memo(
  ({
    entry,
    isBase,
    durationMs,
    variant,
    isLandscape,
    showArtworkDiffusion,
    fallbackTrack,
    gradPrefix,
    onSettled,
  }) => {
    const opacity = useSharedValue(isBase ? 1 : 0);
    const hasStartedRef = useRef(isBase);

    useEffect(() => {
      if (isBase || hasStartedRef.current) return;
      hasStartedRef.current = true;
      opacity.value = withTiming(
        1,
        { duration: durationMs, easing: Easing.inOut(Easing.cubic) },
        (finished?: boolean) => {
          if (finished) {
            runOnJS(onSettled)(entry.id);
          }
        }
      );
    }, [isBase, durationMs, entry.id, onSettled, opacity]);

    const animatedStyle = useAnimatedStyle(() => ({
      opacity: opacity.value,
    }));

    return (
      <Animated.View style={[StyleSheet.absoluteFill, animatedStyle]}>
        <PaletteSurfaceLayer
          palette={entry.palette}
          artworkUri={entry.artworkUri}
          fallbackTrack={fallbackTrack}
          variant={variant}
          isLandscape={isLandscape}
          showArtworkDiffusion={showArtworkDiffusion}
          gradId={`${gradPrefix}_L${entry.id}`}
        />
      </Animated.View>
    );
  }
);

export const AppleReactiveBackdrop: React.FC<AppleReactiveBackdropProps> = React.memo(
  ({
    imageUri,
    fallbackTrack,
    mixCoverSpec,
    isDark,
    variant = 'home',
    showArtworkDiffusion = true,
    onPaletteChange,
  }) => {
    const { width, height } = useWindowDimensions();
    const isLandscape = width > height;
    const reactId = useId().replace(/[^a-zA-Z0-9_]/g, '');

    const cleanUri = typeof imageUri === 'string' ? imageUri.trim() : '';
    const portraitUri = mixCoverSpec?.artistPortraitUri?.trim() || '';
    const diffusionUri = mixCoverSpec ? portraitUri || cleanUri : cleanUri;

    const mixSpecKey = useMemo(() => {
      if (!mixCoverSpec) return '';
      return `mix_${(mixCoverSpec.palette || []).join('_')}_${mixCoverSpec.accentBlob || ''}_${portraitUri}`;
    }, [mixCoverSpec, portraitUri]);

    const activeSourceKey = mixCoverSpec
      ? `mix::${mixSpecKey}::${isDark}`
      : `img::${cleanUri}::${isDark}`;

    const resolveSyncHitOrNull = useCallback((): ReactiveCoverPalette | null => {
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
        return getExtractedCoverPaletteSync(cleanUri, isDark);
      }
      return null;
    }, [mixCoverSpec, mixSpecKey, portraitUri, cleanUri, isDark]);

    const fallbackPalette = useMemo(
      () =>
        buildFallbackReactivePalette(
          fallbackTrack || { videoId: cleanUri || 'home', thumbnail: cleanUri },
          isDark
        ),
      [fallbackTrack?.videoId, fallbackTrack?.title, cleanUri, isDark]
    );

    const initialPalette = useMemo(
      () => resolveSyncHitOrNull() || fallbackPalette,
      // Intentionally only read for mount seed; transitions below handle updates cleanly
      // eslint-disable-next-line react-hooks/exhaustive-deps
      []
    );

    const seqRef = useRef(1);
    const committedKeyRef = useRef(`${initialPalette.key}::${diffusionUri}`);
    const latestPaletteRef = useRef<ReactiveCoverPalette>(initialPalette);

    const [layers, setLayers] = useState<BackdropLayerEntry[]>(() => [
      { id: 1, palette: initialPalette, artworkUri: diffusionUri },
    ]);

    const commitLayer = useCallback(
      (palette: ReactiveCoverPalette, artworkUrl: string) => {
        const signature = `${palette.key}::${artworkUrl}`;
        if (signature === committedKeyRef.current) return;
        committedKeyRef.current = signature;
        latestPaletteRef.current = palette;
        onPaletteChange?.(palette);

        const nextId = ++seqRef.current;
        setLayers((prev) => {
          const next = [...prev, { id: nextId, palette, artworkUri: artworkUrl }];
          // Cap ring stack at 3 entries during ultra-fast carousel flicks while preserving bottom anchor
          if (next.length > 3) {
            return [next[0], next[next.length - 2], next[next.length - 1]];
          }
          return next;
        });
      },
      [onPaletteChange]
    );

    const handleLayerSettled = useCallback((settledId: number) => {
      setLayers((prev) => {
        if (prev.length <= 1) return prev;
        const idx = prev.findIndex((l) => l.id === settledId);
        if (idx <= 0) return prev;
        return prev.slice(idx);
      });
    }, []);

    useEffect(() => {
      onPaletteChange?.(latestPaletteRef.current);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => {
      let alive = true;
      let graceTimer: ReturnType<typeof setTimeout> | null = null;

      const syncHit = resolveSyncHitOrNull();
      if (syncHit) {
        commitLayer(syncHit, diffusionUri);
        // Also warm portrait if mixCoverSpec didn't have portrait cached yet
        if (!mixCoverSpec || !portraitUri || getExtractedCoverPaletteSync(portraitUri, isDark)) {
          return;
        }
      }

      const targetUri = mixCoverSpec ? portraitUri : cleanUri;
      const hasUrl = Boolean(targetUri && (targetUri.startsWith('http') || targetUri.startsWith('file://')));
      const hasFallbackHints = Boolean(fallbackTrack?.videoId || fallbackTrack?.title);
      if (!hasUrl && !hasFallbackHints) {
        if (!syncHit) {
          commitLayer(fallbackPalette, diffusionUri);
        }
        return;
      }

      // Hold the previous track's settled colors silently for up to 200ms while Rust computes
      // the new track's authentic 4-corner palette -> single pure transition, zero flash glitch!
      graceTimer = setTimeout(() => {
        graceTimer = null;
        if (alive && !syncHit) {
          commitLayer(fallbackPalette, diffusionUri);
        }
      }, 200);

      extractCoverPaletteAsync(hasUrl ? targetUri : null, isDark, {
        videoId: fallbackTrack?.videoId,
        title: fallbackTrack?.title,
        artist: fallbackTrack?.artist,
      }).then((extracted) => {
        if (!alive) return;
        if (graceTimer) {
          clearTimeout(graceTimer);
          graceTimer = null;
        }
        if (!extracted) {
          if (!syncHit) commitLayer(fallbackPalette, diffusionUri);
          return;
        }
        if (mixCoverSpec) {
          const baseSpec = buildPaletteFromMixCoverSpec(mixCoverSpec, isDark, mixSpecKey);
          if (baseSpec) {
            commitLayer(
              {
                ...baseSpec,
                key: `${baseSpec.key}_p_${extracted.key}`,
                orbSecondary: extracted.orbPrimary,
                orbSecondaryHex: extracted.orbPrimaryHex,
                orbTertiary: extracted.orbSecondary,
                orbTertiaryHex: extracted.orbSecondaryHex,
              },
              diffusionUri
            );
            return;
          }
        }
        commitLayer(extracted, extracted.resolvedArtworkUrl || diffusionUri);
      });

      return () => {
        alive = false;
        if (graceTimer) clearTimeout(graceTimer);
      };
    }, [
      activeSourceKey,
      cleanUri,
      portraitUri,
      diffusionUri,
      fallbackTrack?.videoId,
      fallbackTrack?.title,
      fallbackTrack?.artist,
      mixCoverSpec,
      mixSpecKey,
      isDark,
      fallbackPalette,
      resolveSyncHitOrNull,
      commitLayer,
    ]);

    const veilColors: [string, string, string] = isDark
      ? variant === 'collection'
        ? ['rgba(6, 8, 12, 0.14)', 'rgba(6, 8, 12, 0.28)', 'rgba(6, 8, 12, 0.56)']
        : ['rgba(6, 8, 12, 0.10)', 'rgba(6, 8, 12, 0.24)', 'rgba(6, 8, 12, 0.50)']
      : ['rgba(255, 255, 255, 0.10)', 'rgba(255, 255, 255, 0.30)', 'rgba(255, 255, 255, 0.62)'];

    const fadeDurationMs = variant === 'home' ? 320 : 380;

    return (
      <View style={StyleSheet.absoluteFill} pointerEvents="none">
        {layers.map((entry, index) => (
          <FadeBackdropSlot
            key={entry.id}
            entry={entry}
            isBase={index === 0}
            durationMs={fadeDurationMs}
            variant={variant}
            isLandscape={isLandscape}
            showArtworkDiffusion={showArtworkDiffusion}
            fallbackTrack={fallbackTrack}
            gradPrefix={reactId}
            onSettled={handleLayerSettled}
          />
        ))}

        <LinearGradient
          colors={veilColors}
          locations={[0, 0.52, 1]}
          start={{ x: 0.5, y: 0 }}
          end={{ x: 0.5, y: 1 }}
          style={StyleSheet.absoluteFill}
        />
      </View>
    );
  }
);

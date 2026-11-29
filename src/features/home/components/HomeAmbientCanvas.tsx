import React, { useMemo } from 'react';
import { View, StyleSheet, Platform } from 'react-native';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import type { Track } from '../../../store/useAudioStore';
import { getUniversalStudioArtworkSource } from '../../../utils/artworkHelper';
import { getTrackAtmosphericTint } from '../../../services/atmosphericColorEngine';

interface HomeAmbientCanvasProps {
  track?: Track;
  isDark: boolean;
}

/**
 * Full-bleed 120fps atmospheric background reflecting the active Home card artwork.
 * Uses pure pre-blurred cover diffusion + calibrated gradient (zero live BlurView rotation lag).
 */
export const HomeAmbientCanvas: React.FC<HomeAmbientCanvasProps> = React.memo(({ track, isDark }) => {
  const ambientArtworkSources = useMemo(() => {
    return getUniversalStudioArtworkSource(
      track?.thumbnail,
      track?.title,
      track?.artist,
      track?.videoId
    );
  }, [track?.videoId, track?.thumbnail, track?.title, track?.artist]);

  const homeTint = useMemo(
    () => getTrackAtmosphericTint(track, isDark),
    [track?.videoId, isDark]
  );

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      <View
        style={[
          StyleSheet.absoluteFill,
          { backgroundColor: isDark ? (homeTint.bottom || '#0A0C12') : '#F4F3EE' },
        ]}
      />

      {ambientArtworkSources && ambientArtworkSources.length > 0 && (
        <Image
          source={ambientArtworkSources}
          style={[
            StyleSheet.absoluteFill,
            {
              transform: [{ scale: 1.85 }],
              opacity: isDark ? 0.85 : 0.62,
            },
          ]}
          contentFit="cover"
          blurRadius={Platform.OS === 'ios' ? 64 : 36}
          priority="high"
          cachePolicy="memory-disk"
          transition={120}
        />
      )}

      <LinearGradient
        colors={
          isDark
            ? [
                'rgba(8, 10, 14, 0.36)',
                'rgba(8, 10, 14, 0.14)',
                'rgba(8, 10, 14, 0.22)',
                'rgba(8, 10, 14, 0.56)',
              ]
            : [
                'rgba(255, 255, 255, 0.68)',
                'rgba(255, 255, 255, 0.30)',
                'rgba(244, 243, 238, 0.45)',
                'rgba(244, 243, 238, 0.82)',
              ]
        }
        locations={[0, 0.25, 0.62, 1]}
        start={{ x: 0.5, y: 0 }}
        end={{ x: 0.5, y: 1 }}
        style={StyleSheet.absoluteFill}
      />
    </View>
  );
});

export default HomeAmbientCanvas;

import React, { useMemo } from 'react';
import type { Track } from '../../../store/useAudioStore';
import { getUniversalStudioArtwork } from '../../../utils/artworkHelper';
import { AppleReactiveBackdrop } from '../../../components/AppleReactiveBackdrop';

interface HomeAmbientCanvasProps {
  track?: Track;
  isDark: boolean;
}

/**
 * Full-bleed Apple Music style dominant-color reactive canvas for Home.
 * Samples actual cover pixels (zero blurry photo outlines) for harmonious
 * multi-tone illumination in both Light Mode and Dark Mode.
 */
export const HomeAmbientCanvas: React.FC<HomeAmbientCanvasProps> = React.memo(({ track, isDark }) => {
  const artworkUri = useMemo(() => {
    return getUniversalStudioArtwork(
      track?.thumbnail,
      track?.title,
      track?.artist,
      track?.videoId
    );
  }, [track?.videoId, track?.thumbnail, track?.title, track?.artist]);

  return (
    <AppleReactiveBackdrop
      variant="home"
      imageUri={artworkUri}
      fallbackTrack={track}
      isDark={isDark}
    />
  );

});

export default HomeAmbientCanvas;

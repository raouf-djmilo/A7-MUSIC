import React, { memo } from 'react';
import type { Track } from '../../../store/useAudioStore';
import { CoverFlowMusicCarousel } from './CoverFlowMusicCarousel';

interface HomeHeroStageProps {
  tracks: Track[];
  onActiveCardChange: (track: Track) => void;
  onTrackSelect: (track: Track) => void;
  onLoadMore: () => void;
}

/**
 * Isolated CoverFlow Swipe Stage:
 * Memoized boundary prevents Quick Picks, Mixes, or below-the-fold refreshes from
 * touching or interrupting active CoverFlow swipe gestures.
 */
export const HomeHeroStage: React.FC<HomeHeroStageProps> = memo(
  ({ tracks, onActiveCardChange, onTrackSelect, onLoadMore }) => (
    <CoverFlowMusicCarousel
      tracks={tracks}
      onActiveCardChange={onActiveCardChange}
      onTrackSelect={onTrackSelect}
      onLoadMore={onLoadMore}
    />
  )
);

import React, { memo } from 'react';
import { useAudioStore, type Track } from '../../../store/useAudioStore';
import { useHomeFocusStore } from '../store/useHomeFocusStore';
import { HomeAmbientCanvas } from './HomeAmbientCanvas';

interface HomeAmbientStageProps {
  fallbackTrack?: Track;
  isDark: boolean;
}

/**
 * Isolated Ambient Canvas subscriber:
 * Crossfades background hue cleanly on card swipe without re-rendering DashboardScreen.
 */
export const HomeAmbientStage: React.FC<HomeAmbientStageProps> = memo(
  ({ fallbackTrack, isDark }) => {
    const ambientTrack = useHomeFocusStore((s) => s.ambientTrack);
    const currentTrack = useAudioStore((s) => s.currentTrack);
    const resolvedTrack = ambientTrack || currentTrack || fallbackTrack;

    return <HomeAmbientCanvas track={resolvedTrack} isDark={isDark} />;
  }
);

HomeAmbientStage.displayName = 'HomeAmbientStage';

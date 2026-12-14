import { create } from 'zustand';

interface PlaybackProgressState {
  positionMillis: number;
  durationMillis: number;
  seekVersion: number;
  setProgress: (positionMillis: number, durationMillis?: number) => void;
  notifySeek: (positionMillis: number) => void;
  resetProgress: (durationMillis?: number) => void;
}

/**
 * Isolated high-frequency playback progress store (2-3x/sec ticks).
 * Only timeline scrubbers and mini progress bars subscribe here so
 * `useAudioStore` consumers never re-render on playback progress ticks.
 */
export const usePlaybackProgressStore = create<PlaybackProgressState>((set) => ({
  positionMillis: 0,
  durationMillis: 180000,
  seekVersion: 0,

  setProgress: (positionMillis, durationMillis) =>
    set((s) => ({
      positionMillis,
      durationMillis:
        typeof durationMillis === 'number' && durationMillis > 0
          ? durationMillis
          : s.durationMillis,
    })),

  notifySeek: (positionMillis) =>
    set((s) => ({
      positionMillis,
      seekVersion: s.seekVersion + 1,
    })),

  resetProgress: (durationMillis = 180000) =>
    set((s) => ({
      positionMillis: 0,
      durationMillis: durationMillis > 0 ? durationMillis : 180000,
      seekVersion: s.seekVersion + 1,
    })),
}));

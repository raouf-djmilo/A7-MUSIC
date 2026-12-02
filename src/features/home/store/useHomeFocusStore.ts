import { startTransition } from 'react';
import { create } from 'zustand';
import type { Track } from '../../../store/useAudioStore';

interface HomeFocusState {
  ambientTrack: Track | null;
  setAmbientTrack: (track: Track | null, immediate?: boolean) => void;
  resetFocus: (initialTrack?: Track | null) => void;
}

let ambientDebounceTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * Isolated ultra-lightweight store for Home backdrop glow:
 * Strictly separated from Quick Picks & below-the-fold rails so fast CoverFlow
 * swiping runs lock-free at 120fps on the GPU thread.
 */
export const useHomeFocusStore = create<HomeFocusState>((set) => ({
  ambientTrack: null,

  setAmbientTrack: (track, immediate = false) => {
    if (ambientDebounceTimer) {
      clearTimeout(ambientDebounceTimer);
      ambientDebounceTimer = null;
    }
    if (!track?.videoId) return;

    if (immediate) {
      set((prev) =>
        prev.ambientTrack?.videoId === track.videoId ? prev : { ambientTrack: track }
      );
      return;
    }

    // Subtle settle guard prevents background gradient fades from thrashing during rapid flicks
    ambientDebounceTimer = setTimeout(() => {
      startTransition(() => {
        set((prev) =>
          prev.ambientTrack?.videoId === track.videoId ? prev : { ambientTrack: track }
        );
      });
    }, 150);
  },

  resetFocus: (initialTrack = null) => {
    if (ambientDebounceTimer) {
      clearTimeout(ambientDebounceTimer);
      ambientDebounceTimer = null;
    }
    set({ ambientTrack: initialTrack });
  },
}));

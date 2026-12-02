import React, { memo, useEffect, useRef, useState, useCallback, startTransition } from 'react';
import { useAudioStore, type Track } from '../../../store/useAudioStore';
import { useNetworkStore } from '../../../services/networkService';
import { getLearnedTasteProfile } from '../../../services/infiniteRecommendationEngine';
import {
  buildUnifiedTasteVector,
  generateReactiveQuickPicks,
  getCachedReactiveQuickPicksSync,
  loadDeepTasteGraph,
  type HomeMoodFilter,
} from '../../../services/recommendation';
import type { YouTubeAccountTasteProfile } from '../../../services/youtubeAccountSyncService';
import { HomeQuickPicksSection } from './HomeQuickPicksSection';

interface HomeQuickPicksContainerProps {
  initialTracks: Track[];
  fallbackPool: Track[];
  userId: string | null;
  youtubeProfile: YouTubeAccountTasteProfile | null;
  selectedMood: HomeMoodFilter;
  refreshTrigger: number;
  isAr: boolean;
  onPlayTrack: (track: Track, queue: Track[], index: number) => void;
}

/**
 * 100% Decoupled 9-Track Quick Picks module:
 * - Completely isolated from Hero CoverFlow card swiping (zero swipe-triggered queries or re-renders).
 * - Initializes immediately from the dashboard feed and refreshes only on user action or pull-to-refresh.
 */
export const HomeQuickPicksContainer: React.FC<HomeQuickPicksContainerProps> = memo(
  ({
    initialTracks,
    fallbackPool,
    userId,
    youtubeProfile,
    selectedMood,
    refreshTrigger,
    isAr,
    onPlayTrack,
  }) => {
    const [picks, setPicks] = useState<Track[]>(() => (initialTracks || []).slice(0, 9));
    const [refreshing, setRefreshing] = useState(false);

    const localNonceRef = useRef(0);
    const latestRequestKeyRef = useRef('');
    const youtubeProfileRef = useRef(youtubeProfile);
    youtubeProfileRef.current = youtubeProfile;
    const fallbackPoolRef = useRef(fallbackPool);
    fallbackPoolRef.current = fallbackPool;
    const picksRef = useRef(picks);
    picksRef.current = picks;

    // Sync cleanly whenever the top-level Home dashboard payload updates
    useEffect(() => {
      if (initialTracks && initialTracks.length > 0) {
        startTransition(() => {
          setPicks(initialTracks.slice(0, 9));
        });
      }
    }, [initialTracks]);

    const runQuickPicksRefresh = useCallback(
      async (forceRefresh: boolean) => {
        if (!useNetworkStore.getState().isOnline) return;
        const storeState = useAudioStore.getState();
        const seedTrack =
          storeState.currentTrack ||
          picksRef.current[0] ||
          fallbackPoolRef.current[0] ||
          null;
        if (!seedTrack?.videoId) return;

        const scopeKey = userId || 'guest';
        const nonce = localNonceRef.current + refreshTrigger;

        if (!forceRefresh) {
          const cached = getCachedReactiveQuickPicksSync(
            scopeKey,
            seedTrack.videoId,
            selectedMood,
            nonce
          );
          if (cached && cached.length > 0) {
            setPicks(cached.slice(0, 9));
            return;
          }
        }

        const tag = `${scopeKey}::${seedTrack.videoId}::${selectedMood}::${nonce}`;
        latestRequestKeyRef.current = tag;
        setRefreshing(true);

        try {
          await loadDeepTasteGraph(userId).catch(() => null);
          const learned = await getLearnedTasteProfile().catch(() => null);
          const likedObjects = storeState.activeUserId
            ? storeState.savedLibraryTracks
            : storeState.guestLikedTracks;

          const taste = buildUnifiedTasteVector(
            {
              uid: userId,
              activeTrack: seedTrack,
              history: storeState.history,
              likedTrackIds: storeState.likedTrackIds,
              likedTracks: likedObjects,
              followedArtists: storeState.followedArtists,
              youtubeTaste: youtubeProfileRef.current,
            },
            learned?.artistScores
          );

          const nextNine = await generateReactiveQuickPicks({
            seedTrack,
            taste,
            mood: selectedMood,
            fallbackPool: fallbackPoolRef.current,
            refreshNonce: nonce,
            forceRefresh,
          });

          if (latestRequestKeyRef.current === tag && nextNine.length > 0) {
            startTransition(() => {
              setPicks(nextNine.slice(0, 9));
            });
          }
        } catch {
          // Non-fatal
        } finally {
          if (latestRequestKeyRef.current === tag) {
            setRefreshing(false);
          }
        }
      },
      [userId, selectedMood, refreshTrigger]
    );

    useEffect(() => {
      if (refreshTrigger <= 0) return;
      const rafId = requestAnimationFrame(() => {
        runQuickPicksRefresh(true);
      });
      return () => cancelAnimationFrame(rafId);
    }, [refreshTrigger, runQuickPicksRefresh]);

    const handleManualRefresh = useCallback(() => {
      localNonceRef.current += 1;
      requestAnimationFrame(() => {
        runQuickPicksRefresh(true);
      });
    }, [runQuickPicksRefresh]);

    const handleShufflePlayAll = useCallback(() => {
      if (picks.length > 0) {
        onPlayTrack(picks[0], picks, 0);
      }
    }, [picks, onPlayTrack]);

    return (
      <HomeQuickPicksSection
        tracks={picks}
        refreshing={refreshing}
        isAr={isAr}
        onPlayTrack={onPlayTrack}
        onRefreshPicks={handleManualRefresh}
        onShufflePlayAll={handleShufflePlayAll}
      />
    );
  }
);

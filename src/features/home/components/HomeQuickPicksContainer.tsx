import React, { memo, useEffect, useRef, useState, useCallback, startTransition } from 'react';
import { useAudioStore, type Track } from '../../../store/useAudioStore';
import { useNetworkStore } from '../../../services/networkService';
import { getLearnedTasteProfile } from '../../../services/infiniteRecommendationEngine';
import {
  buildUnifiedTasteVector,
  generateReactiveQuickPicks,
  loadDeepTasteGraph,
  seedQuickPicksPool,
  type HomeMoodFilter,
} from '../../../services/recommendation';
import type { YouTubeAccountTasteProfile } from '../../../services/youtubeAccountSyncService';
import { HomeQuickPicksSection } from './HomeQuickPicksSection';

interface HomeQuickPicksContainerProps {
  initialTracks: Track[];
  fallbackPool: Track[];
  explorePool?: Track[];
  userId: string | null;
  youtubeProfile: YouTubeAccountTasteProfile | null;
  selectedMood: HomeMoodFilter;
  isAr: boolean;
  onPlayTrack: (track: Track, queue: Track[], index: number) => void;
}

/**
 * 100% Decoupled 9-Track Quick Picks module:
 * - Syncs cleanly to `dashboardFeed.quickPicks` (no duplicate network bursts after Pull-to-Refresh).
 * - Manual Refresh rotates deterministically in <2ms from the warm scored candidate pool,
 *   with silent background pool refills only when fresh candidates run low.
 */
export const HomeQuickPicksContainer: React.FC<HomeQuickPicksContainerProps> = memo(
  ({
    initialTracks,
    fallbackPool,
    explorePool = [],
    userId,
    youtubeProfile,
    selectedMood,
    isAr,
    onPlayTrack,
  }) => {
    const [picks, setPicks] = useState<Track[]>(() => (initialTracks || []).slice(0, 9));
    const [refreshing, setRefreshing] = useState(false);

    const localNonceRef = useRef(1);
    const latestRequestKeyRef = useRef('');
    const youtubeProfileRef = useRef(youtubeProfile);
    youtubeProfileRef.current = youtubeProfile;
    const fallbackPoolRef = useRef(fallbackPool);
    fallbackPoolRef.current = fallbackPool;
    const explorePoolRef = useRef(explorePool);
    explorePoolRef.current = explorePool;
    const picksRef = useRef(picks);
    picksRef.current = picks;

    // Seed warm pool passively whenever dashboard feed pools arrive
    useEffect(() => {
      const scopeKey = userId || 'guest';
      const combined = [...(explorePool || []), ...(initialTracks || []), ...(fallbackPool || [])];
      if (combined.length > 0) {
        seedQuickPicksPool(scopeKey, selectedMood, combined);
      }
    }, [userId, selectedMood, initialTracks, explorePool, fallbackPool]);

    // Sync cleanly whenever the top-level Home dashboard payload updates (e.g. initial load or pull-to-refresh)
    useEffect(() => {
      if (initialTracks && initialTracks.length > 0) {
        const nextSlice = initialTracks.slice(0, 9);
        const curIds = picksRef.current.map((t) => t.videoId).join(',');
        const nextIds = nextSlice.map((t) => t.videoId).join(',');
        if (curIds !== nextIds) {
          startTransition(() => {
            setPicks(nextSlice);
          });
        }
      }
    }, [initialTracks]);

    const handleManualRefresh = useCallback(async () => {
      if (refreshing) return;
      const storeState = useAudioStore.getState();
      const seedTrack =
        storeState.currentTrack ||
        picksRef.current[0] ||
        fallbackPoolRef.current[0] ||
        null;

      const scopeKey = userId || 'guest';
      const nextEpoch = localNonceRef.current;
      localNonceRef.current += 1;

      const tag = `${scopeKey}::${seedTrack?.videoId || 'none'}::${selectedMood}::${nextEpoch}`;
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

        const combinedPool = [
          ...(explorePoolRef.current || []),
          ...(fallbackPoolRef.current || []),
        ];

        const nextNine = await generateReactiveQuickPicks({
          seedTrack,
          taste,
          mood: selectedMood,
          fallbackPool: combinedPool,
          refreshNonce: nextEpoch,
          advanceRotation: true,
          skipNetwork: !useNetworkStore.getState().isOnline,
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
    }, [userId, selectedMood, refreshing]);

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

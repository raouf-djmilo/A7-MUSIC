import { useEffect, useState, useCallback, useRef } from 'react';
import { useAudioStore, Track } from '../../../store/useAudioStore';
import {
  fetchInfiniteRadioNextBatch,
  getCachedInfiniteRadio,
  getLearnedTasteProfile,
  recordUserSignal,
  resetInfiniteRadioSession,
  saveCachedInfiniteRadio,
  setRecommendationUserScope,
} from '../../../services/infiniteRecommendationEngine';
import {
  getDashboardFeedCache,
  getDashboardFeedCacheSync,
  getHomeDashboardFeed,
  learnFromSignal,
  type HomeDashboardFeed,
  type HomeMoodFilter,
} from '../../../services/recommendation';
import { useAuth } from '../../../providers/AuthProvider';
import { musicDnaService } from '../../../services/musicDnaService';
import { useNetworkStore } from '../../../services/networkService';
import { useDownloadStore, DownloadedTrack, downloadedTrackToQueueTrack } from '../../../services/downloadService';
import type { HomeTrack } from '../types/home.types';
import { buildInitialHomeQueue } from '../utils/homeTrackUtils';
import { useHomeFocusStore } from '../store/useHomeFocusStore';

function mapDownloadedToHomeTracks(list: DownloadedTrack[]): HomeTrack[] {
  return list
    .filter((d) => Boolean(d?.videoId && (d?.audioLocalUri || d?.videoLocalUri)))
    .map((d) => ({
      ...downloadedTrackToQueueTrack(d),
      id: d.videoId,
    }));
}

/**
 * Slim Home Radio & Dashboard orchestrator:
 * - Strictly isolates Hero CoverFlow swipe state inside `useHomeFocusStore` so swipes
 *   never re-render `DashboardScreen` or below-the-fold rails.
 * - Quick Picks updates independently inside `HomeQuickPicksContainer` after interactions finish.
 */
export const useHomeRadioQueue = () => {
  const { user, youtubeProfile, youtubeSyncing, syncYouTubeNow } = useAuth();
  const currentTrack = useAudioStore((s) => s.currentTrack);
  const audioQueue = useAudioStore((s) => s.queue);
  const currentContextName = useAudioStore((s) => s.currentContextName);
  const likedTrackIds = useAudioStore((s) => s.likedTrackIds);
  const playTrack = useAudioStore((s) => s.playTrack);
  const history = useAudioStore((s) => s.history);
  const isOnline = useNetworkStore((s) => s.isOnline);
  const downloadedTracks = useDownloadStore((s) => s.downloadedTracks);

  const [selectedMood, setSelectedMood] = useState<HomeMoodFilter>('all');
  const selectedMoodRef = useRef<HomeMoodFilter>('all');
  selectedMoodRef.current = selectedMood;

  const [tracks, setTracks] = useState<HomeTrack[]>(() =>
    buildInitialHomeQueue(currentTrack, history)
  );
  const [dashboardFeed, setDashboardFeed] = useState<HomeDashboardFeed | null>(() =>
    getDashboardFeedCacheSync(user?.id || 'guest', 'all')
  );
  const [refreshing, setRefreshing] = useState(false);
  const [refreshTrigger, setRefreshTrigger] = useState(0);

  const isFetchingMoreRef = useRef(false);
  const tracksRef = useRef(tracks);
  tracksRef.current = tracks;
  const currentTrackRef = useRef(currentTrack);
  currentTrackRef.current = currentTrack;
  const lastFocusedRef = useRef<{ track: Track; focusedAt: number } | null>(null);
  const youtubeProfileRef = useRef(youtubeProfile);
  youtubeProfileRef.current = youtubeProfile;
  const userRef = useRef(user);
  userRef.current = user;

  const wasOfflineRef = useRef(!isOnline);

  const loadDynamicRadio = useCallback(
    async (options?: { forceRefresh?: boolean; mood?: HomeMoodFilter }) => {
      const targetMood = options?.mood || selectedMoodRef.current;
      const scopeUid = userRef.current?.id || null;
      const scopeKey = scopeUid || 'guest';

      try {
        const onlineNow = useNetworkStore.getState().isOnline;
        if (!onlineNow) {
          await useDownloadStore.getState().loadManifest().catch(() => {});
          const localHomeTracks = mapDownloadedToHomeTracks(
            useDownloadStore.getState().downloadedTracks
          );
          const [cachedTracks, cachedDash] = await Promise.all([
            getCachedInfiniteRadio().catch(() => [] as Track[]),
            getDashboardFeedCache(scopeKey, targetMood).catch(() => null),
          ]);
          const storeState = useAudioStore.getState();

          if (cachedDash) {
            setDashboardFeed(cachedDash);
          }

          setTracks((prev) => {
            const seen = new Set<string>();
            const merged: HomeTrack[] = [];
            const pushUnique = (item?: Track | HomeTrack | null) => {
              if (!item?.videoId || seen.has(item.videoId)) return;
              seen.add(item.videoId);
              merged.push({ ...item, id: item.videoId });
            };

            if (storeState.currentTrack?.videoId) pushUnique(storeState.currentTrack);
            localHomeTracks.forEach(pushUnique);
            prev.forEach(pushUnique);
            (cachedTracks || []).forEach(pushUnique);
            return merged.length > 0 ? merged : prev;
          });
          return;
        }

        if (!options?.forceRefresh) {
          const [cachedTracks, cachedDash] = await Promise.all([
            getCachedInfiniteRadio().catch(() => null),
            getDashboardFeedCache(scopeKey, targetMood).catch(() => null),
          ]);
          if (cachedDash) {
            setDashboardFeed(cachedDash);
          }
          if (cachedTracks && cachedTracks.length > 0) {
            setTracks((prev) => {
              const seen = new Set(prev.map((t) => t.videoId));
              const toAdd = cachedTracks.filter((t) => t.videoId && !seen.has(t.videoId));
              return toAdd.length > 0
                ? [...prev, ...toAdd.map((t) => ({ ...t, id: t.videoId }))]
                : prev;
            });
          }
        }

        const storeState = useAudioStore.getState();
        const learned = await getLearnedTasteProfile().catch(() => null);
        const likedObjects = storeState.activeUserId
          ? storeState.savedLibraryTracks
          : storeState.guestLikedTracks;

        const { feed } = await getHomeDashboardFeed(
          {
            uid: scopeUid,
            activeTrack: storeState.currentTrack,
            history: storeState.history,
            likedTrackIds: storeState.likedTrackIds,
            likedTracks: likedObjects,
            followedArtists: storeState.followedArtists,
            youtubeTaste: youtubeProfileRef.current,
          },
          {
            mood: targetMood,
            activeTrack: storeState.currentTrack,
            forceRefresh: options?.forceRefresh,
            learnedArtistScores: learned?.artistScores,
          }
        );

        setDashboardFeed(feed);

        const fresh = feed.heroTracks || [];
        if (fresh.length > 0) {
          saveCachedInfiniteRadio(fresh).catch(() => {});
          setTracks((prev) => {
            const seen = new Set<string>();
            const merged: HomeTrack[] = [];

            if (storeState.currentTrack?.videoId && !seen.has(storeState.currentTrack.videoId)) {
              seen.add(storeState.currentTrack.videoId);
              merged.push({ ...storeState.currentTrack, id: storeState.currentTrack.videoId });
            }

            if (!options?.forceRefresh) {
              for (const existing of prev) {
                if (existing?.videoId && !seen.has(existing.videoId)) {
                  seen.add(existing.videoId);
                  merged.push(existing);
                }
              }
            }

            for (const t of fresh) {
              if (t.videoId && !seen.has(t.videoId)) {
                seen.add(t.videoId);
                merged.push({ ...t, id: t.videoId });
              }
            }

            return merged.length > 0 ? merged : prev;
          });
        }
      } catch (err) {
        console.warn('[useHomeRadioQueue] Dynamic Home load warning:', err);
      }
    },
    []
  );

  const activeScopeKey = `${user?.id || 'guest'}::${youtubeProfile?.syncedAt || 0}`;
  const lastScopeKeyRef = useRef<string>(activeScopeKey);

  useEffect(() => {
    if (lastScopeKeyRef.current !== activeScopeKey) {
      lastScopeKeyRef.current = activeScopeKey;
      setRecommendationUserScope(user?.id || null)
        .then(() => {
          resetInfiniteRadioSession();
          const current = currentTrackRef.current;
          setTracks(current?.videoId ? [{ ...current, id: current.videoId }] : []);
          useHomeFocusStore.getState().resetFocus(current);
          setDashboardFeed(null);
          loadDynamicRadio({ forceRefresh: true });
        })
        .catch(() => {
          loadDynamicRadio({ forceRefresh: true });
        });
      return;
    }
    loadDynamicRadio();
  }, [activeScopeKey, user?.id, loadDynamicRadio]);

  useEffect(() => {
    if (!isOnline) {
      wasOfflineRef.current = true;
      const localHomeTracks = mapDownloadedToHomeTracks(downloadedTracks);
      if (localHomeTracks.length > 0) {
        setTracks((prev) => {
          const seen = new Set<string>();
          const merged: HomeTrack[] = [];
          localHomeTracks.forEach((t) => {
            if (t.videoId && !seen.has(t.videoId)) {
              seen.add(t.videoId);
              merged.push(t);
            }
          });
          prev.forEach((t) => {
            if (t.videoId && !seen.has(t.videoId)) {
              seen.add(t.videoId);
              merged.push(t);
            }
          });
          return merged;
        });
      }
    } else if (wasOfflineRef.current) {
      wasOfflineRef.current = false;
      loadDynamicRadio();
    }
  }, [isOnline, downloadedTracks, loadDynamicRadio]);

  const handleSelectMood = useCallback(
    (nextMood: HomeMoodFilter) => {
      if (nextMood === selectedMoodRef.current) return;
      setSelectedMood(nextMood);
      selectedMoodRef.current = nextMood;
      const scopeKey = userRef.current?.id || 'guest';
      const syncCached = getDashboardFeedCacheSync(scopeKey, nextMood);
      if (syncCached) {
        setDashboardFeed(syncCached);
      }
      loadDynamicRadio({ mood: nextMood });
    },
    [loadDynamicRadio]
  );

  const handleLoadMoreTracks = useCallback(async () => {
    if (!useNetworkStore.getState().isOnline) return;
    if (isFetchingMoreRef.current) return;
    isFetchingMoreRef.current = true;

    try {
      const latestTracks = tracksRef.current;
      const activeFocal = currentTrackRef.current || latestTracks[latestTracks.length - 1];
      if (!activeFocal) return;

      const existingIds = new Set(
        latestTracks.map((t) => t.videoId).filter(Boolean) as string[]
      );
      const newBatch = await fetchInfiniteRadioNextBatch(activeFocal, existingIds);

      if (newBatch.length > 0) {
        setTracks((prev) => {
          const seen = new Set(prev.map((t) => t.videoId));
          const toAdd: HomeTrack[] = [];
          for (const nb of newBatch) {
            if (nb.videoId && !seen.has(nb.videoId)) {
              seen.add(nb.videoId);
              toAdd.push({ ...nb, id: nb.videoId });
            }
          }
          return toAdd.length > 0 ? [...prev, ...toAdd] : prev;
        });
      }
    } catch (e) {
      console.warn('[useHomeRadioQueue] Infinite radio load more error:', e);
    } finally {
      isFetchingMoreRef.current = false;
    }
  }, []);

  useEffect(() => {
    if (currentContextName === 'Dashboard' && tracks.length > audioQueue.length) {
      useAudioStore.setState({ queue: tracks, currentQueue: tracks });
    }
  }, [tracks, audioQueue.length, currentContextName]);

  useEffect(() => {
    if (currentContextName === 'Dashboard' && audioQueue.length > tracks.length) {
      setTracks((prev) => {
        const seen = new Set(prev.map((t) => t.videoId));
        const missing = audioQueue.filter((t) => t.videoId && !seen.has(t.videoId));
        if (missing.length > 0) {
          return [...prev, ...missing.map((t) => ({ ...t, id: t.videoId }))];
        }
        return prev;
      });
    }
  }, [audioQueue, currentContextName, tracks.length]);

  useEffect(() => {
    if (currentTrack?.videoId) {
      useHomeFocusStore.getState().setAmbientTrack(currentTrack);
      setTracks((prev) => {
        const exists = prev.some((t) => t.videoId === currentTrack.videoId);
        if (exists) return prev;
        return [...prev, { ...currentTrack, id: currentTrack.videoId }];
      });
    }
  }, [currentTrack?.videoId]);

  const handleActiveCardChange = useCallback((track: Track) => {
    if (!track?.videoId) return;
    const now = Date.now();
    const prevFocus = lastFocusedRef.current;
    if (prevFocus && prevFocus.track.videoId !== track.videoId) {
      const dwellMs = now - prevFocus.focusedAt;
      if (dwellMs >= 450 && dwellMs < 3500) {
        recordUserSignal(prevFocus.track, 'skip');
        learnFromSignal(userRef.current?.id, { track: prevFocus.track }, 'skip').catch(() => {});
      }
    }
    lastFocusedRef.current = { track, focusedAt: now };

    // Isolated debounced backdrop update only: NEVER triggers Quick Picks or Dashboard re-renders!
    useHomeFocusStore.getState().setAmbientTrack(track);
  }, []);

  const handleSelectCarouselTrack = useCallback(
    (selected: Track) => {
      handleActiveCardChange(selected);
      const latestTracks = tracksRef.current;
      const idx = latestTracks.findIndex((t) => t.videoId === selected.videoId);
      const resolvedIdx = idx !== -1 ? idx : 0;
      recordUserSignal(selected, 'play');
      musicDnaService.recordListeningSignal(selected, 'play');
      playTrack(selected, latestTracks, resolvedIdx, 'Dashboard');
    },
    [handleActiveCardChange, playTrack]
  );

  const handlePlaySectionTrack = useCallback(
    (track: Track, list: Track[], index: number) => {
      recordUserSignal(track, 'play');
      musicDnaService.recordListeningSignal(track, 'play');
      playTrack(track, list, index, 'Dashboard');
    },
    [playTrack]
  );

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await loadDynamicRadio({ forceRefresh: true });
    setRefreshTrigger((c) => c + 1);
    setRefreshing(false);
  }, [loadDynamicRadio]);

  const showConnectYouTubeBanner = Boolean(
    user && (!youtubeProfile || youtubeProfile.syncStatus !== 'synced')
  );

  const handleConnectYouTube = useCallback(async () => {
    await syncYouTubeNow({ promptReauthIfMissingScope: true }).catch(() => null);
  }, [syncYouTubeNow]);

  return {
    tracks,
    dashboardFeed,
    selectedMood,
    likedTrackIds,
    refreshing,
    refreshTrigger,
    showConnectYouTubeBanner,
    youtubeSyncing,
    handleConnectYouTube,
    handleSelectMood,
    onRefresh,
    handleActiveCardChange,
    handleSelectCarouselTrack,
    handlePlaySectionTrack,
    handleLoadMoreTracks,
  };
};

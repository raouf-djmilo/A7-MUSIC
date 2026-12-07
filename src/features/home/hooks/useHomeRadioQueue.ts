import { useEffect, useState, useCallback, useRef, startTransition } from 'react';
import { useAudioStore, Track } from '../../../store/useAudioStore';
import {
  fetchInfiniteRadioNextBatch,
  getCachedInfiniteRadio,
  getLearnedTasteProfile,
  prewarmInfiniteRadioBuffer,
  recordUserSignal,
  resetInfiniteRadioSession,
  saveCachedInfiniteRadio,
  setRecommendationUserScope,
  takeFromWarmBufferSync,
} from '../../../services/infiniteRecommendationEngine';
import {
  buildInstantLocalDashboardFeed,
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

const TARGET_SIDE_BUFFER = 10; // Keep 10 tracks buffered on BOTH left and right of active card
const MAX_DECK_SIZE = 96; // Cap memory while keeping generous bi-directional scroll runway

interface HomeRadioDeckState {
  tracks: HomeTrack[];
  originOffset: number; // Virtual index 0 maps to tracks[originOffset]
}

function mapDownloadedToHomeTracks(list: DownloadedTrack[]): HomeTrack[] {
  return list
    .filter((d) => Boolean(d?.videoId && (d?.audioLocalUri || d?.videoLocalUri)))
    .map((d) => ({
      ...downloadedTrackToQueueTrack(d),
      id: d.videoId,
    }));
}

function areDecksEqual(a: HomeRadioDeckState, b: HomeRadioDeckState): boolean {
  if (a.originOffset !== b.originOffset || a.tracks.length !== b.tracks.length) return false;
  for (let i = 0; i < a.tracks.length; i++) {
    if (a.tracks[i]?.videoId !== b.tracks[i]?.videoId) return false;
  }
  return true;
}

/**
 * Builds a balanced bi-directional deck where `centerAnchor` sits at virtual position 0
 * (`originOffset` = number of left-wing tracks, up to 10) so Landscape shows all 7 cards
 * symmetrically immediately and users can swipe left OR right smoothly from Frame 0.
 */
function buildBalancedBiDirectionalDeck(
  orderedUnique: HomeTrack[],
  centerAnchorId: string | null,
  historySeeds: Track[]
): HomeRadioDeckState {
  if (orderedUnique.length === 0) {
    return { tracks: [], originOffset: 0 };
  }

  let anchorIdx = centerAnchorId
    ? orderedUnique.findIndex((t) => t.videoId === centerAnchorId)
    : 0;
  if (anchorIdx === -1) anchorIdx = 0;

  const anchor = orderedUnique[anchorIdx];
  const others = orderedUnique.filter((_, i) => i !== anchorIdx);

  // Only fan out left wings once we have enough tracks to feed both sides cleanly
  if (others.length < 6) {
    return {
      tracks: [anchor, ...others],
      originOffset: 0,
    };
  }

  const leftCount = Math.min(TARGET_SIDE_BUFFER, Math.floor(others.length / 2));
  const historyIdSet = new Set(historySeeds.map((h) => h.videoId).filter(Boolean));

  // Prefer placing older history/tail tracks on the left wing so top fresh picks lead the right queue
  const historyCandidates = others.filter((t) => historyIdSet.has(t.videoId)).slice(0, leftCount);
  const usedLeft = new Set(historyCandidates.map((t) => t.videoId));
  const tailPool = others.filter((t) => !usedLeft.has(t.videoId));

  const leftFromTail: HomeTrack[] = [];
  while (historyCandidates.length + leftFromTail.length < leftCount && tailPool.length > 0) {
    const popped = tailPool.pop();
    if (popped) {
      usedLeft.add(popped.videoId);
      leftFromTail.push(popped);
    }
  }

  const leftWing = [...leftFromTail.reverse(), ...historyCandidates.reverse()];
  const rightWing = others.filter((t) => !usedLeft.has(t.videoId));

  return {
    tracks: [...leftWing, anchor, ...rightWing],
    originOffset: leftWing.length,
  };
}

/**
 * Merges incoming recommendation tracks while strictly preserving the virtual coordinate
 * of every already-visible card (`i - originOffset` never shifts) and keeping >= 10 buffered
 * tracks on both sides when available.
 */
function mergeDeckPreservingCoordinates(
  prev: HomeRadioDeckState,
  fresh: Track[],
  options: {
    activeTrack: Track | null;
    focusedTrackId: string | null;
    sessionSeedTracks: HomeTrack[];
    historySeeds: Track[];
    forceRefresh?: boolean;
  }
): HomeRadioDeckState {
  const seen = new Set<string>();
  const dedupFresh: HomeTrack[] = [];
  const pushUnique = (target: HomeTrack[], item?: Track | HomeTrack | null) => {
    if (!item?.videoId || seen.has(item.videoId)) return;
    seen.add(item.videoId);
    target.push({ ...item, id: item.videoId });
  };

  if (prev.tracks.length === 0 || options.forceRefresh) {
    const ordered: HomeTrack[] = [];
    if (options.activeTrack?.videoId) {
      pushUnique(ordered, options.activeTrack);
    } else if (options.focusedTrackId) {
      const focused = prev.tracks.find((t) => t.videoId === options.focusedTrackId);
      if (focused) pushUnique(ordered, focused);
    }
    for (const s of options.sessionSeedTracks.slice(0, options.forceRefresh ? 6 : 15)) {
      pushUnique(ordered, s);
    }
    for (const f of fresh) {
      pushUnique(ordered, f);
    }
    for (const old of prev.tracks) {
      pushUnique(ordered, old);
    }

    const anchorId =
      options.activeTrack?.videoId || options.focusedTrackId || ordered[0]?.videoId || null;
    return buildBalancedBiDirectionalDeck(ordered, anchorId, options.historySeeds);
  }

  // Incremental non-destructive merge: NEVER change existing virtual coordinates!
  for (const t of prev.tracks) {
    if (t?.videoId) seen.add(t.videoId);
  }

  // If the deck previously mounted with < 14 items (small originOffset), expand left wing up to 10
  // while incrementing originOffset by the exact count added -> existing card positions remain invariant!
  const additions: HomeTrack[] = [];
  for (const s of options.sessionSeedTracks) {
    pushUnique(additions, s);
  }
  for (const f of fresh) {
    pushUnique(additions, f);
  }

  if (additions.length === 0) return prev;

  const neededLeft = Math.max(0, TARGET_SIDE_BUFFER - prev.originOffset);
  const leftAdditions = neededLeft > 0 ? additions.slice(0, Math.min(neededLeft, Math.floor(additions.length / 2))) : [];
  const rightAdditions = additions.slice(leftAdditions.length);

  // If prev had originOffset === 0 and was tiny (< 6), re-center once cleanly around anchor
  if (prev.originOffset === 0 && prev.tracks.length < 6) {
    const combined = [...prev.tracks, ...additions];
    const anchorId =
      options.activeTrack?.videoId || options.focusedTrackId || combined[0]?.videoId || null;
    return buildBalancedBiDirectionalDeck(combined, anchorId, options.historySeeds);
  }

  const nextTracks = [...leftAdditions, ...prev.tracks, ...rightAdditions];
  const nextOrigin = prev.originOffset + leftAdditions.length;

  return {
    tracks: nextTracks,
    originOffset: nextOrigin,
  };
}

/**
 * Slim, glitch-free Home Radio & Dashboard orchestrator:
 * - Maintains a ±10 bi-directional buffered deck around `originOffset` so rapid left & right
 *   swipes drain from RAM in 0ms with zero loading stalls or coordinate jumps.
 * - Waits for Auth + Storage startup hydration before committing initial Home state.
 * - Strictly preserves playback state (playing stays playing, paused stays paused) across refreshes.
 */
export const useHomeRadioQueue = () => {
  const { user, loading: authLoading, youtubeProfile, youtubeSyncing, syncYouTubeNow } = useAuth();
  const currentTrack = useAudioStore((s) => s.currentTrack);
  const audioQueue = useAudioStore((s) => s.queue);
  const currentContextName = useAudioStore((s) => s.currentContextName);
  const likedTrackIds = useAudioStore((s) => s.likedTrackIds);
  const playTrack = useAudioStore((s) => s.playTrack);
  const history = useAudioStore((s) => s.history);
  const lastListeningSession = useAudioStore((s) => s.lastListeningSession);
  const isOnline = useNetworkStore((s) => s.isOnline);
  const downloadedTracks = useDownloadStore((s) => s.downloadedTracks);

  const [selectedMood, setSelectedMood] = useState<HomeMoodFilter>('all');
  const selectedMoodRef = useRef<HomeMoodFilter>('all');
  selectedMoodRef.current = selectedMood;

  const [deck, setDeck] = useState<HomeRadioDeckState>(() => {
    const initialList = buildInitialHomeQueue(currentTrack, history, audioQueue, lastListeningSession);
    return buildBalancedBiDirectionalDeck(
      initialList,
      currentTrack?.videoId || lastListeningSession?.currentTrack?.videoId || null,
      history
    );
  });
  const [dashboardFeed, setDashboardFeed] = useState<HomeDashboardFeed | null>(() =>
    getDashboardFeedCacheSync(user?.id || 'guest', 'all')
  );
  const dashboardFeedRef = useRef<HomeDashboardFeed | null>(dashboardFeed);
  dashboardFeedRef.current = dashboardFeed;
  const [refreshing, setRefreshing] = useState(false);

  const isFetchingRightRef = useRef(false);
  const isFetchingLeftRef = useRef(false);
  const deckRef = useRef(deck);
  deckRef.current = deck;
  const currentTrackRef = useRef(currentTrack);
  currentTrackRef.current = currentTrack;
  const focusedTrackIdRef = useRef<string | null>(
    currentTrack?.videoId || lastListeningSession?.currentTrack?.videoId || null
  );
  const lastFocusedRef = useRef<{ track: Track; focusedAt: number } | null>(null);
  const youtubeProfileRef = useRef(youtubeProfile);
  youtubeProfileRef.current = youtubeProfile;
  const userRef = useRef(user);
  userRef.current = user;

  const wasOfflineRef = useRef(!isOnline);
  const hasHydratedInitialRef = useRef(false);
  const activeUserScope = user?.id || 'guest';
  const lastUserScopeRef = useRef<string | null>(null);
  const lastYtSyncedAtRef = useRef<number>(youtubeProfile?.syncedAt || 0);

  const loadDynamicRadio = useCallback(
    async (options?: { forceRefresh?: boolean; mood?: HomeMoodFilter; isInitialStartup?: boolean }) => {
      const targetMood = options?.mood || selectedMoodRef.current;
      const scopeUid = userRef.current?.id || null;
      const scopeKey = scopeUid || 'guest';

      try {
        const onlineNow = useNetworkStore.getState().isOnline;
        if (!onlineNow) {
          await useAudioStore.getState().hydrateStartupStorage(scopeUid).catch(() => {});
          await useDownloadStore.getState().loadManifest().catch(() => {});
          const storeState = useAudioStore.getState();
          const sessionSeedTracks = buildInitialHomeQueue(
            storeState.currentTrack,
            storeState.history,
            storeState.queue,
            storeState.lastListeningSession
          );
          const localHomeTracks = mapDownloadedToHomeTracks(
            useDownloadStore.getState().downloadedTracks
          );
          const [cachedTracks, cachedDash] = await Promise.all([
            getCachedInfiniteRadio().catch(() => [] as Track[]),
            getDashboardFeedCache(scopeKey, targetMood).catch(() => null),
          ]);

          if (cachedDash) {
            setDashboardFeed(cachedDash);
          } else if (!dashboardFeedRef.current) {
            const likedObjects = storeState.activeUserId
              ? storeState.savedLibraryTracks
              : storeState.guestLikedTracks;
            const localSeed = buildInstantLocalDashboardFeed({
              uid: scopeUid,
              mood: targetMood,
              activeTrack: storeState.currentTrack,
              history: storeState.history,
              likedTrackIds: storeState.likedTrackIds,
              likedTracks: likedObjects,
              followedArtists: storeState.followedArtists,
              youtubeTaste: youtubeProfileRef.current,
              seedTracks: [...localHomeTracks, ...sessionSeedTracks, ...(cachedTracks || [])],
            });
            if (localSeed) setDashboardFeed(localSeed);
          }

          setDeck((prev) => {
            const seen = new Set<string>();
            const ordered: HomeTrack[] = [];
            const pushUnique = (item?: Track | HomeTrack | null) => {
              if (!item?.videoId || seen.has(item.videoId)) return;
              seen.add(item.videoId);
              ordered.push({ ...item, id: item.videoId });
            };

            if (storeState.currentTrack?.videoId) pushUnique(storeState.currentTrack);
            localHomeTracks.forEach(pushUnique);
            sessionSeedTracks.forEach(pushUnique);
            prev.tracks.forEach(pushUnique);
            (cachedTracks || []).forEach(pushUnique);

            const nextDeck = buildBalancedBiDirectionalDeck(
              ordered,
              storeState.currentTrack?.videoId || focusedTrackIdRef.current || ordered[0]?.videoId || null,
              storeState.history
            );
            return areDecksEqual(prev, nextDeck) ? prev : nextDeck;
          });
          return;
        }

        // Phase 1: Parallel zero-block local cache + startup storage hydration (never serialize behind storage)
        const [cachedTracks, cachedDash, learned] = await Promise.all([
          !options?.forceRefresh ? getCachedInfiniteRadio().catch(() => null) : Promise.resolve(null),
          !options?.forceRefresh
            ? getDashboardFeedCache(scopeKey, targetMood).catch(() => null)
            : Promise.resolve(null),
          getLearnedTasteProfile().catch(() => null),
          useAudioStore.getState().hydrateStartupStorage(scopeUid).catch(() => {}),
        ]);

        const storeState = useAudioStore.getState();
        const sessionSeedTracks = buildInitialHomeQueue(
          storeState.currentTrack,
          storeState.history,
          storeState.queue,
          storeState.lastListeningSession
        );
        const likedObjects = storeState.activeUserId
          ? storeState.savedLibraryTracks
          : storeState.guestLikedTracks;

        if (!options?.forceRefresh) {
          if (cachedDash) {
            startTransition(() => {
              setDashboardFeed(cachedDash);
            });
          } else if (!dashboardFeedRef.current) {
            const instantBootstrap = buildInstantLocalDashboardFeed({
              uid: scopeUid,
              mood: targetMood,
              activeTrack: storeState.currentTrack,
              history: storeState.history,
              likedTrackIds: storeState.likedTrackIds,
              likedTracks: likedObjects,
              followedArtists: storeState.followedArtists,
              youtubeTaste: youtubeProfileRef.current,
              seedTracks: [...(cachedTracks || []), ...sessionSeedTracks],
              learnedArtistScores: learned?.artistScores,
            });
            if (instantBootstrap) {
              startTransition(() => {
                setDashboardFeed(instantBootstrap);
              });
            }
          }

          const combinedLocalPool = [
            ...(cachedDash?.heroTracks || []),
            ...(cachedTracks || []),
          ];

          if (combinedLocalPool.length > 0 || sessionSeedTracks.length > 0) {
            setDeck((prev) => {
              const next = mergeDeckPreservingCoordinates(prev, combinedLocalPool, {
                activeTrack: storeState.currentTrack,
                focusedTrackId: focusedTrackIdRef.current,
                sessionSeedTracks,
                historySeeds: storeState.history,
                forceRefresh: false,
              });
              return areDecksEqual(prev, next) ? prev : next;
            });
          }
        }

        // Phase 2: Fresh/TTL-aware dashboard fetch (streams sections progressively & preserves visible SWR data)
        const mergeProgressiveFeed = (
          prev: HomeDashboardFeed | null,
          incoming: HomeDashboardFeed
        ): HomeDashboardFeed => {
          if (!prev || options?.forceRefresh) return incoming;
          return {
            ...incoming,
            heroTracks: incoming.heroTracks.length > 0 ? incoming.heroTracks : prev.heroTracks,
            quickPicks: incoming.quickPicks.length > 0 ? incoming.quickPicks : prev.quickPicks,
            forYouMixes: incoming.forYouMixes.length > 0 ? incoming.forYouMixes : prev.forYouMixes,
            albums: incoming.albums.length > 0 ? incoming.albums : prev.albums,
            exploreTracks:
              incoming.exploreTracks.length > 0 ? incoming.exploreTracks : prev.exploreTracks,
          };
        };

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
            onPartialFeed: (partial) => {
              startTransition(() => {
                setDashboardFeed((prev) => mergeProgressiveFeed(prev, partial));
              });
            },
          }
        );

        startTransition(() => {
          setDashboardFeed((prev) => mergeProgressiveFeed(prev, feed));
        });

        const fresh = feed.heroTracks || [];
        if (fresh.length > 0) {
          saveCachedInfiniteRadio(fresh).catch(() => {});
          const latestStore = useAudioStore.getState();
          const latestSessionSeeds = buildInitialHomeQueue(
            latestStore.currentTrack,
            latestStore.history,
            latestStore.queue,
            latestStore.lastListeningSession
          );

          setDeck((prev) => {
            const next = mergeDeckPreservingCoordinates(prev, fresh, {
              activeTrack: latestStore.currentTrack,
              focusedTrackId: focusedTrackIdRef.current,
              sessionSeedTracks: latestSessionSeeds,
              historySeeds: latestStore.history,
              forceRefresh: options?.forceRefresh,
            });
            return areDecksEqual(prev, next) ? prev : next;
          });

          // Proactively stock the ±10 RAM lookahead buffer in background
          const existingSet = new Set(
            [...fresh, ...deckRef.current.tracks].map((t) => t.videoId).filter(Boolean) as string[]
          );
          prewarmInfiniteRadioBuffer(
            latestStore.currentTrack || fresh[0],
            existingSet
          );
        }
      } catch (err) {
        if (__DEV__) console.warn('[useHomeRadioQueue] Dynamic Home load warning:', err);
      }
    },
    []
  );

  // Immediate Stale-While-Revalidate hydration from Rust SQLite WAL before authLoading settles
  useEffect(() => {
    let alive = true;
    const candidateScope =
      userRef.current?.id || useAudioStore.getState().activeUserId || 'guest';

    Promise.all([
      getDashboardFeedCache(candidateScope, selectedMoodRef.current).catch(() => null),
      getCachedInfiniteRadio().catch(() => null),
    ])
      .then(([resolvedDash, cachedTracks]) => {
        if (!alive) return;
        const storeState = useAudioStore.getState();
        const sessionSeedTracks = buildInitialHomeQueue(
          storeState.currentTrack,
          storeState.history,
          storeState.queue,
          storeState.lastListeningSession
        );

        if (resolvedDash && !dashboardFeedRef.current) {
          startTransition(() => {
            setDashboardFeed(resolvedDash);
          });
        } else if (!resolvedDash && !dashboardFeedRef.current) {
          const likedObjects = storeState.activeUserId
            ? storeState.savedLibraryTracks
            : storeState.guestLikedTracks;
          const instant = buildInstantLocalDashboardFeed({
            uid: candidateScope === 'guest' ? null : candidateScope,
            mood: selectedMoodRef.current,
            activeTrack: storeState.currentTrack,
            history: storeState.history,
            likedTrackIds: storeState.likedTrackIds,
            likedTracks: likedObjects,
            followedArtists: storeState.followedArtists,
            youtubeTaste: youtubeProfileRef.current,
            seedTracks: [...(cachedTracks || []), ...sessionSeedTracks, ...deckRef.current.tracks],
          });
          if (instant) {
            startTransition(() => {
              setDashboardFeed(instant);
            });
          }
        }

        const combinedPool = [
          ...(resolvedDash?.heroTracks || []),
          ...(cachedTracks || []),
        ];
        if (combinedPool.length > 0) {
          setDeck((prev) => {
            const next = mergeDeckPreservingCoordinates(prev, combinedPool, {
              activeTrack: storeState.currentTrack,
              focusedTrackId: focusedTrackIdRef.current,
              sessionSeedTracks,
              historySeeds: storeState.history,
              forceRefresh: false,
            });
            return areDecksEqual(prev, next) ? prev : next;
          });
        }
      })
      .catch(() => {});

    return () => {
      alive = false;
    };
  }, []);

  // Wait for Auth initial hydration before running initial load (prevents guest->user double-flash)
  useEffect(() => {
    if (authLoading) return;

    if (!hasHydratedInitialRef.current) {
      hasHydratedInitialRef.current = true;
      lastUserScopeRef.current = activeUserScope;
      lastYtSyncedAtRef.current = youtubeProfile?.syncedAt || 0;
      setRecommendationUserScope(user?.id || null)
        .then(() => loadDynamicRadio({ isInitialStartup: true }))
        .catch(() => loadDynamicRadio({ isInitialStartup: true }));
      return;
    }

    // Account login / logout changed actual user scope
    if (lastUserScopeRef.current !== activeUserScope) {
      lastUserScopeRef.current = activeUserScope;
      lastYtSyncedAtRef.current = youtubeProfile?.syncedAt || 0;
      setRecommendationUserScope(user?.id || null)
        .then(() => {
          resetInfiniteRadioSession();
          const storeState = useAudioStore.getState();
          const restored = buildInitialHomeQueue(
            storeState.currentTrack,
            storeState.history,
            storeState.queue,
            storeState.lastListeningSession
          );
          const nextDeck = buildBalancedBiDirectionalDeck(
            restored,
            storeState.currentTrack?.videoId || restored[0]?.videoId || null,
            storeState.history
          );
          const centerTrack = nextDeck.tracks[nextDeck.originOffset] || nextDeck.tracks[0];
          focusedTrackIdRef.current = centerTrack?.videoId || null;
          setDeck(nextDeck);
          useHomeFocusStore.getState().resetFocus(centerTrack || storeState.currentTrack);
          setDashboardFeed(getDashboardFeedCacheSync(activeUserScope, selectedMoodRef.current));
          loadDynamicRadio({ forceRefresh: false });
        })
        .catch(() => {
          loadDynamicRadio({ forceRefresh: false });
        });
      return;
    }

    // Background YouTube taste sync finished for SAME user: NEVER wipe visible cards or resetFocus!
    const nextSyncedAt = youtubeProfile?.syncedAt || 0;
    if (nextSyncedAt > 0 && nextSyncedAt !== lastYtSyncedAtRef.current) {
      lastYtSyncedAtRef.current = nextSyncedAt;
      loadDynamicRadio({ forceRefresh: false });
    }
  }, [authLoading, activeUserScope, user?.id, youtubeProfile?.syncedAt, loadDynamicRadio]);

  useEffect(() => {
    if (!isOnline) {
      wasOfflineRef.current = true;
      const localHomeTracks = mapDownloadedToHomeTracks(downloadedTracks);
      if (localHomeTracks.length > 0) {
        setDeck((prev) => {
          const seen = new Set<string>();
          const merged: HomeTrack[] = [];
          localHomeTracks.forEach((t) => {
            if (t.videoId && !seen.has(t.videoId)) {
              seen.add(t.videoId);
              merged.push(t);
            }
          });
          prev.tracks.forEach((t) => {
            if (t.videoId && !seen.has(t.videoId)) {
              seen.add(t.videoId);
              merged.push(t);
            }
          });
          const nextDeck = buildBalancedBiDirectionalDeck(
            merged,
            currentTrackRef.current?.videoId || focusedTrackIdRef.current || merged[0]?.videoId || null,
            useAudioStore.getState().history
          );
          return areDecksEqual(prev, nextDeck) ? prev : nextDeck;
        });
      }
    } else if (wasOfflineRef.current) {
      wasOfflineRef.current = false;
      if (!authLoading) {
        loadDynamicRadio();
      }
    }
  }, [isOnline, downloadedTracks, authLoading, loadDynamicRadio]);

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

  /**
   * Smart Bi-Directional ±10 Predictive Buffer:
   * - Drains 10 fresh tracks synchronously in 0ms from warm RAM buffer whenever the user
   *   approaches within 10 cards of EITHER the left or right boundary.
   * - Uses `originOffset` on left prepends so existing cards NEVER shift coordinates mid-swipe.
   */
  const handleLoadMoreTracks = useCallback(
    async (direction: 'left' | 'right' = 'right', activeVirtualPos: number = 0) => {
      if (!useNetworkStore.getState().isOnline) return;

      const applyBatch = (incoming: Track[], dir: 'left' | 'right') => {
        if (!incoming || incoming.length === 0) return;
        setDeck((prev) => {
          const seen = new Set(prev.tracks.map((t) => t.videoId));
          const toAdd: HomeTrack[] = [];
          for (const nb of incoming) {
            if (nb.videoId && !seen.has(nb.videoId)) {
              seen.add(nb.videoId);
              toAdd.push({ ...nb, id: nb.videoId });
            }
          }
          if (toAdd.length === 0) return prev;

          if (dir === 'left') {
            const leftPrepended = toAdd.reverse();
            let nextTracks = [...leftPrepended, ...prev.tracks];
            const nextOrigin = prev.originOffset + leftPrepended.length;
            // Trim far right only if well past MAX_DECK_SIZE (never touches visible/nearby cards)
            const curArrayIdx = activeVirtualPos + nextOrigin;
            if (nextTracks.length > MAX_DECK_SIZE && nextTracks.length - curArrayIdx > 38) {
              nextTracks = nextTracks.slice(0, Math.max(curArrayIdx + 36, MAX_DECK_SIZE));
            }
            return { tracks: nextTracks, originOffset: nextOrigin };
          }

          let nextTracks = [...prev.tracks, ...toAdd];
          let nextOrigin = prev.originOffset;
          // Trim far left only if well past MAX_DECK_SIZE, adjusting originOffset identically
          const curArrayIdx = activeVirtualPos + nextOrigin;
          if (nextTracks.length > MAX_DECK_SIZE && curArrayIdx > 38) {
            const trimLeft = Math.min(curArrayIdx - 32, nextTracks.length - MAX_DECK_SIZE);
            if (trimLeft > 0) {
              nextTracks = nextTracks.slice(trimLeft);
              nextOrigin -= trimLeft;
            }
          }
          return { tracks: nextTracks, originOffset: nextOrigin };
        });
      };

      const latestDeck = deckRef.current;
      const latestTracks = latestDeck.tracks;
      const focalTrack =
        currentTrackRef.current ||
        latestTracks[direction === 'left' ? 0 : latestTracks.length - 1];
      if (!focalTrack) return;

      const existingIds = new Set(
        latestTracks.map((t) => t.videoId).filter(Boolean) as string[]
      );

      // 1. Instant 0ms RAM buffer hit (no loading pause!)
      const instant = takeFromWarmBufferSync(existingIds, TARGET_SIDE_BUFFER, focalTrack);
      if (instant.length >= 6) {
        applyBatch(instant, direction);
        return;
      }

      // 2. Fallback async replenish guarded per direction
      const lockRef = direction === 'left' ? isFetchingLeftRef : isFetchingRightRef;
      if (lockRef.current) {
        if (instant.length > 0) applyBatch(instant, direction);
        return;
      }
      lockRef.current = true;

      try {
        const fetched = await fetchInfiniteRadioNextBatch(
          focalTrack,
          existingIds,
          undefined,
          TARGET_SIDE_BUFFER - instant.length
        );
        const combined = [...instant, ...fetched];
        if (combined.length > 0) {
          applyBatch(combined, direction);
        }
      } catch (e) {
        if (instant.length > 0) applyBatch(instant, direction);
        if (__DEV__) console.warn('[useHomeRadioQueue] Infinite radio load more error:', e);
      } finally {
        lockRef.current = false;
      }
    },
    []
  );

  useEffect(() => {
    if (!focusedTrackIdRef.current && deck.tracks.length > 0) {
      const centerTrack = deck.tracks[deck.originOffset] || deck.tracks[0];
      if (centerTrack?.videoId) {
        focusedTrackIdRef.current = centerTrack.videoId;
        useHomeFocusStore.getState().setAmbientTrack(centerTrack, true);
      }
    }
  }, [deck.tracks, deck.originOffset]);

  // Safely synchronize updated Dashboard radio tracks into the store queue WITHOUT ever altering play/pause state
  useEffect(() => {
    if (currentContextName === 'Dashboard' && deck.tracks.length > audioQueue.length) {
      useAudioStore.getState().syncDashboardQueuePreservingPlayback(deck.tracks);
    }
  }, [deck.tracks, audioQueue.length, currentContextName]);

  useEffect(() => {
    if (currentContextName === 'Dashboard' && audioQueue.length > deck.tracks.length) {
      setDeck((prev) => {
        const seen = new Set(prev.tracks.map((t) => t.videoId));
        const missing = audioQueue.filter((t) => t.videoId && !seen.has(t.videoId));
        if (missing.length > 0) {
          return {
            ...prev,
            tracks: [...prev.tracks, ...missing.map((t) => ({ ...t, id: t.videoId }))],
          };
        }
        return prev;
      });
    }
  }, [audioQueue, currentContextName, deck.tracks.length]);

  useEffect(() => {
    if (currentTrack?.videoId) {
      focusedTrackIdRef.current = currentTrack.videoId;
      useHomeFocusStore.getState().setAmbientTrack(currentTrack);
      setDeck((prev) => {
        const exists = prev.tracks.some((t) => t.videoId === currentTrack.videoId);
        if (exists) return prev;
        // Insert right at active origin or front without displacing virtual positions unnecessarily
        const insertIdx = Math.max(0, Math.min(prev.tracks.length, prev.originOffset));
        const nextTracks = [
          ...prev.tracks.slice(0, insertIdx),
          { ...currentTrack, id: currentTrack.videoId },
          ...prev.tracks.slice(insertIdx),
        ];
        return { ...prev, tracks: nextTracks };
      });
    }
  }, [currentTrack?.videoId]);

  const handleActiveCardChange = useCallback((track: Track) => {
    if (!track?.videoId) return;
    focusedTrackIdRef.current = track.videoId;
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
      const latestTracks = deckRef.current.tracks;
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

  // Pull-to-refresh: runs ONE coordinated feed refresh and strictly preserves current play/pause state
  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await loadDynamicRadio({ forceRefresh: true });
    } finally {
      setRefreshing(false);
    }
  }, [loadDynamicRadio]);

  const showConnectYouTubeBanner = Boolean(
    user && (!youtubeProfile || youtubeProfile.syncStatus !== 'synced')
  );

  const handleConnectYouTube = useCallback(async () => {
    await syncYouTubeNow({ promptReauthIfMissingScope: true }).catch(() => null);
  }, [syncYouTubeNow]);

  return {
    tracks: deck.tracks,
    originOffset: deck.originOffset,
    dashboardFeed,
    selectedMood,
    likedTrackIds,
    refreshing,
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

import React, { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import {
  View,
  StyleSheet,
} from 'react-native';
import { GestureDetector, Gesture } from 'react-native-gesture-handler';
import {
  useSharedValue,
  withSpring,
  cancelAnimation,
  runOnJS,
} from 'react-native-reanimated';
import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';

import { useAudioStore } from '../../../store/useAudioStore';
import { useDynamicOrientationMotion } from '../../../hooks/useDynamicOrientationMotion';
import type { CoverFlowMusicCarouselProps } from '../types/home.types';
import { wrapCircularIndex } from '../utils/homeTrackUtils';
import { getUniversalStudioArtworkSource, prewarmSmartCoverNativeAsync } from '../../../utils/artworkHelper';
import { prewarmCoverPalette } from '../../../services/coverColorExtractor';
import { downloadService } from '../../../services/downloadService';
import { LiquidGlassDiscCard } from './LiquidGlassDiscCard';

// Snappy critically-damped Apple spring -> crisp response with zero tail wobble
const CAROUSEL_SPRING = {
  damping: 30,
  stiffness: 380,
  mass: 0.52,
};

// Debounce playback switch during rapid multi-card flicking so fast swipes stay lock-free 120fps
const SWIPE_AUDIO_SETTLE_DELAY_MS = 260;

// Portrait: 5 pooled slots; Landscape: 9 pooled slots (7 visible [-3..+3] + 2 invisible wings [±4])
const PORTRAIT_OFFSETS = [-2, -1, 0, 1, 2];
const LANDSCAPE_OFFSETS = [-4, -3, -2, -1, 0, 1, 2, 3, 4];
const SLOT_POOL_SIZE = LANDSCAPE_OFFSETS.length;
const PREFETCH_AHEAD_THRESHOLD = 10; // Ensure >= 10 buffered cards ready on both left and right

const clampVirtual = (vPos: number, minV: number, maxV: number): number => {
  'worklet';
  if (maxV < minV) return 0;
  return Math.max(minV, Math.min(maxV, vPos));
};

/**
 * 120fps Apple Liquid Glass timeline-radio swipe carousel:
 * - Portrait: Centered Apple Music square hero cover + Liquid Glass marquee bar.
 * - Landscape: Clean 7-card pure square fanned carousel occupying the initial viewport cleanly
 *   (no bottom glass caption pills, no Quick Picks peeking at top scroll).
 * - Bi-directional virtual indexing (`originOffset`) + ±10 predictive prefetching on BOTH sides
 *   so fast left/right scrolling never blocks or hits loading pauses.
 */
export const CoverFlowMusicCarousel: React.FC<CoverFlowMusicCarouselProps> = React.memo(({
  tracks,
  originOffset = 0,
  isRefreshing = false,
  onTrackSelect,
  onActiveCardChange,
  onLoadMore,
}) => {
  const {
    width: windowWidth,
    height: windowHeight,
    isLandscape,
    safeInsets,
  } = useDynamicOrientationMotion();

  // Only re-render for structural boolean changes, NOT on every track play/skip
  const hasMiniPlayer = useAudioStore((s) =>
    Boolean(s.currentTrack && !s.isMiniPlayerSuppressed)
  );
  const playTrack = useAudioStore((s) => s.playTrack);
  const setPlayerModalVisible = useAudioStore((s) => s.setPlayerModalVisible);

  const {
    cardWidth,
    cardHeight,
    cardSpacing,
    dragUnitPx,
    landscapeStageHeight,
    landscapeStagePaddingTop,
  } = useMemo(() => {
    if (isLandscape) {
      // Exact height of LiquidTabHeader in landscape: max(safeInsets.top, 8) + ~29 title + 4 bottomPadding
      const headerHeight = Math.max(safeInsets.top, 8) + 37;
      const fullStageH = Math.max(240, windowHeight - headerHeight);
      const bottomDockReserved =
        (hasMiniPlayer ? 116 : 68) + Math.max(safeInsets.bottom - 14, 0);
      const clearUpperH = Math.max(150, fullStageH - bottomDockReserved);

      // Clean square cards only (no bottom caption bar in landscape) -> fits 7 cards across width cleanly
      const maxByWidth = Math.floor((windowWidth - 80) / 4.25);
      const squareSize = Math.max(
        132,
        Math.min(Math.round(clearUpperH * 0.78), maxByWidth, 188)
      );
      const spacing = Math.round(squareSize * 0.72);
      const freeSpaceAboveDock = Math.max(12, clearUpperH - squareSize);
      // Lower the cards slightly away from the top "Home" header while leaving clean space above MiniPlayer
      const topPad = Math.round(freeSpaceAboveDock * 0.58);

      return {
        cardWidth: squareSize,
        cardHeight: squareSize,
        cardSpacing: spacing,
        dragUnitPx: Math.max(54, Math.round(spacing * 0.82)),
        landscapeStageHeight: fullStageH,
        landscapeStagePaddingTop: topPad,
      };
    }

    const maxSquareW = Math.min(windowWidth - 48, 356);
    const maxViewportSquare = Math.max(236, windowHeight - safeInsets.top - 290);
    const squareSize = Math.min(maxSquareW, maxViewportSquare);
    const footerH = 64;
    const spacing = squareSize + 22;
    return {
      cardWidth: squareSize,
      cardHeight: squareSize + footerH + 10,
      cardSpacing: spacing,
      dragUnitPx: Math.round(spacing * 0.75),
      landscapeStageHeight: 0,
      landscapeStagePaddingTop: 0,
    };
  }, [isLandscape, windowWidth, windowHeight, safeInsets.top, safeInsets.bottom, hasMiniPlayer]);

  const numTracks = tracks.length;
  const minVirtualPos = numTracks > 0 ? -originOffset : 0;
  const maxVirtualPos = numTracks > 0 ? numTracks - 1 - originOffset : 0;

  const initialVirtualPos = useMemo(() => {
    const initialPlaying = useAudioStore.getState().currentTrack;
    if (!initialPlaying?.videoId || numTracks === 0) return 0;
    const found = tracks.findIndex((t) => t.videoId === initialPlaying.videoId);
    return found !== -1 ? found - originOffset : 0;
  }, []);

  const virtualIndex = useSharedValue(initialVirtualPos);
  const dragStartVirtual = useSharedValue(initialVirtualPos);
  const settledVirtualSV = useSharedValue(initialVirtualPos);
  const minVirtualSV = useSharedValue(minVirtualPos);
  const maxVirtualSV = useSharedValue(maxVirtualPos);
  const numTracksSV = useSharedValue(numTracks);
  const hasActivatedPan = useSharedValue(false);
  const didSettleInEnd = useSharedValue(false);
  const isLandscapeSV = useSharedValue(isLandscape ? 1 : 0);
  const [settledVirtualPos, setSettledVirtualPos] = useState(initialVirtualPos);

  useEffect(() => {
    isLandscapeSV.value = isLandscape ? 1 : 0;
  }, [isLandscape, isLandscapeSV]);

  useEffect(() => {
    numTracksSV.value = numTracks;
    minVirtualSV.value = minVirtualPos;
    maxVirtualSV.value = maxVirtualPos;
  }, [numTracks, minVirtualPos, maxVirtualPos, numTracksSV, minVirtualSV, maxVirtualSV]);

  const settledVirtualRef = useRef(initialVirtualPos);
  const originOffsetRef = useRef(originOffset);
  originOffsetRef.current = originOffset;
  const focusedTrackIdRef = useRef<string | null>(
    tracks[initialVirtualPos + originOffset]?.videoId || null
  );
  const lastSelfSelectedIdRef = useRef<string | null>(null);
  const audioSwitchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prewarmDebounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prewarmSeqRef = useRef<number>(0);
  const isRefreshingRef = useRef(isRefreshing);
  isRefreshingRef.current = isRefreshing;
  const lastRefreshEndedAtRef = useRef(0);
  const prevRefreshingRef = useRef(isRefreshing);
  const tracksRef = useRef(tracks);
  tracksRef.current = tracks;

  const cancelPendingAudioSwitch = useCallback(() => {
    if (audioSwitchTimerRef.current) {
      clearTimeout(audioSwitchTimerRef.current);
      audioSwitchTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (isRefreshing) {
      cancelPendingAudioSwitch();
    } else if (prevRefreshingRef.current && !isRefreshing) {
      lastRefreshEndedAtRef.current = Date.now();
    }
    prevRefreshingRef.current = isRefreshing;
  }, [isRefreshing, cancelPendingAudioSwitch]);

  useEffect(() => {
    return () => {
      cancelPendingAudioSwitch();
      if (prewarmDebounceTimerRef.current) {
        clearTimeout(prewarmDebounceTimerRef.current);
        prewarmDebounceTimerRef.current = null;
      }
    };
  }, [cancelPendingAudioSwitch]);

  const onTrackSelectRef = useRef(onTrackSelect);
  onTrackSelectRef.current = onTrackSelect;
  const onActiveCardChangeRef = useRef(onActiveCardChange);
  onActiveCardChangeRef.current = onActiveCardChange;
  const onLoadMoreRef = useRef(onLoadMore);
  onLoadMoreRef.current = onLoadMore;

  const prefetchNeighborhoodArtwork = useCallback(
    (centerArrayIdx: number, list: typeof tracks) => {
      // Strictly prefetch ONLY the 2 immediate neighbors (-1, +1) plus center to protect RAM/CPU
      const immediateOffsets = [0, 1, -1];
      for (const delta of immediateOffsets) {
        const neighbor = list[centerArrayIdx + delta];
        if (!neighbor?.thumbnail) continue;
        const sources = getUniversalStudioArtworkSource(
          neighbor.thumbnail,
          neighbor.title,
          neighbor.artist,
          neighbor.videoId,
          { preferMaxRes: false, targetSize: 512 }
        );
        const firstUrl =
          typeof sources?.[0] === 'string' ? sources[0] : (sources?.[0] as any)?.uri;
        if (firstUrl) {
          Image.prefetch(firstUrl).catch(() => {});
        }
      }

      // Debounce Rust resolveSmartCover & palette extraction (240ms) so fast swipes cancel intermediate work
      if (prewarmDebounceTimerRef.current) {
        clearTimeout(prewarmDebounceTimerRef.current);
      }
      const seq = ++prewarmSeqRef.current;
      prewarmDebounceTimerRef.current = setTimeout(() => {
        prewarmDebounceTimerRef.current = null;
        if (seq !== prewarmSeqRef.current) return;

        for (const delta of [0, 1, -1]) {
          const neighbor = list[centerArrayIdx + delta];
          if (!neighbor) continue;
          if (neighbor.thumbnail) {
            const sources = getUniversalStudioArtworkSource(
              neighbor.thumbnail,
              neighbor.title,
              neighbor.artist,
              neighbor.videoId,
              { preferMaxRes: false, targetSize: 512 }
            );
            const firstUrl =
              typeof sources?.[0] === 'string' ? sources[0] : (sources?.[0] as any)?.uri;
            if (firstUrl) {
              prewarmCoverPalette(firstUrl, {
                videoId: neighbor.videoId,
                title: neighbor.title,
                artist: neighbor.artist,
              });
            }
          }
          if (delta === 0) {
            prewarmSmartCoverNativeAsync({
              videoId: neighbor.videoId,
              thumbnail: neighbor.thumbnail,
              title: neighbor.title,
              artist: neighbor.artist,
            }).catch(() => {});
          }
        }
      }, 240);
    },
    []
  );

  const checkBidirectionalBuffer = useCallback(
    (curVirtualPos: number, count: number, curOrigin: number) => {
      if (count <= 1 || !onLoadMoreRef.current) return;
      const curMinV = -curOrigin;
      const curMaxV = count - 1 - curOrigin;
      if (curMaxV - curVirtualPos <= PREFETCH_AHEAD_THRESHOLD) {
        onLoadMoreRef.current('right', curVirtualPos);
      }
      if (curVirtualPos - curMinV <= PREFETCH_AHEAD_THRESHOLD) {
        onLoadMoreRef.current('left', curVirtualPos);
      }
    },
    []
  );

  const handleSettle = useCallback(
    (targetVirtualInt: number, options?: { fromTap?: boolean }) => {
      const currentTracks = tracksRef.current;
      const count = currentTracks.length;
      const curOrigin = originOffsetRef.current;
      if (count === 0) return;

      const minV = -curOrigin;
      const maxV = count - 1 - curOrigin;
      const clampedVPos = Math.max(minV, Math.min(maxV, targetVirtualInt));
      const arrayIdx = clampedVPos + curOrigin;
      const targetTrack = currentTracks[arrayIdx];
      if (!targetTrack) return;

      const prevFocusedId = focusedTrackIdRef.current;
      const cardChanged = Boolean(targetTrack.videoId && targetTrack.videoId !== prevFocusedId);

      settledVirtualRef.current = clampedVPos;
      settledVirtualSV.value = clampedVPos;
      focusedTrackIdRef.current = targetTrack.videoId || null;
      setSettledVirtualPos(clampedVPos);

      checkBidirectionalBuffer(clampedVPos, count, curOrigin);
      prefetchNeighborhoodArtwork(arrayIdx, currentTracks);
      if (targetTrack.videoId && !targetTrack.videoId.startsWith('http')) {
        downloadService.prewarmOnlineTrackForNativeProxy(targetTrack).catch(() => {});
      }

      if (cardChanged) {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
      }
      onActiveCardChangeRef.current?.(targetTrack);

      cancelPendingAudioSwitch();

      // Never trigger or resume playback during Pull-to-Refresh or immediately after refresh settles
      if (isRefreshingRef.current || Date.now() - lastRefreshEndedAtRef.current < 450) {
        return;
      }

      // If gesture returned onto the exact same card (not an explicit tap), never trigger playback
      if (!options?.fromTap && !cardChanged) {
        return;
      }

      const targetId = targetTrack.videoId;
      audioSwitchTimerRef.current = setTimeout(() => {
        audioSwitchTimerRef.current = null;
        if (isRefreshingRef.current) return;

        const latestState = useAudioStore.getState();
        // Strictly preserve paused playback state unless user explicitly tapped a card
        if (!options?.fromTap && latestState.isUserPauseAction && !latestState.isPlaying) {
          return;
        }
        if (!options?.fromTap && latestState.currentTrack?.videoId === targetId) {
          return;
        }
        const isAlreadyPlayingThis =
          latestState.currentTrack?.videoId === targetId && latestState.isPlaying;
        if (!isAlreadyPlayingThis) {
          lastSelfSelectedIdRef.current = targetId || null;
          onTrackSelectRef.current?.(targetTrack);
        }
      }, options?.fromTap ? 0 : SWIPE_AUDIO_SETTLE_DELAY_MS);
    },
    [cancelPendingAudioSwitch, checkBidirectionalBuffer, prefetchNeighborhoodArtwork, settledVirtualSV]
  );

  const handleSettleRef = useRef(handleSettle);
  handleSettleRef.current = handleSettle;

  const onSettleFromWorklet = useCallback((targetInt: number) => {
    handleSettleRef.current(targetInt, { fromTap: false });
  }, []);

  const onBeginDragJS = useCallback(() => {
    cancelPendingAudioSwitch();
  }, [cancelPendingAudioSwitch]);

  // Anchor-preserving sync whenever `tracks` or `originOffset` updates:
  // Because `cardVirtualPos = i - originOffset` never shifts for prepended left tracks or appended right tracks,
  // active swipe springs stay untouched and there is ZERO card jump!
  useEffect(() => {
    if (numTracks === 0) {
      focusedTrackIdRef.current = null;
      return;
    }

    const activeAudio = useAudioStore.getState().currentTrack;
    const anchorId = focusedTrackIdRef.current || activeAudio?.videoId || null;

    let resolvedArrayIdx = originOffset;
    if (anchorId) {
      const found = tracks.findIndex((t) => t.videoId === anchorId);
      if (found !== -1) {
        resolvedArrayIdx = found;
      } else if (activeAudio?.videoId) {
        const playingFound = tracks.findIndex((t) => t.videoId === activeAudio.videoId);
        if (playingFound !== -1) resolvedArrayIdx = playingFound;
      }
    }

    const clampedArrayIdx = Math.max(0, Math.min(numTracks - 1, resolvedArrayIdx));
    const resolvedVPos = clampedArrayIdx - originOffset;
    const resolvedTrack = tracks[clampedArrayIdx];
    if (resolvedTrack?.videoId) {
      focusedTrackIdRef.current = resolvedTrack.videoId;
    }

    if (resolvedVPos !== settledVirtualRef.current) {
      settledVirtualRef.current = resolvedVPos;
      settledVirtualSV.value = resolvedVPos;
      virtualIndex.value = resolvedVPos;
      setSettledVirtualPos(resolvedVPos);
    }

    prefetchNeighborhoodArtwork(clampedArrayIdx, tracks);
    checkBidirectionalBuffer(resolvedVPos, numTracks, originOffset);
  }, [
    tracks,
    numTracks,
    originOffset,
    settledVirtualSV,
    virtualIndex,
    prefetchNeighborhoodArtwork,
    checkBidirectionalBuffer,
  ]);

  // Follow external track changes cleanly without subscribing whole component to currentTrack renders
  useEffect(() => {
    let prevVid = useAudioStore.getState().currentTrack?.videoId || null;
    const unsub = useAudioStore.subscribe((state) => {
      const nextVid = state.currentTrack?.videoId || null;
      if (!nextVid || nextVid === prevVid) return;
      prevVid = nextVid;

      if (lastSelfSelectedIdRef.current === nextVid) {
        lastSelfSelectedIdRef.current = null;
        return;
      }
      const list = tracksRef.current;
      const found = list.findIndex((t) => t.videoId === nextVid);
      if (found !== -1) {
        const targetVPos = found - originOffsetRef.current;
        focusedTrackIdRef.current = nextVid;
        if (targetVPos !== settledVirtualRef.current) {
          settledVirtualRef.current = targetVPos;
          settledVirtualSV.value = targetVPos;
          setSettledVirtualPos(targetVPos);
          virtualIndex.value = withSpring(targetVPos, CAROUSEL_SPRING);
        }
      }
    });
    return unsub;
  }, [virtualIndex, settledVirtualSV]);

  // Gesture uses SharedValues & refs so it NEVER rebuilds mid-swipe when `tracks` expands
  const panGesture = useMemo(() => {
    return Gesture.Pan()
      .maxPointers(1)
      .activeOffsetX([-14, 14])
      .failOffsetY([-18, 18])
      .onBegin(() => {
        'worklet';
        hasActivatedPan.value = false;
        didSettleInEnd.value = false;
      })
      .onStart(() => {
        'worklet';
        hasActivatedPan.value = true;
        cancelAnimation(virtualIndex);
        dragStartVirtual.value = virtualIndex.value;
        runOnJS(onBeginDragJS)();
      })
      .onUpdate((e) => {
        'worklet';
        const count = numTracksSV.value;
        if (count <= 1) return;
        const minV = minVirtualSV.value;
        const maxV = maxVirtualSV.value;
        const raw = dragStartVirtual.value - e.translationX / dragUnitPx;
        if (raw < minV) {
          virtualIndex.value = minV + (raw - minV) * 0.28;
        } else if (raw > maxV) {
          virtualIndex.value = maxV + (raw - maxV) * 0.28;
        } else {
          virtualIndex.value = raw;
        }
      })
      .onEnd((e) => {
        'worklet';
        didSettleInEnd.value = true;
        const count = numTracksSV.value;
        const minV = minVirtualSV.value;
        const maxV = maxVirtualSV.value;
        if (count <= 1) {
          virtualIndex.value = withSpring(0, CAROUSEL_SPRING);
          return;
        }

        const startInt = clampVirtual(Math.round(dragStartVirtual.value), minV, maxV);
        const velocityFactor = isLandscapeSV.value > 0.5 ? 0.18 : 0.12;
        const rawProjected = virtualIndex.value - (e.velocityX / dragUnitPx) * velocityFactor;
        const maxDelta = isLandscapeSV.value > 0.5 ? 6 : 3;
        const delta = Math.max(-maxDelta, Math.min(maxDelta, Math.round(rawProjected - startInt)));
        let targetInt = clampVirtual(startInt + delta, minV, maxV);

        if (targetInt === startInt) {
          if (e.translationX < -18 || e.velocityX < -160) {
            targetInt = clampVirtual(startInt + 1, minV, maxV);
          } else if (e.translationX > 18 || e.velocityX > 160) {
            targetInt = clampVirtual(startInt - 1, minV, maxV);
          }
        }

        virtualIndex.value = withSpring(targetInt, {
          ...CAROUSEL_SPRING,
          velocity: -e.velocityX / dragUnitPx,
        });

        if (targetInt !== startInt || Math.abs(e.translationX) >= 18) {
          runOnJS(onSettleFromWorklet)(targetInt);
        }
      })
      .onFinalize(() => {
        'worklet';
        const count = numTracksSV.value;
        const minV = minVirtualSV.value;
        const maxV = maxVirtualSV.value;
        if (!didSettleInEnd.value && count > 0) {
          if (hasActivatedPan.value) {
            const startInt = clampVirtual(Math.round(dragStartVirtual.value), minV, maxV);
            const fallbackInt = clampVirtual(Math.round(virtualIndex.value), minV, maxV);
            virtualIndex.value = withSpring(fallbackInt, CAROUSEL_SPRING);
            if (fallbackInt !== startInt) {
              runOnJS(onSettleFromWorklet)(fallbackInt);
            }
          } else {
            virtualIndex.value = withSpring(
              clampVirtual(settledVirtualSV.value, minV, maxV),
              CAROUSEL_SPRING
            );
          }
        }
        hasActivatedPan.value = false;
      });
  }, [
    dragUnitPx,
    onSettleFromWorklet,
    onBeginDragJS,
    virtualIndex,
    dragStartVirtual,
    settledVirtualSV,
    minVirtualSV,
    maxVirtualSV,
    numTracksSV,
    hasActivatedPan,
    didSettleInEnd,
    isLandscapeSV,
  ]);

  const handleCardTap = useCallback(
    (targetVirtualPos: number) => {
      const currentTracks = tracksRef.current;
      const curOrigin = originOffsetRef.current;
      const count = currentTracks.length;
      if (count === 0) return;

      const minV = -curOrigin;
      const maxV = count - 1 - curOrigin;
      const clampedVPos = Math.max(minV, Math.min(maxV, targetVirtualPos));
      const arrayIdx = clampedVPos + curOrigin;
      const currentCameraInt = Math.round(virtualIndex.value);
      const isCenter = currentCameraInt === clampedVPos;
      const tappedTrack = currentTracks[arrayIdx];
      if (!tappedTrack) return;

      cancelPendingAudioSwitch();

      if (isCenter) {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
        const audioState = useAudioStore.getState();
        if (audioState.currentTrack?.videoId !== tappedTrack.videoId || !audioState.isPlaying) {
          lastSelfSelectedIdRef.current = tappedTrack.videoId || null;
          playTrack(tappedTrack, currentTracks, arrayIdx, 'Dashboard');
        }
        setPlayerModalVisible(true);
      } else {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
        virtualIndex.value = withSpring(clampedVPos, CAROUSEL_SPRING);
        handleSettleRef.current(clampedVPos, { fromTap: true });
      }
    },
    [cancelPendingAudioSwitch, playTrack, setPlayerModalVisible, virtualIndex]
  );

  const pooledCards = useMemo(() => {
    if (numTracks === 0) return [];
    if (numTracks === 1) {
      return [{
        poolKey: 'slot-pool-0',
        cardVirtualPos: -originOffset,
        track: tracks[0],
        isCenter: true,
        isNearCenter: true,
      }];
    }

    const offsets = isLandscape ? LANDSCAPE_OFFSETS : PORTRAIT_OFFSETS;
    const items = offsets
      .map((offset) => {
        const cardVirtualPos = settledVirtualPos + offset;
        const arrayIdx = cardVirtualPos + originOffset;
        if (arrayIdx < 0 || arrayIdx >= numTracks) return null;
        const poolIdx = wrapCircularIndex(cardVirtualPos, SLOT_POOL_SIZE);
        return {
          poolKey: `slot-pool-${poolIdx}`,
          cardVirtualPos,
          track: tracks[arrayIdx],
          isCenter: offset === 0,
          isNearCenter: Math.abs(offset) <= 1,
        };
      })
      .filter((item): item is NonNullable<typeof item> => Boolean(item && item.track));

    items.sort((a, b) => a.poolKey.localeCompare(b.poolKey));
    return items;
  }, [numTracks, originOffset, settledVirtualPos, tracks, isLandscape]);

  if (numTracks === 0) return null;

  return (
    <View
      style={[
        styles.rootWrapper,
        isLandscape && {
          height: landscapeStageHeight,
          paddingTop: landscapeStagePaddingTop,
          justifyContent: 'flex-start',
        },
      ]}
    >
      <GestureDetector gesture={panGesture}>
        <View
          style={[
            styles.carouselContainer,
            {
              width: windowWidth,
              height: cardHeight + (isLandscape ? 8 : 16),
            },
          ]}
        >
          {pooledCards.map((item) => (
            <LiquidGlassDiscCard
              key={item.poolKey}
              track={item.track}
              cardVirtualPos={item.cardVirtualPos}
              virtualIndex={virtualIndex}
              isCenter={item.isCenter}
              isNearCenter={item.isNearCenter}
              isLandscape={isLandscape}
              cardWidth={cardWidth}
              cardHeight={cardHeight}
              cardSpacing={cardSpacing}
              screenWidth={windowWidth}
              onPress={handleCardTap}
            />
          ))}
        </View>
      </GestureDetector>
    </View>
  );
});

const styles = StyleSheet.create({
  rootWrapper: {
    width: '100%',
    alignItems: 'center',
    position: 'relative',
  },
  carouselContainer: {
    justifyContent: 'center',
    alignItems: 'center',
    position: 'relative',
    overflow: 'visible',
    zIndex: 2,
  },
});

export default CoverFlowMusicCarousel;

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
import { getUniversalStudioArtworkSource } from '../../../utils/artworkHelper';
import { LiquidGlassDiscCard } from './LiquidGlassDiscCard';

// Snappy critically-damped Apple spring -> crisp response with zero tail wobble
const CAROUSEL_SPRING = {
  damping: 30,
  stiffness: 380,
  mass: 0.52,
};

// Debounce playback switch during rapid multi-card flicking so fast swipes stay lock-free 120fps
const SWIPE_AUDIO_SETTLE_DELAY_MS = 250;

// Persistent 7-slot pool across Portrait & Landscape: slots at ±3 sit at opacity=0 before recycling
const SLOT_OFFSETS = [-3, -2, -1, 0, 1, 2, 3];
const SLOT_POOL_SIZE = SLOT_OFFSETS.length;
const PREFETCH_AHEAD_THRESHOLD = 8;

const clampIndex = (idx: number, length: number): number => {
  'worklet';
  if (length <= 0) return 0;
  return Math.max(0, Math.min(length - 1, idx));
};

/**
 * 120fps Apple Liquid Glass timeline-radio swipe carousel:
 * - Portrait: Centered Apple Music square hero cover + Liquid Glass marquee bar.
 * - Landscape: Smooth multi-card horizontal fanned carousel with locked horizontal Pan priority.
 * - Zero audio/network thrashing on rapid multi-card flicks (`SWIPE_AUDIO_SETTLE_DELAY_MS`).
 */
export const CoverFlowMusicCarousel: React.FC<CoverFlowMusicCarouselProps> = React.memo(({
  tracks,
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

  const { cardWidth, cardHeight, cardSpacing, dragUnitPx } = useMemo(() => {
    if (isLandscape) {
      const topReserved = Math.max(safeInsets.top, 8) + 46;
      const bottomReserved = (hasMiniPlayer ? 112 : 66) + Math.max(safeInsets.bottom - 14, 0);
      const stageAvailableH = Math.max(150, windowHeight - topReserved - bottomReserved);
      const footerH = 48;
      const squareSize = Math.max(128, Math.min(Math.round(stageAvailableH - footerH - 16), 204));
      const spacing = Math.round(squareSize * 0.78);
      return {
        cardWidth: squareSize,
        cardHeight: squareSize + footerH + 8,
        cardSpacing: spacing,
        dragUnitPx: Math.max(58, Math.round(spacing * 0.82)),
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
    };
  }, [isLandscape, windowWidth, windowHeight, safeInsets.top, safeInsets.bottom, hasMiniPlayer]);

  const numTracks = tracks.length;

  const initialIndex = useMemo(() => {
    const initialPlaying = useAudioStore.getState().currentTrack;
    if (!initialPlaying?.videoId || numTracks === 0) return 0;
    const found = tracks.findIndex((t) => t.videoId === initialPlaying.videoId);
    return found !== -1 ? found : 0;
  }, []);

  const virtualIndex = useSharedValue(initialIndex);
  const dragStartVirtual = useSharedValue(initialIndex);
  const didSettleInEnd = useSharedValue(false);
  const isLandscapeSV = useSharedValue(isLandscape ? 1 : 0);
  const [settledIndex, setSettledIndex] = useState(initialIndex);

  useEffect(() => {
    isLandscapeSV.value = isLandscape ? 1 : 0;
  }, [isLandscape, isLandscapeSV]);

  const settledIndexRef = useRef(initialIndex);
  const lastSelfSelectedIdRef = useRef<string | null>(null);
  const audioSwitchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tracksRef = useRef(tracks);
  tracksRef.current = tracks;

  const cancelPendingAudioSwitch = useCallback(() => {
    if (audioSwitchTimerRef.current) {
      clearTimeout(audioSwitchTimerRef.current);
      audioSwitchTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      cancelPendingAudioSwitch();
    };
  }, [cancelPendingAudioSwitch]);

  const handleSettle = useCallback(
    (targetVirtualInt: number) => {
      if (numTracks === 0) return;
      const clampedIdx = Math.max(0, Math.min(numTracks - 1, targetVirtualInt));

      settledIndexRef.current = clampedIdx;
      setSettledIndex(clampedIdx);

      const targetTrack = tracks[clampedIdx];
      if (!targetTrack) return;

      lastSelfSelectedIdRef.current = targetTrack.videoId || null;

      if (numTracks > 1 && clampedIdx >= numTracks - PREFETCH_AHEAD_THRESHOLD && onLoadMore) {
        onLoadMore();
      }

      for (let ahead = 1; ahead <= 3; ahead++) {
        const nextTrack = tracks[clampedIdx + ahead];
        if (nextTrack?.thumbnail) {
          const sources = getUniversalStudioArtworkSource(
            nextTrack.thumbnail,
            nextTrack.title,
            nextTrack.artist,
            nextTrack.videoId
          );
          const firstUrl = typeof sources?.[0] === 'string' ? sources[0] : (sources?.[0] as any)?.uri;
          if (firstUrl) {
            Image.prefetch(firstUrl).catch(() => {});
          }
        }
      }

      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
      onActiveCardChange?.(targetTrack);

      // Debounce audio load/play so rapid multi-card flicks never hammer TrackPlayer or InnerTube
      cancelPendingAudioSwitch();
      const targetId = targetTrack.videoId;
      audioSwitchTimerRef.current = setTimeout(() => {
        audioSwitchTimerRef.current = null;
        const latestState = useAudioStore.getState();
        const isAlreadyPlayingThis =
          latestState.currentTrack?.videoId === targetId && latestState.isPlaying;
        if (!isAlreadyPlayingThis) {
          onTrackSelect?.(targetTrack);
        }
      }, SWIPE_AUDIO_SETTLE_DELAY_MS);
    },
    [numTracks, tracks, onTrackSelect, onActiveCardChange, onLoadMore, cancelPendingAudioSwitch]
  );

  const handleSettleRef = useRef(handleSettle);
  handleSettleRef.current = handleSettle;

  const onSettleFromWorklet = useCallback((targetInt: number) => {
    handleSettleRef.current(targetInt);
  }, []);

  const onBeginDragJS = useCallback(() => {
    cancelPendingAudioSwitch();
  }, [cancelPendingAudioSwitch]);

  useEffect(() => {
    if (numTracks > 0 && settledIndexRef.current >= numTracks - PREFETCH_AHEAD_THRESHOLD && onLoadMore) {
      onLoadMore();
    }
  }, [numTracks, onLoadMore]);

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
      if (found !== -1 && found !== settledIndexRef.current) {
        settledIndexRef.current = found;
        setSettledIndex(found);
        virtualIndex.value = withSpring(found, CAROUSEL_SPRING);
      }
    });
    return unsub;
  }, [virtualIndex]);

  const panGesture = useMemo(() => {
    return Gesture.Pan()
      .maxPointers(1)
      .activeOffsetX([-5, 5])
      .failOffsetY([-42, 42])
      .onBegin(() => {
        'worklet';
        didSettleInEnd.value = false;
        cancelAnimation(virtualIndex);
        dragStartVirtual.value = virtualIndex.value;
        runOnJS(onBeginDragJS)();
      })
      .onUpdate((e) => {
        'worklet';
        if (numTracks <= 1) return;
        const raw = dragStartVirtual.value - e.translationX / dragUnitPx;
        const maxIdx = numTracks - 1;
        if (raw < 0) {
          virtualIndex.value = raw * 0.28;
        } else if (raw > maxIdx) {
          virtualIndex.value = maxIdx + (raw - maxIdx) * 0.28;
        } else {
          virtualIndex.value = raw;
        }
      })
      .onEnd((e) => {
        'worklet';
        didSettleInEnd.value = true;
        if (numTracks <= 1) {
          virtualIndex.value = withSpring(0, CAROUSEL_SPRING);
          return;
        }

        const startInt = clampIndex(Math.round(dragStartVirtual.value), numTracks);
        const velocityFactor = isLandscapeSV.value > 0.5 ? 0.16 : 0.12;
        const rawProjected = virtualIndex.value - (e.velocityX / dragUnitPx) * velocityFactor;
        const maxDelta = isLandscapeSV.value > 0.5 ? 4 : 2;
        const delta = Math.max(-maxDelta, Math.min(maxDelta, Math.round(rawProjected - startInt)));
        let targetInt = clampIndex(startInt + delta, numTracks);

        if (targetInt === startInt) {
          if (e.translationX < -16 || e.velocityX < -140) {
            targetInt = clampIndex(startInt + 1, numTracks);
          } else if (e.translationX > 16 || e.velocityX > 140) {
            targetInt = clampIndex(startInt - 1, numTracks);
          }
        }

        virtualIndex.value = withSpring(targetInt, {
          ...CAROUSEL_SPRING,
          velocity: -e.velocityX / dragUnitPx,
        });
        runOnJS(onSettleFromWorklet)(targetInt);
      })
      .onFinalize(() => {
        'worklet';
        if (!didSettleInEnd.value && numTracks > 0) {
          const fallbackInt = clampIndex(Math.round(virtualIndex.value), numTracks);
          virtualIndex.value = withSpring(fallbackInt, CAROUSEL_SPRING);
          runOnJS(onSettleFromWorklet)(fallbackInt);
        }
      });
  }, [
    numTracks,
    dragUnitPx,
    onSettleFromWorklet,
    onBeginDragJS,
    virtualIndex,
    dragStartVirtual,
    didSettleInEnd,
    isLandscapeSV,
  ]);

  const handleCardTap = useCallback(
    (targetVirtualPos: number) => {
      if (numTracks === 0) return;
      const clampedIdx = Math.max(0, Math.min(numTracks - 1, targetVirtualPos));
      const currentCameraInt = Math.round(virtualIndex.value);
      const isCenter = currentCameraInt === clampedIdx;
      const tappedTrack = tracks[clampedIdx];
      if (!tappedTrack) return;

      cancelPendingAudioSwitch();

      if (isCenter) {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
        const audioState = useAudioStore.getState();
        if (audioState.currentTrack?.videoId !== tappedTrack.videoId || !audioState.isPlaying) {
          lastSelfSelectedIdRef.current = tappedTrack.videoId || null;
          playTrack(tappedTrack, tracks, clampedIdx, 'Dashboard');
        }
        setPlayerModalVisible(true);
      } else {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
        virtualIndex.value = withSpring(clampedIdx, CAROUSEL_SPRING);
        handleSettle(clampedIdx);
      }
    },
    [cancelPendingAudioSwitch, handleSettle, numTracks, playTrack, setPlayerModalVisible, tracks, virtualIndex]
  );

  const pooledCards = useMemo(() => {
    if (numTracks === 0) return [];
    if (numTracks === 1) {
      return [{
        poolKey: 'slot-pool-0',
        cardVirtualPos: 0,
        track: tracks[0],
        isCenter: true,
        isNearCenter: true,
      }];
    }

    const items = SLOT_OFFSETS.map((offset) => {
      const cardVirtualPos = settledIndex + offset;
      if (cardVirtualPos < 0 || cardVirtualPos >= numTracks) return null;
      const poolIdx = wrapCircularIndex(cardVirtualPos, SLOT_POOL_SIZE);
      return {
        poolKey: `slot-pool-${poolIdx}`,
        cardVirtualPos,
        track: tracks[cardVirtualPos],
        isCenter: offset === 0,
        isNearCenter: Math.abs(offset) <= 1,
      };
    }).filter((item): item is NonNullable<typeof item> => Boolean(item && item.track));

    items.sort((a, b) => a.poolKey.localeCompare(b.poolKey));
    return items;
  }, [numTracks, settledIndex, tracks]);

  if (numTracks === 0) return null;

  return (
    <View style={styles.rootWrapper}>
      <GestureDetector gesture={panGesture}>
        <View
          style={[
            styles.carouselContainer,
            { width: windowWidth, height: cardHeight + (isLandscape ? 12 : 16) },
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

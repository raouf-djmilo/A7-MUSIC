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
import { APPLE_HEADER_METRICS } from '../../../theme/AppleLiquidTokens';
import { useDynamicOrientationMotion } from '../../../hooks/useDynamicOrientationMotion';
import type { CoverFlowMusicCarouselProps } from '../types/home.types';
import { wrapCircularIndex } from '../utils/homeTrackUtils';
import { getUniversalStudioArtworkSource } from '../../../utils/artworkHelper';
import { LiquidGlassDiscCard } from './LiquidGlassDiscCard';

// Fast, crisp Apple spring (high stiffness, light mass -> zero sluggish tail)
const CAROUSEL_SPRING = {
  damping: 28,
  stiffness: 360,
  mass: 0.55,
};

// Persistent 5-slot pool across both Portrait & Landscape (zero unmount glitches on rotation)
const SLOT_OFFSETS = [-2, -1, 0, 1, 2];
const SLOT_POOL_SIZE = SLOT_OFFSETS.length;
// Trigger background prefetch 8 cards before the end so forward discovery never runs dry or loops
const PREFETCH_AHEAD_THRESHOLD = 8;

const clampIndex = (idx: number, length: number): number => {
  'worklet';
  if (length <= 0) return 0;
  return Math.max(0, Math.min(length - 1, idx));
};

/**
 * 120fps Apple Liquid Glass timeline-radio swipe carousel.
 * - Portrait: Single centered Apple Music-sized full-bleed cover card.
 * - Landscape: Book-page / CD-stack Circular Vinyl Disc cover-flow carousel.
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

  const currentTrack = useAudioStore((s) => s.currentTrack);
  const isMiniPlayerSuppressed = useAudioStore((s) => s.isMiniPlayerSuppressed);
  const playTrack = useAudioStore((s) => s.playTrack);
  const setPlayerModalVisible = useAudioStore((s) => s.setPlayerModalVisible);

  const hasMiniPlayer = Boolean(currentTrack && !isMiniPlayerSuppressed);

  const { cardWidth, cardHeight, cardSpacing, dragUnitPx } = useMemo(() => {
    if (isLandscape) {
      const topReserved = Math.max(safeInsets.top, 8) + 38;
      const bottomReserved = (hasMiniPlayer ? 112 : 66) + Math.max(safeInsets.bottom - 14, 0);
      const stageAvailableH = Math.max(145, windowHeight - topReserved - bottomReserved);
      const squareSize = Math.max(138, Math.min(Math.round(stageAvailableH - 12), 214));
      const spacing = Math.round(squareSize * 0.72);
      return {
        cardWidth: squareSize,
        cardHeight: squareSize,
        cardSpacing: spacing,
        dragUnitPx: Math.max(60, Math.round(spacing * 0.85)),
      };
    }

    const w = Math.min(windowWidth - APPLE_HEADER_METRICS.horizontalPadding * 2, 420);
    const maxViewportHeight = Math.max(280, windowHeight - safeInsets.top - 220);
    const h = Math.min(Math.round(w * 1.18), maxViewportHeight);
    const spacing = w + 24;
    return {
      cardWidth: w,
      cardHeight: h,
      cardSpacing: spacing,
      dragUnitPx: Math.round(spacing * 0.75),
    };
  }, [isLandscape, windowWidth, windowHeight, safeInsets.top, safeInsets.bottom, hasMiniPlayer]);

  const numTracks = tracks.length;

  const initialIndex = useMemo(() => {
    if (!currentTrack?.videoId || numTracks === 0) return 0;
    const found = tracks.findIndex((t) => t.videoId === currentTrack.videoId);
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

      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);

      onActiveCardChange?.(targetTrack);
      const latestState = useAudioStore.getState();
      const isAlreadyPlayingThis =
        latestState.currentTrack?.videoId === targetTrack.videoId &&
        latestState.isPlaying;
      if (!isAlreadyPlayingThis) {
        onTrackSelect?.(targetTrack);
      }
    },
    [numTracks, tracks, onTrackSelect, onActiveCardChange, onLoadMore]
  );

  const handleSettleRef = useRef(handleSettle);
  handleSettleRef.current = handleSettle;

  const onSettleFromWorklet = useCallback((targetInt: number) => {
    handleSettleRef.current(targetInt);
  }, []);

  useEffect(() => {
    if (numTracks > 0 && settledIndexRef.current >= numTracks - PREFETCH_AHEAD_THRESHOLD && onLoadMore) {
      onLoadMore();
    }
  }, [numTracks, onLoadMore]);

  useEffect(() => {
    if (!currentTrack?.videoId || numTracks === 0) return;
    if (lastSelfSelectedIdRef.current === currentTrack.videoId) {
      lastSelfSelectedIdRef.current = null;
      return;
    }
    const found = tracks.findIndex((t) => t.videoId === currentTrack.videoId);
    if (found !== -1 && found !== settledIndexRef.current) {
      settledIndexRef.current = found;
      setSettledIndex(found);
      virtualIndex.value = withSpring(found, CAROUSEL_SPRING);
    }
  }, [currentTrack?.videoId, numTracks, tracks, virtualIndex]);

  const panGesture = useMemo(() => {
    return Gesture.Pan()
      .activeOffsetX([-6, 6])
      .failOffsetY([-24, 24])
      .onBegin(() => {
        'worklet';
        didSettleInEnd.value = false;
        cancelAnimation(virtualIndex);
        dragStartVirtual.value = virtualIndex.value;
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
        const rawProjected = virtualIndex.value - (e.velocityX / dragUnitPx) * 0.12;
        const maxDelta = isLandscapeSV.value > 0.5 ? 3 : 2;
        const delta = Math.max(-maxDelta, Math.min(maxDelta, Math.round(rawProjected - startInt)));
        let targetInt = clampIndex(startInt + delta, numTracks);

        if (targetInt === startInt) {
          if (e.translationX < -18 || e.velocityX < -150) {
            targetInt = clampIndex(startInt + 1, numTracks);
          } else if (e.translationX > 18 || e.velocityX > 150) {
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
  }, [numTracks, dragUnitPx, onSettleFromWorklet, virtualIndex, dragStartVirtual, didSettleInEnd, isLandscapeSV]);

  const handleCardTap = useCallback(
    (targetVirtualPos: number) => {
      if (numTracks === 0) return;
      const clampedIdx = Math.max(0, Math.min(numTracks - 1, targetVirtualPos));
      const currentCameraInt = Math.round(virtualIndex.value);
      const isCenter = currentCameraInt === clampedIdx;
      const tappedTrack = tracks[clampedIdx];
      if (!tappedTrack) return;

      if (isCenter) {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
        if (currentTrack?.videoId !== tappedTrack.videoId) {
          playTrack(tappedTrack, tracks, clampedIdx, 'Dashboard');
        } else if (!useAudioStore.getState().isPlaying) {
          playTrack(tappedTrack, tracks, clampedIdx, 'Dashboard');
        }
        setPlayerModalVisible(true);
      } else {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
        virtualIndex.value = withSpring(clampedIdx, CAROUSEL_SPRING);
        handleSettle(clampedIdx);
      }
    },
    [currentTrack?.videoId, handleSettle, numTracks, playTrack, setPlayerModalVisible, tracks, virtualIndex]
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
              isPlayingThisTrack={false}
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

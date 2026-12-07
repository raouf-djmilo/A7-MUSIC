import React, { useCallback, useEffect, useMemo } from 'react';
import {
  Platform,
  Pressable,
  StyleSheet,
  View,
} from 'react-native';
import Animated, {
  SharedValue,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { LiquidGlassSurface } from '../../../components/LiquidGlassSurface';
import type { DownloadSegmentTab } from '../types/universalDownload.types';

const SWITCH_SPRING = {
  stiffness: 420,
  damping: 30,
  mass: 0.72,
  overshootClamping: false,
};

const INNER_INSET = 3;

const TAB_ORDER: Array<{
  id: DownloadSegmentTab;
  icon: 'musical-notes' | 'cloud-download' | 'videocam';
}> = [
  { id: 'app_music', icon: 'musical-notes' },
  { id: 'imported', icon: 'cloud-download' },
  { id: 'videos', icon: 'videocam' },
];

interface IconSegmentProps {
  index: number;
  isActive: boolean;
  isDark: boolean;
  iconName: 'musical-notes' | 'cloud-download' | 'videocam';
  indicatorX: SharedValue<number>;
  segmentWidth: number;
  compact: boolean;
  onPress: () => void;
}

const IconSegmentItem: React.FC<IconSegmentProps> = React.memo(
  ({
    index,
    isActive,
    isDark,
    iconName,
    indicatorX,
    segmentWidth,
    compact,
    onPress,
  }) => {
    const lensStyle = useAnimatedStyle(() => {
      const targetX = index * segmentWidth;
      const dist = Math.abs(indicatorX.value - targetX);
      const focus = Math.max(0, 1 - dist / Math.max(1, segmentWidth * 0.85));
      return {
        transform: [{ scale: 1 + focus * 0.08 }],
        opacity: 0.54 + focus * 0.46,
      };
    });

    const iconColor = isDark
      ? isActive
        ? '#FFFFFF'
        : 'rgba(255, 255, 255, 0.58)'
      : isActive
        ? '#0F172A'
        : 'rgba(15, 23, 42, 0.48)';

    return (
      <Pressable
        onPress={onPress}
        style={styles.segmentBtn}
        hitSlop={{ top: 10, bottom: 10, left: 6, right: 6 }}
      >
        <Animated.View style={[styles.segmentInner, lensStyle]}>
          <Ionicons
            name={iconName}
            size={compact ? 15 : 16}
            color={iconColor}
          />
        </Animated.View>
      </Pressable>
    );
  }
);

export interface DownloadedLiquidGlassBarProps {
  activeTab: DownloadSegmentTab;
  onChangeTab: (tab: DownloadSegmentTab) => void;
  isDark: boolean;
  isLandscape?: boolean;
}

/**
 * Compact Icon-Only Apple Liquid Glass 3-Segment Switch ([ ♫ ] | [ ☁ ] | [ 📹 ]):
 * Modeled directly on the Player screen's `MediaModeLiquidSwitch` — zero text,
 * zero numbers, pure frosted clear Liquid Glass calibrated for Dark & Light themes,
 * with draggable soft-body bubble physics and crisp spring detents.
 */
export const DownloadedLiquidGlassBar: React.FC<DownloadedLiquidGlassBarProps> = React.memo(
  ({ activeTab, onChangeTab, isDark, isLandscape = false }) => {
    const pillWidth = isLandscape ? 140 : 158;
    const pillHeight = isLandscape ? 30 : 34;
    const bubbleHeight = pillHeight - INNER_INSET * 2;
    const segmentWidth = (pillWidth - INNER_INSET * 2) / TAB_ORDER.length;

    const activeIndex = Math.max(
      0,
      TAB_ORDER.findIndex((t) => t.id === activeTab)
    );

    const indicatorX = useSharedValue(activeIndex * segmentWidth);
    const bubbleScaleX = useSharedValue(1);
    const bubbleScaleY = useSharedValue(1);
    const startDragX = useSharedValue(0);
    const lastSnappedIdx = useSharedValue(activeIndex);

    const settleTo = useCallback(
      (idx: number) => {
        indicatorX.value = withSpring(idx * segmentWidth, SWITCH_SPRING);
        bubbleScaleX.value = withSpring(1, SWITCH_SPRING);
        bubbleScaleY.value = withSpring(1, SWITCH_SPRING);
      },
      [indicatorX, bubbleScaleX, bubbleScaleY, segmentWidth]
    );

    useEffect(() => {
      lastSnappedIdx.value = activeIndex;
      settleTo(activeIndex);
    }, [activeIndex, lastSnappedIdx, settleTo]);

    const triggerSelectionHaptic = useCallback(() => {
      Haptics.selectionAsync().catch(() => {});
    }, []);

    const commitIndex = useCallback(
      (idx: number) => {
        const clamped = Math.max(0, Math.min(idx, TAB_ORDER.length - 1));
        const nextTab = TAB_ORDER[clamped]?.id;
        if (nextTab && nextTab !== activeTab) {
          onChangeTab(nextTab);
        }
      },
      [activeTab, onChangeTab]
    );

    const handleTapIndex = useCallback(
      (idx: number) => {
        triggerSelectionHaptic();
        settleTo(idx);
        commitIndex(idx);
      },
      [triggerSelectionHaptic, settleTo, commitIndex]
    );

    const panGesture = useMemo(() => {
      const maxIndex = TAB_ORDER.length - 1;
      const maxTravel = segmentWidth * maxIndex;
      return Gesture.Pan()
        .activeOffsetX([-8, 8])
        .failOffsetY([-10, 10])
        .onBegin(() => {
          'worklet';
          startDragX.value = indicatorX.value;
          bubbleScaleX.value = withSpring(1.05, SWITCH_SPRING);
          bubbleScaleY.value = withSpring(1 / 1.05, SWITCH_SPRING);
        })
        .onUpdate((e) => {
          'worklet';
          const rawX = startDragX.value + e.translationX;
          let clampedX = rawX;
          if (clampedX < 0) {
            clampedX = clampedX * 0.2;
          } else if (clampedX > maxTravel) {
            clampedX = maxTravel + (clampedX - maxTravel) * 0.2;
          }
          indicatorX.value = clampedX;

          const speedRatio = Math.min(Math.abs(e.velocityX) / 1200, 1);
          const sx = 1 + speedRatio * 0.16;
          bubbleScaleX.value = sx;
          bubbleScaleY.value = 1 / sx;

          const closest = Math.max(0, Math.min(Math.round(clampedX / segmentWidth), maxIndex));
          if (closest !== lastSnappedIdx.value) {
            lastSnappedIdx.value = closest;
            runOnJS(triggerSelectionHaptic)();
          }
        })
        .onEnd((e) => {
          'worklet';
          const predictedX = indicatorX.value + e.velocityX * 0.08;
          const target = Math.max(0, Math.min(Math.round(predictedX / segmentWidth), maxIndex));
          lastSnappedIdx.value = target;

          indicatorX.value = withSpring(target * segmentWidth, SWITCH_SPRING);
          bubbleScaleX.value = withSpring(1, SWITCH_SPRING);
          bubbleScaleY.value = withSpring(1, SWITCH_SPRING);
          runOnJS(commitIndex)(target);
        })
        .onFinalize(() => {
          'worklet';
          bubbleScaleX.value = withSpring(1, SWITCH_SPRING);
          bubbleScaleY.value = withSpring(1, SWITCH_SPRING);
        });
    }, [
      segmentWidth,
      startDragX,
      indicatorX,
      bubbleScaleX,
      bubbleScaleY,
      lastSnappedIdx,
      triggerSelectionHaptic,
      commitIndex,
    ]);

    const animatedHighlightPillStyle = useAnimatedStyle(() => {
      const isInteracting = Math.abs(bubbleScaleX.value - 1) > 0.015;
      return {
        transform: [
          { translateX: indicatorX.value },
          { translateY: isInteracting ? -1 : 0 },
          { scaleX: bubbleScaleX.value },
          { scaleY: bubbleScaleY.value },
        ],
      };
    });

    return (
      <View style={styles.centerHost}>
        <GestureDetector gesture={panGesture}>
          <View style={styles.shadowOuter}>
            <LiquidGlassSurface
              glassStyle="clear"
              isInteractive={true}
              isDark={isDark}
              tintColor={isDark ? 'rgba(255, 255, 255, 0.06)' : 'rgba(15, 23, 42, 0.05)'}
              borderRadius={pillHeight / 2}
              style={[
                styles.outerGlassPill,
                {
                  width: pillWidth,
                  height: pillHeight,
                  borderRadius: pillHeight / 2,
                  borderColor: isDark ? 'rgba(255, 255, 255, 0.18)' : 'rgba(15, 23, 42, 0.10)',
                  borderTopColor: isDark ? 'rgba(255, 255, 255, 0.28)' : 'rgba(255, 255, 255, 0.88)',
                },
              ]}
            >
              <Animated.View
                style={[
                  styles.highlightPill,
                  {
                    top: INNER_INSET,
                    left: INNER_INSET,
                    width: segmentWidth,
                    height: bubbleHeight,
                    borderRadius: bubbleHeight / 2,
                    borderCurve: 'continuous',
                    backgroundColor: isDark
                      ? 'rgba(255, 255, 255, 0.18)'
                      : 'rgba(255, 255, 255, 0.90)',
                    borderColor: isDark
                      ? 'rgba(255, 255, 255, 0.24)'
                      : 'rgba(15, 23, 42, 0.08)',
                    borderTopColor: isDark
                      ? 'rgba(255, 255, 255, 0.36)'
                      : 'rgba(255, 255, 255, 0.98)',
                  },
                  animatedHighlightPillStyle,
                ]}
                pointerEvents="none"
              />

              <View style={styles.segmentsRow}>
                {TAB_ORDER.map((tab, idx) => (
                  <IconSegmentItem
                    key={tab.id}
                    index={idx}
                    isActive={activeIndex === idx}
                    isDark={isDark}
                    iconName={tab.icon}
                    indicatorX={indicatorX}
                    segmentWidth={segmentWidth}
                    compact={isLandscape}
                    onPress={() => handleTapIndex(idx)}
                  />
                ))}
              </View>
            </LiquidGlassSurface>
          </View>
        </GestureDetector>
      </View>
    );
  }
);

const styles = StyleSheet.create({
  centerHost: {
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 2,
    marginBottom: 14,
  },
  shadowOuter: {
    ...Platform.select({
      ios: {
        shadowColor: '#000000',
        shadowOffset: { width: 0, height: 3 },
        shadowOpacity: 0.14,
        shadowRadius: 8,
      },
      android: {
        elevation: 3,
      },
    }),
  },
  outerGlassPill: {
    position: 'relative',
    padding: INNER_INSET,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  highlightPill: {
    position: 'absolute',
    zIndex: 1,
    borderWidth: StyleSheet.hairlineWidth,
  },
  segmentsRow: {
    flex: 1,
    flexDirection: 'row',
    direction: 'ltr',
    alignItems: 'center',
    zIndex: 2,
  },
  segmentBtn: {
    flex: 1,
    height: '100%',
    justifyContent: 'center',
    alignItems: 'center',
  },
  segmentInner: {
    alignItems: 'center',
    justifyContent: 'center',
  },
});

export default DownloadedLiquidGlassBar;

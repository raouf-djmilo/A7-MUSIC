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
import { useTheme } from '../../../theme/ThemeContext';
import { LiquidGlassSurface } from '../../../components/LiquidGlassSurface';

const SWITCH_SPRING = {
  stiffness: 420,
  damping: 30,
  mass: 0.72,
  overshootClamping: false,
};

const INNER_INSET = 3;

interface SwitchSegmentProps {
  index: number;
  isActive: boolean;
  isDark: boolean;
  iconName: 'musical-notes' | 'videocam';
  indicatorX: SharedValue<number>;
  segmentWidth: number;
  compact: boolean;
  onPress: () => void;
}

const SwitchSegmentItem: React.FC<SwitchSegmentProps> = React.memo(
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
        opacity: 0.56 + focus * 0.44,
      };
    });

    const iconColor = isDark
      ? isActive
        ? '#FFFFFF'
        : 'rgba(255, 255, 255, 0.62)'
      : isActive
        ? '#0F172A'
        : 'rgba(15, 23, 42, 0.54)';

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

export interface MediaModeLiquidSwitchProps {
  mode: 'cover' | 'video';
  onSelectCover: () => void;
  onSelectVideo: () => void;
  isLandscape?: boolean;
  isDark?: boolean;
}

/**
 * Compact Icon-Only Apple Liquid Glass Media Switch ([ ♫ ] | [ 📹 ]).
 * Uses subtle low-glare clear Liquid Glass so the pill blends seamlessly into
 * any player cover diffusion gradient without harsh bright glare or dark slabs.
 */
export const MediaModeLiquidSwitch: React.FC<MediaModeLiquidSwitchProps> = React.memo(
  ({ mode, onSelectCover, onSelectVideo, isLandscape = false, isDark: isDarkProp }) => {
    const { isDark: themeDark } = useTheme();
    const isDark = isDarkProp ?? themeDark;
    const pillWidth = isLandscape ? 94 : 108;
    const pillHeight = isLandscape ? 28 : 32;
    const bubbleHeight = pillHeight - INNER_INSET * 2;
    const segmentWidth = (pillWidth - INNER_INSET * 2) / 2;
    const activeIndex = mode === 'video' ? 1 : 0;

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
        if (idx === 1) {
          onSelectVideo();
        } else {
          onSelectCover();
        }
      },
      [onSelectCover, onSelectVideo]
    );

    const panGesture = useMemo(() => {
      const maxTravel = segmentWidth;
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

          const closest = Math.max(0, Math.min(Math.round(clampedX / segmentWidth), 1));
          if (closest !== lastSnappedIdx.value) {
            lastSnappedIdx.value = closest;
            runOnJS(triggerSelectionHaptic)();
          }
        })
        .onEnd((e) => {
          'worklet';
          const predictedX = indicatorX.value + e.velocityX * 0.08;
          const target = Math.max(0, Math.min(Math.round(predictedX / segmentWidth), 1));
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
      <GestureDetector gesture={panGesture}>
        <View style={styles.shadowOuter}>
          <LiquidGlassSurface
            glassStyle="clear"
            isInteractive={true}
            isDark={isDark}
            tintColor={isDark ? 'rgba(255, 255, 255, 0.06)' : 'rgba(255, 255, 255, 0.46)'}
            borderRadius={pillHeight / 2}
            style={[
              styles.outerGlassPill,
              {
                width: pillWidth,
                height: pillHeight,
                borderRadius: pillHeight / 2,
                borderColor: isDark ? 'rgba(255, 255, 255, 0.18)' : 'rgba(15, 23, 42, 0.10)',
                borderTopColor: isDark ? 'rgba(255, 255, 255, 0.28)' : 'rgba(255, 255, 255, 0.85)',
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
                    : 'rgba(255, 255, 255, 0.82)',
                  borderColor: isDark
                    ? 'rgba(255, 255, 255, 0.24)'
                    : 'rgba(15, 23, 42, 0.08)',
                  borderTopColor: isDark
                    ? 'rgba(255, 255, 255, 0.36)'
                    : 'rgba(255, 255, 255, 0.96)',
                },
                animatedHighlightPillStyle,
              ]}
              pointerEvents="none"
            />

            <View style={styles.segmentsRow}>
              <SwitchSegmentItem
                index={0}
                isActive={activeIndex === 0}
                isDark={isDark}
                iconName="musical-notes"
                indicatorX={indicatorX}
                segmentWidth={segmentWidth}
                compact={isLandscape}
                onPress={onSelectCover}
              />
              <SwitchSegmentItem
                index={1}
                isActive={activeIndex === 1}
                isDark={isDark}
                iconName="videocam"
                indicatorX={indicatorX}
                segmentWidth={segmentWidth}
                compact={isLandscape}
                onPress={onSelectVideo}
              />
            </View>
          </LiquidGlassSurface>
        </View>
      </GestureDetector>
    );
  }
);

const styles = StyleSheet.create({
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
    borderColor: 'rgba(255, 255, 255, 0.18)',
    borderTopColor: 'rgba(255, 255, 255, 0.28)',
    overflow: 'hidden',
  },
  highlightPill: {
    position: 'absolute',
    zIndex: 1,
    backgroundColor: 'rgba(255, 255, 255, 0.18)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.24)',
    borderTopColor: 'rgba(255, 255, 255, 0.36)',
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

export default MediaModeLiquidSwitch;

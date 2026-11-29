import { useEffect, useMemo, useRef } from 'react';
import { Platform, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  cancelAnimation,
  Extrapolation,
  interpolate,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
  Easing,
} from 'react-native-reanimated';

export const ROTATION_SETTLE_SPRING = {
  stiffness: 340,
  damping: 28,
  mass: 0.72,
  overshootClamping: false,
};

export interface StabilizedInsets {
  top: number;
  bottom: number;
  left: number;
  right: number;
  horizontalEdge: number;
}

export interface DynamicOrientationMotion {
  width: number;
  height: number;
  isLandscape: boolean;
  safeInsets: StabilizedInsets;
  /** Interruptible GPU settle progress (0 -> 1 on each flip) */
  settleProgress: ReturnType<typeof useSharedValue<number>>;
  /** Smoothly spring-animated orientation scalar (0 = Portrait, 1 = Landscape) */
  orientationFactor: ReturnType<typeof useSharedValue<number>>;
  /** Compositor-only transform/opacity style for rapid flip smoothness */
  rotationStageStyle: ReturnType<typeof useAnimatedStyle>;
}

/**
 * 120fps Interruptible Dynamic Rotation Motion Engine.
 * - Normalizes single-frame UIKit safe-area inset lag during rapid Portrait <-> Landscape flips.
 * - Cancels in-flight animations before starting the next settle so rapid phone rotation
 *   never stacks, hitches, or drops frames.
 * - Uses strictly compositor GPU transforms (opacity, scale, translateY) with zero Yoga thrash.
 */
export function useDynamicOrientationMotion(): DynamicOrientationMotion {
  const { width, height } = useWindowDimensions();
  const rawInsets = useSafeAreaInsets();
  const isLandscape = width > height;

  // Clamp UIKit 1-frame inset lag so Portrait top/bottom insets never bleed into Landscape frame 0
  const safeInsets = useMemo<StabilizedInsets>(() => {
    const top = isLandscape
      ? Math.min(rawInsets.top, 20)
      : rawInsets.top;
    const bottom = isLandscape
      ? Math.min(rawInsets.bottom, Platform.OS === 'ios' ? 24 : 16)
      : rawInsets.bottom;
    const left = isLandscape ? Math.max(rawInsets.left, 16) : rawInsets.left;
    const right = isLandscape ? Math.max(rawInsets.right, 16) : rawInsets.right;
    const horizontalEdge = Math.max(left, right);
    return { top, bottom, left, right, horizontalEdge };
  }, [isLandscape, rawInsets.top, rawInsets.bottom, rawInsets.left, rawInsets.right]);

  const orientationFactor = useSharedValue(isLandscape ? 1 : 0);
  const settleProgress = useSharedValue(1);
  const directionShift = useSharedValue(0);
  const prevLandscapeRef = useRef(isLandscape);

  useEffect(() => {
    const changed = prevLandscapeRef.current !== isLandscape;
    prevLandscapeRef.current = isLandscape;

    cancelAnimation(orientationFactor);
    orientationFactor.value = withSpring(isLandscape ? 1 : 0, ROTATION_SETTLE_SPRING);

    if (changed) {
      cancelAnimation(settleProgress);
      cancelAnimation(directionShift);
      directionShift.value = isLandscape ? 6 : -6;
      settleProgress.value = 0;

      settleProgress.value = withTiming(1, {
        duration: 240,
        easing: Easing.out(Easing.cubic),
      });
      directionShift.value = withSpring(0, ROTATION_SETTLE_SPRING);
    }
  }, [isLandscape, orientationFactor, settleProgress, directionShift]);

  const rotationStageStyle = useAnimatedStyle(() => {
    const scale = interpolate(
      settleProgress.value,
      [0, 1],
      [0.968, 1],
      Extrapolation.CLAMP
    );
    const opacity = interpolate(
      settleProgress.value,
      [0, 1],
      [0.88, 1],
      Extrapolation.CLAMP
    );
    return {
      opacity,
      transform: [
        { translateY: directionShift.value },
        { scale },
      ],
    };
  });

  return {
    width,
    height,
    isLandscape,
    safeInsets,
    settleProgress,
    orientationFactor,
    rotationStageStyle,
  };
}

export default useDynamicOrientationMotion;

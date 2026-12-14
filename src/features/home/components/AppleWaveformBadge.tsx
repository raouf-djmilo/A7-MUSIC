import React, { memo, useEffect, useState } from 'react';
import { AppState, View, StyleSheet } from 'react-native';
import Animated, {
  cancelAnimation,
  useSharedValue,
  useAnimatedStyle,
  withRepeat,
  withSequence,
  withTiming,
  withDelay,
  Easing,
} from 'react-native-reanimated';

interface AppleWaveformBadgeProps {
  color?: string;
  size?: number;
  isVisible?: boolean;
  isPlaying?: boolean;
}

/**
 * Subtle 3-bar Apple Music active-playback equalizer indicator.
 */
export const AppleWaveformBadge: React.FC<AppleWaveformBadgeProps> = memo(
  ({ color = '#FFFFFF', size = 12, isVisible = true, isPlaying = true }) => {
    const [isAppActive, setIsAppActive] = useState(() => AppState.currentState === 'active');
    const b1 = useSharedValue(0.35);
    const b2 = useSharedValue(0.9);
    const b3 = useSharedValue(0.5);

    useEffect(() => {
      const sub = AppState.addEventListener('change', (nextState) => {
        setIsAppActive(nextState === 'active');
      });
      return () => sub.remove();
    }, []);

    useEffect(() => {
      if (!isVisible || !isPlaying || !isAppActive) {
        cancelAnimation(b1);
        cancelAnimation(b2);
        cancelAnimation(b3);
        b1.value = 0.35;
        b2.value = 0.7;
        b3.value = 0.45;
        return;
      }

      const ease = Easing.inOut(Easing.ease);
      b1.value = withRepeat(
        withSequence(
          withTiming(1, { duration: 360, easing: ease }),
          withTiming(0.28, { duration: 420, easing: ease })
        ),
        -1,
        true
      );
      b2.value = withDelay(
        110,
        withRepeat(
          withSequence(
            withTiming(0.25, { duration: 320, easing: ease }),
            withTiming(1, { duration: 390, easing: ease })
          ),
          -1,
          true
        )
      );
      b3.value = withDelay(
        210,
        withRepeat(
          withSequence(
            withTiming(0.95, { duration: 380, easing: ease }),
            withTiming(0.3, { duration: 340, easing: ease })
          ),
          -1,
          true
        )
      );

      return () => {
        cancelAnimation(b1);
        cancelAnimation(b2);
        cancelAnimation(b3);
      };
    }, [b1, b2, b3, isVisible, isPlaying, isAppActive]);

    const s1 = useAnimatedStyle(() => ({
      transform: [{ scaleY: b1.value }],
    }));
    const s2 = useAnimatedStyle(() => ({
      transform: [{ scaleY: b2.value }],
    }));
    const s3 = useAnimatedStyle(() => ({
      transform: [{ scaleY: b3.value }],
    }));

    const barWidth = Math.max(2, Math.round(size * 0.2));

    return (
      <View
        style={[
          styles.row,
          { height: size, gap: Math.max(1.5, barWidth * 0.65) },
        ]}
      >
        <Animated.View
          style={[
            styles.bar,
            { width: barWidth, height: size, backgroundColor: color },
            s1,
          ]}
        />
        <Animated.View
          style={[
            styles.bar,
            { width: barWidth, height: size, backgroundColor: color },
            s2,
          ]}
        />
        <Animated.View
          style={[
            styles.bar,
            { width: barWidth, height: size, backgroundColor: color },
            s3,
          ]}
        />
      </View>
    );
  }
);

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'center',
  },
  bar: {
    borderRadius: 2,
  },
});

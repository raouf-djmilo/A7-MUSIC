import React, { useEffect, useCallback, useState } from 'react';
import { AppState, View, TouchableOpacity, StyleSheet, LayoutChangeEvent } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withSpring,
  interpolate,
  interpolateColor,
  runOnJS,
} from 'react-native-reanimated';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';

import { useAudioStore } from '../../../store/useAudioStore';
import { useTheme } from '../../../theme/ThemeContext';
import {
  getSystemVolumeAsync,
  isNativeSystemAudioAvailable,
  subscribeSystemVolume,
} from '../../../services/systemAudioService';

const BAR_IDLE_HEIGHT = 6;
const BAR_ACTIVE_HEIGHT = 12;

const SPRING_CONFIG = {
  stiffness: 420,
  damping: 28,
  mass: 0.75,
};

export interface AppleVolumeSliderProps {
  onSlidingStateChange?: (sliding: boolean) => void;
  isDark?: boolean;
  /** Only attach native AVAudioSession volume KVO observer while Full Player is open & active */
  isVisible?: boolean;
}

/**
 * Apple Music-style thumb-less expanding volume control bar.
 * - When A7SystemAudio native module is installed (.ipa build), drives real iOS system volume (MPVolumeView)
 *   and mirrors hardware side-button changes via AVAudioSession.outputVolume KVO.
 * - Falls back cleanly on OTA JS-only updates to in-app audio attenuation across TrackPlayer/expo-video/YouTube.
 */
export const AppleVolumeSlider: React.FC<AppleVolumeSliderProps> = React.memo(
  ({ onSlidingStateChange, isDark, isVisible = true }) => {
    const { isDark: themeIsDark } = useTheme();
    const resolvedIsDark = isDark ?? themeIsDark;
    const appVolume = useAudioStore((s) => s.appVolume);
    const setAppVolume = useAudioStore((s) => s.setAppVolume);
    const syncSystemVolumeFromHardware = useAudioStore((s) => s.syncSystemVolumeFromHardware);
    const [isAppActive, setIsAppActive] = useState(() => AppState.currentState === 'active');

    useEffect(() => {
      const sub = AppState.addEventListener('change', (next) => {
        setIsAppActive(next === 'active');
      });
      return () => sub.remove();
    }, []);

    const trackWidth = useSharedValue(0);
    const visualVolume = useSharedValue(appVolume);
    const dragProgress = useSharedValue(0);
    const isDragging = useSharedValue(0);
    const isDarkSV = useSharedValue(resolvedIsDark ? 1 : 0);

    useEffect(() => {
      isDarkSV.value = resolvedIsDark ? 1 : 0;
    }, [resolvedIsDark, isDarkSV]);

    useEffect(() => {
      if (!isVisible || !isAppActive || !isNativeSystemAudioAvailable()) return;
      getSystemVolumeAsync().then((vol) => {
        if (vol !== null && isDragging.value === 0) {
          syncSystemVolumeFromHardware(vol);
        }
      });
      const unsubscribe = subscribeSystemVolume((vol) => {
        if (isDragging.value === 0) {
          syncSystemVolumeFromHardware(vol);
        }
      });
      return unsubscribe;
    }, [isVisible, isAppActive, isDragging, syncSystemVolumeFromHardware]);

    useEffect(() => {
      if (isDragging.value === 0) {
        visualVolume.value = appVolume;
      }
    }, [appVolume, isDragging, visualVolume]);

    const handleLayout = (e: LayoutChangeEvent) => {
      trackWidth.value = e.nativeEvent.layout.width;
    };

    const applyVolumeFromWorklet = useCallback(
      (vol: number) => {
        setAppVolume(vol);
      },
      [setAppVolume]
    );

    const notifySlidingState = useCallback(
      (sliding: boolean) => {
        onSlidingStateChange?.(sliding);
      },
      [onSlidingStateChange]
    );

    const triggerLightHaptic = useCallback(() => {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => { });
    }, []);

    const volumeGesture = Gesture.Pan()
      .minDistance(0)
      .activeOffsetX([-2, 2])
      .hitSlop({ top: 18, bottom: 18, left: 10, right: 10 })
      .onBegin((event) => {
        'worklet';
        if (trackWidth.value <= 0) return;
        isDragging.value = 1;
        dragProgress.value = withSpring(1, SPRING_CONFIG);
        const ratio = Math.max(0, Math.min(1, event.x / trackWidth.value));
        visualVolume.value = ratio;
        runOnJS(notifySlidingState)(true);
        runOnJS(triggerLightHaptic)();
        runOnJS(applyVolumeFromWorklet)(ratio);
      })
      .onUpdate((event) => {
        'worklet';
        if (trackWidth.value <= 0) return;
        const ratio = Math.max(0, Math.min(1, event.x / trackWidth.value));
        visualVolume.value = ratio;
        runOnJS(applyVolumeFromWorklet)(ratio);
      })
      .onEnd((event) => {
        'worklet';
        if (trackWidth.value <= 0) return;
        const ratio = Math.max(0, Math.min(1, event.x / trackWidth.value));
        visualVolume.value = ratio;
        runOnJS(applyVolumeFromWorklet)(ratio);
      })
      .onFinalize(() => {
        'worklet';
        isDragging.value = 0;
        dragProgress.value = withSpring(0, SPRING_CONFIG);
        runOnJS(notifySlidingState)(false);
      });

    const animatedTrackStyle = useAnimatedStyle(() => {
      const height = interpolate(dragProgress.value, [0, 1], [BAR_IDLE_HEIGHT, BAR_ACTIVE_HEIGHT]);
      const backgroundColor = interpolateColor(
        dragProgress.value,
        [0, 1],
        isDarkSV.value === 1
          ? ['rgba(255, 255, 255, 0.22)', 'rgba(255, 255, 255, 0.34)']
          : ['rgba(15, 23, 42, 0.14)', 'rgba(15, 23, 42, 0.24)']
      );
      return {
        height,
        borderRadius: height / 2,
        backgroundColor,
      };
    });

    const animatedFillStyle = useAnimatedStyle(() => {
      const height = interpolate(dragProgress.value, [0, 1], [BAR_IDLE_HEIGHT, BAR_ACTIVE_HEIGHT]);
      const backgroundColor = interpolateColor(
        dragProgress.value,
        [0, 1],
        isDarkSV.value === 1
          ? ['rgba(255, 255, 255, 0.78)', '#FFFFFF']
          : ['rgba(15, 23, 42, 0.58)', '#0F172A']
      );
      return {
        width: `${visualVolume.value * 100}%`,
        borderRadius: height / 2,
        backgroundColor,
      };
    });

    const speakerColor = resolvedIsDark
      ? 'rgba(255, 255, 255, 0.68)'
      : 'rgba(15, 23, 42, 0.68)';

    return (
      <View style={styles.container}>
        <TouchableOpacity
          activeOpacity={0.7}
          hitSlop={{ top: 12, bottom: 12, left: 12, right: 8 }}
          onPress={() => {
            Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => { });
            setAppVolume(appVolume > 0.02 ? 0 : 0.65);
          }}
          style={styles.iconBtn}
        >
          <Ionicons
            name={appVolume <= 0.02 ? 'volume-mute' : 'volume-low'}
            size={18}
            color={speakerColor}
          />
        </TouchableOpacity>

        <GestureDetector gesture={volumeGesture}>
          <View style={styles.touchArea} onLayout={handleLayout}>
            <Animated.View style={[styles.capsuleTrack, animatedTrackStyle]}>
              <Animated.View style={[styles.capsuleFill, animatedFillStyle]} />
            </Animated.View>
          </View>
        </GestureDetector>

        <TouchableOpacity
          activeOpacity={0.7}
          hitSlop={{ top: 12, bottom: 12, left: 8, right: 12 }}
          onPress={() => {
            Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => { });
            setAppVolume(1.0);
          }}
          style={styles.iconBtn}
        >
          <Ionicons
            name="volume-high"
            size={18}
            color={speakerColor}
          />
        </TouchableOpacity>
      </View>
    );
  }
);

const styles = StyleSheet.create({
  container: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 0,
    marginBottom: 0,
  },
  iconBtn: {
    width: 28,
    height: 28,
    justifyContent: 'center',
    alignItems: 'center',
  },
  touchArea: {
    flex: 1,
    height: 28,
    justifyContent: 'center',
    marginHorizontal: 10,
  },
  capsuleTrack: {
    width: '100%',
    overflow: 'hidden',
    justifyContent: 'center',
  },
  capsuleFill: {
    height: '100%',
  },
});

export default AppleVolumeSlider;

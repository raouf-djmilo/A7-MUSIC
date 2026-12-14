import React, { useCallback, useEffect, useMemo } from 'react';
import {
  Platform,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import Animated, {
  SharedValue,
  runOnJS,
  useAnimatedStyle,
  useDerivedValue,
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

export const DOWNLOAD_TAB_ORDER: DownloadSegmentTab[] = ['app_music', 'imported', 'videos'];

const TAB_ORDER: Array<{
  id: DownloadSegmentTab;
  icon: 'musical-notes' | 'cloud-download' | 'videocam';
  labelEn: string;
  labelAr: string;
}> = [
  { id: 'app_music', icon: 'musical-notes', labelEn: 'Music', labelAr: 'موسيقى' },
  { id: 'imported', icon: 'cloud-download', labelEn: 'Import', labelAr: 'مستورد' },
  { id: 'videos', icon: 'videocam', labelEn: 'Video', labelAr: 'فيديو' },
];

interface IconSegmentProps {
  index: number;
  isActive: boolean;
  isDark: boolean;
  iconName: 'musical-notes' | 'cloud-download' | 'videocam';
  activeLabel: string;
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
    activeLabel,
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
        transform: [{ scale: 1 + focus * 0.035 }],
        opacity: 0.68 + focus * 0.32,
      };
    });

    const iconColor = isDark
      ? isActive
        ? '#FFFFFF'
        : 'rgba(255, 255, 255, 0.72)'
      : isActive
        ? '#0F172A'
        : 'rgba(15, 23, 42, 0.62)';

    return (
      <Pressable
        onPress={onPress}
        style={styles.segmentBtn}
        hitSlop={{ top: 10, bottom: 10, left: 4, right: 4 }}
        accessibilityLabel={activeLabel}
      >
        <Animated.View style={[styles.segmentInner, lensStyle]}>
          <Ionicons
            name={iconName}
            size={compact ? 14 : 15}
            color={iconColor}
          />
          <Text
            style={[
              styles.activeLabelTxt,
              {
                color: iconColor,
                fontSize: compact ? 10.5 : 11.5,
                fontWeight: isActive ? '700' : '600',
              },
            ]}
            numberOfLines={1}
            adjustsFontSizeToFit
            minimumFontScale={0.82}
          >
            {activeLabel}
          </Text>
        </Animated.View>
      </Pressable>
    );
  }
);

export interface DownloadedLiquidGlassBarProps {
  activeTab: DownloadSegmentTab;
  onChangeTab: (tab: DownloadSegmentTab) => void;
  isDark: boolean;
  isAr?: boolean;
  isLandscape?: boolean;
  /** When true, sits inline inside LibrarySubHeader between Back and Menu buttons */
  inlineInHeader?: boolean;
  /** Optional continuous 0..2 scroll progress shared value from the 3-page horizontal pager */
  scrollProgressSV?: SharedValue<number>;
}

/**
 * Enlarged Apple Liquid Glass 3-Segment Switch (42px height, crisp icon + label on all 3 tabs):
 * - Mounted directly inside the single top header row between Back (<) and Menu (...)
 * - Tracks continuous horizontal pager swipes on UI thread at 120fps AND supports direct tap/drag
 */
export const DownloadedLiquidGlassBar: React.FC<DownloadedLiquidGlassBarProps> = React.memo(
  ({
    activeTab,
    onChangeTab,
    isDark,
    isAr = false,
    isLandscape = false,
    inlineInHeader = false,
    scrollProgressSV,
  }) => {
    const { width: screenWidth } = useWindowDimensions();

    // Responsive comfortable width that fits cleanly between Back (42px) and Menu (42px) on any iPhone
    const pillWidth = isLandscape
      ? 262
      : Math.min(264, Math.max(228, screenWidth - 132));
    const pillHeight = isLandscape ? 36 : 42;
    const bubbleHeight = pillHeight - INNER_INSET * 2;
    const segmentWidth = (pillWidth - INNER_INSET * 2) / TAB_ORDER.length;

    const activeIndex = Math.max(
      0,
      TAB_ORDER.findIndex((t) => t.id === activeTab)
    );

    const indicatorX = useSharedValue(activeIndex * segmentWidth);
    const isDraggingPillSV = useSharedValue(0);
    const bubbleScaleX = useSharedValue(1);
    const bubbleScaleY = useSharedValue(1);
    const startDragX = useSharedValue(0);
    const lastSnappedIdx = useSharedValue(activeIndex);

    const effectiveIndicatorX = useDerivedValue(() => {
      if (scrollProgressSV && isDraggingPillSV.value === 0) {
        return Math.max(0, Math.min(TAB_ORDER.length - 1, scrollProgressSV.value)) * segmentWidth;
      }
      return indicatorX.value;
    });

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
        .activeOffsetX([-10, 10])
        .failOffsetY([-10, 10])
        .onBegin(() => {
          'worklet';
          isDraggingPillSV.value = 1;
          startDragX.value = effectiveIndicatorX.value;
          indicatorX.value = effectiveIndicatorX.value;
          bubbleScaleX.value = withSpring(1.04, SWITCH_SPRING);
          bubbleScaleY.value = withSpring(1 / 1.04, SWITCH_SPRING);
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
          const sx = 1 + speedRatio * 0.12;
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
          isDraggingPillSV.value = 0;
          runOnJS(commitIndex)(target);
        })
        .onFinalize(() => {
          'worklet';
          isDraggingPillSV.value = 0;
          bubbleScaleX.value = withSpring(1, SWITCH_SPRING);
          bubbleScaleY.value = withSpring(1, SWITCH_SPRING);
        });
    }, [
      segmentWidth,
      startDragX,
      indicatorX,
      effectiveIndicatorX,
      isDraggingPillSV,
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
          { translateX: effectiveIndicatorX.value },
          { translateY: isInteracting ? -1 : 0 },
          { scaleX: bubbleScaleX.value },
          { scaleY: bubbleScaleY.value },
        ],
      };
    });

    return (
      <View style={inlineInHeader ? styles.inlineHost : styles.centerHost}>
        <GestureDetector gesture={panGesture}>
          <LiquidGlassSurface
            glassStyle="regular"
            isInteractive={true}
            isDark={isDark}
            tintColor={isDark ? 'rgba(255, 255, 255, 0.06)' : 'rgba(15, 23, 42, 0.04)'}
            borderRadius={pillHeight / 2}
            style={[
              styles.outerGlassPill,
              {
                width: pillWidth,
                height: pillHeight,
                borderRadius: pillHeight / 2,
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
                    ? 'rgba(255, 255, 255, 0.22)'
                    : 'rgba(255, 255, 255, 0.94)',
                  borderColor: isDark
                    ? 'rgba(255, 255, 255, 0.28)'
                    : 'rgba(15, 23, 42, 0.08)',
                  borderTopColor: isDark
                    ? 'rgba(255, 255, 255, 0.42)'
                    : 'rgba(255, 255, 255, 1)',
                },
                Platform.OS === 'ios' && (isDark ? styles.bubbleShadowDark : styles.bubbleShadowLight),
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
                  activeLabel={isAr ? tab.labelAr : tab.labelEn}
                  indicatorX={effectiveIndicatorX}
                  segmentWidth={segmentWidth}
                  compact={isLandscape}
                  onPress={() => handleTapIndex(idx)}
                />
              ))}
            </View>
          </LiquidGlassSurface>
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
  inlineHost: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  outerGlassPill: {
    position: 'relative',
    padding: INNER_INSET,
  },
  highlightPill: {
    position: 'absolute',
    zIndex: 1,
    borderWidth: StyleSheet.hairlineWidth * 1.4,
  },
  bubbleShadowDark: {
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.24,
    shadowRadius: 5,
  },
  bubbleShadowLight: {
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.10,
    shadowRadius: 5,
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
    paddingHorizontal: 3,
  },
  segmentInner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
  },
  activeLabelTxt: {
    fontWeight: '700',
    letterSpacing: -0.2,
  },
});

export default DownloadedLiquidGlassBar;

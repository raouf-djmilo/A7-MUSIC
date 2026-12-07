import React, { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, {
  cancelAnimation,
  Easing,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { useDynamicOrientationMotion } from '../../../hooks/useDynamicOrientationMotion';
import type { LibrarySectionRoute } from '../types/library.types';

const DECK_SPRING = {
  stiffness: 360,
  damping: 32,
  mass: 0.78,
  overshootClamping: true,
};

export interface LibrarySubScreenDeckProps {
  activeSection: LibrarySectionRoute | null;
  isAr: boolean;
  onClose: () => void;
  renderSection: (section: LibrarySectionRoute) => React.ReactNode;
}

/**
 * 120fps iOS-style GPU Push/Pop Deck inside Library Tab:
 * - Keeps Library bottom Tab Bar & MiniPlayer highlighted & anchored cleanly.
 * - Supports interactive horizontal edge swipe-back in both LTR (left edge) & RTL (right edge).
 * - Dynamically tracks screen width across rapid Portrait <-> Landscape flips without clipping.
 */
export const LibrarySubScreenDeck: React.FC<LibrarySubScreenDeckProps> = React.memo(
  ({ activeSection, isAr, onClose, renderSection }) => {
    const { width } = useDynamicOrientationMotion();
    const [mountedSection, setMountedSection] = useState<LibrarySectionRoute | null>(
      activeSection
    );

    const widthSV = useSharedValue(width);
    const dirSV = useSharedValue(isAr ? -1 : 1);
    const progress = useSharedValue(activeSection ? 1 : 0);
    const isClosingSV = useSharedValue(false);

    useEffect(() => {
      widthSV.value = width;
    }, [width, widthSV]);

    useEffect(() => {
      dirSV.value = isAr ? -1 : 1;
    }, [isAr, dirSV]);

    useEffect(() => {
      cancelAnimation(progress);
      if (activeSection) {
        isClosingSV.value = false;
        setMountedSection(activeSection);
        progress.value = withSpring(1, DECK_SPRING);
      } else if (mountedSection) {
        isClosingSV.value = true;
        progress.value = withTiming(
          0,
          { duration: 220, easing: Easing.out(Easing.cubic) },
          (finished?: boolean) => {
            if (finished) {
              runOnJS(setMountedSection)(null);
            }
          }
        );
      }
    }, [activeSection, mountedSection, progress, isClosingSV]);

    const panBackGesture = Gesture.Pan()
      .activeOffsetX(isAr ? [-28, -999] : [28, 999])
      .failOffsetY([-12, 12])
      .onStart(() => {
        isClosingSV.value = false;
      })
      .onUpdate((e) => {
        const w = Math.max(widthSV.value, 320);
        const signedDrag = isAr ? -e.translationX : e.translationX;
        const clamped = Math.max(0, Math.min(1, 1 - signedDrag / w));
        progress.value = clamped;
      })
      .onEnd((e) => {
        const w = Math.max(widthSV.value, 320);
        const signedVel = isAr ? -e.velocityX : e.velocityX;
        const signedDrag = isAr ? -e.translationX : e.translationX;
        const shouldPop = signedDrag > w * 0.28 || signedVel > 650;
        if (shouldPop) {
          isClosingSV.value = true;
          progress.value = withTiming(
            0,
            { duration: 190, easing: Easing.out(Easing.cubic) },
            (finished?: boolean) => {
              if (finished) {
                runOnJS(onClose)();
              }
            }
          );
        } else {
          progress.value = withSpring(1, DECK_SPRING);
        }
      })
      .onFinalize(() => {
        // Recover cleanly if gesture was cancelled/interrupted mid-swipe so the deck NEVER freezes half-open!
        if (!isClosingSV.value && progress.value < 0.995) {
          progress.value = withSpring(1, DECK_SPRING);
        }
      });

    const slideStyle = useAnimatedStyle(() => {
      const tx = (1 - progress.value) * widthSV.value * dirSV.value;
      return {
        transform: [{ translateX: tx }],
        opacity: progress.value < 0.02 ? 0 : 1,
      };
    });

    if (!mountedSection) {
      return null;
    }

    return (
      <GestureDetector gesture={panBackGesture}>
        <Animated.View
          pointerEvents={activeSection ? 'auto' : 'none'}
          style={[styles.overlayDeck, slideStyle]}
        >
          {renderSection(mountedSection)}
        </Animated.View>
      </GestureDetector>
    );
  }
);

const styles = StyleSheet.create({
  overlayDeck: {
    ...StyleSheet.absoluteFill,
    zIndex: 20,
  },
});

export default LibrarySubScreenDeck;

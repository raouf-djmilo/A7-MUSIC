import React from 'react';
import { StyleProp, StyleSheet, ViewStyle } from 'react-native';
import Animated from 'react-native-reanimated';
import { useDynamicOrientationMotion } from '../hooks/useDynamicOrientationMotion';

export interface RotationMotionContainerProps {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
}

/**
 * Reusable 120fps GPU Rotation Wrapper for Tabs & Player screens.
 * Applies interruptible compositor micro-settle without touching Yoga width/height.
 */
export const RotationMotionContainer: React.FC<RotationMotionContainerProps> = React.memo(
  ({ children, style }) => {
    const { rotationStageStyle } = useDynamicOrientationMotion();

    return (
      <Animated.View style={[styles.base, style, rotationStageStyle]}>
        {children}
      </Animated.View>
    );
  }
);

const styles = StyleSheet.create({
  base: {
    flex: 1,
  },
});

export default RotationMotionContainer;

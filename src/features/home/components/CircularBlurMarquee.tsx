import React from 'react';
import { StyleProp, TextStyle } from 'react-native';
import { MarqueeText } from '../../../components/MarqueeText';

export interface CircularBlurMarqueeProps {
  text: string;
  style?: StyleProp<TextStyle>;
  isDark?: boolean;
  ambientHue?: string | number;
  centered?: boolean;
  writingDirection?: 'ltr' | 'rtl' | 'auto';
}

/**
 * Thin Home Hero wrapper reusing the shared transparent-feather `MarqueeText`
 * engine so Home Disc Cards, MiniPlayer, and FullPlayer behave identically
 * with zero duplicated marquee logic.
 */
export const CircularBlurMarquee: React.FC<CircularBlurMarqueeProps> = React.memo(
  ({
    text,
    style,
    isDark = true,
    ambientHue,
    centered = true,
    writingDirection = 'auto',
  }) => (
    <MarqueeText
      text={text}
      style={style}
      isDark={isDark}
      ambientHue={ambientHue}
      centered={centered}
      writingDirection={writingDirection}
      loopMode="circular"
      fadePx={18}
      gapPx={52}
      speedPxPerSec={28}
      pauseStartMs={1600}
    />
  )
);

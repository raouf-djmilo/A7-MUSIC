import type { SharedValue } from 'react-native-reanimated';
import type { Track } from '../../../store/useAudioStore';

export interface HomeTrack extends Track {
  id: string;
}

export interface CoverFlowMusicCarouselProps {
  tracks: Track[];
  originOffset?: number;
  isRefreshing?: boolean;
  onTrackSelect?: (track: Track) => void;
  onActiveCardChange?: (track: Track) => void;
  onLoadMore?: (direction?: 'left' | 'right', activeVirtualPos?: number) => void;
}

export interface LiquidGlassDiscCardProps {
  track: Track;
  cardVirtualPos: number;
  virtualIndex: SharedValue<number>;
  onPress: (cardVirtualPos: number) => void;
  isCenter: boolean;
  isNearCenter: boolean;
  isLandscape: boolean;
  cardWidth: number;
  cardHeight: number;
  cardSpacing: number;
  screenWidth: number;
  isPlayingThisTrack?: boolean;
}

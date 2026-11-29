import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAudioStore } from '../store/useAudioStore';
import { Platform, useWindowDimensions } from 'react-native';
import { APPLE_BAR_METRICS } from '../theme/AppleLiquidTokens';
import { isNativeLiquidTabsAvailable } from '../navigation/navigationConfig';

const MINI_TAB_GAP = 8;

/**
 * 🎵 useMiniPlayerBottomGap
 * Dynamically computes bottom content padding for FlatList and ScrollView containers
 * across both Portrait and Landscape orientations so the Floating Pill MiniPlayer never occludes content.
 */
export const useMiniPlayerBottomGap = () => {
  const currentTrack = useAudioStore((s) => s.currentTrack);
  const isMiniPlayerSuppressed = useAudioStore((s) => s.isMiniPlayerSuppressed);
  const currentRouteName = useAudioStore((s) => s.currentRouteName);
  const rawInsets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const isLandscape = width > height;
  const useNativeTabs = isNativeLiquidTabsAvailable();
  const safeBottomInset = isLandscape
    ? Math.min(rawInsets.bottom, Platform.OS === 'ios' ? 24 : 16)
    : rawInsets.bottom;

  const miniHeight = isLandscape ? 44 : 52;
  const bottomInset = Math.max(safeBottomInset, Platform.OS === 'ios' ? (isLandscape ? 10 : 16) : 10);
  const tabBarTotalHeight = isLandscape
    ? (useNativeTabs
        ? (Platform.OS === 'ios' ? Math.max(safeBottomInset + 46, 62) : 52)
        : Math.max(safeBottomInset + 2, 10) + 46)
    : (useNativeTabs
        ? (Platform.OS === 'ios' ? Math.max(safeBottomInset + 49, 83) : 60)
        : Math.max(safeBottomInset + 6, APPLE_BAR_METRICS.bottomOffset) + APPLE_BAR_METRICS.barHeight);

  const TAB_SCREENS = [
    'DashboardTab',
    'Dashboard',
    'MusicTab',
    'SearchTab',
    'LibraryTab',
    'MusicHome',
    'MusicSearch',
    'MusicLibrary',
    'Tabs',
  ];
  const isTabBarVisible = !currentRouteName || TAB_SCREENS.includes(currentRouteName);

  if (currentTrack && !isMiniPlayerSuppressed) {
    if (isTabBarVisible) {
      return tabBarTotalHeight + (isLandscape ? 6 : MINI_TAB_GAP) + miniHeight + (isLandscape ? 8 : 16);
    }
    return bottomInset + MINI_TAB_GAP + miniHeight + 16;
  }

  return isTabBarVisible ? tabBarTotalHeight + (isLandscape ? 6 : 12) : bottomInset + 16;
};

export default useMiniPlayerBottomGap;

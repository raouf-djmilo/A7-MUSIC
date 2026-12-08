import React, { useEffect } from 'react';
import {
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { LiquidGlassSurface } from '../../../components/LiquidGlassSurface';
import type { LibraryPalette, LibrarySortMode } from '../../library/types/library.types';

export interface DownloadHeaderMenuPopoverProps {
  visible: boolean;
  anchorTop: number;
  anchorHorizontalEdge: number;
  isDark: boolean;
  isAr: boolean;
  palette: LibraryPalette;
  onClose: () => void;
  onImportLink?: () => void;
  showSelectOption?: boolean;
  onSelectMode?: () => void;
  showSearchOption?: boolean;
  searchOpen?: boolean;
  onToggleSearch?: () => void;
  sortMode?: LibrarySortMode;
  onCycleSort?: () => void;
}

const POPOVER_SPRING = {
  damping: 22,
  stiffness: 340,
  mass: 0.72,
};

/**
 * Floating Apple Liquid Glass Popover Menu anchored below the top-right (...) button.
 * Consolidates the 4 Downloaded actions (Import Link +, Select, Search, Sort A-Z)
 * with spring entrance physics, automatic outside-tap dismiss, and Light/Dark calibration.
 */
export const DownloadHeaderMenuPopover: React.FC<DownloadHeaderMenuPopoverProps> = React.memo(
  ({
    visible,
    anchorTop,
    anchorHorizontalEdge,
    isDark,
    isAr,
    palette,
    onClose,
    onImportLink,
    showSelectOption = false,
    onSelectMode,
    showSearchOption = false,
    searchOpen = false,
    onToggleSearch,
    sortMode = 'recent',
    onCycleSort,
  }) => {
    const scale = useSharedValue(0.88);
    const opacity = useSharedValue(0);
    const translateY = useSharedValue(-8);

    useEffect(() => {
      if (visible) {
        scale.value = 0.88;
        opacity.value = 0;
        translateY.value = -8;
        scale.value = withSpring(1, POPOVER_SPRING);
        translateY.value = withSpring(0, POPOVER_SPRING);
        opacity.value = withTiming(1, { duration: 150 });
      }
    }, [visible, scale, opacity, translateY]);

    const popoverAnimStyle = useAnimatedStyle(() => ({
      opacity: opacity.value,
      transform: [{ translateY: translateY.value }, { scale: scale.value }],
    }));

    if (!visible) return null;

    const rowDirection = isAr ? 'row-reverse' : 'row';
    const textAlign = isAr ? 'right' : 'left';
    const writingDirection = isAr ? 'rtl' : 'ltr';

    const sortBadgeText =
      sortMode === 'title'
        ? isAr
          ? 'أ–ي'
          : 'A–Z'
        : sortMode === 'artist'
          ? isAr
            ? 'الفنان'
            : 'Artist'
          : isAr
            ? 'الأحدث'
            : 'Recent';

    const menuItems: Array<{
      key: string;
      icon: keyof typeof Ionicons.glyphMap;
      label: string;
      badge?: string;
      accent?: boolean;
      onPress: () => void;
    }> = [];

    if (onImportLink) {
      menuItems.push({
        key: 'import',
        icon: 'add-circle-outline',
        label: isAr ? 'استيراد عبر رابط' : 'Import from Link',
        accent: true,
        onPress: () => {
          Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
          onClose();
          setTimeout(() => onImportLink(), 40);
        },
      });
    }

    if (showSelectOption && onSelectMode) {
      menuItems.push({
        key: 'select',
        icon: 'checkmark-circle-outline',
        label: isAr ? 'تحديد متعدد' : 'Select',
        onPress: () => {
          Haptics.selectionAsync().catch(() => {});
          onClose();
          onSelectMode();
        },
      });
    }

    if (showSearchOption && onToggleSearch) {
      menuItems.push({
        key: 'search',
        icon: searchOpen ? 'close-circle-outline' : 'search-outline',
        label: searchOpen
          ? isAr
            ? 'إغلاق البحث'
            : 'Close Search'
          : isAr
            ? 'بحث'
            : 'Search',
        accent: searchOpen,
        onPress: () => {
          Haptics.selectionAsync().catch(() => {});
          onClose();
          onToggleSearch();
        },
      });
    }

    if (onCycleSort) {
      menuItems.push({
        key: 'sort',
        icon: 'swap-vertical-outline',
        label: isAr ? 'ترتيب' : 'Sort',
        badge: sortBadgeText,
        accent: sortMode !== 'recent',
        onPress: () => {
          Haptics.selectionAsync().catch(() => {});
          onCycleSort();
          onClose();
        },
      });
    }

    return (
      <Modal
        visible={visible}
        transparent
        animationType="none"
        supportedOrientations={['portrait', 'landscape', 'landscape-left', 'landscape-right']}
        onRequestClose={onClose}
      >
        <Pressable style={styles.dismissBackdrop} onPress={onClose}>
          <Animated.View
            style={[
              styles.popoverAnchor,
              {
                top: anchorTop,
                ...(isAr
                  ? { left: anchorHorizontalEdge }
                  : { right: anchorHorizontalEdge }),
              },
              popoverAnimStyle,
            ]}
          >
            <Pressable onPress={(e) => e.stopPropagation()}>
              <LiquidGlassSurface
                glassStyle="regular"
                isDark={isDark}
                isInteractive={false}
                borderRadius={20}
                tintColor={
                  isDark
                    ? 'rgba(18, 22, 32, 0.72)'
                    : 'rgba(255, 255, 255, 0.82)'
                }
                style={[
                  styles.menuCard,
                  {
                    borderColor: isDark
                      ? 'rgba(255, 255, 255, 0.20)'
                      : 'rgba(15, 23, 42, 0.10)',
                  },
                ]}
              >
                <View
                  style={[
                    styles.menuInnerFill,
                    {
                      backgroundColor: isDark
                        ? 'rgba(18, 20, 28, 0.62)'
                        : 'rgba(255, 255, 255, 0.68)',
                    },
                  ]}
                >
                  {menuItems.map((item, idx) => (
                    <React.Fragment key={item.key}>
                      <TouchableOpacity
                        activeOpacity={0.72}
                        onPress={item.onPress}
                        style={[styles.menuRow, { flexDirection: rowDirection }]}
                      >
                        <Ionicons
                          name={item.icon}
                          size={19}
                          color={item.accent ? palette.accent : palette.textPrimary}
                        />
                        <Text
                          style={[
                            styles.menuLabel,
                            {
                              color: item.accent ? palette.accent : palette.textPrimary,
                              textAlign,
                              writingDirection,
                            },
                          ]}
                          numberOfLines={1}
                        >
                          {item.label}
                        </Text>
                        {Boolean(item.badge) && (
                          <View
                            style={[
                              styles.badgePill,
                              {
                                backgroundColor: isDark
                                  ? 'rgba(255, 255, 255, 0.11)'
                                  : 'rgba(15, 23, 42, 0.065)',
                              },
                            ]}
                          >
                            <Text
                              style={[
                                styles.badgeTxt,
                                {
                                  color: item.accent
                                    ? palette.accent
                                    : palette.textSecondary,
                                },
                              ]}
                            >
                              {item.badge}
                            </Text>
                          </View>
                        )}
                      </TouchableOpacity>

                      {idx < menuItems.length - 1 && (
                        <View
                          style={[
                            styles.divider,
                            {
                              backgroundColor: isDark
                                ? 'rgba(255, 255, 255, 0.09)'
                                : 'rgba(15, 23, 42, 0.07)',
                            },
                          ]}
                        />
                      )}
                    </React.Fragment>
                  ))}
                </View>
              </LiquidGlassSurface>
            </Pressable>
          </Animated.View>
        </Pressable>
      </Modal>
    );
  }
);

const styles = StyleSheet.create({
  dismissBackdrop: {
    flex: 1,
    backgroundColor: 'transparent',
  },
  popoverAnchor: {
    position: 'absolute',
    width: 218,
    ...Platform.select({
      ios: {
        shadowColor: '#000000',
        shadowOffset: { width: 0, height: 12 },
        shadowOpacity: 0.24,
        shadowRadius: 24,
      },
      android: {
        elevation: 12,
      },
    }),
  },
  menuCard: {
    width: 218,
    borderRadius: 20,
  },
  menuInnerFill: {
    borderRadius: 19,
    overflow: 'hidden',
    paddingVertical: 4,
  },
  menuRow: {
    height: 46,
    paddingHorizontal: 15,
    alignItems: 'center',
    gap: 11,
  },
  menuLabel: {
    flex: 1,
    fontSize: 15,
    fontWeight: '600',
    letterSpacing: -0.2,
  },
  badgePill: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 99,
  },
  badgeTxt: {
    fontSize: 11.5,
    fontWeight: '700',
  },
  divider: {
    height: StyleSheet.hairlineWidth,
    marginHorizontal: 14,
  },
});

export default DownloadHeaderMenuPopover;

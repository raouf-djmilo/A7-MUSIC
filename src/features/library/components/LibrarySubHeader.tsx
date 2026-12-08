import React, { useState } from 'react';
import {
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import Animated from 'react-native-reanimated';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { LiquidGlassSurface } from '../../../components/LiquidGlassSurface';
import { DownloadHeaderMenuPopover } from '../../downloads/components/DownloadHeaderMenuPopover';
import { useDynamicOrientationMotion } from '../../../hooks/useDynamicOrientationMotion';
import type { LibraryPalette, LibrarySortMode } from '../types/library.types';

export interface LibrarySubHeaderProps {
  title: string;
  subtitle?: string;
  isDark: boolean;
  isAr: boolean;
  palette: LibraryPalette;
  onBack: () => void;
  sortMode?: LibrarySortMode;
  onCycleSort?: () => void;
  showSearchToggle?: boolean;
  searchOpen?: boolean;
  onToggleSearch?: () => void;
  searchQuery?: string;
  onChangeSearch?: (val: string) => void;
  searchPlaceholder?: string;
  onPrimaryAddPress?: () => void;
  primaryAddIcon?: keyof typeof Ionicons.glyphMap;
  primaryAddTint?: string;
  /** Play / Start music action (used on Downloaded screen) */
  onPlayAllPress?: () => void;
  /** Multi-Select toggle (used on Downloaded screen top-right pill) */
  showSelectToggle?: boolean;
  isSelectMode?: boolean;
  onToggleSelectMode?: () => void;
  /** Optional leading horizontal inset for the large title (avoids overlapping floating overlays) */
  titleInsetStart?: number;
  /** Hide the portrait/landscape screen title row cleanly (used on minimalist Downloaded screen) */
  hideLargeTitle?: boolean;
  /** Optional centered inline Liquid Glass control (e.g., 3-segment switcher inside Downloaded header row) */
  centerComponent?: React.ReactNode;
  /** Consolidates all trailing actions into a single circular (...) Liquid Glass popover menu button */
  compactMenuMode?: boolean;
}

/**
 * Apple Music-inspired sub-screen header with A7 Liquid Glass pills:
 * - Portrait Large Title / Landscape compact inline header
 * - Supports 3-option Downloaded capsule: [ Play | Select | Filter ]
 * - Supports interactive multi-select bar switching smoothly to Done
 */
export const LibrarySubHeader: React.FC<LibrarySubHeaderProps> = React.memo(
  ({
    title,
    subtitle,
    isDark,
    isAr,
    palette,
    onBack,
    sortMode,
    onCycleSort,
    showSearchToggle = false,
    searchOpen = false,
    onToggleSearch,
    searchQuery = '',
    onChangeSearch,
    searchPlaceholder,
    onPrimaryAddPress,
    primaryAddIcon = 'add',
    primaryAddTint,
    onPlayAllPress,
    showSelectToggle = false,
    isSelectMode = false,
    onToggleSelectMode,
    titleInsetStart = 0,
    hideLargeTitle = false,
    centerComponent,
    compactMenuMode = false,
  }) => {
    const [menuOpen, setMenuOpen] = useState(false);
    const { isLandscape, safeInsets, rotationStageStyle } = useDynamicOrientationMotion();
    const rowDirection = isAr ? 'row-reverse' : 'row';
    const textAlign = isAr ? 'right' : 'left';
    const writingDirection = isAr ? 'rtl' : 'ltr';

    const horizontalPad = isLandscape ? Math.max(safeInsets.horizontalEdge, 20) : 18;
    const topPad = isLandscape ? Math.max(safeInsets.top, 8) : safeInsets.top + 8;

    const sortHint =
      sortMode === 'title'
        ? isAr
          ? 'حسب الاسم'
          : 'A–Z'
        : sortMode === 'artist'
          ? isAr
            ? 'حسب الفنان'
            : 'Artist'
          : isAr
            ? 'الأحدث'
            : 'Recent';

    const actionButtons: Array<{
      key: string;
      icon: keyof typeof Ionicons.glyphMap;
      tint?: string;
      label: string;
      onPress: () => void;
    }> = [];

    if (!isSelectMode) {
      if (onPlayAllPress) {
        actionButtons.push({
          key: 'play-all',
          icon: 'play',
          tint: palette.accent,
          label: isAr ? 'تشغيل' : 'Play',
          onPress: () => {
            Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => { });
            onPlayAllPress();
          },
        });
      }
      if (showSelectToggle && onToggleSelectMode) {
        actionButtons.push({
          key: 'select-mode',
          icon: 'checkmark-circle-outline',
          label: isAr ? 'تحديد' : 'Select',
          onPress: () => {
            Haptics.selectionAsync().catch(() => { });
            onToggleSelectMode();
          },
        });
      }
      if (onPrimaryAddPress) {
        actionButtons.push({
          key: 'primary-add',
          icon: primaryAddIcon,
          tint: primaryAddTint,
          label: isAr ? 'إضافة' : 'Add',
          onPress: () => {
            Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => { });
            onPrimaryAddPress();
          },
        });
      }
      if (showSearchToggle && onToggleSearch && !onPlayAllPress) {
        actionButtons.push({
          key: 'toggle-search',
          icon: searchOpen ? 'close' : 'search',
          tint: searchOpen ? palette.accent : undefined,
          label: isAr ? 'بحث' : 'Search',
          onPress: () => {
            Haptics.selectionAsync().catch(() => { });
            onToggleSearch();
          },
        });
      }
      if (onCycleSort) {
        actionButtons.push({
          key: 'cycle-sort',
          icon: 'filter',
          tint: sortMode && sortMode !== 'recent' ? palette.accent : undefined,
          label: isAr ? 'ترتيب' : 'Sort',
          onPress: () => {
            Haptics.selectionAsync().catch(() => { });
            onCycleSort();
          },
        });
      }
    }

    const btnDim = isLandscape ? 36 : centerComponent ? 42 : 40;
    const popoverAnchorTop = topPad + btnDim + 8;

    return (
      <Animated.View
        style={[
          styles.wrapper,
          {
            paddingTop: topPad,
            paddingHorizontal: horizontalPad,
          },
          rotationStageStyle,
        ]}
      >
        {/* Top Floating Liquid Glass Navigation Bar */}
        <View style={[styles.navBarRow, { flexDirection: rowDirection }]}>
          <TouchableOpacity
            activeOpacity={0.78}
            onPress={() => {
              Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => { });
              if (isSelectMode && onToggleSelectMode) {
                onToggleSelectMode();
              } else {
                onBack();
              }
            }}
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
          >
            <LiquidGlassSurface
              glassStyle="regular"
              isDark={isDark}
              isInteractive
              borderRadius={20}
              style={[
                styles.circleBtn,
                {
                  width: btnDim,
                  height: btnDim,
                  borderRadius: btnDim / 2,
                  backgroundColor: palette.glassBg,
                  borderColor: palette.glassBorder,
                },
              ]}
            >
              <Ionicons
                name={isAr ? 'chevron-forward' : 'chevron-back'}
                size={isLandscape ? 20 : 22}
                color={palette.textPrimary}
              />
            </LiquidGlassSurface>
          </TouchableOpacity>

          {centerComponent ? (
            <View style={styles.centerSlot}>{centerComponent}</View>
          ) : (
            isLandscape &&
            !hideLargeTitle && (
              <View style={styles.landscapeTitleWrap}>
                <Text
                  style={[
                    styles.landscapeTitle,
                    { color: palette.textPrimary, writingDirection },
                  ]}
                  numberOfLines={1}
                >
                  {title}
                </Text>
                {Boolean(subtitle) && (
                  <Text
                    style={[styles.landscapeSub, { color: palette.textMuted }]}
                    numberOfLines={1}
                  >
                    {subtitle}
                  </Text>
                )}
              </View>
            )
          )}

          {isSelectMode && onToggleSelectMode ? (
            <TouchableOpacity
              activeOpacity={0.78}
              onPress={() => {
                Haptics.selectionAsync().catch(() => { });
                onToggleSelectMode();
              }}
            >
              <LiquidGlassSurface
                glassStyle="regular"
                isDark={isDark}
                isInteractive
                borderRadius={btnDim / 2}
                style={[
                  styles.donePill,
                  {
                    height: btnDim,
                  },
                ]}
              >
                <Text style={[styles.doneTxt, { color: palette.accent }]}>
                  {isAr ? 'تم' : 'Done'}
                </Text>
              </LiquidGlassSurface>
            </TouchableOpacity>
          ) : compactMenuMode ? (
            <TouchableOpacity
              activeOpacity={0.78}
              onPress={() => {
                Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => { });
                setMenuOpen((prev) => !prev);
              }}
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              accessibilityLabel={isAr ? 'خيارات إضافية' : 'More Actions'}
            >
              <LiquidGlassSurface
                glassStyle="regular"
                isDark={isDark}
                isInteractive
                borderRadius={btnDim / 2}
                style={[
                  styles.circleBtn,
                  {
                    width: btnDim,
                    height: btnDim,
                    borderRadius: btnDim / 2,
                  },
                ]}
              >
                <Ionicons
                  name="ellipsis-horizontal"
                  size={isLandscape ? 19 : 21}
                  color={
                    menuOpen || searchOpen || (sortMode && sortMode !== 'recent')
                      ? palette.accent
                      : palette.textPrimary
                  }
                />
              </LiquidGlassSurface>
            </TouchableOpacity>
          ) : actionButtons.length > 1 ? (
            <LiquidGlassSurface
              glassStyle="regular"
              isDark={isDark}
              isInteractive
              borderRadius={20}
              style={[
                styles.pillPair,
                {
                  height: btnDim,
                  flexDirection: rowDirection,
                },
              ]}
            >
              {actionButtons.map((btn, idx) => (
                <React.Fragment key={btn.key}>
                  <TouchableOpacity
                    activeOpacity={0.72}
                    onPress={btn.onPress}
                    accessibilityLabel={btn.label}
                    style={styles.pillActionBtn}
                  >
                    <Ionicons
                      name={btn.icon}
                      size={18}
                      color={btn.tint || palette.textPrimary}
                    />
                  </TouchableOpacity>
                  {idx < actionButtons.length - 1 && (
                    <View style={[styles.pillDivider, { backgroundColor: palette.hairline }]} />
                  )}
                </React.Fragment>
              ))}
            </LiquidGlassSurface>
          ) : actionButtons.length === 1 ? (
            <TouchableOpacity activeOpacity={0.78} onPress={actionButtons[0].onPress}>
              <LiquidGlassSurface
                glassStyle="regular"
                isDark={isDark}
                isInteractive
                borderRadius={20}
                style={[
                  styles.circleBtn,
                  {
                    width: btnDim,
                    height: btnDim,
                    borderRadius: btnDim / 2,
                  },
                ]}
              >
                <Ionicons
                  name={actionButtons[0].icon}
                  size={19}
                  color={actionButtons[0].tint || palette.textPrimary}
                />
              </LiquidGlassSurface>
            </TouchableOpacity>
          ) : (
            <View style={{ width: btnDim }} />
          )}
        </View>

        {/* Portrait Large Bold Apple Music Header */}
        {!isLandscape && !hideLargeTitle && (
          <View
            style={[
              styles.largeTitleRow,
              {
                flexDirection: rowDirection,
                paddingLeft: isAr ? 0 : titleInsetStart,
                paddingRight: isAr ? titleInsetStart : 0,
              },
            ]}
          >
            <View style={{ flex: 1 }}>
              <Text
                style={[
                  styles.largeTitle,
                  { color: palette.textPrimary, textAlign, writingDirection },
                ]}
                numberOfLines={1}
              >
                {title}
              </Text>
              {Boolean(subtitle) && (
                <Text
                  style={[
                    styles.subtitleText,
                    { color: palette.textMuted, textAlign, writingDirection },
                  ]}
                  numberOfLines={1}
                >
                  {subtitle}
                </Text>
              )}
            </View>
            {Boolean(onCycleSort && sortMode !== 'recent' && !isSelectMode) && (
              <TouchableOpacity
                activeOpacity={0.75}
                onPress={onCycleSort}
                style={[styles.sortBadge, { backgroundColor: palette.surfaceSubtle }]}
              >
                <Text style={[styles.sortBadgeTxt, { color: palette.textSecondary }]}>
                  {sortHint}
                </Text>
              </TouchableOpacity>
            )}
          </View>
        )}

        {/* Slim Toggleable Filter Input */}
        {searchOpen && onChangeSearch && (
          <View
            style={[
              styles.searchWrap,
              {
                backgroundColor: palette.surfaceSubtle,
                flexDirection: rowDirection,
                borderColor: palette.hairline,
              },
            ]}
          >
            <Ionicons name="search" size={16} color={palette.textMuted} />
            <TextInput
              autoFocus
              value={searchQuery}
              onChangeText={onChangeSearch}
              placeholder={searchPlaceholder || (isAr ? 'بحث...' : 'Filter...')}
              placeholderTextColor={palette.textMuted}
              style={[
                styles.searchInput,
                { color: palette.textPrimary, textAlign, writingDirection },
              ]}
              returnKeyType="search"
            />
            {searchQuery.length > 0 && (
              <TouchableOpacity
                onPress={() => onChangeSearch('')}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              >
                <Ionicons name="close-circle" size={17} color={palette.textMuted} />
              </TouchableOpacity>
            )}
          </View>
        )}
        {/* Floating Liquid Glass Popover Menu (compactMenuMode) */}
        {compactMenuMode && (
          <DownloadHeaderMenuPopover
            visible={menuOpen}
            anchorTop={popoverAnchorTop}
            anchorHorizontalEdge={horizontalPad}
            isDark={isDark}
            isAr={isAr}
            palette={palette}
            onClose={() => setMenuOpen(false)}
            onImportLink={onPrimaryAddPress}
            showSelectOption={showSelectToggle}
            onSelectMode={onToggleSelectMode}
            showSearchOption={showSearchToggle}
            searchOpen={searchOpen}
            onToggleSearch={onToggleSearch}
            sortMode={sortMode}
            onCycleSort={onCycleSort}
          />
        )}
      </Animated.View>
    );
  }
);

const styles = StyleSheet.create({
  wrapper: {
    paddingBottom: 6,
  },
  navBarRow: {
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  centerSlot: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  circleBtn: {
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  pillPair: {
    alignItems: 'center',
    borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 4,
    overflow: 'hidden',
  },
  pillActionBtn: {
    width: 36,
    height: 36,
    justifyContent: 'center',
    alignItems: 'center',
  },
  pillDivider: {
    width: StyleSheet.hairlineWidth,
    height: 16,
  },
  donePill: {
    paddingHorizontal: 16,
    borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
    justifyContent: 'center',
    alignItems: 'center',
    overflow: 'hidden',
  },
  doneTxt: {
    fontSize: 15,
    fontWeight: '700',
  },
  landscapeTitleWrap: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  landscapeTitle: {
    fontSize: 19,
    fontWeight: '800',
    letterSpacing: -0.4,
  },
  landscapeSub: {
    fontSize: 11.5,
    fontWeight: '500',
    marginTop: 1,
  },
  largeTitleRow: {
    marginTop: 6,
    marginBottom: 4,
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    gap: 10,
  },
  largeTitle: {
    fontSize: 33,
    fontWeight: '800',
    letterSpacing: -0.7,
  },
  subtitleText: {
    fontSize: 13,
    fontWeight: '500',
    marginTop: 2,
  },
  sortBadge: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 12,
    marginBottom: 4,
  },
  sortBadgeTxt: {
    fontSize: 11.5,
    fontWeight: '600',
  },
  searchWrap: {
    marginTop: 10,
    marginBottom: 4,
    height: 38,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    alignItems: 'center',
    gap: 8,
  },
  searchInput: {
    flex: 1,
    fontSize: 14.5,
    fontWeight: '500',
  },
});

export default LibrarySubHeader;

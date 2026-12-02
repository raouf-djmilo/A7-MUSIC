import React, { memo, useCallback } from 'react';
import {
  View,
  Text,
  FlatList,
  TouchableOpacity,
  StyleSheet,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import * as Haptics from 'expo-haptics';
import { useTheme } from '../../../theme/ThemeContext';
import { LiquidGlassSurface } from '../../../components/LiquidGlassSurface';
import { CachedArtwork } from '../../music/components/CachedArtwork';
import { getUniversalStudioArtworkSource } from '../../../utils/artworkHelper';
import type { ArtistAlbumItem } from '../../../services/youtubeMusicService';
import { HomeSectionHeader } from './HomeSectionHeader';

interface HomeCollectionsRailProps {
  title: string;
  subtitle?: string;
  items: ArtistAlbumItem[];
  isAr: boolean;
  highlightBadge?: string;
  accentColor?: string;
  onPressItem: (item: ArtistAlbumItem) => void;
  onTitlePress?: () => void;
}

const CARD_SIZE = 156;
const CARD_GAP = 14;
const CARD_STRIDE = CARD_SIZE + CARD_GAP;

/**
 * Shared horizontal Apple Liquid Glass rail for Albums, New Releases, and Playlists.
 */
export const HomeCollectionsRail: React.FC<HomeCollectionsRailProps> = memo(
  ({
    title,
    subtitle,
    items,
    isAr,
    highlightBadge,
    accentColor = 'rgba(255, 255, 255, 0.92)',
    onPressItem,
    onTitlePress,
  }) => {
    const { theme, isDark } = useTheme();

    const renderItem = useCallback(
      ({ item }: { item: ArtistAlbumItem }) => {
        const source = getUniversalStudioArtworkSource(
          item.cover,
          item.title,
          item.artist || ''
        );
        const subline = [
          item.artist || (item.type === 'playlist' ? (isAr ? 'قائمة تشغيل' : 'Playlist') : ''),
          item.trackCount
            ? `${item.trackCount} ${isAr ? 'مقطع' : 'tracks'}`
            : item.year || '',
        ]
          .filter(Boolean)
          .join(' • ');

        return (
          <TouchableOpacity
            activeOpacity={0.85}
            onPress={() => {
              Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
              onPressItem(item);
            }}
            style={styles.cardWrap}
          >
            <LiquidGlassSurface
              glassStyle="regular"
              isDark={isDark}
              isInteractive
              borderRadius={12}
              style={[
                styles.artFrame,
                {
                  borderColor: isDark
                    ? 'rgba(255,255,255,0.16)'
                    : 'rgba(15,23,42,0.08)',
                },
              ]}
            >
              <CachedArtwork
                source={source}
                uri={item.cover}
                title={item.title}
                artist={item.artist}
                mediaType={item.type === 'playlist' ? 'track' : 'album'}
                style={styles.artImage}
                borderRadius={12}
                priority="normal"
                allowDownscaling
                recyclingKey={item.id}
              />

              <LinearGradient
                colors={['rgba(0,0,0,0)', 'rgba(0,0,0,0.45)']}
                style={styles.bottomSheen}
              />

              {highlightBadge ? (
                <View style={[styles.badgePill, { backgroundColor: accentColor }]}>
                  <Text style={styles.badgeText}>{highlightBadge}</Text>
                </View>
              ) : null}
            </LiquidGlassSurface>

            <Text
              style={[
                styles.itemTitle,
                { color: theme.textPrimary, textAlign: isAr ? 'right' : 'left' },
              ]}
              numberOfLines={1}
            >
              {item.title}
            </Text>
            {subline ? (
              <Text
                style={[
                  styles.itemSub,
                  { color: theme.textSecondary, textAlign: isAr ? 'right' : 'left' },
                ]}
                numberOfLines={1}
              >
                {subline}
              </Text>
            ) : null}
          </TouchableOpacity>
        );
      },
      [isDark, isAr, theme.textPrimary, theme.textSecondary, highlightBadge, accentColor, onPressItem]
    );

    const getItemLayout = useCallback(
      (_: any, index: number) => ({
        length: CARD_STRIDE,
        offset: CARD_STRIDE * index,
        index,
      }),
      []
    );

    if (!items || items.length === 0) return null;

    return (
      <View style={styles.section}>
        <HomeSectionHeader
          title={title}
          subtitle={subtitle}
          isAr={isAr}
          onTitlePress={onTitlePress}
          showTitleChevron={Boolean(onTitlePress)}
        />

        <FlatList
          horizontal
          data={items}
          keyExtractor={(item, idx) => `${item.id}-${idx}`}
          renderItem={renderItem}
          getItemLayout={getItemLayout}
          snapToInterval={CARD_STRIDE}
          decelerationRate="fast"
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.listContent}
          initialNumToRender={5}
          maxToRenderPerBatch={6}
          windowSize={5}
          removeClippedSubviews
        />
      </View>
    );
  }
);

const styles = StyleSheet.create({
  section: {
    marginTop: 24,
  },
  listContent: {
    paddingHorizontal: 16,
    gap: CARD_GAP,
  },
  cardWrap: {
    width: CARD_SIZE,
  },
  artFrame: {
    width: CARD_SIZE,
    height: CARD_SIZE,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  artImage: {
    width: '100%',
    height: '100%',
  },
  bottomSheen: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: 40,
  },
  badgePill: {
    position: 'absolute',
    top: 8,
    left: 8,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 5,
  },
  badgeText: {
    color: '#070A12',
    fontSize: 9.5,
    fontWeight: '900',
    letterSpacing: 0.4,
  },
  itemTitle: {
    fontSize: 14,
    fontWeight: '700',
    marginTop: 8,
  },
  itemSub: {
    fontSize: 12,
    fontWeight: '500',
    marginTop: 2,
  },
});

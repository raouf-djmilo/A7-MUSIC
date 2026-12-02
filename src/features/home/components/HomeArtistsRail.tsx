import React, { memo, useCallback } from 'react';
import {
  View,
  Text,
  FlatList,
  TouchableOpacity,
  StyleSheet,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { useTheme } from '../../../theme/ThemeContext';
import { LiquidGlassSurface } from '../../../components/LiquidGlassSurface';
import { CachedArtwork } from '../../music/components/CachedArtwork';
import { getUniversalArtistAvatar } from '../../../utils/artworkHelper';
import type { HomeArtistRecommendation } from '../../../services/recommendation/types';
import { HomeSectionHeader } from './HomeSectionHeader';

interface HomeArtistsRailProps {
  artists: HomeArtistRecommendation[];
  isAr: boolean;
  onPressArtist: (artist: HomeArtistRecommendation) => void;
}

export const HomeArtistsRail: React.FC<HomeArtistsRailProps> = memo(
  ({ artists, isAr, onPressArtist }) => {
    const { theme, isDark } = useTheme();

    const renderItem = useCallback(
      ({ item }: { item: HomeArtistRecommendation }) => {
        const avatarUri = getUniversalArtistAvatar(item.avatar, item.name);
        return (
          <TouchableOpacity
            activeOpacity={0.85}
            onPress={() => {
              Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
              onPressArtist(item);
            }}
            style={styles.artistCard}
          >
            <LiquidGlassSurface
              glassStyle="regular"
              isDark={isDark}
              isInteractive
              borderRadius={54}
              style={[
                styles.avatarRing,
                {
                  borderColor: item.isHorizonDiscovery
                    ? 'rgba(167, 139, 250, 0.55)'
                    : isDark
                      ? 'rgba(255,255,255,0.22)'
                      : 'rgba(15,23,42,0.1)',
                },
              ]}
            >
              <CachedArtwork
                uri={avatarUri}
                style={styles.avatarImage}
                borderRadius={50}
                priority="normal"
                allowDownscaling
                fallbackIcon="person"
                fallbackIconSize={30}
                recyclingKey={`home-artist-${item.name}`}
              />
            </LiquidGlassSurface>

            {item.isHorizonDiscovery ? (
              <View style={styles.discoverBadge}>
                <Ionicons name="sparkles" size={10} color="#070A12" />
              </View>
            ) : item.isOfficial ? (
              <View style={[styles.discoverBadge, { backgroundColor: '#FFFFFF' }]}>
                <Ionicons name="checkmark" size={11} color="#070A12" />
              </View>
            ) : null}

            <Text
              style={[styles.artistName, { color: theme.textPrimary }]}
              numberOfLines={1}
            >
              {item.name}
            </Text>
            {item.badgeText ? (
              <Text
                style={[styles.artistBadgeText, { color: theme.textSecondary }]}
                numberOfLines={1}
              >
                {item.badgeText}
              </Text>
            ) : null}
          </TouchableOpacity>
        );
      },
      [isDark, theme.textPrimary, theme.textSecondary, onPressArtist]
    );

    if (!artists || artists.length === 0) return null;

    return (
      <View style={styles.section}>
        <HomeSectionHeader
          title={isAr ? 'فنانون لك وآفاق جديدة' : 'Artists For You & Beyond'}
          subtitle={
            isAr
              ? 'فنانوك المفضلون مع اكتشافات قريبة من ذوقك'
              : 'Your favorites alongside fresh similar voices'
          }
          isAr={isAr}
        />

        <FlatList
          horizontal
          data={artists}
          keyExtractor={(item, idx) => `${item.name}-${idx}`}
          renderItem={renderItem}
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.listContent}
          initialNumToRender={4}
          maxToRenderPerBatch={4}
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
    gap: 14,
  },
  artistCard: {
    width: 108,
    alignItems: 'center',
  },
  avatarRing: {
    width: 100,
    height: 100,
    borderRadius: 50,
    borderWidth: 1.5,
    overflow: 'hidden',
    padding: 3,
  },
  avatarImage: {
    width: '100%',
    height: '100%',
    borderRadius: 48,
  },
  discoverBadge: {
    position: 'absolute',
    top: 74,
    right: 8,
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: '#A78BFA',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1.5,
    borderColor: '#070A12',
  },
  artistName: {
    fontSize: 13.5,
    fontWeight: '700',
    textAlign: 'center',
    marginTop: 8,
  },
  artistBadgeText: {
    fontSize: 11,
    fontWeight: '600',
    textAlign: 'center',
    marginTop: 2,
  },
});

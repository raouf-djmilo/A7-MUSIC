import React, { memo, useCallback } from 'react';
import {
  View,
  Text,
  FlatList,
  TouchableOpacity,
  StyleSheet,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import * as Haptics from 'expo-haptics';
import { Track } from '../../../store/useAudioStore';
import { useTheme } from '../../../theme/ThemeContext';
import { LiquidGlassSurface } from '../../../components/LiquidGlassSurface';
import { CachedArtwork } from '../../music/components/CachedArtwork';
import { getUniversalStudioArtworkSource } from '../../../utils/artworkHelper';
import { cleanCardText } from '../utils/homeTrackUtils';
import { HomeSectionHeader } from './HomeSectionHeader';

interface HomeVideosRailProps {
  videos: Track[];
  isAr: boolean;
  onPlayVideo: (track: Track, list: Track[], index: number) => void;
}

export const HomeVideosRail: React.FC<HomeVideosRailProps> = memo(
  ({ videos, isAr, onPlayVideo }) => {
    const { theme, isDark } = useTheme();

    const renderItem = useCallback(
      ({ item, index }: { item: Track; index: number }) => {
        const source = getUniversalStudioArtworkSource(
          item.thumbnail,
          item.title,
          item.artist,
          item.videoId
        );
        return (
          <TouchableOpacity
            activeOpacity={0.86}
            onPress={() => {
              Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
              onPlayVideo(item, videos, index);
            }}
            style={styles.cardWrap}
          >
            <LiquidGlassSurface
              glassStyle="regular"
              isDark={isDark}
              isInteractive
              borderRadius={10}
              style={[
                styles.videoBox,
                {
                  borderColor: isDark
                    ? 'rgba(255,255,255,0.18)'
                    : 'rgba(15,23,42,0.08)',
                },
              ]}
            >
              <CachedArtwork
                source={source}
                uri={item.thumbnail}
                title={item.title}
                artist={item.artist}
                videoId={item.videoId}
                style={styles.videoImage}
                borderRadius={10}
                priority="normal"
                allowDownscaling
                recyclingKey={`vid-${item.videoId}`}
              />

              <LinearGradient
                colors={['rgba(0,0,0,0)', 'rgba(0,0,0,0.65)']}
                style={styles.videoOverlayGrad}
              />

              <View style={styles.videoBadge}>
                <Ionicons name="videocam" size={11} color="#FFFFFF" />
                <Text style={styles.videoBadgeText}>VIDEO</Text>
              </View>

              <View style={styles.playPill}>
                <Ionicons name="play" size={15} color="#FFFFFF" style={{ marginLeft: 1.5 }} />
              </View>
            </LiquidGlassSurface>

            <Text
              style={[
                styles.title,
                { color: theme.textPrimary, textAlign: isAr ? 'right' : 'left' },
              ]}
              numberOfLines={1}
            >
              {cleanCardText(item.title)}
            </Text>
            <Text
              style={[
                styles.subtitle,
                { color: theme.textSecondary, textAlign: isAr ? 'right' : 'left' },
              ]}
              numberOfLines={1}
            >
              {cleanCardText(item.artist)}
            </Text>
          </TouchableOpacity>
        );
      },
      [isDark, isAr, theme.textPrimary, theme.textSecondary, videos, onPlayVideo]
    );

    if (!videos || videos.length === 0) return null;

    return (
      <View style={styles.section}>
        <HomeSectionHeader
          title={isAr ? 'فيديو كليب وعروض حية' : 'Music Videos & Sessions'}
          subtitle={
            isAr
              ? 'مشاهدات مختارة بنظام Liquid Glass'
              : 'Widescreen performances matched to your taste'
          }
          isAr={isAr}
        />

        <FlatList
          horizontal
          data={videos}
          keyExtractor={(item, idx) => `hv-${item.videoId}-${idx}`}
          renderItem={renderItem}
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.listContent}
          initialNumToRender={3}
          maxToRenderPerBatch={3}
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
  cardWrap: {
    width: 242,
  },
  videoBox: {
    width: 242,
    height: 136,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  videoImage: {
    width: '100%',
    height: '100%',
  },
  videoOverlayGrad: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: 54,
  },
  videoBadge: {
    position: 'absolute',
    top: 10,
    left: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: 'rgba(15, 23, 42, 0.72)',
    paddingHorizontal: 8,
    paddingVertical: 3.5,
    borderRadius: 8,
  },
  videoBadgeText: {
    color: '#FFFFFF',
    fontSize: 9.5,
    fontWeight: '800',
    letterSpacing: 0.4,
  },
  playPill: {
    position: 'absolute',
    right: 10,
    bottom: 10,
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: 'rgba(255, 255, 255, 0.24)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.45)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    fontSize: 14,
    fontWeight: '700',
    marginTop: 8,
  },
  subtitle: {
    fontSize: 12,
    fontWeight: '500',
    marginTop: 2,
  },
});

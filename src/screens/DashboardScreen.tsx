import React, { useMemo, useState, useEffect, useCallback, startTransition } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  ScrollView,
  RefreshControl,
} from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';

import { useTheme, useThemedStyles } from '../theme/ThemeContext';
import { ThemeTokens } from '../theme/types';
import { useMiniPlayerBottomGap } from '../hooks/useMiniPlayerBottomGap';
import { useDynamicOrientationMotion } from '../hooks/useDynamicOrientationMotion';
import { useDockScrollTracker } from '../utils/scrollDockTracker';
import { RotationMotionContainer } from '../components/RotationMotionContainer';
import { HomeAmbientStage } from '../features/home/components/HomeAmbientStage';
import { HomeHeroStage } from '../features/home/components/HomeHeroStage';
import { HomeQuickPicksContainer } from '../features/home/components/HomeQuickPicksContainer';
import { HomeEditorialRails } from '../features/home/components/HomeEditorialRails';
import { AlbumsForYouModal } from '../features/home/components/AlbumsForYouModal';
import { useHomeRadioQueue } from '../features/home/hooks/useHomeRadioQueue';
import { LiquidGlassSurface } from '../components/LiquidGlassSurface';
import { LiquidTabHeader } from '../components/LiquidTabHeader';
import { useNetworkStore } from '../services/networkService';
import { useDownloadStore, downloadedTrackToQueueTrack } from '../services/downloadService';
import { useAudioStore } from '../store/useAudioStore';
import { useLanguageStore } from '../store/useLanguageStore';
import { useAuth } from '../providers/AuthProvider';
import {
  learnFromSignal,
  type HomeMixCollection,
} from '../services/recommendation';
import type { ArtistAlbumItem } from '../services/youtubeMusicService';

const createStyles = (theme: ThemeTokens) =>
  StyleSheet.create({
    container: {
      flex: 1,
      backgroundColor: theme.background,
    },
    scrollContent: {
      paddingBottom: 28,
    },
    offlineHeroWrap: {
      paddingHorizontal: 24,
      paddingTop: 32,
      alignItems: 'center',
      justifyContent: 'center',
    },
    offlineHeroCard: {
      width: '100%',
      maxWidth: 360,
      borderRadius: 26,
      paddingHorizontal: 22,
      paddingVertical: 26,
      alignItems: 'center',
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: 'rgba(255,255,255,0.2)',
      overflow: 'hidden',
    },
    offlineHeroIconBox: {
      width: 58,
      height: 58,
      borderRadius: 29,
      backgroundColor: 'rgba(255, 255, 255, 0.14)',
      alignItems: 'center',
      justifyContent: 'center',
      marginBottom: 14,
    },
    offlineHeroTitle: {
      color: theme.textPrimary,
      fontSize: 18,
      fontWeight: '800',
      textAlign: 'center',
      marginBottom: 6,
    },
    offlineHeroSub: {
      color: theme.textSecondary,
      fontSize: 13.5,
      lineHeight: 20,
      textAlign: 'center',
      marginBottom: 18,
    },
    offlineActionBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      backgroundColor: 'rgba(255, 255, 255, 0.18)',
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: 'rgba(255,255,255,0.32)',
      paddingHorizontal: 18,
      paddingVertical: 10,
      borderRadius: 20,
    },
    offlineActionText: {
      color: '#FFFFFF',
      fontSize: 14,
      fontWeight: '700',
    },
    offlineQuickPillWrap: {
      alignItems: 'center',
      marginTop: 12,
      paddingHorizontal: 20,
    },
    offlineQuickPill: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      paddingHorizontal: 14,
      paddingVertical: 8,
      borderRadius: 20,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: 'rgba(255,255,255,0.2)',
      overflow: 'hidden',
    },
    offlineQuickText: {
      color: theme.textPrimary,
      fontSize: 12.5,
      fontWeight: '700',
    },
  });

export const DashboardScreen: React.FC = () => {
  const { theme, isDark } = useTheme();
  const styles = useThemedStyles(createStyles);
  const navigation = useNavigation<any>();
  const { user, youtubeProfile } = useAuth();
  const { isLandscape } = useDynamicOrientationMotion();
  const miniPlayerBottomGap = useMiniPlayerBottomGap();
  const { onScroll: onDockScroll } = useDockScrollTracker();
  const isOnline = useNetworkStore((s) => s.isOnline);
  const downloadedTracks = useDownloadStore((s) => s.downloadedTracks);
  const playTrack = useAudioStore((s) => s.playTrack);
  const isAr = useLanguageStore((s) => s.language) === 'ar';

  const [isDeferredReady, setIsDeferredReady] = useState(false);
  const [isEditorialReady, setIsEditorialReady] = useState(false);
  const [albumsWindowVisible, setAlbumsWindowVisible] = useState(false);

  const {
    tracks,
    originOffset,
    dashboardFeed,
    selectedMood,
    refreshing,
    onRefresh,
    handleActiveCardChange,
    handleSelectCarouselTrack,
    handlePlaySectionTrack,
    handleLoadMoreTracks,
  } = useHomeRadioQueue();

  useEffect(() => {
    const timer1 = setTimeout(() => {
      startTransition(() => setIsDeferredReady(true));
    }, 50);
    const timer2 = setTimeout(() => {
      startTransition(() => setIsEditorialReady(true));
    }, 140);
    const handleOpenAlbumsWindow = useCallback(() => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    setAlbumsWindowVisible(true);
  }, []);

  const albumsModalSeedArtists = useMemo(() => {
    const set = new Set<string>();
    (dashboardFeed?.albums || []).forEach((a) => {
      if (a?.artist) set.add(a.artist);
    });
    tracks.slice(0, 6).forEach((t) => {
      if (t?.artist) set.add(t.artist);
    });
    return Array.from(set);
  }, [dashboardFeed?.albums, tracks]);

  return () => {
      clearTimeout(timer1);
      clearTimeout(timer2);
    };
  }, []);

  const offlineQueue = useMemo(
    () => downloadedTracks.map(downloadedTrackToQueueTrack),
    [downloadedTracks]
  );

  const handleOpenDownloads = useCallback(() => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    navigation.navigate('LibraryTab');
  }, [navigation]);

  const handlePlayOfflineAll = useCallback(() => {
    if (offlineQueue.length === 0) {
      handleOpenDownloads();
      return;
    }
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    playTrack(offlineQueue[0], offlineQueue, 0, 'Downloads');
  }, [offlineQueue, handleOpenDownloads, playTrack]);

  const handleOpenMix = useCallback(
    (mix: HomeMixCollection) => {
      navigation.navigate('AlbumDetails', {
        listId: mix.id,
        albumId: mix.id,
        albumTitle: mix.title,
        artistName: mix.subtitle,
        cover: mix.coverSpec?.artistPortraitUri || mix.cover || '',
        coverSpec: mix.coverSpec,
        mixKind: mix.kind,
        mixArtistName: mix.coverSpec?.artistName,
        type: 'mix',
        album: {
          id: mix.id,
          title: mix.title,
          artist: mix.subtitle,
          thumbnail: mix.coverSpec?.artistPortraitUri || mix.cover || '',
          coverSpec: mix.coverSpec,
          mixKind: mix.kind,
          mixArtistName: mix.coverSpec?.artistName,
          type: 'mix',
          tracks: mix.tracks || [],
        },
      });
    },
    [navigation]
  );

  const handlePlayMix = useCallback(
    (mix: HomeMixCollection) => {
      if (!mix.tracks?.length) return;
      handlePlaySectionTrack(mix.tracks[0], mix.tracks, 0);
    },
    [handlePlaySectionTrack]
  );

  const handleOpenCollection = useCallback(
    (item: ArtistAlbumItem) => {
      learnFromSignal(
        user?.id,
        { artistName: item.artist },
        'album_open'
      ).catch(() => {});
      navigation.navigate('AlbumDetails', {
        listId: item.id,
        albumId: item.id,
        albumTitle: item.title,
        artistName: item.artist || (item.type === 'playlist' ? 'Playlist' : 'Artist'),
        cover: item.cover || '',
        type: item.type || 'album',
        album: {
          id: item.id,
          title: item.title,
          artist: item.artist,
          thumbnail: item.cover,
          type: item.type,
        },
      });
    },
    [navigation, user?.id]
  );

  const handleOpenAlbumsWindow = useCallback(() => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    setAlbumsWindowVisible(true);
  }, []);

  const albumsModalSeedArtists = useMemo(() => {
    const set = new Set<string>();
    (dashboardFeed?.albums || []).forEach((a) => {
      if (a?.artist) set.add(a.artist);
    });
    tracks.slice(0, 6).forEach((t) => {
      if (t?.artist) set.add(t.artist);
    });
    return Array.from(set);
  }, [dashboardFeed?.albums, tracks]);

  return (
    <View style={styles.container}>
      <HomeAmbientStage fallbackTrack={tracks[0]} isDark={isDark} />

      <LiquidTabHeader title={isAr ? 'الرئيسية' : 'Home'} />

      <RotationMotionContainer>
        <ScrollView
          style={{ flex: 1 }}
          scrollEventThrottle={16}
          onScroll={onDockScroll}
          directionalLockEnabled
          contentInsetAdjustmentBehavior="never"
          contentContainerStyle={[
            styles.scrollContent,
            {
              flexGrow: 1,
              paddingTop: isLandscape ? 0 : 12,
              paddingBottom: isLandscape
                ? Math.max(miniPlayerBottomGap, 24)
                : Math.max(miniPlayerBottomGap + 18, 36),
            },
          ]}
          showsVerticalScrollIndicator={false}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={onRefresh}
              tintColor={theme.textPrimary}
            />
          }
        >
          {!isOnline && tracks.length === 0 ? (
            <View style={styles.offlineHeroWrap}>
              <LiquidGlassSurface
                glassStyle="regular"
                isDark={isDark}
                isInteractive={false}
                borderRadius={26}
                style={styles.offlineHeroCard}
              >
                <View style={styles.offlineHeroIconBox}>
                  <Ionicons
                    name="cloud-offline-outline"
                    size={28}
                    color={isDark ? '#FFFFFF' : '#0F172A'}
                  />
                </View>
                <Text style={styles.offlineHeroTitle}>
                  {isAr ? 'أنت في وضع الأوفلاين' : "You're Offline"}
                </Text>
                <Text style={styles.offlineHeroSub}>
                  {isAr
                    ? 'لا توجد مقاطع محمّلة بعد. افتح المكتبة أو أعد الاتصال بالإنترنت لتشغيل الموسيقى.'
                    : 'No downloaded tracks yet. Visit Downloads or reconnect to stream music.'}
                </Text>
                <TouchableOpacity
                  style={styles.offlineActionBtn}
                  activeOpacity={0.85}
                  onPress={handleOpenDownloads}
                >
                  <Ionicons name="download-outline" size={18} color="#FFFFFF" />
                  <Text style={styles.offlineActionText}>
                    {isAr ? 'فتح التحميلات' : 'Open Downloads'}
                  </Text>
                </TouchableOpacity>
              </LiquidGlassSurface>
            </View>
          ) : (
            <>
              <HomeHeroStage
                tracks={tracks}
                originOffset={originOffset}
                isRefreshing={refreshing}
                onActiveCardChange={handleActiveCardChange}
                onTrackSelect={handleSelectCarouselTrack}
                onLoadMore={handleLoadMoreTracks}
              />

              {!isOnline && (
                <View style={styles.offlineQuickPillWrap}>
                  <TouchableOpacity
                    activeOpacity={0.85}
                    onPress={handlePlayOfflineAll}
                  >
                    <LiquidGlassSurface
                      glassStyle="regular"
                      isDark={isDark}
                      isInteractive
                      borderRadius={20}
                      style={styles.offlineQuickPill}
                    >
                      <Ionicons
                        name={offlineQueue.length > 0 ? 'play-circle' : 'cloud-offline-outline'}
                        size={16}
                        color={isDark ? '#FFFFFF' : '#0F172A'}
                      />
                      <Text style={styles.offlineQuickText}>
                        {offlineQueue.length > 0
                          ? isAr
                            ? `تشغيل المحمّل أوفلاين (${offlineQueue.length})`
                            : `Play Downloaded Offline (${offlineQueue.length})`
                          : isAr
                            ? 'وضع الأوفلاين • تصفح التحميلات'
                            : 'Offline Mode • Open Downloads'}
                      </Text>
                    </LiquidGlassSurface>
                  </TouchableOpacity>
                </View>
              )}

              {isDeferredReady && dashboardFeed ? (
                <>
                  <HomeQuickPicksContainer
                    initialTracks={dashboardFeed.quickPicks}
                    fallbackPool={tracks}
                    explorePool={dashboardFeed.exploreTracks}
                    userId={user?.id || null}
                    youtubeProfile={youtubeProfile}
                    selectedMood={selectedMood}
                    isAr={isAr}
                    onPlayTrack={handlePlaySectionTrack}
                  />

                  {isEditorialReady ? (
                    <HomeEditorialRails
                      feed={dashboardFeed}
                      isAr={isAr}
                      onOpenMix={handleOpenMix}
                      onPlayMix={handlePlayMix}
                      onOpenCollection={handleOpenCollection}
                      onOpenAlbumsWindow={handleOpenAlbumsWindow}
                    />
                  ) : null}
                </>
              ) : null}
            </>
          )}
        </ScrollView>
      </RotationMotionContainer>

      <AlbumsForYouModal
        visible={albumsWindowVisible}
        albums={dashboardFeed?.albums || []}
        seedArtists={albumsModalSeedArtists}
        isAr={isAr}
        onClose={() => setAlbumsWindowVisible(false)}
        onSelectAlbum={handleOpenCollection}
      />
    </View>
  );
};

export default DashboardScreen;

import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  StatusBar,
  Animated,
  ScrollView,
  Modal,
  FlatList,
  ActivityIndicator,
  RefreshControl,
  Share,
} from 'react-native';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import {
  fetchArtistFullProfile,
  fetchArtistMoreTracks,
  getCachedArtistProfileSync,
  ArtistFullProfile,
  ArtistAlbumItem,
} from '../services/youtubeMusicService';
import { useAudioStore, Track } from '../store/useAudioStore';
import { useTheme } from '../theme/ThemeContext';
import { useLanguageStore } from '../store/useLanguageStore';
import { useNetworkStore } from '../services/networkService';
import { RotationMotionContainer } from '../components/RotationMotionContainer';
import { useDynamicOrientationMotion } from '../hooks/useDynamicOrientationMotion';
import { useMiniPlayerBottomGap } from '../hooks/useMiniPlayerBottomGap';
import {
  getUniversalStudioArtworkSource,
  getUniversalArtistAvatar,
} from '../utils/artworkHelper';
import { CachedArtwork } from '../features/music/components/CachedArtwork';
import { useDockScrollTracker } from '../utils/scrollDockTracker';

// ── Theme-Aware Shimmer Skeleton Block (Works cleanly in both Light & Dark Mode) ──
const SkeletonBlock: React.FC<{ style: any; isDark: boolean }> = React.memo(({ style, isDark }) => {
  const anim = useRef(new Animated.Value(0.38)).current;

  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(anim, { toValue: 0.78, duration: 700, useNativeDriver: true }),
        Animated.timing(anim, { toValue: 0.38, duration: 700, useNativeDriver: true }),
      ])
    );
    loop.start();
    return () => loop.stop();
  }, [anim]);

  return (
    <Animated.View
      style={[
        style,
        {
          opacity: anim,
          backgroundColor: isDark ? 'rgba(255, 255, 255, 0.10)' : 'rgba(15, 23, 42, 0.09)',
        },
      ]}
    />
  );
});

function buildFastAvatarUri(raw?: string | null, artistName?: string, targetDim: number = 512): string {
  const resolved = getUniversalArtistAvatar(raw, artistName) || (raw || '').trim();
  if (!resolved) return '';
  if (resolved.includes('googleusercontent.com') || resolved.includes('ggpht.com')) {
    const hasPortraitCrop = /=w\d+-h\d+[^?&]*-p\b/.test(resolved);
    if (/=s\d+[^?&]*/.test(resolved)) {
      return resolved.replace(/=s\d+[^?&]*/, `=s${targetDim}-c-k-c0x00ffffff-no-rj`);
    }
    if (/=w\d+-h\d+[^?&]*/.test(resolved)) {
      return resolved.replace(
        /=w\d+-h\d+[^?&]*/,
        hasPortraitCrop ? `=w${targetDim}-h${targetDim}-p-l88-rj` : `=w${targetDim}-h${targetDim}-l88-rj`
      );
    }
  }
  return resolved;
}

/**
 * Apple Music-Inspired Clean Artist & Channel Profile Screen:
 * - Simple, crystal-clear background strictly honoring Light Mode & Dark Mode (zero visual clash).
 * - Instant 0ms open via in-memory artist cache + immediate route avatar paint + AbortController on exit.
 * - Structured Light/Dark shimmer skeleton for Hero, Top Songs, Essential Albums, and Albums on slow internet.
 * - Lightweight GPU footprint (zero blurRadius={92} / zero SVG backdrop overdraw).
 */
export const ArtistDetailsScreen = ({ route, navigation }: any) => {
  const { artistName, artist, artistId, artistAvatar } = route.params || {};
  const { width, isLandscape, safeInsets: insets } = useDynamicOrientationMotion();
  const { isDark } = useTheme();
  const isOnline = useNetworkStore((s) => s.isOnline);
  const language = useLanguageStore((s) => s.language);
  const isAr = language === 'ar';
  const rowDirection = isAr ? 'row-reverse' : 'row';
  const textAlign = isAr ? 'right' : 'left';
  const writingDirection = isAr ? 'rtl' : 'ltr';
  const miniPlayerBottomGap = useMiniPlayerBottomGap();
  const { onScroll: onDockScroll } = useDockScrollTracker();

  const resolvedName: string = artistName || artist?.name || artist?.title || (isAr ? 'فنان' : 'Artist');
  const preferredChannelId: string | undefined = artist?.channelId || artistId || undefined;
  const initialParamAvatar: string = artist?.avatar || artistAvatar || '';

  // Audio store selectors
  const currentTrack = useAudioStore((s) => s.currentTrack);
  const isPlaying = useAudioStore((s) => s.isPlaying);
  const playTrack = useAudioStore((s) => s.playTrack);
  const togglePlay = useAudioStore((s) => s.togglePlay);
  const playAlbumContext = useAudioStore((s) => s.playAlbumContext);
  const setPlayerModalVisible = useAudioStore((s) => s.setPlayerModalVisible);
  const followedArtistIds = useAudioStore((s) => s.followedArtistIds);
  const toggleFollowArtist = useAudioStore((s) => s.toggleFollowArtist);
  const likedTrackIds = useAudioStore((s) => s.likedTrackIds);
  const toggleLike = useAudioStore((s) => s.toggleLike);

  // Instant 0ms cache seed when revisiting an artist
  const [data, setData] = useState<ArtistFullProfile | null>(() =>
    getCachedArtistProfileSync(resolvedName, preferredChannelId)
  );
  const [loading, setLoading] = useState<boolean>(() => !getCachedArtistProfileSync(resolvedName, preferredChannelId));
  const [refreshing, setRefreshing] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);

  // Sub-views
  const [topSongsModalVisible, setTopSongsModalVisible] = useState(false);
  const [albumsModalVisible, setAlbumsModalVisible] = useState(false);
  const [infoModalVisible, setInfoModalVisible] = useState(false);
  const [loadingMoreTracks, setLoadingMoreTracks] = useState(false);
  const moreTracksPageRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const scrollY = useRef(new Animated.Value(0)).current;

  const ui = useMemo(
    () =>
      isDark
        ? {
            bg: '#0A0B0F',
            topWash: ['#151924', '#0D1017', '#0A0B0F'] as [string, string, string],
            surface: '#141720',
            surfaceElevated: '#1A1E2A',
            border: 'rgba(255, 255, 255, 0.10)',
            hairline: 'rgba(255, 255, 255, 0.09)',
            textPrimary: '#FFFFFF',
            textSecondary: 'rgba(255, 255, 255, 0.68)',
            textMuted: 'rgba(255, 255, 255, 0.46)',
            accent: '#38BDF8',
            accentSoft: 'rgba(56, 189, 248, 0.16)',
            playBtnBg: '#FFFFFF',
            playBtnFg: '#0A0B0F',
            pillBg: 'rgba(255, 255, 255, 0.09)',
            pillBorder: 'rgba(255, 255, 255, 0.14)',
            stickyHeaderBg: 'rgba(10, 11, 15, 0.94)',
            badgeBg: 'rgba(255, 255, 255, 0.10)',
          }
        : {
            bg: '#FFFFFF',
            topWash: ['#EEF2F9', '#F7F9FC', '#FFFFFF'] as [string, string, string],
            surface: '#F4F6FA',
            surfaceElevated: '#FFFFFF',
            border: 'rgba(15, 23, 42, 0.08)',
            hairline: 'rgba(15, 23, 42, 0.08)',
            textPrimary: '#0F172A',
            textSecondary: 'rgba(15, 23, 42, 0.66)',
            textMuted: 'rgba(15, 23, 42, 0.46)',
            accent: '#0EA5E9',
            accentSoft: 'rgba(14, 165, 233, 0.12)',
            playBtnBg: '#0F172A',
            playBtnFg: '#FFFFFF',
            pillBg: 'rgba(15, 23, 42, 0.06)',
            pillBorder: 'rgba(15, 23, 42, 0.09)',
            stickyHeaderBg: 'rgba(255, 255, 255, 0.94)',
            badgeBg: 'rgba(15, 23, 42, 0.06)',
          },
    [isDark]
  );

  const isFollowing = useMemo(() => {
    const targetName = data?.name || resolvedName;
    return followedArtistIds.includes(targetName);
  }, [followedArtistIds, data?.name, resolvedName]);

  const loadArtistProfile = useCallback(
    async (isPullRefresh = false) => {
      if (abortRef.current) {
        abortRef.current.abort();
      }
      const controller = new AbortController();
      abortRef.current = controller;
      moreTracksPageRef.current = 0;
      setLoadFailed(false);

      const cached = !isPullRefresh
        ? getCachedArtistProfileSync(resolvedName, preferredChannelId)
        : null;
      if (cached) {
        setData(cached);
        setLoading(false);
        return;
      }

      if (isPullRefresh) setRefreshing(true);
      else setLoading(true);

      if (!useNetworkStore.getState().isOnline) {
        setLoadFailed(true);
        setLoading(false);
        setRefreshing(false);
        return;
      }

      try {
        const profile = await fetchArtistFullProfile(resolvedName, preferredChannelId, {
          forceRefresh: isPullRefresh,
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        const hasAnyContent =
          profile.topTracks.length > 0 || profile.albums.length > 0 || Boolean(profile.avatar);
        setData(profile);
        setLoadFailed(!hasAnyContent);
      } catch {
        if (!controller.signal.aborted) {
          setLoadFailed(true);
        }
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [resolvedName, preferredChannelId]
  );

  useEffect(() => {
    loadArtistProfile(false);
    return () => {
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, [loadArtistProfile]);

  const avatarSize = isLandscape ? 124 : 164;
  const stickyHeaderOpacity = scrollY.interpolate({
    inputRange: [avatarSize + 40, avatarSize + 100],
    outputRange: [0, 1],
    extrapolate: 'clamp',
  });

  // Connection-friendly 512px avatar (loads fast even on weak cellular while sharp at 3x Retina 164pt)
  const heroPortraitUri = useMemo(() => {
    const raw = data?.avatar || initialParamAvatar || data?.banner || '';
    return buildFastAvatarUri(raw, data?.name || resolvedName, 512);
  }, [data?.avatar, data?.banner, data?.name, initialParamAvatar, resolvedName]);

  const isArtistCatalogPlaying = useMemo(() => {
    if (!isPlaying || !currentTrack) return false;
    const nameLower = (data?.name || resolvedName).toLowerCase();
    return Boolean(currentTrack.artist?.toLowerCase().includes(nameLower));
  }, [isPlaying, currentTrack, data?.name, resolvedName]);

  const handlePlayArtistCatalog = useCallback(() => {
    const tracksToPlay: Track[] = data?.topTracks || [];
    if (tracksToPlay.length === 0) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    if (isArtistCatalogPlaying) {
      togglePlay();
      return;
    }
    playAlbumContext(tracksToPlay, 0, `${data?.name || resolvedName}`);
    setPlayerModalVisible(true);
  }, [
    isArtistCatalogPlaying,
    togglePlay,
    data?.topTracks,
    data?.name,
    resolvedName,
    playAlbumContext,
    setPlayerModalVisible,
  ]);

  const handleToggleFollow = useCallback(() => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    const targetName = data?.name || resolvedName;
    toggleFollowArtist({
      id: targetName,
      name: targetName,
      avatar: heroPortraitUri || '',
    });
  }, [data?.name, resolvedName, toggleFollowArtist, heroPortraitUri]);

  const handleShareArtist = useCallback(async () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    try {
      const name = data?.name || resolvedName;
      await Share.share({
        message: isAr ? `استمع إلى ${name} على A7 Music` : `Listen to ${name} on A7 Music`,
      });
    } catch {}
  }, [data?.name, resolvedName, isAr]);

  const handleShowMoreTracks = useCallback(async () => {
    if (loadingMoreTracks || !data?.name) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setLoadingMoreTracks(true);
    try {
      const existing = data.topTracks || [];
      const more = await fetchArtistMoreTracks(
        data.name,
        moreTracksPageRef.current,
        existing.map((t) => t.videoId),
        data.channelId
      );
      moreTracksPageRef.current += 1;
      if (more.length > 0) {
        setData((prev) =>
          prev ? { ...prev, topTracks: [...prev.topTracks, ...more] } : prev
        );
      }
    } catch {
      // Non-fatal pagination error
    } finally {
      setLoadingMoreTracks(false);
    }
  }, [loadingMoreTracks, data?.name, data?.topTracks, data?.channelId]);

  const openAlbumDetails = useCallback(
    (item: ArtistAlbumItem) => {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      navigation.navigate('AlbumDetails', {
        playlistId: item.id,
        albumTitle: item.title,
        artistName: data?.name || resolvedName,
        cover: item.cover,
        type: item.type || 'album',
      });
    },
    [navigation, data?.name, resolvedName]
  );

  // Derived sections
  const previewTopSongs = useMemo(() => (data?.topTracks || []).slice(0, 5), [data?.topTracks]);
  const essentialAlbums = useMemo(
    () => (data?.essentialAlbums || data?.albums || []).slice(0, 3),
    [data?.essentialAlbums, data?.albums]
  );
  const allAlbums = useMemo(() => data?.albums || [], [data?.albums]);
  const isOfficialArtist = data?.isOfficialArtist ?? artist?.isOfficialArtist ?? true;

  const badgeLabel = useMemo(() => {
    if (isOfficialArtist) return isAr ? 'فنان رسمي' : 'Official Artist';
    if (artist?.accountKind === 'music_studio') return isAr ? 'ستوديو موسيقي' : 'Music Studio';
    if (artist?.accountKind === 'verified_channel') return isAr ? 'قناة موثّقة' : 'Verified Channel';
    return isAr ? 'قناة يوتيوب' : 'YouTube Channel';
  }, [isOfficialArtist, artist?.accountKind, isAr]);

  const renderTopSongRow = useCallback(
    (track: Track, index: number, showDivider: boolean = true) => {
      const isCurrent = currentTrack?.videoId === track.videoId;
      const isLiked = likedTrackIds.includes(track.videoId);
      const subParts: string[] = [];
      if (track.album) subParts.push(track.album);
      else subParts.push(track.artist || data?.name || resolvedName);
      if (track.year) subParts.push(track.year);

      return (
        <View key={`top-song-${track.videoId || index}-${index}`}>
          <TouchableOpacity
            style={[styles.songRow, { flexDirection: rowDirection }]}
            activeOpacity={0.72}
            onPress={() => {
              Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
              if (isCurrent) {
                setPlayerModalVisible(true);
              } else {
                playTrack(track, data?.topTracks || [], index, 'artist');
                setPlayerModalVisible(true);
              }
            }}
          >
            <CachedArtwork
              source={getUniversalStudioArtworkSource(
                track.thumbnail || heroPortraitUri,
                track.title,
                track.artist || resolvedName,
                track.videoId,
                { targetSize: 200 }
              )}
              uri={track.thumbnail || heroPortraitUri}
              title={track.title}
              artist={track.artist || resolvedName}
              videoId={track.videoId}
              recyclingKey={`artist-song-${track.videoId}`}
              style={styles.songCover}
              borderRadius={8}
              isDark={isDark}
              allowDownscaling={true}
              fallbackIconSize={18}
            />

            <View style={styles.songInfo}>
              <Text
                style={[
                  styles.songTitle,
                  { color: isCurrent ? ui.accent : ui.textPrimary, textAlign, writingDirection },
                ]}
                numberOfLines={1}
              >
                {track.title}
              </Text>
              <Text
                style={[styles.songSubtitle, { color: ui.textSecondary, textAlign, writingDirection }]}
                numberOfLines={1}
              >
                {subParts.join(' · ')}
              </Text>
            </View>

            <TouchableOpacity
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              activeOpacity={0.7}
              onPress={(e) => {
                e.stopPropagation();
                Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                toggleLike(track);
              }}
              style={styles.songMoreBtn}
            >
              <Ionicons
                name={isLiked ? 'heart' : 'ellipsis-horizontal'}
                size={18}
                color={isLiked ? ui.accent : ui.textMuted}
              />
            </TouchableOpacity>
          </TouchableOpacity>
          {showDivider && (
            <View
              style={[
                styles.songDivider,
                {
                  backgroundColor: ui.hairline,
                  marginLeft: isAr ? 18 : 80,
                  marginRight: isAr ? 80 : 18,
                },
              ]}
            />
          )}
        </View>
      );
    },
    [
      currentTrack?.videoId,
      likedTrackIds,
      data?.name,
      data?.topTracks,
      resolvedName,
      heroPortraitUri,
      rowDirection,
      textAlign,
      writingDirection,
      isDark,
      isAr,
      ui,
      setPlayerModalVisible,
      playTrack,
      toggleLike,
    ]
  );

  const albumGridCols = isLandscape ? 3 : 2;
  const modalHorizEdge = isLandscape ? Math.max(insets.horizontalEdge, 20) : 16;
  const albumGridWidth =
    (width - modalHorizEdge * 2 - 14 * (albumGridCols - 1)) / albumGridCols;
  const topBarOffset = isLandscape ? Math.max(insets.top, 8) : insets.top + 8;

  return (
    <View style={[styles.container, { backgroundColor: ui.bg }]}>
      <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} />

      {/* ── Ultra-Clean Simple Theme-Adaptive Top Wash (Zero heavy blur / zero SVG) ── */}
      <LinearGradient
        colors={ui.topWash}
        locations={[0, 0.36, 0.72]}
        style={styles.topWashGradient}
        pointerEvents="none"
      />

      <RotationMotionContainer>
        <Animated.ScrollView
          showsVerticalScrollIndicator={false}
          scrollEventThrottle={16}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => loadArtistProfile(true)}
              tintColor={ui.textPrimary}
              progressViewOffset={topBarOffset + 46}
            />
          }
          onScroll={Animated.event(
            [{ nativeEvent: { contentOffset: { y: scrollY } } }],
            { useNativeDriver: true, listener: onDockScroll }
          )}
          contentContainerStyle={{
            paddingTop: topBarOffset + 54,
            paddingBottom: miniPlayerBottomGap + 32,
            paddingHorizontal: isLandscape ? Math.max(insets.horizontalEdge - 16, 0) : 0,
          }}
        >
          {/* ── Apple Music Clean Profile Hero Stage ── */}
          <View style={styles.profileHero}>
            <View
              style={[
                styles.avatarFrame,
                {
                  width: avatarSize,
                  height: avatarSize,
                  borderRadius: avatarSize / 2,
                  backgroundColor: ui.surface,
                  borderColor: ui.border,
                },
              ]}
            >
              {loading && !heroPortraitUri ? (
                <SkeletonBlock
                  isDark={isDark}
                  style={{ width: avatarSize, height: avatarSize, borderRadius: avatarSize / 2 }}
                />
              ) : heroPortraitUri ? (
                <Image
                  source={{ uri: heroPortraitUri }}
                  style={{ width: avatarSize, height: avatarSize, borderRadius: avatarSize / 2 }}
                  contentFit="cover"
                  priority="high"
                  allowDownscaling={true}
                  cachePolicy="memory-disk"
                  transition={160}
                />
              ) : (
                <View style={styles.avatarFallbackIcon}>
                  <Ionicons name="person" size={Math.round(avatarSize * 0.38)} color={ui.textMuted} />
                </View>
              )}
            </View>

            <View style={styles.nameCluster}>
              <View style={[styles.artistNameRow, { flexDirection: rowDirection }]}>
                <Text
                  style={[styles.heroArtistName, { color: ui.textPrimary, writingDirection }]}
                  numberOfLines={2}
                >
                  {data?.name || resolvedName}
                </Text>
                {isOfficialArtist && (
                  <Ionicons
                    name="checkmark-circle"
                    size={20}
                    color={ui.accent}
                    style={{ marginHorizontal: 6 }}
                  />
                )}
              </View>

              <View style={[styles.badgeRow, { flexDirection: rowDirection }]}>
                <View style={[styles.identityBadge, { backgroundColor: ui.badgeBg }]}>
                  <Text style={[styles.identityBadgeText, { color: ui.textSecondary }]}>
                    {badgeLabel}
                  </Text>
                </View>
                {Boolean(data?.subCount && data.subCount !== 'Official Artist Channel') && (
                  <Text style={[styles.subCountText, { color: ui.textMuted }]} numberOfLines={1}>
                    {data?.subCount}
                  </Text>
                )}
              </View>
            </View>

            {/* ── Clean Apple Music Action Pill Row: [ Play ] [ ☆ Follow ] [ i ] ── */}
            <View style={[styles.heroActionsRow, { flexDirection: rowDirection }]}>
              <TouchableOpacity
                activeOpacity={0.85}
                disabled={loading && previewTopSongs.length === 0}
                onPress={handlePlayArtistCatalog}
                style={[
                  styles.playPrimaryPill,
                  {
                    backgroundColor: ui.playBtnBg,
                    opacity: loading && previewTopSongs.length === 0 ? 0.45 : 1,
                    flexDirection: rowDirection,
                  },
                ]}
              >
                <Ionicons
                  name={isArtistCatalogPlaying ? 'pause' : 'play'}
                  size={18}
                  color={ui.playBtnFg}
                />
                <Text style={[styles.playPrimaryText, { color: ui.playBtnFg }]}>
                  {isArtistCatalogPlaying
                    ? isAr
                      ? 'إيقاف'
                      : 'Pause'
                    : isAr
                      ? 'تشغيل'
                      : 'Play'}
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                activeOpacity={0.8}
                onPress={handleToggleFollow}
                style={[
                  styles.actionSecondaryPill,
                  {
                    backgroundColor: isFollowing ? ui.accentSoft : ui.pillBg,
                    borderColor: isFollowing ? ui.accent : ui.pillBorder,
                    flexDirection: rowDirection,
                  },
                ]}
              >
                <Ionicons
                  name={isFollowing ? 'star' : 'star-outline'}
                  size={17}
                  color={isFollowing ? ui.accent : ui.textPrimary}
                />
                <Text
                  style={[
                    styles.actionSecondaryText,
                    { color: isFollowing ? ui.accent : ui.textPrimary },
                  ]}
                >
                  {isFollowing ? (isAr ? 'متابَع' : 'Following') : isAr ? 'متابعة' : 'Follow'}
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                activeOpacity={0.8}
                onPress={() => {
                  Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                  setInfoModalVisible(true);
                }}
                style={[
                  styles.actionIconCircle,
                  { backgroundColor: ui.pillBg, borderColor: ui.pillBorder },
                ]}
              >
                <Ionicons name="information" size={19} color={ui.textPrimary} />
              </TouchableOpacity>
            </View>
          </View>

          {/* ── Structured Loading Skeleton (Shown cleanly on slow/initial network load) ── */}
          {loading && !data ? (
            <View style={styles.skeletonWrapper}>
              {/* Top Songs Skeleton */}
              <View style={styles.sectionBlock}>
                <View style={[styles.sectionHeaderBtn, { flexDirection: rowDirection }]}>
                  <SkeletonBlock isDark={isDark} style={{ width: 132, height: 22, borderRadius: 6 }} />
                </View>
                <View style={{ paddingHorizontal: 18, gap: 14 }}>
                  {[1, 2, 3, 4, 5].map((k) => (
                    <View
                      key={`sk-song-${k}`}
                      style={{ flexDirection: rowDirection, alignItems: 'center', gap: 12 }}
                    >
                      <SkeletonBlock isDark={isDark} style={{ width: 50, height: 50, borderRadius: 8 }} />
                      <View style={{ flex: 1, gap: 7, alignItems: isAr ? 'flex-end' : 'flex-start' }}>
                        <SkeletonBlock isDark={isDark} style={{ width: '66%', height: 15, borderRadius: 4 }} />
                        <SkeletonBlock isDark={isDark} style={{ width: '40%', height: 12, borderRadius: 4 }} />
                      </View>
                    </View>
                  ))}
                </View>
              </View>

              {/* Essential Albums Skeleton */}
              <View style={styles.sectionBlock}>
                <View style={[styles.sectionHeaderBtn, { flexDirection: rowDirection }]}>
                  <SkeletonBlock isDark={isDark} style={{ width: 158, height: 22, borderRadius: 6 }} />
                </View>
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={styles.carouselContent}
                >
                  {[1, 2].map((k) => (
                    <View key={`sk-ess-${k}`} style={{ width: 168 }}>
                      <SkeletonBlock
                        isDark={isDark}
                        style={{ width: 168, height: 168, borderRadius: 14, marginBottom: 8 }}
                      />
                      <SkeletonBlock
                        isDark={isDark}
                        style={{ width: '74%', height: 14, borderRadius: 4, marginBottom: 5 }}
                      />
                      <SkeletonBlock isDark={isDark} style={{ width: '38%', height: 12, borderRadius: 4 }} />
                    </View>
                  ))}
                </ScrollView>
              </View>

              {/* Albums Skeleton */}
              <View style={styles.sectionBlock}>
                <View style={[styles.sectionHeaderBtn, { flexDirection: rowDirection }]}>
                  <SkeletonBlock isDark={isDark} style={{ width: 108, height: 22, borderRadius: 6 }} />
                </View>
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={styles.carouselContent}
                >
                  {[1, 2, 3].map((k) => (
                    <View key={`sk-alb-${k}`} style={{ width: 150 }}>
                      <SkeletonBlock
                        isDark={isDark}
                        style={{ width: 150, height: 150, borderRadius: 14, marginBottom: 8 }}
                      />
                      <SkeletonBlock
                        isDark={isDark}
                        style={{ width: '70%', height: 14, borderRadius: 4, marginBottom: 5 }}
                      />
                      <SkeletonBlock isDark={isDark} style={{ width: '36%', height: 12, borderRadius: 4 }} />
                    </View>
                  ))}
                </ScrollView>
              </View>
            </View>
          ) : loadFailed && previewTopSongs.length === 0 && allAlbums.length === 0 ? (
            /* ── Clean Offline / Slow-Connection Retry State ── */
            <View style={[styles.errorCard, { backgroundColor: ui.surface, borderColor: ui.border }]}>
              <Ionicons
                name={isOnline ? 'cloud-offline-outline' : 'wifi-outline'}
                size={34}
                color={ui.textMuted}
              />
              <Text style={[styles.errorTitle, { color: ui.textPrimary, writingDirection }]}>
                {isOnline
                  ? isAr
                    ? 'تعذر تحميل ملف الفنان حالياً'
                    : 'Could not load artist profile'
                  : isAr
                    ? 'لا يوجد اتصال بالإنترنت'
                    : 'You are offline'}
              </Text>
              <Text style={[styles.errorSub, { color: ui.textSecondary, writingDirection }]}>
                {isAr
                  ? 'تحقق من الشبكة واضغط لإعادة المحاولة بسرعة.'
                  : 'Check your connection and tap to retry.'}
              </Text>
              <TouchableOpacity
                activeOpacity={0.82}
                onPress={() => loadArtistProfile(true)}
                style={[styles.retryBtn, { backgroundColor: ui.accent }]}
              >
                <Text style={styles.retryBtnText}>{isAr ? 'إعادة المحاولة' : 'Try Again'}</Text>
              </TouchableOpacity>
            </View>
          ) : (
            <View style={styles.bodySurface}>
              {/* ── Section 1: Top Songs > ── */}
              {previewTopSongs.length > 0 && (
                <View style={styles.sectionBlock}>
                  <TouchableOpacity
                    style={[styles.sectionHeaderBtn, { flexDirection: rowDirection }]}
                    activeOpacity={0.75}
                    onPress={() => {
                      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                      setTopSongsModalVisible(true);
                    }}
                  >
                    <Text style={[styles.sectionTitle, { color: ui.textPrimary, writingDirection }]}>
                      {isAr ? 'أشهر الأغاني' : 'Top Songs'}
                    </Text>
                    <Ionicons
                      name={isAr ? 'chevron-back' : 'chevron-forward'}
                      size={19}
                      color={ui.textMuted}
                      style={{ marginTop: 2 }}
                    />
                  </TouchableOpacity>

                  <View>
                    {previewTopSongs.map((t, idx) =>
                      renderTopSongRow(t, idx, idx < previewTopSongs.length - 1)
                    )}
                  </View>
                </View>
              )}

              {/* ── Section 2: Essential Albums ── */}
              {essentialAlbums.length > 0 && (
                <View style={styles.sectionBlock}>
                  <View style={[styles.sectionHeaderBtn, { flexDirection: rowDirection }]}>
                    <Text style={[styles.sectionTitle, { color: ui.textPrimary, writingDirection }]}>
                      {isAr ? 'الألبومات الأساسية' : 'Essential Albums'}
                    </Text>
                  </View>

                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    contentContainerStyle={styles.carouselContent}
                  >
                    {essentialAlbums.map((alb, idx) => (
                      <TouchableOpacity
                        key={`ess-${alb.id || idx}`}
                        style={styles.essentialCard}
                        activeOpacity={0.85}
                        onPress={() => openAlbumDetails(alb)}
                      >
                        <CachedArtwork
                          source={getUniversalStudioArtworkSource(
                            alb.cover || heroPortraitUri,
                            alb.title,
                            data?.name || resolvedName,
                            undefined,
                            { targetSize: 360 }
                          )}
                          uri={alb.cover || heroPortraitUri}
                          title={alb.title}
                          artist={data?.name || resolvedName}
                          mediaType="album"
                          recyclingKey={`artist-ess-${alb.id || idx}`}
                          style={styles.essentialCover}
                          borderRadius={14}
                          isDark={isDark}
                          allowDownscaling={true}
                          fallbackIcon="albums-outline"
                        />
                        <Text
                          style={[
                            styles.carouselTitle,
                            { color: ui.textPrimary, textAlign, writingDirection },
                          ]}
                          numberOfLines={1}
                        >
                          {alb.title}
                        </Text>
                        <Text
                          style={[
                            styles.carouselYear,
                            { color: ui.textSecondary, textAlign, writingDirection },
                          ]}
                          numberOfLines={1}
                        >
                          {alb.year}
                        </Text>
                      </TouchableOpacity>
                    ))}
                  </ScrollView>
                </View>
              )}

              {/* ── Section 3: Albums > ── */}
              {allAlbums.length > 0 && (
                <View style={styles.sectionBlock}>
                  <TouchableOpacity
                    style={[styles.sectionHeaderBtn, { flexDirection: rowDirection }]}
                    activeOpacity={0.75}
                    onPress={() => {
                      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                      setAlbumsModalVisible(true);
                    }}
                  >
                    <Text style={[styles.sectionTitle, { color: ui.textPrimary, writingDirection }]}>
                      {isAr ? 'الألبومات' : 'Albums'}
                    </Text>
                    <Ionicons
                      name={isAr ? 'chevron-back' : 'chevron-forward'}
                      size={19}
                      color={ui.textMuted}
                      style={{ marginTop: 2 }}
                    />
                  </TouchableOpacity>

                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    contentContainerStyle={styles.carouselContent}
                  >
                    {allAlbums.map((alb, idx) => (
                      <TouchableOpacity
                        key={`alb-${alb.id || idx}`}
                        style={styles.albumCarouselCard}
                        activeOpacity={0.85}
                        onPress={() => openAlbumDetails(alb)}
                      >
                        <CachedArtwork
                          source={getUniversalStudioArtworkSource(
                            alb.cover || heroPortraitUri,
                            alb.title,
                            data?.name || resolvedName,
                            undefined,
                            { targetSize: 320 }
                          )}
                          uri={alb.cover || heroPortraitUri}
                          title={alb.title}
                          artist={data?.name || resolvedName}
                          mediaType="album"
                          recyclingKey={`artist-alb-${alb.id || idx}`}
                          style={styles.albumCarouselCover}
                          borderRadius={14}
                          isDark={isDark}
                          allowDownscaling={true}
                          fallbackIcon="albums-outline"
                        />
                        <Text
                          style={[
                            styles.carouselTitle,
                            { color: ui.textPrimary, textAlign, writingDirection },
                          ]}
                          numberOfLines={1}
                        >
                          {alb.title}
                        </Text>
                        <Text
                          style={[
                            styles.carouselYear,
                            { color: ui.textSecondary, textAlign, writingDirection },
                          ]}
                          numberOfLines={1}
                        >
                          {alb.year}
                        </Text>
                      </TouchableOpacity>
                    ))}
                  </ScrollView>
                </View>
              )}
            </View>
          )}
        </Animated.ScrollView>
      </RotationMotionContainer>

      {/* ── Clean Sticky Header on Scroll Up (Zero BlurView overdraw) ── */}
      <Animated.View
        pointerEvents="none"
        style={[
          styles.stickyHeader,
          {
            paddingTop: insets.top,
            height: insets.top + 52,
            opacity: stickyHeaderOpacity,
            backgroundColor: ui.stickyHeaderBg,
            borderBottomColor: ui.hairline,
          },
        ]}
      >
        <Text
          style={[
            styles.stickyHeaderTitle,
            { color: ui.textPrimary, maxWidth: Math.max(160, width - 170) },
          ]}
          numberOfLines={1}
        >
          {data?.name || resolvedName}
        </Text>
      </Animated.View>

      {/* ── Clean Adaptive Floating Top Navigation Bar ── */}
      <View
        style={[
          styles.floatingTopBar,
          {
            top: topBarOffset,
            left: isLandscape ? Math.max(insets.horizontalEdge, 18) : 16,
            right: isLandscape ? Math.max(insets.horizontalEdge, 18) : 16,
            flexDirection: rowDirection,
          },
        ]}
        pointerEvents="box-none"
      >
        <TouchableOpacity
          activeOpacity={0.78}
          onPress={() => {
            Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
            navigation.goBack();
          }}
          style={[
            styles.navCircleBtn,
            { backgroundColor: ui.pillBg, borderColor: ui.pillBorder },
          ]}
        >
          <Ionicons
            name={isAr ? 'chevron-forward' : 'chevron-back'}
            size={21}
            color={ui.textPrimary}
          />
        </TouchableOpacity>

        <View
          style={[
            styles.navRightPill,
            {
              backgroundColor: ui.pillBg,
              borderColor: ui.pillBorder,
              flexDirection: rowDirection,
            },
          ]}
        >
          <TouchableOpacity
            activeOpacity={0.75}
            onPress={handleShareArtist}
            style={styles.navPillIconBtn}
          >
            <Ionicons name="share-outline" size={19} color={ui.textPrimary} />
          </TouchableOpacity>
          <TouchableOpacity
            activeOpacity={0.75}
            onPress={() => {
              Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
              setInfoModalVisible(true);
            }}
            style={styles.navPillIconBtn}
          >
            <Ionicons name="ellipsis-horizontal" size={19} color={ui.textPrimary} />
          </TouchableOpacity>
        </View>
      </View>

      {/* ── MODAL 1: Full Top Songs List with Pagination ── */}
      <Modal
        visible={topSongsModalVisible}
        animationType="slide"
        presentationStyle="pageSheet"
        supportedOrientations={['portrait', 'landscape', 'landscape-left', 'landscape-right']}
        onRequestClose={() => setTopSongsModalVisible(false)}
      >
        <View
          style={[
            styles.modalContainer,
            {
              backgroundColor: ui.bg,
              paddingTop: Math.max(insets.top, 16),
              paddingHorizontal: isLandscape ? Math.max(insets.horizontalEdge - 16, 0) : 0,
            },
          ]}
        >
          <View
            style={[
              styles.modalHeader,
              { borderBottomColor: ui.hairline, flexDirection: rowDirection },
            ]}
          >
            <TouchableOpacity
              activeOpacity={0.75}
              onPress={() => setTopSongsModalVisible(false)}
              style={[
                styles.navCircleBtn,
                { backgroundColor: ui.pillBg, borderColor: ui.pillBorder },
              ]}
            >
              <Ionicons
                name={isAr ? 'chevron-forward' : 'chevron-back'}
                size={21}
                color={ui.textPrimary}
              />
            </TouchableOpacity>
            <Text style={[styles.modalTitle, { color: ui.textPrimary }]}>
              {isAr ? 'أشهر الأغاني' : 'Top Songs'}
            </Text>
            <View style={{ width: 38 }} />
          </View>

          <FlatList
            data={data?.topTracks || []}
            keyExtractor={(item, idx) => `modal-song-${item.videoId || idx}-${idx}`}
            initialNumToRender={12}
            maxToRenderPerBatch={8}
            windowSize={5}
            removeClippedSubviews={true}
            renderItem={({ item, index }) =>
              renderTopSongRow(item, index, index < (data?.topTracks?.length || 0) - 1)
            }
            contentContainerStyle={{ paddingBottom: insets.bottom + 36, paddingTop: 6 }}
            ListFooterComponent={
              <View style={styles.showMoreWrapper}>
                <TouchableOpacity
                  activeOpacity={0.8}
                  disabled={loadingMoreTracks}
                  onPress={handleShowMoreTracks}
                  style={[
                    styles.showMorePill,
                    { backgroundColor: ui.pillBg, borderColor: ui.pillBorder },
                  ]}
                >
                  {loadingMoreTracks ? (
                    <ActivityIndicator size="small" color={ui.textPrimary} />
                  ) : (
                    <Text style={[styles.showMoreText, { color: ui.textPrimary }]}>
                      {isAr ? 'عرض المزيد' : 'Show more'}
                    </Text>
                  )}
                </TouchableOpacity>
              </View>
            }
          />
        </View>
      </Modal>

      {/* ── MODAL 2: Full Albums Grid ── */}
      <Modal
        visible={albumsModalVisible}
        animationType="slide"
        presentationStyle="pageSheet"
        supportedOrientations={['portrait', 'landscape', 'landscape-left', 'landscape-right']}
        onRequestClose={() => setAlbumsModalVisible(false)}
      >
        <View
          style={[
            styles.modalContainer,
            {
              backgroundColor: ui.bg,
              paddingTop: Math.max(insets.top, 16),
            },
          ]}
        >
          <View
            style={[
              styles.modalHeader,
              { borderBottomColor: ui.hairline, flexDirection: rowDirection },
            ]}
          >
            <TouchableOpacity
              activeOpacity={0.75}
              onPress={() => setAlbumsModalVisible(false)}
              style={[
                styles.navCircleBtn,
                { backgroundColor: ui.pillBg, borderColor: ui.pillBorder },
              ]}
            >
              <Ionicons
                name={isAr ? 'chevron-forward' : 'chevron-back'}
                size={21}
                color={ui.textPrimary}
              />
            </TouchableOpacity>
            <Text style={[styles.modalTitle, { color: ui.textPrimary }]}>
              {isAr ? 'الألبومات' : 'Albums'}
            </Text>
            <View style={{ width: 38 }} />
          </View>

          <FlatList
            key={`artist-albums-${albumGridCols}`}
            data={allAlbums}
            numColumns={albumGridCols}
            initialNumToRender={10}
            maxToRenderPerBatch={8}
            windowSize={5}
            removeClippedSubviews={true}
            keyExtractor={(item, idx) => `modal-alb-${item.id || idx}-${idx}`}
            columnWrapperStyle={{
              justifyContent: 'flex-start',
              gap: 14,
              paddingHorizontal: modalHorizEdge,
            }}
            contentContainerStyle={{ paddingBottom: insets.bottom + 36, paddingTop: 10, gap: 18 }}
            renderItem={({ item }) => (
              <TouchableOpacity
                style={{ width: albumGridWidth }}
                activeOpacity={0.85}
                onPress={() => {
                  setAlbumsModalVisible(false);
                  openAlbumDetails(item);
                }}
              >
                <CachedArtwork
                  source={getUniversalStudioArtworkSource(
                    item.cover || heroPortraitUri,
                    item.title,
                    data?.name || resolvedName,
                    undefined,
                    { targetSize: 320 }
                  )}
                  uri={item.cover || heroPortraitUri}
                  title={item.title}
                  artist={data?.name || resolvedName}
                  mediaType="album"
                  recyclingKey={`modal-alb-${item.id}`}
                  style={{
                    width: albumGridWidth,
                    height: albumGridWidth,
                    marginBottom: 8,
                  }}
                  borderRadius={14}
                  isDark={isDark}
                  allowDownscaling={true}
                  fallbackIcon="albums-outline"
                />
                <Text
                  style={[styles.carouselTitle, { color: ui.textPrimary, textAlign, writingDirection }]}
                  numberOfLines={1}
                >
                  {item.title}
                </Text>
                <Text
                  style={[styles.carouselYear, { color: ui.textSecondary, textAlign, writingDirection }]}
                  numberOfLines={1}
                >
                  {item.year}
                </Text>
              </TouchableOpacity>
            )}
          />
        </View>
      </Modal>

      {/* ── MODAL 3: Artist / Channel Info Sheet ── */}
      <Modal
        visible={infoModalVisible}
        animationType="fade"
        transparent
        supportedOrientations={['portrait', 'landscape', 'landscape-left', 'landscape-right']}
        onRequestClose={() => setInfoModalVisible(false)}
      >
        <TouchableOpacity
          style={styles.infoBackdrop}
          activeOpacity={1}
          onPress={() => setInfoModalVisible(false)}
        >
          <View
            style={[
              styles.infoCard,
              {
                backgroundColor: ui.surfaceElevated,
                borderColor: ui.border,
              },
            ]}
          >
            <View style={{ flexDirection: rowDirection, alignItems: 'center', gap: 14, marginBottom: 14 }}>
              {heroPortraitUri ? (
                <Image
                  source={{ uri: heroPortraitUri }}
                  style={{ width: 58, height: 58, borderRadius: 29 }}
                  contentFit="cover"
                  allowDownscaling={true}
                  cachePolicy="memory-disk"
                />
              ) : (
                <View
                  style={{
                    width: 58,
                    height: 58,
                    borderRadius: 29,
                    backgroundColor: ui.surface,
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <Ionicons name="person" size={24} color={ui.textMuted} />
                </View>
              )}
              <View style={{ flex: 1 }}>
                <View style={{ flexDirection: rowDirection, alignItems: 'center', gap: 6 }}>
                  <Text
                    style={[styles.infoName, { color: ui.textPrimary, textAlign, writingDirection }]}
                    numberOfLines={1}
                  >
                    {data?.name || resolvedName}
                  </Text>
                  {isOfficialArtist && (
                    <Ionicons name="checkmark-circle" size={16} color={ui.accent} />
                  )}
                </View>
                <Text style={{ color: ui.textSecondary, fontSize: 13, marginTop: 2, textAlign }}>
                  {badgeLabel}
                </Text>
              </View>
            </View>

            <View style={[styles.infoStatsRow, { borderTopColor: ui.hairline, flexDirection: rowDirection }]}>
              <Text style={{ color: ui.textSecondary, fontSize: 13 }}>
                {data?.subCount || badgeLabel}
              </Text>
              {data?.handle ? (
                <Text style={{ color: ui.textMuted, fontSize: 13 }}>{data.handle}</Text>
              ) : null}
            </View>

            <View style={[styles.infoStatsRow, { borderTopColor: ui.hairline, flexDirection: rowDirection }]}>
              <Text style={{ color: ui.textPrimary, fontSize: 13, fontWeight: '600' }}>
                {isAr
                  ? `${data?.topTracks?.length || 0} أغنية • ${allAlbums.length} ألبوم`
                  : `${data?.topTracks?.length || 0} Songs · ${allAlbums.length} Albums`}
              </Text>
            </View>

            <TouchableOpacity
              style={[styles.infoCloseBtn, { backgroundColor: ui.accent }]}
              activeOpacity={0.82}
              onPress={() => setInfoModalVisible(false)}
            >
              <Text style={styles.infoCloseBtnText}>{isAr ? 'إغلاق' : 'Done'}</Text>
            </TouchableOpacity>
          </View>
        </TouchableOpacity>
      </Modal>
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  topWashGradient: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: 360,
  },
  profileHero: {
    alignItems: 'center',
    paddingHorizontal: 22,
    paddingBottom: 24,
  },
  avatarFrame: {
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 16,
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.16,
    shadowRadius: 18,
    elevation: 6,
  },
  avatarFallbackIcon: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  nameCluster: {
    alignItems: 'center',
    marginBottom: 18,
  },
  artistNameRow: {
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 6,
  },
  heroArtistName: {
    fontSize: 28,
    fontWeight: '800',
    textAlign: 'center',
    letterSpacing: -0.45,
  },
  badgeRow: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  identityBadge: {
    paddingHorizontal: 10,
    paddingVertical: 3.5,
    borderRadius: 12,
  },
  identityBadgeText: {
    fontSize: 11.5,
    fontWeight: '600',
  },
  subCountText: {
    fontSize: 12.5,
    fontWeight: '500',
  },
  heroActionsRow: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
  playPrimaryPill: {
    height: 44,
    paddingHorizontal: 24,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
  },
  playPrimaryText: {
    fontSize: 15,
    fontWeight: '700',
  },
  actionSecondaryPill: {
    height: 44,
    paddingHorizontal: 18,
    borderRadius: 22,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  actionSecondaryText: {
    fontSize: 14,
    fontWeight: '600',
  },
  actionIconCircle: {
    width: 44,
    height: 44,
    borderRadius: 22,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  skeletonWrapper: {
    paddingTop: 4,
  },
  bodySurface: {
    paddingTop: 4,
  },
  sectionBlock: {
    marginBottom: 24,
  },
  sectionHeaderBtn: {
    paddingHorizontal: 18,
    marginBottom: 12,
    alignItems: 'center',
    gap: 4,
  },
  sectionTitle: {
    fontSize: 20,
    fontWeight: '800',
    letterSpacing: -0.3,
  },
  songRow: {
    paddingHorizontal: 18,
    paddingVertical: 8,
    alignItems: 'center',
    gap: 12,
  },
  songCover: {
    width: 50,
    height: 50,
  },
  songInfo: {
    flex: 1,
  },
  songTitle: {
    fontSize: 15.5,
    fontWeight: '600',
    marginBottom: 2,
  },
  songSubtitle: {
    fontSize: 12.5,
    fontWeight: '400',
  },
  songMoreBtn: {
    padding: 6,
  },
  songDivider: {
    height: StyleSheet.hairlineWidth,
  },
  carouselContent: {
    paddingHorizontal: 18,
    gap: 14,
  },
  essentialCard: {
    width: 168,
  },
  essentialCover: {
    width: 168,
    height: 168,
    marginBottom: 8,
  },
  albumCarouselCard: {
    width: 150,
  },
  albumCarouselCover: {
    width: 150,
    height: 150,
    marginBottom: 8,
  },
  carouselTitle: {
    fontSize: 14,
    fontWeight: '600',
    marginBottom: 2,
  },
  carouselYear: {
    fontSize: 12.5,
    fontWeight: '400',
  },
  errorCard: {
    marginHorizontal: 20,
    marginTop: 12,
    paddingVertical: 28,
    paddingHorizontal: 20,
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    gap: 8,
  },
  errorTitle: {
    fontSize: 16,
    fontWeight: '700',
    textAlign: 'center',
  },
  errorSub: {
    fontSize: 13.5,
    textAlign: 'center',
    marginBottom: 6,
  },
  retryBtn: {
    paddingHorizontal: 22,
    paddingVertical: 10,
    borderRadius: 20,
  },
  retryBtnText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '700',
  },
  stickyHeader: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: 40,
    justifyContent: 'center',
    alignItems: 'center',
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  stickyHeaderTitle: {
    fontSize: 16.5,
    fontWeight: '700',
  },
  floatingTopBar: {
    position: 'absolute',
    zIndex: 50,
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  navCircleBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    borderWidth: StyleSheet.hairlineWidth,
    justifyContent: 'center',
    alignItems: 'center',
  },
  navRightPill: {
    height: 38,
    paddingHorizontal: 5,
    borderRadius: 19,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    gap: 2,
  },
  navPillIconBtn: {
    width: 32,
    height: 32,
    justifyContent: 'center',
    alignItems: 'center',
  },
  modalContainer: {
    flex: 1,
  },
  modalHeader: {
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingBottom: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  modalTitle: {
    fontSize: 17,
    fontWeight: '700',
  },
  showMoreWrapper: {
    alignItems: 'center',
    marginTop: 18,
    marginBottom: 10,
  },
  showMorePill: {
    paddingHorizontal: 26,
    paddingVertical: 11,
    borderRadius: 22,
    borderWidth: StyleSheet.hairlineWidth,
  },
  showMoreText: {
    fontSize: 14,
    fontWeight: '700',
  },
  infoBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.52)',
    justifyContent: 'center',
    paddingHorizontal: 24,
  },
  infoCard: {
    padding: 20,
    borderRadius: 22,
    borderWidth: StyleSheet.hairlineWidth,
  },
  infoName: {
    fontSize: 18,
    fontWeight: '800',
  },
  infoStatsRow: {
    justifyContent: 'space-between',
    paddingVertical: 9,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  infoCloseBtn: {
    marginTop: 14,
    paddingVertical: 11,
    borderRadius: 14,
    alignItems: 'center',
  },
  infoCloseBtnText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '700',
  },
});

export default ArtistDetailsScreen;

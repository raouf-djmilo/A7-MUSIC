import React, { useEffect, useState, useMemo, useRef, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ActivityIndicator,
  Animated,
  ScrollView,
  Share,
  Modal,
  Platform,
  Pressable,
} from 'react-native';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { BlurView } from 'expo-blur';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { useTheme } from '../theme/ThemeContext';
import { useAudioStore, Track } from '../store/useAudioStore';
import { useLanguageStore } from '../store/useLanguageStore';
import { fetchPlaylistOrAlbumDetails, PlaylistAlbumDetails } from '../services/youtubeMusicService';
import { getTrackAtmosphericTint } from '../services/atmosphericColorEngine';
import {
  getUniversalStudioArtworkSource,
  getUniversalStudioArtwork,
  STUDIO_IMAGE_PROPS,
} from '../utils/artworkHelper';
import { CachedArtwork } from '../features/music/components/CachedArtwork';
import { LiquidGlassSurface } from '../components/LiquidGlassSurface';
import { RotationMotionContainer } from '../components/RotationMotionContainer';
import { useDynamicOrientationMotion } from '../hooks/useDynamicOrientationMotion';
import { useMiniPlayerBottomGap } from '../hooks/useMiniPlayerBottomGap';
import { useDockScrollTracker } from '../utils/scrollDockTracker';
import {
  downloadService,
  useDownloadStore,
  type DownloadMediaMode,
} from '../services/downloadService';
import { DownloadOptionsModal } from '../features/downloads/components/DownloadOptionsModal';
import { useNetworkStore } from '../services/networkService';
import { ToastManager } from '../components/InAppToast';
import { CircularDownloadProgress } from '../components/CircularDownloadProgress';
import { MixEditorialCover } from '../features/home/components/MixEditorialCover';
import type { HomeMixCollection, MixCoverSpec } from '../services/recommendation/types';

type CollectionKind = 'album' | 'single' | 'ep' | 'playlist' | 'mix';

function resolveCollectionType(
  rawType?: string,
  title?: string
): CollectionKind {
  const normalizedType = (rawType || '').toLowerCase().trim();
  const normalizedTitle = (title || '').toLowerCase().trim();

  if (normalizedType === 'mix' || /\b(mix|ميكس|radio)\b/i.test(normalizedTitle)) {
    return 'mix';
  }
  if (normalizedType === 'ep' || /\bep\b/i.test(normalizedTitle)) {
    return 'ep';
  }
  if (normalizedType === 'single' || /-\s*single\b/i.test(normalizedTitle)) {
    return 'single';
  }
  if (normalizedType === 'playlist') {
    return 'playlist';
  }
  return 'album';
}

function isRemoteFetchableListId(listId?: string): boolean {
  if (!listId) return false;
  const clean = listId.trim();
  if (!clean) return false;
  const syntheticPrefixes = ['alb-', 'artist-', 'sng-', 'djk-', 'kh-', 'mix-', 'dna-mix-', 'radio-', 'local-'];
  if (syntheticPrefixes.some((p) => clean.startsWith(p))) return false;
  return (
    clean.startsWith('MPREb_') ||
    clean.startsWith('OLAK5uy_') ||
    clean.startsWith('VL') ||
    clean.startsWith('PL') ||
    clean.startsWith('RD')
  );
}

function buildCanonicalCollectionId(
  rawId: string | undefined,
  type: CollectionKind,
  title: string,
  artist: string
): string {
  const cleanId = (rawId || '').trim();
  if (cleanId) return cleanId;
  const norm = `${title}::${artist}`
    .toLowerCase()
    .replace(/[^a-z0-9\u0600-\u06ff]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 64);
  return `local-${type}-${norm || 'collection'}`;
}

export const AlbumDetailsScreen = ({ route, navigation }: any) => {
  const { width, height, isLandscape, safeInsets: insets } = useDynamicOrientationMotion();
  const { isDark } = useTheme();
  const miniPlayerBottomGap = useMiniPlayerBottomGap();
  const { onScroll: onDockScroll } = useDockScrollTracker();
  const language = useLanguageStore((s) => s.language);
  const isAr = language === 'ar';

  const heroCoverSize = isLandscape
    ? Math.min(186, Math.round(height * 0.46))
    : Math.min(252, Math.round(width * 0.62));
  const landscapeLeftPaneWidth = Math.min(300, Math.round(width * 0.37));
  const floatingTopPad = isLandscape ? Math.max(insets.top, 8) : insets.top + 8;
  const floatingHorizPad = isLandscape ? Math.max(insets.horizontalEdge, 20) : 16;

  const rowDirection = isAr ? 'row-reverse' : 'row';
  const textAlign = isAr ? 'right' : 'left';
  const writingDirection = isAr ? 'rtl' : 'ltr';

  const {
    listId,
    playlistId,
    albumId,
    id,
    album,
    albumTitle,
    artistName,
    cover,
    coverSpec: paramCoverSpec,
    mixKind: paramMixKind,
    mixArtistName: paramMixArtistName,
    type: paramType,
    tracks: paramTracks,
  } = route.params || {};

  const displayCoverSpec: MixCoverSpec | undefined = paramCoverSpec || album?.coverSpec;
  const resolvedMixKind: HomeMixCollection['kind'] | undefined =
    paramMixKind || album?.mixKind;
  const resolvedMixArtist: string | undefined =
    paramMixArtistName || album?.mixArtistName || displayCoverSpec?.artistName;

  const rawListId: string | undefined = listId || playlistId || albumId || id || album?.id;
  const initialTitle: string = albumTitle || album?.title || (isAr ? 'ألبوم' : 'Album');
  const initialArtist: string = artistName || album?.artist || (isAr ? 'فنان' : 'Artist');
  const initialTracks: Track[] = useMemo(() => {
    if (Array.isArray(album?.tracks) && album.tracks.length > 0) return album.tracks;
    if (Array.isArray(paramTracks) && paramTracks.length > 0) return paramTracks;
    return [];
  }, [album?.tracks, paramTracks]);
  const initialCover: string =
    cover || album?.thumbnail || initialTracks[0]?.thumbnail || '';
  const initialCollectionType = resolveCollectionType(paramType || album?.type, initialTitle);

  const currentTrack = useAudioStore((s) => s.currentTrack);
  const isPlaying = useAudioStore((s) => s.isPlaying);
  const likedTrackIds = useAudioStore((s) => s.likedTrackIds);
  const savedCollections = useAudioStore((s) => s.savedCollections);
  const playAlbumContext = useAudioStore((s) => s.playAlbumContext);
  const togglePlay = useAudioStore((s) => s.togglePlay);
  const toggleLike = useAudioStore((s) => s.toggleLike);
  const toggleSaveCollection = useAudioStore((s) => s.toggleSaveCollection);
  const downloadedTracks = useDownloadStore((s) => s.downloadedTracks);
  const activeDownloads = useDownloadStore((s) => s.activeDownloads);

  const [details, setDetails] = useState<PlaylistAlbumDetails | null>(
    initialTracks.length > 0
      ? {
          id: rawListId || '',
          title: initialTitle,
          artist: initialArtist,
          cover: initialCover,
          year: album?.year,
          trackCount: initialTracks.length,
          totalDurationMs: initialTracks.reduce((acc, t) => acc + (t.duration || 0), 0),
          type:
            initialCollectionType === 'mix' || initialCollectionType === 'playlist'
              ? 'playlist'
              : initialCollectionType === 'single' || initialCollectionType === 'ep'
              ? 'single'
              : 'album',
          tracks: initialTracks,
        }
      : null
  );
  const [loading, setLoading] = useState(initialTracks.length === 0);
  const [actionSheetOpen, setActionSheetOpen] = useState(false);
  const [selectedTrackMenu, setSelectedTrackMenu] = useState<Track | null>(null);
  const [downloadModalTrack, setDownloadModalTrack] = useState<Track | null>(null);
  const [saveToast, setSaveToast] = useState<string | null>(null);

  const scrollY = useRef(new Animated.Value(0)).current;
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  useEffect(() => {
    let mounted = true;
    const shouldFetchRemote =
      isRemoteFetchableListId(rawListId) && initialTracks.length === 0;

    if (!shouldFetchRemote) {
      setLoading(false);
      return;
    }

    const load = async () => {
      setLoading(true);
      try {
        const res = await fetchPlaylistOrAlbumDetails(
          rawListId || '',
          initialTitle,
          initialArtist,
          initialCover,
          initialCollectionType === 'mix' || initialCollectionType === 'playlist'
            ? 'playlist'
            : initialCollectionType === 'single' || initialCollectionType === 'ep'
            ? 'single'
            : 'album'
        );
        if (mounted) {
          setDetails(res);
        }
      } catch (err) {
        console.warn('[AlbumDetailsScreen] Error fetching details:', err);
      } finally {
        if (mounted) setLoading(false);
      }
    };

    load();
    return () => {
      mounted = false;
    };
  }, [rawListId, initialTitle, initialArtist, initialCover, initialCollectionType, initialTracks.length]);

  const tracks = useMemo(() => {
    const rawList =
      details?.tracks && details.tracks.length > 0 ? details.tracks : initialTracks;
    const seen = new Set<string>();
    return rawList.filter((tr) => {
      if (!tr?.videoId || seen.has(tr.videoId)) return false;
      seen.add(tr.videoId);
      return true;
    });
  }, [details?.tracks, initialTracks]);

  const displayTitle = details?.title || initialTitle;
  const displayArtist = details?.artist || initialArtist;
  const collectionType = resolveCollectionType(
    paramType || album?.type || details?.type,
    displayTitle
  );
  const displayYear = details?.year || album?.year || '';
  const displayCoverRaw = details?.cover || initialCover || tracks[0]?.thumbnail || '';
  const heroArtSource = useMemo(
    () =>
      getUniversalStudioArtworkSource(
        displayCoverRaw,
        displayTitle,
        displayArtist,
        tracks[0]?.videoId
      ),
    [displayCoverRaw, displayTitle, displayArtist, tracks]
  );
  const studioCoverUri = useMemo(
    () =>
      getUniversalStudioArtwork(
        displayCoverRaw,
        displayTitle,
        displayArtist,
        tracks[0]?.videoId
      ),
    [displayCoverRaw, displayTitle, displayArtist, tracks]
  );

  const canonicalId = useMemo(
    () => buildCanonicalCollectionId(rawListId || details?.id, collectionType, displayTitle, displayArtist),
    [rawListId, details?.id, collectionType, displayTitle, displayArtist]
  );

  const isSavedInLibrary = useMemo(() => {
    const normTitle = displayTitle.toLowerCase().trim();
    const normArtist = displayArtist.toLowerCase().trim();
    return savedCollections.some(
      (sc) =>
        sc.id === canonicalId ||
        (sc.type === collectionType &&
          sc.title.toLowerCase().trim() === normTitle &&
          sc.artist.toLowerCase().trim() === normArtist)
    );
  }, [savedCollections, canonicalId, collectionType, displayTitle, displayArtist]);

  // Adaptive color backdrop derived from album identity + full-bleed cover blur with strict WCAG contrast scrims
  const atmosphericTint = useMemo(
    () =>
      getTrackAtmosphericTint(
        {
          videoId: canonicalId,
          title: displayTitle,
          artist: displayArtist,
          thumbnail: studioCoverUri,
          duration: 0,
        },
        isDark
      ),
    [canonicalId, displayTitle, displayArtist, studioCoverUri, isDark]
  );

  const uiColors = useMemo(
    () =>
      isDark
        ? {
            baseBg: '#0B0D12',
            scrimTop: 'rgba(10, 12, 16, 0.44)',
            scrimMid: 'rgba(10, 11, 15, 0.56)',
            scrimBottom: 'rgba(8, 10, 14, 0.74)',
            primaryText: '#FFFFFF',
            secondaryText: 'rgba(255, 255, 255, 0.78)',
            mutedText: 'rgba(255, 255, 255, 0.62)',
            divider: 'rgba(255, 255, 255, 0.14)',
            coverBorder: 'rgba(255, 255, 255, 0.16)',
            glassBtnBg: 'rgba(255, 255, 255, 0.14)',
            glassBtnBorder: 'rgba(255, 255, 255, 0.22)',
            playPillBg: '#FFFFFF',
            playPillText: '#111827',
            stickyBarBg: 'rgba(16, 18, 24, 0.52)',
            sheetBg: 'rgba(22, 25, 34, 0.94)',
            activeRowBg: 'rgba(255, 255, 255, 0.10)',
            savedAccentBg: 'rgba(255, 255, 255, 0.24)',
          }
        : {
            baseBg: '#F4F6FB',
            scrimTop: 'rgba(248, 250, 252, 0.62)',
            scrimMid: 'rgba(244, 246, 250, 0.68)',
            scrimBottom: 'rgba(241, 245, 249, 0.80)',
            primaryText: '#0F172A',
            secondaryText: 'rgba(15, 23, 42, 0.74)',
            mutedText: 'rgba(15, 23, 42, 0.58)',
            divider: 'rgba(15, 23, 42, 0.12)',
            coverBorder: 'rgba(15, 23, 42, 0.12)',
            glassBtnBg: 'rgba(15, 23, 42, 0.08)',
            glassBtnBorder: 'rgba(15, 23, 42, 0.14)',
            playPillBg: '#0F172A',
            playPillText: '#FFFFFF',
            stickyBarBg: 'rgba(248, 250, 252, 0.65)',
            sheetBg: 'rgba(255, 255, 255, 0.96)',
            activeRowBg: 'rgba(15, 23, 42, 0.06)',
            savedAccentBg: 'rgba(15, 23, 42, 0.14)',
          },
    [isDark]
  );

  const typeLabel = useMemo(() => {
    if (resolvedMixKind === 'artist_radio' || resolvedMixKind === 'genre_station') {
      return isAr ? 'محطة راديو' : 'Radio Station';
    }
    switch (collectionType) {
      case 'single':
        return isAr ? 'أغنية منفردة' : 'Single';
      case 'ep':
        return 'EP';
      case 'playlist':
        return isAr ? 'قائمة تشغيل' : 'Playlist';
      case 'mix':
        return isAr ? 'ميكس مخصّص لك' : 'Made For You';
      default:
        return isAr ? 'ألبوم' : 'Album';
    }
  }, [collectionType, resolvedMixKind, isAr]);

  const totalMinutes = useMemo(() => {
    const ms =
      details?.totalDurationMs && details.totalDurationMs > 0
        ? details.totalDurationMs
        : tracks.reduce((sum, t) => sum + (t.duration || 210000), 0);
    return Math.max(1, Math.round(ms / 60000));
  }, [details?.totalDurationMs, tracks]);

  const isCollectionCurrentlyActive = useMemo(
    () =>
      Boolean(
        currentTrack?.videoId &&
          tracks.some((tr) => tr.videoId === currentTrack.videoId)
      ),
    [currentTrack?.videoId, tracks]
  );

  const canOpenArtistProfile = useMemo(() => {
    if (resolvedMixArtist && !/^(various artists|artist|a7 music)$/i.test(resolvedMixArtist.trim())) {
      return true;
    }
    const clean = (displayArtist || '').trim();
    if (!clean) return false;
    if (/^\d+\s+(songs?|tracks?|أغنية|أغاني)$/i.test(clean)) return false;
    if (/^(various artists|artist|playlist|mixed for you|مختاراتك)$/i.test(clean)) return false;
    return collectionType === 'album' || collectionType === 'single' || collectionType === 'ep';
  }, [resolvedMixArtist, displayArtist, collectionType]);

  const triggerToast = useCallback((msg: string) => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setSaveToast(msg);
    toastTimerRef.current = setTimeout(() => setSaveToast(null), 2200);
  }, []);

  const handlePlayAll = useCallback(() => {
    if (tracks.length === 0) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    if (isCollectionCurrentlyActive) {
      togglePlay();
      return;
    }
    playAlbumContext(tracks, 0, displayTitle);
  }, [tracks, isCollectionCurrentlyActive, togglePlay, playAlbumContext, displayTitle]);

  const handleShufflePlay = useCallback(async () => {
    if (tracks.length === 0) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    const shuffled = [...tracks];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    await playAlbumContext(shuffled, 0, displayTitle);
    useAudioStore.setState({ isShuffle: true });
  }, [tracks, playAlbumContext, displayTitle]);

  const handleToggleLibrarySave = useCallback(async () => {
    const savedNow = await toggleSaveCollection({
      id: canonicalId,
      title: displayTitle,
      artist: displayArtist,
      cover: displayCoverSpec?.artistPortraitUri || studioCoverUri || displayCoverRaw,
      coverSpec: displayCoverSpec,
      mixKind: resolvedMixKind,
      year: displayYear || undefined,
      type: collectionType,
      tracks,
    });
    Haptics.notificationAsync(
      savedNow ? Haptics.NotificationFeedbackType.Success : Haptics.NotificationFeedbackType.Warning
    );
    triggerToast(
      savedNow
        ? isAr
          ? 'تمت الإضافة إلى مكتبتك'
          : 'Added to Your Library'
        : isAr
        ? 'تمت الإزالة من مكتبتك'
        : 'Removed from Your Library'
    );
  }, [
    toggleSaveCollection,
    canonicalId,
    displayTitle,
    displayArtist,
    displayCoverSpec,
    resolvedMixKind,
    studioCoverUri,
    displayCoverRaw,
    displayYear,
    collectionType,
    tracks,
    triggerToast,
    isAr,
  ]);

  const handleShare = useCallback(async () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    const urlPart = tracks[0]?.videoId
      ? `\nhttps://music.youtube.com/watch?v=${tracks[0].videoId}`
      : '';
    try {
      await Share.share({
        message: `${displayTitle} — ${displayArtist}${urlPart}`,
      });
    } catch {
      // Cancelled
    }
  }, [displayTitle, displayArtist, tracks]);

  const handleOpenArtist = useCallback(() => {
    if (!canOpenArtistProfile) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    navigation.navigate('ArtistDetail', {
      artistName: resolvedMixArtist || displayArtist,
      artistAvatar: displayCoverSpec?.artistPortraitUri || studioCoverUri,
    });
  }, [canOpenArtistProfile, navigation, resolvedMixArtist, displayArtist, displayCoverSpec?.artistPortraitUri, studioCoverUri]);

  const handlePlayTrack = useCallback(
    (idx: number) => {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      playAlbumContext(tracks, idx, displayTitle);
    },
    [tracks, playAlbumContext, displayTitle]
  );

  const formatDuration = (ms?: number) => {
    if (!ms || ms <= 0) return '3:30';
    const totalSeconds = Math.floor(ms / 1000);
    const mins = Math.floor(totalSeconds / 60);
    const secs = totalSeconds % 60;
    return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
  };

  // Keep cover scale locked 1.0 during scroll down so hero artwork never loses native crispness
  const stickyOpacity = scrollY.interpolate({
    inputRange: [170, 235],
    outputRange: [0, 1],
    extrapolate: 'clamp',
  });

  const heroScale = scrollY.interpolate({
    inputRange: [-140, 0, 120],
    outputRange: [1.05, 1, 1],
    extrapolate: 'clamp',
  });

  const subtitleMeta = useMemo(() => {
    const parts: string[] = [];
    if (collectionType === 'album' || collectionType === 'single' || collectionType === 'ep') {
      if (displayYear) parts.push(displayYear);
      parts.push(typeLabel);
      if (tracks.length > 0 && !displayYear) {
        parts.push(isAr ? `${tracks.length} أغاني` : `${tracks.length} Songs`);
      }
    } else {
      parts.push(typeLabel);
      if (tracks.length > 0) {
        parts.push(isAr ? `${tracks.length} أغاني` : `${tracks.length} Songs`);
      }
    }
    return parts.join(' • ');
  }, [collectionType, displayYear, typeLabel, tracks.length, isAr]);

  const isCompactAlbumList =
    collectionType === 'album' || collectionType === 'single' || collectionType === 'ep';

  const heroContentNode = (
    <View
      style={[
        styles.heroContainer,
        isLandscape && {
          width: landscapeLeftPaneWidth,
          paddingHorizontal: 14,
          paddingBottom: 12,
          justifyContent: 'center',
        },
      ]}
    >
      <Animated.View
        style={[
          styles.coverShadowBox,
          {
            width: heroCoverSize,
            height: heroCoverSize,
            marginBottom: isLandscape ? 12 : 20,
            transform: [{ scale: isLandscape ? 1 : heroScale }],
            shadowColor: '#000',
            shadowOpacity: isDark ? 0.45 : 0.2,
            borderColor: uiColors.coverBorder,
          },
        ]}
      >
        {displayCoverSpec ? (
          <MixEditorialCover
            spec={displayCoverSpec}
            fallbackUri={studioCoverUri}
            size={heroCoverSize}
          />
        ) : (
          <CachedArtwork
            source={heroArtSource}
            uri={studioCoverUri}
            title={displayTitle}
            artist={displayArtist}
            videoId={tracks[0]?.videoId}
            mediaType={isCompactAlbumList ? 'album' : 'track'}
            recyclingKey={`hero-detail-${canonicalId}`}
            style={styles.heroCoverImg}
            borderRadius={11}
            isDark={isDark}
            priority="high"
            allowDownscaling={false}
            fallbackIconSize={isLandscape ? 46 : 60}
          />
        )}
      </Animated.View>

      <Text
        style={[
          styles.heroTitle,
          isLandscape && { fontSize: 18 },
          { color: uiColors.primaryText, writingDirection },
        ]}
        numberOfLines={2}
      >
        {displayTitle}
      </Text>

      <TouchableOpacity
        disabled={!canOpenArtistProfile}
        onPress={handleOpenArtist}
        activeOpacity={0.7}
        style={styles.artistLinkBtn}
      >
        <Text
          style={[
            styles.heroArtist,
            isLandscape && { fontSize: 15 },
            {
              color: uiColors.secondaryText,
              writingDirection,
            },
          ]}
          numberOfLines={1}
        >
          {displayArtist}
        </Text>
      </TouchableOpacity>

      <Text
        style={[
          styles.heroMeta,
          isLandscape && { marginBottom: 12, fontSize: 12 },
          { color: uiColors.mutedText, writingDirection },
        ]}
        numberOfLines={1}
      >
        {subtitleMeta}
      </Text>

      {/* ── 3-Button Apple Music Control Row: [ Shuffle ] [ ▶ Play ] [ + ] ── */}
      <View style={[styles.actionsRow, { flexDirection: rowDirection }]}>
        <TouchableOpacity
          onPress={handleShufflePlay}
          disabled={tracks.length === 0}
          activeOpacity={0.8}
        >
          <LiquidGlassSurface
            glassStyle="regular"
            isDark={isDark}
            isInteractive
            borderRadius={24}
            style={[
              styles.roundActionBtn,
              isLandscape && { width: 42, height: 42, borderRadius: 21 },
              {
                backgroundColor: uiColors.glassBtnBg,
                borderColor: uiColors.glassBtnBorder,
              },
            ]}
          >
            <Ionicons name="shuffle" size={isLandscape ? 19 : 22} color={uiColors.primaryText} />
          </LiquidGlassSurface>
        </TouchableOpacity>

        <TouchableOpacity
          onPress={handlePlayAll}
          disabled={tracks.length === 0}
          activeOpacity={0.85}
          style={[
            styles.playMainPill,
            isLandscape && { height: 42, borderRadius: 21 },
            {
              flexDirection: rowDirection,
              backgroundColor: uiColors.playPillBg,
              opacity: tracks.length === 0 ? 0.5 : 1,
            },
          ]}
        >
          <Ionicons
            name={isCollectionCurrentlyActive && isPlaying ? 'pause' : 'play'}
            size={isLandscape ? 17 : 20}
            color={uiColors.playPillText}
          />
          <Text style={[styles.playMainText, isLandscape && { fontSize: 14.5 }, { color: uiColors.playPillText }]}>
            {isCollectionCurrentlyActive && isPlaying
              ? isAr
                ? 'إيقاف'
                : 'Pause'
              : isAr
              ? 'تشغيل'
              : 'Play'}
          </Text>
        </TouchableOpacity>

        <TouchableOpacity onPress={handleToggleLibrarySave} activeOpacity={0.8}>
          <LiquidGlassSurface
            glassStyle="regular"
            isDark={isDark}
            isInteractive
            borderRadius={24}
            style={[
              styles.roundActionBtn,
              isLandscape && { width: 42, height: 42, borderRadius: 21 },
              {
                backgroundColor: isSavedInLibrary
                  ? uiColors.savedAccentBg
                  : uiColors.glassBtnBg,
                borderColor: isSavedInLibrary
                  ? uiColors.primaryText
                  : uiColors.glassBtnBorder,
              },
            ]}
          >
            <Ionicons
              name={isSavedInLibrary ? 'checkmark' : 'add'}
              size={isLandscape ? 21 : 24}
              color={uiColors.primaryText}
            />
          </LiquidGlassSurface>
        </TouchableOpacity>
      </View>
    </View>
  );

  const trackListContentNode =
    loading && tracks.length === 0 ? (
      <View style={styles.loadingState}>
        <ActivityIndicator size="large" color={uiColors.primaryText} />
        <Text style={[styles.loadingLabel, { color: uiColors.mutedText }]}>
          {isAr ? 'جاري جلب المقاطع...' : 'Loading tracks...'}
        </Text>
      </View>
    ) : tracks.length === 0 ? (
      <View style={styles.emptyState}>
        <Ionicons name="musical-notes-outline" size={38} color={uiColors.mutedText} />
        <Text style={[styles.emptyLabel, { color: uiColors.secondaryText }]}>
          {isAr ? 'لا توجد مقاطع متاحة حالياً' : 'No tracks available'}
        </Text>
      </View>
    ) : (
      <View style={styles.trackListContainer}>
        <View style={[styles.hairlineDivider, { backgroundColor: uiColors.divider }]} />
        {tracks.map((tr, idx) => {
          const isCurrent = currentTrack?.videoId === tr.videoId;
          const prefersAlbumCover =
            collectionType === 'album' &&
            Boolean(studioCoverUri) &&
            (!tr.thumbnail || tr.thumbnail.includes('/hqdefault.jpg')) &&
            displayCoverRaw.includes('googleusercontent.com');

          const rowCoverUri = prefersAlbumCover ? studioCoverUri : tr.thumbnail || displayCoverRaw;
          const rowCoverSource = getUniversalStudioArtworkSource(
            rowCoverUri,
            tr.title,
            tr.artist || displayArtist,
            tr.videoId
          );

          const showSubArtist =
            tr.artist &&
            tr.artist.toLowerCase().trim() !== displayArtist.toLowerCase().trim();
          const durationText = formatDuration(tr.duration);
          const subLine = showSubArtist
            ? `${tr.artist} • ${durationText}`
            : !isCompactAlbumList
              ? durationText
              : '';

          const rowDlState = activeDownloads[tr.videoId];
          const isRowDownloading =
            rowDlState?.status === 'probing' || rowDlState?.status === 'downloading';
          const isRowDownloaded = downloadedTracks.some((d) => d.videoId === tr.videoId);
          const dividerIndent = isCompactAlbumList ? 51 : 98;

          return (
            <View key={`${tr.videoId}-${idx}`}>
              <TouchableOpacity
                activeOpacity={0.72}
                onPress={() => handlePlayTrack(idx)}
                style={[
                  styles.trackRow,
                  {
                    flexDirection: rowDirection,
                    backgroundColor: isCurrent ? uiColors.activeRowBg : 'transparent',
                    minHeight: isCompactAlbumList ? 54 : 62,
                  },
                ]}
              >
                {/* Index / Active Playing Icon */}
                <View style={styles.indexCol}>
                  {isCurrent ? (
                    <Ionicons
                      name={isPlaying ? 'volume-high' : 'pause'}
                      size={15}
                      color={isDark ? '#FFFFFF' : '#0F172A'}
                    />
                  ) : (
                    <Text style={[styles.trackNumber, { color: uiColors.mutedText }]}>
                      {idx + 1}
                    </Text>
                  )}
                </View>

                {/* Show square track cover thumbnail for Playlists & Mixes (pure numbers for Albums like Apple Music) */}
                {!isCompactAlbumList && (
                  <CachedArtwork
                    source={rowCoverSource}
                    uri={rowCoverUri}
                    title={tr.title}
                    artist={tr.artist || displayArtist}
                    videoId={tr.videoId}
                    recyclingKey={`alb-row-${tr.videoId}`}
                    style={[
                      styles.trackCoverThumb,
                      { borderColor: uiColors.coverBorder },
                    ]}
                    borderRadius={6}
                    isDark={isDark}
                    fallbackIconSize={18}
                  />
                )}

                {/* Title & Optional Subtitle */}
                <View style={styles.trackTextCol}>
                  <Text
                    style={[
                      styles.trackTitle,
                      {
                        color: uiColors.primaryText,
                        fontWeight: isCurrent ? '700' : '600',
                        textAlign,
                        writingDirection,
                      },
                    ]}
                    numberOfLines={1}
                  >
                    {tr.title}
                  </Text>
                  {Boolean(subLine) && (
                    <Text
                      style={[
                        styles.trackSub,
                        {
                          color: uiColors.secondaryText,
                          textAlign,
                          writingDirection,
                        },
                      ]}
                      numberOfLines={1}
                    >
                      {subLine}
                    </Text>
                  )}
                </View>

                {(isRowDownloading || isRowDownloaded) && (
                  <View style={styles.rowIconBtn}>
                    <CircularDownloadProgress
                      status={
                        isRowDownloading
                          ? ((rowDlState?.status as 'probing' | 'downloading') || 'downloading')
                          : 'completed'
                      }
                      progress={rowDlState?.progress || 0}
                      size={18}
                      activeColor="#0A84FF"
                      completedColor="#30D158"
                      trackColor={isDark ? 'rgba(255,255,255,0.22)' : 'rgba(15,23,42,0.16)'}
                    />
                  </View>
                )}

                <TouchableOpacity
                  onPress={() => {
                    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                    setSelectedTrackMenu(tr);
                  }}
                  hitSlop={{ top: 10, bottom: 10, left: 8, right: 8 }}
                  style={styles.rowIconBtn}
                >
                  <Ionicons
                    name="ellipsis-horizontal"
                    size={18}
                    color={uiColors.mutedText}
                  />
                </TouchableOpacity>
              </TouchableOpacity>

              <View
                style={[
                  styles.rowHairline,
                  isAr
                    ? { marginRight: dividerIndent, marginLeft: 18 }
                    : { marginLeft: dividerIndent, marginRight: 18 },
                  { backgroundColor: uiColors.divider },
                ]}
              />
            </View>
          );
        })}

        <View style={[styles.footerSummary, { alignItems: isAr ? 'flex-end' : 'flex-start' }]}>
          {Boolean(displayYear) && (
            <Text style={[styles.footerText, { color: uiColors.mutedText, writingDirection }]}>
              {displayYear}
            </Text>
          )}
          <Text style={[styles.footerText, { color: uiColors.mutedText, writingDirection }]}>
            {isAr
              ? `${tracks.length} أغاني، ${totalMinutes} دقيقة`
              : `${tracks.length} songs, ${totalMinutes} minutes`}
          </Text>
        </View>
      </View>
    );

  return (
    <View style={[styles.container, { backgroundColor: uiColors.baseBg }]}>
      {/* ── Fixed Professional Cover-Reactive Backdrop (unaffected by scroll) ── */}
      <View style={StyleSheet.absoluteFill} pointerEvents="none">
        {displayCoverSpec?.artistPortraitUri ? (
          <>
            <Image
              source={{ uri: displayCoverSpec.artistPortraitUri }}
              style={[
                styles.backdropUpperStage,
                { opacity: isDark ? 0.72 : 0.44 },
              ]}
              blurRadius={Platform.OS === 'ios' ? 46 : 30}
              allowDownscaling={false}
              contentFit="cover"
            />
            <LinearGradient
              colors={displayCoverSpec.palette}
              start={{ x: 0.1, y: 0 }}
              end={{ x: 0.9, y: 1 }}
              style={[StyleSheet.absoluteFill, { opacity: isDark ? 0.42 : 0.34 }]}
            />
          </>
        ) : displayCoverSpec ? (
          <LinearGradient
            colors={[
              displayCoverSpec.palette[0],
              displayCoverSpec.accentBlob || displayCoverSpec.palette[1],
              displayCoverSpec.palette[2],
            ]}
            start={{ x: 0.12, y: 0 }}
            end={{ x: 0.88, y: 1 }}
            style={[StyleSheet.absoluteFill, { opacity: isDark ? 0.72 : 0.76 }]}
          />
        ) : (
          <>
            {studioCoverUri ? (
              <Image
                source={heroArtSource}
                style={[
                  styles.backdropUpperStage,
                  { opacity: isDark ? 0.68 : 0.38 },
                ]}
                blurRadius={Platform.OS === 'ios' ? 46 : 30}
                allowDownscaling={false}
                contentFit="cover"
              />
            ) : null}

            <LinearGradient
              colors={[atmosphericTint.accentGlow, atmosphericTint.top, atmosphericTint.mid, atmosphericTint.bottom]}
              locations={[0, 0.24, 0.58, 1]}
              start={{ x: 0.2, y: 0 }}
              end={{ x: 0.8, y: 1 }}
              style={[StyleSheet.absoluteFill, { opacity: studioCoverUri ? (isDark ? 0.36 : 0.24) : 0.96 }]}
            />
          </>
        )}

        <LinearGradient
          colors={
            isDark
              ? ['rgba(7, 9, 14, 0.18)', 'rgba(8, 10, 16, 0.56)', 'rgba(7, 9, 14, 0.88)']
              : ['rgba(248, 250, 255, 0.36)', 'rgba(244, 246, 251, 0.78)', 'rgba(241, 245, 249, 0.95)']
          }
          locations={[0, 0.42, 1]}
          style={StyleSheet.absoluteFill}
        />
      </View>

      {/* ── Sticky Frosted Header & Floating Glass Controls ── */}
      <View
        style={[
          styles.floatingHeader,
          {
            paddingTop: floatingTopPad,
            paddingHorizontal: floatingHorizPad,
            flexDirection: rowDirection,
          },
        ]}
        pointerEvents="box-none"
      >
        {!isLandscape && (
          <Animated.View
            style={[
              StyleSheet.absoluteFill,
              {
                opacity: stickyOpacity,
                borderBottomWidth: StyleSheet.hairlineWidth,
                borderBottomColor: uiColors.divider,
              },
            ]}
            pointerEvents="none"
          >
            <BlurView
              intensity={isDark ? 65 : 80}
              tint={isDark ? 'dark' : 'light'}
              style={[StyleSheet.absoluteFill, { backgroundColor: uiColors.stickyBarBg }]}
            />
            <View
              style={{
                flex: 1,
                justifyContent: 'flex-end',
                alignItems: 'center',
                paddingBottom: 14,
                paddingHorizontal: 112,
              }}
            >
              <Text style={[styles.stickyTitle, { color: uiColors.primaryText }]} numberOfLines={1}>
                {displayTitle}
              </Text>
            </View>
          </Animated.View>
        )}

        <TouchableOpacity
          onPress={() => {
            Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
            navigation.goBack();
          }}
          activeOpacity={0.8}
        >
          <LiquidGlassSurface
            glassStyle="regular"
            isDark={isDark}
            isInteractive
            borderRadius={20}
            style={[
              styles.glassCircleNav,
              {
                backgroundColor: uiColors.glassBtnBg,
                borderColor: uiColors.glassBtnBorder,
              },
            ]}
          >
            <Ionicons
              name={isAr ? 'chevron-forward' : 'chevron-back'}
              size={22}
              color={uiColors.primaryText}
            />
          </LiquidGlassSurface>
        </TouchableOpacity>

        <LiquidGlassSurface
          glassStyle="regular"
          isDark={isDark}
          isInteractive
          borderRadius={20}
          style={[
            styles.glassPillPair,
            {
              flexDirection: rowDirection,
              backgroundColor: uiColors.glassBtnBg,
              borderColor: uiColors.glassBtnBorder,
            },
          ]}
        >
          <TouchableOpacity onPress={handleShare} activeOpacity={0.75} style={styles.pillHalfBtn}>
            <Ionicons name="share-outline" size={20} color={uiColors.primaryText} />
          </TouchableOpacity>
          <View style={[styles.pillDivider, { backgroundColor: uiColors.glassBtnBorder }]} />
          <TouchableOpacity
            onPress={() => {
              Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
              setActionSheetOpen(true);
            }}
            activeOpacity={0.75}
            style={styles.pillHalfBtn}
          >
            <Ionicons name="ellipsis-horizontal" size={20} color={uiColors.primaryText} />
          </TouchableOpacity>
        </LiquidGlassSurface>
      </View>

      {/* ── Main Content wrapped with 120fps Rotation Motion ── */}
      <RotationMotionContainer>
        {isLandscape ? (
          <View
            style={[
              styles.landscapeSplit,
              {
                flexDirection: rowDirection,
                paddingTop: floatingTopPad + 42,
                paddingHorizontal: Math.max(insets.horizontalEdge, 16),
                paddingBottom: miniPlayerBottomGap + 12,
              },
            ]}
          >
            <View style={styles.landscapeHeroCol}>{heroContentNode}</View>
            <ScrollView
              style={styles.landscapeTracksCol}
              showsVerticalScrollIndicator={false}
              scrollEventThrottle={16}
              onScroll={onDockScroll}
              contentContainerStyle={{ paddingBottom: 24 }}
            >
              {trackListContentNode}
            </ScrollView>
          </View>
        ) : (
          <Animated.ScrollView
            showsVerticalScrollIndicator={false}
            scrollEventThrottle={16}
            onScroll={Animated.event(
              [{ nativeEvent: { contentOffset: { y: scrollY } } }],
              { useNativeDriver: true, listener: onDockScroll }
            )}
            contentContainerStyle={{
              paddingTop: insets.top + 66,
              paddingBottom: miniPlayerBottomGap + 36,
            }}
          >
            {heroContentNode}
            {trackListContentNode}
          </Animated.ScrollView>
        )}
      </RotationMotionContainer>

      {/* ── Feedback Toast Pill ── */}
      {Boolean(saveToast) && (
        <View style={[styles.toastWrapper, { bottom: miniPlayerBottomGap + 24 }]} pointerEvents="none">
          <LiquidGlassSurface
            glassStyle="regular"
            isDark={isDark}
            borderRadius={22}
            style={[
              styles.toastPill,
              {
                backgroundColor: isDark ? 'rgba(28, 32, 44, 0.92)' : 'rgba(15, 23, 42, 0.90)',
                borderColor: 'rgba(255,255,255,0.18)',
              },
            ]}
          >
            <Ionicons name="checkmark-circle" size={18} color="#34D399" />
            <Text style={styles.toastTxt}>{saveToast}</Text>
          </LiquidGlassSurface>
        </View>
      )}

      {/* ── Collection Options Modal (... Button) ── */}
      <Modal
        visible={actionSheetOpen}
        transparent
        animationType="fade"
        supportedOrientations={['portrait', 'landscape', 'landscape-left', 'landscape-right']}
        onRequestClose={() => setActionSheetOpen(false)}
      >
        <Pressable style={styles.modalBackdrop} onPress={() => setActionSheetOpen(false)}>
          <Pressable
            onPress={(e) => e.stopPropagation()}
            style={[
              styles.sheetCard,
              {
                maxWidth: isLandscape ? 460 : undefined,
                width: isLandscape ? '86%' : '100%',
                alignSelf: isLandscape ? 'center' : 'stretch',
                backgroundColor: uiColors.sheetBg,
                borderColor: uiColors.glassBtnBorder,
                paddingBottom: insets.bottom + 18,
              },
            ]}
          >
            <View style={[styles.sheetHeader, { flexDirection: rowDirection, borderBottomColor: uiColors.divider }]}>
              {studioCoverUri ? (
                <Image source={heroArtSource} style={styles.sheetThumb} {...STUDIO_IMAGE_PROPS} />
              ) : null}
              <View style={{ flex: 1 }}>
                <Text style={[styles.sheetTitle, { color: uiColors.primaryText, textAlign }]} numberOfLines={1}>
                  {displayTitle}
                </Text>
                <Text style={[styles.sheetSub, { color: uiColors.secondaryText, textAlign }]} numberOfLines={1}>
                  {displayArtist}
                </Text>
              </View>
            </View>

            <TouchableOpacity
              style={[styles.sheetAction, { flexDirection: rowDirection }]}
              onPress={() => {
                setActionSheetOpen(false);
                handleToggleLibrarySave();
              }}
            >
              <Ionicons
                name={isSavedInLibrary ? 'checkmark-circle-outline' : 'add-circle-outline'}
                size={22}
                color={uiColors.primaryText}
              />
              <Text style={[styles.sheetActionTxt, { color: uiColors.primaryText }]}>
                {isSavedInLibrary
                  ? isAr
                    ? 'إزالة من المكتبة'
                    : 'Remove from Library'
                  : isAr
                  ? 'إضافة إلى المكتبة'
                  : 'Add to Library'}
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.sheetAction, { flexDirection: rowDirection }]}
              onPress={() => {
                setActionSheetOpen(false);
                handleShufflePlay();
              }}
            >
              <Ionicons name="shuffle" size={22} color={uiColors.primaryText} />
              <Text style={[styles.sheetActionTxt, { color: uiColors.primaryText }]}>
                {isAr ? 'تشغيل عشوائي' : 'Shuffle Play'}
              </Text>
            </TouchableOpacity>

            {canOpenArtistProfile && (
              <TouchableOpacity
                style={[styles.sheetAction, { flexDirection: rowDirection }]}
                onPress={() => {
                  setActionSheetOpen(false);
                  handleOpenArtist();
                }}
              >
                <Ionicons name="person-circle-outline" size={22} color={uiColors.primaryText} />
                <Text style={[styles.sheetActionTxt, { color: uiColors.primaryText }]}>
                  {isAr ? `الانتقال إلى ${displayArtist}` : `Go to ${displayArtist}`}
                </Text>
              </TouchableOpacity>
            )}

            <TouchableOpacity
              style={[styles.sheetAction, { flexDirection: rowDirection }]}
              onPress={() => {
                setActionSheetOpen(false);
                handleShare();
              }}
            >
              <Ionicons name="share-outline" size={22} color={uiColors.primaryText} />
              <Text style={[styles.sheetActionTxt, { color: uiColors.primaryText }]}>
                {isAr ? 'مشاركة' : 'Share'}
              </Text>
            </TouchableOpacity>
          </Pressable>
        </Pressable>
      </Modal>

      {/* ── Track Options Modal (... on Row) ── */}
      <Modal
        visible={selectedTrackMenu !== null}
        transparent
        animationType="fade"
        supportedOrientations={['portrait', 'landscape', 'landscape-left', 'landscape-right']}
        onRequestClose={() => setSelectedTrackMenu(null)}
      >
        <Pressable style={styles.modalBackdrop} onPress={() => setSelectedTrackMenu(null)}>
          {selectedTrackMenu && (
            <Pressable
              onPress={(e) => e.stopPropagation()}
              style={[
                styles.sheetCard,
                {
                  maxWidth: isLandscape ? 460 : undefined,
                  width: isLandscape ? '86%' : '100%',
                  alignSelf: isLandscape ? 'center' : 'stretch',
                  backgroundColor: uiColors.sheetBg,
                  borderColor: uiColors.glassBtnBorder,
                  paddingBottom: insets.bottom + 18,
                },
              ]}
            >
              <View style={[styles.sheetHeader, { flexDirection: rowDirection, borderBottomColor: uiColors.divider }]}>
                <Image
                  source={getUniversalStudioArtworkSource(
                    selectedTrackMenu.thumbnail || displayCoverRaw,
                    selectedTrackMenu.title,
                    selectedTrackMenu.artist,
                    selectedTrackMenu.videoId
                  )}
                  style={styles.sheetThumb}
                  {...STUDIO_IMAGE_PROPS}
                />
                <View style={{ flex: 1 }}>
                  <Text style={[styles.sheetTitle, { color: uiColors.primaryText, textAlign }]} numberOfLines={1}>
                    {selectedTrackMenu.title}
                  </Text>
                  <Text style={[styles.sheetSub, { color: uiColors.secondaryText, textAlign }]} numberOfLines={1}>
                    {selectedTrackMenu.artist}
                  </Text>
                </View>
              </View>

              <TouchableOpacity
                style={[styles.sheetAction, { flexDirection: rowDirection }]}
                onPress={() => {
                  const idx = tracks.findIndex((x) => x.videoId === selectedTrackMenu.videoId);
                  setSelectedTrackMenu(null);
                  if (idx >= 0) handlePlayTrack(idx);
                }}
              >
                <Ionicons name="play-outline" size={22} color={uiColors.primaryText} />
                <Text style={[styles.sheetActionTxt, { color: uiColors.primaryText }]}>
                  {isAr ? 'تشغيل الآن' : 'Play Now'}
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.sheetAction, { flexDirection: rowDirection }]}
                onPress={() => {
                  toggleLike(selectedTrackMenu);
                  setSelectedTrackMenu(null);
                }}
              >
                <Ionicons
                  name={likedTrackIds.includes(selectedTrackMenu.videoId) ? 'heart' : 'heart-outline'}
                  size={22}
                  color={likedTrackIds.includes(selectedTrackMenu.videoId) ? '#FB7185' : uiColors.primaryText}
                />
                <Text style={[styles.sheetActionTxt, { color: uiColors.primaryText }]}>
                  {likedTrackIds.includes(selectedTrackMenu.videoId)
                    ? isAr
                      ? 'إزالة من المفضلة'
                      : 'Remove from Favorites'
                    : isAr
                    ? 'إضافة إلى المفضلة'
                    : 'Add to Favorites'}
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.sheetAction, { flexDirection: rowDirection }]}
                onPress={() => {
                  const artist = selectedTrackMenu.artist || displayArtist;
                  setSelectedTrackMenu(null);
                  navigation.navigate('ArtistDetail', { artistName: artist });
                }}
              >
                <Ionicons name="person-circle-outline" size={22} color={uiColors.primaryText} />
                <Text style={[styles.sheetActionTxt, { color: uiColors.primaryText }]}>
                  {isAr ? 'الانتقال إلى الفنان' : 'Go to Artist'}
                </Text>
              </TouchableOpacity>

              {(() => {
                const trackVid = selectedTrackMenu.videoId;
                const isTrackDownloaded = downloadedTracks.some((d) => d.videoId === trackVid);
                const dlState = activeDownloads[trackVid];
                const isTrackDownloading = dlState?.status === 'probing' || dlState?.status === 'downloading';
                return (
                  <TouchableOpacity
                    style={[styles.sheetAction, { flexDirection: rowDirection }]}
                    disabled={isTrackDownloading}
                    onPress={() => {
                      const targetTrack = selectedTrackMenu;
                      setSelectedTrackMenu(null);
                      setDownloadModalTrack(targetTrack);
                    }}
                  >
                    {isTrackDownloading ? (
                      <CircularDownloadProgress
                        status={(dlState?.status as 'probing' | 'downloading') || 'downloading'}
                        progress={dlState?.progress || 0}
                        size={22}
                        activeColor="#0A84FF"
                        trackColor={isDark ? 'rgba(255,255,255,0.22)' : 'rgba(15,23,42,0.16)'}
                      />
                    ) : isTrackDownloaded ? (
                      <CircularDownloadProgress status="completed" size={22} completedColor="#30D158" />
                    ) : (
                      <Ionicons
                        name="cloud-download-outline"
                        size={22}
                        color={uiColors.primaryText}
                      />
                    )}
                    <Text style={[styles.sheetActionTxt, { color: uiColors.primaryText }]}>
                      {isTrackDownloading
                        ? isAr
                          ? `جاري التحميل... ${Math.round((dlState?.progress || 0) * 100)}%`
                          : `Downloading... ${Math.round((dlState?.progress || 0) * 100)}%`
                        : isTrackDownloaded
                        ? isAr
                          ? 'إدارة التحميل (ترقية / حذف)'
                          : 'Manage Offline Download'
                        : isAr
                        ? 'تحميل على الهاتف (أوفلاين)'
                        : 'Download for Offline'}
                    </Text>
                  </TouchableOpacity>
                );
              })()}
            </Pressable>
          )}
        </Pressable>
      </Modal>

      <DownloadOptionsModal
        visible={Boolean(downloadModalTrack)}
        onClose={() => setDownloadModalTrack(null)}
        track={downloadModalTrack}
        sourceContext="music"
        downloadedTrack={
          downloadModalTrack?.videoId
            ? downloadedTracks.find((d) => d.videoId === downloadModalTrack.videoId)
            : undefined
        }
        isDark={isDark}
        isAr={isAr}
        onSelectDownload={(mode: DownloadMediaMode) => {
          const targetTrack = downloadModalTrack;
          if (!targetTrack) return;
          if (!useNetworkStore.getState().isOnline) {
            ToastManager.show({
              title: isAr ? 'أنت في وضع الأوفلاين' : 'Offline Mode',
              subtitle: isAr ? 'يتطلب التحميل اتصالاً بالإنترنت' : 'Connect to internet to download',
              icon: 'cloud-offline-outline',
              duration: 2600,
            });
            return;
          }
          ToastManager.show({
            title: isAr ? 'بدأ التحميل' : 'Downloading Track',
            subtitle:
              mode === 'full'
                ? isAr
                  ? 'جاري تحميل الموسيقى + الفيديو...'
                  : 'Downloading Music + Video...'
                : targetTrack.title,
            icon: 'arrow-down-circle',
            duration: 2400,
          });
          downloadService
            .downloadTrack(targetTrack, { mode, quality: 'auto' })
            .then(() => {
              ToastManager.show({
                title: isAr ? 'تم التنزيل بنجاح!' : 'Downloaded!',
                subtitle: targetTrack.title,
                icon: 'checkmark-circle',
                duration: 2600,
              });
            })
            .catch((err: any) => {
              if (err?.isPaused || err?.isCancelled) return;
              ToastManager.show({
                title: isAr ? 'تعذر التنزيل' : 'Download Failed',
                subtitle: err?.message || '',
                icon: 'alert-circle',
                duration: 2800,
              });
            });
        }}
        onSelectRemove={async (removeMode) => {
          const targetTrack = downloadModalTrack;
          if (!targetTrack?.videoId) return;
          await downloadService.deleteDownloadedTrack(targetTrack.videoId, removeMode);
          ToastManager.show({
            title: isAr ? 'تم حذف التحميل' : 'Download Updated',
            subtitle: targetTrack.title,
            icon: 'trash-outline',
            duration: 2400,
          });
        }}
      />
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  floatingHeader: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: 50,
    paddingHorizontal: 16,
    paddingBottom: 10,
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  stickyTitle: {
    fontSize: 16,
    fontWeight: '700',
    letterSpacing: -0.2,
  },
  glassCircleNav: {
    width: 40,
    height: 40,
    borderRadius: 20,
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 1,
  },
  glassPillPair: {
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    paddingHorizontal: 4,
    borderWidth: 1,
  },
  pillHalfBtn: {
    width: 40,
    height: 36,
    justifyContent: 'center',
    alignItems: 'center',
  },
  pillDivider: {
    width: StyleSheet.hairlineWidth,
    height: 18,
  },
  landscapeSplit: {
    flex: 1,
    alignItems: 'center',
    gap: 20,
  },
  landscapeHeroCol: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  landscapeTracksCol: {
    flex: 1,
    height: '100%',
  },
  heroContainer: {
    alignItems: 'center',
    paddingHorizontal: 22,
    paddingBottom: 22,
  },
  coverShadowBox: {
    borderRadius: 11,
    borderWidth: 1,
    overflow: 'hidden',
    shadowOffset: { width: 0, height: 14 },
    shadowRadius: 24,
    elevation: 14,
    marginBottom: 20,
  },
  heroCoverImg: {
    width: '100%',
    height: '100%',
  },
  coverPlaceholder: {
    justifyContent: 'center',
    alignItems: 'center',
  },
  backdropUpperStage: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: '76%',
    transform: [{ scale: 1.35 }],
  },
  heroTitle: {
    fontSize: 23,
    fontWeight: '800',
    letterSpacing: -0.4,
    textAlign: 'center',
    marginBottom: 4,
  },
  artistLinkBtn: {
    paddingVertical: 2,
    paddingHorizontal: 8,
  },
  heroArtist: {
    fontSize: 18,
    fontWeight: '600',
    textAlign: 'center',
    marginBottom: 4,
  },
  heroMeta: {
    fontSize: 13,
    fontWeight: '600',
    textAlign: 'center',
    marginBottom: 20,
  },
  actionsRow: {
    width: '100%',
    maxWidth: 340,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
  },
  roundActionBtn: {
    width: 48,
    height: 48,
    borderRadius: 24,
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 1,
  },
  playMainPill: {
    flex: 1,
    height: 48,
    borderRadius: 24,
    justifyContent: 'center',
    alignItems: 'center',
    gap: 8,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.16,
    shadowRadius: 12,
    elevation: 5,
  },
  playMainText: {
    fontSize: 16,
    fontWeight: '700',
    letterSpacing: -0.2,
  },
  loadingState: {
    paddingTop: 56,
    alignItems: 'center',
    gap: 12,
  },
  loadingLabel: {
    fontSize: 14,
    fontWeight: '600',
  },
  emptyState: {
    paddingTop: 56,
    alignItems: 'center',
    gap: 10,
  },
  emptyLabel: {
    fontSize: 15,
    fontWeight: '600',
  },
  trackListContainer: {
    width: '100%',
  },
  hairlineDivider: {
    height: StyleSheet.hairlineWidth,
    marginHorizontal: 18,
  },
  trackRow: {
    alignItems: 'center',
    paddingVertical: 9,
    paddingHorizontal: 18,
    gap: 11,
    minHeight: 62,
  },
  indexCol: {
    width: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  trackNumber: {
    fontSize: 14,
    fontWeight: '600',
  },
  trackCoverThumb: {
    width: 44,
    height: 44,
    borderRadius: 6,
    borderWidth: StyleSheet.hairlineWidth,
    backgroundColor: 'rgba(128,128,128,0.18)',
  },
  trackTextCol: {
    flex: 1,
    justifyContent: 'center',
  },
  trackTitle: {
    fontSize: 15,
    marginBottom: 2,
  },
  trackSub: {
    fontSize: 12.5,
    fontWeight: '500',
  },
  rowIconBtn: {
    padding: 6,
  },
  rowHairline: {
    height: StyleSheet.hairlineWidth,
  },
  footerSummary: {
    paddingHorizontal: 20,
    paddingTop: 18,
    paddingBottom: 12,
    gap: 4,
  },
  footerText: {
    fontSize: 13,
    fontWeight: '600',
  },
  toastWrapper: {
    position: 'absolute',
    left: 20,
    right: 20,
    alignItems: 'center',
    zIndex: 60,
  },
  toastPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 22,
    borderWidth: 1,
  },
  toastTxt: {
    color: '#FFFFFF',
    fontSize: 13.5,
    fontWeight: '700',
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.48)',
    justifyContent: 'flex-end',
  },
  sheetCard: {
    borderTopLeftRadius: 26,
    borderTopRightRadius: 26,
    borderWidth: 1,
    borderBottomWidth: 0,
    paddingTop: 18,
    paddingHorizontal: 20,
  },
  sheetHeader: {
    alignItems: 'center',
    gap: 12,
    paddingBottom: 14,
    marginBottom: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  sheetThumb: {
    width: 48,
    height: 48,
    borderRadius: 8,
  },
  sheetTitle: {
    fontSize: 16,
    fontWeight: '700',
  },
  sheetSub: {
    fontSize: 13,
    fontWeight: '500',
    marginTop: 2,
  },
  sheetAction: {
    alignItems: 'center',
    gap: 14,
    paddingVertical: 14,
  },
  sheetActionTxt: {
    fontSize: 16,
    fontWeight: '600',
  },
});

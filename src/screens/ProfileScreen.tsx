import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ActivityIndicator,
  Alert,
  ScrollView,
  TextInput,
  RefreshControl,
  Platform,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Image } from 'expo-image';
import { Ionicons } from '@expo/vector-icons';
import { useNavigation } from '@react-navigation/native';
import { LinearGradient } from 'expo-linear-gradient';
import { BlurView } from 'expo-blur';
import * as Haptics from 'expo-haptics';

import {
  getFirebaseUserProfile,
  upsertFirebaseUserProfile,
  getFirebaseLikedSongs,
  createFirebasePlaylist,
  addTrackToFirebasePlaylist,
} from '../services/firebaseMusicDb';
import {
  extractYouTubePlaylistId,
  fetchPlaylistOrAlbumDetails,
  searchYouTubeMusicArtistCandidates,
  searchYouTubeMusic,
  ArtistMatch,
} from '../services/youtubeMusicService';
import { musicDnaService } from '../services/musicDnaService';
import {
  recordUserSignal,
  resetInfiniteRadioSession,
} from '../services/infiniteRecommendationEngine';
import { ToastManager } from '../components/InAppToast';
import { useAuth } from '../providers/AuthProvider';
import { useTheme } from '../theme/ThemeContext';
import { useLanguageStore } from '../store/useLanguageStore';
import { useAudioStore } from '../store/useAudioStore';
import {
  fetchTotalListeningSeconds,
  subscribeListeningTime,
} from '../services/listeningTimeService';
import { DynamicBottomSheet, DynamicBottomSheetRef } from '../components/DynamicBottomSheet';
import { LiquidGlassSurface } from '../components/LiquidGlassSurface';
import { useMiniPlayerBottomGap } from '../hooks/useMiniPlayerBottomGap';
import { useDockScrollTracker } from '../utils/scrollDockTracker';

const APPLE_AVATAR_PRESETS: Array<{ emoji: string; colors: readonly [string, string] }> = [
  { emoji: '🎧', colors: ['#38BDF8', '#007AFF'] },
  { emoji: '🎵', colors: ['#A855F7', '#6366F1'] },
  { emoji: '✨', colors: ['#F59E0B', '#EC4899'] },
  { emoji: '🎹', colors: ['#10B981', '#0EA5E9'] },
  { emoji: '🔥', colors: ['#FB7185', '#F97316'] },
  { emoji: '💿', colors: ['#60A5FA', '#8B5CF6'] },
  { emoji: '🎙️', colors: ['#34D399', '#059669'] },
  { emoji: '🌊', colors: ['#22D3EE', '#2563EB'] },
];

const formatMinutesAndSeconds = (totalSeconds: number, isAr: boolean): string => {
  const safe = Math.max(0, Math.floor(totalSeconds || 0));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return isAr ? `${mins} د ${secs} ث` : `${mins}m ${secs}s`;
};

const hashSeed = (seed: string): number => {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return hash;
};

const STARTER_TASTE_ARTISTS = [
  'Cheb Khaled',
  'Soolking',
  'Didine Canon 16',
  'The Weeknd',
  'Billie Eilish',
  'Fairuz',
  'Travis Scott',
  'Daft Punk',
];

export const ProfileScreen = () => {
  const { user, updateUser, youtubeProfile, youtubeSyncing, syncYouTubeNow } = useAuth();
  const navigation = useNavigation<any>();
  const insets = useSafeAreaInsets();
  const miniPlayerBottomGap = useMiniPlayerBottomGap();
  const { onScroll: onDockScroll } = useDockScrollTracker();
  const likedTrackIds = useAudioStore((s) => s.likedTrackIds);
  const followedArtistIds = useAudioStore((s) => s.followedArtistIds);
  const followedArtists = useAudioStore((s) => s.followedArtists);
  const { isDark, toggleTheme } = useTheme();
  const language = useLanguageStore((s) => s.language);
  const isAr = language === 'ar';
  const rowDirection = isAr ? 'row-reverse' : 'row';
  const textAlign = isAr ? 'right' : 'left';
  const writingDirection = isAr ? 'rtl' : 'ltr';

  const t = isAr
    ? {
      title: 'حسابي',
      guestProfile: 'حساب ضيف',
      guestMode: 'وضع الضيف',
      signIn: 'المتابعة باستخدام Google',
      guestSubHint: 'سجّل الدخول بحساب Google لحفظ مكتبتك وذوقك الموسيقي عبر أجهزتك.',
      editNameBtn: 'تعديل الاسم المعروض',
      listeningTime: 'وقت الاستماع',
      likes: 'الإعجابات',
      songUnit: 'أغنية',
      accountStatus: 'حالة الحساب',
      guestStatus: 'حساب ضيف',
      signedInStatus: 'متصل عبر Google',
      tasteCardTitle: 'ذوقك الموسيقي ومزامنة YouTube',
      tasteCardSub: youtubeProfile?.channelTitle
        ? `مرتبط بـ ${youtubeProfile.channelTitle}`
        : 'اربط حساب YouTube أو استورد قوائمك لتغذية خوارزمية التوصيات',
      ytScopeMissing: 'اربط حساب YouTube Music لاستيراد إعجاباتك وقوائمك تلقائياً',
      ytSyncNow:
        youtubeProfile?.syncStatus === 'synced'
          ? 'تحديث مزامنة YouTube الآن'
          : 'ربط حساب YouTube Music',
      ytSyncing: 'جاري مزامنة YouTube...',
      importYtBtn: 'استيراد قائمة من رابط YouTube',
      pickArtistsBtn: 'اختيار فنانين مفضلين',
      importSheetTitle: 'استيراد قائمة YouTube',
      importHint: 'الصق رابط أي قائمة عامة من YouTube أو YouTube Music لإضافتها إلى مكتبتك وتدريب خوارزمية التوصيات.',
      importPlaceholder: 'https://music.youtube.com/playlist?list=...',
      importAction: 'استيراد القائمة الآن',
      importing: 'جاري الاستيراد...',
      invalidUrl: 'يرجى لصق رابط قائمة YouTube أو YouTube Music صحيح.',
      emptyPlaylist: 'لم يتم العثور على أغاني في هذه القائمة أو أنها خاصة.',
      artistSheetTitle: 'اختر فنانينك المفضلين',
      artistSearchPlaceholder: 'ابحث عن أي فنان...',
      starterLabel: 'فنانون مقترحون',
      searchResultsLabel: 'نتائج البحث',
      editSheetTitle: 'تعديل الملف الشخصي',
      fullNameLabel: 'الاسم الكامل',
      fullNamePlaceholder: 'الاسم المعروض',
      usernameFixedLabel: 'اسم المستخدم (ثابت)',
      saveChanges: 'حفظ التغييرات',
      saving: 'جاري الحفظ...',
      missingNameTitle: 'تنبيه',
      missingNameBody: 'يرجى إدخال الاسم الكامل.',
      saveErrorTitle: 'تعذر الحفظ',
      saveErrorBody: 'حدث خطأ أثناء تحديث الاسم، يرجى المحاولة مرة أخرى.',
    }
    : {
      title: 'Profile',
      guestProfile: 'Guest Profile',
      guestMode: 'Guest Mode',
      signIn: 'Continue with Google',
      guestSubHint: 'Sign in with Google to save your library and music taste across devices.',
      editNameBtn: 'Edit Display Name',
      listeningTime: 'Listening Time',
      likes: 'Likes',
      songUnit: 'songs',
      accountStatus: 'Account Status',
      guestStatus: 'Guest Profile',
      signedInStatus: 'Google Connected',
      tasteCardTitle: 'Taste & YouTube Sync',
      tasteCardSub: youtubeProfile?.channelTitle
        ? `Connected as ${youtubeProfile.channelTitle}`
        : 'Link YouTube Music, import playlists, or pick favorite artists',
      ytScopeMissing: 'Link YouTube Music to automatically sync likes & playlists',
      ytSyncNow:
        youtubeProfile?.syncStatus === 'synced'
          ? 'Refresh YouTube Sync Now'
          : 'Connect YouTube Music',
      ytSyncing: 'Syncing YouTube...',
      importYtBtn: 'Import YouTube Playlist Link',
      pickArtistsBtn: 'Pick Favorite Artists',
      importSheetTitle: 'Import YouTube Playlist',
      importHint: 'Paste any public YouTube or YouTube Music playlist URL to add its tracks to your Library and personalize recommendations.',
      importPlaceholder: 'https://music.youtube.com/playlist?list=...',
      importAction: 'Import Playlist',
      importing: 'Importing...',
      invalidUrl: 'Please paste a valid YouTube or YouTube Music playlist link.',
      emptyPlaylist: 'No tracks found in this playlist, or it may be set to Private.',
      artistSheetTitle: 'Pick Favorite Artists',
      artistSearchPlaceholder: 'Search any artist...',
      starterLabel: 'Suggested Artists',
      searchResultsLabel: 'Search Results',
      editSheetTitle: 'Edit Profile',
      fullNameLabel: 'Full Name',
      fullNamePlaceholder: 'Display Name',
      usernameFixedLabel: 'Username (Fixed)',
      saveChanges: 'Save Changes',
      saving: 'Saving...',
      missingNameTitle: 'Notice',
      missingNameBody: 'Please enter your full name.',
      saveErrorTitle: 'Save Failed',
      saveErrorBody: 'Could not update your name, please try again.',
    };

  const [profile, setProfile] = useState<any>(null);
  const [firestoreLikesCount, setFirestoreLikesCount] = useState<number>(0);
  const [listeningSeconds, setListeningSeconds] = useState<number>(0);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [avatarSeedOffset, setAvatarSeedOffset] = useState(0);

  // Edit Profile States (Full Name only — username stays fixed)
  const [showEdit, setShowEdit] = useState(false);
  const [editFullName, setEditFullName] = useState('');
  const [saving, setSaving] = useState(false);

  // YouTube Playlist Link Importer & Favorite Artists Tuner States
  const [showYtImport, setShowYtImport] = useState(false);
  const [ytUrlInput, setYtUrlInput] = useState('');
  const [importingYt, setImportingYt] = useState(false);

  const [showArtistPicker, setShowArtistPicker] = useState(false);
  const [artistQuery, setArtistQuery] = useState('');
  const [artistResults, setArtistResults] = useState<ArtistMatch[]>([]);
  const [searchingArtists, setSearchingArtists] = useState(false);
  const [calibratingArtist, setCalibratingArtist] = useState<string | null>(null);

  const editSheetRef = useRef<DynamicBottomSheetRef>(null);
  const ytImportSheetRef = useRef<DynamicBottomSheetRef>(null);
  const artistPickerSheetRef = useRef<DynamicBottomSheetRef>(null);

  const palette = isDark
    ? {
      baseBg: '#070A12',
      orbTop: ['rgba(0, 122, 255, 0.2)', 'rgba(56, 189, 248, 0.06)', 'transparent'] as const,
      orbBottom: ['transparent', 'rgba(139, 92, 246, 0.1)', 'rgba(0, 80, 200, 0.14)'] as const,
      textPrimary: '#FFFFFF',
      textSecondary: 'rgba(255, 255, 255, 0.62)',
      textMuted: 'rgba(255, 255, 255, 0.42)',
      cardBg: 'rgba(18, 22, 30, 0.48)',
      cardBorder: 'rgba(255, 255, 255, 0.14)',
      cardTopBorder: 'rgba(255, 255, 255, 0.34)',
      pillBorder: 'rgba(255, 255, 255, 0.22)',
      inputBg: 'rgba(255, 255, 255, 0.06)',
      inputBorder: 'rgba(255, 255, 255, 0.12)',
      accentBlue: '#38BDF8',
      accentPink: '#EC4899',
      accentGreen: '#34C759',
    }
    : {
      baseBg: '#F2F5FA',
      orbTop: ['rgba(0, 122, 255, 0.16)', 'rgba(56, 189, 248, 0.07)', 'transparent'] as const,
      orbBottom: ['transparent', 'rgba(99, 102, 241, 0.09)', 'rgba(0, 122, 255, 0.12)'] as const,
      textPrimary: '#0F172A',
      textSecondary: 'rgba(15, 23, 42, 0.65)',
      textMuted: 'rgba(15, 23, 42, 0.44)',
      cardBg: 'rgba(255, 255, 255, 0.68)',
      cardBorder: 'rgba(15, 23, 42, 0.08)',
      cardTopBorder: 'rgba(255, 255, 255, 0.95)',
      pillBorder: 'rgba(15, 23, 42, 0.12)',
      inputBg: 'rgba(15, 23, 42, 0.045)',
      inputBorder: 'rgba(15, 23, 42, 0.1)',
      accentBlue: '#007AFF',
      accentPink: '#DB2777',
      accentGreen: '#16A34A',
    };

  const fetchProfileData = useCallback(async () => {
    if (!user?.id) {
      setLoading(false);
      setRefreshing(false);
      return;
    }
    try {
      const [prof, likes, seconds] = await Promise.all([
        getFirebaseUserProfile(user.id),
        getFirebaseLikedSongs(user.id),
        fetchTotalListeningSeconds(user.id),
      ]);

      if (prof) {
        setProfile(prof);
        setEditFullName(prof.full_name || user.full_name || '');
      } else {
        setEditFullName(user.full_name || '');
      }

      setFirestoreLikesCount(likes.length);
      setListeningSeconds(seconds);
    } catch {
      // Preserve existing state silently
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [user?.id, user?.full_name]);

  useEffect(() => {
    fetchProfileData();
  }, [fetchProfileData]);

  useEffect(() => {
    const unsubscribe = subscribeListeningTime((total) => {
      setListeningSeconds(total);
    });
    return () => unsubscribe();
  }, []);

  const onRefresh = () => {
    setRefreshing(true);
    fetchProfileData();
  };

  const displayUser = profile || user;

  const avatarPreset = useMemo(() => {
    const seed = `${displayUser?.id || 'guest'}_${displayUser?.username || 'a7'}`;
    const idx = (hashSeed(seed) + avatarSeedOffset) % APPLE_AVATAR_PRESETS.length;
    return APPLE_AVATAR_PRESETS[idx];
  }, [displayUser?.id, displayUser?.username, avatarSeedOffset]);

  const handleRandomizeAvatar = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setAvatarSeedOffset((prev) => prev + 1 + Math.floor(Math.random() * 5));
  };

  const handleSaveProfile = async () => {
    const cleanName = editFullName.trim();
    if (!user?.id || !cleanName) {
      Alert.alert(t.missingNameTitle, t.missingNameBody);
      return;
    }
    setSaving(true);
    try {
      await upsertFirebaseUserProfile(user.id, {
        full_name: cleanName,
      });
      await updateUser({
        full_name: cleanName,
      });
      await fetchProfileData();
      setShowEdit(false);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    } catch {
      Alert.alert(t.saveErrorTitle, t.saveErrorBody);
    } finally {
      setSaving(false);
    }
  };

  const handleImportYouTubePlaylist = async () => {
    const playlistId = extractYouTubePlaylistId(ytUrlInput);
    if (!playlistId) {
      Alert.alert(t.missingNameTitle, t.invalidUrl);
      return;
    }

    setImportingYt(true);
    try {
      const details = await fetchPlaylistOrAlbumDetails(
        playlistId,
        'YouTube Playlist',
        'YouTube',
        '',
        'playlist'
      );

      if (!details?.tracks || details.tracks.length === 0) {
        Alert.alert(t.missingNameTitle, t.emptyPlaylist);
        return;
      }

      if (user?.id) {
        const created = await createFirebasePlaylist(
          user.id,
          details.title || 'YouTube Playlist',
          details.cover || details.tracks[0]?.thumbnail || ''
        );
        if (created) {
          for (const trk of details.tracks.slice(0, 35)) {
            await addTrackToFirebasePlaylist(user.id, created.id, trk).catch(() => {});
          }
        }
      } else {
        const audioState = useAudioStore.getState();
        const collectionId = `yt-import-${playlistId}`;
        const alreadySaved = audioState.savedCollections.some((c) => c.id === collectionId);
        if (!alreadySaved) {
          await audioState.toggleSaveCollection({
            id: collectionId,
            title: details.title || 'YouTube Playlist',
            artist: details.artist || (isAr ? 'مستورد من YouTube' : 'Imported from YouTube'),
            cover: details.cover || details.tracks[0]?.thumbnail || '',
            type: 'playlist',
            tracks: details.tracks.slice(0, 120),
          });
        }
      }

      await musicDnaService.seedTasteTracks(details.tracks);
      for (const sample of details.tracks.slice(0, 4)) {
        recordUserSignal(sample, 'like').catch(() => {});
      }
      resetInfiniteRadioSession({ clearPersistedHomeCache: true });

      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      ToastManager.show({
        title: isAr ? 'تم الاستيراد بنجاح' : 'Playlist Imported',
        subtitle: isAr
          ? `تمت إضافة ${details.tracks.length} أغنية وتحديث توصياتك`
          : `Added ${details.tracks.length} tracks & updated your mix`,
        icon: 'checkmark-circle',
        duration: 3000,
      });
      setYtUrlInput('');
      setShowYtImport(false);
    } catch {
      Alert.alert(t.missingNameTitle, t.emptyPlaylist);
    } finally {
      setImportingYt(false);
    }
  };

  const handleSearchArtistsForTaste = async (text: string) => {
    setArtistQuery(text);
    const q = text.trim();
    if (q.length < 2) {
      setArtistResults([]);
      return;
    }
    setSearchingArtists(true);
    try {
      const matches = await searchYouTubeMusicArtistCandidates(q, 8);
      setArtistResults(matches);
    } catch {
      setArtistResults([]);
    } finally {
      setSearchingArtists(false);
    }
  };

  const handleToggleTasteArtist = async (
    artistName: string,
    channelId?: string,
    avatar?: string
  ) => {
    const cleanName = artistName.trim();
    if (!cleanName) return;
    const id = channelId || `art-${cleanName.toLowerCase().replace(/[^a-z0-9]/g, '_')}`;
    const already =
      followedArtistIds.includes(id) ||
      followedArtists.some((a) => a.name.toLowerCase() === cleanName.toLowerCase());

    await useAudioStore.getState().toggleFollowArtist({
      id,
      name: cleanName,
      avatar: avatar || '',
    });

    if (!already) {
      setCalibratingArtist(cleanName);
      try {
        const tracks = await searchYouTubeMusic(`${cleanName} official music`).catch(() => []);
        if (tracks.length > 0) {
          await musicDnaService.seedTasteTracks(tracks.slice(0, 10));
          await recordUserSignal(tracks[0], 'like').catch(() => {});
        }
        resetInfiniteRadioSession({ clearPersistedHomeCache: true });
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      } finally {
        setCalibratingArtist(null);
      }
    }
  };

  const totalLikesCount = user ? Math.max(firestoreLikesCount, likedTrackIds.length) : likedTrackIds.length;

  return (
    <View style={[styles.container, { backgroundColor: palette.baseBg, paddingTop: insets.top + 6 }]}>
      {/* ── Ambient Liquid Gradient Background ── */}
      <View style={StyleSheet.absoluteFill} pointerEvents="none">
        <View style={[StyleSheet.absoluteFill, { backgroundColor: palette.baseBg }]} />
        <LinearGradient
          colors={palette.orbTop}
          start={{ x: 0.1, y: 0 }}
          end={{ x: 0.85, y: 0.75 }}
          style={styles.ambientTop}
        />
        <LinearGradient
          colors={palette.orbBottom}
          start={{ x: 0.2, y: 0.3 }}
          end={{ x: 0.9, y: 1 }}
          style={styles.ambientBottom}
        />
        <BlurView intensity={30} tint={isDark ? 'dark' : 'light'} style={StyleSheet.absoluteFill} />
      </View>

      {/* ── Top Liquid Glass Bar ── */}
      <View style={[styles.topBar, { flexDirection: rowDirection }]}>
        <TouchableOpacity
          activeOpacity={0.75}
          onPress={() => {
            Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
            navigation.goBack();
          }}
        >
          <LiquidGlassSurface
            glassStyle="regular"
            isDark={isDark}
            isInteractive
            borderRadius={20}
            style={[styles.topGlassBtn, { borderColor: palette.pillBorder }]}
          >
            <Ionicons
              name={isAr ? 'chevron-forward' : 'chevron-back'}
              size={22}
              color={palette.textPrimary}
            />
          </LiquidGlassSurface>
        </TouchableOpacity>

        <Text style={[styles.topBarTitle, { color: palette.textPrimary, writingDirection }]}>{t.title}</Text>

        <View style={{ flexDirection: rowDirection, alignItems: 'center', gap: 8 }}>
          <TouchableOpacity
            activeOpacity={0.75}
            onPress={() => {
              Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
              toggleTheme();
            }}
          >
            <LiquidGlassSurface
              glassStyle="regular"
              isDark={isDark}
              isInteractive
              borderRadius={20}
              style={[styles.topGlassBtn, { borderColor: palette.pillBorder }]}
            >
              <Ionicons
                name={isDark ? 'sunny-outline' : 'moon-outline'}
                size={20}
                color={isDark ? '#F59E0B' : '#6366F1'}
              />
            </LiquidGlassSurface>
          </TouchableOpacity>

          <TouchableOpacity
            activeOpacity={0.75}
            onPress={() => {
              Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
              navigation.navigate('Settings');
            }}
          >
            <LiquidGlassSurface
              glassStyle="regular"
              isDark={isDark}
              isInteractive
              borderRadius={20}
              style={[styles.topGlassBtn, { borderColor: palette.pillBorder }]}
            >
              <Ionicons name="settings-outline" size={20} color={palette.textPrimary} />
            </LiquidGlassSurface>
          </TouchableOpacity>
        </View>
      </View>

      <ScrollView
        scrollEventThrottle={16}
        onScroll={onDockScroll}
        contentContainerStyle={[
          styles.scrollContainer,
          { paddingBottom: miniPlayerBottomGap + 24 },
        ]}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            tintColor={palette.textPrimary}
          />
        }
      >
        {/* ── 1. Identity / Guest Hero Card (Apple Liquid Glass) ── */}
        {!user ? (
          <LiquidGlassSurface
            glassStyle="regular"
            isDark={isDark}
            isInteractive={false}
            borderRadius={28}
            style={[
              styles.heroCard,
              {
                backgroundColor: palette.cardBg,
                borderColor: palette.cardBorder,
                borderTopColor: palette.cardTopBorder,
              },
            ]}
          >
            <View style={[styles.guestHeaderRow, { flexDirection: rowDirection }]}>
              <LinearGradient
                colors={avatarPreset.colors}
                start={{ x: 0, y: 0 }}
                end={{ x: 1, y: 1 }}
                style={styles.appleAvatarOrb}
              >
                <Text style={styles.appleAvatarEmoji}>{avatarPreset.emoji}</Text>
              </LinearGradient>

              <View style={[styles.identityDetails, { alignItems: isAr ? 'flex-end' : 'flex-start' }]}>
                <Text style={[styles.profileName, { color: palette.textPrimary, textAlign, writingDirection }]}>
                  {t.guestProfile}
                </Text>
                <View style={[styles.guestBadgePill, { flexDirection: rowDirection }]}>
                  <View style={styles.guestBadgeDot} />
                  <Text style={[styles.guestBadgeTxt, { color: palette.accentBlue, writingDirection }]}>
                    {t.guestMode}
                  </Text>
                </View>
              </View>
            </View>

            <View style={styles.guestActionsCol}>
              <TouchableOpacity
                onPress={() => navigation.navigate('Auth', { screen: 'Login' })}
                activeOpacity={0.85}
              >
                <LiquidGlassSurface
                  glassStyle="regular"
                  isDark={isDark}
                  isInteractive
                  tintColor="rgba(56, 189, 248, 0.45)"
                  borderRadius={20}
                  style={styles.primaryPillGlass}
                >
                  <LinearGradient
                    colors={['#38BDF8', '#0284C7']}
                    start={{ x: 0.1, y: 0 }}
                    end={{ x: 0.9, y: 1 }}
                    style={[styles.pillGradient, { flexDirection: rowDirection }]}
                  >
                    <Ionicons name="logo-google" size={17} color="#FFFFFF" />
                    <Text style={[styles.primaryPillTxt, { writingDirection }]}>{t.signIn}</Text>
                  </LinearGradient>
                </LiquidGlassSurface>
              </TouchableOpacity>
              <Text style={[styles.guestSubHintTxt, { color: palette.textSecondary, textAlign, writingDirection }]}>
                {t.guestSubHint}
              </Text>
            </View>
          </LiquidGlassSurface>
        ) : (
          <LiquidGlassSurface
            glassStyle="regular"
            isDark={isDark}
            isInteractive={false}
            borderRadius={28}
            style={[
              styles.heroCard,
              {
                backgroundColor: palette.cardBg,
                borderColor: palette.cardBorder,
                borderTopColor: palette.cardTopBorder,
              },
            ]}
          >
            <View style={[styles.identityRow, { flexDirection: rowDirection }]}>
              <TouchableOpacity
                activeOpacity={displayUser?.avatar_url ? 0.95 : 0.8}
                disabled={Boolean(displayUser?.avatar_url)}
                onPress={handleRandomizeAvatar}
              >
                {displayUser?.avatar_url ? (
                  <Image
                    source={{ uri: displayUser.avatar_url }}
                    style={styles.avatarPhoto}
                    contentFit="cover"
                    cachePolicy="memory-disk"
                  />
                ) : (
                  <>
                    <LinearGradient
                      colors={avatarPreset.colors}
                      start={{ x: 0, y: 0 }}
                      end={{ x: 1, y: 1 }}
                      style={styles.appleAvatarOrbLarge}
                    >
                      <Text style={styles.appleAvatarEmojiLarge}>{avatarPreset.emoji}</Text>
                    </LinearGradient>
                    <View style={styles.shufflePill}>
                      <Ionicons name="sparkles" size={11} color="#FFFFFF" />
                    </View>
                  </>
                )}
              </TouchableOpacity>

              <View style={[styles.identityDetails, { alignItems: isAr ? 'flex-end' : 'flex-start' }]}>
                <Text style={[styles.profileName, { color: palette.textPrimary, textAlign, writingDirection }]} numberOfLines={1}>
                  {displayUser?.full_name || 'A7 Music'}
                </Text>
                <Text style={[styles.profileHandle, { color: palette.textSecondary }]} numberOfLines={1}>
                  {displayUser?.email || `@${displayUser?.username || 'user'}`}
                </Text>
              </View>
            </View>

            <TouchableOpacity
              onPress={() => {
                setEditFullName(displayUser?.full_name || '');
                setShowEdit(true);
              }}
              activeOpacity={0.8}
              style={{ marginTop: 16 }}
            >
              <LiquidGlassSurface
                glassStyle="regular"
                isDark={isDark}
                isInteractive
                borderRadius={18}
                style={[
                  styles.editProfilePill,
                  {
                    backgroundColor: palette.inputBg,
                    borderColor: palette.pillBorder,
                    flexDirection: rowDirection,
                  },
                ]}
              >
                <Ionicons name="create-outline" size={16} color={palette.textPrimary} />
                <Text style={[styles.editProfileTxt, { color: palette.textPrimary, writingDirection }]}>
                  {t.editNameBtn}
                </Text>
              </LiquidGlassSurface>
            </TouchableOpacity>
          </LiquidGlassSurface>
        )}

        {/* ── 2. Three Clean Liquid Glass Info Cards ── */}
        <View style={[styles.infoCardsGrid, { flexDirection: rowDirection }]}>
          {/* Card 1: Listening Time */}
          <LiquidGlassSurface
            glassStyle="regular"
            isDark={isDark}
            isInteractive={false}
            borderRadius={22}
            style={[
              styles.infoCard,
              {
                backgroundColor: palette.cardBg,
                borderColor: palette.cardBorder,
                borderTopColor: palette.cardTopBorder,
                alignItems: isAr ? 'flex-end' : 'flex-start',
              },
            ]}
          >
            <View style={[styles.infoIconWrap, { backgroundColor: 'rgba(0, 122, 255, 0.14)' }]}>
              <Ionicons name="time-outline" size={20} color={palette.accentBlue} />
            </View>
            <Text style={[styles.infoLabel, { color: palette.textSecondary, writingDirection }]}>{t.listeningTime}</Text>
            <Text style={[styles.infoValue, { color: palette.accentBlue, writingDirection }]} numberOfLines={1}>
              {formatMinutesAndSeconds(listeningSeconds, isAr)}
            </Text>
          </LiquidGlassSurface>

          {/* Card 2: Liked Music Count */}
          <LiquidGlassSurface
            glassStyle="regular"
            isDark={isDark}
            isInteractive={false}
            borderRadius={22}
            style={[
              styles.infoCard,
              {
                backgroundColor: palette.cardBg,
                borderColor: palette.cardBorder,
                borderTopColor: palette.cardTopBorder,
                alignItems: isAr ? 'flex-end' : 'flex-start',
              },
            ]}
          >
            <View style={[styles.infoIconWrap, { backgroundColor: 'rgba(236, 72, 153, 0.14)' }]}>
              <Ionicons name="heart" size={20} color={palette.accentPink} />
            </View>
            <Text style={[styles.infoLabel, { color: palette.textSecondary, writingDirection }]}>{t.likes}</Text>
            <Text style={[styles.infoValue, { color: palette.accentPink, writingDirection }]} numberOfLines={1}>
              {totalLikesCount} {t.songUnit}
            </Text>
          </LiquidGlassSurface>
        </View>

        {/* Card 3: Account Status */}
        <LiquidGlassSurface
          glassStyle="regular"
          isDark={isDark}
          isInteractive={false}
          borderRadius={22}
          style={[
            styles.wideInfoCard,
            {
              backgroundColor: palette.cardBg,
              borderColor: palette.cardBorder,
              borderTopColor: palette.cardTopBorder,
              flexDirection: rowDirection,
            },
          ]}
        >
          <View style={[styles.wideCardRight, { flexDirection: rowDirection }]}>
            <View style={[styles.infoIconWrap, { backgroundColor: 'rgba(52, 199, 89, 0.14)' }]}>
              <Ionicons
                name={user ? 'shield-checkmark-outline' : 'person-outline'}
                size={20}
                color={palette.accentGreen}
              />
            </View>
            <View style={{ alignItems: isAr ? 'flex-end' : 'flex-start' }}>
              <Text style={[styles.infoLabel, { color: palette.textSecondary, writingDirection }]}>{t.accountStatus}</Text>
              <Text style={[styles.wideInfoValue, { color: palette.textPrimary, textAlign, writingDirection }]}>
                {user ? `${t.signedInStatus} (@${displayUser?.username || 'user'})` : t.guestStatus}
              </Text>
            </View>
          </View>
          <Ionicons
            name={user ? 'checkmark-circle' : isAr ? 'chevron-back' : 'chevron-forward'}
            size={20}
            color={user ? palette.accentGreen : palette.textMuted}
          />
        </LiquidGlassSurface>

        {/* Card 4: YouTube Link Importer & Artist Taste Calibration (Zero OAuth Verification Friction) */}
        <LiquidGlassSurface
          glassStyle="regular"
          isDark={isDark}
          isInteractive={false}
          borderRadius={22}
          style={[
            styles.ytCard,
            {
              backgroundColor: palette.cardBg,
              borderColor: palette.cardBorder,
              borderTopColor: palette.cardTopBorder,
            },
          ]}
        >
          <View style={[styles.ytHeaderRow, { flexDirection: rowDirection }]}>
            <View style={[styles.wideCardRight, { flexDirection: rowDirection, flex: 1 }]}>
              <View style={[styles.infoIconWrap, { backgroundColor: 'rgba(56, 189, 248, 0.16)' }]}>
                <Ionicons name="sparkles" size={20} color="#38BDF8" />
              </View>
              <View style={{ flex: 1, alignItems: isAr ? 'flex-end' : 'flex-start' }}>
                <Text style={[styles.infoLabel, { color: palette.textSecondary, writingDirection }]}>
                  {t.tasteCardTitle}
                </Text>
                <Text
                  style={[styles.wideInfoValue, { color: palette.textPrimary, textAlign, writingDirection }]}
                  numberOfLines={2}
                >
                  {user && (!youtubeProfile || youtubeProfile.syncStatus !== 'synced')
                    ? t.ytScopeMissing
                    : t.tasteCardSub}
                </Text>
              </View>
            </View>
          </View>

          {user && youtubeProfile && youtubeProfile.syncStatus === 'synced' ? (
            <View style={[styles.ytStatsRow, { flexDirection: rowDirection }]}>
              <View style={[styles.ytStatChip, { backgroundColor: palette.inputBg, borderColor: palette.pillBorder }]}>
                <Text style={[styles.ytStatChipTxt, { color: palette.textPrimary, writingDirection }]}>
                  {youtubeProfile.likedMusicTracks.length} {isAr ? 'موسيقى معجب بها' : 'Liked'}
                </Text>
              </View>
              <View style={[styles.ytStatChip, { backgroundColor: palette.inputBg, borderColor: palette.pillBorder }]}>
                <Text style={[styles.ytStatChipTxt, { color: palette.textPrimary, writingDirection }]}>
                  {youtubeProfile.subscribedArtists.length} {isAr ? 'فنانون' : 'Artists'}
                </Text>
              </View>
              <View style={[styles.ytStatChip, { backgroundColor: palette.inputBg, borderColor: palette.pillBorder }]}>
                <Text style={[styles.ytStatChipTxt, { color: palette.textPrimary, writingDirection }]}>
                  {youtubeProfile.playlists.length} {isAr ? 'قوائم' : 'Playlists'}
                </Text>
              </View>
            </View>
          ) : null}

          {user ? (
            <TouchableOpacity
              onPress={async () => {
                Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                await syncYouTubeNow({ promptReauthIfMissingScope: true });
              }}
              disabled={youtubeSyncing}
              activeOpacity={0.82}
              style={{ marginTop: 14 }}
            >
              <LiquidGlassSurface
                glassStyle="regular"
                isDark={isDark}
                isInteractive
                borderRadius={16}
                style={[
                  styles.editProfilePill,
                  {
                    backgroundColor: 'rgba(56, 189, 248, 0.16)',
                    borderColor: 'rgba(56, 189, 248, 0.36)',
                    flexDirection: rowDirection,
                  },
                ]}
              >
                {youtubeSyncing ? (
                  <ActivityIndicator size="small" color="#38BDF8" />
                ) : (
                  <Ionicons name="logo-youtube" size={17} color="#38BDF8" />
                )}
                <Text style={[styles.editProfileTxt, { color: '#38BDF8', writingDirection }]}>
                  {youtubeSyncing ? t.ytSyncing : t.ytSyncNow}
                </Text>
              </LiquidGlassSurface>
            </TouchableOpacity>
          ) : null}

          <TouchableOpacity
            onPress={() => {
              Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
              setShowYtImport(true);
            }}
            activeOpacity={0.82}
            style={{ marginTop: user ? 10 : 14 }}
          >
            <LiquidGlassSurface
              glassStyle="regular"
              isDark={isDark}
              isInteractive
              borderRadius={16}
              style={[
                styles.editProfilePill,
                {
                  backgroundColor: 'rgba(56, 189, 248, 0.14)',
                  borderColor: 'rgba(56, 189, 248, 0.32)',
                  flexDirection: rowDirection,
                },
              ]}
            >
              <Ionicons name="link-outline" size={17} color="#38BDF8" />
              <Text style={[styles.editProfileTxt, { color: '#38BDF8', writingDirection }]}>
                {t.importYtBtn}
              </Text>
            </LiquidGlassSurface>
          </TouchableOpacity>

          <TouchableOpacity
            onPress={() => {
              Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
              setShowArtistPicker(true);
            }}
            activeOpacity={0.82}
            style={{ marginTop: 10 }}
          >
            <LiquidGlassSurface
              glassStyle="regular"
              isDark={isDark}
              isInteractive
              borderRadius={16}
              style={[
                styles.editProfilePill,
                {
                  backgroundColor: palette.inputBg,
                  borderColor: palette.pillBorder,
                  flexDirection: rowDirection,
                },
              ]}
            >
              <Ionicons name="mic-outline" size={16} color={palette.textPrimary} />
              <Text style={[styles.editProfileTxt, { color: palette.textPrimary, writingDirection }]}>
                {t.pickArtistsBtn}
              </Text>
            </LiquidGlassSurface>
          </TouchableOpacity>
        </LiquidGlassSurface>
      </ScrollView>

      {/* ── Edit Profile Bottom Sheet (Full Name Only, Username Fixed) ── */}
      <DynamicBottomSheet
        ref={editSheetRef}
        isVisible={showEdit}
        onClose={() => setShowEdit(false)}
        title={t.editSheetTitle}
        initialSnap={0.5}
      >
        <View style={[styles.editSheetContent, { paddingBottom: insets.bottom + 20 }]}>
          <View style={styles.inputGroup}>
            <Text style={[styles.inputLabel, { color: palette.textSecondary, textAlign, writingDirection }]}>
              {t.fullNameLabel}
            </Text>
            <TextInput
              style={[
                styles.textInput,
                {
                  color: palette.textPrimary,
                  backgroundColor: palette.inputBg,
                  borderColor: palette.inputBorder,
                  textAlign,
                  writingDirection,
                },
              ]}
              value={editFullName}
              onChangeText={setEditFullName}
              placeholder={t.fullNamePlaceholder}
              placeholderTextColor={palette.textMuted}
            />
          </View>

          <View style={styles.inputGroup}>
            <Text style={[styles.inputLabel, { color: palette.textSecondary, textAlign, writingDirection }]}>
              {t.usernameFixedLabel}
            </Text>
            <View
              style={[
                styles.fixedUsernameBox,
                {
                  backgroundColor: palette.inputBg,
                  borderColor: palette.inputBorder,
                  flexDirection: rowDirection,
                },
              ]}
            >
              <Ionicons name="lock-closed-outline" size={16} color={palette.textMuted} />
              <Text style={[styles.fixedUsernameTxt, { color: palette.textSecondary }]}>
                @{displayUser?.username || 'user'}
              </Text>
            </View>
          </View>

          <TouchableOpacity
            style={[styles.saveBtnOuter, saving && { opacity: 0.65 }]}
            onPress={handleSaveProfile}
            disabled={saving}
            activeOpacity={0.86}
          >
            <LiquidGlassSurface
              glassStyle="regular"
              isDark={isDark}
              isInteractive
              tintColor="rgba(0, 122, 255, 0.45)"
              borderRadius={24}
              style={styles.saveBtnGlass}
            >
              <LinearGradient
                colors={[
                  'rgba(255, 255, 255, 0.26)',
                  'rgba(56, 189, 248, 0.24)',
                  'rgba(0, 122, 255, 0.45)',
                ]}
                start={{ x: 0.1, y: 0 }}
                end={{ x: 0.9, y: 1 }}
                style={styles.saveBtnGradient}
              >
                <Text style={[styles.saveBtnTxt, { writingDirection }]}>
                  {saving ? t.saving : t.saveChanges}
                </Text>
              </LinearGradient>
            </LiquidGlassSurface>
          </TouchableOpacity>
        </View>
      </DynamicBottomSheet>

      {/* ── Bottom Sheet: Public YouTube Playlist Importer ── */}
      <DynamicBottomSheet
        ref={ytImportSheetRef}
        isVisible={showYtImport}
        onClose={() => setShowYtImport(false)}
        title={t.importSheetTitle}
        initialSnap={0.55}
      >
        <View style={[styles.editSheetContent, { paddingBottom: insets.bottom + 20 }]}>
          <Text style={[styles.importHintTxt, { color: palette.textSecondary, textAlign, writingDirection }]}>
            {t.importHint}
          </Text>
          <View style={styles.inputGroup}>
            <TextInput
              style={[
                styles.textInput,
                {
                  color: palette.textPrimary,
                  backgroundColor: palette.inputBg,
                  borderColor: palette.inputBorder,
                  textAlign: 'left',
                  writingDirection: 'ltr',
                },
              ]}
              value={ytUrlInput}
              onChangeText={setYtUrlInput}
              placeholder={t.importPlaceholder}
              placeholderTextColor={palette.textMuted}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
            />
          </View>

          <TouchableOpacity
            style={[styles.saveBtnOuter, importingYt && { opacity: 0.65 }]}
            onPress={handleImportYouTubePlaylist}
            disabled={importingYt}
            activeOpacity={0.86}
          >
            <LiquidGlassSurface
              glassStyle="regular"
              isDark={isDark}
              isInteractive
              tintColor="rgba(56, 189, 248, 0.45)"
              borderRadius={24}
              style={styles.saveBtnGlass}
            >
              <LinearGradient
                colors={['#38BDF8', '#0284C7']}
                start={{ x: 0.1, y: 0 }}
                end={{ x: 0.9, y: 1 }}
                style={styles.saveBtnGradient}
              >
                <Text style={[styles.saveBtnTxt, { writingDirection }]}>
                  {importingYt ? t.importing : t.importAction}
                </Text>
              </LinearGradient>
            </LiquidGlassSurface>
          </TouchableOpacity>
        </View>
      </DynamicBottomSheet>

      {/* ── Bottom Sheet: Pick Favorite Artists (Zero-Verification Taste Calibration) ── */}
      <DynamicBottomSheet
        ref={artistPickerSheetRef}
        isVisible={showArtistPicker}
        onClose={() => setShowArtistPicker(false)}
        title={t.artistSheetTitle}
        initialSnap={0.75}
      >
        <View style={[styles.editSheetContent, { paddingBottom: insets.bottom + 24 }]}>
          <View style={styles.inputGroup}>
            <TextInput
              style={[
                styles.textInput,
                {
                  color: palette.textPrimary,
                  backgroundColor: palette.inputBg,
                  borderColor: palette.inputBorder,
                  textAlign,
                  writingDirection,
                },
              ]}
              value={artistQuery}
              onChangeText={handleSearchArtistsForTaste}
              placeholder={t.artistSearchPlaceholder}
              placeholderTextColor={palette.textMuted}
              autoCapitalize="none"
              autoCorrect={false}
            />
          </View>

          {searchingArtists ? (
            <ActivityIndicator size="small" color="#38BDF8" style={{ marginVertical: 12 }} />
          ) : null}

          {artistQuery.trim().length >= 2 && artistResults.length > 0 ? (
            <View style={{ gap: 8 }}>
              <Text style={[styles.inputLabel, { color: palette.textSecondary, textAlign, writingDirection }]}>
                {t.searchResultsLabel}
              </Text>
              {artistResults.map((art) => {
                const isFollowed =
                  (art.channelId ? followedArtistIds.includes(art.channelId) : false) ||
                  followedArtists.some((f) => f.name.toLowerCase() === art.name.toLowerCase());
                return (
                  <TouchableOpacity
                    key={art.channelId || art.name}
                    activeOpacity={0.8}
                    onPress={() => handleToggleTasteArtist(art.name, art.channelId, art.avatar)}
                    style={[
                      styles.artistPickRow,
                      {
                        backgroundColor: isFollowed ? 'rgba(56, 189, 248, 0.14)' : palette.inputBg,
                        borderColor: isFollowed ? 'rgba(56, 189, 248, 0.4)' : palette.pillBorder,
                        flexDirection: rowDirection,
                      },
                    ]}
                  >
                    <Image
                      source={{ uri: art.avatar }}
                      style={styles.artistPickAvatar}
                      contentFit="cover"
                    />
                    <Text
                      style={[styles.artistPickName, { color: palette.textPrimary, textAlign, writingDirection }]}
                      numberOfLines={1}
                    >
                      {art.name}
                    </Text>
                    {calibratingArtist === art.name ? (
                      <ActivityIndicator size="small" color="#38BDF8" />
                    ) : (
                      <Ionicons
                        name={isFollowed ? 'checkmark-circle' : 'add-circle-outline'}
                        size={22}
                        color={isFollowed ? '#38BDF8' : palette.textMuted}
                      />
                    )}
                  </TouchableOpacity>
                );
              })}
            </View>
          ) : (
            <View>
              <Text style={[styles.inputLabel, { color: palette.textSecondary, textAlign, writingDirection }]}>
                {t.starterLabel}
              </Text>
              <View style={[styles.ytStatsRow, { flexDirection: rowDirection }]}>
                {STARTER_TASTE_ARTISTS.map((name) => {
                  const chipId = `art-${name.toLowerCase().replace(/[^a-z0-9]/g, '_')}`;
                  const isFollowed =
                    followedArtistIds.includes(chipId) ||
                    followedArtists.some((f) => f.name.toLowerCase() === name.toLowerCase());
                  return (
                    <TouchableOpacity
                      key={name}
                      activeOpacity={0.8}
                      onPress={() => handleToggleTasteArtist(name)}
                      style={[
                        styles.starterChip,
                        {
                          backgroundColor: isFollowed ? 'rgba(56, 189, 248, 0.2)' : palette.inputBg,
                          borderColor: isFollowed ? '#38BDF8' : palette.pillBorder,
                          flexDirection: rowDirection,
                        },
                      ]}
                    >
                      {calibratingArtist === name ? (
                        <ActivityIndicator size="small" color="#38BDF8" />
                      ) : (
                        <Ionicons
                          name={isFollowed ? 'checkmark-circle' : 'add-outline'}
                          size={15}
                          color={isFollowed ? '#38BDF8' : palette.textSecondary}
                        />
                      )}
                      <Text
                        style={[
                          styles.starterChipTxt,
                          { color: isFollowed ? '#38BDF8' : palette.textPrimary },
                        ]}
                      >
                        {name}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </View>
          )}
        </View>
      </DynamicBottomSheet>

      {loading && (
        <View style={styles.loaderOverlay}>
          <ActivityIndicator color="#007AFF" size="large" />
        </View>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  ambientTop: {
    position: 'absolute',
    top: -60,
    left: -50,
    width: 400,
    height: 400,
    borderRadius: 200,
  },
  ambientBottom: {
    position: 'absolute',
    bottom: -80,
    right: -50,
    width: 420,
    height: 420,
    borderRadius: 210,
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingBottom: 12,
  },
  topBarTitle: {
    fontSize: 19,
    fontWeight: '800',
    writingDirection: 'rtl',
  },
  topGlassBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    borderWidth: 1,
    justifyContent: 'center',
    alignItems: 'center',
    overflow: 'hidden',
  },
  scrollContainer: {
    paddingHorizontal: 16,
    paddingTop: 8,
  },
  heroCard: {
    borderRadius: 28,
    borderWidth: 1,
    padding: 20,
    marginBottom: 16,
    overflow: 'hidden',
    ...Platform.select({
      ios: {
        shadowColor: '#000000',
        shadowOffset: { width: 0, height: 12 },
        shadowOpacity: 0.2,
        shadowRadius: 24,
      },
      android: {
        elevation: 8,
      },
    }),
  },
  guestHeaderRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 14,
    marginBottom: 18,
  },
  identityRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 14,
  },
  appleAvatarOrb: {
    width: 56,
    height: 56,
    borderRadius: 28,
    justifyContent: 'center',
    alignItems: 'center',
  },
  appleAvatarEmoji: {
    fontSize: 26,
  },
  appleAvatarOrbLarge: {
    width: 68,
    height: 68,
    borderRadius: 34,
    overflow: 'hidden',
    justifyContent: 'center',
    alignItems: 'center',
  },
  appleAvatarEmojiLarge: {
    fontSize: 32,
  },
  avatarPhoto: {
    width: 68,
    height: 68,
    borderRadius: 34,
    overflow: 'hidden',
  },
  shufflePill: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: '#007AFF',
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 2,
    borderColor: '#FFFFFF',
  },
  identityDetails: {
    flex: 1,
    alignItems: 'flex-end',
  },
  profileName: {
    fontSize: 20,
    fontWeight: '800',
    marginBottom: 4,
    textAlign: 'right',
    writingDirection: 'rtl',
  },
  profileHandle: {
    fontSize: 14,
    fontWeight: '600',
  },
  guestBadgePill: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    backgroundColor: 'rgba(0, 122, 255, 0.12)',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 12,
    gap: 6,
  },
  guestBadgeDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: '#007AFF',
  },
  guestBadgeTxt: {
    fontSize: 12,
    fontWeight: '700',
    writingDirection: 'rtl',
  },
  guestActionsCol: {
    gap: 10,
  },
  guestSubHintTxt: {
    fontSize: 12,
    lineHeight: 17,
    fontWeight: '500',
  },
  ytCard: {
    marginTop: 12,
    borderRadius: 22,
    borderWidth: 1,
    padding: 16,
    overflow: 'hidden',
  },
  ytHeaderRow: {
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  ytStatsRow: {
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 12,
  },
  ytStatChip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 12,
    borderWidth: 1,
  },
  ytStatChipTxt: {
    fontSize: 12,
    fontWeight: '700',
  },
  guestActionsRow: {
    flexDirection: 'row-reverse',
    gap: 10,
  },
  actionHalf: {
    flex: 1,
  },
  primaryPillGlass: {
    borderRadius: 20,
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.36)',
    overflow: 'hidden',
  },
  pillGradient: {
    height: 46,
    flexDirection: 'row-reverse',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  primaryPillTxt: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '700',
    writingDirection: 'rtl',
  },
  secondaryPillGlass: {
    height: 46,
    borderRadius: 20,
    borderWidth: 1,
    flexDirection: 'row-reverse',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    overflow: 'hidden',
  },
  secondaryPillTxt: {
    fontSize: 13,
    fontWeight: '700',
    writingDirection: 'rtl',
  },
  editProfilePill: {
    height: 44,
    borderRadius: 18,
    borderWidth: 1,
    flexDirection: 'row-reverse',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    overflow: 'hidden',
  },
  editProfileTxt: {
    fontSize: 14,
    fontWeight: '700',
    writingDirection: 'rtl',
  },
  infoCardsGrid: {
    flexDirection: 'row-reverse',
    gap: 12,
    marginBottom: 12,
  },
  infoCard: {
    flex: 1,
    borderRadius: 22,
    borderWidth: 1,
    padding: 16,
    alignItems: 'flex-end',
    overflow: 'hidden',
  },
  infoIconWrap: {
    width: 38,
    height: 38,
    borderRadius: 12,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 10,
  },
  infoLabel: {
    fontSize: 13,
    fontWeight: '600',
    marginBottom: 4,
    writingDirection: 'rtl',
  },
  infoValue: {
    fontSize: 18,
    fontWeight: '800',
    writingDirection: 'rtl',
  },
  wideInfoCard: {
    borderRadius: 22,
    borderWidth: 1,
    padding: 16,
    flexDirection: 'row-reverse',
    alignItems: 'center',
    justifyContent: 'space-between',
    overflow: 'hidden',
  },
  wideCardRight: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 12,
  },
  wideInfoValue: {
    fontSize: 15,
    fontWeight: '700',
    textAlign: 'right',
    writingDirection: 'rtl',
  },
  editSheetContent: {
    paddingHorizontal: 20,
    paddingTop: 8,
  },
  inputGroup: {
    marginBottom: 16,
  },
  inputLabel: {
    fontSize: 13,
    fontWeight: '700',
    marginBottom: 8,
    textAlign: 'right',
    writingDirection: 'rtl',
  },
  textInput: {
    height: 50,
    borderRadius: 16,
    borderWidth: 1,
    paddingHorizontal: 14,
    fontSize: 15,
    fontWeight: '600',
    writingDirection: 'rtl',
  },
  fixedUsernameBox: {
    height: 50,
    borderRadius: 16,
    borderWidth: 1,
    paddingHorizontal: 14,
    flexDirection: 'row-reverse',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  fixedUsernameTxt: {
    fontSize: 15,
    fontWeight: '600',
  },
  saveBtnOuter: {
    marginTop: 8,
    borderRadius: 24,
    overflow: 'hidden',
  },
  saveBtnGlass: {
    borderRadius: 24,
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.36)',
    overflow: 'hidden',
  },
  saveBtnGradient: {
    height: 50,
    justifyContent: 'center',
    alignItems: 'center',
  },
  saveBtnTxt: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '700',
    writingDirection: 'rtl',
  },
  importHintTxt: {
    fontSize: 13.5,
    lineHeight: 20,
    fontWeight: '500',
    marginBottom: 14,
  },
  artistPickRow: {
    alignItems: 'center',
    gap: 12,
    borderWidth: 1,
    borderRadius: 16,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  artistPickAvatar: {
    width: 38,
    height: 38,
    borderRadius: 19,
  },
  artistPickName: {
    flex: 1,
    fontSize: 14.5,
    fontWeight: '700',
  },
  starterChip: {
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 999,
    borderWidth: 1,
  },
  starterChipTxt: {
    fontSize: 13.5,
    fontWeight: '700',
  },
  loaderOverlay: {
    ...StyleSheet.absoluteFill,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: 'rgba(0,0,0,0.18)',
  },
});

export default ProfileScreen;

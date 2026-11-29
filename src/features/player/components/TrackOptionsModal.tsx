import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from 'react-native';
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { BlurView } from 'expo-blur';
import { LinearGradient } from 'expo-linear-gradient';
import { GlassView, isLiquidGlassAvailable } from 'expo-glass-effect';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { CircularDownloadProgress } from '../../../components/CircularDownloadProgress';
import { cleanArtistName } from '../../../services/youtubeMusicService';
import type { Track } from '../../../store/useAudioStore';
import type { UserPlaylist } from '../../../services/firebaseMusicDb';

interface TrackOptionsModalProps {
  visible: boolean;
  onClose: () => void;
  currentTrack: Track;
  heroArtworkSources?: any;
  isDark: boolean;
  isAr: boolean;
  bottomInset: number;
  hasUser: boolean;
  isLiked?: boolean;
  isSavedInLibrary: boolean;
  isDownloading: boolean;
  isDownloaded: boolean;
  downloadProgress?: { status?: string; progress?: number } | null;
  downloadPct: number;
  resolvingAlbum: boolean;
  showPlaylistPicker: boolean;
  onTogglePlaylistPicker: () => void;
  loadingPlaylists: boolean;
  userPlaylists: UserPlaylist[];
  onGoToArtist: () => void;
  onGoToAlbum: () => void;
  onAddToLibrary: () => Promise<void>;
  onAddTrackToPlaylist: (pl: UserPlaylist) => void;
  onToggleLike?: () => void;
  onDownloadPress: () => void;
  onShare: () => void;
}

const POPOVER_SPRING = {
  stiffness: 420,
  damping: 30,
  mass: 0.72,
};

let nativeGlassSupportCache: boolean | null = null;
const supportsNativeGlass = (): boolean => {
  if (nativeGlassSupportCache !== null) return nativeGlassSupportCache;
  if (Platform.OS !== 'ios') {
    nativeGlassSupportCache = false;
    return false;
  }
  try {
    nativeGlassSupportCache =
      typeof isLiquidGlassAvailable === 'function' && isLiquidGlassAvailable();
  } catch {
    nativeGlassSupportCache = false;
  }
  return nativeGlassSupportCache;
};

/**
 * Apple Music iOS 26 Matte Liquid Glass Floating Popover Menu:
 * - Highly curved continuous squircle corners (borderRadius: 36)
 * - Balanced Gaussian frost + native Apple UIGlassEffect(.regular) with calibrated translucency
 *   so background artwork diffuses into soft saturated clouds without excessive window-clear transparency
 *   or flat opaque gray matte slabs.
 */
export const TrackOptionsModal: React.FC<TrackOptionsModalProps> = React.memo(
  ({
    visible,
    onClose,
    currentTrack,
    isAr,
    bottomInset,
    hasUser,
    isSavedInLibrary,
    isDownloading,
    isDownloaded,
    downloadProgress,
    downloadPct,
    resolvingAlbum,
    showPlaylistPicker,
    onTogglePlaylistPicker,
    loadingPlaylists,
    userPlaylists,
    onGoToArtist,
    onGoToAlbum,
    onAddToLibrary,
    onAddTrackToPlaylist,
    onDownloadPress,
    onShare,
  }) => {
    const { width: windowWidth, height: windowHeight } = useWindowDimensions();
    const isLandscape = windowWidth > windowHeight;
    const cardWidth = isLandscape
      ? Math.min(windowWidth * 0.44, 286)
      : Math.min(windowWidth - 48, 272);
    const maxCardHeight = Math.max(240, windowHeight - (isLandscape ? 32 : 120));
    const artistSubtitle = cleanArtistName(currentTrack?.artist || '');
    const albumSubtitle = currentTrack?.album || '';

    const [isRendered, setIsRendered] = useState(visible);
    const scale = useSharedValue(0.93);
    const opacity = useSharedValue(0);

    useEffect(() => {
      if (visible) {
        setIsRendered(true);
        scale.value = 0.93;
        opacity.value = 0;
        scale.value = withSpring(1, POPOVER_SPRING);
        opacity.value = withTiming(1, { duration: 170 });
      } else if (isRendered) {
        scale.value = withTiming(0.93, { duration: 150 });
        opacity.value = withTiming(0, { duration: 150 }, (finished?: boolean) => {
          if (finished) {
            runOnJS(setIsRendered)(false);
          }
        });
      }
    }, [visible, isRendered, scale, opacity]);

    const animatedCardStyle = useAnimatedStyle(() => ({
      opacity: opacity.value,
      transform: [{ scale: scale.value }],
    }));

    const animatedBackdropStyle = useAnimatedStyle(() => ({
      opacity: opacity.value,
    }));

    if (!isRendered) {
      return null;
    }

    const useNativeGlass = supportsNativeGlass();

    return (
      <View style={styles.overlayRoot} pointerEvents={visible ? 'box-none' : 'none'}>
        <Animated.View style={[StyleSheet.absoluteFill, animatedBackdropStyle]} pointerEvents="auto">
          <Pressable style={styles.backdrop} onPress={onClose} />
        </Animated.View>

        <View
          style={[
            styles.popoverAnchor,
            {
              justifyContent: 'center',
              alignItems: 'flex-end',
              paddingRight: isLandscape ? Math.max(bottomInset + 16, 32) : 20,
              paddingBottom: isLandscape ? 0 : Math.max(bottomInset, 16) + 28,
            },
          ]}
          pointerEvents="box-none"
        >
          <Animated.View
            style={[
              styles.cardShadow,
              { width: cardWidth, maxHeight: maxCardHeight },
              animatedCardStyle,
            ]}
          >
            <View style={styles.glassOuterShell}>
              {/* 1. Deep Frosted Gaussian Layer softening underlying cover details into milky color clouds */}
              <BlurView
                intensity={Platform.OS === 'ios' ? (useNativeGlass ? 46 : 74) : 44}
                tint={Platform.OS === 'ios' ? 'systemThinMaterialDark' : 'dark'}
                style={StyleSheet.absoluteFill}
              />

              {/* 2. Native Apple iOS 26 Regular Matte Liquid Glass Surface OR Calibrated Frosted Fallback */}
              {useNativeGlass ? (
                <GlassView
                  glassEffectStyle="regular"
                  isInteractive={false}
                  tintColor="rgba(26, 26, 30, 0.24)"
                  colorScheme="dark"
                  style={StyleSheet.absoluteFill}
                />
              ) : (
                <View style={[StyleSheet.absoluteFill, styles.fallbackMatteTint]} />
              )}

              {/* 3. Delicate Specular Glass Edge Kiss */}
              <LinearGradient
                colors={[
                  'rgba(255, 255, 255, 0.10)',
                  'rgba(255, 255, 255, 0.01)',
                  'rgba(0, 0, 0, 0.10)',
                ]}
                locations={[0, 0.45, 1]}
                start={{ x: 0.25, y: 0 }}
                end={{ x: 0.75, y: 1 }}
                style={StyleSheet.absoluteFill}
                pointerEvents="none"
              />

              <ScrollView
                bounces={false}
                showsVerticalScrollIndicator={false}
                contentContainerStyle={styles.scrollContent}
              >
                {/* ── Top 2-Column Quick Actions (Add to Library & Share) ── */}
                <View
                  style={[
                    styles.topActionGrid,
                    { flexDirection: isAr ? 'row-reverse' : 'row' },
                  ]}
                >
                  <TouchableOpacity
                    style={styles.topActionTile}
                    activeOpacity={0.72}
                    onPress={async () => {
                      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                      await onAddToLibrary();
                      onClose();
                    }}
                  >
                    <Ionicons
                      name={isSavedInLibrary ? 'checkmark-circle' : 'add-circle'}
                      size={26}
                      color={isSavedInLibrary ? '#34D399' : '#FFFFFF'}
                    />
                    <Text style={styles.topActionLabel} numberOfLines={1}>
                      {isSavedInLibrary
                        ? isAr
                          ? 'بالمكتبة'
                          : 'In Library'
                        : isAr
                          ? 'للمكتبة'
                          : 'Add to Library'}
                    </Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={styles.topActionTile}
                    activeOpacity={0.72}
                    onPress={() => {
                      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                      onClose();
                      onShare();
                    }}
                  >
                    <Ionicons name="share-outline" size={24} color="#FFFFFF" />
                    <Text style={styles.topActionLabel} numberOfLines={1}>
                      {isAr ? 'مشاركة' : 'Share'}
                    </Text>
                  </TouchableOpacity>
                </View>

                <View style={styles.divider} />

                {/* ── 1. Add to Playlist ── */}
                {hasUser && (
                  <>
                    <TouchableOpacity
                      style={[
                        styles.menuRow,
                        { flexDirection: isAr ? 'row-reverse' : 'row' },
                      ]}
                      activeOpacity={0.72}
                      onPress={onTogglePlaylistPicker}
                    >
                      <Ionicons name="list-outline" size={21} color="#FFFFFF" />
                      <Text
                        style={[
                          styles.menuRowTitle,
                          { textAlign: isAr ? 'right' : 'left' },
                        ]}
                      >
                        {isAr ? 'إضافة إلى قائمة تشغيل' : 'Add to Playlist'}
                      </Text>
                      <Ionicons
                        name={showPlaylistPicker ? 'chevron-up' : 'chevron-down'}
                        size={15}
                        color="rgba(255,255,255,0.68)"
                      />
                    </TouchableOpacity>

                    {showPlaylistPicker && (
                      <View style={styles.playlistSubList}>
                        {loadingPlaylists ? (
                          <ActivityIndicator
                            size="small"
                            color="#FFFFFF"
                            style={{ marginVertical: 6 }}
                          />
                        ) : userPlaylists.length === 0 ? (
                          <Text
                            style={[
                              styles.playlistEmptyTxt,
                              { textAlign: isAr ? 'right' : 'left' },
                            ]}
                          >
                            {isAr
                              ? 'لا توجد قوائم بعد — أنشئ واحدة من المكتبة'
                              : 'No playlists yet — create one in Library'}
                          </Text>
                        ) : (
                          userPlaylists.slice(0, 4).map((pl) => (
                            <TouchableOpacity
                              key={pl.id}
                              activeOpacity={0.72}
                              onPress={() => onAddTrackToPlaylist(pl)}
                              style={[
                                styles.playlistSubRow,
                                { flexDirection: isAr ? 'row-reverse' : 'row' },
                              ]}
                            >
                              <Ionicons name="musical-notes" size={15} color="#FFFFFF" />
                              <Text
                                style={[
                                  styles.playlistSubName,
                                  { textAlign: isAr ? 'right' : 'left' },
                                ]}
                                numberOfLines={1}
                              >
                                {pl.name}
                              </Text>
                              <Ionicons name="add" size={17} color="#FFFFFF" />
                            </TouchableOpacity>
                          ))
                        )}
                      </View>
                    )}

                    <View style={styles.divider} />
                  </>
                )}

                {/* ── 2. Download for Offline ── */}
                <TouchableOpacity
                  style={[
                    styles.menuRow,
                    { flexDirection: isAr ? 'row-reverse' : 'row' },
                  ]}
                  activeOpacity={0.72}
                  disabled={isDownloading}
                  onPress={() => {
                    onClose();
                    onDownloadPress();
                  }}
                >
                  {isDownloading ? (
                    <CircularDownloadProgress
                      status={
                        (downloadProgress?.status as 'probing' | 'downloading') ||
                        'downloading'
                      }
                      progress={downloadProgress?.progress || 0}
                      size={21}
                      activeColor="#0A84FF"
                      trackColor="rgba(255,255,255,0.22)"
                    />
                  ) : isDownloaded ? (
                    <CircularDownloadProgress
                      status="completed"
                      size={21}
                      completedColor="#30D158"
                    />
                  ) : (
                    <Ionicons
                      name="arrow-down-circle-outline"
                      size={21}
                      color="#FFFFFF"
                    />
                  )}
                  <Text
                    style={[
                      styles.menuRowTitle,
                      { textAlign: isAr ? 'right' : 'left' },
                    ]}
                  >
                    {isDownloading
                      ? isAr
                        ? `جاري التحميل... ${downloadPct}%`
                        : `Downloading... ${downloadPct}%`
                      : isDownloaded
                        ? isAr
                          ? 'إدارة التحميل'
                          : 'Manage Download'
                        : isAr
                          ? 'تحميل للاستماع أوفلاين'
                          : 'Download'}
                  </Text>
                </TouchableOpacity>

                <View style={styles.divider} />

                {/* ── 3. Go to Album ── */}
                <TouchableOpacity
                  style={[
                    styles.menuRow,
                    { flexDirection: isAr ? 'row-reverse' : 'row' },
                  ]}
                  activeOpacity={0.72}
                  disabled={resolvingAlbum}
                  onPress={onGoToAlbum}
                >
                  {resolvingAlbum ? (
                    <ActivityIndicator size="small" color="#FFFFFF" />
                  ) : (
                    <Ionicons name="albums-outline" size={21} color="#FFFFFF" />
                  )}
                  <View style={styles.menuRowTextCol}>
                    <Text
                      style={[
                        styles.menuRowTitle,
                        { textAlign: isAr ? 'right' : 'left' },
                      ]}
                    >
                      {isAr ? 'الانتقال إلى الألبوم' : 'Go to Album'}
                    </Text>
                    {albumSubtitle ? (
                      <Text
                        style={[
                          styles.menuRowSubtitle,
                          { textAlign: isAr ? 'right' : 'left' },
                        ]}
                        numberOfLines={1}
                      >
                        {albumSubtitle}
                      </Text>
                    ) : null}
                  </View>
                </TouchableOpacity>

                <View style={styles.divider} />

                {/* ── 4. Go to Artist ── */}
                <TouchableOpacity
                  style={[
                    styles.menuRow,
                    { flexDirection: isAr ? 'row-reverse' : 'row' },
                  ]}
                  activeOpacity={0.72}
                  onPress={onGoToArtist}
                >
                  <Ionicons name="mic-outline" size={21} color="#FFFFFF" />
                  <View style={styles.menuRowTextCol}>
                    <Text
                      style={[
                        styles.menuRowTitle,
                        { textAlign: isAr ? 'right' : 'left' },
                      ]}
                    >
                      {isAr ? 'الانتقال إلى الفنان' : 'Go to Artist'}
                    </Text>
                    {artistSubtitle ? (
                      <Text
                        style={[
                          styles.menuRowSubtitle,
                          { textAlign: isAr ? 'right' : 'left' },
                        ]}
                        numberOfLines={1}
                      >
                        {artistSubtitle}
                      </Text>
                    ) : null}
                  </View>
                </TouchableOpacity>
              </ScrollView>
            </View>
          </Animated.View>
        </View>
      </View>
    );
  }
);

const textLegibilityShadow = Platform.select({
  ios: {
    textShadowColor: 'rgba(0, 0, 0, 0.24)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 3,
  },
  default: {},
});

const styles = StyleSheet.create({
  overlayRoot: {
    ...StyleSheet.absoluteFill,
    zIndex: 100030,
    elevation: 40,
  },
  backdrop: {
    ...StyleSheet.absoluteFill,
    backgroundColor: 'rgba(0, 0, 0, 0.14)',
  },
  popoverAnchor: {
    flex: 1,
  },
  cardShadow: {
    borderRadius: 36,
    borderCurve: 'continuous',
    ...Platform.select({
      ios: {
        shadowColor: '#000000',
        shadowOffset: { width: 0, height: 16 },
        shadowOpacity: 0.34,
        shadowRadius: 28,
      },
      android: {
        elevation: 16,
      },
    }),
  },
  glassOuterShell: {
    borderRadius: 36,
    borderCurve: 'continuous',
    borderWidth: 0.75,
    borderColor: 'rgba(255, 255, 255, 0.24)',
    borderTopColor: 'rgba(255, 255, 255, 0.42)',
    overflow: 'hidden',
    backgroundColor: 'transparent',
  },
  fallbackMatteTint: {
    backgroundColor: 'rgba(24, 24, 28, 0.36)',
  },
  scrollContent: {
    paddingVertical: 4,
  },
  topActionGrid: {
    alignItems: 'center',
    paddingTop: 15,
    paddingBottom: 13,
    paddingHorizontal: 14,
  },
  topActionTile: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingVertical: 3,
  },
  topActionLabel: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '600',
    letterSpacing: -0.1,
    ...textLegibilityShadow,
  },
  divider: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: 'rgba(255, 255, 255, 0.15)',
    marginHorizontal: 20,
  },
  menuRow: {
    alignItems: 'center',
    gap: 13,
    paddingHorizontal: 20,
    paddingVertical: 13.5,
  },
  menuRowTextCol: {
    flex: 1,
  },
  menuRowTitle: {
    flex: 1,
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '500',
    letterSpacing: -0.2,
    ...textLegibilityShadow,
  },
  menuRowSubtitle: {
    color: 'rgba(255, 255, 255, 0.72)',
    fontSize: 13,
    fontWeight: '400',
    marginTop: 1,
    ...textLegibilityShadow,
  },
  playlistSubList: {
    paddingHorizontal: 18,
    paddingBottom: 10,
    gap: 6,
  },
  playlistEmptyTxt: {
    color: 'rgba(255, 255, 255, 0.72)',
    fontSize: 12.5,
    paddingVertical: 4,
  },
  playlistSubRow: {
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 14,
    backgroundColor: 'rgba(255, 255, 255, 0.14)',
  },
  playlistSubName: {
    flex: 1,
    color: '#FFFFFF',
    fontSize: 13.5,
    fontWeight: '600',
    ...textLegibilityShadow,
  },
});

export default TrackOptionsModal;

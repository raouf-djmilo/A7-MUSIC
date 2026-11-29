import React, { useCallback, useEffect, useState } from 'react';
import {
  FlatList,
  Platform,
  Pressable,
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
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { BlurView } from 'expo-blur';
import { LinearGradient } from 'expo-linear-gradient';
import { GlassView, isLiquidGlassAvailable } from 'expo-glass-effect';
import { Image } from 'expo-image';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { useAudioStore, Track } from '../../../store/useAudioStore';
import { cleanArtistName } from '../../../services/youtubeMusicService';
import { getUniversalStudioArtworkSource } from '../../../utils/artworkHelper';
import {
  AudioRouteInfo,
  isNativeSystemAudioAvailable,
  presentNativeRoutePickerAsync,
} from '../../../services/systemAudioService';

const SHEET_SPRING = {
  stiffness: 420,
  damping: 30,
  mass: 0.72,
};

let nativeGlassCache: boolean | null = null;
const supportsNativeGlass = (): boolean => {
  if (nativeGlassCache !== null) return nativeGlassCache;
  if (Platform.OS !== 'ios') {
    nativeGlassCache = false;
    return false;
  }
  try {
    nativeGlassCache =
      typeof isLiquidGlassAvailable === 'function' && isLiquidGlassAvailable();
  } catch {
    nativeGlassCache = false;
  }
  return nativeGlassCache;
};

const routeIconForKind = (kind: AudioRouteInfo['kind']): keyof typeof Ionicons.glyphMap => {
  switch (kind) {
    case 'bluetooth':
      return 'bluetooth';
    case 'airplay':
      return 'radio-outline';
    case 'headphones':
      return 'headset-outline';
    case 'car':
      return 'car-outline';
    case 'speaker':
    default:
      return 'phone-portrait-outline';
  }
};

interface AudioRouteSheetProps {
  visible: boolean;
  onClose: () => void;
  currentTrack: Track;
  heroArtworkSources?: any;
  routeInfo: AudioRouteInfo;
  bottomInset: number;
  isAr: boolean;
}

/**
 * Apple Music AirPlay / Audio Output & Embedded Device Volume Card (Images 3 & 4 style):
 * - Frosted Matte Liquid Glass rounded squircle card
 * - Track artwork & title header
 * - Active device pill with white interactive volume bar fill inside
 * - Native AVRoutePickerView trigger when compiled into iOS binary (.ipa)
 */
export const AudioRouteSheet: React.FC<AudioRouteSheetProps> = React.memo(
  ({
    visible,
    onClose,
    currentTrack,
    heroArtworkSources,
    routeInfo,
    bottomInset,
    isAr,
  }) => {
    const { width: windowWidth, height: windowHeight } = useWindowDimensions();
    const isLandscape = windowWidth > windowHeight;
    const cardWidth = isLandscape
      ? Math.min(windowWidth * 0.54, 420)
      : Math.min(windowWidth - 36, 360);

    const appVolume = useAudioStore((s) => s.appVolume);
    const setAppVolume = useAudioStore((s) => s.setAppVolume);
    const nativeReady = isNativeSystemAudioAvailable();

    const [isRendered, setIsRendered] = useState(visible);
    const [pillWidth, setPillWidth] = useState(cardWidth - 32);
    const visualVol = useSharedValue(appVolume);
    const isSliding = useSharedValue(0);
    const scale = useSharedValue(0.94);
    const opacity = useSharedValue(0);

    useEffect(() => {
      if (isSliding.value === 0) {
        visualVol.value = appVolume;
      }
    }, [appVolume, isSliding, visualVol]);

    useEffect(() => {
      if (visible) {
        setIsRendered(true);
        scale.value = 0.94;
        opacity.value = 0;
        scale.value = withSpring(1, SHEET_SPRING);
        opacity.value = withTiming(1, { duration: 170 });
      } else if (isRendered) {
        scale.value = withTiming(0.94, { duration: 150 });
        opacity.value = withTiming(0, { duration: 150 }, (finished?: boolean) => {
          if (finished) {
            runOnJS(setIsRendered)(false);
          }
        });
      }
    }, [visible, isRendered, scale, opacity]);

    const applyVol = useCallback(
      (v: number) => {
        setAppVolume(v);
      },
      [setAppVolume]
    );

    const pillPan = Gesture.Pan()
      .minDistance(0)
      .activeOffsetX([-2, 2])
      .onBegin((e) => {
        'worklet';
        if (pillWidth <= 0) return;
        isSliding.value = 1;
        const ratio = Math.max(0, Math.min(1, e.x / pillWidth));
        visualVol.value = ratio;
        runOnJS(applyVol)(ratio);
      })
      .onUpdate((e) => {
        'worklet';
        if (pillWidth <= 0) return;
        const ratio = Math.max(0, Math.min(1, e.x / pillWidth));
        visualVol.value = ratio;
        runOnJS(applyVol)(ratio);
      })
      .onEnd((e) => {
        'worklet';
        if (pillWidth <= 0) return;
        const ratio = Math.max(0, Math.min(1, e.x / pillWidth));
        visualVol.value = ratio;
        runOnJS(applyVol)(ratio);
      })
      .onFinalize(() => {
        'worklet';
        isSliding.value = 0;
      });

    const cardAnimStyle = useAnimatedStyle(() => ({
      opacity: opacity.value,
      transform: [{ scale: scale.value }],
    }));

    const backdropAnimStyle = useAnimatedStyle(() => ({
      opacity: opacity.value,
    }));

    const fillAnimStyle = useAnimatedStyle(() => ({
      width: `${Math.round(visualVol.value * 100)}%`,
    }));

    if (!isRendered) return null;
    const useNativeGlass = supportsNativeGlass();

    return (
      <View style={styles.overlayRoot} pointerEvents={visible ? 'box-none' : 'none'}>
        <Animated.View style={[StyleSheet.absoluteFill, backdropAnimStyle]} pointerEvents="auto">
          <Pressable style={styles.backdrop} onPress={onClose} />
        </Animated.View>

        <View
          style={[
            styles.anchorBottom,
            { paddingBottom: Math.max(bottomInset + 14, 26) },
          ]}
          pointerEvents="box-none"
        >
          <Animated.View style={[styles.cardShadow, { width: cardWidth }, cardAnimStyle]}>
            <View style={styles.glassShell}>
              <BlurView
                intensity={Platform.OS === 'ios' ? (useNativeGlass ? 46 : 74) : 44}
                tint={Platform.OS === 'ios' ? 'systemThinMaterialDark' : 'dark'}
                style={StyleSheet.absoluteFill}
              />
              {useNativeGlass ? (
                <GlassView
                  glassEffectStyle="regular"
                  isInteractive={false}
                  tintColor="rgba(26, 26, 30, 0.24)"
                  colorScheme="dark"
                  style={StyleSheet.absoluteFill}
                />
              ) : (
                <View style={[StyleSheet.absoluteFill, styles.fallbackTint]} />
              )}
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

              {/* ── Track Header matching Images 3 & 4 ── */}
              <View
                style={[
                  styles.routeHeader,
                  { flexDirection: isAr ? 'row-reverse' : 'row' },
                ]}
              >
                <Image
                  source={heroArtworkSources}
                  style={styles.routeThumb}
                  contentFit="cover"
                  cachePolicy="memory-disk"
                />
                <View style={styles.routeHeaderMeta}>
                  <Text
                    style={[
                      styles.routeTrackTitle,
                      { textAlign: isAr ? 'right' : 'left' },
                    ]}
                    numberOfLines={1}
                  >
                    {currentTrack.title}
                  </Text>
                  <Text
                    style={[
                      styles.routeTrackArtist,
                      { textAlign: isAr ? 'right' : 'left' },
                    ]}
                    numberOfLines={1}
                  >
                    {cleanArtistName(currentTrack.artist)}
                  </Text>
                </View>
                <Ionicons
                  name="cellular"
                  size={18}
                  color="rgba(255, 255, 255, 0.70)"
                />
              </View>

              {/* ── Active Output Device Pill with Integrated Volume Slider (Image 3 & 4 style) ── */}
              <GestureDetector gesture={pillPan}>
                <View
                  style={styles.deviceVolumePill}
                  onLayout={(e) => setPillWidth(e.nativeEvent.layout.width)}
                >
                  <Animated.View style={[styles.deviceVolumeFill, fillAnimStyle]} />

                  <View
                    style={[
                      styles.devicePillContent,
                      { flexDirection: isAr ? 'row-reverse' : 'row' },
                    ]}
                    pointerEvents="none"
                  >
                    <Ionicons
                      name={routeIconForKind(routeInfo.kind)}
                      size={19}
                      color="#121318"
                    />
                    <Text style={styles.devicePillTitle} numberOfLines={1}>
                      {routeInfo.portName}
                    </Text>
                    <View style={styles.checkBadge}>
                      <Ionicons name="checkmark" size={14} color="#121318" />
                    </View>
                  </View>
                </View>
              </GestureDetector>

              {/* ── Switch External Bluetooth / AirPlay Devices Action ── */}
              {nativeReady ? (
                <TouchableOpacity
                  activeOpacity={0.78}
                  onPress={() => {
                    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                    onClose();
                    presentNativeRoutePickerAsync().catch(() => {});
                  }}
                  style={styles.switchDeviceBtn}
                >
                  <Ionicons name="bluetooth" size={16} color="#FFFFFF" />
                  <Text style={styles.switchDeviceText}>
                    {isAr
                      ? 'تبديل الجهاز المتصل / AirPlay'
                      : 'Switch Speaker or Bluetooth Device'}
                  </Text>
                </TouchableOpacity>
              ) : (
                <View style={styles.otaNoticeBox}>
                  <Ionicons
                    name="information-circle-outline"
                    size={16}
                    color="rgba(255,255,255,0.72)"
                  />
                  <Text style={styles.otaNoticeText}>
                    {isAr
                      ? 'اسحب شريط الجهاز لضبط الصوت. عرض وتبديل أجهزة البلوتوث / AirPlay يتطلب بناء نسخة .ipa جديدة لتضمين وحدة الصوت المضافة.'
                      : 'Drag the device pill to adjust volume. Live Bluetooth/AirPlay device switching requires a fresh .ipa build to include the native route module.'}
                  </Text>
                </View>
              )}
            </View>
          </Animated.View>
        </View>
      </View>
    );
  }
);

interface PlayingQueueSheetProps {
  visible: boolean;
  onClose: () => void;
  bottomInset: number;
  isAr: boolean;
}

/**
 * Apple Music Liquid Glass Playing Next Queue Sheet:
 * Wired live to useAudioStore.queue and currentIndex.
 */
export const PlayingQueueSheet: React.FC<PlayingQueueSheetProps> = React.memo(
  ({ visible, onClose, bottomInset, isAr }) => {
    const { width: windowWidth, height: windowHeight } = useWindowDimensions();
    const isLandscape = windowWidth > windowHeight;
    const queue = useAudioStore((s) => s.queue);
    const currentIndex = useAudioStore((s) => s.currentIndex);
    const currentTrack = useAudioStore((s) => s.currentTrack);
    const playTrack = useAudioStore((s) => s.playTrack);
    const currentContextName = useAudioStore((s) => s.currentContextName);

    const cardWidth = isLandscape
      ? Math.min(windowWidth * 0.62, 460)
      : Math.min(windowWidth - 36, 368);
    const cardHeight = Math.min(windowHeight * (isLandscape ? 0.78 : 0.56), 440);

    const scale = useSharedValue(0.94);
    const opacity = useSharedValue(0);

    useEffect(() => {
      if (visible) {
        scale.value = 0.94;
        opacity.value = 0;
        scale.value = withSpring(1, SHEET_SPRING);
        opacity.value = withTiming(1, { duration: 150 });
      }
    }, [visible, scale, opacity]);

    const cardAnimStyle = useAnimatedStyle(() => ({
      opacity: opacity.value,
      transform: [{ scale: scale.value }],
    }));

    if (!visible) return null;
    const useNativeGlass = supportsNativeGlass();

    return (
      <View style={styles.overlayRoot} pointerEvents="box-none">
        <Pressable style={styles.backdrop} onPress={onClose} />

        <View
          style={[
            styles.anchorBottom,
            { paddingBottom: Math.max(bottomInset + 14, 24) },
          ]}
          pointerEvents="box-none"
        >
          <Animated.View
            style={[
              styles.cardShadow,
              { width: cardWidth, height: cardHeight },
              cardAnimStyle,
            ]}
          >
            <View style={[styles.glassShell, { flex: 1 }]}>
              <BlurView
                intensity={Platform.OS === 'ios' ? (useNativeGlass ? 46 : 74) : 44}
                tint={Platform.OS === 'ios' ? 'systemThinMaterialDark' : 'dark'}
                style={StyleSheet.absoluteFill}
              />
              {useNativeGlass ? (
                <GlassView
                  glassEffectStyle="regular"
                  isInteractive={false}
                  tintColor="rgba(24, 24, 28, 0.26)"
                  colorScheme="dark"
                  style={StyleSheet.absoluteFill}
                />
              ) : (
                <View style={[StyleSheet.absoluteFill, styles.fallbackTint]} />
              )}

              <View
                style={[
                  styles.queueHeader,
                  { flexDirection: isAr ? 'row-reverse' : 'row' },
                ]}
              >
                <View style={{ flex: 1 }}>
                  <Text
                    style={[
                      styles.queueTitle,
                      { textAlign: isAr ? 'right' : 'left' },
                    ]}
                  >
                    {isAr ? 'قائمة التشغيل' : 'Playing Next'}
                  </Text>
                  <Text
                    style={[
                      styles.queueSub,
                      { textAlign: isAr ? 'right' : 'left' },
                    ]}
                  >
                    {isAr ? `${queue.length} مقاطع` : `${queue.length} tracks`}
                  </Text>
                </View>
                <TouchableOpacity onPress={onClose} style={styles.queueCloseBtn}>
                  <Ionicons name="close" size={18} color="#FFFFFF" />
                </TouchableOpacity>
              </View>

              <FlatList
                data={queue}
                keyExtractor={(item, idx) => `${item.videoId || 'trk'}-${idx}`}
                initialScrollIndex={
                  currentIndex > 0 && currentIndex < queue.length ? currentIndex : undefined
                }
                getItemLayout={(_, index) => ({ length: 58, offset: 58 * index, index })}
                showsVerticalScrollIndicator={false}
                contentContainerStyle={styles.queueListContent}
                renderItem={({ item, index }) => {
                  const isActive =
                    index === currentIndex || item.videoId === currentTrack?.videoId;
                  const src = getUniversalStudioArtworkSource(
                    item.thumbnail,
                    item.title,
                    item.artist,
                    item.videoId
                  );
                  return (
                    <TouchableOpacity
                      activeOpacity={0.75}
                      onPress={() => {
                        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                        playTrack(item, queue, index, currentContextName || 'Queue');
                        onClose();
                      }}
                      style={[
                        styles.queueRow,
                        isActive && styles.queueRowActive,
                        { flexDirection: isAr ? 'row-reverse' : 'row' },
                      ]}
                    >
                      <Image
                        source={src}
                        style={styles.queueThumb}
                        contentFit="cover"
                        cachePolicy="memory-disk"
                      />
                      <View style={styles.queueRowMeta}>
                        <Text
                          style={[
                            styles.queueRowTitle,
                            isActive && { color: '#34D399' },
                            { textAlign: isAr ? 'right' : 'left' },
                          ]}
                          numberOfLines={1}
                        >
                          {item.title}
                        </Text>
                        <Text
                          style={[
                            styles.queueRowArtist,
                            { textAlign: isAr ? 'right' : 'left' },
                          ]}
                          numberOfLines={1}
                        >
                          {cleanArtistName(item.artist)}
                        </Text>
                      </View>
                      {isActive && (
                        <Ionicons name="volume-high" size={16} color="#34D399" />
                      )}
                    </TouchableOpacity>
                  );
                }}
              />
            </View>
          </Animated.View>
        </View>
      </View>
    );
  }
);

const styles = StyleSheet.create({
  overlayRoot: {
    ...StyleSheet.absoluteFill,
    zIndex: 100032,
    elevation: 42,
  },
  backdrop: {
    ...StyleSheet.absoluteFill,
    backgroundColor: 'rgba(0, 0, 0, 0.16)',
  },
  anchorBottom: {
    flex: 1,
    justifyContent: 'flex-end',
    alignItems: 'center',
  },
  cardShadow: {
    borderRadius: 34,
    borderCurve: 'continuous',
    ...Platform.select({
      ios: {
        shadowColor: '#000000',
        shadowOffset: { width: 0, height: 16 },
        shadowOpacity: 0.36,
        shadowRadius: 28,
      },
      android: {
        elevation: 18,
      },
    }),
  },
  glassShell: {
    borderRadius: 34,
    borderCurve: 'continuous',
    borderWidth: 0.75,
    borderColor: 'rgba(255, 255, 255, 0.24)',
    borderTopColor: 'rgba(255, 255, 255, 0.42)',
    overflow: 'hidden',
    backgroundColor: 'transparent',
    padding: 18,
    gap: 14,
  },
  fallbackTint: {
    backgroundColor: 'rgba(24, 24, 28, 0.38)',
  },
  routeHeader: {
    alignItems: 'center',
    gap: 12,
  },
  routeThumb: {
    width: 46,
    height: 46,
    borderRadius: 10,
    backgroundColor: 'rgba(255, 255, 255, 0.10)',
  },
  routeHeaderMeta: {
    flex: 1,
    gap: 2,
  },
  routeTrackTitle: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '700',
    letterSpacing: -0.2,
  },
  routeTrackArtist: {
    color: 'rgba(255, 255, 255, 0.68)',
    fontSize: 13,
    fontWeight: '400',
  },
  deviceVolumePill: {
    height: 54,
    borderRadius: 27,
    borderCurve: 'continuous',
    backgroundColor: 'rgba(255, 255, 255, 0.20)',
    overflow: 'hidden',
    position: 'relative',
    justifyContent: 'center',
  },
  deviceVolumeFill: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
    backgroundColor: 'rgba(255, 255, 255, 0.88)',
  },
  devicePillContent: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    gap: 10,
  },
  devicePillTitle: {
    flex: 1,
    color: '#121318',
    fontSize: 15,
    fontWeight: '600',
    letterSpacing: -0.2,
  },
  checkBadge: {
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: 'rgba(18, 19, 24, 0.14)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  switchDeviceBtn: {
    height: 42,
    borderRadius: 21,
    borderCurve: 'continuous',
    backgroundColor: 'rgba(255, 255, 255, 0.14)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.24)',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  switchDeviceText: {
    color: '#FFFFFF',
    fontSize: 13.5,
    fontWeight: '600',
  },
  otaNoticeBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 16,
    backgroundColor: 'rgba(255, 255, 255, 0.10)',
  },
  otaNoticeText: {
    flex: 1,
    color: 'rgba(255, 255, 255, 0.78)',
    fontSize: 11.5,
    lineHeight: 16,
  },
  queueHeader: {
    alignItems: 'center',
    gap: 10,
  },
  queueTitle: {
    color: '#FFFFFF',
    fontSize: 17,
    fontWeight: '700',
  },
  queueSub: {
    color: 'rgba(255, 255, 255, 0.62)',
    fontSize: 12.5,
    marginTop: 1,
  },
  queueCloseBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: 'rgba(255, 255, 255, 0.16)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  queueListContent: {
    paddingBottom: 6,
  },
  queueRow: {
    height: 58,
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 8,
    borderRadius: 14,
  },
  queueRowActive: {
    backgroundColor: 'rgba(255, 255, 255, 0.12)',
  },
  queueThumb: {
    width: 42,
    height: 42,
    borderRadius: 8,
    backgroundColor: 'rgba(255, 255, 255, 0.10)',
  },
  queueRowMeta: {
    flex: 1,
  },
  queueRowTitle: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '600',
  },
  queueRowArtist: {
    color: 'rgba(255, 255, 255, 0.62)',
    fontSize: 12,
    marginTop: 1,
  },
});

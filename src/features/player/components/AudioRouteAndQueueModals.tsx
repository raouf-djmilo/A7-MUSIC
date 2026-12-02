import React, { useEffect } from 'react';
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
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { BlurView } from 'expo-blur';
import { LinearGradient } from 'expo-linear-gradient';
import { GlassView, isLiquidGlassAvailable } from 'expo-glass-effect';
import { Image } from 'expo-image';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { useAudioStore } from '../../../store/useAudioStore';
import { cleanArtistName } from '../../../services/youtubeMusicService';
import { getUniversalStudioArtworkSource } from '../../../utils/artworkHelper';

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
                <View style={[styles.absoluteFillTint, styles.fallbackTint]} />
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
  absoluteFillTint: {
    ...StyleSheet.absoluteFill,
  },
  fallbackTint: {
    backgroundColor: 'rgba(24, 24, 28, 0.38)',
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

import React, { useState, useEffect, useMemo, memo } from 'react';
import { View, Text, StyleSheet, StyleProp, ViewStyle } from 'react-native';
import { Image, ImageContentFit } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import Svg, { Circle } from 'react-native-svg';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../../../theme/ThemeContext';
import {
  fetchSmartArtworkRecoveryAsync,
  sanitizeArtworkUrl,
} from '../../../utils/artworkHelper';

export interface CachedArtworkProps {
  /** Single image URL string */
  uri?: string | null;
  /** Direct source or cascade array (ImageSource[]) for multi-tier fallback */
  source?: any;
  /** Unique recyclingKey per card to eliminate flicker during fast scrolling */
  recyclingKey?: string;
  /** Semantic metadata enabling smart cover recovery & music-matched fallback covers */
  title?: string;
  artist?: string;
  videoId?: string;
  mediaType?: 'track' | 'album' | 'artist';
  /** Container dimensions and styling (width, height, flex) */
  style?: StyleProp<ViewStyle>;
  borderRadius?: number;
  contentFit?: ImageContentFit;
  isDark?: boolean;
  priority?: 'low' | 'normal' | 'high';
  allowDownscaling?: boolean;
  transition?: number;
  fallbackIcon?: keyof typeof Ionicons.glyphMap;
  fallbackIconSize?: number;
}

const getCoverMonogram = (title?: string, artist?: string): string => {
  const clean = (title || artist || '')
    .replace(/[\(\[\{].*?[\)\]\}]/g, '')
    .trim();
  if (!clean) return '';
  const words = clean.split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return `${words[0][0] || ''}${words[1][0] || ''}`.toUpperCase();
  }
  return clean.slice(0, 2).toUpperCase();
};

/**
 * State-Driven Sequential Cascade CachedArtwork (Exclusively expo-image)
 * - Tests every fallback URL tier cleanly without broken blanks.
 * - Automatically triggers smart catalog/YouTube recovery when URLs are empty or 404.
 * - Never renders dead flat grey boxes: renders a sleek music-DNA vinyl gradient card
 *   tied to the song/album metadata while recovering or when offline without artwork.
 */
export const CachedArtwork: React.FC<CachedArtworkProps> = memo(
  ({
    uri,
    source,
    recyclingKey,
    title,
    artist,
    videoId,
    mediaType = 'track',
    style,
    borderRadius = 8,
    contentFit = 'cover',
    isDark: isDarkProp,
    priority = 'high',
    allowDownscaling = true,
    transition = 120,
    fallbackIcon = 'musical-note',
    fallbackIconSize = 22,
  }) => {
    const { isDark: contextDark } = useTheme();
    const isDark = isDarkProp ?? contextDark;

    const [recoveredUri, setRecoveredUri] = useState<string | null>(null);

    const urls: string[] = useMemo(() => {
      const list: string[] = [];
      const seen = new Set<string>();

      const addUrl = (candidate: any) => {
        if (!candidate) return;
        if (typeof candidate === 'string') {
          const clean = sanitizeArtworkUrl(candidate);
          if (clean && !seen.has(clean)) {
            seen.add(clean);
            list.push(clean);
          }
        } else if (typeof candidate === 'object') {
          if (Array.isArray(candidate)) {
            candidate.forEach((item) => {
              const u = typeof item === 'object' && item?.uri ? item.uri : item;
              addUrl(u);
            });
          } else if (candidate.uri) {
            addUrl(candidate.uri);
          }
        }
      };

      if (recoveredUri) addUrl(recoveredUri);
      addUrl(source);
      addUrl(uri);
      return list;
    }, [source, uri, recoveredUri]);

    const [tierIndex, setTierIndex] = useState(0);
    const [hasError, setHasError] = useState(false);

    const urlsSignature = urls.join('|');
    const resetKey = `${recyclingKey || ''}::${urlsSignature}`;

    useEffect(() => {
      setTierIndex(0);
      setHasError(false);
    }, [resetKey]);

    // Clear recovered URI only when semantic identity changes
    const identityKey = `${recyclingKey || ''}::${videoId || ''}::${title || ''}::${artist || ''}`;
    useEffect(() => {
      setRecoveredUri(null);
    }, [identityKey]);

    const currentUri = urls[tierIndex] || null;
    const isExhausted = !currentUri || hasError;

    // Trigger smart catalog recovery after a 220ms settle debounce if URL was empty or all initial tiers failed
    useEffect(() => {
      if (!isExhausted || recoveredUri) return;
      if (!title && !artist && !videoId) return;

      let active = true;
      const timer = setTimeout(() => {
        if (!active) return;
        fetchSmartArtworkRecoveryAsync({
          title,
          artist,
          videoId,
          mediaType,
        })
          .then((found) => {
            if (active && found) {
              setRecoveredUri(found);
            }
          })
          .catch(() => {});
      }, 220);

      return () => {
        active = false;
        clearTimeout(timer);
      };
    }, [isExhausted, recoveredUri, title, artist, videoId, mediaType]);

    const handleTierError = () => {
      if (tierIndex < urls.length - 1) {
        setTierIndex((prev) => prev + 1);
      } else {
        setHasError(true);
      }
    };

    const neutralPlaceholderBg = isDark ? '#151821' : '#EBEEF4';
    const neutralFallbackGradient: [string, string] = isDark
      ? ['#1E2230', '#12141C']
      : ['#E6EAF2', '#D9DFEC'];

    const monogram = useMemo(() => getCoverMonogram(title, artist), [title, artist]);

    return (
      <View
        style={[
          styles.container,
          {
            borderRadius,
            backgroundColor: neutralPlaceholderBg,
          },
          style,
        ]}
      >
        {isExhausted ? (
          <View style={StyleSheet.absoluteFill}>
            <LinearGradient
              colors={neutralFallbackGradient}
              start={{ x: 0.1, y: 0 }}
              end={{ x: 0.9, y: 1 }}
              style={StyleSheet.absoluteFill}
            />
            <Svg
              width="100%"
              height="100%"
              viewBox="0 0 100 100"
              style={StyleSheet.absoluteFill}
            >
              <Circle
                cx={50}
                cy={50}
                r={36}
                stroke={isDark ? 'rgba(255,255,255,0.12)' : 'rgba(15,23,42,0.10)'}
                strokeWidth={1.5}
                fill="none"
              />
              <Circle
                cx={50}
                cy={50}
                r={22}
                stroke={isDark ? 'rgba(255,255,255,0.16)' : 'rgba(15,23,42,0.14)'}
                strokeWidth={1.2}
                fill={isDark ? 'rgba(0,0,0,0.18)' : 'rgba(255,255,255,0.35)'}
              />
            </Svg>
            <View style={styles.smartFallbackCenter} pointerEvents="none">
              {monogram ? (
                <Text
                  style={[
                    styles.smartMonogram,
                    {
                      fontSize: Math.max(13, Math.round(fallbackIconSize * 0.86)),
                      color: isDark ? 'rgba(255,255,255,0.88)' : 'rgba(15,23,42,0.78)',
                    },
                  ]}
                  numberOfLines={1}
                >
                  {monogram}
                </Text>
              ) : (
                <Ionicons
                  name={fallbackIcon}
                  size={fallbackIconSize}
                  color={isDark ? 'rgba(255,255,255,0.78)' : 'rgba(15,23,42,0.62)'}
                />
              )}
            </View>
          </View>
        ) : (
          <Image
            source={{ uri: currentUri }}
            recyclingKey={recyclingKey || currentUri}
            style={StyleSheet.absoluteFill}
            contentFit={contentFit}
            priority={priority}
            allowDownscaling={allowDownscaling}
            cachePolicy="memory-disk"
            transition={transition}
            onLoad={(e) => {
              const w = e?.source?.width ?? 0;
              const h = e?.source?.height ?? 0;
              if (
                currentUri &&
                (currentUri.includes('ytimg.com') || currentUri.includes('youtube.com')) &&
                w > 0 &&
                h > 0 &&
                (w <= 160 || h <= 120)
              ) {
                handleTierError();
              }
            }}
            onError={handleTierError}
          />
        )}
      </View>
    );
  },
  (prev, next) => {
    const prevFirst = Array.isArray(prev.source) ? prev.source[0]?.uri : prev.source?.uri ?? prev.source;
    const nextFirst = Array.isArray(next.source) ? next.source[0]?.uri : next.source?.uri ?? next.source;
    const prevLen = Array.isArray(prev.source) ? prev.source.length : 1;
    const nextLen = Array.isArray(next.source) ? next.source.length : 1;
    return (
      prev.uri === next.uri &&
      prevFirst === nextFirst &&
      prevLen === nextLen &&
      prev.title === next.title &&
      prev.artist === next.artist &&
      prev.videoId === next.videoId &&
      prev.mediaType === next.mediaType &&
      prev.borderRadius === next.borderRadius &&
      prev.contentFit === next.contentFit &&
      prev.recyclingKey === next.recyclingKey &&
      prev.allowDownscaling === next.allowDownscaling &&
      prev.isDark === next.isDark
    );
  }
);

const styles = StyleSheet.create({
  container: {
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  smartFallbackCenter: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  smartMonogram: {
    color: '#FFFFFF',
    fontWeight: '900',
    letterSpacing: -0.5,
    textShadowColor: 'rgba(0,0,0,0.28)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 3,
  },
});

export default CachedArtwork;

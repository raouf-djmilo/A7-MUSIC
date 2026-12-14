import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';
import { cleanArtistName } from '../../services/youtubeMusicService';
import type { Track } from '../../store/useAudioStore';
import { isArabicDominantLine } from '../lyrics/lrcParser';
import {
  A7_WATERMARK_DARK,
  A7_WATERMARK_LIGHT,
  MAX_LYRICS_QUOTE_LINES,
  type LyricsBgMode,
  type LyricsFontPreset,
  type LyricsTextAlign,
  type ShareCardSwatch,
  type ShareStickerItem,
} from './shareStudio.types';

export interface ShareCardLyricQuote {
  text: string;
  translation?: string;
}

/**
 * Official High-DPI Transparent PNG Watermark (`[A7 3-Note Mark] Music`):
 * Always rendered as a crisp PNG image asset (never plain text) so exported 4K share cards
 * keep Apple/Spotify-grade brand clarity forever.
 */
export const A7BrandWatermark: React.FC<{
  useDarkInk: boolean;
  height?: number;
}> = React.memo(({ useDarkInk, height = 20 }) => {
  // Exact 795:240 aspect ratio of `a7-watermark-dark.png` & `a7-watermark-light.png`
  const width = Math.round(height * (795 / 240));
  return (
    <Image
      source={useDarkInk ? A7_WATERMARK_DARK : A7_WATERMARK_LIGHT}
      style={{ width, height }}
      contentFit="contain"
      cachePolicy="memory"
    />
  );
});

/**
 * Lightweight UI-only Checkerboard Backdrop for Transparent PNG Preview
 * (Rendered BEHIND `<ViewShot>` so it is NEVER baked into the exported transparent PNG!)
 */
export const TransparentPreviewGrid: React.FC<{
  width: number;
  height: number;
  borderRadius?: number;
}> = React.memo(({ width, height, borderRadius = 22 }) => {
  const cols = 10;
  const cell = Math.ceil(width / cols);
  const rows = Math.ceil(height / cell);
  return (
    <View
      pointerEvents="none"
      style={[
        StyleSheet.absoluteFill,
        { borderRadius, overflow: 'hidden', backgroundColor: '#1B1E26' },
      ]}
    >
      {Array.from({ length: rows }).map((_, r) => (
        <View key={`tr-${r}`} style={{ flexDirection: 'row', height: cell }}>
          {Array.from({ length: cols }).map((__, c) => (
            <View
              key={`tc-${r}-${c}`}
              style={{
                width: cell,
                height: cell,
                backgroundColor: (r + c) % 2 === 0 ? '#262A35' : '#181B22',
              }}
            />
          ))}
        </View>
      ))}
    </View>
  );
});

/* ═══════════════════════════════════════════════════════════════════════════
   1. SONG SHARE CARD — Scale-Aware 4K Single Unified Card
      (Supports Cover Solids, 3-Stop Dégradés, Cover Photo, AND Transparent PNG!)
   ═══════════════════════════════════════════════════════════════════════════ */

const FALLBACK_SAFE_SWATCH: ShareCardSwatch = {
  id: 'fallback-noir',
  labelEn: 'Noir',
  labelAr: 'أسود',
  category: 'standard',
  gradientColors: ['#1A1C23', '#0B0C10'],
  bgStart: '#1A1C23',
  bgEnd: '#0B0C10',
  swatchColor: '#1A1C23',
  useDarkInk: false,
};

export interface SongShareCardProps {
  track: Track;
  artworkSource: any;
  swatch?: ShareCardSwatch | null;
  useCoverPhotoBg?: boolean;
  width: number;
  height: number;
}

export const SongShareCard: React.FC<SongShareCardProps> = React.memo(
  ({ track, artworkSource, swatch, useCoverPhotoBg = false, width, height }) => {
    const safeSwatch = swatch || FALLBACK_SAFE_SWATCH;
    const title = track.title || 'Unknown Track';
    const artist = cleanArtistName(track.artist || 'Artist');

    // Exact proportional scale factor so 312pt preview & 720pt (2160px 4K) export match 1:1
    const s = width / 312;
    const isTransparent = !useCoverPhotoBg && Boolean(safeSwatch.isTransparent);
    const isPhoto = useCoverPhotoBg;
    const useDarkInk = !isPhoto && !isTransparent && safeSwatch.useDarkInk;
    const primaryInk = useDarkInk ? '#0D0E12' : '#FFFFFF';
    const secondaryInk = useDarkInk ? 'rgba(13, 14, 18, 0.72)' : 'rgba(255, 255, 255, 0.80)';

    const pad = Math.round(18 * s);
    const radius = Math.round(22 * s);
    const coverRadius = Math.round(14 * s);
    const metaReserve = Math.round(98 * s);
    const maxCoverByWidth = width - pad * 2;
    const maxCoverByHeight = Math.max(Math.round(110 * s), height - pad * 2 - metaReserve);
    const coverSize = Math.min(maxCoverByWidth, maxCoverByHeight);

    const titleSize = Math.round(17 * s);
    const artistSize = Math.round(13 * s);
    const wmHeight = Math.round(18 * s);

    return (
      <View
        style={[
          styles.songCardRoot,
          {
            width,
            height,
            borderRadius: radius,
            backgroundColor: isTransparent ? 'transparent' : safeSwatch.bgStart,
            padding: pad,
          },
        ]}
      >
        {/* Background: Photo OR Multi-Stop Dégradé / Cover Solid OR True Transparent (no fill!) */}
        {isPhoto ? (
          <>
            <Image
              source={artworkSource}
              style={StyleSheet.absoluteFill}
              contentFit="cover"
              blurRadius={Math.round(22 * s)}
              cachePolicy="memory-disk"
            />
            <LinearGradient
              colors={['rgba(8,8,12,0.32)', 'rgba(8,8,12,0.50)', 'rgba(8,8,12,0.84)']}
              locations={[0, 0.5, 1]}
              style={StyleSheet.absoluteFill}
            />
          </>
        ) : !isTransparent ? (
          <>
            <LinearGradient
              colors={safeSwatch.gradientColors}
              start={{ x: 0.08, y: 0 }}
              end={{ x: 0.92, y: 1 }}
              style={StyleSheet.absoluteFill}
            />
            {/* Subtle Apple Liquid Glass specular depth */}
            <LinearGradient
              colors={['rgba(255,255,255,0.16)', 'rgba(255,255,255,0.0)', 'rgba(0,0,0,0.12)']}
              locations={[0, 0.36, 1]}
              style={StyleSheet.absoluteFill}
              pointerEvents="none"
            />
          </>
        ) : null}

        {/* Crisp Centered Square Album Artwork */}
        <View style={styles.songCoverCenter}>
          <View
            style={[
              styles.songCoverFrame,
              {
                width: coverSize,
                height: coverSize,
                borderRadius: coverRadius,
              },
            ]}
          >
            <Image
              source={artworkSource}
              style={{ width: coverSize, height: coverSize, borderRadius: coverRadius }}
              contentFit="cover"
              cachePolicy="memory-disk"
            />
          </View>
        </View>

        {/* Bottom Metadata + Official High-DPI PNG Watermark */}
        <View style={[styles.songBottomCluster, { marginTop: Math.round(12 * s) }]}>
          <View style={{ marginBottom: Math.round(10 * s) }}>
            <Text
              style={[
                styles.songTitleTxt,
                {
                  color: primaryInk,
                  fontSize: titleSize,
                  lineHeight: Math.round(titleSize * 1.24),
                },
                (isTransparent || isPhoto) && styles.transparentStickerShadow,
              ]}
              numberOfLines={1}
            >
              {title}
            </Text>
            <Text
              style={[
                styles.songArtistTxt,
                {
                  color: secondaryInk,
                  fontSize: artistSize,
                  lineHeight: Math.round(artistSize * 1.25),
                  marginTop: Math.round(2 * s),
                },
                (isTransparent || isPhoto) && styles.transparentStickerShadow,
              ]}
              numberOfLines={1}
            >
              {artist}
            </Text>
          </View>

          <View style={styles.watermarkFooterRow}>
            <A7BrandWatermark useDarkInk={useDarkInk} height={wmHeight} />
          </View>
        </View>
      </View>
    );
  }
);

/* ═══════════════════════════════════════════════════════════════════════════
   2. DRAGGABLE STICKER LAYER (Scale-Aware for 4K Export!)
   ═══════════════════════════════════════════════════════════════════════════ */

const DraggableStickerNode: React.FC<{
  sticker: ShareStickerItem;
  interactive: boolean;
  cardHeight: number;
  scaleFactor: number;
  onDragStateChange?: (dragging: boolean, nearTrash: boolean) => void;
  onMoveEnd?: (id: string, x: number, y: number, shouldDelete: boolean) => void;
}> = React.memo(({ sticker, interactive, cardHeight, scaleFactor, onDragStateChange, onMoveEnd }) => {
  const tx = useSharedValue(sticker.x * scaleFactor);
  const ty = useSharedValue(sticker.y * scaleFactor);
  const startX = useSharedValue(sticker.x * scaleFactor);
  const startY = useSharedValue(sticker.y * scaleFactor);
  const scaleSV = useSharedValue(sticker.scale || 1);

  const trashThresholdY = cardHeight * 0.44;
  const emojiSize = Math.round(44 * scaleFactor);

  const pan = Gesture.Pan()
    .enabled(interactive)
    .onBegin(() => {
      'worklet';
      startX.value = tx.value;
      startY.value = ty.value;
      scaleSV.value = withSpring((sticker.scale || 1) * 1.15);
      if (onDragStateChange) runOnJS(onDragStateChange)(true, false);
    })
    .onUpdate((e) => {
      'worklet';
      tx.value = startX.value + e.translationX;
      ty.value = startY.value + e.translationY;
      const nearTrash = ty.value > trashThresholdY;
      if (onDragStateChange) runOnJS(onDragStateChange)(true, nearTrash);
    })
    .onEnd(() => {
      'worklet';
      const shouldDelete = ty.value > trashThresholdY;
      scaleSV.value = withSpring(sticker.scale || 1);
      if (onDragStateChange) runOnJS(onDragStateChange)(false, false);
      if (onMoveEnd) {
        runOnJS(onMoveEnd)(
          sticker.id,
          tx.value / scaleFactor,
          ty.value / scaleFactor,
          shouldDelete
        );
      }
    })
    .onFinalize(() => {
      'worklet';
      scaleSV.value = withSpring(sticker.scale || 1);
      if (onDragStateChange) runOnJS(onDragStateChange)(false, false);
    });

  const animatedStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: tx.value },
      { translateY: ty.value },
      { scale: scaleSV.value },
    ],
  }));

  if (!interactive) {
    return (
      <View
        pointerEvents="none"
        style={[
          styles.stickerAnchor,
          {
            transform: [
              { translateX: sticker.x * scaleFactor },
              { translateY: sticker.y * scaleFactor },
              { scale: sticker.scale || 1 },
            ],
          },
        ]}
      >
        <Text style={[styles.stickerEmoji, { fontSize: emojiSize }]}>{sticker.emoji}</Text>
      </View>
    );
  }

  return (
    <GestureDetector gesture={pan}>
      <Animated.View style={[styles.stickerAnchor, animatedStyle]}>
        <Text style={[styles.stickerEmoji, { fontSize: emojiSize }]}>{sticker.emoji}</Text>
      </Animated.View>
    </GestureDetector>
  );
});

/* ═══════════════════════════════════════════════════════════════════════════
   3. LYRICS SHARE CARD — Scale-Aware 4K Auto-Fit Typography + Transparent PNG
   ═══════════════════════════════════════════════════════════════════════════ */

function computeOptimalLyricsFontSize(
  quotes: readonly ShareCardLyricQuote[],
  availWidth: number,
  availHeight: number,
  fontPreset: LyricsFontPreset,
  scaleFactor: number
): { fontSize: number; lineHeight: number; lineGap: number } {
  const maxFont = Math.min(Math.round(25 * scaleFactor), Math.max(Math.round(18 * scaleFactor), Math.round(availWidth * 0.095)));
  const minFont = Math.max(10, Math.round(11.5 * scaleFactor));
  const step = Math.max(0.5, Number((0.5 * scaleFactor).toFixed(2)));
  const charWidthFactor =
    fontPreset === 'wide' ? 0.66 : fontPreset === 'narrow' ? 0.52 : 0.58;

  for (let fs = maxFont; fs >= minFont; fs -= step) {
    const lh = Math.round(fs * 1.28);
    const gap = Math.round((fs / scaleFactor >= 19 ? 7 : fs / scaleFactor >= 15 ? 5 : 4) * scaleFactor);
    const charsPerVisualLine = Math.max(10, Math.floor(availWidth / (fs * charWidthFactor)));

    let estimatedTotalHeight = 0;
    for (let i = 0; i < quotes.length; i++) {
      const q = quotes[i];
      const textLen = (q.text || '').trim().length;
      const wrappedLines = Math.max(1, Math.ceil((textLen * 1.08) / charsPerVisualLine));
      estimatedTotalHeight += wrappedLines * lh;

      if (q.translation) {
        const transFs = Math.round(12 * scaleFactor);
        const transCharsPerLine = Math.max(14, Math.floor(availWidth / (transFs * 0.56)));
        const transWrapped = Math.max(1, Math.ceil((q.translation.trim().length * 1.05) / transCharsPerLine));
        estimatedTotalHeight += transWrapped * Math.round(16 * scaleFactor) + Math.round(3 * scaleFactor);
      }

      if (i < quotes.length - 1) {
        estimatedTotalHeight += gap;
      }
    }

    if (estimatedTotalHeight <= availHeight) {
      return {
        fontSize: Number(fs.toFixed(1)),
        lineHeight: lh,
        lineGap: gap,
      };
    }
  }

  return { fontSize: minFont, lineHeight: Math.round(minFont * 1.28), lineGap: Math.round(3 * scaleFactor) };
}

export interface LyricsShareCardProps {
  track: Track;
  artworkSource: any;
  width: number;
  height: number;
  bgMode: LyricsBgMode;
  customPhotoUri?: string | null;
  swatch: ShareCardSwatch;
  quoteLines: ShareCardLyricQuote[];
  fontPreset: LyricsFontPreset;
  textAlign: LyricsTextAlign;
  uppercase: boolean;
  stickers: ShareStickerItem[];
  interactiveStickers?: boolean;
  onStickerDragState?: (dragging: boolean, nearTrash: boolean) => void;
  onStickerMoveEnd?: (id: string, x: number, y: number, shouldDelete: boolean) => void;
  isAr: boolean;
}

export const LyricsShareCard: React.FC<LyricsShareCardProps> = React.memo(
  ({
    track,
    artworkSource,
    width,
    height,
    bgMode,
    customPhotoUri,
    swatch,
    quoteLines,
    fontPreset,
    textAlign,
    uppercase,
    stickers,
    interactiveStickers = false,
    onStickerDragState,
    onStickerMoveEnd,
    isAr,
  }) => {
    const safeSwatch = swatch || FALLBACK_SAFE_SWATCH;
    const title = track.title || 'Unknown Track';
    const artist = cleanArtistName(track.artist || 'Artist');

    const s = width / 312;
    const hasPhotoBg = bgMode === 'cover' || (bgMode === 'custom-photo' && Boolean(customPhotoUri));
    const isTransparent = !hasPhotoBg && Boolean(safeSwatch.isTransparent);
    const useDarkInk = hasPhotoBg || isTransparent ? false : safeSwatch.useDarkInk;
    const primaryInk = useDarkInk ? '#0D0E12' : '#FFFFFF';
    const secondaryInk = useDarkInk ? 'rgba(13, 14, 18, 0.72)' : 'rgba(255, 255, 255, 0.82)';

    const displayQuotes =
      quoteLines.length > 0
        ? quoteLines.slice(0, MAX_LYRICS_QUOTE_LINES)
        : [{ text: isAr ? `« ${title} »` : `“${title}”` }];

    const pad = Math.round(22 * s);
    const radius = Math.round(22 * s);
    const miniCoverSize = Math.round(34 * s);
    const headerReserve = Math.round(42 * s);
    const footerReserve = Math.round(28 * s);
    const availW = Math.max(Math.round(120 * s), width - pad * 2);
    const availH = Math.max(Math.round(76 * s), height - pad * 2 - headerReserve - footerReserve - Math.round(20 * s));

    const { fontSize, lineHeight, lineGap } = computeOptimalLyricsFontSize(
      displayQuotes,
      availW,
      availH,
      fontPreset,
      s
    );

    const fontStyleMod =
      fontPreset === 'wide'
        ? { letterSpacing: 1.15 * s, fontWeight: '800' as const }
        : fontPreset === 'narrow'
          ? { letterSpacing: -0.75 * s, fontWeight: '900' as const }
          : fontPreset === 'slanted'
            ? { fontStyle: 'italic' as const, fontWeight: '800' as const }
            : { letterSpacing: -0.3 * s, fontWeight: '800' as const };

    return (
      <View
        style={[
          styles.lyricsCardRoot,
          {
            width,
            height,
            borderRadius: radius,
            backgroundColor: isTransparent ? 'transparent' : safeSwatch.bgStart,
          },
        ]}
      >
        {/* Background: Photo OR Multi-Stop Dégradé / Cover Solid OR True Transparent PNG */}
        {hasPhotoBg ? (
          <>
            <Image
              source={bgMode === 'custom-photo' && customPhotoUri ? { uri: customPhotoUri } : artworkSource}
              style={StyleSheet.absoluteFill}
              contentFit="cover"
              cachePolicy="memory-disk"
            />
            <LinearGradient
              colors={['rgba(0,0,0,0.48)', 'rgba(0,0,0,0.34)', 'rgba(0,0,0,0.72)']}
              locations={[0, 0.5, 1]}
              style={StyleSheet.absoluteFill}
            />
          </>
        ) : !isTransparent ? (
          <LinearGradient
            colors={safeSwatch.gradientColors}
            start={{ x: 0.08, y: 0 }}
            end={{ x: 0.92, y: 1 }}
            style={StyleSheet.absoluteFill}
          />
        ) : null}

        <View style={[styles.lyricsCardInner, { padding: pad }]}>
          {/* 1. Locked Top Track Header */}
          <View style={[styles.lyricsHeaderRow, { gap: Math.round(10 * s) }]}>
            <View
              style={[
                styles.lyricsMiniCover,
                {
                  width: miniCoverSize,
                  height: miniCoverSize,
                  borderRadius: Math.round(7 * s),
                },
              ]}
            >
              <Image
                source={artworkSource}
                style={StyleSheet.absoluteFill}
                contentFit="cover"
                cachePolicy="memory-disk"
              />
            </View>
            <View style={{ flex: 1 }}>
              <Text
                style={[
                  styles.lyricsTrackTitle,
                  { color: primaryInk, fontSize: Math.round(12.5 * s) },
                  (isTransparent || hasPhotoBg) && styles.transparentStickerShadow,
                ]}
                numberOfLines={1}
              >
                {title}
              </Text>
              <Text
                style={[
                  styles.lyricsTrackArtist,
                  { color: secondaryInk, fontSize: Math.round(11.5 * s), marginTop: Math.round(1 * s) },
                  (isTransparent || hasPhotoBg) && styles.transparentStickerShadow,
                ]}
                numberOfLines={1}
              >
                {artist}
              </Text>
            </View>
          </View>

          {/* 2. Clamped Center Quote Viewport */}
          <View style={[styles.lyricsCenterBlock, { marginVertical: Math.round(10 * s) }]}>
            {displayQuotes.map((q, idx) => {
              const rawText = uppercase ? q.text.toUpperCase() : q.text;
              const isRtl = isArabicDominantLine(rawText);
              const resolvedAlign =
                textAlign === 'auto'
                  ? isRtl
                    ? 'right'
                    : 'left'
                  : textAlign;
              return (
                <View
                  key={`lq-${idx}`}
                  style={{ marginBottom: idx < displayQuotes.length - 1 ? lineGap : 0 }}
                >
                  <Text
                    style={[
                      styles.lyricsQuoteLine,
                      {
                        color: primaryInk,
                        fontSize,
                        lineHeight,
                        textAlign: resolvedAlign,
                        writingDirection: isRtl ? 'rtl' : 'ltr',
                      },
                      fontStyleMod,
                      (hasPhotoBg || isTransparent) && styles.photoTextShadow,
                    ]}
                    numberOfLines={displayQuotes.length >= 3 ? 3 : 5}
                    ellipsizeMode="tail"
                  >
                    {rawText}
                  </Text>
                  {Boolean(q.translation) && (
                    <Text
                      style={[
                        styles.lyricsQuoteTrans,
                        {
                          color: secondaryInk,
                          fontSize: Math.round(12 * s),
                          lineHeight: Math.round(16 * s),
                          marginTop: Math.round(2 * s),
                          textAlign: resolvedAlign,
                          writingDirection: isArabicDominantLine(q.translation!) ? 'rtl' : 'ltr',
                        },
                        (hasPhotoBg || isTransparent) && styles.transparentStickerShadow,
                      ]}
                      numberOfLines={2}
                      ellipsizeMode="tail"
                    >
                      {q.translation}
                    </Text>
                  )}
                </View>
              );
            })}
          </View>

          {/* 3. Locked Bottom High-DPI Official A7 Brand + Music PNG Watermark */}
          <View style={styles.watermarkFooterRow}>
            <A7BrandWatermark useDarkInk={useDarkInk} height={Math.round(19 * s)} />
          </View>
        </View>

        {/* Draggable Stickers Layer */}
        {stickers.length > 0 && (
          <View style={styles.stickersOverlay} pointerEvents={interactiveStickers ? 'box-none' : 'none'}>
            {stickers.map((st) => (
              <DraggableStickerNode
                key={st.id}
                sticker={st}
                interactive={interactiveStickers}
                cardHeight={height}
                scaleFactor={s}
                onDragStateChange={onStickerDragState}
                onMoveEnd={onStickerMoveEnd}
              />
            ))}
          </View>
        )}
      </View>
    );
  }
);

const styles = StyleSheet.create({
  songCardRoot: {
    overflow: 'hidden',
    justifyContent: 'space-between',
  },
  songCoverCenter: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  songCoverFrame: {
    overflow: 'hidden',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.34,
    shadowRadius: 16,
  },
  songBottomCluster: {
    flexShrink: 0,
  },
  songTitleTxt: {
    fontWeight: '800',
    letterSpacing: -0.35,
  },
  songArtistTxt: {
    fontWeight: '600',
  },
  watermarkFooterRow: {
    flexShrink: 0,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-start',
  },
  transparentStickerShadow: {
    textShadowColor: 'rgba(0, 0, 0, 0.58)',
    textShadowOffset: { width: 0, height: 2 },
    textShadowRadius: 7,
  },

  // Lyrics Card
  lyricsCardRoot: {
    overflow: 'hidden',
    position: 'relative',
  },
  lyricsCardInner: {
    flex: 1,
    justifyContent: 'space-between',
  },
  lyricsHeaderRow: {
    flexShrink: 0,
    flexDirection: 'row',
    alignItems: 'center',
    zIndex: 2,
  },
  lyricsMiniCover: {
    overflow: 'hidden',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.22)',
  },
  lyricsTrackTitle: {
    fontWeight: '800',
    letterSpacing: -0.2,
  },
  lyricsTrackArtist: {
    fontWeight: '600',
  },
  lyricsCenterBlock: {
    flex: 1,
    overflow: 'hidden',
    justifyContent: 'center',
  },
  lyricsQuoteLine: {
    fontWeight: '800',
  },
  lyricsQuoteTrans: {
    fontWeight: '600',
  },
  photoTextShadow: {
    textShadowColor: 'rgba(0, 0, 0, 0.55)',
    textShadowOffset: { width: 0, height: 2 },
    textShadowRadius: 8,
  },
  stickersOverlay: {
    ...StyleSheet.absoluteFill,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 4,
  },
  stickerAnchor: {
    position: 'absolute',
    padding: 6,
  },
  stickerEmoji: {
    textShadowColor: 'rgba(0, 0, 0, 0.35)',
    textShadowOffset: { width: 0, height: 4 },
    textShadowRadius: 10,
  },
});

export default LyricsShareCard;

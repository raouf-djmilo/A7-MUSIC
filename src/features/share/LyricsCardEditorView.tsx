import React, { useCallback, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from 'react-native';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import * as ImagePicker from 'expo-image-picker';
import * as Haptics from 'expo-haptics';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { Track } from '../../store/useAudioStore';
import type { LyricLine } from '../lyrics/lrcParser';
import {
  LyricsShareCard,
  TransparentPreviewGrid,
  type ShareCardLyricQuote,
} from './ShareCardCanvas';
import {
  MAX_LYRICS_QUOTE_CHARS,
  MAX_LYRICS_QUOTE_LINES,
  SHARE_STICKER_PACK,
  type LyricsBgMode,
  type LyricsFontPreset,
  type LyricsTextAlign,
  type ShareCardSwatch,
  type ShareStickerItem,
} from './shareStudio.types';

type EditorTray = 'none' | 'color' | 'images' | 'text' | 'stickers' | 'lines';

export interface LyricsCardEditorViewProps {
  track: Track;
  artworkSource: any;
  swatches: ShareCardSwatch[];
  selectedSwatchIdx: number;
  onSelectSwatchIdx: (idx: number) => void;
  bgMode: LyricsBgMode;
  onChangeBgMode: (mode: LyricsBgMode) => void;
  customPhotoUri: string | null;
  onChangeCustomPhotoUri: (uri: string | null) => void;
  fontPreset: LyricsFontPreset;
  onChangeFontPreset: (preset: LyricsFontPreset) => void;
  textAlign: LyricsTextAlign;
  onCycleTextAlign: () => void;
  uppercase: boolean;
  onToggleUppercase: () => void;
  stickers: ShareStickerItem[];
  onAddSticker: (emoji: string) => void;
  onUpdateSticker: (id: string, x: number, y: number, shouldDelete: boolean) => void;
  // Lyric lines & direct custom text editing
  lyricLines: LyricLine[];
  loadingLyrics: boolean;
  selectedLineIndices: number[];
  onToggleLineIdx: (idx: number) => void;
  customQuoteText: string;
  onChangeCustomQuoteText: (text: string) => void;
  includeTranslation: boolean;
  translating: boolean;
  onToggleTranslation: () => void;
  quoteLines: ShareCardLyricQuote[];
  isAr: boolean;
  onDone: () => void;
}

const FONT_PRESETS: readonly { id: LyricsFontPreset; label: string }[] = [
  { id: 'classic', label: 'Classic' },
  { id: 'wide', label: 'Wide' },
  { id: 'narrow', label: 'Narrow' },
  { id: 'slanted', label: 'Slanted' },
];

/**
 * Full-Screen Spotify-Style Lyrics Card Editor (Color | Images | Text | Stickers | Edit Lines):
 * - Matches exact iOS Spotify editing workflow with Apple Liquid Glass floating trays.
 * - Supports live draggable stickers + "Drag to delete" trash zone when moving a sticker.
 * - Supports picking any 1–4 song lyric lines OR directly typing/editing custom card text.
 */
export const LyricsCardEditorView: React.FC<LyricsCardEditorViewProps> = React.memo(
  ({
    track,
    artworkSource,
    swatches,
    selectedSwatchIdx,
    onSelectSwatchIdx,
    bgMode,
    onChangeBgMode,
    customPhotoUri,
    onChangeCustomPhotoUri,
    fontPreset,
    onChangeFontPreset,
    textAlign,
    onCycleTextAlign,
    uppercase,
    onToggleUppercase,
    stickers,
    onAddSticker,
    onUpdateSticker,
    lyricLines,
    loadingLyrics,
    selectedLineIndices,
    onToggleLineIdx,
    customQuoteText,
    onChangeCustomQuoteText,
    includeTranslation,
    translating,
    onToggleTranslation,
    quoteLines,
    isAr,
    onDone,
  }) => {
    const insets = useSafeAreaInsets();
    const { width: winW, height: winH } = useWindowDimensions();
    const [activeTray, setActiveTray] = useState<EditorTray>('none');
    const [draggingSticker, setDraggingSticker] = useState(false);
    const [nearTrash, setNearTrash] = useState(false);

    const activeSwatch = swatches[selectedSwatchIdx] || swatches[0];
    const cardSize = Math.min(winW - 44, Math.max(250, winH - insets.top - insets.bottom - 290));
    const currentQuoteChars = quoteLines.reduce((sum, q) => sum + (q.text || '').trim().length, 0);
    const overBudget = currentQuoteChars > MAX_LYRICS_QUOTE_CHARS;

    const handleCustomQuoteChange = useCallback(
      (raw: string) => {
        // Enforce Spotify quote ceiling (max 4 lines, max 155 characters)
        const cappedLines = raw.split('\n').slice(0, MAX_LYRICS_QUOTE_LINES).join('\n');
        onChangeCustomQuoteText(cappedLines.slice(0, MAX_LYRICS_QUOTE_CHARS));
      },
      [onChangeCustomQuoteText]
    );

    const handleStickerDragState = useCallback((dragging: boolean, overTrash: boolean) => {
      setDraggingSticker(dragging);
      setNearTrash(overTrash);
    }, []);

    const handlePickGalleryPhoto = useCallback(async () => {
      Haptics.selectionAsync().catch(() => {});
      try {
        const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
        if (!perm.granted) return;
        const result = await ImagePicker.launchImageLibraryAsync({
          mediaTypes: ['images'],
          allowsEditing: true,
          aspect: [1, 1],
          quality: 0.9,
        });
        if (!result.canceled && result.assets?.[0]?.uri) {
          onChangeCustomPhotoUri(result.assets[0].uri);
          onChangeBgMode('custom-photo');
        }
      } catch {}
    }, [onChangeCustomPhotoUri, onChangeBgMode]);

    const alignIcon: keyof typeof Ionicons.glyphMap =
      textAlign === 'center'
        ? 'reorder-three-outline'
        : textAlign === 'right'
          ? 'menu-outline'
          : 'reorder-four-outline';

    return (
      <View
        style={[
          styles.root,
          {
            paddingTop: Math.max(insets.top, 14),
            paddingBottom: Math.max(insets.bottom, 16),
          },
        ]}
      >
        {/* Atmospheric matching studio backdrop */}
        <LinearGradient
          colors={['#0A0B0E', activeSwatch.bgEnd, activeSwatch.bgStart]}
          locations={[0, 0.52, 1]}
          style={StyleSheet.absoluteFill}
        />
        <View
          style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(0,0,0,0.48)' }]}
          pointerEvents="none"
        />

        {/* Top Bar: Back Chevron + Quick Lines/Edit Text Pill */}
        <View style={[styles.topBar, { flexDirection: isAr ? 'row-reverse' : 'row' }]}>
          <TouchableOpacity
            activeOpacity={0.75}
            onPress={() => {
              Haptics.selectionAsync().catch(() => {});
              if (activeTray !== 'none') {
                setActiveTray('none');
              } else {
                onDone();
              }
            }}
            style={styles.backBtn}
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
          >
            <Ionicons name={isAr ? 'chevron-forward' : 'chevron-back'} size={24} color="#FFFFFF" />
          </TouchableOpacity>

          <TouchableOpacity
            activeOpacity={0.78}
            onPress={() => {
              Haptics.selectionAsync().catch(() => {});
              setActiveTray((prev) => (prev === 'lines' ? 'none' : 'lines'));
            }}
            style={[
              styles.editLinesTopPill,
              activeTray === 'lines' && styles.editLinesTopPillActive,
            ]}
          >
            <Ionicons
              name="pencil"
              size={13}
              color={activeTray === 'lines' ? '#0D0E12' : '#FFFFFF'}
            />
            <Text
              style={[
                styles.editLinesTopTxt,
                activeTray === 'lines' && { color: '#0D0E12' },
              ]}
            >
              {isAr ? 'اختيار / تعديل النص' : 'Select / Edit Text'}
            </Text>
          </TouchableOpacity>

          <View style={{ width: 38 }} />
        </View>

        {/* Center Live Interactive Lyrics Card */}
        <View style={styles.stageCenter}>
          <View style={[styles.cardShadow, { width: cardSize, height: cardSize, borderRadius: 22 }]}>
            {bgMode === 'color' && Boolean(activeSwatch?.isTransparent) && (
              <TransparentPreviewGrid width={cardSize} height={cardSize} borderRadius={22} />
            )}
            <LyricsShareCard
              track={track}
              artworkSource={artworkSource}
              width={cardSize}
              height={cardSize}
              bgMode={bgMode}
              customPhotoUri={customPhotoUri}
              swatch={activeSwatch}
              quoteLines={quoteLines}
              fontPreset={fontPreset}
              textAlign={textAlign}
              uppercase={uppercase}
              stickers={stickers}
              interactiveStickers={true}
              onStickerDragState={handleStickerDragState}
              onStickerMoveEnd={onUpdateSticker}
              isAr={isAr}
            />
          </View>
        </View>

        {/* Bottom Area: Drag-to-Delete Bin OR Floating Tool Tray OR 4-Tool Dock + Done */}
        {draggingSticker ? (
          <View style={styles.trashDock}>
            <Text style={styles.trashLabel}>
              {isAr ? 'اسحب هنا للحذف' : 'Drag to delete'}
            </Text>
            <View style={[styles.trashCircle, nearTrash && styles.trashCircleHot]}>
              <Ionicons name="trash-outline" size={24} color="#FFFFFF" />
            </View>
          </View>
        ) : activeTray !== 'none' ? (
          <View style={styles.floatingTrayWrap}>
            <View style={styles.floatingTrayCard}>
              <TouchableOpacity
                activeOpacity={0.7}
                onPress={() => setActiveTray('none')}
                style={styles.trayGrabberBtn}
              >
                <View style={styles.trayGrabber} />
              </TouchableOpacity>

              {/* 1. COLOR & DÉGRADÉ & TRANSPARENT TRAY (Cover Recommended + Gradients + Standard) */}
              {activeTray === 'color' && (
                <View style={styles.colorTrayWrap}>
                  <Text style={styles.colorTrayHint}>
                    {isAr
                      ? `${activeSwatch.labelAr} • ألوان الغلاف والتدرجات والشفاف`
                      : `${activeSwatch.labelEn} • Cover Colors, Gradients & Transparent`}
                  </Text>
                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    contentContainerStyle={styles.colorTrayRow}
                  >
                    {swatches.map((sw, idx) => {
                      const active = bgMode === 'color' && selectedSwatchIdx === idx;
                      return (
                        <TouchableOpacity
                          key={sw.id}
                          activeOpacity={0.8}
                          onPress={() => {
                            Haptics.selectionAsync().catch(() => {});
                            onChangeBgMode('color');
                            onSelectSwatchIdx(idx);
                          }}
                          style={styles.colorSwatchCol}
                        >
                          <View
                            style={[
                              styles.colorDotOuter,
                              active && styles.colorDotOuterActive,
                            ]}
                          >
                            {Boolean(sw?.isTransparent) ? (
                              <View style={styles.transparentDotFill}>
                                <View style={styles.checkerMiniRow}>
                                  <View style={styles.checkerLight} />
                                  <View style={styles.checkerDark} />
                                </View>
                                <View style={styles.checkerMiniRow}>
                                  <View style={styles.checkerDark} />
                                  <View style={styles.checkerLight} />
                                </View>
                              </View>
                            ) : (
                              <LinearGradient
                                colors={sw.gradientColors}
                                start={{ x: 0, y: 0 }}
                                end={{ x: 1, y: 1 }}
                                style={styles.colorDotFill}
                              />
                            )}
                          </View>
                          <Text
                            style={[styles.colorSwatchLbl, active && styles.colorSwatchLblActive]}
                            numberOfLines={1}
                          >
                            {isAr ? sw.labelAr : sw.labelEn}
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                  </ScrollView>
                </View>
              )}

              {/* 2. IMAGES TRAY (Spotify Screenshot 4: Album Cover + Gallery Photo) */}
              {activeTray === 'images' && (
                <View style={styles.imagesTrayRow}>
                  <TouchableOpacity
                    activeOpacity={0.82}
                    onPress={() => {
                      Haptics.selectionAsync().catch(() => {});
                      onChangeBgMode('cover');
                    }}
                    style={[
                      styles.imageThumbBtn,
                      bgMode === 'cover' && styles.imageThumbBtnActive,
                    ]}
                  >
                    <Image
                      source={artworkSource}
                      style={styles.imageThumbImg}
                      contentFit="cover"
                      cachePolicy="memory-disk"
                    />
                    <Text style={styles.imageThumbCaption}>
                      {isAr ? 'الغلاف' : 'Cover'}
                    </Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    activeOpacity={0.82}
                    onPress={handlePickGalleryPhoto}
                    style={[
                      styles.imageThumbBtn,
                      bgMode === 'custom-photo' && styles.imageThumbBtnActive,
                    ]}
                  >
                    {customPhotoUri ? (
                      <Image
                        source={{ uri: customPhotoUri }}
                        style={styles.imageThumbImg}
                        contentFit="cover"
                      />
                    ) : (
                      <View style={styles.galleryPickerBox}>
                        <Ionicons name="images-outline" size={24} color="#FFFFFF" />
                      </View>
                    )}
                    <Text style={styles.imageThumbCaption}>
                      {isAr ? 'المعرض' : 'Photos'}
                    </Text>
                  </TouchableOpacity>
                </View>
              )}

              {/* 3. TEXT STYLE TRAY (Spotify Screenshot 5: Classic / Wide / Narrow / Slanted + Align / a-AA) */}
              {activeTray === 'text' && (
                <View style={styles.textTrayCol}>
                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    contentContainerStyle={styles.fontPillsRow}
                  >
                    {FONT_PRESETS.map((fp) => {
                      const active = fontPreset === fp.id;
                      return (
                        <TouchableOpacity
                          key={fp.id}
                          activeOpacity={0.78}
                          onPress={() => {
                            Haptics.selectionAsync().catch(() => {});
                            onChangeFontPreset(fp.id);
                          }}
                          style={[
                            styles.fontPill,
                            active && styles.fontPillActive,
                          ]}
                        >
                          <Text
                            style={[
                              styles.fontPillTxt,
                              active && styles.fontPillTxtActive,
                              fp.id === 'wide' && { letterSpacing: 1.5 },
                              fp.id === 'narrow' && { letterSpacing: -0.8 },
                              fp.id === 'slanted' && { fontStyle: 'italic' },
                            ]}
                          >
                            {fp.label}
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                  </ScrollView>

                  <View style={styles.textSubActionsRow}>
                    <View style={styles.segmentedMiniBox}>
                      <TouchableOpacity
                        activeOpacity={0.75}
                        onPress={() => {
                          Haptics.selectionAsync().catch(() => {});
                          onCycleTextAlign();
                        }}
                        style={styles.segmentedMiniBtn}
                      >
                        <Ionicons name={alignIcon} size={18} color="#FFFFFF" />
                      </TouchableOpacity>
                      <View style={styles.miniDivider} />
                      <TouchableOpacity
                        activeOpacity={0.75}
                        onPress={() => {
                          Haptics.selectionAsync().catch(() => {});
                          onToggleUppercase();
                        }}
                        style={styles.segmentedMiniBtn}
                      >
                        <Text style={[styles.caseBtnTxt, uppercase && { color: '#34D399' }]}>
                          {uppercase ? 'AA' : 'a'}
                        </Text>
                      </TouchableOpacity>
                    </View>

                    {lyricLines.length > 0 && (
                      <TouchableOpacity
                        activeOpacity={0.78}
                        onPress={onToggleTranslation}
                        style={[
                          styles.translateMiniPill,
                          includeTranslation && styles.translateMiniPillActive,
                        ]}
                      >
                        {translating ? (
                          <ActivityIndicator size="small" color="#0D0E12" />
                        ) : (
                          <>
                            <Ionicons
                              name="language-outline"
                              size={15}
                              color={includeTranslation ? '#0D0E12' : '#FFFFFF'}
                            />
                            <Text
                              style={[
                                styles.translateMiniTxt,
                                includeTranslation && { color: '#0D0E12' },
                              ]}
                            >
                              {isAr ? 'ترجمة' : 'Translate'}
                            </Text>
                          </>
                        )}
                      </TouchableOpacity>
                    )}
                  </View>
                </View>
              )}

              {/* 4. STICKERS TRAY (Spotify Screenshot 6) */}
              {activeTray === 'stickers' && (
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={styles.stickersGridRow}
                >
                  {SHARE_STICKER_PACK.map((emoji) => (
                    <TouchableOpacity
                      key={emoji}
                      activeOpacity={0.75}
                      onPress={() => {
                        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                        onAddSticker(emoji);
                        setActiveTray('none');
                      }}
                      style={styles.stickerChoiceBtn}
                    >
                      <Text style={styles.stickerChoiceEmoji}>{emoji}</Text>
                    </TouchableOpacity>
                  ))}
                </ScrollView>
              )}

              {/* 5. SPOTIFY-RULE LYRICS LINE PICKER & CUSTOM TEXT EDITOR (1-4 lines, <= 155 chars) */}
              {activeTray === 'lines' && (
                <View style={styles.linesTrayCol}>
                  <View style={[styles.linesRuleHeader, { flexDirection: isAr ? 'row-reverse' : 'row' }]}>
                    <Text style={styles.linesRuleTitle}>
                      {isAr
                        ? 'اختر حتى 4 أسطر متتالية أو اكتب اقتباسك'
                        : 'Select up to 4 lines or write a custom quote'}
                    </Text>
                    <View style={[styles.linesCounterBadge, overBudget && styles.linesCounterBadgeWarn]}>
                      <Text style={styles.linesCounterTxt}>
                        {quoteLines.length}/{MAX_LYRICS_QUOTE_LINES} • {currentQuoteChars}/{MAX_LYRICS_QUOTE_CHARS}
                      </Text>
                    </View>
                  </View>

                  <View style={styles.customInputRow}>
                    <TextInput
                      value={customQuoteText}
                      onChangeText={handleCustomQuoteChange}
                      multiline
                      maxLength={MAX_LYRICS_QUOTE_CHARS}
                      numberOfLines={2}
                      placeholder={
                        isAr
                          ? 'اكتب اقتباسك مباشرة هنا (حتى 4 أسطر)...'
                          : 'Type custom lyrics directly (up to 4 lines)...'
                      }
                      placeholderTextColor="rgba(255,255,255,0.46)"
                      style={[
                        styles.customQuoteInput,
                        { textAlign: isAr ? 'right' : 'left' },
                      ]}
                    />
                    {Boolean(customQuoteText.trim()) && (
                      <TouchableOpacity
                        activeOpacity={0.75}
                        onPress={() => {
                          Haptics.selectionAsync().catch(() => {});
                          onChangeCustomQuoteText('');
                        }}
                        style={styles.clearCustomBtn}
                      >
                        <Ionicons name="close-circle" size={18} color="rgba(255,255,255,0.68)" />
                      </TouchableOpacity>
                    )}
                  </View>

                  {loadingLyrics ? (
                    <ActivityIndicator size="small" color="#FFFFFF" style={{ marginVertical: 10 }} />
                  ) : lyricLines.length > 0 ? (
                    <FlatList
                      data={lyricLines}
                      keyExtractor={(l) => `ed-l-${l.index}`}
                      style={styles.linesMiniList}
                      showsVerticalScrollIndicator={false}
                      renderItem={({ item }) => {
                        const active = !customQuoteText.trim() && selectedLineIndices.includes(item.index);
                        return (
                          <TouchableOpacity
                            activeOpacity={0.72}
                            onPress={() => {
                              if (customQuoteText.trim()) onChangeCustomQuoteText('');
                              onToggleLineIdx(item.index);
                            }}
                            style={[
                              styles.linePickItem,
                              { flexDirection: isAr ? 'row-reverse' : 'row' },
                              active && styles.linePickItemActive,
                            ]}
                          >
                            <Ionicons
                              name={active ? 'checkmark-circle' : 'ellipse-outline'}
                              size={17}
                              color={active ? '#34D399' : 'rgba(255,255,255,0.34)'}
                            />
                            <Text
                              style={[
                                styles.linePickTxt,
                                { textAlign: isAr ? 'right' : 'left' },
                                active && styles.linePickTxtActive,
                              ]}
                              numberOfLines={2}
                            >
                              {item.text}
                            </Text>
                          </TouchableOpacity>
                        );
                      }}
                    />
                  ) : (
                    <Text style={styles.noSyncedLyricsHint}>
                      {isAr
                        ? 'اكتب أي مقطع من الأغنية في الحقل أعلاه ليظهر فورًا على البطاقة.'
                        : 'Type any verse in the box above to preview it live on your card.'}
                    </Text>
                  )}
                </View>
              )}
            </View>
          </View>
        ) : (
          /* Default Bottom Bar (Exact Spotify Screenshot 9: 4 Tool Icons + White Done Pill) */
          <View style={styles.mainEditorBottom}>
            <View style={styles.toolsIconRow}>
              <TouchableOpacity
                activeOpacity={0.78}
                onPress={() => {
                  Haptics.selectionAsync().catch(() => {});
                  setActiveTray('color');
                }}
                style={styles.toolTile}
              >
                <View
                  style={[
                    styles.colorSwatchMini,
                    { backgroundColor: activeSwatch.swatchColor },
                  ]}
                />
                <Text style={styles.toolTileLabel}>{isAr ? 'اللون' : 'Color'}</Text>
              </TouchableOpacity>

              <TouchableOpacity
                activeOpacity={0.78}
                onPress={() => {
                  Haptics.selectionAsync().catch(() => {});
                  setActiveTray('images');
                }}
                style={styles.toolTile}
              >
                <Ionicons name="image-outline" size={21} color="#FFFFFF" />
                <Text style={styles.toolTileLabel}>{isAr ? 'الصور' : 'Images'}</Text>
              </TouchableOpacity>

              <TouchableOpacity
                activeOpacity={0.78}
                onPress={() => {
                  Haptics.selectionAsync().catch(() => {});
                  setActiveTray('text');
                }}
                style={styles.toolTile}
              >
                <View style={styles.textBadgeIcon}>
                  <Text style={styles.textBadgeLetter}>A</Text>
                </View>
                <Text style={styles.toolTileLabel}>{isAr ? 'النص' : 'Text'}</Text>
              </TouchableOpacity>

              <TouchableOpacity
                activeOpacity={0.78}
                onPress={() => {
                  Haptics.selectionAsync().catch(() => {});
                  setActiveTray('stickers');
                }}
                style={styles.toolTile}
              >
                <Ionicons name="happy-outline" size={22} color="#FFFFFF" />
                <Text style={styles.toolTileLabel}>{isAr ? 'ملصقات' : 'Stickers'}</Text>
              </TouchableOpacity>
            </View>

            <TouchableOpacity
              activeOpacity={0.85}
              onPress={() => {
                Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                onDone();
              }}
              style={styles.donePillBtn}
            >
              <Text style={styles.donePillTxt}>{isAr ? 'تم' : 'Done'}</Text>
            </TouchableOpacity>
          </View>
        )}
      </View>
    );
  }
);

const styles = StyleSheet.create({
  root: {
    ...StyleSheet.absoluteFill,
    zIndex: 50,
    justifyContent: 'space-between',
  },
  topBar: {
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
  },
  backBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
  },
  editLinesTopPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 18,
    backgroundColor: 'rgba(255, 255, 255, 0.14)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.22)',
  },
  editLinesTopPillActive: {
    backgroundColor: '#FFFFFF',
  },
  editLinesTopTxt: {
    color: '#FFFFFF',
    fontSize: 12.5,
    fontWeight: '700',
  },
  stageCenter: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardShadow: {
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 16 },
    shadowOpacity: 0.45,
    shadowRadius: 24,
    elevation: 14,
  },
  mainEditorBottom: {
    alignItems: 'center',
    paddingHorizontal: 20,
    gap: 18,
  },
  toolsIconRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
  },
  toolTile: {
    width: 68,
    height: 66,
    borderRadius: 16,
    backgroundColor: 'rgba(0, 0, 0, 0.36)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.16)',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  toolTileLabel: {
    color: '#FFFFFF',
    fontSize: 11.5,
    fontWeight: '600',
  },
  colorSwatchMini: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 2,
    borderColor: 'rgba(255,255,255,0.65)',
  },
  textBadgeIcon: {
    width: 22,
    height: 22,
    borderRadius: 5,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  textBadgeLetter: {
    color: '#0D0E12',
    fontSize: 14,
    fontWeight: '900',
  },
  donePillBtn: {
    width: 196,
    height: 48,
    borderRadius: 24,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  donePillTxt: {
    color: '#0D0E12',
    fontSize: 16,
    fontWeight: '800',
  },
  // Floating Liquid Glass Tool Tray
  floatingTrayWrap: {
    paddingHorizontal: 14,
  },
  floatingTrayCard: {
    borderRadius: 26,
    backgroundColor: 'rgba(28, 30, 38, 0.90)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.18)',
    paddingHorizontal: 16,
    paddingBottom: 18,
    paddingTop: 6,
  },
  trayGrabberBtn: {
    alignItems: 'center',
    paddingVertical: 8,
    marginBottom: 4,
  },
  trayGrabber: {
    width: 36,
    height: 4,
    borderRadius: 2,
    backgroundColor: 'rgba(255, 255, 255, 0.42)',
  },
  colorTrayWrap: {
    gap: 8,
    paddingVertical: 6,
  },
  colorTrayHint: {
    color: 'rgba(255, 255, 255, 0.72)',
    fontSize: 11.5,
    fontWeight: '700',
    textAlign: 'center',
  },
  colorTrayRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 4,
    paddingHorizontal: 2,
  },
  colorSwatchCol: {
    alignItems: 'center',
    gap: 5,
    width: 54,
  },
  colorSwatchLbl: {
    color: 'rgba(255, 255, 255, 0.64)',
    fontSize: 10,
    fontWeight: '600',
    textAlign: 'center',
  },
  colorSwatchLblActive: {
    color: '#FFFFFF',
    fontWeight: '800',
  },
  transparentDotFill: {
    width: '100%',
    height: '100%',
    borderRadius: 18,
    overflow: 'hidden',
  },
  checkerMiniRow: {
    flex: 1,
    flexDirection: 'row',
  },
  checkerLight: {
    flex: 1,
    backgroundColor: '#D1D5DB',
  },
  checkerDark: {
    flex: 1,
    backgroundColor: '#4B5563',
  },
  colorDotOuter: {
    width: 44,
    height: 44,
    borderRadius: 22,
    padding: 3,
    borderWidth: 2,
    borderColor: 'rgba(255, 255, 255, 0.25)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  colorDotOuterActive: {
    borderColor: '#FFFFFF',
    transform: [{ scale: 1.08 }],
  },
  colorDotFill: {
    width: '100%',
    height: '100%',
    borderRadius: 18,
  },
  imagesTrayRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 20,
    paddingVertical: 8,
  },
  imageThumbBtn: {
    alignItems: 'center',
    gap: 6,
    padding: 4,
    borderRadius: 14,
    borderWidth: 2,
    borderColor: 'transparent',
  },
  imageThumbBtnActive: {
    borderColor: '#FFFFFF',
  },
  imageThumbImg: {
    width: 58,
    height: 58,
    borderRadius: 10,
  },
  galleryPickerBox: {
    width: 58,
    height: 58,
    borderRadius: 10,
    backgroundColor: 'rgba(255, 255, 255, 0.14)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  imageThumbCaption: {
    color: '#FFFFFF',
    fontSize: 11.5,
    fontWeight: '600',
  },
  textTrayCol: {
    gap: 14,
    paddingVertical: 6,
  },
  fontPillsRow: {
    gap: 8,
    paddingHorizontal: 2,
  },
  fontPill: {
    paddingHorizontal: 18,
    height: 38,
    borderRadius: 19,
    backgroundColor: 'rgba(255, 255, 255, 0.14)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  fontPillActive: {
    backgroundColor: '#FFFFFF',
  },
  fontPillTxt: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '700',
  },
  fontPillTxtActive: {
    color: '#0D0E12',
  },
  textSubActionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
  },
  segmentedMiniBox: {
    flexDirection: 'row',
    alignItems: 'center',
    height: 40,
    borderRadius: 14,
    backgroundColor: 'rgba(255, 255, 255, 0.14)',
    overflow: 'hidden',
  },
  segmentedMiniBtn: {
    width: 54,
    height: '100%',
    alignItems: 'center',
    justifyContent: 'center',
  },
  miniDivider: {
    width: StyleSheet.hairlineWidth,
    height: 22,
    backgroundColor: 'rgba(255, 255, 255, 0.22)',
  },
  caseBtnTxt: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '800',
  },
  translateMiniPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    height: 40,
    paddingHorizontal: 14,
    borderRadius: 14,
    backgroundColor: 'rgba(255, 255, 255, 0.14)',
  },
  translateMiniPillActive: {
    backgroundColor: '#FFFFFF',
  },
  translateMiniTxt: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '700',
  },
  stickersGridRow: {
    gap: 10,
    paddingVertical: 10,
  },
  stickerChoiceBtn: {
    width: 58,
    height: 58,
    borderRadius: 16,
    backgroundColor: 'rgba(255, 255, 255, 0.10)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  stickerChoiceEmoji: {
    fontSize: 34,
  },
  linesTrayCol: {
    gap: 8,
  },
  linesRuleHeader: {
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  linesRuleTitle: {
    flex: 1,
    color: 'rgba(255,255,255,0.78)',
    fontSize: 11.5,
    fontWeight: '700',
  },
  linesCounterBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 10,
    backgroundColor: 'rgba(52, 211, 153, 0.18)',
  },
  linesCounterBadgeWarn: {
    backgroundColor: 'rgba(251, 191, 36, 0.25)',
  },
  linesCounterTxt: {
    color: '#FFFFFF',
    fontSize: 10.5,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  customInputRow: {
    position: 'relative',
    justifyContent: 'center',
  },
  customQuoteInput: {
    minHeight: 50,
    maxHeight: 80,
    borderRadius: 12,
    backgroundColor: 'rgba(255, 255, 255, 0.10)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.22)',
    color: '#FFFFFF',
    fontSize: 13.5,
    fontWeight: '600',
    paddingHorizontal: 12,
    paddingRight: 32,
    paddingVertical: 8,
  },
  clearCustomBtn: {
    position: 'absolute',
    right: 8,
    top: 8,
    padding: 4,
  },
  linesMiniList: {
    maxHeight: 155,
  },
  linePickItem: {
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 10,
    marginBottom: 4,
    backgroundColor: 'rgba(255, 255, 255, 0.06)',
  },
  linePickItemActive: {
    backgroundColor: 'rgba(255, 255, 255, 0.22)',
  },
  linePickTxt: {
    flex: 1,
    color: 'rgba(255, 255, 255, 0.76)',
    fontSize: 13,
    fontWeight: '600',
  },
  linePickTxtActive: {
    color: '#FFFFFF',
    fontWeight: '800',
  },
  noSyncedLyricsHint: {
    color: 'rgba(255,255,255,0.58)',
    fontSize: 12,
    fontWeight: '600',
    textAlign: 'center',
    paddingVertical: 8,
  },
  // Drag to Delete Trash Dock (Exact Spotify Screenshot 7)
  trashDock: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingBottom: 16,
    gap: 10,
  },
  trashLabel: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '700',
  },
  trashCircle: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: 'rgba(0, 0, 0, 0.45)',
    borderWidth: 1.5,
    borderColor: 'rgba(255, 255, 255, 0.28)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  trashCircleHot: {
    backgroundColor: '#EF4444',
    borderColor: '#FFFFFF',
    transform: [{ scale: 1.15 }],
  },
});

export default LyricsCardEditorView;

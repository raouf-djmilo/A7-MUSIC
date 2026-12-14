import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Linking,
  Modal,
  NativeScrollEvent,
  NativeSyntheticEvent,
  PixelRatio,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from 'react-native';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import ViewShot, { captureRef } from 'react-native-view-shot';
import * as Clipboard from 'expo-clipboard';
import * as FileSystem from 'expo-file-system/legacy';
import * as Haptics from 'expo-haptics';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { getNativeMediaEngine } from '../../../modules/a7-media-engine/src';
import { ToastManager } from '../../components/InAppToast';
import type { ReactiveCoverPalette } from '../../services/coverColorExtractor';
import { downloadService, useDownloadStore } from '../../services/downloadService';
import { useNetworkStore } from '../../services/networkService';
import { cleanArtistName } from '../../services/youtubeMusicService';
import { useAudioStore, type Track } from '../../store/useAudioStore';
import type { LyricLine } from '../lyrics/lrcParser';
import {
  buildLyricsTrackKey,
  detectSmartTranslationTarget,
  resolveTrackLyricsAsync,
  translateLyricsLinesAsync,
} from '../lyrics/lyricsService';
import {
  A7BrandWatermark,
  LyricsShareCard,
  SongShareCard,
  TransparentPreviewGrid,
  type ShareCardLyricQuote,
} from './ShareCardCanvas';
import { LyricsCardEditorView } from './LyricsCardEditorView';
import { VideoClipTrimmerView, type ClipVisualMode } from './VideoClipTrimmerView';
import {
  exportTrimmedDashAudioToFile,
  exportTrimmedDashVideoToFile,
} from './dashClipMuxer';
import {
  materializeOnlineMediaForShare,
  openNativeIosShareSheet,
  saveShareAssetToPhotos,
} from './shareExportHelper';
import {
  resolveShareClipMediaForTrack,
  resolveYouTubeClipExportPlan,
  type ResolvedShareClipMedia,
} from './shareVideoResolver';
import {
  buildShareSwatchesFromCover,
  buildTrackShareUrl,
  MAX_LYRICS_QUOTE_CHARS,
  MAX_LYRICS_QUOTE_LINES,
  MAX_VIDEO_CLIP_SECONDS,
  pickSmartDefaultLyricIndices,
  SHARE_EXPORT_4K_PIXEL_WIDTH,
  VIDEO_ASPECT_PRESETS,
  type LyricsBgMode,
  type LyricsFontPreset,
  type LyricsTextAlign,
  type ShareMode,
  type ShareStickerItem,
  type VideoClipAspectId,
  type VideoCropFit,
} from './shareStudio.types';

export interface MusicShareStudioModalProps {
  visible: boolean;
  onClose: () => void;
  track: Track;
  artworkSource: any;
  coverPalette?: ReactiveCoverPalette | null;
  isAr: boolean;
}

const MODE_ORDER: ShareMode[] = ['song', 'lyrics', 'video'];

function formatSecShort(sec: number): string {
  const s = Math.max(0, Math.round(sec || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function waitForPaint(ms = 90): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        setTimeout(resolve, ms);
      });
    });
  });
}

/**
 * Native-First iOS 3-Mode 4K Music Share Studio (`Song` | `Lyrics` | `Video / Audio Clip`):
 * - True 4K Ultra-HD Card Export (`2160 × ~2420 px` native CoreAnimation render pass, 0 MB idle RAM).
 * - Cover-Driven Swatch Suite: Cover Solids, 3-Stop Cover Dégradés, True Transparent PNG, Standard Presets, Cover Photo.
 * - Dual-Mode Clip Studio (`Video` + optional `Cover & Audio` auto-fallback for audio-only tracks -> zero dead errors!).
 * - Direct Native iOS Share Sheet with clean track filename + fixed write-only Save to iPhone Photos.
 */
export const MusicShareStudioModal: React.FC<MusicShareStudioModalProps> = React.memo(
  ({ visible, onClose, track, artworkSource, coverPalette, isAr }) => {
    const insets = useSafeAreaInsets();
    const { width: winW, height: winH } = useWindowDimensions();

    const carouselRef = useRef<any>(null);
    const songShotRef = useRef<any>(null);
    const lyricsShotRef = useRef<any>(null);
    const export4kRef = useRef<any>(null);

    const [mode, setMode] = useState<ShareMode>('song');
    const [activeEditor, setActiveEditor] = useState<'none' | 'lyrics' | 'video'>('none');
    const [busyKind, setBusyKind] = useState<'share' | 'save' | null>(null);
    const [busyLabel, setBusyLabel] = useState<string | null>(null);
    const [active4kCapture, setActive4kCapture] = useState<'song' | 'lyrics' | null>(null);

    // 1. Song Card State
    const [songSwatchIdx, setSongSwatchIdx] = useState<number>(0);
    const [songPhotoBg, setSongPhotoBg] = useState<boolean>(false);

    // 2. Lyrics Card State
    const [lyricsSwatchIdx, setLyricsSwatchIdx] = useState<number>(0);
    const [lyricsBgMode, setLyricsBgMode] = useState<LyricsBgMode>('color');
    const [customPhotoUri, setCustomPhotoUri] = useState<string | null>(null);
    const [fontPreset, setFontPreset] = useState<LyricsFontPreset>('classic');
    const [textAlign, setTextAlign] = useState<LyricsTextAlign>('auto');
    const [uppercase, setUppercase] = useState<boolean>(false);
    const [stickers, setStickers] = useState<ShareStickerItem[]>([]);
    const [customQuoteText, setCustomQuoteText] = useState<string>('');

    // Lazy-loaded lyrics for Lyrics card
    const trackKey = buildLyricsTrackKey(track);
    const [lyricsLoadedKey, setLyricsLoadedKey] = useState<string>('');
    const [loadingLyrics, setLoadingLyrics] = useState<boolean>(false);
    const [lyricLines, setLyricLines] = useState<LyricLine[]>([]);
    const [selectedLineIndices, setSelectedLineIndices] = useState<number[]>([]);
    const [includeTranslation, setIncludeTranslation] = useState<boolean>(false);
    const [translatedMap, setTranslatedMap] = useState<string[] | null>(null);
    const [translating, setTranslating] = useState<boolean>(false);

    // 3. Dual-Mode Video / Cover+Audio Clip State (<= 60s)
    const totalDurationSec = Math.max(15, Math.round((track.duration || 180000) / 1000));
    const [clipStartSec, setClipStartSec] = useState<number>(0);
    const [clipEndSec, setClipEndSec] = useState<number>(Math.min(30, totalDurationSec));
    const [videoAspectId, setVideoAspectId] = useState<VideoClipAspectId>('9:16');
    const [freeRatio, setFreeRatio] = useState<number>(0.75);
    const [cropFit, setCropFit] = useState<VideoCropFit>('fill');
    const [clipVisualMode, setClipVisualMode] = useState<ClipVisualMode>('video');

    const [localFiles, setLocalFiles] = useState<{
      videoLocalUri: string | null;
      audioLocalUri: string | null;
    }>(() => ({
      videoLocalUri: track.videoUrl?.startsWith('file://') ? track.videoUrl : null,
      audioLocalUri: track.audioUrl?.startsWith('file://') ? track.audioUrl : null,
    }));
    const [clipMedia, setClipMedia] = useState<ResolvedShareClipMedia | null>(null);
    const [probingMedia, setProbingMedia] = useState<boolean>(false);
    const probedTrackIdRef = useRef<string>('');
    const probeAbortRef = useRef<AbortController | null>(null);

    const dlProgress = useDownloadStore((s) => s.getTrackProgress(track.videoId));

    const swatches = useMemo(() => buildShareSwatchesFromCover(coverPalette), [coverPalette]);
    const activeSongSwatch = swatches[songSwatchIdx] || swatches[0];
    const activeLyricsSwatch = swatches[lyricsSwatchIdx] || swatches[0];

    // Pause main music player while inside the live Clip Studio so audio never plays twice!
    useEffect(() => {
      if (activeEditor !== 'video') return;
      const store = useAudioStore.getState();
      if (store.isPlaying) {
        store.togglePlay?.();
      }
    }, [activeEditor]);

    // Reset transient state cleanly when track changes
    useEffect(() => {
      setCustomQuoteText('');
      setStickers([]);
      setIncludeTranslation(false);
      setTranslatedMap(null);
      setClipStartSec(0);
      setClipEndSec(Math.min(30, Math.max(15, Math.round((track.duration || 180000) / 1000))));
      setLocalFiles({
        videoLocalUri: track.videoUrl?.startsWith('file://') ? track.videoUrl : null,
        audioLocalUri: track.audioUrl?.startsWith('file://') ? track.audioUrl : null,
      });
      setClipMedia(null);
      setClipVisualMode('video');
      probedTrackIdRef.current = '';
      probeAbortRef.current?.abort();
    }, [track.videoId, track.duration, track.videoUrl, track.audioUrl]);

    // Check local downloaded audio/video files whenever modal opens or downloads update
    useEffect(() => {
      if (!visible || !track.videoId) return;
      downloadService
        .getLocalTrack(track.videoId)
        .then((rec) => {
          if (rec) {
            setLocalFiles({
              videoLocalUri: rec.videoLocalUri || (track.videoUrl?.startsWith('file://') ? track.videoUrl : null),
              audioLocalUri: rec.audioLocalUri || (track.audioUrl?.startsWith('file://') ? track.audioUrl : null),
            });
          }
        })
        .catch(() => {});
    }, [visible, track.videoId, track.videoUrl, track.audioUrl, dlProgress?.status]);

    // Dual-Mode Clip Media Probe (IOS 720p H.264 + AAC M4A + HLS + Official MV Bridge + Audio-Only Auto-Fallback)
    const runClipMediaProbe = useCallback(async () => {
      probeAbortRef.current?.abort();
      const ctrl = new AbortController();
      probeAbortRef.current = ctrl;

      probedTrackIdRef.current = track.videoId || track.title || 'active';
      setProbingMedia(true);
      try {
        const isOnline = useNetworkStore.getState().isOnline;
        const resolved = await resolveShareClipMediaForTrack(
          track,
          localFiles,
          isOnline,
          ctrl.signal
        );
        if (ctrl.signal.aborted) return;
        setClipMedia(resolved);
        // Auto-select Video when real video exists, or Cover+Audio automatically for audio-only tracks!
        setClipVisualMode(resolved.hasVideo && !resolved.isStaticArtTrack ? 'video' : 'cover');
        if (resolved.durationSec && resolved.durationSec > 15) {
          setClipEndSec((prev) => Math.min(prev, resolved.durationSec!));
        }
      } catch {
        // Never block UI with an error screen: fallback gracefully to Cover mode
        if (!ctrl.signal.aborted) {
          setClipVisualMode('cover');
        }
      } finally {
        if (!ctrl.signal.aborted) {
          setProbingMedia(false);
        }
      }
    }, [track, localFiles]);

    useEffect(() => {
      if (!visible) return;
      if (mode !== 'video' && activeEditor !== 'video') return;
      if (clipMedia || probingMedia) return;
      const trackSig = track.videoId || track.title || 'active';
      if (probedTrackIdRef.current === trackSig) return;
      runClipMediaProbe();
    }, [
      visible,
      mode,
      activeEditor,
      clipMedia,
      probingMedia,
      track.videoId,
      track.title,
      runClipMediaProbe,
    ]);

    useEffect(() => {
      return () => {
        probeAbortRef.current?.abort();
      };
    }, []);

    // Lazy-load lyrics only when user visits Lyrics mode or opens Lyrics Editor
    useEffect(() => {
      if (!visible) return;
      if (mode !== 'lyrics' && activeEditor !== 'lyrics') return;
      if (lyricsLoadedKey === trackKey) return;

      const controller = new AbortController();
      setLoadingLyrics(true);
      setTranslatedMap(null);
      setIncludeTranslation(false);

      resolveTrackLyricsAsync(track, { signal: controller.signal })
        .then((res) => {
          if (controller.signal.aborted) return;
          const lines = res?.lines ?? [];
          setLyricLines(lines);
          setLyricsLoadedKey(trackKey);
          setSelectedLineIndices(pickSmartDefaultLyricIndices(lines));
        })
        .catch(() => {
          if (!controller.signal.aborted) {
            setLyricLines([]);
            setLyricsLoadedKey(trackKey);
          }
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoadingLyrics(false);
        });

      return () => controller.abort();
    }, [visible, mode, activeEditor, trackKey, lyricsLoadedKey, track]);

    const quoteLines = useMemo<ShareCardLyricQuote[]>(() => {
      if (customQuoteText.trim()) {
        return customQuoteText
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean)
          .slice(0, MAX_LYRICS_QUOTE_LINES)
          .map((text) => ({ text }));
      }
      return selectedLineIndices
        .map((i) => lyricLines[i])
        .filter(Boolean)
        .slice(0, MAX_LYRICS_QUOTE_LINES)
        .map((line) => ({
          text: line.text,
          translation: includeTranslation ? translatedMap?.[line.index] : undefined,
        }));
    }, [customQuoteText, selectedLineIndices, lyricLines, includeTranslation, translatedMap]);

    // Carousel Preview Sizing
    const cardGap = 14;
    const cardWidth = Math.min(Math.round(winW * 0.76), 312);
    const cardHeight = Math.min(Math.round(winH * 0.43), Math.round(cardWidth * 1.12));
    const sideInset = Math.max(16, Math.round((winW - cardWidth) / 2));
    const snapInterval = cardWidth + cardGap;

    // True Native 4K Export Sizing (2160 px wide × ~2420 px tall at device PixelRatio -> 5.2 MP!)
    const devicePixelRatio = Math.max(2, Math.min(3, PixelRatio.get() || 3));
    const export4kPtWidth = Math.round(SHARE_EXPORT_4K_PIXEL_WIDTH / devicePixelRatio);
    const export4kPtHeight = Math.round(export4kPtWidth * (cardHeight / cardWidth));

    const handleSelectMode = useCallback(
      (nextMode: ShareMode) => {
        Haptics.selectionAsync().catch(() => {});
        setMode(nextMode);
        const idx = MODE_ORDER.indexOf(nextMode);
        if (idx >= 0) {
          carouselRef.current?.scrollTo({ x: idx * snapInterval, animated: true });
        }
      },
      [snapInterval]
    );

    const handleCarouselMomentumEnd = useCallback(
      (e: NativeSyntheticEvent<NativeScrollEvent>) => {
        const idx = Math.max(
          0,
          Math.min(MODE_ORDER.length - 1, Math.round(e.nativeEvent.contentOffset.x / snapInterval))
        );
        const nextMode = MODE_ORDER[idx];
        if (nextMode && nextMode !== mode) {
          Haptics.selectionAsync().catch(() => {});
          setMode(nextMode);
        }
      },
      [snapInterval, mode]
    );

    const handleCycleTextAlign = useCallback(() => {
      const order: LyricsTextAlign[] = ['auto', 'center', 'left', 'right'];
      setTextAlign((prev) => order[(order.indexOf(prev) + 1) % order.length]);
    }, []);

    const handleAddSticker = useCallback((emoji: string) => {
      setStickers((prev) => [
        ...prev.slice(-5),
        {
          id: `st_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          emoji,
          x: ((prev.length % 3) - 1) * 28,
          y: 36 - (prev.length % 2) * 32,
          scale: 1,
        },
      ]);
    }, []);

    const handleUpdateSticker = useCallback(
      (id: string, x: number, y: number, shouldDelete: boolean) => {
        if (shouldDelete) {
          Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
          setStickers((prev) => prev.filter((s) => s.id !== id));
          return;
        }
        setStickers((prev) => prev.map((s) => (s.id === id ? { ...s, x, y } : s)));
      },
      []
    );

    const handleToggleLineIdx = useCallback(
      (idx: number) => {
        Haptics.selectionAsync().catch(() => {});
        setSelectedLineIndices((prev) => {
          if (prev.includes(idx)) {
            return prev.length > 1 ? prev.filter((i) => i !== idx) : prev;
          }
          const candidateLineLen = (lyricLines[idx]?.text || '').trim().length;
          let next = [...prev, idx].sort((a, b) => a - b);
          if (next.length > MAX_LYRICS_QUOTE_LINES) {
            next = next.slice(next.length - MAX_LYRICS_QUOTE_LINES);
          }
          let totalChars = next.reduce((sum, i) => sum + (lyricLines[i]?.text || '').trim().length, 0);
          while (
            next.length > 1 &&
            totalChars > MAX_LYRICS_QUOTE_CHARS &&
            candidateLineLen < MAX_LYRICS_QUOTE_CHARS
          ) {
            const firstDist = Math.abs(next[0] - idx);
            const lastDist = Math.abs(next[next.length - 1] - idx);
            if (firstDist >= lastDist) next.shift();
            else next.pop();
            totalChars = next.reduce((sum, i) => sum + (lyricLines[i]?.text || '').trim().length, 0);
          }
          return next;
        });
      },
      [lyricLines]
    );

    const handleToggleTranslation = useCallback(async () => {
      if (lyricLines.length === 0) return;
      Haptics.selectionAsync().catch(() => {});
      if (includeTranslation) {
        setIncludeTranslation(false);
        return;
      }
      setIncludeTranslation(true);
      if (translatedMap && translatedMap.length === lyricLines.length) return;
      setTranslating(true);
      try {
        const targetLang = detectSmartTranslationTarget(lyricLines, isAr);
        const res = await translateLyricsLinesAsync(trackKey, lyricLines, targetLang);
        if (res) setTranslatedMap(res);
        else setIncludeTranslation(false);
      } finally {
        setTranslating(false);
      }
    }, [lyricLines, includeTranslation, translatedMap, isAr, trackKey]);

    // ─── True 4K Ultra-HD Card Capture Helper (2160 × ~2420 px Native Render Pass) ───

    const captureCardIn4K = useCallback(
      async (kind: 'song' | 'lyrics'): Promise<string | null> => {
        setBusyLabel(isAr ? 'جاري التصدير 4K...' : 'Rendering 4K...');
        setActive4kCapture(kind);
        try {
          await waitForPaint(110);
          if (export4kRef.current) {
            const uri = await captureRef(export4kRef, {
              format: 'png',
              quality: 1.0,
              result: 'tmpfile',
              width: export4kPtWidth,
              height: export4kPtHeight,
            });
            if (uri) return uri;
          }
        } catch {
          // Fallback cleanly to visible card scaled up
        } finally {
          setActive4kCapture(null);
        }

        const fallbackRef = kind === 'song' ? songShotRef : lyricsShotRef;
        if (!fallbackRef.current) return null;
        return await captureRef(fallbackRef, {
          format: 'png',
          quality: 1.0,
          result: 'tmpfile',
          width: export4kPtWidth,
          height: export4kPtHeight,
        });
      },
      [isAr, export4kPtWidth, export4kPtHeight]
    );

    // ─── Unified Export Pipeline (4K Song PNG | 4K Lyrics PNG | Video Clip MP4 | Cover+Audio Clip) ───

    const prepareExportAsset = useCallback(
      async (
        targetMode: ShareMode,
        destination: 'share' | 'save'
      ): Promise<{ uri: string; ext: 'png' | 'mp4' | 'm4a' } | null> => {
        if (targetMode === 'song' || targetMode === 'lyrics') {
          const uri = await captureCardIn4K(targetMode);
          return uri ? { uri, ext: 'png' } : null;
        }

        // Mode === 'video': Resolve clip media if not yet ready
        let media = clipMedia;
        if (!media) {
          setBusyLabel(isAr ? 'جاري تجهيز المقطع...' : 'Loading clip...');
          media = await resolveShareClipMediaForTrack(
            track,
            localFiles,
            useNetworkStore.getState().isOnline
          );
          setClipMedia(media);
        }

        const nativeMod = getNativeMediaEngine();
        const targetRatio =
          videoAspectId === 'free'
            ? freeRatio
            : (VIDEO_ASPECT_PRESETS.find((p) => p.id === videoAspectId)?.ratio ?? 9 / 16);
        const safeEnd = Math.min(clipEndSec, clipStartSec + MAX_VIDEO_CLIP_SECONDS);

        const effectiveVisual: ClipVisualMode =
          media.localVideoUri || (media.hasVideo && media.youtubeVideoId)
            ? clipVisualMode
            : 'cover';

        // ── PATH A: COVER + AUDIO MODE ──
        if (effectiveVisual === 'cover') {
          let localAudioPath: string | null = null;
          if (media.directAudioSource?.uri) {
            setBusyLabel(isAr ? 'جاري تجهيز الصوت 0%' : 'Preparing audio 0%');
            localAudioPath = await materializeOnlineMediaForShare(
              media.directAudioSource.uri,
              media.directAudioSource.headers,
              `aud_${media.youtubeVideoId || track.videoId || 'clip'}`,
              'm4a',
              (r) => {
                const pct = Math.max(1, Math.min(99, Math.round(r * 100)));
                setBusyLabel(isAr ? `جاري تجهيز الصوت ${pct}%` : `Preparing audio ${pct}%`);
              }
            );
          } else if (media.youtubeVideoId && useNetworkStore.getState().isOnline) {
            // In Expo Go when saving Cover mode to Photos (which requires PNG/MP4), save 4K Cover Card immediately
            if (destination === 'save' && !nativeMod?.exportCoverAudioClip) {
              const cardPng = await captureCardIn4K('song');
              return cardPng ? { uri: cardPng, ext: 'png' } : null;
            }
            const plan = await resolveYouTubeClipExportPlan(
              media.youtubeVideoId,
              'audio',
              (msg) => setBusyLabel(msg)
            );
            if (!plan.audioUrl) {
              throw new Error(isAr ? 'تعذر استخراج مسار الصوت حالياً.' : 'Audio stream unavailable.');
            }
            const audioDest = `${FileSystem.cacheDirectory}a7_aud_${media.youtubeVideoId}_${Math.round(clipStartSec)}_${Math.round(safeEnd)}.m4a`;
            setBusyLabel(isAr ? 'جاري قص الصوت 0%' : 'Trimming audio 0%');
            try {
              const trimmedAud = await exportTrimmedDashAudioToFile({
                audioUrl: plan.audioUrl,
                headers: plan.headers,
                audioContentLength: plan.audioContentLength,
                startSec: clipStartSec,
                endSec: safeEnd,
                destUri: audioDest,
                onProgress: (r) => {
                  const pct = Math.max(1, Math.min(99, Math.round(r * 100)));
                  setBusyLabel(isAr ? `جاري قص الصوت ${pct}%` : `Trimming audio ${pct}%`);
                },
              });
              localAudioPath = trimmedAud.uri;
            } catch {
              localAudioPath = await materializeOnlineMediaForShare(
                plan.audioUrl,
                plan.headers,
                `aud_${media.youtubeVideoId}`,
                'm4a',
                (r) => {
                  const pct = Math.max(1, Math.min(99, Math.round(r * 100)));
                  setBusyLabel(isAr ? `جاري تحميل الصوت ${pct}%` : `Downloading audio ${pct}%`);
                }
              );
            }
          }

          if (!localAudioPath) {
            const cardUri = await captureCardIn4K('song');
            return cardUri ? { uri: cardUri, ext: 'png' } : null;
          }

          // In Native iOS .ipa builds: hardware-encode 4K Cover Card + Trimmed AAC Audio -> HD MP4 Video!
          if (nativeMod?.exportCoverAudioClip) {
            const coverPng = await captureCardIn4K('song');
            if (coverPng) {
              setBusyLabel(isAr ? 'جاري دمج الغلاف والصوت...' : 'Creating HD Cover Clip...');
              const outMp4 = `${FileSystem.cacheDirectory}a7_cover_clip_${Date.now()}.mp4`;
              const isPreTrimmed = localAudioPath.includes('a7_aud_');
              const exported = await nativeMod.exportCoverAudioClip(
                coverPng,
                localAudioPath,
                isPreTrimmed ? 0 : clipStartSec,
                isPreTrimmed ? Math.max(2, safeEnd - clipStartSec) : safeEnd,
                targetRatio,
                outMp4
              );
              return { uri: exported, ext: 'mp4' };
            }
          }

          if (destination === 'save') {
            const cardPng = await captureCardIn4K('song');
            return cardPng ? { uri: cardPng, ext: 'png' } : null;
          }
          return { uri: localAudioPath, ext: 'm4a' };
        }

        // ── PATH B: REAL VIDEO MODE (Local Offline MP4 OR Zero-403 VISIONOS Trimmed HD MP4) ──
        if (media.localVideoUri) {
          if (nativeMod?.exportTrimmedVideoClip) {
            setBusyLabel(isAr ? 'جاري قص الفيديو...' : 'Trimming video...');
            const outPath = `${FileSystem.cacheDirectory}a7_trim_${Date.now()}.mp4`;
            const exported = await nativeMod.exportTrimmedVideoClip(
              media.localVideoUri,
              clipStartSec,
              safeEnd,
              targetRatio,
              cropFit,
              outPath,
              null
            );
            return { uri: exported, ext: 'mp4' };
          }
          return { uri: media.localVideoUri, ext: 'mp4' };
        }

        if (!media.youtubeVideoId) {
          throw new Error(
            isAr ? 'تعذر تجهيز ملف الفيديو للتصدير حالياً.' : 'Could not prepare video file right now.'
          );
        }

        const plan = await resolveYouTubeClipExportPlan(
          media.youtubeVideoId,
          'video',
          (msg) => setBusyLabel(msg)
        );

        let trimmedLocalMp4: string;
        let nativeTrimStart = clipStartSec;
        let nativeTrimEnd = safeEnd;

        if (plan.mode === 'dash' && plan.videoUrl && plan.audioUrl) {
          const clipCachePath = `${FileSystem.cacheDirectory}a7_clip_${media.youtubeVideoId}_${Math.round(clipStartSec)}_${Math.round(safeEnd)}.mp4`;
          const cachedClipInfo = await FileSystem.getInfoAsync(clipCachePath).catch(() => null);
          if (
            cachedClipInfo?.exists &&
            'size' in cachedClipInfo &&
            Number(cachedClipInfo.size || 0) > 64 * 1024
          ) {
            trimmedLocalMp4 = clipCachePath;
            nativeTrimStart = 0;
            nativeTrimEnd = Math.max(2, safeEnd - clipStartSec);
          } else {
            setBusyLabel(
              isAr
                ? `جاري قص الفيديو ${plan.qualityLabel} 0%`
                : `Exporting ${plan.qualityLabel} 0%`
            );
            const built = await exportTrimmedDashVideoToFile({
              videoUrl: plan.videoUrl,
              audioUrl: plan.audioUrl,
              headers: plan.headers,
              videoContentLength: plan.videoContentLength,
              audioContentLength: plan.audioContentLength,
              startSec: clipStartSec,
              endSec: safeEnd,
              destUri: clipCachePath,
              onProgress: (r) => {
                const pct = Math.max(1, Math.min(99, Math.round(r * 100)));
                setBusyLabel(
                  isAr
                    ? `جاري قص الفيديو ${plan.qualityLabel} ${pct}%`
                    : `Exporting ${plan.qualityLabel} ${pct}%`
                );
              },
            });
            trimmedLocalMp4 = built.uri;
            nativeTrimStart = built.trimOffsetStartSec;
            nativeTrimEnd = built.trimOffsetEndSec;
          }
        } else if (plan.videoUrl) {
          setBusyLabel(isAr ? 'جاري تحميل الفيديو 0%' : 'Downloading video 0%');
          trimmedLocalMp4 = await materializeOnlineMediaForShare(
            plan.videoUrl,
            plan.headers,
            `vmux_${media.youtubeVideoId}`,
            'mp4',
            (r) => {
              const pct = Math.max(1, Math.min(99, Math.round(r * 100)));
              setBusyLabel(isAr ? `جاري تحميل الفيديو ${pct}%` : `Downloading video ${pct}%`);
            }
          );
        } else {
          throw new Error(
            isAr ? 'تعذر تجهيز ملف الفيديو للتصدير حالياً.' : 'Could not export video clip right now.'
          );
        }

        if (nativeMod?.exportTrimmedVideoClip) {
          setBusyLabel(isAr ? 'جاري ضبط المقاس والجودة...' : 'Cropping HD video...');
          const outPath = `${FileSystem.cacheDirectory}a7_trim_${Date.now()}.mp4`;
          const exported = await nativeMod.exportTrimmedVideoClip(
            trimmedLocalMp4,
            nativeTrimStart,
            nativeTrimEnd,
            targetRatio,
            cropFit,
            outPath,
            null
          );
          return { uri: exported, ext: 'mp4' };
        }
        return { uri: trimmedLocalMp4, ext: 'mp4' };
      },
      [
        captureCardIn4K,
        clipMedia,
        isAr,
        track,
        localFiles,
        videoAspectId,
        freeRatio,
        clipEndSec,
        clipStartSec,
        clipVisualMode,
        cropFit,
      ]
    );

    const handleNativeShare = useCallback(
      async (overrideMode?: ShareMode) => {
        if (busyKind) return;
        const targetMode = overrideMode || mode;
        setBusyKind('share');
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
        try {
          const asset = await prepareExportAsset(targetMode, 'share');
          if (!asset) return;
          await openNativeIosShareSheet(asset.uri, {
            trackTitle: track.title,
            ext: asset.ext,
            fallbackMessage: `${track.title} — ${cleanArtistName(track.artist)}\n${buildTrackShareUrl(track)}`,
            isAr,
          });
        } catch (err: any) {
          const msg = String(err?.message || '');
          if (!msg.toLowerCase().includes('cancel')) {
            ToastManager.show({
              title: isAr ? 'تعذرت المشاركة' : 'Share Failed',
              subtitle: msg || undefined,
              icon: 'alert-circle-outline',
            });
          }
        } finally {
          setBusyKind(null);
          setBusyLabel(null);
        }
      },
      [busyKind, mode, prepareExportAsset, track, isAr]
    );

    const handleSaveToPhotos = useCallback(
      async (overrideMode?: ShareMode) => {
        if (busyKind) return;
        const targetMode = overrideMode || mode;
        setBusyKind('save');
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
        try {
          const asset = await prepareExportAsset(targetMode, 'save');
          if (!asset) return;

          if (asset.ext === 'm4a') {
            await openNativeIosShareSheet(asset.uri, {
              trackTitle: track.title,
              ext: 'm4a',
              isAr,
            });
            return;
          }

          setBusyLabel(isAr ? 'جاري الحفظ في الصور...' : 'Saving to Photos...');
          await saveShareAssetToPhotos(asset.uri, track.title, asset.ext, isAr);

          Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
          ToastManager.show({
            title:
              asset.ext === 'mp4'
                ? isAr
                  ? 'تم حفظ الفيديو في معرض الصور'
                  : 'Video Saved to Photos'
                : isAr
                  ? 'تم حفظ البطاقة بجودة 4K في الصور'
                  : 'Saved 4K Card to Photos',
            subtitle: track.title,
            icon: 'checkmark-circle',
            duration: 2400,
          });
        } catch (err: any) {
          const msg = String(err?.message || '');
          if (err?.isPermissionDenied) {
            Alert.alert(
              isAr ? 'إذن معرض الصور مطلوب' : 'Photos Permission Needed',
              msg,
              [
                { text: isAr ? 'إلغاء' : 'Cancel', style: 'cancel' },
                {
                  text: isAr ? 'فتح الإعدادات' : 'Open Settings',
                  onPress: () => Linking.openSettings().catch(() => {}),
                },
              ]
            );
          } else {
            ToastManager.show({
              title: isAr ? 'تعذر الحفظ في الصور' : 'Could Not Save to Photos',
              subtitle: msg || undefined,
              icon: 'alert-circle-outline',
              duration: 3000,
            });
          }
        } finally {
          setBusyKind(null);
          setBusyLabel(null);
        }
      },
      [busyKind, mode, prepareExportAsset, track.title, isAr]
    );

    const handleCopyLink = useCallback(async () => {
      Haptics.selectionAsync().catch(() => {});
      await Clipboard.setStringAsync(buildTrackShareUrl(track)).catch(() => {});
      ToastManager.show({
        title: isAr ? 'تم نسخ رابط الأغنية' : 'Link Copied',
        subtitle: track.title,
        icon: 'link-outline',
        duration: 2000,
      });
    }, [track, isAr]);

    const effectiveTotalDurSec = clipMedia?.durationSec || totalDurationSec;
    const clipLenSec = Math.max(2, Math.min(MAX_VIDEO_CLIP_SECONDS, clipEndSec - clipStartSec));
    const clipRatioLabel =
      videoAspectId === 'free'
        ? `${isAr ? 'حر' : 'Free'} ${freeRatio.toFixed(2)}`
        : videoAspectId;
    const hasVideoReady = Boolean(clipMedia?.localVideoUri || (clipMedia?.hasVideo && clipMedia?.youtubeVideoId));
    const hasAudioReady = Boolean(clipMedia?.directAudioSource?.uri || clipMedia?.youtubeVideoId);

    return (
      <Modal
        visible={visible}
        animationType="slide"
        transparent
        presentationStyle="overFullScreen"
        onRequestClose={() => {
          if (activeEditor !== 'none') setActiveEditor('none');
          else onClose();
        }}
      >
        <GestureHandlerRootView style={{ flex: 1 }}>
          <View style={styles.modalBackdrop}>
            {/* On-Demand True 4K Native Export Stage (Mounted ONLY for ~180ms during capture -> 0 MB idle RAM!) */}
            {active4kCapture !== null && (
              <View pointerEvents="none" style={styles.hidden4kExportHost}>
                <ViewShot
                  ref={export4kRef}
                  options={{
                    format: 'png',
                    quality: 1.0,
                    result: 'tmpfile',
                    width: export4kPtWidth,
                    height: export4kPtHeight,
                  }}
                  style={{
                    width: export4kPtWidth,
                    height: export4kPtHeight,
                    backgroundColor: 'transparent',
                  }}
                >
                  {active4kCapture === 'song' ? (
                    <SongShareCard
                      track={track}
                      artworkSource={artworkSource}
                      swatch={activeSongSwatch}
                      useCoverPhotoBg={songPhotoBg}
                      width={export4kPtWidth}
                      height={export4kPtHeight}
                    />
                  ) : (
                    <LyricsShareCard
                      track={track}
                      artworkSource={artworkSource}
                      width={export4kPtWidth}
                      height={export4kPtHeight}
                      bgMode={lyricsBgMode}
                      customPhotoUri={customPhotoUri}
                      swatch={activeLyricsSwatch}
                      quoteLines={quoteLines}
                      fontPreset={fontPreset}
                      textAlign={textAlign}
                      uppercase={uppercase}
                      stickers={stickers}
                      interactiveStickers={false}
                      isAr={isAr}
                    />
                  )}
                </ViewShot>
              </View>
            )}

            <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />

            {/* Compact Lightweight iOS Sheet */}
            <View
              style={[
                styles.sheetContainer,
                { paddingBottom: Math.max(insets.bottom, 16) + 4 },
              ]}
            >
              {/* Top Grabber Handle */}
              <TouchableOpacity activeOpacity={0.7} onPress={onClose} style={styles.grabberHit}>
                <View style={styles.grabberBar} />
              </TouchableOpacity>

              {/* ── 1. SWIPEABLE 3-MODE CARD CAROUSEL (Song | Lyrics | Video/Clip) ── */}
              <View style={{ height: cardHeight + 10 }}>
                <ScrollView
                  ref={carouselRef}
                  horizontal
                  decelerationRate="fast"
                  snapToInterval={snapInterval}
                  snapToAlignment="start"
                  showsHorizontalScrollIndicator={false}
                  onMomentumScrollEnd={handleCarouselMomentumEnd}
                  contentContainerStyle={{
                    paddingHorizontal: sideInset,
                    gap: cardGap,
                    alignItems: 'center',
                  }}
                >
                  {/* Page 0: SONG CARD */}
                  <View
                    style={[
                      styles.cardShadowWrap,
                      { width: cardWidth, height: cardHeight, borderRadius: 22 },
                    ]}
                  >
                    {!songPhotoBg && Boolean(activeSongSwatch?.isTransparent) && (
                      <TransparentPreviewGrid width={cardWidth} height={cardHeight} borderRadius={22} />
                    )}
                    <ViewShot
                      ref={songShotRef}
                      options={{ format: 'png', quality: 1.0, result: 'tmpfile' }}
                      style={{
                        width: cardWidth,
                        height: cardHeight,
                        borderRadius: 22,
                        overflow: 'hidden',
                        backgroundColor: 'transparent',
                      }}
                    >
                      <SongShareCard
                        track={track}
                        artworkSource={artworkSource}
                        swatch={activeSongSwatch}
                        useCoverPhotoBg={songPhotoBg}
                        width={cardWidth}
                        height={cardHeight}
                      />
                    </ViewShot>
                  </View>

                  {/* Page 1: LYRICS CARD */}
                  <View
                    style={[
                      styles.cardShadowWrap,
                      { width: cardWidth, height: cardHeight, borderRadius: 22 },
                    ]}
                  >
                    {lyricsBgMode === 'color' && Boolean(activeLyricsSwatch?.isTransparent) && (
                      <TransparentPreviewGrid width={cardWidth} height={cardHeight} borderRadius={22} />
                    )}
                    <ViewShot
                      ref={lyricsShotRef}
                      options={{ format: 'png', quality: 1.0, result: 'tmpfile' }}
                      style={{
                        width: cardWidth,
                        height: cardHeight,
                        borderRadius: 22,
                        overflow: 'hidden',
                        backgroundColor: 'transparent',
                      }}
                    >
                      <LyricsShareCard
                        track={track}
                        artworkSource={artworkSource}
                        width={cardWidth}
                        height={cardHeight}
                        bgMode={lyricsBgMode}
                        customPhotoUri={customPhotoUri}
                        swatch={activeLyricsSwatch}
                        quoteLines={quoteLines}
                        fontPreset={fontPreset}
                        textAlign={textAlign}
                        uppercase={uppercase}
                        stickers={stickers}
                        interactiveStickers={false}
                        isAr={isAr}
                      />
                    </ViewShot>
                  </View>

                  {/* Page 2: DUAL-MODE VIDEO / AUDIO CLIP PREVIEW */}
                  <TouchableOpacity
                    activeOpacity={0.9}
                    onPress={() => {
                      Haptics.selectionAsync().catch(() => {});
                      setActiveEditor('video');
                    }}
                    style={[
                      styles.cardShadowWrap,
                      styles.videoCardPreview,
                      { width: cardWidth, height: cardHeight },
                    ]}
                  >
                    <Image
                      source={artworkSource}
                      style={StyleSheet.absoluteFill}
                      contentFit="cover"
                      cachePolicy="memory-disk"
                    />
                    <LinearGradient
                      colors={['rgba(0,0,0,0.34)', 'rgba(0,0,0,0.22)', 'rgba(0,0,0,0.78)']}
                      style={StyleSheet.absoluteFill}
                    />

                    <View style={styles.videoCardTopBadges}>
                      <View style={styles.videoBadgeGlass}>
                        <Ionicons
                          name={hasVideoReady ? 'videocam' : 'musical-notes'}
                          size={12}
                          color="#FFFFFF"
                        />
                        <Text style={styles.videoBadgeTxt}>
                          {clipLenSec}s • {clipRatioLabel}
                        </Text>
                      </View>
                      {probingMedia ? (
                        <View style={styles.videoBadgeGlass}>
                          <ActivityIndicator
                            size="small"
                            color="#FFFFFF"
                            style={{ transform: [{ scale: 0.7 }] }}
                          />
                          <Text style={styles.videoBadgeTxt}>{isAr ? 'تجهيز...' : 'Loading...'}</Text>
                        </View>
                      ) : hasVideoReady ? (
                        <View
                          style={[
                            styles.videoBadgeGlass,
                            { backgroundColor: 'rgba(52,211,153,0.26)' },
                          ]}
                        >
                          <Ionicons name="checkmark-circle" size={12} color="#34D399" />
                          <Text style={styles.videoBadgeTxt}>
                            {isAr ? 'فيديو + صوت' : 'Video HD'}
                          </Text>
                        </View>
                      ) : hasAudioReady ? (
                        <View
                          style={[
                            styles.videoBadgeGlass,
                            { backgroundColor: 'rgba(56,189,248,0.26)' },
                          ]}
                        >
                          <Ionicons name="disc-outline" size={12} color="#38BDF8" />
                          <Text style={styles.videoBadgeTxt}>
                            {isAr ? 'غلاف + صوت' : 'Cover + Audio'}
                          </Text>
                        </View>
                      ) : null}
                    </View>

                    <View style={styles.videoPlayCenter}>
                      <View style={styles.videoPlayCircle}>
                        <Ionicons name="cut-outline" size={24} color="#FFFFFF" />
                      </View>
                      <Text style={styles.videoCenterHint}>
                        {`${formatSecShort(clipStartSec)} → ${formatSecShort(clipEndSec)}`}
                      </Text>
                      <Text style={styles.videoSubHint}>
                        {isAr
                          ? 'اضغط لقص مقطع فيديو أو صوت (حتى 60ث)'
                          : 'Tap to trim Video or Cover+Audio clip (up to 60s)'}
                      </Text>
                    </View>

                    <View style={styles.videoCardFooter}>
                      <Text style={styles.videoCardTitle} numberOfLines={1}>
                        {track.title}
                      </Text>
                      <A7BrandWatermark useDarkInk={false} height={17} />
                    </View>
                  </TouchableOpacity>
                </ScrollView>
              </View>

              {/* ── 2. SLEEK TRANSLUCENT 3-MODE SEGMENT PILL (Song | Lyrics | Video) ── */}
              <View style={styles.modePillWrap}>
                <View style={styles.modePillShell}>
                  {MODE_ORDER.map((m) => {
                    const active = mode === m;
                    const label =
                      m === 'song'
                        ? isAr
                          ? 'أغنية'
                          : 'Song'
                        : m === 'lyrics'
                          ? isAr
                            ? 'كلمات'
                            : 'Lyrics'
                          : isAr
                            ? 'فيديو'
                            : 'Video';
                    return (
                      <TouchableOpacity
                        key={m}
                        activeOpacity={0.78}
                        onPress={() => handleSelectMode(m)}
                        style={[styles.modeSegBtn, active && styles.modeSegBtnActive]}
                      >
                        <Text style={[styles.modeSegTxt, active && styles.modeSegTxtActive]}>
                          {label}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              </View>

              {/* ── 3. CONTEXTUAL UNDER-PILL CUSTOMIZATION STRIP ── */}
              <View style={styles.contextualStrip}>
                {mode === 'song' && (
                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    contentContainerStyle={styles.songDotsRow}
                  >
                    {swatches.map((sw, idx) => {
                      const active = !songPhotoBg && songSwatchIdx === idx;
                      return (
                        <TouchableOpacity
                          key={sw.id}
                          activeOpacity={0.78}
                          onPress={() => {
                            Haptics.selectionAsync().catch(() => {});
                            setSongPhotoBg(false);
                            setSongSwatchIdx(idx);
                          }}
                          style={[styles.songDotRing, active && styles.songDotRingActive]}
                        >
                          {Boolean(sw?.isTransparent) ? (
                            <View style={styles.transparentDotCore}>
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
                              style={styles.songDotCore}
                            />
                          )}
                        </TouchableOpacity>
                      );
                    })}

                    <TouchableOpacity
                      activeOpacity={0.78}
                      onPress={() => {
                        Haptics.selectionAsync().catch(() => {});
                        setSongPhotoBg(true);
                      }}
                      style={[styles.songDotRing, songPhotoBg && styles.songDotRingActive]}
                    >
                      <View style={[styles.songDotCore, { backgroundColor: '#22242B' }]}>
                        <Ionicons name="image-outline" size={16} color="#FFFFFF" />
                      </View>
                    </TouchableOpacity>
                  </ScrollView>
                )}

                {mode === 'lyrics' && (
                  <TouchableOpacity
                    activeOpacity={0.8}
                    onPress={() => {
                      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                      setActiveEditor('lyrics');
                    }}
                    style={styles.editTriggerPill}
                  >
                    <Ionicons name="pencil" size={14} color="#FFFFFF" />
                    <Text style={styles.editTriggerTxt}>
                      {loadingLyrics
                        ? isAr
                          ? 'جاري تحميل الكلمات...'
                          : 'Loading lyrics...'
                        : isAr
                          ? 'تعديل الكلمات والألوان'
                          : 'Edit lyrics & colors'}
                    </Text>
                  </TouchableOpacity>
                )}

                {mode === 'video' && (
                  <TouchableOpacity
                    activeOpacity={0.8}
                    onPress={() => {
                      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                      setActiveEditor('video');
                    }}
                    style={styles.editTriggerPill}
                  >
                    <Ionicons name="cut-outline" size={15} color="#FFFFFF" />
                    <Text style={styles.editTriggerTxt}>
                      {isAr
                        ? `قص وتعديل المقطع (${clipLenSec}ث • ${clipRatioLabel})`
                        : `Edit clip (${clipLenSec}s • ${clipRatioLabel})`}
                    </Text>
                  </TouchableOpacity>
                )}
              </View>

              <View style={styles.sheetDivider} />

              {/* ── 4. CLEAN NATIVE iOS ACTION BAR (Copy Link | Save 4K | Native iOS Share) ── */}
              <View
                style={[
                  styles.nativeActionBar,
                  { flexDirection: isAr ? 'row-reverse' : 'row' },
                ]}
              >
                <TouchableOpacity
                  activeOpacity={0.78}
                  disabled={busyKind !== null}
                  onPress={handleCopyLink}
                  style={styles.secondaryActionBtn}
                  accessibilityLabel={isAr ? 'نسخ الرابط' : 'Copy link'}
                >
                  <Ionicons name="link-outline" size={21} color="#FFFFFF" />
                </TouchableOpacity>

                <TouchableOpacity
                  activeOpacity={0.8}
                  disabled={busyKind !== null}
                  onPress={() => handleSaveToPhotos()}
                  style={styles.saveActionBtn}
                >
                  {busyKind === 'save' ? (
                    <ActivityIndicator size="small" color="#FFFFFF" />
                  ) : (
                    <Ionicons name="download-outline" size={20} color="#FFFFFF" />
                  )}
                  <Text style={styles.saveActionTxt} numberOfLines={1}>
                    {busyKind === 'save' && busyLabel
                      ? busyLabel
                      : mode === 'video'
                        ? isAr
                          ? 'حفظ'
                          : 'Save'
                        : isAr
                          ? 'حفظ 4K'
                          : 'Save 4K'}
                  </Text>
                </TouchableOpacity>

                <TouchableOpacity
                  activeOpacity={0.86}
                  disabled={busyKind !== null}
                  onPress={() => handleNativeShare()}
                  style={styles.primaryShareBtn}
                >
                  {busyKind === 'share' ? (
                    <>
                      <ActivityIndicator size="small" color="#0D0E12" />
                      <Text style={styles.primaryShareTxt} numberOfLines={1}>
                        {busyLabel || (isAr ? 'جاري التجهيز...' : 'Preparing...')}
                      </Text>
                    </>
                  ) : (
                    <>
                      <Ionicons name="share-outline" size={20} color="#0D0E12" />
                      <Text style={styles.primaryShareTxt} numberOfLines={1}>
                        {isAr ? 'مشاركة' : 'Share'}
                      </Text>
                    </>
                  )}
                </TouchableOpacity>
              </View>
            </View>

            {/* ── FULL-SCREEN LYRICS EDITOR OVERLAY ── */}
            {activeEditor === 'lyrics' && (
              <LyricsCardEditorView
                track={track}
                artworkSource={artworkSource}
                swatches={swatches}
                selectedSwatchIdx={lyricsSwatchIdx}
                onSelectSwatchIdx={setLyricsSwatchIdx}
                bgMode={lyricsBgMode}
                onChangeBgMode={setLyricsBgMode}
                customPhotoUri={customPhotoUri}
                onChangeCustomPhotoUri={setCustomPhotoUri}
                fontPreset={fontPreset}
                onChangeFontPreset={setFontPreset}
                textAlign={textAlign}
                onCycleTextAlign={handleCycleTextAlign}
                uppercase={uppercase}
                onToggleUppercase={() => setUppercase((v) => !v)}
                stickers={stickers}
                onAddSticker={handleAddSticker}
                onUpdateSticker={handleUpdateSticker}
                lyricLines={lyricLines}
                loadingLyrics={loadingLyrics}
                selectedLineIndices={selectedLineIndices}
                onToggleLineIdx={handleToggleLineIdx}
                customQuoteText={customQuoteText}
                onChangeCustomQuoteText={setCustomQuoteText}
                includeTranslation={includeTranslation}
                translating={translating}
                onToggleTranslation={handleToggleTranslation}
                quoteLines={quoteLines}
                isAr={isAr}
                onDone={() => setActiveEditor('none')}
              />
            )}

            {/* ── FULL-SCREEN DUAL-MODE VIDEO & COVER+AUDIO CLIP STUDIO ── */}
            {activeEditor === 'video' && (
              <VideoClipTrimmerView
                track={track}
                artworkSource={artworkSource}
                coverSwatch={activeSongSwatch}
                clipMedia={clipMedia}
                probingMedia={probingMedia}
                onRetryProbe={runClipMediaProbe}
                visualMode={clipVisualMode}
                onChangeVisualMode={setClipVisualMode}
                totalDurationSec={effectiveTotalDurSec}
                startSec={clipStartSec}
                endSec={clipEndSec}
                onChangeRange={(s, e) => {
                  setClipStartSec(s);
                  setClipEndSec(e);
                }}
                aspectId={videoAspectId}
                onChangeAspectId={setVideoAspectId}
                freeRatio={freeRatio}
                onChangeFreeRatio={setFreeRatio}
                cropFit={cropFit}
                onChangeCropFit={setCropFit}
                exportBusyLabel={
                  busyKind ? busyLabel || (isAr ? 'جاري التجهيز...' : 'Working...') : null
                }
                exportBusyKind={busyKind}
                onShareClip={() => handleNativeShare('video')}
                onSaveClip={() => handleSaveToPhotos('video')}
                isAr={isAr}
                onDone={() => setActiveEditor('none')}
              />
            )}
          </View>
        </GestureHandlerRootView>
      </Modal>
    );
  }
);

const styles = StyleSheet.create({
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.56)',
    justifyContent: 'flex-end',
  },
  hidden4kExportHost: {
    position: 'absolute',
    top: 0,
    left: 0,
    width: 1,
    height: 1,
    overflow: 'hidden',
    zIndex: -10,
  },
  sheetContainer: {
    backgroundColor: '#121418',
    borderTopLeftRadius: 30,
    borderTopRightRadius: 30,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.14)',
    paddingTop: 6,
  },
  grabberHit: {
    alignItems: 'center',
    paddingVertical: 8,
    marginBottom: 4,
  },
  grabberBar: {
    width: 38,
    height: 4,
    borderRadius: 2,
    backgroundColor: 'rgba(255, 255, 255, 0.34)',
  },
  cardShadowWrap: {
    ...Platform.select({
      ios: {
        shadowColor: '#000000',
        shadowOffset: { width: 0, height: 10 },
        shadowOpacity: 0.42,
        shadowRadius: 18,
      },
      android: {
        elevation: 10,
      },
    }),
  },
  videoCardPreview: {
    borderRadius: 22,
    overflow: 'hidden',
    justifyContent: 'space-between',
    padding: 16,
    backgroundColor: '#0B0C10',
  },
  videoCardTopBadges: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  videoBadgeGlass: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 14,
    backgroundColor: 'rgba(0, 0, 0, 0.48)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.22)',
  },
  videoBadgeTxt: {
    color: '#FFFFFF',
    fontSize: 11.5,
    fontWeight: '700',
  },
  videoPlayCenter: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  videoPlayCircle: {
    width: 54,
    height: 54,
    borderRadius: 27,
    backgroundColor: 'rgba(255, 255, 255, 0.22)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.36)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  videoCenterHint: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  videoSubHint: {
    color: 'rgba(255, 255, 255, 0.78)',
    fontSize: 11.5,
    fontWeight: '600',
    textAlign: 'center',
  },
  videoCardFooter: {
    gap: 8,
  },
  videoCardTitle: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '800',
  },
  modePillWrap: {
    alignItems: 'center',
    marginTop: 14,
  },
  modePillShell: {
    flexDirection: 'row',
    alignItems: 'center',
    height: 38,
    borderRadius: 19,
    padding: 3,
    gap: 2,
    backgroundColor: 'rgba(255, 255, 255, 0.11)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.18)',
  },
  modeSegBtn: {
    paddingHorizontal: 18,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modeSegBtnActive: {
    backgroundColor: '#FFFFFF',
  },
  modeSegTxt: {
    color: 'rgba(255, 255, 255, 0.80)',
    fontSize: 13.5,
    fontWeight: '700',
  },
  modeSegTxtActive: {
    color: '#0D0E12',
    fontWeight: '800',
  },
  contextualStrip: {
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 8,
  },
  songDotsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 22,
    gap: 11,
  },
  songDotRing: {
    width: 38,
    height: 38,
    borderRadius: 19,
    padding: 3,
    borderWidth: 1.5,
    borderColor: 'rgba(255, 255, 255, 0.22)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  songDotRingActive: {
    borderColor: '#FFFFFF',
    borderWidth: 2,
    transform: [{ scale: 1.07 }],
  },
  songDotCore: {
    width: '100%',
    height: '100%',
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
  },
  transparentDotCore: {
    width: '100%',
    height: '100%',
    borderRadius: 15,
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
  editTriggerPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingHorizontal: 18,
    height: 38,
    borderRadius: 19,
    backgroundColor: 'rgba(255, 255, 255, 0.12)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.20)',
  },
  editTriggerTxt: {
    color: '#FFFFFF',
    fontSize: 13.5,
    fontWeight: '700',
  },
  sheetDivider: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: 'rgba(255, 255, 255, 0.10)',
    marginHorizontal: 18,
    marginVertical: 10,
  },
  nativeActionBar: {
    alignItems: 'center',
    paddingHorizontal: 18,
    gap: 10,
  },
  secondaryActionBtn: {
    width: 50,
    height: 50,
    borderRadius: 25,
    backgroundColor: 'rgba(255, 255, 255, 0.12)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.18)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  saveActionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    height: 50,
    paddingHorizontal: 18,
    borderRadius: 25,
    backgroundColor: 'rgba(255, 255, 255, 0.12)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.18)',
  },
  saveActionTxt: {
    color: '#FFFFFF',
    fontSize: 14.5,
    fontWeight: '800',
  },
  primaryShareBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    height: 50,
    borderRadius: 25,
    backgroundColor: '#FFFFFF',
  },
  primaryShareTxt: {
    color: '#0D0E12',
    fontSize: 16,
    fontWeight: '800',
  },
});

export default MusicShareStudioModal;

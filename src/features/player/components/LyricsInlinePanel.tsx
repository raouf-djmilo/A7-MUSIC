import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  FlatList,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import type { Track } from '../../../store/useAudioStore';
import { usePlaybackProgressStore } from '../../../store/usePlaybackProgressStore';
import { useNetworkStore } from '../../../services/networkService';
import {
  computeInterludeAfterIndex,
  findActiveLineIndex,
  isArabicDominantLine,
  type LyricLine,
  type ParsedLyrics,
} from '../../lyrics/lrcParser';
import { sanitizeTrackForLyrics } from '../../lyrics/lyricsQueryCleaner';
import {
  buildLyricsTrackKey,
  detectSmartTranslationTarget,
  getCachedLyricsSync,
  type ManualLyricsCandidate,
  resolveTrackLyricsAsync,
  saveCustomPastedLyrics,
  saveLyricsSyncOffset,
  saveManualLyricsCandidate,
  searchManualLyricsCandidates,
  translateLyricsLinesAsync,
} from '../../lyrics/lyricsService';

/** Psychoacoustic visual lead (+180ms) so active lyric highlights right on the vocal beat */
const VISUAL_LEAD_MS = 180;
const MANUAL_SCROLL_PAUSE_MS = 4500;

export interface LyricsInlinePanelProps {
  track: Track | null;
  isActive: boolean;
  isPlaying: boolean;
  isAr: boolean;
  isLandscape?: boolean;
  isDark: boolean;
  onSeekToMs: (ms: number) => void;
}

const PulsingInterludeDots: React.FC<{
  active: boolean;
  color: string;
}> = React.memo(({ active, color }) => {
  const pulse = useSharedValue(0.4);

  useEffect(() => {
    if (!active) {
      cancelAnimation(pulse);
      pulse.value = 0.45;
      return;
    }
    pulse.value = withRepeat(
      withSequence(
        withTiming(1, { duration: 680, easing: Easing.inOut(Easing.ease) }),
        withTiming(0.32, { duration: 680, easing: Easing.inOut(Easing.ease) })
      ),
      -1,
      false
    );
    return () => {
      cancelAnimation(pulse);
    };
  }, [active, pulse]);

  const dotStyle = useAnimatedStyle(() => ({
    opacity: pulse.value,
    transform: [{ scale: 0.88 + pulse.value * 0.2 }],
  }));

  return (
    <View style={styles.interludeRow}>
      <Animated.View style={[styles.interludeDot, { backgroundColor: color }, dotStyle]} />
      <Animated.View style={[styles.interludeDot, { backgroundColor: color }, dotStyle]} />
      <Animated.View style={[styles.interludeDot, { backgroundColor: color }, dotStyle]} />
    </View>
  );
});

interface LyricRowProps {
  item: LyricLine;
  translatedText?: string;
  isCurrent: boolean;
  isPast: boolean;
  isSynced: boolean;
  isDark: boolean;
  showInterludeBelow: boolean;
  isPlaying: boolean;
  onPressLine: (line: LyricLine) => void;
}

const LyricRow: React.FC<LyricRowProps> = React.memo(
  ({
    item,
    translatedText,
    isCurrent,
    isPast,
    isSynced,
    isDark,
    showInterludeBelow,
    isPlaying,
    onPressLine,
  }) => {
    const isRtlLine = isArabicDominantLine(item.text);
    const isRtlTrans = translatedText ? isArabicDominantLine(translatedText) : false;

    const primaryColor = isDark
      ? isCurrent || !isSynced
        ? '#FFFFFF'
        : isPast
          ? 'rgba(255, 255, 255, 0.34)'
          : 'rgba(255, 255, 255, 0.56)'
      : isCurrent || !isSynced
        ? '#0F172A'
        : isPast
          ? 'rgba(15, 23, 42, 0.32)'
          : 'rgba(15, 23, 42, 0.54)';

    const transColor = isDark
      ? isCurrent || !isSynced
        ? 'rgba(255, 255, 255, 0.82)'
        : 'rgba(255, 255, 255, 0.42)'
      : isCurrent || !isSynced
        ? 'rgba(15, 23, 42, 0.76)'
        : 'rgba(15, 23, 42, 0.40)';

    return (
      <View>
        <TouchableOpacity
          activeOpacity={isSynced ? 0.65 : 1}
          disabled={!isSynced}
          onPress={() => onPressLine(item)}
          style={styles.lyricRowBtn}
        >
          <Text
            style={[
              styles.lyricLineText,
              isCurrent && isSynced && styles.lyricLineTextActive,
              !isSynced && styles.lyricLineTextPlain,
              {
                color: primaryColor,
                textAlign: isRtlLine ? 'right' : 'left',
                writingDirection: isRtlLine ? 'rtl' : 'ltr',
              },
              isCurrent && isSynced && isDark && styles.activeGlowShadow,
            ]}
          >
            {item.text}
          </Text>

          {Boolean(translatedText) && (
            <Text
              style={[
                styles.translationText,
                {
                  color: transColor,
                  textAlign: isRtlTrans ? 'right' : 'left',
                  writingDirection: isRtlTrans ? 'rtl' : 'ltr',
                },
              ]}
            >
              {translatedText}
            </Text>
          )}
        </TouchableOpacity>

        {showInterludeBelow && (
          <PulsingInterludeDots
            active={isPlaying}
            color={isDark ? 'rgba(255,255,255,0.85)' : 'rgba(15,23,42,0.75)'}
          />
        )}
      </View>
    );
  }
);

/**
 * Apple Music–Style Ultra-Lightweight Synced Lyrics & YouTube Auto-Transcription Panel:
 * - Zero background fetches: resolves ONLY when opened, with instant AbortController cancellation.
 * - Line-change-only React updates: subscribes to `usePlaybackProgressStore` outside render and
 *   triggers state updates ONLY when the integer active line changes (~once every 3–5s).
 * - Supports tap-to-seek, pulsing interlude dots, timing offset calibration, manual search, & translation.
 */
export const LyricsInlinePanel: React.FC<LyricsInlinePanelProps> = React.memo(
  ({ track, isActive, isPlaying, isAr, isLandscape = false, isDark, onSeekToMs }) => {
    const isOnline = useNetworkStore((s) => s.isOnline);
    const trackKey = track ? buildLyricsTrackKey(track) : '';

    const [status, setStatus] = useState<'idle' | 'loading' | 'ready' | 'instrumental' | 'empty'>('idle');
    const [lyrics, setLyrics] = useState<ParsedLyrics | null>(null);
    const [activeLineIdx, setActiveLineIdx] = useState<number>(-1);
    const [interludeAfterIdx, setInterludeAfterIdx] = useState<number | null>(null);
    const [offsetMs, setOffsetMs] = useState<number>(0);

    // Optional on-demand UI popovers
    const [syncToolOpen, setSyncToolOpen] = useState(false);
    const [searchOpen, setSearchOpen] = useState(false);
    const [pasteStudioOpen, setPasteStudioOpen] = useState(false);
    const [pasteDraft, setPasteDraft] = useState('');
    const [savingPaste, setSavingPaste] = useState(false);
    const [searchQuery, setSearchQuery] = useState('');
    const [searching, setSearching] = useState(false);
    const [searchResults, setSearchResults] = useState<ManualLyricsCandidate[]>([]);

    // Optional on-demand line translation
    const [translationEnabled, setTranslationEnabled] = useState(false);
    const [translationLoading, setTranslationLoading] = useState(false);
    const [translatedLines, setTranslatedLines] = useState<string[] | null>(null);

    // Manual scroll pause state
    const [userScrolling, setUserScrolling] = useState(false);
    const manualScrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const flatListRef = useRef<FlatList<LyricLine>>(null);
    const activeLineIdxRef = useRef<number>(-1);
    const interludeRef = useRef<number | null>(null);
    const [isAppActive, setIsAppActive] = useState(() => AppState.currentState === 'active');

    useEffect(() => {
      const sub = AppState.addEventListener('change', (next) => {
        setIsAppActive(next === 'active');
      });
      return () => sub.remove();
    }, []);

    // 1. Lazy Fetch Lyrics ONLY when panel is actually open (aborts cleanly on track switch/close)
    useEffect(() => {
      if (!isActive || !track || !trackKey) return;

      const controller = new AbortController();
      setSyncToolOpen(false);
      setSearchOpen(false);
      setPasteStudioOpen(false);
      setPasteDraft('');
      setSearchResults([]);
      setTranslationEnabled(false);
      setTranslatedLines(null);
      setTranslationLoading(false);
      setUserScrolling(false);

      const suggested = sanitizeTrackForLyrics(track.title || '', track.artist || '').displayQuery;
      setSearchQuery(suggested || track.title || '');

      const ramHit = getCachedLyricsSync(track);
      if (ramHit !== undefined) {
        if (ramHit === null) {
          setLyrics(null);
          setStatus('empty');
          setOffsetMs(0);
        } else if (ramHit.instrumental) {
          setLyrics(ramHit);
          setStatus('instrumental');
          setOffsetMs(ramHit.offsetMs || 0);
        } else {
          setLyrics(ramHit);
          setStatus(ramHit.lines.length > 0 ? 'ready' : 'empty');
          setOffsetMs(ramHit.offsetMs || 0);
        }
        return () => controller.abort();
      }

      setStatus('loading');
      setLyrics(null);
      setActiveLineIdx(-1);
      activeLineIdxRef.current = -1;
      setInterludeAfterIdx(null);
      interludeRef.current = null;
      setOffsetMs(0);

      resolveTrackLyricsAsync(track, { signal: controller.signal })
        .then((res) => {
          if (controller.signal.aborted) return;
          if (!res) {
            setLyrics(null);
            setStatus('empty');
            return;
          }
          setLyrics(res);
          setOffsetMs(res.offsetMs || 0);
          if (res.instrumental) {
            setStatus('instrumental');
          } else if (res.lines.length > 0) {
            setStatus('ready');
          } else {
            setStatus('empty');
          }
        })
        .catch(() => {
          if (!controller.signal.aborted) {
            setLyrics(null);
            setStatus('empty');
          }
        });

      return () => {
        controller.abort();
      };
    }, [isActive, trackKey, track?.videoId]);

    // 2. Line-Change-Only Progress Subscription (0 re-renders per tick — only updates when active line flips!)
    useEffect(() => {
      if (!isActive || !isAppActive || !lyrics?.synced || lyrics.lines.length === 0) {
        return;
      }

      const lines = lyrics.lines;

      const evaluatePosition = (posMs: number) => {
        const effectiveMs = Math.max(0, posMs + VISUAL_LEAD_MS + offsetMs);
        const nextIdx = findActiveLineIndex(lines, effectiveMs);
        const nextInterlude = computeInterludeAfterIndex(lines, nextIdx, effectiveMs);

        if (nextIdx !== activeLineIdxRef.current) {
          activeLineIdxRef.current = nextIdx;
          setActiveLineIdx(nextIdx);
        }
        if (nextInterlude !== interludeRef.current) {
          interludeRef.current = nextInterlude;
          setInterludeAfterIdx(nextInterlude);
        }
      };

      // Evaluate current timestamp immediately on open/change
      evaluatePosition(usePlaybackProgressStore.getState().positionMillis);

      const unsub = usePlaybackProgressStore.subscribe((state) => {
        evaluatePosition(state.positionMillis);
      });

      return () => {
        unsub();
      };
    }, [isActive, isAppActive, lyrics, offsetMs]);

    // 3. Smooth Auto-Scroll ONLY when activeLineIdx actually changes & user isn't manually reading
    useEffect(() => {
      if (!isActive || !lyrics?.synced || userScrolling || activeLineIdx < 0) return;
      if (activeLineIdx >= lyrics.lines.length) return;
      try {
        flatListRef.current?.scrollToIndex({
          index: activeLineIdx,
          animated: true,
          viewPosition: 0.34,
        });
      } catch {
        // Handled cleanly by onScrollToIndexFailed
      }
    }, [activeLineIdx, isActive, lyrics, userScrolling]);

    useEffect(() => {
      return () => {
        if (manualScrollTimerRef.current) clearTimeout(manualScrollTimerRef.current);
      };
    }, []);

    const handleUserScrollBegin = useCallback(() => {
      setUserScrolling(true);
      if (manualScrollTimerRef.current) clearTimeout(manualScrollTimerRef.current);
    }, []);

    const handleUserScrollEnd = useCallback(() => {
      if (manualScrollTimerRef.current) clearTimeout(manualScrollTimerRef.current);
      manualScrollTimerRef.current = setTimeout(() => {
        setUserScrolling(false);
      }, MANUAL_SCROLL_PAUSE_MS);
    }, []);

    const handleResyncScroll = useCallback(() => {
      Haptics.selectionAsync().catch(() => {});
      if (manualScrollTimerRef.current) clearTimeout(manualScrollTimerRef.current);
      setUserScrolling(false);
      if (activeLineIdx >= 0 && lyrics?.lines && activeLineIdx < lyrics.lines.length) {
        flatListRef.current?.scrollToIndex({
          index: activeLineIdx,
          animated: true,
          viewPosition: 0.34,
        });
      }
    }, [activeLineIdx, lyrics]);

    const handlePressLine = useCallback(
      (line: LyricLine) => {
        if (!lyrics?.synced) return;
        Haptics.selectionAsync().catch(() => {});
        const targetMs = Math.max(0, line.startMs - offsetMs);
        onSeekToMs(targetMs);
        if (manualScrollTimerRef.current) clearTimeout(manualScrollTimerRef.current);
        setUserScrolling(false);
      },
      [lyrics?.synced, offsetMs, onSeekToMs]
    );

    const handleAdjustOffset = useCallback(
      (deltaMs: number) => {
        if (!track) return;
        Haptics.selectionAsync().catch(() => {});
        setOffsetMs((prev) => {
          const next = Math.max(-30_000, Math.min(30_000, prev + deltaMs));
          saveLyricsSyncOffset(track, next).catch(() => {});
          return next;
        });
      },
      [track]
    );

    const handleResetOffset = useCallback(() => {
      if (!track) return;
      Haptics.selectionAsync().catch(() => {});
      setOffsetMs(0);
      saveLyricsSyncOffset(track, 0).catch(() => {});
    }, [track]);

    const handleSyncActiveLineToNow = useCallback(() => {
      if (!track || !lyrics?.synced || lyrics.lines.length === 0) return;
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
      const targetIdx = Math.max(0, activeLineIdx);
      const line = lyrics.lines[targetIdx];
      if (!line) return;
      const nowMs = usePlaybackProgressStore.getState().positionMillis;
      // Compute offset so `nowMs + VISUAL_LEAD_MS + nextOffset === line.startMs`
      const nextOffset = Math.max(
        -90_000,
        Math.min(90_000, Math.round(line.startMs - nowMs - VISUAL_LEAD_MS))
      );
      setOffsetMs(nextOffset);
      saveLyricsSyncOffset(track, nextOffset).catch(() => {});
    }, [track, lyrics, activeLineIdx]);

    const handleSavePastedLyrics = useCallback(async () => {
      if (!track || pasteDraft.trim().length < 4 || savingPaste) return;
      setSavingPaste(true);
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
      try {
        const saved = await saveCustomPastedLyrics(track, pasteDraft);
        if (saved && saved.lines.length > 0) {
          setLyrics(saved);
          setStatus('ready');
          setOffsetMs(0);
          setTranslatedLines(null);
          setTranslationEnabled(false);
          setPasteStudioOpen(false);
          setPasteDraft('');
          activeLineIdxRef.current = -1;
          setActiveLineIdx(-1);
        }
      } finally {
        setSavingPaste(false);
      }
    }, [track, pasteDraft, savingPaste]);

    const handleToggleTranslate = useCallback(async () => {
      if (!lyrics || lyrics.lines.length === 0) return;
      Haptics.selectionAsync().catch(() => {});

      if (translationEnabled) {
        setTranslationEnabled(false);
        return;
      }

      setTranslationEnabled(true);
      if (translatedLines && translatedLines.length === lyrics.lines.length) {
        return;
      }

      setTranslationLoading(true);
      try {
        const targetLang = detectSmartTranslationTarget(lyrics.lines, isAr);
        const result = await translateLyricsLinesAsync(trackKey, lyrics.lines, targetLang);
        if (result) {
          setTranslatedLines(result);
        } else {
          setTranslationEnabled(false);
        }
      } finally {
        setTranslationLoading(false);
      }
    }, [lyrics, translationEnabled, translatedLines, isAr, trackKey]);

    const handleRunManualSearch = useCallback(async () => {
      const q = searchQuery.trim();
      if (q.length < 2) return;
      setSearching(true);
      try {
        const durSec = Math.round((track?.duration || 0) / 1000);
        const items = await searchManualLyricsCandidates(q, durSec);
        setSearchResults(items);
      } finally {
        setSearching(false);
      }
    }, [searchQuery, track?.duration]);

    const handlePickCandidate = useCallback(
      async (cand: ManualLyricsCandidate) => {
        if (!track) return;
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
        const saved = await saveManualLyricsCandidate(track, cand);
        if (saved) {
          setLyrics(saved);
          setStatus(saved.lines.length > 0 ? 'ready' : 'empty');
          setOffsetMs(0);
          setTranslatedLines(null);
          setTranslationEnabled(false);
          setSearchOpen(false);
          activeLineIdxRef.current = -1;
          setActiveLineIdx(-1);
        }
      },
      [track]
    );

    const handleRetry = useCallback(() => {
      if (!track) return;
      Haptics.selectionAsync().catch(() => {});
      setStatus('loading');
      resolveTrackLyricsAsync(track, { forceRefresh: true })
        .then((res) => {
          if (!res) {
            setLyrics(null);
            setStatus('empty');
            return;
          }
          setLyrics(res);
          setOffsetMs(res.offsetMs || 0);
          setStatus(res.instrumental ? 'instrumental' : res.lines.length > 0 ? 'ready' : 'empty');
        })
        .catch(() => setStatus('empty'));
    }, [track]);

    const sourceBadgeLabel = useMemo(() => {
      if (!lyrics) return '';
      if (lyrics.source === 'manual-studio') {
        return isAr ? 'كلماتك المحفوظة' : 'Saved Studio Lyrics';
      }
      if (lyrics.source === 'youtube-asr') {
        return isAr ? 'نسخ تلقائي ذكي • يوتيوب' : 'Smart Auto-Transcript';
      }
      if (lyrics.source === 'youtube-captions') {
        return isAr ? 'ترجمة متزامنة • يوتيوب' : 'YouTube Synced';
      }
      if (lyrics.isEstimatedSync) {
        return isAr ? 'مزامنة ذكية تلقائية' : 'Smart Paced Sync';
      }
      if (lyrics.source === 'lrclib' && lyrics.synced) {
        return isAr ? 'كلمات متزامنة' : 'Synced Lyrics';
      }
      if (lyrics.source === 'youtube-music') {
        return isAr ? 'كلمات • YouTube Music' : 'YouTube Music Lyrics';
      }
      return isAr ? 'كلمات الأغنية' : 'Lyrics';
    }, [lyrics, isAr]);

    const ui = useMemo(
      () => ({
        textPrimary: isDark ? '#FFFFFF' : '#0F172A',
        textMuted: isDark ? 'rgba(255, 255, 255, 0.62)' : 'rgba(15, 23, 42, 0.58)',
        pillBg: isDark ? 'rgba(255, 255, 255, 0.14)' : 'rgba(15, 23, 42, 0.08)',
        pillActiveBg: isDark ? 'rgba(255, 255, 255, 0.92)' : '#0F172A',
        pillActiveText: isDark ? '#111113' : '#FFFFFF',
        surfacePanel: isDark ? 'rgba(0, 0, 0, 0.34)' : 'rgba(255, 255, 255, 0.72)',
        border: isDark ? 'rgba(255, 255, 255, 0.14)' : 'rgba(15, 23, 42, 0.10)',
      }),
      [isDark]
    );

    const rowDirection = isAr ? 'row-reverse' : 'row';

    return (
      <View style={[styles.container, isLandscape && styles.containerLandscape]}>
        {/* Compact Apple Music Top Controls Strip */}
        <View style={[styles.topBar, { flexDirection: rowDirection }]}>
          <View style={[styles.badgePill, { backgroundColor: ui.pillBg }]}>
            <Ionicons
              name={lyrics?.source === 'youtube-asr' ? 'sparkles-outline' : 'musical-notes-outline'}
              size={12}
              color={ui.textPrimary}
            />
            <Text style={[styles.badgeText, { color: ui.textPrimary }]} numberOfLines={1}>
              {status === 'loading'
                ? isAr
                  ? 'جاري جلب الكلمات...'
                  : 'Loading Lyrics...'
                : sourceBadgeLabel || (isAr ? 'الكلمات' : 'Lyrics')}
            </Text>
          </View>

          <View style={[styles.actionsRow, { flexDirection: rowDirection }]}>
            {status === 'ready' && lyrics && lyrics.lines.length > 0 && isOnline && (
              <TouchableOpacity
                activeOpacity={0.75}
                onPress={handleToggleTranslate}
                style={[
                  styles.toolBtn,
                  { backgroundColor: translationEnabled ? ui.pillActiveBg : ui.pillBg },
                ]}
                accessibilityLabel={isAr ? 'ترجمة الكلمات' : 'Translate Lyrics'}
              >
                {translationLoading ? (
                  <ActivityIndicator size="small" color={translationEnabled ? ui.pillActiveText : ui.textPrimary} />
                ) : (
                  <Ionicons
                    name="language-outline"
                    size={16}
                    color={translationEnabled ? ui.pillActiveText : ui.textPrimary}
                  />
                )}
              </TouchableOpacity>
            )}

            {status === 'ready' && lyrics?.synced && (
              <TouchableOpacity
                activeOpacity={0.75}
                onPress={() => {
                  Haptics.selectionAsync().catch(() => {});
                  setSearchOpen(false);
                  setPasteStudioOpen(false);
                  setSyncToolOpen((v) => !v);
                }}
                style={[
                  styles.toolBtn,
                  { backgroundColor: syncToolOpen || offsetMs !== 0 ? ui.pillActiveBg : ui.pillBg },
                ]}
                accessibilityLabel={isAr ? 'ضبط التزامن' : 'Adjust Sync Timing'}
              >
                <Ionicons
                  name="time-outline"
                  size={16}
                  color={syncToolOpen || offsetMs !== 0 ? ui.pillActiveText : ui.textPrimary}
                />
              </TouchableOpacity>
            )}

            <TouchableOpacity
              activeOpacity={0.75}
              onPress={() => {
                Haptics.selectionAsync().catch(() => {});
                setSyncToolOpen(false);
                setSearchOpen(false);
                setPasteStudioOpen((v) => !v);
              }}
              style={[
                styles.toolBtn,
                { backgroundColor: pasteStudioOpen ? ui.pillActiveBg : ui.pillBg },
              ]}
              accessibilityLabel={isAr ? 'لصق ومزامنة كلمات' : 'Paste & Sync Lyrics'}
            >
              <Ionicons
                name="create-outline"
                size={16}
                color={pasteStudioOpen ? ui.pillActiveText : ui.textPrimary}
              />
            </TouchableOpacity>

            {isOnline && (
              <TouchableOpacity
                activeOpacity={0.75}
                onPress={() => {
                  Haptics.selectionAsync().catch(() => {});
                  setSyncToolOpen(false);
                  setPasteStudioOpen(false);
                  setSearchOpen((v) => !v);
                }}
                style={[
                  styles.toolBtn,
                  { backgroundColor: searchOpen ? ui.pillActiveBg : ui.pillBg },
                ]}
                accessibilityLabel={isAr ? 'بحث يدوي عن الكلمات' : 'Search Lyrics Manually'}
              >
                <Ionicons
                  name="search-outline"
                  size={16}
                  color={searchOpen ? ui.pillActiveText : ui.textPrimary}
                />
              </TouchableOpacity>
            )}
          </View>
        </View>

        {/* Inline Sync Offset Calibrator (-0.5s / Reset / +0.5s + 1-Tap Anchor) */}
        {syncToolOpen && lyrics?.synced && (
          <View
            style={[
              styles.toolDrawer,
              {
                backgroundColor: ui.surfacePanel,
                borderColor: ui.border,
                flexDirection: rowDirection,
              },
            ]}
          >
            <TouchableOpacity
              activeOpacity={0.75}
              onPress={() => handleAdjustOffset(-500)}
              style={[styles.offsetBtn, { backgroundColor: ui.pillBg }]}
            >
              <Text style={[styles.offsetBtnTxt, { color: ui.textPrimary }]}>-0.5s</Text>
            </TouchableOpacity>

            <TouchableOpacity activeOpacity={0.75} onPress={handleResetOffset}>
              <Text style={[styles.offsetReadout, { color: ui.textPrimary }]}>
                {offsetMs === 0
                  ? isAr
                    ? '0.0s'
                    : '0.0s'
                  : `${offsetMs > 0 ? '+' : ''}${(offsetMs / 1000).toFixed(1)}s`}
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              activeOpacity={0.75}
              onPress={() => handleAdjustOffset(500)}
              style={[styles.offsetBtn, { backgroundColor: ui.pillBg }]}
            >
              <Text style={[styles.offsetBtnTxt, { color: ui.textPrimary }]}>+0.5s</Text>
            </TouchableOpacity>

            <TouchableOpacity
              activeOpacity={0.78}
              onPress={handleSyncActiveLineToNow}
              style={[styles.offsetBtn, { backgroundColor: ui.pillActiveBg }]}
            >
              <Text style={[styles.offsetBtnTxt, { color: ui.pillActiveText }]}>
                {isAr ? 'ضبط الآن' : 'Anchor'}
              </Text>
            </TouchableOpacity>
          </View>
        )}

        {/* Inline Paste & Auto-Sync Studio (for ultra-rare songs missing from all catalogs) */}
        {pasteStudioOpen && (
          <View
            style={[
              styles.searchDrawer,
              { backgroundColor: ui.surfacePanel, borderColor: ui.border },
            ]}
          >
            <Text style={[styles.pasteTitle, { color: ui.textPrimary, textAlign: isAr ? 'right' : 'left' }]}>
              {isAr
                ? 'الصق كلمات الأغنية (أو ملف LRC) للمزامنة والحفظ أوفلاين'
                : 'Paste lyrics or LRC text to auto-sync & save offline'}
            </Text>
            <TextInput
              value={pasteDraft}
              onChangeText={setPasteDraft}
              multiline
              numberOfLines={4}
              placeholder={isAr ? 'الصق الكلمات هنا...' : 'Paste lyrics here...'}
              placeholderTextColor={ui.textMuted}
              style={[
                styles.pasteInput,
                {
                  color: ui.textPrimary,
                  borderColor: ui.border,
                  textAlign: isAr ? 'right' : 'left',
                },
              ]}
            />
            <View style={[styles.pasteActionsRow, { flexDirection: rowDirection }]}>
              <TouchableOpacity
                activeOpacity={0.75}
                onPress={() => setPasteStudioOpen(false)}
                style={[styles.offsetBtn, { backgroundColor: ui.pillBg }]}
              >
                <Text style={[styles.offsetBtnTxt, { color: ui.textPrimary }]}>
                  {isAr ? 'إلغاء' : 'Cancel'}
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                activeOpacity={0.82}
                disabled={pasteDraft.trim().length < 4 || savingPaste}
                onPress={handleSavePastedLyrics}
                style={[
                  styles.searchGoBtn,
                  {
                    backgroundColor: ui.pillActiveBg,
                    opacity: pasteDraft.trim().length < 4 ? 0.45 : 1,
                  },
                ]}
              >
                {savingPaste ? (
                  <ActivityIndicator size="small" color={ui.pillActiveText} />
                ) : (
                  <Text style={[styles.searchGoTxt, { color: ui.pillActiveText }]}>
                    {isAr ? 'مزامنة وحفظ أوفلاين' : 'Auto-Sync & Save'}
                  </Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        )}

        {/* Inline Manual Lyrics Search Panel */}
        {searchOpen && (
          <View
            style={[
              styles.searchDrawer,
              { backgroundColor: ui.surfacePanel, borderColor: ui.border },
            ]}
          >
            <View style={[styles.searchInputRow, { flexDirection: rowDirection }]}>
              <TextInput
                value={searchQuery}
                onChangeText={setSearchQuery}
                onSubmitEditing={handleRunManualSearch}
                placeholder={isAr ? 'اسم الأغنية والفنان...' : 'Song title & artist...'}
                placeholderTextColor={ui.textMuted}
                returnKeyType="search"
                style={[
                  styles.searchInput,
                  {
                    color: ui.textPrimary,
                    textAlign: isAr ? 'right' : 'left',
                  },
                ]}
              />
              <TouchableOpacity
                activeOpacity={0.8}
                onPress={handleRunManualSearch}
                style={[styles.searchGoBtn, { backgroundColor: ui.pillActiveBg }]}
              >
                {searching ? (
                  <ActivityIndicator size="small" color={ui.pillActiveText} />
                ) : (
                  <Text style={[styles.searchGoTxt, { color: ui.pillActiveText }]}>
                    {isAr ? 'بحث' : 'Go'}
                  </Text>
                )}
              </TouchableOpacity>
            </View>

            {searchResults.length > 0 && (
              <FlatList
                data={searchResults}
                keyExtractor={(it) => `mc-${it.id}`}
                style={styles.searchResultsList}
                keyboardShouldPersistTaps="handled"
                renderItem={({ item }) => (
                  <TouchableOpacity
                    activeOpacity={0.75}
                    onPress={() => handlePickCandidate(item)}
                    style={[styles.candidateRow, { borderTopColor: ui.border, flexDirection: rowDirection }]}
                  >
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.candidateTitle, { color: ui.textPrimary }]} numberOfLines={1}>
                        {item.trackName}
                      </Text>
                      <Text style={[styles.candidateSub, { color: ui.textMuted }]} numberOfLines={1}>
                        {item.artistName}
                        {item.durationLabel ? ` • ${item.durationLabel}` : ''}
                      </Text>
                    </View>
                    <View style={[styles.syncTag, { backgroundColor: ui.pillBg }]}>
                      <Text style={[styles.syncTagTxt, { color: ui.textPrimary }]}>
                        {item.synced ? (isAr ? 'متزامن' : 'Synced') : (isAr ? 'نص' : 'Plain')}
                      </Text>
                    </View>
                  </TouchableOpacity>
                )}
              />
            )}
          </View>
        )}

        {/* Main Lyrics Stage */}
        {status === 'loading' ? (
          <View style={styles.centerState}>
            <ActivityIndicator size="small" color={ui.textPrimary} />
            <Text style={[styles.stateSub, { color: ui.textMuted }]}>
              {isAr ? 'جاري البحث عن الكلمات والنص المتزامن...' : 'Finding synced lyrics & transcript...'}
            </Text>
          </View>
        ) : status === 'instrumental' ? (
          <View style={styles.centerState}>
            <Ionicons name="musical-notes" size={32} color={ui.textMuted} />
            <Text style={[styles.stateTitle, { color: ui.textPrimary }]}>
              {isAr ? 'مقطوعة موسيقية (بدون كلمات)' : 'Instrumental Track'}
            </Text>
          </View>
        ) : status === 'ready' && lyrics && lyrics.lines.length > 0 ? (
          <View style={styles.listWrap}>
            <FlatList
              ref={flatListRef}
              data={lyrics.lines}
              keyExtractor={(item) => `lyr-${trackKey}-${item.index}`}
              showsVerticalScrollIndicator={false}
              nestedScrollEnabled
              directionalLockEnabled
              initialNumToRender={16}
              maxToRenderPerBatch={12}
              windowSize={7}
              onScrollBeginDrag={handleUserScrollBegin}
              onScrollEndDrag={handleUserScrollEnd}
              onMomentumScrollEnd={handleUserScrollEnd}
              onScrollToIndexFailed={(info) => {
                flatListRef.current?.scrollToOffset({
                  offset: Math.max(0, info.averageItemLength * info.index - 80),
                  animated: true,
                });
              }}
              contentContainerStyle={styles.lyricsListContent}
              ListHeaderComponent={
                interludeAfterIdx === -1 && lyrics.synced ? (
                  <PulsingInterludeDots
                    active={isPlaying && isAppActive}
                    color={isDark ? 'rgba(255,255,255,0.85)' : 'rgba(15,23,42,0.75)'}
                  />
                ) : undefined
              }
              renderItem={({ item, index }) => (
                <LyricRow
                  item={item}
                  translatedText={translationEnabled ? translatedLines?.[index] : undefined}
                  isCurrent={index === activeLineIdx}
                  isPast={activeLineIdx >= 0 && index < activeLineIdx}
                  isSynced={lyrics.synced}
                  isDark={isDark}
                  showInterludeBelow={lyrics.synced && interludeAfterIdx === index}
                  isPlaying={isPlaying && isAppActive}
                  onPressLine={handlePressLine}
                />
              )}
            />

            {/* Floating "Sync" Pill if user scrolled away from the live vocal line */}
            {userScrolling && lyrics.synced && activeLineIdx >= 0 && (
              <TouchableOpacity
                activeOpacity={0.85}
                onPress={handleResyncScroll}
                style={[styles.resyncPill, { backgroundColor: ui.pillActiveBg }]}
              >
                <Ionicons name="locate" size={14} color={ui.pillActiveText} />
                <Text style={[styles.resyncPillTxt, { color: ui.pillActiveText }]}>
                  {isAr ? 'مزامنة' : 'Sync'}
                </Text>
              </TouchableOpacity>
            )}
          </View>
        ) : (
          <View style={styles.centerState}>
            <Ionicons name="chatbubble-ellipses-outline" size={34} color={ui.textMuted} />
            <Text style={[styles.stateTitle, { color: ui.textPrimary }]}>
              {!isOnline
                ? isAr
                  ? 'الكلمات غير محفوظة أوفلاين'
                  : 'Lyrics Not Cached Offline'
                : isAr
                  ? 'لا تتوفر كلمات لهذه الأغنية'
                  : 'No Lyrics Available Yet'}
            </Text>
            <Text style={[styles.stateSub, { color: ui.textMuted }]}>
              {!isOnline
                ? isAr
                  ? 'افتح كلمات الأغنية مرة واحدة مع الإنترنت ليتم حفظها تلقائيًا أوفلاين.'
                  : 'Open lyrics once while online to cache them automatically for offline playback.'
                : isAr
                  ? 'يمكنك البحث يدويًا باسم الأغنية أو إعادة المحاولة.'
                  : 'Try searching manually by song title or tap retry.'}
            </Text>
            <View style={[styles.emptyBtnsRow, { flexDirection: rowDirection }]}>
              {isOnline && (
                <TouchableOpacity
                  activeOpacity={0.8}
                  onPress={() => {
                    setPasteStudioOpen(false);
                    setSearchOpen(true);
                  }}
                  style={[styles.emptyActionBtn, { backgroundColor: ui.pillActiveBg }]}
                >
                  <Text style={[styles.emptyActionTxt, { color: ui.pillActiveText }]}>
                    {isAr ? 'بحث يدوي' : 'Search'}
                  </Text>
                </TouchableOpacity>
              )}
              <TouchableOpacity
                activeOpacity={0.8}
                onPress={() => {
                  setSearchOpen(false);
                  setPasteStudioOpen(true);
                }}
                style={[styles.emptyActionBtn, { backgroundColor: ui.pillBg }]}
              >
                <Text style={[styles.emptyActionTxt, { color: ui.textPrimary }]}>
                  {isAr ? 'لصق كلمات' : 'Paste Lyrics'}
                </Text>
              </TouchableOpacity>
              {isOnline && (
                <TouchableOpacity
                  activeOpacity={0.8}
                  onPress={handleRetry}
                  style={[styles.emptyActionBtn, { backgroundColor: ui.pillBg }]}
                >
                  <Text style={[styles.emptyActionTxt, { color: ui.textPrimary }]}>
                    {isAr ? 'تحديث' : 'Retry'}
                  </Text>
                </TouchableOpacity>
              )}
            </View>
          </View>
        )}
      </View>
    );
  }
);

const styles = StyleSheet.create({
  container: {
    flex: 1,
    width: '100%',
    paddingTop: 4,
  },
  containerLandscape: {
    paddingTop: 0,
  },
  topBar: {
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
    gap: 8,
  },
  badgePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 14,
    maxWidth: '62%',
  },
  badgeText: {
    fontSize: 11.5,
    fontWeight: '700',
    letterSpacing: -0.1,
  },
  actionsRow: {
    alignItems: 'center',
    gap: 6,
  },
  toolBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  toolDrawer: {
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    marginBottom: 8,
  },
  offsetBtn: {
    paddingHorizontal: 11,
    paddingVertical: 5,
    borderRadius: 10,
  },
  offsetBtnTxt: {
    fontSize: 12.5,
    fontWeight: '700',
  },
  offsetReadout: {
    fontSize: 12.5,
    fontWeight: '700',
  },
  searchDrawer: {
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 8,
    marginBottom: 8,
  },
  pasteTitle: {
    fontSize: 12,
    fontWeight: '700',
    marginBottom: 6,
  },
  pasteInput: {
    minHeight: 84,
    maxHeight: 132,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 10,
    paddingVertical: 8,
    fontSize: 13,
    lineHeight: 19,
    textAlignVertical: 'top',
  },
  pasteActionsRow: {
    justifyContent: 'flex-end',
    alignItems: 'center',
    gap: 8,
    marginTop: 8,
  },
  searchInputRow: {
    alignItems: 'center',
    gap: 8,
  },
  searchInput: {
    flex: 1,
    height: 36,
    fontSize: 13.5,
    fontWeight: '600',
    paddingHorizontal: 8,
  },
  searchGoBtn: {
    height: 34,
    paddingHorizontal: 14,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  searchGoTxt: {
    fontSize: 12.5,
    fontWeight: '800',
  },
  searchResultsList: {
    maxHeight: 156,
    marginTop: 6,
  },
  candidateRow: {
    alignItems: 'center',
    gap: 8,
    paddingVertical: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  candidateTitle: {
    fontSize: 13.5,
    fontWeight: '700',
  },
  candidateSub: {
    fontSize: 11.5,
    fontWeight: '500',
    marginTop: 1,
  },
  syncTag: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 8,
  },
  syncTagTxt: {
    fontSize: 10.5,
    fontWeight: '700',
  },
  listWrap: {
    flex: 1,
    position: 'relative',
  },
  lyricsListContent: {
    paddingTop: 18,
    paddingBottom: 96,
    paddingHorizontal: 2,
  },
  lyricRowBtn: {
    paddingVertical: 10,
  },
  lyricLineText: {
    fontSize: 20,
    lineHeight: 29,
    fontWeight: '700',
    letterSpacing: -0.35,
  },
  lyricLineTextActive: {
    fontSize: 23,
    lineHeight: 32,
    fontWeight: '800',
    letterSpacing: -0.45,
  },
  lyricLineTextPlain: {
    fontSize: 18,
    lineHeight: 27,
    fontWeight: '600',
  },
  activeGlowShadow: {
    textShadowColor: 'rgba(255, 255, 255, 0.22)',
    textShadowOffset: { width: 0, height: 0 },
    textShadowRadius: 10,
  },
  translationText: {
    fontSize: 14.5,
    lineHeight: 21,
    fontWeight: '500',
    marginTop: 4,
  },
  interludeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 14,
  },
  interludeDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  resyncPill: {
    position: 'absolute',
    bottom: 10,
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 18,
  },
  resyncPillTxt: {
    fontSize: 12.5,
    fontWeight: '800',
  },
  centerState: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 20,
    gap: 8,
  },
  stateTitle: {
    fontSize: 16,
    fontWeight: '700',
    textAlign: 'center',
  },
  stateSub: {
    fontSize: 13,
    lineHeight: 19,
    textAlign: 'center',
  },
  emptyBtnsRow: {
    marginTop: 8,
    gap: 10,
  },
  emptyActionBtn: {
    paddingHorizontal: 16,
    paddingVertical: 9,
    borderRadius: 16,
  },
  emptyActionTxt: {
    fontSize: 13,
    fontWeight: '700',
  },
});

export default LyricsInlinePanel;

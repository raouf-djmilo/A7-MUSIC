import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from 'react-native';
import { useVideoPlayer, VideoView } from 'expo-video';
import * as VideoThumbnails from 'expo-video-thumbnails';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import Slider from '@react-native-community/slider';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { runOnJS } from 'react-native-reanimated';
import * as Haptics from 'expo-haptics';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { cleanArtistName } from '../../services/youtubeMusicService';
import type { Track } from '../../store/useAudioStore';
import { A7BrandWatermark } from './ShareCardCanvas';
import type {
  ResolvedShareClipMedia,
  ShareMediaStreamTarget,
} from './shareVideoResolver';
import {
  MAX_VIDEO_CLIP_SECONDS,
  MIN_VIDEO_CLIP_SECONDS,
  VIDEO_ASPECT_PRESETS,
  type ShareCardSwatch,
  type VideoClipAspectId,
  type VideoCropFit,
} from './shareStudio.types';

const NativeWebView = WebView as unknown as React.ComponentType<any>;
const YOUTUBE_IFRAME_BASE = 'https://lonelycpp.github.io/react-native-youtube-iframe/iframe_v2.html';

export type ClipVisualMode = 'video' | 'cover';

export interface VideoClipTrimmerViewProps {
  track: Track;
  artworkSource: any;
  coverSwatch?: ShareCardSwatch | null;
  clipMedia: ResolvedShareClipMedia | null;
  probingMedia: boolean;
  onRetryProbe: () => void;
  visualMode: ClipVisualMode;
  onChangeVisualMode: (mode: ClipVisualMode) => void;
  totalDurationSec: number;
  startSec: number;
  endSec: number;
  onChangeRange: (start: number, end: number) => void;
  aspectId: VideoClipAspectId;
  onChangeAspectId: (id: VideoClipAspectId) => void;
  freeRatio: number;
  onChangeFreeRatio: (ratio: number) => void;
  cropFit: VideoCropFit;
  onChangeCropFit: (fit: VideoCropFit) => void;
  exportBusyLabel: string | null;
  exportBusyKind?: 'share' | 'save' | null;
  onShareClip: () => void;
  onSaveClip: () => void;
  isAr: boolean;
  onDone: () => void;
}

function formatSec(sec: number): string {
  const s = Math.max(0, Math.round(sec || 0));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${rem < 10 ? '0' : ''}${rem}`;
}

function formatPreciseSec(sec: number): string {
  const safe = Math.max(0, sec || 0);
  const m = Math.floor(safe / 60);
  const rem = safe % 60;
  const whole = Math.floor(rem);
  const tenths = Math.floor((rem - whole) * 10);
  return `${m}:${whole < 10 ? '0' : ''}${whole}.${tenths}`;
}

const FILMSTRIP_WAVE_BARS = [
  0.38, 0.70, 0.52, 0.88, 0.60, 0.44, 0.84, 0.96, 0.66, 0.48,
  0.76, 0.92, 0.58, 0.42, 0.74, 0.86, 0.62, 0.94, 0.70, 0.50,
  0.80, 0.64, 0.90, 0.54, 0.46, 0.78, 0.82, 0.58, 0.88, 0.50,
  0.72, 0.64, 0.86, 0.56, 0.74, 0.48,
];

/**
 * ZERO-403 Live Online YouTube Video & Audio Clip Preview (`WebView` YouTube IFrame API):
 * - Eliminates iOS AVPlayer CoreMediaErrorDomain -12660 HTTP 403 completely!
 * - Instant 720p/1080p video + synced audio with exact `seekTo`, `[startSec..endSec]` loop,
 *   play/pause, mute/unmute, and `object-fit: cover / contain` crop preview!
 * - Also powers `Cover + Audio` live preview cleanly in `audioOnly` mode (1×1 hidden WebView).
 * - Immediately pauses on background (`AppState !== 'active'`) and unmounts cleanly on exit.
 */
const YouTubeClipWebPreview: React.FC<{
  videoId: string;
  startSec: number;
  endSec: number;
  seekTarget: { sec: number; nonce: number } | null;
  isPlaying: boolean;
  isMuted: boolean;
  cropFit: VideoCropFit;
  audioOnly?: boolean;
  onPlayheadUpdate: (sec: number) => void;
  onDurationDetected?: (sec: number) => void;
}> = React.memo(
  ({
    videoId,
    startSec,
    endSec,
    seekTarget,
    isPlaying,
    isMuted,
    cropFit,
    audioOnly = false,
    onPlayheadUpdate,
    onDurationDetected,
  }) => {
    const webRef = useRef<any>(null);
    const [ready, setReady] = useState(false);

    const iframeUrl = useMemo(() => {
      const payload = {
        controls_s: 0,
        modestbranding_s: 1,
        rel_s: 0,
        iv_load_policy: 3,
        preventFullScreen_s: 1,
        showClosedCaptions_s: 0,
        contentScale_s: 1,
        allowWebViewZoom: false,
        videoId_s: videoId,
      };
      return `${YOUTUBE_IFRAME_BASE}?data=${encodeURIComponent(JSON.stringify(payload))}`;
    }, [videoId]);

    const injectedEarly = useMemo(
      () => `
        (function(){
          try {
            var st = document.createElement('style');
            st.id = 'a7-clip-css';
            if (window === window.top) {
              st.textContent = 'html,body{margin:0!important;padding:0!important;width:100%!important;height:100%!important;background:#000!important;overflow:hidden!important;}iframe,.container,.video{position:fixed!important;inset:0!important;width:100%!important;height:100%!important;border:0!important;}';
            } else {
              st.textContent = 'html,body,#player,.html5-video-player,.html5-video-container{position:fixed!important;inset:0!important;width:100%!important;height:100%!important;background:#000!important;overflow:hidden!important;}video{position:absolute!important;inset:0!important;width:100%!important;height:100%!important;object-fit:var(--a7-clip-fit,cover)!important;} .ytp-chrome-top,.ytp-chrome-bottom,.ytp-gradient-top,.ytp-gradient-bottom,.ytp-watermark,.ytp-pause-overlay{display:none!important;opacity:0!important;}';
            }
            (document.head || document.documentElement).appendChild(st);
          } catch(e){}
          true;
        })();
      `,
      []
    );

    const injectedBridge = useMemo(
      () => `
        (function(){
          if (window.__a7ClipBridgeInit) return true;
          window.__a7ClipBridgeInit = true;
          window.__a7ClipStart = ${Math.max(0, startSec)};
          window.__a7ClipEnd = ${Math.max(2, endSec)};
          window.__a7ClipPlaying = ${isPlaying ? 'true' : 'false'};
          window.__a7ClipMuted = ${isMuted ? 'true' : 'false'};

          function getPlayer() {
            return window.player && typeof window.player.seekTo === 'function' ? window.player : null;
          }

          function sendMsg(obj) {
            try { window.ReactNativeWebView && window.ReactNativeWebView.postMessage(JSON.stringify(obj)); } catch(e){}
          }

          window.__a7ClipCmd = function(cmd) {
            var p = getPlayer();
            if (!p) return;
            try {
              if (typeof cmd.start === 'number') window.__a7ClipStart = cmd.start;
              if (typeof cmd.end === 'number') window.__a7ClipEnd = cmd.end;
              if (typeof cmd.muted === 'boolean') {
                window.__a7ClipMuted = cmd.muted;
                if (cmd.muted) p.mute(); else p.unMute();
              }
              if (typeof cmd.seek === 'number') {
                p.seekTo(cmd.seek, true);
              }
              if (typeof cmd.playing === 'boolean') {
                window.__a7ClipPlaying = cmd.playing;
                if (cmd.playing) p.playVideo(); else p.pauseVideo();
              }
            } catch(e){}
          };

          var bootTimer = setInterval(function(){
            var p = getPlayer();
            if (!p) return;
            try {
              var st = typeof p.getPlayerState === 'function' ? p.getPlayerState() : -2;
              if (st !== -2) {
                clearInterval(bootTimer);
                if (window.__a7ClipMuted) p.mute(); else p.unMute();
                p.seekTo(window.__a7ClipStart, true);
                if (window.__a7ClipPlaying) p.playVideo();
                sendMsg({ type: 'ready', dur: typeof p.getDuration === 'function' ? p.getDuration() : 0 });
              }
            } catch(e){}
          }, 220);

          setInterval(function(){
            var p = getPlayer();
            if (!p || !window.__a7ClipPlaying) return;
            try {
              var cur = Number(p.getCurrentTime ? p.getCurrentTime() : 0);
              var dur = Number(p.getDuration ? p.getDuration() : 0);
              if (cur >= window.__a7ClipEnd || cur < Math.max(0, window.__a7ClipStart - 0.8)) {
                p.seekTo(window.__a7ClipStart, true);
                cur = window.__a7ClipStart;
              }
              sendMsg({ type: 'tick', cur: cur, dur: dur });
            } catch(e){}
          }, 300);

          true;
        })();
      `,
      // eslint-disable-next-line react-hooks/exhaustive-deps
      [videoId]
    );

    const postCmd = useCallback((cmd: Record<string, any>) => {
      try {
        webRef.current?.injectJavaScript(
          `window.__a7ClipCmd && window.__a7ClipCmd(${JSON.stringify(cmd)}); true;`
        );
      } catch {}
    }, []);

    // Update CSS fill/fit inside iframe smoothly
    useEffect(() => {
      if (audioOnly) return;
      const cssFit = cropFit === 'fill' ? 'cover' : 'contain';
      try {
        webRef.current?.injectJavaScript(
          `try { document.documentElement.style.setProperty('--a7-clip-fit', '${cssFit}'); var fr=document.querySelector('iframe'); if(fr&&fr.contentDocument){fr.contentDocument.documentElement.style.setProperty('--a7-clip-fit','${cssFit}');} } catch(e){} true;`
        );
      } catch {}
    }, [cropFit, audioOnly, ready]);

    // Sync trim start/end
    useEffect(() => {
      if (!ready) return;
      postCmd({ start: startSec, end: endSec, seek: startSec });
      onPlayheadUpdate(startSec);
    }, [ready, startSec, endSec, postCmd, onPlayheadUpdate]);

    // Sync explicit tap-to-scrub
    useEffect(() => {
      if (!ready || !seekTarget) return;
      postCmd({ seek: seekTarget.sec });
      onPlayheadUpdate(seekTarget.sec);
    }, [ready, seekTarget, postCmd, onPlayheadUpdate]);

    // Sync play/pause & mute
    useEffect(() => {
      if (!ready) return;
      postCmd({ playing: isPlaying, muted: isMuted });
    }, [ready, isPlaying, isMuted, postCmd]);

    // Pause immediately when app enters background
    useEffect(() => {
      const sub = AppState.addEventListener('change', (next) => {
        postCmd({ playing: next === 'active' ? isPlaying : false });
      });
      return () => {
        sub.remove();
        postCmd({ playing: false });
      };
    }, [isPlaying, postCmd]);

    const handleMessage = useCallback(
      (evt: WebViewMessageEvent) => {
        try {
          const msg = JSON.parse(evt.nativeEvent.data);
          if (msg?.type === 'ready') {
            setReady(true);
            if (typeof msg.dur === 'number' && msg.dur > 10 && onDurationDetected) {
              onDurationDetected(Math.round(msg.dur));
            }
          } else if (msg?.type === 'tick') {
            if (typeof msg.cur === 'number') onPlayheadUpdate(msg.cur);
            if (typeof msg.dur === 'number' && msg.dur > 10 && onDurationDetected) {
              onDurationDetected(Math.round(msg.dur));
            }
          }
        } catch {}
      },
      [onPlayheadUpdate, onDurationDetected]
    );

    return (
      <View
        pointerEvents="none"
        style={audioOnly ? styles.hiddenAudioWebBox : StyleSheet.absoluteFill}
      >
        <NativeWebView
          ref={webRef}
          source={{ uri: iframeUrl }}
          style={audioOnly ? { width: 1, height: 1 } : StyleSheet.absoluteFill}
          javaScriptEnabled
          domStorageEnabled
          allowsInlineMediaPlayback
          mediaPlaybackRequiresUserAction={false}
          scrollEnabled={false}
          bounces={false}
          injectedJavaScriptBeforeContentLoaded={injectedEarly}
          injectedJavaScriptBeforeContentLoadedForMainFrameOnly={false}
          injectedJavaScript={injectedBridge}
          onMessage={handleMessage}
          backgroundColor="#000000"
        />
        {!audioOnly && !ready && (
          <View style={styles.webLoadingCover} pointerEvents="none">
            <ActivityIndicator size="small" color="#FFFFFF" />
          </View>
        )}
      </View>
    );
  }
);

/**
 * Native Offline/Direct Video Player (`expo-video` strictly for local `file://` MP4s — ZERO 403!)
 */
const LocalVideoPreviewPlayer: React.FC<{
  uri: string;
  startSec: number;
  endSec: number;
  seekTarget: { sec: number; nonce: number } | null;
  isPlaying: boolean;
  isMuted: boolean;
  cropFit: VideoCropFit;
  onPlayheadUpdate: (sec: number) => void;
  onDurationDetected?: (sec: number) => void;
}> = React.memo(
  ({
    uri,
    startSec,
    endSec,
    seekTarget,
    isPlaying,
    isMuted,
    cropFit,
    onPlayheadUpdate,
    onDurationDetected,
  }) => {
    const player = useVideoPlayer(uri, (p) => {
      p.loop = true;
      p.muted = isMuted;
      p.staysActiveInBackground = false;
      p.showNowPlayingNotification = false;
      p.timeUpdateEventInterval = 0;
      if (startSec > 0) p.currentTime = startSec;
      p.play();
    });

    useEffect(() => {
      try {
        player.muted = isMuted;
      } catch {}
    }, [player, isMuted]);

    useEffect(() => {
      try {
        player.currentTime = Math.max(0, startSec);
        onPlayheadUpdate(startSec);
      } catch {}
    }, [player, startSec, onPlayheadUpdate]);

    useEffect(() => {
      if (!seekTarget) return;
      try {
        player.currentTime = Math.max(0, seekTarget.sec);
        onPlayheadUpdate(seekTarget.sec);
      } catch {}
    }, [player, seekTarget, onPlayheadUpdate]);

    useEffect(() => {
      try {
        if (isPlaying) player.play();
        else player.pause();
      } catch {}
    }, [player, isPlaying]);

    useEffect(() => {
      if (!isPlaying) return;
      const timer = setInterval(() => {
        if (AppState.currentState !== 'active') return;
        try {
          const dur = Number(player.duration || 0);
          if (dur > 10 && onDurationDetected) onDurationDetected(Math.round(dur));
          const cur = Number(player.currentTime || 0);
          if (cur >= endSec || cur < Math.max(0, startSec - 0.6)) {
            player.currentTime = Math.max(0, startSec);
            onPlayheadUpdate(startSec);
          } else {
            onPlayheadUpdate(cur);
          }
        } catch {}
      }, 220);
      return () => clearInterval(timer);
    }, [player, startSec, endSec, isPlaying, onPlayheadUpdate, onDurationDetected]);

    useEffect(() => {
      const sub = AppState.addEventListener('change', (next) => {
        try {
          if (next !== 'active') player.pause();
          else if (isPlaying) player.play();
        } catch {}
      });
      return () => {
        sub.remove();
        try {
          player.pause();
        } catch {}
      };
    }, [player, isPlaying]);

    return (
      <VideoView
        player={player}
        style={StyleSheet.absoluteFill}
        contentFit={cropFit === 'fill' ? 'cover' : 'contain'}
        nativeControls={false}
        allowsPictureInPicture={false}
      />
    );
  }
);

/**
 * Native Audio-Only Engine strictly for local `file://` audio or verified non-YouTube URLs (ZERO 403!)
 */
const LocalCoverAudioEngine: React.FC<{
  audioSource: ShareMediaStreamTarget;
  startSec: number;
  endSec: number;
  seekTarget: { sec: number; nonce: number } | null;
  isPlaying: boolean;
  isMuted: boolean;
  onPlayheadUpdate: (sec: number) => void;
  onDurationDetected?: (sec: number) => void;
}> = React.memo(
  ({ audioSource, startSec, endSec, seekTarget, isPlaying, isMuted, onPlayheadUpdate, onDurationDetected }) => {
    const src = useMemo(
      () => (audioSource.headers ? { uri: audioSource.uri, headers: audioSource.headers } : audioSource.uri),
      [audioSource.uri, audioSource.headers]
    );

    const player = useVideoPlayer(src, (p) => {
      p.loop = true;
      p.muted = isMuted;
      p.staysActiveInBackground = false;
      p.showNowPlayingNotification = false;
      p.timeUpdateEventInterval = 0;
      if (startSec > 0) p.currentTime = startSec;
      p.play();
    });

    useEffect(() => {
      try {
        player.muted = isMuted;
      } catch {}
    }, [player, isMuted]);

    useEffect(() => {
      try {
        player.currentTime = Math.max(0, startSec);
        onPlayheadUpdate(startSec);
      } catch {}
    }, [player, startSec, onPlayheadUpdate]);

    useEffect(() => {
      if (!seekTarget) return;
      try {
        player.currentTime = Math.max(0, seekTarget.sec);
        onPlayheadUpdate(seekTarget.sec);
      } catch {}
    }, [player, seekTarget, onPlayheadUpdate]);

    useEffect(() => {
      try {
        if (isPlaying) player.play();
        else player.pause();
      } catch {}
    }, [player, isPlaying]);

    useEffect(() => {
      if (!isPlaying) return;
      const timer = setInterval(() => {
        if (AppState.currentState !== 'active') return;
        try {
          const dur = Number(player.duration || 0);
          if (dur > 10 && onDurationDetected) onDurationDetected(Math.round(dur));
          const cur = Number(player.currentTime || 0);
          if (cur >= endSec || cur < Math.max(0, startSec - 0.6)) {
            player.currentTime = Math.max(0, startSec);
            onPlayheadUpdate(startSec);
          } else {
            onPlayheadUpdate(cur);
          }
        } catch {}
      }, 220);
      return () => clearInterval(timer);
    }, [player, startSec, endSec, isPlaying, onPlayheadUpdate, onDurationDetected]);

    useEffect(() => {
      const sub = AppState.addEventListener('change', (next) => {
        try {
          if (next !== 'active') player.pause();
          else if (isPlaying) player.play();
        } catch {}
      });
      return () => {
        sub.remove();
        try {
          player.pause();
        } catch {}
      };
    }, [player, isPlaying]);

    return null;
  }
);

const ZOOM_LEVELS = [1, 2, 4] as const;
type TimelineZoom = (typeof ZOOM_LEVELS)[number];

/**
 * Pro CapCut / Instagram Reels / Apple Photos Scrollable & Zoomable Cutting Timeline:
 * - Constant comfortable `pixelsPerSecond` scaling (`1×` / `2×` / `4×`) inside a horizontal
 *   `ScrollView` so even on a 10–30 minute video, a 15–60s clip is ALWAYS wide and easy to trim!
 * - Synchronized Time Ruler (`0:00`, `0:15`, `0:30`...) + dynamic waveform/filmstrip.
 * - Scroll-locks automatically while dragging handles (`scrollEnabled={!isDraggingTrim}`)
 *   for zero gesture conflict, plus surgical `−1s / +1s` fine-nudge controls!
 */
const CapCutTimelineBar: React.FC<{
  totalSec: number;
  startSec: number;
  endSec: number;
  playheadSec: number;
  thumbnails: string[];
  isAr: boolean;
  centerNonce: number;
  onChangeRange: (start: number, end: number) => void;
  onScrubTo: (sec: number) => void;
  onInteractChange: (interacting: boolean) => void;
}> = React.memo(
  ({
    totalSec,
    startSec,
    endSec,
    playheadSec,
    thumbnails,
    isAr,
    centerNonce,
    onChangeRange,
    onScrubTo,
    onInteractChange,
  }) => {
    const [viewportWidth, setViewportWidth] = useState(312);
    const [zoom, setZoom] = useState<TimelineZoom>(1);
    const [activeDrag, setActiveDrag] = useState<'none' | 'left' | 'right' | 'window'>('none');
    const scrollRef = useRef<React.ComponentRef<typeof ScrollView>>(null);

    const safeTotal = Math.max(10, totalSec);
    const clipLen = Math.max(
      MIN_VIDEO_CLIP_SECONDS,
      Math.min(MAX_VIDEO_CLIP_SECONDS, Math.round(endSec - startSec))
    );

    // Base comfortable pixels-per-second so a 30s selection is ALWAYS >= 135px even on 15-min videos!
    const basePxPerSec = zoom === 1 ? 4.8 : zoom === 2 ? 9.6 : 18.0;
    const minFitPxPerSec = viewportWidth / safeTotal;
    const pxPerSec = Math.max(minFitPxPerSec, basePxPerSec);
    const contentWidth = Math.max(viewportWidth, Math.round(safeTotal * pxPerSec));
    const isScrollable = contentWidth > viewportWidth + 6;

    const dragOriginRef = useRef({ start: startSec, end: endSec });
    const latestRangeRef = useRef({ start: startSec, end: endSec });
    latestRangeRef.current = { start: startSec, end: endSec };

    // Smoothly scroll to keep the active selection centered when zoom or range length changes significantly
    const centerOnSelection = useCallback(
      (targetStart: number, targetEnd: number, nextContentW: number, animated: boolean) => {
        if (nextContentW <= viewportWidth + 4) return;
        const midSec = (targetStart + targetEnd) / 2;
        const midPx = (midSec / safeTotal) * nextContentW;
        const offsetX = Math.max(0, Math.min(nextContentW - viewportWidth, midPx - viewportWidth / 2));
        scrollRef.current?.scrollTo({ x: offsetX, animated });
      },
      [viewportWidth, safeTotal]
    );

    // Auto-center once on mount / viewport layout & whenever zoom changes
    const didInitCenterRef = useRef(false);
    useEffect(() => {
      if (viewportWidth <= 40) return;
      const animated = didInitCenterRef.current;
      didInitCenterRef.current = true;
      const timer = setTimeout(() => {
        centerOnSelection(
          latestRangeRef.current.start,
          latestRangeRef.current.end,
          contentWidth,
          animated
        );
      }, 30);
      return () => clearTimeout(timer);
    }, [zoom, viewportWidth, contentWidth, centerNonce, centerOnSelection]);

    const captureOrigin = useCallback(
      (kind: 'left' | 'right' | 'window') => {
        dragOriginRef.current = { ...latestRangeRef.current };
        setActiveDrag(kind);
        onInteractChange(true);
        Haptics.selectionAsync().catch(() => {});
      },
      [onInteractChange]
    );

    const releaseInteract = useCallback(() => {
      setActiveDrag('none');
      onInteractChange(false);
    }, [onInteractChange]);

    const applyLeftDrag = useCallback(
      (dx: number) => {
        if (pxPerSec <= 0) return;
        const deltaSec = dx / pxPerSec;
        const orig = dragOriginRef.current;
        let nextStart = Math.round(orig.start + deltaSec);
        const maxStart = Math.max(0, orig.end - MIN_VIDEO_CLIP_SECONDS);
        const minStart = Math.max(0, orig.end - MAX_VIDEO_CLIP_SECONDS);
        nextStart = Math.max(minStart, Math.min(maxStart, nextStart));
        if (nextStart !== latestRangeRef.current.start) {
          onChangeRange(nextStart, orig.end);
        }
      },
      [pxPerSec, onChangeRange]
    );

    const applyRightDrag = useCallback(
      (dx: number) => {
        if (pxPerSec <= 0) return;
        const deltaSec = dx / pxPerSec;
        const orig = dragOriginRef.current;
        let nextEnd = Math.round(orig.end + deltaSec);
        const minEnd = Math.min(safeTotal, orig.start + MIN_VIDEO_CLIP_SECONDS);
        const maxEnd = Math.min(safeTotal, orig.start + MAX_VIDEO_CLIP_SECONDS);
        nextEnd = Math.max(minEnd, Math.min(maxEnd, nextEnd));
        if (nextEnd !== latestRangeRef.current.end) {
          onChangeRange(orig.start, nextEnd);
        }
      },
      [pxPerSec, safeTotal, onChangeRange]
    );

    const applyWindowSlide = useCallback(
      (dx: number) => {
        if (pxPerSec <= 0) return;
        const deltaSec = dx / pxPerSec;
        const orig = dragOriginRef.current;
        const len = Math.max(
          MIN_VIDEO_CLIP_SECONDS,
          Math.min(MAX_VIDEO_CLIP_SECONDS, orig.end - orig.start)
        );
        let nextStart = Math.round(orig.start + deltaSec);
        nextStart = Math.max(0, Math.min(safeTotal - len, nextStart));
        const nextEnd = Math.min(safeTotal, nextStart + len);
        if (nextStart !== latestRangeRef.current.start || nextEnd !== latestRangeRef.current.end) {
          onChangeRange(nextStart, nextEnd);
        }
      },
      [pxPerSec, safeTotal, onChangeRange]
    );

    const handleTapScrub = useCallback(
      (tapInWindowX: number) => {
        if (pxPerSec <= 0) return;
        const target = Math.max(
          latestRangeRef.current.start,
          Math.min(latestRangeRef.current.end - 0.2, latestRangeRef.current.start + tapInWindowX / pxPerSec)
        );
        Haptics.selectionAsync().catch(() => {});
        onScrubTo(target);
      },
      [pxPerSec, onScrubTo]
    );

    const nudgeStart = useCallback(
      (delta: number) => {
        Haptics.selectionAsync().catch(() => {});
        const cur = latestRangeRef.current;
        const maxStart = Math.max(0, cur.end - MIN_VIDEO_CLIP_SECONDS);
        const minStart = Math.max(0, cur.end - MAX_VIDEO_CLIP_SECONDS);
        const nextStart = Math.max(minStart, Math.min(maxStart, Math.round(cur.start + delta)));
        if (nextStart !== cur.start) onChangeRange(nextStart, cur.end);
      },
      [onChangeRange]
    );

    const nudgeEnd = useCallback(
      (delta: number) => {
        Haptics.selectionAsync().catch(() => {});
        const cur = latestRangeRef.current;
        const minEnd = Math.min(safeTotal, cur.start + MIN_VIDEO_CLIP_SECONDS);
        const maxEnd = Math.min(safeTotal, cur.start + MAX_VIDEO_CLIP_SECONDS);
        const nextEnd = Math.max(minEnd, Math.min(maxEnd, Math.round(cur.end + delta)));
        if (nextEnd !== cur.end) onChangeRange(cur.start, nextEnd);
      },
      [safeTotal, onChangeRange]
    );

    const leftGesture = useMemo(
      () =>
        Gesture.Pan()
          .minDistance(2)
          .onBegin(() => {
            'worklet';
            runOnJS(captureOrigin)('left');
          })
          .onUpdate((e) => {
            'worklet';
            runOnJS(applyLeftDrag)(e.translationX);
          })
          .onFinalize(() => {
            'worklet';
            runOnJS(releaseInteract)();
          }),
      [captureOrigin, applyLeftDrag, releaseInteract]
    );

    const rightGesture = useMemo(
      () =>
        Gesture.Pan()
          .minDistance(2)
          .onBegin(() => {
            'worklet';
            runOnJS(captureOrigin)('right');
          })
          .onUpdate((e) => {
            'worklet';
            runOnJS(applyRightDrag)(e.translationX);
          })
          .onFinalize(() => {
            'worklet';
            runOnJS(releaseInteract)();
          }),
      [captureOrigin, applyRightDrag, releaseInteract]
    );

    const windowGesture = useMemo(() => {
      const pan = Gesture.Pan()
        .minDistance(4)
        .onBegin(() => {
          'worklet';
          runOnJS(captureOrigin)('window');
        })
        .onUpdate((e) => {
          'worklet';
          runOnJS(applyWindowSlide)(e.translationX);
        })
        .onFinalize(() => {
          'worklet';
          runOnJS(releaseInteract)();
        });

      const tap = Gesture.Tap().onEnd((e) => {
        'worklet';
        runOnJS(handleTapScrub)(e.x);
      });

      return Gesture.Exclusive(pan, tap);
    }, [captureOrigin, applyWindowSlide, releaseInteract, handleTapScrub]);

    // Time Ruler major tick spacing adapts smoothly to zoom level
    const rulerStepSec = useMemo(() => {
      if (pxPerSec >= 15) return 5;
      if (pxPerSec >= 8) return 10;
      if (pxPerSec >= 4) return 15;
      if (safeTotal > 600) return 60;
      return 30;
    }, [pxPerSec, safeTotal]);

    const rulerMarks = useMemo(() => {
      const marks: Array<{ sec: number; left: number }> = [];
      for (let t = 0; t <= safeTotal; t += rulerStepSec) {
        marks.push({ sec: t, left: Math.round(t * pxPerSec) });
      }
      return marks;
    }, [safeTotal, rulerStepSec, pxPerSec]);

    // Waveform bar count scales smoothly with contentWidth (capped at 160 for ultra-low GPU overhead)
    const waveBars = useMemo(() => {
      const count = Math.max(36, Math.min(160, Math.floor(contentWidth / 8)));
      const out: number[] = [];
      for (let i = 0; i < count; i++) {
        out.push(FILMSTRIP_WAVE_BARS[i % FILMSTRIP_WAVE_BARS.length]);
      }
      return out;
    }, [contentWidth]);

    const leftPx = Math.round(startSec * pxPerSec);
    const rightPx = Math.round(endSec * pxPerSec);
    const activeWidthPx = Math.max(58, rightPx - leftPx);
    const clampedLeftPx = Math.min(leftPx, Math.max(0, contentWidth - activeWidthPx));
    const playheadLeftPx = Math.max(
      clampedLeftPx + 4,
      Math.min(clampedLeftPx + activeWidthPx - 6, Math.round(playheadSec * pxPerSec))
    );

    const activeDragBadge =
      activeDrag === 'left'
        ? `${isAr ? 'البداية' : 'In'} ${formatSec(startSec)}`
        : activeDrag === 'right'
          ? `${isAr ? 'النهاية' : 'Out'} ${formatSec(endSec)}`
          : activeDrag === 'window'
            ? `${formatSec(startSec)} → ${formatSec(endSec)}`
            : null;

    return (
      <View style={styles.timelineBlock}>
        {/* Fine-Nudge Start/End + Zoom Pill Header (CapCut / Apple Photos Pro Standard) */}
        <View style={styles.timelineToolRow}>
          {/* Surgical Start −1s / +1s */}
          <View style={styles.nudgeGroup}>
            <TouchableOpacity
              activeOpacity={0.7}
              onPress={() => nudgeStart(-1)}
              style={styles.nudgeBtn}
              hitSlop={{ top: 6, bottom: 6, left: 6, right: 4 }}
            >
              <Text style={styles.nudgeBtnTxt}>−</Text>
            </TouchableOpacity>
            <Text style={styles.nudgeTimeTxt}>{formatSec(startSec)}</Text>
            <TouchableOpacity
              activeOpacity={0.7}
              onPress={() => nudgeStart(1)}
              style={styles.nudgeBtn}
              hitSlop={{ top: 6, bottom: 6, left: 4, right: 6 }}
            >
              <Text style={styles.nudgeBtnTxt}>+</Text>
            </TouchableOpacity>
          </View>

          {/* Center Zoom Switcher (1× | 2× | 4×) OR Live Drag Tooltip */}
          {activeDragBadge ? (
            <View style={styles.dragLivePill}>
              <Text style={styles.dragLiveTxt}>{activeDragBadge}</Text>
            </View>
          ) : (
            <View style={styles.zoomTogglePill}>
              {ZOOM_LEVELS.map((lvl) => {
                const active = zoom === lvl;
                return (
                  <TouchableOpacity
                    key={lvl}
                    activeOpacity={0.75}
                    onPress={() => {
                      Haptics.selectionAsync().catch(() => {});
                      setZoom(lvl);
                    }}
                    style={[styles.zoomBtn, active && styles.zoomBtnActive]}
                  >
                    <Text style={[styles.zoomBtnTxt, active && styles.zoomBtnTxtActive]}>
                      {lvl}×
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          )}

          {/* Surgical End −1s / +1s */}
          <View style={styles.nudgeGroup}>
            <TouchableOpacity
              activeOpacity={0.7}
              onPress={() => nudgeEnd(-1)}
              style={styles.nudgeBtn}
              hitSlop={{ top: 6, bottom: 6, left: 6, right: 4 }}
            >
              <Text style={styles.nudgeBtnTxt}>−</Text>
            </TouchableOpacity>
            <Text style={styles.nudgeTimeTxt}>{formatSec(endSec)}</Text>
            <TouchableOpacity
              activeOpacity={0.7}
              onPress={() => nudgeEnd(1)}
              style={styles.nudgeBtn}
              hitSlop={{ top: 6, bottom: 6, left: 4, right: 6 }}
            >
              <Text style={styles.nudgeBtnTxt}>+</Text>
            </TouchableOpacity>
          </View>
        </View>

        {/* Scrollable Zoomed Time Ruler + Filmstrip Track */}
        <View
          style={styles.timelineViewportBox}
          onLayout={(e) => {
            const w = Math.round(e.nativeEvent.layout.width);
            if (w > 40) setViewportWidth(w);
          }}
        >
          <ScrollView
            ref={scrollRef}
            horizontal
            scrollEnabled={isScrollable && activeDrag === 'none'}
            showsHorizontalScrollIndicator={false}
            bounces={false}
            overScrollMode="never"
            scrollEventThrottle={32}
          >
            <View style={{ width: contentWidth }}>
              {/* Synchronized Time Ruler */}
              <View style={styles.rulerStrip}>
                {rulerMarks.map((m) => (
                  <View
                    key={`rm-${m.sec}`}
                    style={[styles.rulerMarkBox, { left: m.left }]}
                  >
                    <View style={styles.rulerMajorTick} />
                    <Text style={styles.rulerLabel}>{formatSec(m.sec)}</Text>
                  </View>
                ))}
              </View>

              {/* Interactive Filmstrip + Selection Window */}
              <View style={styles.timelineOuter}>
                {thumbnails.length > 0 ? (
                  <View style={styles.thumbsStripRow}>
                    {thumbnails.map((uri, i) => (
                      <Image
                        key={`vt-${i}`}
                        source={{ uri }}
                        style={styles.thumbFrameCell}
                        contentFit="cover"
                        cachePolicy="memory"
                      />
                    ))}
                  </View>
                ) : (
                  <View style={styles.filmstripTrack}>
                    {waveBars.map((h, i) => (
                      <View
                        key={`bar-${i}`}
                        style={[styles.filmstripTick, { height: Math.round(10 + h * 26) }]}
                      />
                    ))}
                  </View>
                )}

                {/* Excluded Left & Right Dim Masks */}
                <View
                  pointerEvents="none"
                  style={[styles.excludedMask, { left: 0, width: clampedLeftPx }]}
                />
                <View
                  pointerEvents="none"
                  style={[styles.excludedMask, { left: clampedLeftPx + activeWidthPx, right: 0 }]}
                />

                {/* Active Draggable Selection Window */}
                <View style={[styles.activeWindowBox, { left: clampedLeftPx, width: activeWidthPx }]}>
                  <GestureDetector gesture={windowGesture}>
                    <View style={styles.windowSlideZone}>
                      {activeWidthPx >= 86 && (
                        <View pointerEvents="none" style={styles.windowDurBadge}>
                          <Text style={styles.windowDurTxt}>{clipLen}s</Text>
                        </View>
                      )}
                    </View>
                  </GestureDetector>

                  <GestureDetector gesture={leftGesture}>
                    <View
                      style={[
                        styles.trimHandle,
                        styles.trimHandleLeft,
                        activeDrag === 'left' && styles.trimHandleActive,
                      ]}
                      hitSlop={{ left: 18, right: 10, top: 12, bottom: 12 }}
                    >
                      <View style={styles.trimHandleGripPair}>
                        <View style={styles.trimHandleGrip} />
                        <View style={styles.trimHandleGrip} />
                      </View>
                    </View>
                  </GestureDetector>

                  <GestureDetector gesture={rightGesture}>
                    <View
                      style={[
                        styles.trimHandle,
                        styles.trimHandleRight,
                        activeDrag === 'right' && styles.trimHandleActive,
                      ]}
                      hitSlop={{ left: 10, right: 18, top: 12, bottom: 12 }}
                    >
                      <View style={styles.trimHandleGripPair}>
                        <View style={styles.trimHandleGrip} />
                        <View style={styles.trimHandleGrip} />
                      </View>
                    </View>
                  </GestureDetector>
                </View>

                {/* Live Playhead Needle */}
                <View pointerEvents="none" style={[styles.playheadNeedle, { left: playheadLeftPx }]} />
              </View>
            </View>
          </ScrollView>
        </View>
      </View>
    );
  }
);

/**
 * Zero-403 Dual-Mode Pro Clip Studio (`Video` | `Cover + Audio`, max 60s):
 * - Offline downloaded videos play natively via `expo-video` (`AVPlayer`, 0ms + real frame thumbnails).
 * - Online YouTube videos play natively via zero-403 `YouTubeClipWebPreview` (no HTTP 403 ever!).
 * - Songs without motion video automatically switch to `Cover + Audio` with live audio trimming!
 */
export const VideoClipTrimmerView: React.FC<VideoClipTrimmerViewProps> = React.memo(
  ({
    track,
    artworkSource,
    coverSwatch,
    clipMedia,
    probingMedia,
    onRetryProbe,
    visualMode,
    onChangeVisualMode,
    totalDurationSec,
    startSec,
    endSec,
    onChangeRange,
    aspectId,
    onChangeAspectId,
    freeRatio,
    onChangeFreeRatio,
    cropFit,
    onChangeCropFit,
    exportBusyLabel,
    exportBusyKind,
    onShareClip,
    onSaveClip,
    isAr,
    onDone,
  }) => {
    const insets = useSafeAreaInsets();
    const { width: winW, height: winH } = useWindowDimensions();
    const [isAppActive, setIsAppActive] = useState(() => AppState.currentState === 'active');
    const [isPlaying, setIsPlaying] = useState(true);
    const [isMuted, setIsMuted] = useState(false);
    const [playheadSec, setPlayheadSec] = useState(startSec);
    const [seekTarget, setSeekTarget] = useState<{ sec: number; nonce: number } | null>(null);
    const [detectedDurSec, setDetectedDurSec] = useState<number>(0);
    const [showGrid, setShowGrid] = useState(false);
    const [frameThumbs, setFrameThumbs] = useState<string[]>([]);
    const [timelineCenterNonce, setTimelineCenterNonce] = useState(0);
    const gridTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    useEffect(() => {
      const sub = AppState.addEventListener('change', (next) => {
        setIsAppActive(next === 'active');
      });
      return () => {
        sub.remove();
        if (gridTimerRef.current) clearTimeout(gridTimerRef.current);
      };
    }, []);

    const localVideoUri = clipMedia?.localVideoUri ?? null;
    const directAudioSource = clipMedia?.directAudioSource ?? null;
    const ytId = clipMedia?.youtubeVideoId ?? null;
    const hasRealVideo = Boolean(localVideoUri || (clipMedia?.hasVideo && ytId));
    const effectiveVisualMode: ClipVisualMode = hasRealVideo ? visualMode : 'cover';

    const safeTotal = Math.max(
      15,
      Math.round(detectedDurSec || clipMedia?.durationSec || totalDurationSec || 180)
    );
    const clipDuration = Math.max(
      MIN_VIDEO_CLIP_SECONDS,
      Math.min(MAX_VIDEO_CLIP_SECONDS, endSec - startSec)
    );

    // Hardware frame thumbnails strictly for local offline video files
    useEffect(() => {
      if (!localVideoUri || effectiveVisualMode !== 'video') {
        setFrameThumbs([]);
        return;
      }
      let cancelled = false;
      (async () => {
        const count = 6;
        const stepMs = Math.max(1500, Math.floor((safeTotal * 1000) / (count + 1)));
        const uris: string[] = [];
        for (let i = 0; i < count; i++) {
          if (cancelled) return;
          try {
            const { uri } = await VideoThumbnails.getThumbnailAsync(localVideoUri, {
              time: Math.min(safeTotal * 1000 - 500, Math.max(200, (i + 1) * stepMs)),
              quality: 0.35,
            });
            if (uri) uris.push(uri);
          } catch {
            break;
          }
        }
        if (!cancelled && uris.length > 0) setFrameThumbs(uris);
      })();
      return () => {
        cancelled = true;
      };
    }, [localVideoUri, effectiveVisualMode, safeTotal]);

    const flashGridBriefly = useCallback(() => {
      setShowGrid(true);
      if (gridTimerRef.current) clearTimeout(gridTimerRef.current);
      gridTimerRef.current = setTimeout(() => setShowGrid(false), 950);
    }, []);

    const resolvedRatio =
      aspectId === 'free'
        ? Math.max(0.5, Math.min(1.9, freeRatio))
        : (VIDEO_ASPECT_PRESETS.find((p) => p.id === aspectId)?.ratio ?? 9 / 16);

    const controlsReserve = aspectId === 'free' ? 454 : 414;
    const maxPreviewH = Math.max(176, winH - insets.top - insets.bottom - controlsReserve);
    const maxPreviewW = Math.max(176, winW - 36);
    const boxH = Math.min(maxPreviewH, maxPreviewW / resolvedRatio);
    const boxW = Math.round(boxH * resolvedRatio);
    const roundedBoxH = Math.round(boxH);

    const applyPresetDuration = useCallback(
      (secLen: number) => {
        Haptics.selectionAsync().catch(() => {});
        const targetLen = Math.min(MAX_VIDEO_CLIP_SECONDS, secLen, safeTotal);
        let nextStart = startSec;
        let nextEnd = nextStart + targetLen;
        if (nextEnd > safeTotal) {
          nextEnd = safeTotal;
          nextStart = Math.max(0, safeTotal - targetLen);
        }
        onChangeRange(Math.round(nextStart), Math.round(nextEnd));
        setTimelineCenterNonce((n) => n + 1);
      },
      [safeTotal, startSec, onChangeRange]
    );

    const handleScrub = useCallback((sec: number) => {
      setSeekTarget({ sec, nonce: Date.now() });
      setPlayheadSec(sec);
    }, []);

    const canPlayPreview = Boolean(localVideoUri || directAudioSource?.uri || ytId);
    const coverGradColors: [string, string] | [string, string, string] =
      coverSwatch && !coverSwatch.isTransparent
        ? coverSwatch.gradientColors
        : ['#242736', '#0F1016'];
    const coverArtPreviewSize = Math.round(Math.min(boxW * 0.68, roundedBoxH * 0.48));
    const rowDir = isAr ? 'row-reverse' : 'row';

    return (
      <View
        style={[
          styles.root,
          {
            paddingTop: Math.max(insets.top, 10),
            paddingBottom: Math.max(insets.bottom, 12),
          },
        ]}
      >
        {/* Top Bar: Back | Optional Video/Cover Switcher | Done */}
        <View style={[styles.topBar, { flexDirection: rowDir }]}>
          <TouchableOpacity activeOpacity={0.75} onPress={onDone} style={styles.backBtn}>
            <Ionicons name={isAr ? 'chevron-forward' : 'chevron-back'} size={24} color="#FFFFFF" />
          </TouchableOpacity>

          {hasRealVideo ? (
            <View style={styles.visualModeToggle}>
              <TouchableOpacity
                activeOpacity={0.78}
                onPress={() => {
                  Haptics.selectionAsync().catch(() => {});
                  onChangeVisualMode('video');
                }}
                style={[
                  styles.visualModeBtn,
                  effectiveVisualMode === 'video' && styles.visualModeBtnActive,
                ]}
              >
                <Ionicons
                  name="videocam"
                  size={13}
                  color={effectiveVisualMode === 'video' ? '#0D0E12' : '#FFFFFF'}
                />
                <Text
                  style={[
                    styles.visualModeTxt,
                    effectiveVisualMode === 'video' && styles.visualModeTxtActive,
                  ]}
                >
                  {isAr ? 'فيديو' : 'Video'}
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                activeOpacity={0.78}
                onPress={() => {
                  Haptics.selectionAsync().catch(() => {});
                  onChangeVisualMode('cover');
                }}
                style={[
                  styles.visualModeBtn,
                  effectiveVisualMode === 'cover' && styles.visualModeBtnActive,
                ]}
              >
                <Ionicons
                  name="disc-outline"
                  size={13}
                  color={effectiveVisualMode === 'cover' ? '#0D0E12' : '#FFFFFF'}
                />
                <Text
                  style={[
                    styles.visualModeTxt,
                    effectiveVisualMode === 'cover' && styles.visualModeTxtActive,
                  ]}
                >
                  {isAr ? 'غلاف + صوت' : 'Cover'}
                </Text>
              </TouchableOpacity>
            </View>
          ) : (
            <View style={styles.audioOnlyTopBadge}>
              <Ionicons name="musical-notes" size={13} color="#34D399" />
              <Text style={styles.audioOnlyTopTxt}>
                {probingMedia
                  ? isAr
                    ? 'جاري التجهيز...'
                    : 'Loading...'
                  : isAr
                    ? 'مقطع صوتي • غلاف الألبوم'
                    : 'Audio Clip • Cover Art'}
              </Text>
            </View>
          )}

          <TouchableOpacity
            activeOpacity={0.82}
            onPress={() => {
              Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
              onDone();
            }}
            style={styles.topDoneBtn}
          >
            <Text style={styles.topDoneTxt}>{isAr ? 'تم' : 'Done'}</Text>
          </TouchableOpacity>
        </View>

        {/* Center Live Cropped Stage (Video Mode OR Clean Cover+Audio Mode) */}
        <View style={styles.stageCenter}>
          <Pressable
            onPress={() => {
              if (!canPlayPreview) return;
              Haptics.selectionAsync().catch(() => {});
              setIsPlaying((p) => !p);
            }}
            style={[styles.videoViewport, { width: boxW, height: roundedBoxH }]}
          >
            {effectiveVisualMode === 'video' && isAppActive ? (
              localVideoUri ? (
                <LocalVideoPreviewPlayer
                  uri={localVideoUri}
                  startSec={startSec}
                  endSec={endSec}
                  seekTarget={seekTarget}
                  isPlaying={isPlaying}
                  isMuted={isMuted}
                  cropFit={cropFit}
                  onPlayheadUpdate={setPlayheadSec}
                  onDurationDetected={setDetectedDurSec}
                />
              ) : ytId ? (
                <YouTubeClipWebPreview
                  videoId={ytId}
                  startSec={startSec}
                  endSec={endSec}
                  seekTarget={seekTarget}
                  isPlaying={isPlaying}
                  isMuted={isMuted}
                  cropFit={cropFit}
                  audioOnly={false}
                  onPlayheadUpdate={setPlayheadSec}
                  onDurationDetected={setDetectedDurSec}
                />
              ) : null
            ) : (
              /* Clean Cover Art Visual Canvas + Zero-403 Live Audio Preview */
              <View style={styles.coverStageRoot}>
                <LinearGradient
                  colors={coverGradColors}
                  start={{ x: 0.1, y: 0 }}
                  end={{ x: 0.9, y: 1 }}
                  style={StyleSheet.absoluteFill}
                />
                <LinearGradient
                  colors={['rgba(0,0,0,0.12)', 'rgba(0,0,0,0.58)']}
                  style={StyleSheet.absoluteFill}
                />

                {isAppActive &&
                  (directAudioSource ? (
                    <LocalCoverAudioEngine
                      audioSource={directAudioSource}
                      startSec={startSec}
                      endSec={endSec}
                      seekTarget={seekTarget}
                      isPlaying={isPlaying}
                      isMuted={isMuted}
                      onPlayheadUpdate={setPlayheadSec}
                      onDurationDetected={setDetectedDurSec}
                    />
                  ) : ytId ? (
                    <YouTubeClipWebPreview
                      videoId={ytId}
                      startSec={startSec}
                      endSec={endSec}
                      seekTarget={seekTarget}
                      isPlaying={isPlaying}
                      isMuted={isMuted}
                      cropFit="fit"
                      audioOnly={true}
                      onPlayheadUpdate={setPlayheadSec}
                      onDurationDetected={setDetectedDurSec}
                    />
                  ) : null)}

                <View
                  style={[
                    styles.coverStageArtFrame,
                    { width: coverArtPreviewSize, height: coverArtPreviewSize },
                  ]}
                >
                  <Image
                    source={artworkSource}
                    style={{ width: coverArtPreviewSize, height: coverArtPreviewSize, borderRadius: 12 }}
                    contentFit="cover"
                    cachePolicy="memory-disk"
                  />
                </View>

                <View style={styles.coverStageMeta}>
                  <Text style={styles.coverStageTitle} numberOfLines={1}>
                    {track.title}
                  </Text>
                  <Text style={styles.coverStageArtist} numberOfLines={1}>
                    {cleanArtistName(track.artist || '')}
                  </Text>
                </View>

                {probingMedia && !canPlayPreview && (
                  <View style={styles.coverLoadingPill}>
                    <ActivityIndicator size="small" color="#FFFFFF" />
                    <Text style={styles.coverLoadingTxt}>
                      {isAr ? 'جاري التحميل...' : 'Loading...'}
                    </Text>
                  </View>
                )}

                {!probingMedia && !canPlayPreview && (
                  <TouchableOpacity
                    activeOpacity={0.82}
                    onPress={onRetryProbe}
                    style={styles.retryTinyBtn}
                  >
                    <Ionicons name="refresh" size={13} color="#0D0E12" />
                    <Text style={styles.retryTinyTxt}>
                      {isAr ? 'إعادة المحاولة' : 'Retry'}
                    </Text>
                  </TouchableOpacity>
                )}
              </View>
            )}

            {/* Rule-of-Thirds Pro Crop Guide Lines */}
            {showGrid && (
              <View style={StyleSheet.absoluteFill} pointerEvents="none">
                <View style={[styles.gridLineV, { left: '33.3%' }]} />
                <View style={[styles.gridLineV, { left: '66.6%' }]} />
                <View style={[styles.gridLineH, { top: '33.3%' }]} />
                <View style={[styles.gridLineH, { top: '66.6%' }]} />
              </View>
            )}

            {/* Sleek Paused Veil (masks YouTube's paused title/watermark cleanly!) */}
            {canPlayPreview && !isPlaying && (
              <View style={styles.pausedScrim} pointerEvents="none">
                <View style={styles.pausedBadge}>
                  <Ionicons name="play" size={26} color="#FFFFFF" style={{ marginLeft: 3 }} />
                </View>
              </View>
            )}

            {/* Top-Right Aspect + Mode Pill */}
            <View style={styles.aspectOverlayPill} pointerEvents="none">
              <Text style={styles.aspectOverlayTxt}>
                {aspectId === 'free' ? `${freeRatio.toFixed(2)}` : aspectId}
                {clipMedia?.qualityLabel ? ` • ${clipMedia.qualityLabel}` : ''}
              </Text>
            </View>

            {/* Official A7 Brand + Music Transparent PNG Watermark */}
            <View style={styles.watermarkCorner} pointerEvents="none">
              <A7BrandWatermark useDarkInk={false} height={15} />
            </View>
          </Pressable>
        </View>

        {/* Bottom Pro CapCut Editing Deck */}
        <View style={styles.controlsDeck}>
          {/* 1. Transport Bar */}
          <View style={[styles.transportRow, { flexDirection: rowDir }]}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <TouchableOpacity
                activeOpacity={0.78}
                disabled={!canPlayPreview}
                onPress={() => {
                  Haptics.selectionAsync().catch(() => {});
                  setIsPlaying((p) => !p);
                }}
                style={[styles.playPauseBtn, !canPlayPreview && { opacity: 0.4 }]}
              >
                <Ionicons name={isPlaying ? 'pause' : 'play'} size={15} color="#0D0E12" />
              </TouchableOpacity>

              <TouchableOpacity
                activeOpacity={0.78}
                disabled={!canPlayPreview}
                onPress={() => {
                  Haptics.selectionAsync().catch(() => {});
                  setIsMuted((m) => !m);
                }}
                style={[styles.muteIconBtn, !canPlayPreview && { opacity: 0.4 }]}
              >
                <Ionicons
                  name={isMuted ? 'volume-mute-outline' : 'volume-high-outline'}
                  size={16}
                  color="#FFFFFF"
                />
              </TouchableOpacity>
            </View>

            <View style={styles.timecodePill}>
              <Text style={styles.timecodeMain}>{formatPreciseSec(playheadSec)}</Text>
              <Text style={styles.timecodeSlash}>•</Text>
              <Text style={styles.timecodeDim}>
                {formatSec(startSec)} → {formatSec(endSec)}
              </Text>
            </View>

            {effectiveVisualMode === 'video' ? (
              <TouchableOpacity
                activeOpacity={0.78}
                onPress={() => {
                  Haptics.selectionAsync().catch(() => {});
                  flashGridBriefly();
                  onChangeCropFit(cropFit === 'fill' ? 'fit' : 'fill');
                }}
                style={styles.fitToggleBtn}
              >
                <Ionicons
                  name={cropFit === 'fill' ? 'crop-outline' : 'contract-outline'}
                  size={14}
                  color="#FFFFFF"
                />
                <Text style={styles.fitToggleTxt}>
                  {cropFit === 'fill' ? (isAr ? 'ملء' : 'Fill') : (isAr ? 'احتواء' : 'Fit')}
                </Text>
              </TouchableOpacity>
            ) : (
              <View style={styles.durCapBadge}>
                <Text style={styles.durCapTxt}>{Math.round(clipDuration)}s / 60s</Text>
              </View>
            )}
          </View>

          {/* 2. Pro Scrollable & Zoomable CapCut Cutting Timeline */}
          <CapCutTimelineBar
            totalSec={safeTotal}
            startSec={startSec}
            endSec={endSec}
            playheadSec={playheadSec}
            thumbnails={frameThumbs}
            isAr={isAr}
            centerNonce={timelineCenterNonce}
            onChangeRange={onChangeRange}
            onScrubTo={handleScrub}
            onInteractChange={setShowGrid}
          />

          {/* 3. Quick Duration Chips (15s | 30s | 45s | 60s) */}
          <View style={[styles.presetsStripRow, { flexDirection: rowDir }]}>
            <Text style={styles.stripTinyLabel}>{isAr ? 'طول المقطع' : 'Duration'}</Text>
            <View style={styles.lenChipsRow}>
              {[15, 30, 45, 60].map((len) => {
                const isSelected = Math.abs(Math.round(clipDuration) - len) <= 1;
                return (
                  <TouchableOpacity
                    key={len}
                    activeOpacity={0.75}
                    onPress={() => applyPresetDuration(len)}
                    style={[styles.lenChip, isSelected && styles.lenChipActive]}
                  >
                    <Text style={[styles.lenChipTxt, isSelected && styles.lenChipTxtActive]}>
                      {len}s
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          </View>

          {/* 4. Social Aspect Ratio Presets */}
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.aspectRow}
          >
            {VIDEO_ASPECT_PRESETS.map((preset) => {
              const active = aspectId === preset.id;
              return (
                <TouchableOpacity
                  key={preset.id}
                  activeOpacity={0.78}
                  onPress={() => {
                    Haptics.selectionAsync().catch(() => {});
                    flashGridBriefly();
                    onChangeAspectId(preset.id);
                  }}
                  style={[styles.aspectChip, active && styles.aspectChipActive]}
                >
                  <Text style={[styles.aspectChipTitle, active && styles.aspectChipTitleActive]}>
                    {isAr ? preset.labelAr : preset.labelEn}
                  </Text>
                  <Text style={[styles.aspectChipSub, active && styles.aspectChipSubActive]}>
                    {isAr ? preset.platformAr : preset.platformEn}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </ScrollView>

          {/* Free Ratio Slider */}
          {aspectId === 'free' && (
            <View style={styles.freeSliderRow}>
              <Text style={styles.freeSliderLabel}>
                {isAr ? `حر ${freeRatio.toFixed(2)}` : `Free ${freeRatio.toFixed(2)}`}
              </Text>
              <Slider
                style={styles.freeSlider}
                minimumValue={0.5}
                maximumValue={1.9}
                step={0.02}
                value={freeRatio}
                onValueChange={(v) => {
                  flashGridBriefly();
                  onChangeFreeRatio(v);
                }}
                minimumTrackTintColor="#FFFFFF"
                maximumTrackTintColor="rgba(255,255,255,0.22)"
                thumbTintColor="#FFFFFF"
              />
            </View>
          )}

          {/* 5. Direct Save & Native iOS Share Bar */}
          <View style={[styles.exportRow, { flexDirection: rowDir }]}>
            <TouchableOpacity
              activeOpacity={0.82}
              disabled={exportBusyLabel !== null}
              onPress={onSaveClip}
              style={[styles.exportSecondaryBtn, exportBusyLabel !== null && { opacity: 0.72 }]}
            >
              {exportBusyKind === 'save' ? (
                <ActivityIndicator size="small" color="#FFFFFF" />
              ) : (
                <Ionicons name="download-outline" size={18} color="#FFFFFF" />
              )}
              <Text style={styles.exportSecondaryTxt}>{isAr ? 'حفظ' : 'Save'}</Text>
            </TouchableOpacity>

            <TouchableOpacity
              activeOpacity={0.86}
              disabled={exportBusyLabel !== null}
              onPress={onShareClip}
              style={styles.exportPrimaryBtn}
            >
              {exportBusyLabel ? (
                <>
                  <ActivityIndicator size="small" color="#0D0E12" />
                  <Text style={styles.exportPrimaryTxt} numberOfLines={1}>
                    {exportBusyLabel}
                  </Text>
                </>
              ) : (
                <>
                  <Ionicons name="share-outline" size={18} color="#0D0E12" />
                  <Text style={styles.exportPrimaryTxt}>
                    {effectiveVisualMode === 'video'
                      ? isAr
                        ? 'مشاركة الفيديو'
                        : 'Share Video'
                      : isAr
                        ? 'مشاركة المقطع'
                        : 'Share Clip'}
                  </Text>
                </>
              )}
            </TouchableOpacity>
          </View>
        </View>
      </View>
    );
  }
);

const styles = StyleSheet.create({
  root: {
    ...StyleSheet.absoluteFill,
    zIndex: 55,
    backgroundColor: '#090A0E',
    justifyContent: 'space-between',
  },
  hiddenAudioWebBox: {
    position: 'absolute',
    width: 1,
    height: 1,
    opacity: 0.01,
    overflow: 'hidden',
  },
  webLoadingCover: {
    ...StyleSheet.absoluteFill,
    backgroundColor: 'rgba(0,0,0,0.42)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  topBar: {
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
  },
  backBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
  },
  visualModeToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 3,
    borderRadius: 18,
    backgroundColor: 'rgba(255, 255, 255, 0.12)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.18)',
    gap: 2,
  },
  visualModeBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 12,
    height: 28,
    borderRadius: 14,
  },
  visualModeBtnActive: {
    backgroundColor: '#FFFFFF',
  },
  visualModeTxt: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '700',
  },
  visualModeTxtActive: {
    color: '#0D0E12',
    fontWeight: '800',
  },
  audioOnlyTopBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    height: 30,
    borderRadius: 15,
    backgroundColor: 'rgba(52, 211, 153, 0.14)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(52, 211, 153, 0.32)',
  },
  audioOnlyTopTxt: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '700',
  },
  topDoneBtn: {
    paddingHorizontal: 14,
    height: 32,
    borderRadius: 16,
    backgroundColor: 'rgba(255,255,255,0.16)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  topDoneTxt: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '800',
  },
  stageCenter: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 6,
  },
  videoViewport: {
    borderRadius: 18,
    overflow: 'hidden',
    backgroundColor: '#111319',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.24)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  coverStageRoot: {
    ...StyleSheet.absoluteFill,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 14,
    gap: 10,
  },
  coverStageArtFrame: {
    borderRadius: 12,
    overflow: 'hidden',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.42,
    shadowRadius: 18,
    elevation: 10,
  },
  coverStageMeta: {
    alignItems: 'center',
    paddingHorizontal: 8,
  },
  coverStageTitle: {
    color: '#FFFFFF',
    fontSize: 13.5,
    fontWeight: '800',
    textAlign: 'center',
  },
  coverStageArtist: {
    color: 'rgba(255,255,255,0.74)',
    fontSize: 11,
    fontWeight: '600',
    marginTop: 2,
    textAlign: 'center',
  },
  coverLoadingPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 14,
    backgroundColor: 'rgba(0,0,0,0.45)',
  },
  coverLoadingTxt: {
    color: '#FFFFFF',
    fontSize: 11,
    fontWeight: '700',
  },
  retryTinyBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 12,
    height: 28,
    borderRadius: 14,
    backgroundColor: '#FFFFFF',
  },
  retryTinyTxt: {
    color: '#0D0E12',
    fontSize: 11.5,
    fontWeight: '800',
  },
  gridLineV: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: StyleSheet.hairlineWidth,
    backgroundColor: 'rgba(255, 255, 255, 0.36)',
  },
  gridLineH: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: StyleSheet.hairlineWidth,
    backgroundColor: 'rgba(255, 255, 255, 0.36)',
  },
  aspectOverlayPill: {
    position: 'absolute',
    top: 9,
    right: 9,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 8,
    backgroundColor: 'rgba(0, 0, 0, 0.56)',
  },
  aspectOverlayTxt: {
    color: 'rgba(255,255,255,0.90)',
    fontSize: 10,
    fontWeight: '800',
  },
  pausedScrim: {
    ...StyleSheet.absoluteFill,
    backgroundColor: 'rgba(8, 10, 14, 0.58)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  pausedBadge: {
    width: 54,
    height: 54,
    borderRadius: 27,
    backgroundColor: 'rgba(18, 20, 26, 0.76)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.34)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  watermarkCorner: {
    position: 'absolute',
    left: 10,
    bottom: 10,
    opacity: 0.92,
  },

  controlsDeck: {
    marginHorizontal: 12,
    borderRadius: 24,
    backgroundColor: 'rgba(22, 24, 31, 0.96)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.14)',
    paddingHorizontal: 14,
    paddingVertical: 12,
    gap: 10,
  },
  transportRow: {
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  playPauseBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  muteIconBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: 'rgba(255, 255, 255, 0.12)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  timecodePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 11,
    height: 30,
    borderRadius: 15,
    backgroundColor: 'rgba(255,255,255,0.08)',
  },
  timecodeMain: {
    color: '#34D399',
    fontSize: 12,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  timecodeSlash: {
    color: 'rgba(255,255,255,0.35)',
    fontSize: 10,
  },
  timecodeDim: {
    color: 'rgba(255,255,255,0.72)',
    fontSize: 11.5,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  fitToggleBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 11,
    height: 32,
    borderRadius: 12,
    backgroundColor: 'rgba(255, 255, 255, 0.12)',
  },
  fitToggleTxt: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '700',
  },
  durCapBadge: {
    paddingHorizontal: 10,
    height: 30,
    borderRadius: 12,
    backgroundColor: 'rgba(255, 255, 255, 0.10)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  durCapTxt: {
    color: 'rgba(255,255,255,0.84)',
    fontSize: 11.5,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },

  timelineBlock: {
    gap: 6,
  },
  timelineToolRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
  },
  nudgeGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(255, 255, 255, 0.08)',
    borderRadius: 10,
    paddingHorizontal: 3,
    height: 26,
    gap: 4,
  },
  nudgeBtn: {
    width: 22,
    height: 20,
    borderRadius: 7,
    backgroundColor: 'rgba(255, 255, 255, 0.12)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  nudgeBtnTxt: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '800',
    lineHeight: 15,
  },
  nudgeTimeTxt: {
    color: 'rgba(255, 255, 255, 0.90)',
    fontSize: 11,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
    minWidth: 32,
    textAlign: 'center',
  },
  zoomTogglePill: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(255, 255, 255, 0.08)',
    borderRadius: 10,
    padding: 2,
    gap: 2,
  },
  zoomBtn: {
    paddingHorizontal: 8,
    height: 22,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  zoomBtnActive: {
    backgroundColor: '#FFFFFF',
  },
  zoomBtnTxt: {
    color: 'rgba(255, 255, 255, 0.72)',
    fontSize: 10.5,
    fontWeight: '800',
  },
  zoomBtnTxtActive: {
    color: '#0D0E12',
  },
  dragLivePill: {
    paddingHorizontal: 10,
    height: 24,
    borderRadius: 12,
    backgroundColor: 'rgba(52, 211, 153, 0.22)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(52, 211, 153, 0.55)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  dragLiveTxt: {
    color: '#34D399',
    fontSize: 11,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  timelineViewportBox: {
    borderRadius: 12,
    overflow: 'hidden',
    backgroundColor: '#101218',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.14)',
  },
  rulerStrip: {
    height: 18,
    backgroundColor: 'rgba(255,255,255,0.03)',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: 'rgba(255,255,255,0.08)',
    position: 'relative',
  },
  rulerMarkBox: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
  },
  rulerMajorTick: {
    width: 1,
    height: 7,
    backgroundColor: 'rgba(255,255,255,0.34)',
  },
  rulerLabel: {
    color: 'rgba(255,255,255,0.48)',
    fontSize: 9,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  timelineOuter: {
    height: 48,
    backgroundColor: '#12141B',
    overflow: 'hidden',
    position: 'relative',
    justifyContent: 'center',
  },
  thumbsStripRow: {
    ...StyleSheet.absoluteFill,
    flexDirection: 'row',
  },
  thumbFrameCell: {
    flex: 1,
    height: '100%',
  },
  filmstripTrack: {
    ...StyleSheet.absoluteFill,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 6,
  },
  filmstripTick: {
    width: 2.5,
    borderRadius: 1.25,
    backgroundColor: 'rgba(255, 255, 255, 0.32)',
  },
  excludedMask: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    backgroundColor: 'rgba(0, 0, 0, 0.68)',
  },
  activeWindowBox: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    borderTopWidth: 2.5,
    borderBottomWidth: 2.5,
    borderColor: '#FFFFFF',
    backgroundColor: 'rgba(56, 189, 248, 0.15)',
  },
  windowSlideZone: {
    ...StyleSheet.absoluteFill,
    marginHorizontal: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  windowDurBadge: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 7,
    backgroundColor: 'rgba(0, 0, 0, 0.62)',
  },
  windowDurTxt: {
    color: '#FFFFFF',
    fontSize: 10.5,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  trimHandle: {
    position: 'absolute',
    top: -2,
    bottom: -2,
    width: 20,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  trimHandleActive: {
    backgroundColor: '#34D399',
  },
  trimHandleLeft: {
    left: 0,
    borderTopLeftRadius: 8,
    borderBottomLeftRadius: 8,
  },
  trimHandleRight: {
    right: 0,
    borderTopRightRadius: 8,
    borderBottomRightRadius: 8,
  },
  trimHandleGripPair: {
    flexDirection: 'row',
    gap: 2.5,
    alignItems: 'center',
  },
  trimHandleGrip: {
    width: 2,
    height: 16,
    borderRadius: 1,
    backgroundColor: '#0D0E12',
  },
  playheadNeedle: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: 2.5,
    borderRadius: 1.5,
    backgroundColor: '#34D399',
  },

  presetsStripRow: {
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  stripTinyLabel: {
    color: 'rgba(255,255,255,0.62)',
    fontSize: 12,
    fontWeight: '700',
  },
  lenChipsRow: {
    flexDirection: 'row',
    gap: 7,
  },
  lenChip: {
    paddingHorizontal: 12,
    height: 28,
    borderRadius: 10,
    backgroundColor: 'rgba(255, 255, 255, 0.10)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  lenChipActive: {
    backgroundColor: '#FFFFFF',
  },
  lenChipTxt: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '700',
  },
  lenChipTxtActive: {
    color: '#0D0E12',
  },
  aspectRow: {
    gap: 7,
  },
  aspectChip: {
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 12,
    backgroundColor: 'rgba(255, 255, 255, 0.08)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.14)',
    alignItems: 'center',
    minWidth: 68,
  },
  aspectChipActive: {
    backgroundColor: '#FFFFFF',
    borderColor: '#FFFFFF',
  },
  aspectChipTitle: {
    color: '#FFFFFF',
    fontSize: 12.5,
    fontWeight: '800',
  },
  aspectChipTitleActive: {
    color: '#0D0E12',
  },
  aspectChipSub: {
    color: 'rgba(255, 255, 255, 0.58)',
    fontSize: 9.5,
    fontWeight: '600',
    marginTop: 1,
  },
  aspectChipSubActive: {
    color: 'rgba(13, 14, 18, 0.72)',
  },
  freeSliderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  freeSliderLabel: {
    color: 'rgba(255, 255, 255, 0.80)',
    fontSize: 11.5,
    fontWeight: '700',
    width: 72,
  },
  freeSlider: {
    flex: 1,
    height: 28,
  },
  exportRow: {
    alignItems: 'center',
    gap: 10,
    marginTop: 2,
  },
  exportSecondaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    height: 44,
    paddingHorizontal: 18,
    borderRadius: 22,
    backgroundColor: 'rgba(255, 255, 255, 0.14)',
  },
  exportSecondaryTxt: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '800',
  },
  exportPrimaryBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    height: 44,
    borderRadius: 22,
    backgroundColor: '#FFFFFF',
  },
  exportPrimaryTxt: {
    color: '#0D0E12',
    fontSize: 14.5,
    fontWeight: '800',
  },
});

export default VideoClipTrimmerView;

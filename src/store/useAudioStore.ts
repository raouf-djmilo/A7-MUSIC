import { create } from 'zustand';
import { AppState, NativeModules, Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Haptics from 'expo-haptics';
import TrackPlayer, { RepeatMode as TrackPlayerRepeatMode, TrackType } from 'react-native-track-player';
import { isNativeMediaEngineAvailable } from '../../modules/a7-media-engine/src';
import {
  getFirebaseLikedSongs,
  addFirebaseLikedSong,
  removeFirebaseLikedSong,
  toggleFirebaseFavoriteArtist,
} from '../services/firebaseMusicDb';
import { CURATED_TRACKS } from '../data/curatedMusic';
import { getCachedYouTubeTasteProfileSync } from '../services/youtubeAccountSyncService';
import {
  trackListeningSecond,
  flushListeningSecondsToFirebase,
  startListeningHeartbeat,
  stopListeningHeartbeat
} from '../services/listeningTimeService';

const getScopedLikedIdsKey = (userId: string | null) =>
  userId ? `@a7_liked_ids_v2_${userId}` : '@guest_liked_tracks';

const getScopedLikedTracksKey = (userId: string | null) =>
  userId ? `@a7_liked_tracks_v2_${userId}` : '@guest_liked_track_objects_v1';

const getScopedFollowedArtistsKey = (userId: string | null) =>
  userId ? `@a7_followed_artists_v2_${userId}` : '@nouble_followed_artists';

const getScopedFollowedArtistIdsKey = (userId: string | null) =>
  userId ? `@a7_followed_artist_ids_v2_${userId}` : '@nouble_followed_artist_ids';

const getScopedSessionKey = (userId: string | null) =>
  userId ? `@a7_last_session_v1_${userId}` : '@a7_last_session_v1_guest';

export interface LastListeningSession {
  currentTrack: Track | null;
  queue: Track[];
  currentIndex: number;
  currentContextName: string | null;
  updatedAt: number;
}
import {
  beginTrackPlayerTransition,
  cleanArtistForLockScreen,
  configureAudioSession,
  updateNowPlayingLockScreen,
  getActivePlayerBridge,
  prepareNativeEngineForYouTube,
  startSilentBackgroundKeepAlive,
  pauseSilentBackgroundKeepAlive,
  stopSilentBackgroundKeepAlive,
} from '../services/audioSessionService';
import { getUniversalStudioArtwork, fetchStudioAlbumArtAsync, resolveLockScreenSquareArtworkAsync, prewarmSmartCoverNativeAsync } from '../utils/artworkHelper';
import { prewarmCoverPalette } from '../services/coverColorExtractor';
import { ToastManager } from '../components/InAppToast';
import { musicDnaService } from '../services/musicDnaService';
import type { HomeMixCollection, MixCoverSpec } from '../services/recommendation/types';
import {
  downloadService,
  resolveDownloadedMediaMode,
  downloadedTrackToQueueTrack,
  type DownloadMediaMode,
} from '../services/downloadService';
import { nativeAudioService } from '../services/nativeAudioService';
import {
  isNativeSystemAudioAvailable,
  setSystemVolumeAsync,
} from '../services/systemAudioService';
import { useNetworkStore } from '../services/networkService';
import { fetchContextAwareNextBatch } from '../services/infiniteRecommendationEngine';
import { usePlaybackProgressStore } from './usePlaybackProgressStore';


export interface Track {
  videoId: string;
  title: string;
  artist: string;
  thumbnail: string | null;
  duration?: number; // in ms
  audioUrl?: string;
  videoUrl?: string;
  offlineMode?: DownloadMediaMode;
  category?: string;
  bpm?: number;
  type?: string;
  isOfficial?: boolean;
  channelId?: string;
  artistAvatar?: string;
  album?: string;
  albumId?: string;
  year?: string;
  waveformPeaks?: number[];
  replayGainDb?: number;
}

export type RepeatMode = 'off' | 'all' | 'one';
export type AudioQuality = 'hd320' | 'standard' | 'saver';

export interface AudioEngineAction {
  type: 'play' | 'pause' | 'resume' | 'seek' | 'stop' | 'quality' | 'handover_from_video' | 'pause_bridge' | 'resume_bridge';
  videoId?: string;
  url?: string;
  position?: number; // in seconds
  quality?: 'hd1080' | 'hd720' | 'highres' | 'medium' | 'small';
  isOfflinePlayback?: boolean;
  id: number;
}

export interface SavedCollection {
  id: string;
  title: string;
  artist: string;
  cover: string;
  coverSpec?: MixCoverSpec;
  mixKind?: HomeMixCollection['kind'];
  year?: string;
  type: 'album' | 'single' | 'ep' | 'playlist' | 'mix';
  tracks: Track[];
  savedAt: string;
}

export interface AudioState {
  currentTrack: Track | null;
  isPlaying: boolean;
  isLoading: boolean;
  playRequestId: number;
  isPlayerModalVisible: boolean;

  positionMillis: number;
  durationMillis: number;
  activeUserId: string | null;
  loadingTrackId: string | null;

  queue: Track[];
  currentQueue: Track[];
  currentIndex: number;
  currentContextName: string | null;
  queueContextName: string | null;
  isShuffle: boolean;
  repeatMode: RepeatMode;
  shuffledIndices: number[];
  likedTrackIds: string[];
  preferredQuality: AudioQuality;
  history: Track[];
  historyLoaded: boolean;
  lastListeningSession: LastListeningSession | null;
  audioEngineAction?: AudioEngineAction | null;

  // Route navigation tracking & scroll-reactive dock state
  currentRouteName: string;
  setCurrentRouteName: (name: string) => void;
  isDockMinimized: boolean;
  setDockMinimized: (minimized: boolean) => void;
  requestedTabSwitch: { key: string; nonce: number } | null;
  requestTabSwitch: (key: string) => void;

  // Saved individual tracks added via '+' (Add to Library)
  savedLibraryTracks: Track[];
  savedLibraryTrackIds: string[];
  guestLikedTracks: Track[];
  toggleSaveTrackToLibrary: (track: Track) => Promise<boolean>;
  loadSavedLibraryTracks: () => Promise<void>;

  // Followed artists engine (Persistent with AsyncStorage & Supabase)
  followedArtistIds: string[];
  followedArtists: { id: string; name: string; avatar: string }[];
  toggleFollowArtist: (artist: { id: string; name: string; avatar: string }) => Promise<void>;
  loadFollowedArtists: () => Promise<void>;

  // Saved Albums, Playlists, Singles & Mixes (+ Library persistence)
  savedCollections: SavedCollection[];
  savedCollectionIds: string[];
  toggleSaveCollection: (collection: Omit<SavedCollection, 'savedAt'>) => Promise<boolean>;
  upsertSavedCollection: (collection: Omit<SavedCollection, 'savedAt'>) => Promise<SavedCollection>;
  upsertTrackInSavedCollection: (
    collectionMeta: Omit<SavedCollection, 'savedAt' | 'tracks'>,
    track: Track
  ) => Promise<SavedCollection>;
  patchSavedCollectionTrack: (
    collectionId: string,
    trackVideoId: string,
    patch: Partial<Track>
  ) => Promise<void>;
  loadSavedCollections: () => Promise<void>;

  // Mini-player suppression flag (e.g. for full-screen workout recording screens)
  isMiniPlayerSuppressed: boolean;
  setMiniPlayerSuppressed: (suppressed: boolean) => void;

  // Background Audio and Lock Screen Settings
  backgroundAudioEnabled: boolean;
  setBackgroundAudioEnabled: (enabled: boolean) => void;
  appVolume: number;
  setAppVolume: (volume: number) => void;
  syncSystemVolumeFromHardware: (volume: number) => void;
  isUserPauseAction: boolean;
  setIsUserPauseAction: (isUser: boolean) => void;
  pauseTrack: () => void;
  resumeTrack: () => Promise<void>;

  setPlayerModalVisible: (visible: boolean) => void;
  setActiveUserId: (userId: string | null) => Promise<void>;
  fetchInitialLikes: (userId: string) => Promise<void>;
  ingestExternalLikedTracks: (tracks: Track[], expectedUserId?: string) => Promise<void>;
  loadHistory: () => Promise<void>;
  hydrateStartupStorage: (userId?: string | null) => Promise<void>;
  syncDashboardQueuePreservingPlayback: (nextQueue: Track[]) => void;
  clearHistory: () => void;
  getUserTopVibe: () => { vibeName: string; query: string };
  playTrack: (
    track: Track,
    queueOrUserId?: Track[] | string | null,
    indexOrInitialPos?: number,
    contextQueueOrContextName?: Track[] | string,
    contextName?: string
  ) => Promise<void>;
  playAlbumContext: (tracks: Track[], startIndex: number, contextName: string) => Promise<void>;
  playAlbum: (tracks: Track[], startIndex?: number) => Promise<void>;
  nextTrack: () => Promise<void>;
  prevTrack: () => Promise<void>;
  toggleShuffle: () => void;
  toggleRepeat: () => void;
  toggleLike: (track: Track) => Promise<void>;
  togglePlay: () => Promise<void>;
  stopTrack: () => Promise<void>;
  seekTo: (position: number) => Promise<void>;
  setAudioQuality: (quality: AudioQuality) => void;
  isOfflinePlayback: boolean;
  activeEngine: 'youtube' | 'native';
  setActiveEngine: (engine: 'youtube' | 'native') => void;
  isSwitchingToFallback: boolean;
  playDownloadedQueue: (startIndex?: number) => Promise<void>;
  updateProgress: (positionMillis: number, durationMillis: number) => void;
  handleTrackEnded: () => Promise<void>;
  handlePlaybackFallback: (fallbackVideoId?: string, startPositionSec?: number) => Promise<void>;
  recoverFromNativeError: () => Promise<void>;
  upgradeTrackToNativeStream: (streamUrl: string, startPositionSec: number, expectedVideoId?: string) => Promise<boolean>;
  ensureBackgroundNativeHandoff: () => void;
  playerMediaMode: 'cover' | 'video';
  setPlayerMediaMode: (mode: 'cover' | 'video') => void;
  videoAspectMode: 'fit' | 'fill';
  setVideoAspectMode: (mode: 'fit' | 'fill') => void;
  isVideoFullscreen: boolean;
  setVideoFullscreen: (fullscreen: boolean) => void;
  videoLayout: { x: number; y: number; width: number; height: number } | null;
  setVideoLayout: (layout: { x: number; y: number; width: number; height: number } | null) => void;
  loadPlayerMediaMode: () => Promise<void>;
}

let lastNavTimestamp = 0;
const NAV_THROTTLE_MS = 280;
let lastUserToggleTimestamp = Date.now();
let lastReportedPlaybackSec = 0;
let isAudioLoadingMutex = false;
let fallbackInProgressVideoId: string | null = null;
let lastNativeErrorRecoveryKey: string | null = null;
let historyLoadPromise: Promise<void> | null = null;
let sessionPersistTimer: ReturnType<typeof setTimeout> | null = null;

function persistLastListeningSession(
  userId: string | null,
  currentTrack: Track | null,
  queue: Track[],
  currentIndex: number,
  currentContextName: string | null
): void {
  if (!currentTrack?.videoId) return;
  const trimmedQueue = (queue || []).filter((t) => Boolean(t?.videoId)).slice(0, 25);
  const payload: LastListeningSession = {
    currentTrack,
    queue: trimmedQueue.length > 0 ? trimmedQueue : [currentTrack],
    currentIndex: Math.max(0, currentIndex),
    currentContextName,
    updatedAt: Date.now(),
  };
  useAudioStore.setState({ lastListeningSession: payload });
  if (sessionPersistTimer) clearTimeout(sessionPersistTimer);
  sessionPersistTimer = setTimeout(() => {
    sessionPersistTimer = null;
    AsyncStorage.setItem(getScopedSessionKey(userId), JSON.stringify(payload)).catch(() => {});
  }, 250);
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Starts real native audio playback via RNTrackPlayer (Production iOS/Android AVPlayer/ExoPlayer)
 * or falls back to nativeAudioService (Expo Go) when TrackPlayerModule is not linked.
 */
async function startNativeEnginePlayback(
  track: Track,
  streamUrl: string,
  startPosSec: number,
  artworkUrl: string | undefined,
  durationSec: number
): Promise<boolean> {
  const rgDb = typeof track.replayGainDb === 'number' && Number.isFinite(track.replayGainDb)
    ? track.replayGainDb
    : 0;
  // Smooth ReplayGain normalization factor (prevents sudden loudness jumps across tracks)
  const rgLinear = rgDb < -0.5 ? Math.max(0.4, Math.min(1.0, Math.pow(10, rgDb / 20))) : 1.0;

  if (NativeModules.TrackPlayerModule) {
    try {
      beginTrackPlayerTransition(1600);
      await configureAudioSession(useAudioStore.getState().backgroundAudioEnabled, true, 'native');

      const isHlsStream = streamUrl.includes('.m3u8') || streamUrl.includes('/playlist');
      const isLocalProxy = streamUrl.startsWith('http://127.0.0.1:');
      const tpTrack = {
        id: track.videoId || `track_${Date.now()}`,
        url: streamUrl,
        ...(isHlsStream ? { type: TrackType.HLS } : {}),
        ...(streamUrl.startsWith('http') && !isLocalProxy
          ? {
              headers: {
                'User-Agent':
                  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
              },
            }
          : {}),
        title: track.title || 'Unknown Title',
        artist: cleanArtistForLockScreen(track.artist),
        artwork: artworkUrl || undefined,
        duration: durationSec > 0 ? durationSec : 180,
      };

      await TrackPlayer.load(tpTrack);

      const targetVolume = isNativeSystemAudioAvailable()
        ? rgLinear
        : Math.max(0.05, Math.min(1.0, useAudioStore.getState().appVolume * rgLinear));

      const prepCalls: Promise<any>[] = [
        TrackPlayer.setRepeatMode(TrackPlayerRepeatMode.Off),
        TrackPlayer.setVolume(targetVolume),
      ];
      if (startPosSec > 0.5) {
        prepCalls.push(TrackPlayer.seekTo(startPosSec));
      }
      await Promise.all(prepCalls);
      await TrackPlayer.play();
      stopSilentBackgroundKeepAlive();
      return true;
    } catch (tpErr) {
      console.warn('[AudioStore] TrackPlayer start failed, falling back to nativeAudioService:', tpErr);
    }
  }

  // Fallback for Expo Go (where TrackPlayerModule is absent)
  await nativeAudioService.play(streamUrl, startPosSec, {
    title: track.title || 'Track',
    artist: cleanArtistForLockScreen(track.artist),
    artwork: artworkUrl,
  });
  stopSilentBackgroundKeepAlive();
  return true;
}

const inFlightProxyUpgrades = new Set<string>();

/**
 * Asynchronously upgrades an online audio-mode track from WKWebView to Rust Localhost Proxy + Native AVPlayer
 * so iOS background audio remains 100% glitch-free outside A7 Music.
 */
function scheduleRustProxyNativeUpgrade(
  track: Track,
  requestId: number,
  delayMs: number = 50,
  allowVideoModeBgHandoff: boolean = false
) {
  if (Platform.OS !== 'ios' || !NativeModules.TrackPlayerModule || !isNativeMediaEngineAvailable()) {
    return;
  }
  const upgradeKey = `${track.videoId}_${requestId}`;
  if (inFlightProxyUpgrades.has(upgradeKey)) return;
  inFlightProxyUpgrades.add(upgradeKey);

  setTimeout(async () => {
    try {
      const s0 = useAudioStore.getState();
      const modeAllowed = s0.playerMediaMode === 'cover' || (allowVideoModeBgHandoff && AppState.currentState !== 'active');
      if (
        s0.playRequestId !== requestId ||
        s0.currentTrack?.videoId !== track.videoId ||
        s0.activeEngine !== 'youtube' ||
        !modeAllowed ||
        !s0.isPlaying ||
        s0.isUserPauseAction
      ) {
        return;
      }

      const probe = await downloadService.probeAudioStream(track, 'auto');
      const s1 = useAudioStore.getState();
      const modeAllowedAfterProbe =
        s1.playerMediaMode === 'cover' || (allowVideoModeBgHandoff && AppState.currentState !== 'active');
      if (
        s1.playRequestId !== requestId ||
        s1.currentTrack?.videoId !== track.videoId ||
        s1.activeEngine !== 'youtube' ||
        !modeAllowedAfterProbe ||
        !s1.isPlaying ||
        s1.isUserPauseAction
      ) {
        return;
      }

      const proxyUrl = await downloadService.registerOnlineAudioProxy(track, probe);
      if (!proxyUrl) return;

      const bridge = getActivePlayerBridge();
      const snap = bridge?.getSnapshot ? await bridge.getSnapshot().catch(() => null) : null;
      const latest = useAudioStore.getState();
      const modeAllowedFinal =
        latest.playerMediaMode === 'cover' || (allowVideoModeBgHandoff && AppState.currentState !== 'active');
      if (
        latest.playRequestId !== requestId ||
        latest.currentTrack?.videoId !== track.videoId ||
        latest.activeEngine !== 'youtube' ||
        !modeAllowedFinal ||
        !latest.isPlaying ||
        latest.isUserPauseAction
      ) {
        return;
      }

      const posSec =
        snap && typeof snap.currentTime === 'number' && snap.currentTime > 0
          ? snap.currentTime
          : Math.max(0, usePlaybackProgressStore.getState().positionMillis / 1000);

      await latest.upgradeTrackToNativeStream(proxyUrl, posSec, track.videoId);
    } catch {
      // Non-fatal: WKWebView continues smoothly with native Swift background anchor
    } finally {
      inFlightProxyUpgrades.delete(upgradeKey);
    }
  }, delayMs);
}

let prefetchDebounceTimer: ReturnType<typeof setTimeout> | null = null;
let activeTrackRequestId = 0;

/**
 * Debounced (220ms) pre-warming for immediate adjacent queue tracks (+1 / -1) with sequence guard.
 * Rapid Next-Next-Next or Back-Back-Back skips cancel intermediate Rust resolveSmartCover & palette jobs cleanly.
 */
function prefetchUpcomingQueueTrack(queue: Track[], currentIndex: number, _quality: string, requestId?: number) {
  if (prefetchDebounceTimer) {
    clearTimeout(prefetchDebounceTimer);
    prefetchDebounceTimer = null;
  }
  if (!Array.isArray(queue) || currentIndex < 0) return;

  const seq = requestId ?? ++activeTrackRequestId;
  activeTrackRequestId = seq;

  prefetchDebounceTimer = setTimeout(() => {
    prefetchDebounceTimer = null;
    if (seq !== activeTrackRequestId) return;
    if (requestId !== undefined && useAudioStore.getState().playRequestId !== requestId) return;

    const candidates: Track[] = [];
    if (currentIndex + 1 < queue.length && queue[currentIndex + 1]) {
      candidates.push(queue[currentIndex + 1]);
    }
    if (currentIndex - 1 >= 0 && queue[currentIndex - 1]) {
      candidates.push(queue[currentIndex - 1]);
    }

    for (const neighbor of candidates) {
      const art =
        getUniversalStudioArtwork(neighbor.thumbnail, neighbor.title, neighbor.artist, neighbor.videoId, 512) ||
        neighbor.thumbnail;
      if (art) {
        prewarmCoverPalette(art, {
          videoId: neighbor.videoId,
          title: neighbor.title,
          artist: neighbor.artist,
        });
      }
    }

    const nextTrack = candidates[0];
    if (!nextTrack) return;

    prewarmSmartCoverNativeAsync({
      videoId: nextTrack.videoId,
      thumbnail: nextTrack.thumbnail,
      title: nextTrack.title,
      artist: nextTrack.artist,
    }).catch(() => {});

    if (
      Platform.OS === 'ios' &&
      NativeModules.TrackPlayerModule &&
      isNativeMediaEngineAvailable() &&
      nextTrack.videoId &&
      !nextTrack.videoId.startsWith('http') &&
      useNetworkStore.getState().isOnline
    ) {
      downloadService
        .getLocalTrack(nextTrack.videoId)
        .then((local) => {
          if (seq !== activeTrackRequestId) return;
          if (local?.audioLocalUri || local?.videoLocalUri) return;
          return downloadService.prewarmOnlineTrackForNativeProxy(nextTrack);
        })
        .catch(() => {});
    }
  }, 220);
}

export const getLastUserToggleTimestamp = () => lastUserToggleTimestamp;
export const setLastUserToggleTimestamp = (ts: number = Date.now()) => {
  lastUserToggleTimestamp = ts;
};

let isExtendingQueueMutex = false;

const extendQueueWithContextRadio = async (get: any, set: any): Promise<boolean> => {
  if (isExtendingQueueMutex) return false;
  const state = get();
  const { currentTrack, queue, currentContextName, isOfflinePlayback } = state;
  if (isOfflinePlayback || currentContextName === 'Downloads') return false;
  if (!currentTrack) return false;

  isExtendingQueueMutex = true;
  try {
    const existingIds = new Set(queue.map((t: Track) => t.videoId).filter(Boolean) as string[]);
    const nextBatch = await fetchContextAwareNextBatch(currentTrack, currentContextName, existingIds);
    if (nextBatch.length > 0) {
      const currentQ = get().queue;
      const updatedQueue = [...currentQ, ...nextBatch];
      set({
        queue: updatedQueue,
        currentQueue: updatedQueue,
      });
      return true;
    }
  } catch (err) {
    console.warn('[AudioStore] Extend queue error:', err);
  } finally {
    isExtendingQueueMutex = false;
  }
  return false;
};

export const useAudioStore = create<AudioState>((set, get) => ({
  currentTrack: null,
  isPlaying: false,
  isLoading: false,
  playRequestId: 0,
  isPlayerModalVisible: false,
  positionMillis: 0,
  durationMillis: 180000,
  activeUserId: null,
  loadingTrackId: null,
  activeEngine: 'youtube',
  setActiveEngine: (engine) => set({ activeEngine: engine }),
  isSwitchingToFallback: false,
  queue: [],
  currentQueue: [],
  currentIndex: -1,
  currentContextName: null,
  queueContextName: null,
  isShuffle: false,
  repeatMode: 'off',
  shuffledIndices: [],
  likedTrackIds: [],
  preferredQuality: 'hd320',
  isOfflinePlayback: false,
  history: [],
  historyLoaded: false,
  lastListeningSession: null,
  currentRouteName: 'DashboardTab',
  setCurrentRouteName: (name: string) => set({ currentRouteName: name, isDockMinimized: false }),
  isDockMinimized: false,
  setDockMinimized: (minimized: boolean) => {
    if (get().isDockMinimized !== minimized) {
      set({ isDockMinimized: minimized });
    }
  },
  requestedTabSwitch: null,
  requestTabSwitch: (key: string) =>
    set({
      requestedTabSwitch: { key, nonce: Date.now() },
      currentRouteName: key,
      isDockMinimized: false,
    }),
  savedLibraryTracks: [],
  savedLibraryTrackIds: [],
  guestLikedTracks: [],
  backgroundAudioEnabled: true,
  setBackgroundAudioEnabled: (enabled: boolean) => {
    set({ backgroundAudioEnabled: enabled });
    AsyncStorage.setItem('@nouble_background_playback_pref', String(enabled)).catch(() => { });
    configureAudioSession(enabled).catch(() => { });
    nativeAudioService.setBackgroundEnabled(enabled);
    if (!enabled) {
      pauseSilentBackgroundKeepAlive();
    } else if (get().isPlaying && get().activeEngine === 'youtube') {
      startSilentBackgroundKeepAlive().catch(() => { });
    }
  },
  appVolume: 1.0,
  syncSystemVolumeFromHardware: (volume: number) => {
    const clamped = Math.max(0, Math.min(1, Number.isFinite(volume) ? volume : 1));
    if (Math.abs(get().appVolume - clamped) > 0.004) {
      set({ appVolume: clamped });
    }
  },
  setAppVolume: (volume: number) => {
    const clamped = Math.max(0, Math.min(1, Number.isFinite(volume) ? volume : 1));
    set({ appVolume: clamped });
    if (isNativeSystemAudioAvailable()) {
      setSystemVolumeAsync(clamped).catch(() => {});
      nativeAudioService.setVolume(1.0);
      getActivePlayerBridge()?.setVolume?.(100);
      if (NativeModules.TrackPlayerModule) {
        TrackPlayer.setVolume(1.0).catch(() => {});
      }
      return;
    }
    nativeAudioService.setVolume(clamped);
    const bridge = getActivePlayerBridge();
    bridge?.setVolume?.(Math.round(clamped * 100));
    if (NativeModules.TrackPlayerModule) {
      TrackPlayer.setVolume(clamped).catch(() => {});
    }
  },
  isUserPauseAction: false,
  setIsUserPauseAction: (isUser: boolean) => set({ isUserPauseAction: isUser }),

  playerMediaMode: 'cover',
  setPlayerMediaMode: (mode) => {
    set({ playerMediaMode: mode });
    AsyncStorage.setItem('@nouble_player_media_mode', mode).catch(() => { });
  },
  videoAspectMode: 'fit',
  setVideoAspectMode: (mode) => set({ videoAspectMode: mode }),
  isVideoFullscreen: false,
  setVideoFullscreen: (fullscreen) => set({ isVideoFullscreen: fullscreen }),
  videoLayout: null,
  setVideoLayout: (layout) => set({ videoLayout: layout }),
  loadPlayerMediaMode: async () => {
    try {
      const saved = await AsyncStorage.getItem('@nouble_player_media_mode');
      if (saved === 'cover' || saved === 'video') {
        set({ playerMediaMode: saved });
      }
    } catch (e) { }
  },

  followedArtistIds: [],
  followedArtists: [],

  toggleFollowArtist: async (artist) => {
    const { followedArtistIds, followedArtists, activeUserId } = get();
    const exists = followedArtistIds.includes(artist.id);

    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);

    let newIds: string[];
    let newArtists: { id: string; name: string; avatar: string }[];

    if (exists) {
      newIds = followedArtistIds.filter((id) => id !== artist.id);
      newArtists = followedArtists.filter((a) => a.id !== artist.id);
    } else {
      newIds = [artist.id, ...followedArtistIds];
      newArtists = [artist, ...followedArtists];
    }

    set({ followedArtistIds: newIds, followedArtists: newArtists });

    try {
      await AsyncStorage.setItem(getScopedFollowedArtistsKey(activeUserId), JSON.stringify(newArtists));
      await AsyncStorage.setItem(getScopedFollowedArtistIdsKey(activeUserId), JSON.stringify(newIds));
    } catch (e) {
      console.warn('[AudioStore] AsyncStorage save followed artists error:', e);
    }

    if (activeUserId) {
      try {
        await toggleFirebaseFavoriteArtist(activeUserId, artist);
      } catch (e) {
        console.warn('[AudioStore] Firebase followed artists sync error:', e);
      }
    }
  },

  loadFollowedArtists: async () => {
    try {
      const uid = get().activeUserId;
      const raw = await AsyncStorage.getItem(getScopedFollowedArtistsKey(uid));
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          set({
            followedArtists: parsed,
            followedArtistIds: parsed.map((a: any) => a.id),
          });
        }
      }
    } catch (e) {
      console.warn('[AudioStore] Load followed artists error:', e);
    }
  },

  savedCollections: [],
  savedCollectionIds: [],

  toggleSaveCollection: async (collection) => {
    const { savedCollections } = get();
    const normTitle = (collection.title || '').toLowerCase().trim();
    const normArtist = (collection.artist || '').toLowerCase().trim();
    const existingIdx = savedCollections.findIndex(
      (c) =>
        c.id === collection.id ||
        (c.type === collection.type &&
          c.title.toLowerCase().trim() === normTitle &&
          c.artist.toLowerCase().trim() === normArtist)
    );

    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);

    let nextCollections: SavedCollection[];
    let isNowSaved = false;

    if (existingIdx >= 0) {
      nextCollections = savedCollections.filter((_, i) => i !== existingIdx);
      isNowSaved = false;
    } else {
      const newEntry: SavedCollection = {
        ...collection,
        tracks: Array.isArray(collection.tracks) ? collection.tracks.slice(0, 150) : [],
        savedAt: new Date().toISOString(),
      };
      nextCollections = [newEntry, ...savedCollections];
      isNowSaved = true;
    }

    const nextIds = nextCollections.map((c) => c.id);
    set({ savedCollections: nextCollections, savedCollectionIds: nextIds });

    try {
      await AsyncStorage.setItem('@a7_saved_collections_v1', JSON.stringify(nextCollections));
    } catch (e) {
      console.warn('[AudioStore] AsyncStorage save collections error:', e);
    }

    return isNowSaved;
  },

  upsertSavedCollection: async (collection) => {
    const { savedCollections } = get();
    const existingIdx = savedCollections.findIndex((c) => c.id === collection.id);
    const incomingTracks = Array.isArray(collection.tracks) ? collection.tracks.slice(0, 150) : [];

    let mergedTracks = incomingTracks;
    if (existingIdx >= 0) {
      const prevTracks = savedCollections[existingIdx].tracks || [];
      const prevById = new Map(prevTracks.map((t) => [t.videoId, t]));
      // Preserve any already-downloaded local audioUrl/thumbnail when updating
      mergedTracks = incomingTracks.map((tr) => {
        const old = prevById.get(tr.videoId);
        if (!old) return tr;
        return {
          ...tr,
          audioUrl: tr.audioUrl || old.audioUrl,
          videoUrl: tr.videoUrl || old.videoUrl,
          offlineMode: tr.offlineMode || old.offlineMode,
          thumbnail: old.thumbnail?.startsWith('file://') ? old.thumbnail : tr.thumbnail || old.thumbnail,
        };
      });
      // Keep any extra previously saved tracks that weren't in incomingTracks
      const incomingIds = new Set(mergedTracks.map((t) => t.videoId));
      for (const old of prevTracks) {
        if (old?.videoId && !incomingIds.has(old.videoId)) {
          mergedTracks.push(old);
        }
      }
    }

    const savedEntry: SavedCollection = {
      ...collection,
      tracks: mergedTracks.slice(0, 150),
      savedAt: new Date().toISOString(),
    };

    const nextCollections =
      existingIdx >= 0
        ? [savedEntry, ...savedCollections.filter((_, i) => i !== existingIdx)]
        : [savedEntry, ...savedCollections];

    const nextIds = nextCollections.map((c) => c.id);
    set({ savedCollections: nextCollections, savedCollectionIds: nextIds });

    try {
      await AsyncStorage.setItem('@a7_saved_collections_v1', JSON.stringify(nextCollections));
    } catch (e) {
      console.warn('[AudioStore] AsyncStorage upsert collection error:', e);
    }

    return savedEntry;
  },

  upsertTrackInSavedCollection: async (collectionMeta, track) => {
    const { savedCollections } = get();
    const existingIdx = savedCollections.findIndex((c) => c.id === collectionMeta.id);

    let savedEntry: SavedCollection;
    let nextCollections: SavedCollection[];

    if (existingIdx >= 0) {
      const prev = savedCollections[existingIdx];
      const existingTrackIdx = prev.tracks.findIndex((t) => t.videoId === track.videoId);
      const nextTracks =
        existingTrackIdx >= 0
          ? prev.tracks.map((t, i) => (i === existingTrackIdx ? { ...t, ...track } : t))
          : [...prev.tracks, track].slice(0, 150);

      savedEntry = {
        ...prev,
        title: prev.title || collectionMeta.title,
        artist: prev.artist || collectionMeta.artist,
        cover: prev.cover || collectionMeta.cover,
        year: prev.year || collectionMeta.year,
        tracks: nextTracks,
        savedAt: new Date().toISOString(),
      };
      nextCollections = savedCollections.map((c, i) => (i === existingIdx ? savedEntry : c));
    } else {
      savedEntry = {
        ...collectionMeta,
        tracks: [track],
        savedAt: new Date().toISOString(),
      };
      nextCollections = [savedEntry, ...savedCollections];
    }

    const nextIds = nextCollections.map((c) => c.id);
    set({ savedCollections: nextCollections, savedCollectionIds: nextIds });

    try {
      await AsyncStorage.setItem('@a7_saved_collections_v1', JSON.stringify(nextCollections));
    } catch (e) {
      console.warn('[AudioStore] AsyncStorage upsert track in collection error:', e);
    }

    return savedEntry;
  },

  patchSavedCollectionTrack: async (collectionId, trackVideoId, patch) => {
    if (!collectionId || !trackVideoId) return;
    const { savedCollections } = get();
    const idx = savedCollections.findIndex((c) => c.id === collectionId);
    if (idx < 0) return;

    const target = savedCollections[idx];
    let changed = false;
    const nextTracks = target.tracks.map((tr) => {
      if (tr.videoId !== trackVideoId) return tr;
      changed = true;
      return { ...tr, ...patch };
    });

    if (!changed) return;

    const nextCollections = savedCollections.map((c, i) =>
      i === idx ? { ...c, tracks: nextTracks } : c
    );
    set({ savedCollections: nextCollections });

    try {
      await AsyncStorage.setItem('@a7_saved_collections_v1', JSON.stringify(nextCollections));
    } catch (e) {
      console.warn('[AudioStore] AsyncStorage patch collection track error:', e);
    }
  },

  loadSavedCollections: async () => {
    try {
      const raw = await AsyncStorage.getItem('@a7_saved_collections_v1');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          set({
            savedCollections: parsed,
            savedCollectionIds: parsed.map((c: any) => c.id).filter(Boolean),
          });
        }
      }
    } catch (e) {
      console.warn('[AudioStore] Load saved collections error:', e);
    }
  },

  toggleSaveTrackToLibrary: async (track) => {
    if (!track?.videoId) return false;
    const { savedLibraryTracks, savedLibraryTrackIds } = get();
    const exists = savedLibraryTrackIds.includes(track.videoId);
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);

    const nextTracks = exists
      ? savedLibraryTracks.filter((t) => t.videoId !== track.videoId)
      : [track, ...savedLibraryTracks.filter((t) => t.videoId !== track.videoId)];
    const nextIds = nextTracks.map((t) => t.videoId);

    set({ savedLibraryTracks: nextTracks, savedLibraryTrackIds: nextIds });
    AsyncStorage.setItem('@a7_saved_library_tracks_v1', JSON.stringify(nextTracks)).catch(() => { });
    return !exists;
  },

  loadSavedLibraryTracks: async () => {
    try {
      const uid = get().activeUserId;
      const [rawLib, rawScopedLikes, rawScopedLikeIds] = await Promise.all([
        AsyncStorage.getItem('@a7_saved_library_tracks_v1'),
        AsyncStorage.getItem(getScopedLikedTracksKey(uid)),
        AsyncStorage.getItem(getScopedLikedIdsKey(uid)),
      ]);
      const parsedLib = rawLib ? JSON.parse(rawLib) : [];
      const parsedScopedLikes = rawScopedLikes ? JSON.parse(rawScopedLikes) : [];
      const parsedScopedIds = rawScopedLikeIds ? JSON.parse(rawScopedLikeIds) : [];

      const updateObj: Partial<AudioState> = {};
      if (Array.isArray(parsedLib)) {
        updateObj.savedLibraryTracks = parsedLib;
        updateObj.savedLibraryTrackIds = parsedLib.map((t: any) => t?.videoId).filter(Boolean);
      }
      if (Array.isArray(parsedScopedLikes)) {
        updateObj.guestLikedTracks = parsedScopedLikes;
      }
      if (Array.isArray(parsedScopedIds) && get().likedTrackIds.length === 0) {
        updateObj.likedTrackIds = parsedScopedIds;
      }
      set(updateObj);
    } catch (e) {
      console.warn('[AudioStore] Load saved library tracks error:', e);
    }
  },

  isMiniPlayerSuppressed: false,
  setMiniPlayerSuppressed: (suppressed: boolean) => set({ isMiniPlayerSuppressed: suppressed }),

  loadHistory: async () => {
    if (historyLoadPromise) return historyLoadPromise;
    historyLoadPromise = (async () => {
      try {
        const raw = await AsyncStorage.getItem('@nouble_music_history');
        const updates: Partial<AudioState> = { historyLoaded: true };
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) {
            updates.history = parsed;
          }
        }
        set(updates);
      } catch (e) {
        set({ historyLoaded: true });
        if (__DEV__) console.warn('[AudioStore] Load history error:', e);
      }
    })();
    return historyLoadPromise;
  },

  hydrateStartupStorage: async (userId) => {
    await get().loadHistory();
    const targetUid = userId !== undefined ? userId : get().activeUserId;
    try {
      const sessionRaw = await AsyncStorage.getItem(getScopedSessionKey(targetUid));
      if (sessionRaw) {
        const parsedSession = JSON.parse(sessionRaw) as LastListeningSession;
        if (parsedSession && (parsedSession.currentTrack?.videoId || parsedSession.queue?.length)) {
          if (get().activeUserId === targetUid) {
            set({ lastListeningSession: parsedSession });
          }
        }
      }
    } catch {
      // Non-fatal
    }
  },

  syncDashboardQueuePreservingPlayback: (nextQueue) => {
    const state = get();
    if (state.currentContextName !== 'Dashboard' || !Array.isArray(nextQueue) || nextQueue.length === 0) {
      return;
    }
    const activeId = state.currentTrack?.videoId;
    const calibratedIdx = activeId
      ? nextQueue.findIndex((t) => t.videoId === activeId)
      : state.currentIndex;

    const currentIds = state.queue.map((t) => t.videoId).join(',');
    const nextIds = nextQueue.map((t) => t.videoId).join(',');
    if (currentIds === nextIds && (calibratedIdx < 0 || calibratedIdx === state.currentIndex)) {
      return;
    }

    set({
      queue: nextQueue,
      currentQueue: nextQueue,
      ...(calibratedIdx >= 0 ? { currentIndex: calibratedIdx } : {}),
    });

    persistLastListeningSession(
      state.activeUserId,
      state.currentTrack,
      nextQueue,
      calibratedIdx >= 0 ? calibratedIdx : state.currentIndex,
      state.currentContextName
    );
  },

  clearHistory: () => {
    set({ history: [] });
    AsyncStorage.removeItem('@nouble_music_history').catch(() => {});
  },

  getUserTopVibe: () => {
    const { history, activeUserId, guestLikedTracks } = get();
    if (!history || history.length === 0) {
      if (activeUserId) {
        const yt = getCachedYouTubeTasteProfileSync(activeUserId);
        if (yt && yt.seedQueries.length > 0) {
          return {
            vibeName: yt.topArtists[0] ? `${yt.topArtists[0]} Mix` : 'YouTube Mix',
            query: yt.seedQueries[0],
          };
        }
      }
      if (guestLikedTracks && guestLikedTracks.length > 0) {
        const lead = guestLikedTracks[0];
        const cleanArt = cleanArtistForLockScreen(lead.artist || '');
        if (cleanArt) {
          return {
            vibeName: `${cleanArt} Mix`,
            query: `${cleanArt} Official Music`,
          };
        }
      }
      return { vibeName: 'Top Hits', query: 'Official Top Trending Music 2026' };
    }
    const counts: Record<string, number> = {
      'Rai': 0,
      'Rap DZ': 0,
      'Workout Phonk': 0,
      'Cardio Running': 0,
      'Chill Stride': 0,
    };

    const raiTerms = ['rai', 'khaled', 'djalil', 'palermo', 'bilal', 'soolking', 'mami', 'hasni', 'cheb'];
    const rapDzTerms = ['rap', 'didine', 'canon', 'flenn', 'zako', 'morad', 'phobia', 'isaac'];
    const phonkTerms = ['phonk', 'gym', 'bass', 'brazilian', 'drift', 'sigma'];
    const cardioTerms = ['cardio', '160 bpm', 'running', 'run', 'energy', 'stride', 'beat'];
    const chillTerms = ['chill', 'lofi', 'walk', 'relax', 'zen', 'calm', 'piano'];

    for (const tr of history.slice(0, 20)) {
      const text = `${tr.title || ''} ${tr.artist || ''}`.toLowerCase();
      if (raiTerms.some(k => text.includes(k))) counts['Rai'] += 3;
      if (rapDzTerms.some(k => text.includes(k))) counts['Rap DZ'] += 3;
      if (phonkTerms.some(k => text.includes(k))) counts['Workout Phonk'] += 3;
      if (cardioTerms.some(k => text.includes(k))) counts['Cardio Running'] += 3;
      if (chillTerms.some(k => text.includes(k))) counts['Chill Stride'] += 3;
    }

    let topVibe = '';
    let maxCount = 0;
    for (const [key, count] of Object.entries(counts)) {
      if (count > maxCount) {
        maxCount = count;
        topVibe = key;
      }
    }

    if (maxCount === 0 || !topVibe) {
      if (activeUserId) {
        const yt = getCachedYouTubeTasteProfileSync(activeUserId);
        if (yt && yt.seedQueries.length > 0) {
          return {
            vibeName: yt.topArtists[0] ? `${yt.topArtists[0]} Mix` : 'YouTube Mix',
            query: yt.seedQueries[0],
          };
        }
      }
      const leadArt = cleanArtistForLockScreen(history[0]?.artist || '');
      if (leadArt && !/^(artist|unknown)$/i.test(leadArt)) {
        return { vibeName: `${leadArt} Mix`, query: `${leadArt} Official Music` };
      }
      return { vibeName: 'Top Hits', query: 'Official Top Trending Music 2026' };
    }

    const queries: Record<string, string> = {
      'Rai': 'Algerian Rai Best Hits Mix',
      'Rap DZ': 'Rap Algerien DZ Top Hits',
      'Workout Phonk': 'Workout Phonk Gym Aggressive Beats',
      'Cardio Running': '160 BPM Running Cadence Beats',
      'Chill Stride': 'Chill Walking Lofi Beats',
    };

    return { vibeName: topVibe, query: queries[topVibe] || 'Official Top Trending Music 2026' };
  },

  setAudioQuality: (quality) => {
    set({ preferredQuality: quality });
    const ytQuality = quality === 'hd320' ? 'hd1080' : quality === 'standard' ? 'medium' : 'small';
    set({
      audioEngineAction: {
        type: 'quality',
        quality: ytQuality,
        id: Date.now(),
      }
    });
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  },

  setPlayerModalVisible: (visible) => set({ isPlayerModalVisible: visible }),
  setActiveUserId: async (userId) => {
    const prevUserId = get().activeUserId;
    set({ activeUserId: userId });
    musicDnaService.setUserId(userId);

    if (prevUserId === userId && userId !== null) {
      return;
    }

    try {
      const [idsRaw, tracksRaw, artistsRaw, sessionRaw] = await Promise.all([
        AsyncStorage.getItem(getScopedLikedIdsKey(userId)),
        AsyncStorage.getItem(getScopedLikedTracksKey(userId)),
        AsyncStorage.getItem(getScopedFollowedArtistsKey(userId)),
        AsyncStorage.getItem(getScopedSessionKey(userId)),
      ]);

      const scopedIds: string[] = idsRaw ? JSON.parse(idsRaw) : [];
      const scopedTracks: Track[] = tracksRaw ? JSON.parse(tracksRaw) : [];
      const scopedArtists: { id: string; name: string; avatar: string }[] = artistsRaw
        ? JSON.parse(artistsRaw)
        : [];
      const scopedSession: LastListeningSession | null = sessionRaw
        ? JSON.parse(sessionRaw)
        : null;

      const dedupIds = Array.from(
        new Set([
          ...(Array.isArray(scopedIds) ? scopedIds : []),
          ...(Array.isArray(scopedTracks) ? scopedTracks.map((t) => t?.videoId).filter(Boolean) : []),
        ])
      );

      set({
        likedTrackIds: dedupIds,
        guestLikedTracks: Array.isArray(scopedTracks) ? scopedTracks : [],
        followedArtists: Array.isArray(scopedArtists) ? scopedArtists : [],
        followedArtistIds: Array.isArray(scopedArtists)
          ? scopedArtists.map((a) => a?.id).filter(Boolean)
          : [],
        lastListeningSession:
          scopedSession && (scopedSession.currentTrack?.videoId || scopedSession.queue?.length)
            ? scopedSession
            : get().lastListeningSession,
      });
    } catch (e) {
      if (__DEV__) console.warn('[AudioStore] Scope switch error:', e);
    }
  },

  fetchInitialLikes: async (userId) => {
    try {
      const liked = await getFirebaseLikedSongs(userId);
      if (get().activeUserId && get().activeUserId !== userId) {
        return;
      }

      const [scopedIdsRaw, scopedTracksRaw] = await Promise.all([
        AsyncStorage.getItem(getScopedLikedIdsKey(userId)),
        AsyncStorage.getItem(getScopedLikedTracksKey(userId)),
      ]);
      const storedIds: string[] = scopedIdsRaw ? JSON.parse(scopedIdsRaw) : [];
      const storedTracks: Track[] = scopedTracksRaw ? JSON.parse(scopedTracksRaw) : [];

      const { likedTrackIds, guestLikedTracks } = get();
      const mergedIds = Array.from(
        new Set([
          ...liked.map((d) => d.videoId),
          ...likedTrackIds,
          ...(Array.isArray(storedIds) ? storedIds : []),
        ].filter(Boolean))
      );
      const mapByVid = new Map<string, Track>();
      for (const tr of [
        ...liked,
        ...guestLikedTracks,
        ...(Array.isArray(storedTracks) ? storedTracks : []),
      ]) {
        if (tr?.videoId && !mapByVid.has(tr.videoId)) {
          mapByVid.set(tr.videoId, tr);
        }
      }
      const mergedTracks = Array.from(mapByVid.values());
      set({ likedTrackIds: mergedIds, guestLikedTracks: mergedTracks });
      AsyncStorage.setItem(getScopedLikedIdsKey(userId), JSON.stringify(mergedIds)).catch(() => { });
      AsyncStorage.setItem(getScopedLikedTracksKey(userId), JSON.stringify(mergedTracks)).catch(() => { });
    } catch (e) {
      console.warn('[AudioStore] Fetch likes error:', e);
    }
  },

  ingestExternalLikedTracks: async (tracks, expectedUserId) => {
    if (!Array.isArray(tracks) || tracks.length === 0) return;
    const uid = expectedUserId ?? get().activeUserId;
    if (!uid) return;
    if (get().activeUserId && get().activeUserId !== uid) return;

    const { likedTrackIds, guestLikedTracks } = get();
    const mapByVid = new Map<string, Track>();
    for (const tr of [...tracks, ...guestLikedTracks]) {
      if (tr?.videoId && !mapByVid.has(tr.videoId)) {
        mapByVid.set(tr.videoId, tr);
      }
    }
    const mergedTracks = Array.from(mapByVid.values()).slice(0, 350);
    const mergedIds = Array.from(
      new Set([...tracks.map((t) => t.videoId), ...likedTrackIds].filter(Boolean))
    );

    set({ likedTrackIds: mergedIds, guestLikedTracks: mergedTracks });
    AsyncStorage.setItem(getScopedLikedIdsKey(uid), JSON.stringify(mergedIds)).catch(() => {});
    AsyncStorage.setItem(getScopedLikedTracksKey(uid), JSON.stringify(mergedTracks)).catch(() => {});
  },

  playTrack: async (track, queueOrUserId, indexOrInitialPos = 0, contextQueueOrContextName, contextName) => {
    if (!track) return;
    const state = get();

    // ── Parse Overloaded Arguments ──
    let targetQueue: Track[] = [];
    let targetIndex = -1;
    let resolvedContextName: string | null = null;
    let finalUserId: string | null = state.activeUserId;
    let initialPosition = 0;

    if (Array.isArray(queueOrUserId)) {
      // Signature A: playTrack(track, queue, index, contextName)
      targetQueue = queueOrUserId;
      targetIndex = typeof indexOrInitialPos === 'number' ? indexOrInitialPos : -1;
      resolvedContextName = typeof contextQueueOrContextName === 'string' ? contextQueueOrContextName : (contextName || null);
    } else {
      // Signature B: playTrack(track, userId, initialPosition, contextQueue, contextName)
      finalUserId = (queueOrUserId as string | null) || state.activeUserId;
      initialPosition = typeof indexOrInitialPos === 'number' ? indexOrInitialPos : 0;
      if (Array.isArray(contextQueueOrContextName)) {
        targetQueue = contextQueueOrContextName;
      }
      resolvedContextName = contextName || (typeof contextQueueOrContextName === 'string' ? contextQueueOrContextName : null);
    }

    // ── 0. Smart Idempotent Play Guard ──
    // Resume instantly if the same paused song is tapped from any tab/list, or skip redundant reload while actively playing
    const isSameTrack = Boolean(
      state.currentTrack &&
      ((track.videoId && state.currentTrack.videoId === track.videoId) ||
        ((track as any).id && (state.currentTrack as any).id === (track as any).id))
    );

    const canReuseSameTrack = useNetworkStore.getState().isOnline || state.isOfflinePlayback;
    const isEffectivelyStarted = usePlaybackProgressStore.getState().positionMillis > 1200 || state.activeEngine === 'native';
    if (isSameTrack && canReuseSameTrack) {
      if (!state.isPlaying && isEffectivelyStarted) {
        if (targetQueue.length > 0 && targetQueue !== state.queue) {
          const foundIdx = (targetIndex >= 0 && targetIndex < targetQueue.length)
            ? targetIndex
            : targetQueue.findIndex(t => t.videoId === track.videoId);
          set({
            queue: targetQueue,
            currentQueue: targetQueue,
            currentIndex: foundIdx >= 0 ? foundIdx : 0,
            currentContextName: resolvedContextName,
            queueContextName: resolvedContextName,
          });
        }
        await get().resumeTrack();
        return;
      }
      if (state.isPlaying && (!targetQueue.length || targetQueue === state.queue) && isEffectivelyStarted) {
        return;
      }
      // If activeEngine === 'youtube' stalled at <= 1.2s, fall through to cleanly re-load stream
    }

    // ── 1. Atomic Request Token (Supersedes all prior in-flight starts cleanly) ──
    const newRequestId = state.playRequestId + 1;
    set({ playRequestId: newRequestId });
    lastUserToggleTimestamp = Date.now();
    fallbackInProgressVideoId = null;
    lastNativeErrorRecoveryKey = null;

    try {
      let streamUrl: string | undefined = track.audioUrl;
      const finalTitle = track.title || 'Unknown Title';
      const finalArtist = track.artist || 'Unknown Artist';
      let finalArtwork = track.thumbnail;
      let totalDurationSec = track.duration ? Math.floor(track.duration / 1000) : 180;
      let isOffline = false;
      const hasValidYtId = Boolean(track.videoId && !track.videoId.startsWith('http') && track.videoId.length >= 5);
      const isVideoMode = get().playerMediaMode === 'video';
      const hasTrackPlayer = Boolean(NativeModules.TrackPlayerModule);

      // ── Step A: Check Local Offline Storage (0ms In-Memory Hit -> Rust SQLite Fallback) ──
      let localTrackRecord = downloadService.getLocalTrackFastSync(track.videoId);
      let hasOfflineCandidate = Boolean(
        (streamUrl && streamUrl.startsWith('file://')) ||
        (track.videoUrl && track.videoUrl.startsWith('file://'))
      );
      try {
        if (!localTrackRecord && track.videoId) {
          localTrackRecord = await downloadService.getLocalTrack(track.videoId);
        }
        if (get().playRequestId !== newRequestId) return;
        if (localTrackRecord) {
          const resolvedMode = resolveDownloadedMediaMode(localTrackRecord);
          // For Video Only tracks, play local video mp4 directly & switch UI stage to video if offline or opened from Downloads
          if (resolvedMode === 'video' && localTrackRecord.videoLocalUri) {
            streamUrl = localTrackRecord.videoLocalUri;
            isOffline = true;
            hasOfflineCandidate = true;
            if (!isVideoMode && (!useNetworkStore.getState().isOnline || resolvedContextName === 'Downloads' || resolvedContextName === 'OfflineDownloads')) {
              get().setPlayerMediaMode('video');
            }
          } else if (resolvedMode === 'full') {
            streamUrl =
              !hasTrackPlayer && isVideoMode && localTrackRecord.videoLocalUri
                ? localTrackRecord.videoLocalUri
                : localTrackRecord.audioLocalUri;
            isOffline = true;
            hasOfflineCandidate = true;
          } else if (localTrackRecord.audioLocalUri) {
            streamUrl = localTrackRecord.audioLocalUri;
            isOffline = true;
            hasOfflineCandidate = true;
          }
          if (localTrackRecord.artworkLocalUri) {
            finalArtwork = localTrackRecord.artworkLocalUri;
          }
          if (localTrackRecord.duration && localTrackRecord.duration > 1000) {
            totalDurationSec = Math.floor(localTrackRecord.duration / 1000);
          }
        }
      } catch (localErr) {
        console.warn('[AudioStore] Local track check non-fatal error:', localErr);
      }

      // Block non-downloaded tracks cleanly BEFORE touching the active queue when offline
      const isOnlineNow = useNetworkStore.getState().isOnline;
      if (!isOnlineNow && !hasOfflineCandidate) {
        set({ isLoading: false, loadingTrackId: null });
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
        ToastManager.show({
          title: 'أنت في وضع الأوفلاين',
          subtitle: 'يمكن تشغيل المقاطع المحمّلة فقط بدون إنترنت',
          icon: 'cloud-offline-outline',
          duration: 2800,
        });
        return;
      }

      // ── Context Queue & Index Calibration ──
      let calibratedQueue = state.queue;
      let calibratedIndex = state.currentIndex;

      if (targetQueue.length > 0) {
        const foundIdx = (targetIndex >= 0 && targetIndex < targetQueue.length)
          ? targetIndex
          : targetQueue.findIndex(t => t.videoId === track.videoId);
        calibratedIndex = foundIdx >= 0 ? foundIdx : 0;
        calibratedQueue = targetQueue;
        set({
          queue: targetQueue,
          currentQueue: targetQueue,
          currentIndex: calibratedIndex,
          currentContextName: resolvedContextName,
          queueContextName: resolvedContextName,
        });
      } else {
        const existingIdx = state.queue.findIndex(t => t.videoId === track.videoId);
        if (existingIdx >= 0) {
          calibratedIndex = existingIdx;
          set({ currentIndex: existingIdx });
        } else {
          calibratedQueue = [track];
          calibratedIndex = 0;
          set({
            queue: [track],
            currentQueue: [track],
            currentIndex: 0,
            currentContextName: resolvedContextName || 'single',
            queueContextName: resolvedContextName || 'single',
          });
        }
      }

      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);

      // ── Fast Direct-to-Native Resolution (Zero WKWebView, Zero Exit/Re-Entry Cut) ──
      // If cover/audio mode on iOS native build: check cached stream probe (0ms) or give a short 650ms
      // budget to register the Rust localhost proxy before falling back to WKWebView.
      const canUseDirectRustProxy =
        !streamUrl &&
        hasValidYtId &&
        !isVideoMode &&
        Platform.OS === 'ios' &&
        hasTrackPlayer &&
        isNativeMediaEngineAvailable();

      if (canUseDirectRustProxy) {
        const cachedProbe = downloadService.getCachedAudioProbe(track.videoId);
        if (cachedProbe) {
          const proxyUrl = await downloadService.registerOnlineAudioProxy(track, cachedProbe).catch(() => null);
          if (get().playRequestId !== newRequestId) return;
          if (proxyUrl) {
            streamUrl = proxyUrl;
          }
        }
      }

      // Optimistically render MiniPlayer & FullPlayer
      const optimisticTrack: Track = {
        ...track,
        title: finalTitle,
        artist: finalArtist,
        thumbnail: finalArtwork,
        duration: totalDurationSec * 1000,
      };

      // Pre-warm the active track's vivid cover palette on frame 0 so opening Full Player
      // or skipping tracks hits the O(1) memory cache instantaneously with zero visual delay.
      if (finalArtwork) {
        prewarmCoverPalette(finalArtwork, {
          videoId: track.videoId,
          title: finalTitle,
          artist: finalArtist,
        });
      }

      if (canUseDirectRustProxy && !streamUrl) {
        usePlaybackProgressStore.getState().setProgress(initialPosition * 1000, totalDurationSec * 1000);
        set({
          playRequestId: newRequestId,
          currentTrack: optimisticTrack,
          isPlaying: true,
          isUserPauseAction: false,
          isLoading: true,
          loadingTrackId: track.videoId,
          isOfflinePlayback: false,
          isSwitchingToFallback: false,
        });

        const proxyUrl = await Promise.race<string | null>([
          downloadService
            .probeAudioStream(optimisticTrack, 'auto')
            .then((probe) => downloadService.registerOnlineAudioProxy(optimisticTrack, probe))
            .catch(() => null),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 650)),
        ]);
        if (get().playRequestId !== newRequestId) return;
        if (proxyUrl) {
          streamUrl = proxyUrl;
        }
      }

      // If valid YouTube track still needs WKWebView (video mode or slow probe >650ms), start WebKit now
      if (!streamUrl && hasValidYtId) {
        await prepareNativeEngineForYouTube();
        if (get().playRequestId !== newRequestId) return;
        nativeAudioService.stop().catch(() => { });
        if (get().backgroundAudioEnabled) {
          startSilentBackgroundKeepAlive().catch(() => { });
        } else {
          pauseSilentBackgroundKeepAlive();
        }
        const bridge = getActivePlayerBridge();
        if (bridge?.loadVideo) {
          bridge.loadVideo(track.videoId, initialPosition, true, {
            videoId: track.videoId,
            title: finalTitle,
            artist: cleanArtistForLockScreen(finalArtist),
            artworkUrl: getUniversalStudioArtwork(finalArtwork, finalTitle, finalArtist, track.videoId),
            durationSec: totalDurationSec,
          });
        }
        usePlaybackProgressStore.getState().setProgress(initialPosition * 1000, totalDurationSec * 1000);
        set({
          playRequestId: newRequestId,
          currentTrack: optimisticTrack,
          isPlaying: true,
          isUserPauseAction: false,
          isLoading: true,
          loadingTrackId: track.videoId,
          isOfflinePlayback: false,
          activeEngine: 'youtube',
          isSwitchingToFallback: false,
          audioEngineAction: bridge?.loadVideo
            ? null
            : {
                type: 'play',
                videoId: track.videoId,
                url: undefined,
                position: initialPosition,
                isOfflinePlayback: false,
                id: Date.now(),
              },
        });
      } else {
        // Offline / Direct Native / Rust Localhost Proxy dispatch
        pauseSilentBackgroundKeepAlive();
        usePlaybackProgressStore.getState().setProgress(initialPosition * 1000, totalDurationSec * 1000);
        set({
          playRequestId: newRequestId,
          currentTrack: optimisticTrack,
          isPlaying: true,
          isUserPauseAction: false,
          isLoading: true,
          loadingTrackId: track.videoId,
          isOfflinePlayback: isOffline || hasOfflineCandidate,
          activeEngine: 'native',
          isSwitchingToFallback: false,
        });
      }

      // ── Step B: Direct Non-YouTube HTTP URL Fallback ──
      if (!streamUrl && !hasValidYtId) {
        const matchingCurated = CURATED_TRACKS.find(t =>
          t.videoId === track.videoId ||
          t.title.toLowerCase() === track.title?.toLowerCase()
        );
        streamUrl = matchingCurated?.audioUrl || CURATED_TRACKS[0].audioUrl;
        if (!track.duration && matchingCurated?.duration) {
          totalDurationSec = Math.floor(matchingCurated.duration / 1000);
        }
      }

      const finalTrack: Track = {
        ...track,
        title: finalTitle,
        artist: finalArtist,
        thumbnail: finalArtwork,
        duration: totalDurationSec * 1000,
        audioUrl: localTrackRecord?.audioLocalUri || streamUrl,
        videoUrl: localTrackRecord?.videoLocalUri || track.videoUrl,
        offlineMode: localTrackRecord ? resolveDownloadedMediaMode(localTrackRecord) : track.offlineMode,
        waveformPeaks: localTrackRecord?.waveformPeaks ?? track.waveformPeaks,
        replayGainDb: localTrackRecord?.replayGainDb ?? track.replayGainDb,
      };

      const rawLockArtwork = getUniversalStudioArtwork(finalTrack.thumbnail, finalTrack.title, finalTrack.artist, finalTrack.videoId) || undefined;

      // ── Step C: Play Offline File or Explicit Non-YouTube HTTP URL directly on Native Engine ──
      const hasLocalMediaUri = Boolean(streamUrl?.startsWith('file://') || finalTrack.videoUrl?.startsWith('file://'));
      if ((isOffline && streamUrl) || (!hasValidYtId && streamUrl) || hasLocalMediaUri) {
        pauseSilentBackgroundKeepAlive();
        usePlaybackProgressStore.getState().setProgress(initialPosition * 1000, totalDurationSec * 1000);
        set({
          playRequestId: newRequestId,
          currentTrack: finalTrack,
          isPlaying: true,
          isUserPauseAction: false,
          isLoading: true,
          loadingTrackId: finalTrack.videoId,
          isOfflinePlayback: isOffline || hasLocalMediaUri,
          activeEngine: 'native',
          isSwitchingToFallback: false,
          audioEngineAction: { type: 'stop', id: Date.now() },
        });

        await startNativeEnginePlayback(finalTrack, streamUrl!, initialPosition, rawLockArtwork, totalDurationSec);
        if (get().playRequestId !== newRequestId) return;
        set({ isLoading: false, loadingTrackId: null });
      } else if (hasValidYtId) {
        // ── Step D: Online YouTube Track — Always Play Cleanly in WKWebView (Zero 403) ──
        if (get().playRequestId !== newRequestId) return;
        nativeAudioService.stop().catch(() => { });

        if (get().backgroundAudioEnabled) {
          startSilentBackgroundKeepAlive().catch(() => { });
        } else {
          pauseSilentBackgroundKeepAlive();
        }

        // Only dispatch if optimistic branch hadn't already loaded YouTube for this exact track
        if (get().activeEngine !== 'youtube' || get().currentTrack?.videoId !== finalTrack.videoId) {
          await prepareNativeEngineForYouTube();
          if (get().playRequestId !== newRequestId) return;
          const bridge = getActivePlayerBridge();
          if (bridge?.loadVideo) {
            bridge.loadVideo(track.videoId, initialPosition, true, {
              videoId: track.videoId,
              title: finalTitle,
              artist: cleanArtistForLockScreen(finalArtist),
              artworkUrl: getUniversalStudioArtwork(finalArtwork, finalTitle, finalArtist, track.videoId),
              durationSec: totalDurationSec,
            });
          }
          usePlaybackProgressStore.getState().setProgress(initialPosition * 1000, totalDurationSec * 1000);
          set({
            playRequestId: newRequestId,
            currentTrack: finalTrack,
            isPlaying: true,
            isUserPauseAction: false,
            isLoading: true,
            loadingTrackId: track.videoId,
            isOfflinePlayback: false,
            activeEngine: 'youtube',
            isSwitchingToFallback: false,
            audioEngineAction: bridge?.loadVideo
              ? null
              : {
                  type: 'play',
                  videoId: track.videoId,
                  url: undefined,
                  position: initialPosition,
                  isOfflinePlayback: false,
                  id: Date.now(),
                },
          });
        }
        // In Cover/Audio mode on iOS native builds, if probe wasn't ready in 650ms, complete upgrade seamlessly.
        // In Video mode, pre-warm the audio probe in background so swiping Home hands off instantly with 0ms delay.
        if (get().playerMediaMode === 'cover') {
          scheduleRustProxyNativeUpgrade(finalTrack, newRequestId);
        } else if (Platform.OS === 'ios' && hasTrackPlayer && isNativeMediaEngineAvailable()) {
          downloadService.prewarmOnlineTrackForNativeProxy(finalTrack).catch(() => {});
        }
      }

      // ── Step E: Background Persistence, Pre-Fetch Next Track & Crisp Square Studio Artwork ──
      try {
        const currentHistory = get().history;
        const updatedHistory = [finalTrack, ...currentHistory.filter(t => t.videoId !== finalTrack.videoId)].slice(0, 30);
        set({ history: updatedHistory });
        AsyncStorage.setItem('@nouble_music_history', JSON.stringify(updatedHistory)).catch(() => { });
        persistLastListeningSession(
          finalUserId,
          finalTrack,
          calibratedQueue,
          calibratedIndex,
          resolvedContextName
        );
        musicDnaService.recordListeningSignal(finalTrack, 'play').catch(() => { });
        prefetchUpcomingQueueTrack(calibratedQueue, calibratedIndex, get().preferredQuality, newRequestId);

        configureAudioSession(get().backgroundAudioEnabled, true, get().activeEngine);
        updateNowPlayingLockScreen(finalTrack, initialPosition * 1000, totalDurationSec * 1000, true);

        // Preserve the exact cover shown in lists/search so list cover === MiniPlayer === FullPlayer.
        // Only look up missing cover art if track has no thumbnail at all (guarded by playRequestId).
        if (!finalTrack.thumbnail) {
          fetchStudioAlbumArtAsync(finalTrack.artist, finalTrack.title, finalTrack.videoId)
            .then((studioArt) => {
              if (!studioArt || get().playRequestId !== newRequestId) return;
              const current = get().currentTrack;
              if (current && current.videoId === finalTrack.videoId && !current.thumbnail) {
                const upgradedTrack: Track = { ...current, thumbnail: studioArt };
                set({ currentTrack: upgradedTrack });
                const { positionMillis: curPos, durationMillis: curDur } = usePlaybackProgressStore.getState();
                updateNowPlayingLockScreen(upgradedTrack, curPos, curDur, true);
              }
            })
            .catch(() => { });
        } else {
          resolveLockScreenSquareArtworkAsync(finalTrack.thumbnail, finalTrack.title, finalTrack.artist, finalTrack.videoId)
            .then((sqArt) => {
              if (get().playRequestId !== newRequestId) return;
              if (sqArt && NativeModules.TrackPlayerModule && get().activeEngine === 'native') {
                const durSecMeta = Math.floor(usePlaybackProgressStore.getState().durationMillis / 1000);
                TrackPlayer.updateMetadataForTrack(0, {
                  title: finalTrack.title,
                  artist: finalTrack.artist,
                  artwork: sqArt,
                  duration: durSecMeta,
                }).catch(() => { });
                TrackPlayer.updateNowPlayingMetadata({
                  title: finalTrack.title,
                  artist: finalTrack.artist,
                  artwork: sqArt,
                  duration: durSecMeta,
                }).catch(() => { });
              }
            })
            .catch(() => { });
        }
      } catch (error: any) {
        console.warn('[AudioStore] Background Play Metadata Error:', error);
      }
    } catch (err) {
      console.warn('[AudioStore] Audio playback safely caught error:', err);
      set({ isLoading: false, loadingTrackId: null });
    } finally {
      isAudioLoadingMutex = false;
    }
  },

  playAlbumContext: async (tracks, startIndex, contextName) => {
    set({
      queue: tracks,
      currentQueue: tracks,
      currentIndex: startIndex,
      currentContextName: contextName,
      queueContextName: contextName,
      isShuffle: false,
      shuffledIndices: []
    });
    await get().playTrack(tracks[startIndex], tracks, startIndex, contextName);
  },

  playAlbum: async (tracks: Track[], startIndex = 0) => {
    await get().playAlbumContext(tracks, startIndex, 'Album');
  },

  playDownloadedQueue: async (startIndex = 0) => {
    try {
      const downloaded = await downloadService.getDownloadedTracks();
      if (downloaded.length === 0) return;

      const trackQueue: Track[] = downloaded.map(downloadedTrackToQueueTrack);

      const safeIdx = Math.max(0, Math.min(startIndex, trackQueue.length - 1));
      set({ isOfflinePlayback: true });
      await get().playAlbumContext(trackQueue, safeIdx, 'Downloads');
    } catch (e) {
      console.warn('[AudioStore] Error playing downloaded queue:', e);
    }
  },

  nextTrack: async () => {
    const now = Date.now();
    // ── 300ms Command Throttling Guard ──
    if (now - lastNavTimestamp < NAV_THROTTLE_MS) return;
    lastNavTimestamp = now;
    lastUserToggleTimestamp = now;

    const { queue, currentIndex, isShuffle, shuffledIndices, repeatMode, currentTrack, currentContextName } = get();
    const { positionMillis, durationMillis } = usePlaybackProgressStore.getState();
    if (queue.length === 0) return;

    // Record skip signal for Music DNA if skipped early (< 25s)
    if (currentTrack && positionMillis < 25000 && (durationMillis || 0) > 45000) {
      musicDnaService.recordListeningSignal(currentTrack, 'skip').catch(() => { });
    }

    // 1. Repeat ONE mode: replay current track from beginning
    if (repeatMode === 'one' && currentTrack) {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      await get().seekTo(0);
      get().resumeTrack();
      return;
    }

    let nextIdx = -1;

    // 2. Shuffle mode
    if (isShuffle && shuffledIndices.length > 0) {
      const currentPosInShuffle = shuffledIndices.indexOf(currentIndex);
      if (currentPosInShuffle !== -1 && currentPosInShuffle < shuffledIndices.length - 1) {
        nextIdx = shuffledIndices[currentPosInShuffle + 1];
      } else {
        // End of shuffled list reached
        if (repeatMode === 'all') {
          nextIdx = shuffledIndices[0]; // Loop back to start
        } else {
          // Repeat OFF: try extending context radio
          const extended = await extendQueueWithContextRadio(get, set);
          const freshQueue = get().queue;
          if (extended && freshQueue.length > queue.length) {
            nextIdx = queue.length;
          } else {
            Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
            get().pauseTrack();
            await get().seekTo(0);
            return;
          }
        }
      }
    } else {
      // 3. Normal Sequential mode
      if (currentIndex < queue.length - 1 && currentIndex >= 0) {
        nextIdx = currentIndex + 1;
        // 🚀 Proactive YouTube Music Endless Radio: prefetch next batch when 3 or fewer tracks remain
        if (currentIndex >= queue.length - 3) {
          extendQueueWithContextRadio(get, set).catch(() => { });
        }
      } else {
        // End of queue reached
        if (repeatMode === 'all') {
          nextIdx = 0; // Wrap around to start
        } else {
          // 🚀 Context-Aware Queue Auto-Continuation: Extend dynamically based on context (Artist/Liked/Home/Search)
          const extended = await extendQueueWithContextRadio(get, set);
          const freshQueue = get().queue;
          if (extended && freshQueue.length > currentIndex + 1) {
            nextIdx = currentIndex + 1;
          } else {
            // Repeat OFF & truly no more tracks: gracefully stop at end of queue
            Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
            get().pauseTrack();
            await get().seekTo(0);
            return;
          }
        }
      }
    }

    const activeQueue = get().queue;
    if (nextIdx >= 0 && nextIdx < activeQueue.length) {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      set({ currentIndex: nextIdx });
      await get().playTrack(activeQueue[nextIdx], activeQueue, nextIdx, currentContextName || undefined);
    }
  },

  prevTrack: async () => {
    const now = Date.now();
    // ── 250ms Command Throttling Guard ──
    if (now - lastNavTimestamp < 250) return;
    lastNavTimestamp = now;
    lastUserToggleTimestamp = now;

    const { queue, currentIndex, isShuffle, shuffledIndices, repeatMode, currentContextName } = get();
    const { positionMillis } = usePlaybackProgressStore.getState();
    if (queue.length === 0) return;

    // Spotify Standard: If played >3 seconds, restart current track from 0
    if (positionMillis > 3000) {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      await get().seekTo(0);
      return;
    }

    let prevIdx = -1;

    // 1. Shuffle mode
    if (isShuffle && shuffledIndices.length > 0) {
      const currentPosInShuffle = shuffledIndices.indexOf(currentIndex);
      if (currentPosInShuffle > 0) {
        prevIdx = shuffledIndices[currentPosInShuffle - 1];
      } else {
        // At first song of shuffle
        if (repeatMode === 'all') {
          prevIdx = shuffledIndices[shuffledIndices.length - 1];
        } else {
          // Repeat OFF: restart from 0
          Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
          await get().seekTo(0);
          return;
        }
      }
    } else {
      // 2. Normal Sequential mode
      if (currentIndex > 0) {
        prevIdx = currentIndex - 1;
      } else {
        // At index 0
        if (repeatMode === 'all') {
          prevIdx = queue.length - 1; // Wrap to end
        } else {
          // Repeat OFF: restart current song from 0
          Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
          await get().seekTo(0);
          return;
        }
      }
    }

    if (prevIdx >= 0 && prevIdx < queue.length) {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      set({ currentIndex: prevIdx });
      await get().playTrack(queue[prevIdx], queue, prevIdx, currentContextName || undefined);
    }
  },

  toggleShuffle: () => {
    const { isShuffle, queue } = get();
    if (!isShuffle) {
      const indices = Array.from({ length: queue.length }, (_, i) => i);
      for (let i = indices.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [indices[i], indices[j]] = [indices[j], indices[i]];
      }
      set({ isShuffle: true, shuffledIndices: indices });
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    } else {
      set({ isShuffle: false, shuffledIndices: [] });
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    }
  },

  toggleRepeat: () => {
    const { repeatMode } = get();
    let nextMode: RepeatMode = 'off';
    if (repeatMode === 'off') nextMode = 'all';
    else if (repeatMode === 'all') nextMode = 'one';
    else nextMode = 'off';

    set({ repeatMode: nextMode });
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  },

  toggleLike: async (track) => {
    if (!track?.videoId) return;
    const { activeUserId, likedTrackIds, guestLikedTracks } = get();
    const isLiked = likedTrackIds.includes(track.videoId);
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);

    const newLikedIds = isLiked
      ? likedTrackIds.filter((id) => id !== track.videoId)
      : [...likedTrackIds, track.videoId];
    const newGuestTracks = isLiked
      ? guestLikedTracks.filter((t) => t.videoId !== track.videoId)
      : [track, ...guestLikedTracks.filter((t) => t.videoId !== track.videoId)];

    set({ likedTrackIds: newLikedIds, guestLikedTracks: newGuestTracks });
    AsyncStorage.setItem(getScopedLikedIdsKey(activeUserId), JSON.stringify(newLikedIds)).catch(() => { });
    AsyncStorage.setItem(getScopedLikedTracksKey(activeUserId), JSON.stringify(newGuestTracks)).catch(() => { });

    musicDnaService.recordListeningSignal(track, isLiked ? 'unlike' : 'like').catch(() => { });

    if (!activeUserId) {
      return;
    }

    try {
      if (isLiked) {
        await removeFirebaseLikedSong(activeUserId, track.videoId);
      } else {
        await addFirebaseLikedSong(activeUserId, track);
      }
    } catch (e) {
      // Keep local Favorite persisted cleanly even when offline or transient network error occurs
      console.warn('[AudioStore] Like sync failed:', e);
    }
  },

  togglePlay: async () => {
    const { isPlaying, activeEngine } = get();
    if (activeEngine === 'youtube' && !isPlaying) {
      const snap = await getActivePlayerBridge()?.getSnapshot?.().catch(() => null);
      if (snap && (snap.ytState === 1 || snap.videoPaused === false)) {
        // If Control Center / Lock Screen resumed audio while JS was suspended, honor real playing state -> Pause
        set({ isPlaying: true, isUserPauseAction: false, isLoading: false, loadingTrackId: null });
        get().pauseTrack();
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
        return;
      }
    }
    if (isPlaying) {
      get().pauseTrack();
    } else {
      await get().resumeTrack();
    }
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  },

  pauseTrack: () => {
    lastUserToggleTimestamp = Date.now();
    const { activeEngine } = get();
    pauseSilentBackgroundKeepAlive();
    const bridge = getActivePlayerBridge();
    if (activeEngine === 'native') {
      if (NativeModules.TrackPlayerModule) {
        try {
          TrackPlayer.pause();
        } catch { }
      } else {
        nativeAudioService.pause().catch(() => { });
      }
    } else if (activeEngine === 'youtube') {
      bridge?.pause?.();
    }

    set({
      isPlaying: false,
      isUserPauseAction: true,
      isLoading: false,
      loadingTrackId: null,
      audioEngineAction: activeEngine === 'youtube' && !bridge ? { type: 'pause', id: Date.now() } : null,
    });
    flushListeningSecondsToFirebase();
    const state = get();
    const { positionMillis: pMs, durationMillis: dMs } = usePlaybackProgressStore.getState();
    updateNowPlayingLockScreen(state.currentTrack, pMs, dMs, true);
  },

  resumeTrack: async () => {
    lastUserToggleTimestamp = Date.now();
    const { activeEngine, currentTrack, backgroundAudioEnabled } = get();
    const { positionMillis } = usePlaybackProgressStore.getState();
    if (!currentTrack) return;

    const hasValidYtId = Boolean(currentTrack.videoId && !currentTrack.videoId.startsWith('http') && currentTrack.videoId.length >= 5);
    const bridge = getActivePlayerBridge();

    if (activeEngine === 'native') {
      if (NativeModules.TrackPlayerModule) {
        try {
          const activeIdx = await TrackPlayer.getActiveTrackIndex();
          if (activeIdx === null || activeIdx === undefined) {
            const posSec = Math.max(0, Math.floor(positionMillis / 1000));
            const local = currentTrack.videoId
              ? await downloadService.getLocalTrack(currentTrack.videoId).catch(() => null)
              : null;
            const urlToLoad = local?.audioLocalUri || local?.videoLocalUri || (!hasValidYtId ? currentTrack.audioUrl : undefined);
            if (urlToLoad) {
              const lockArt = getUniversalStudioArtwork(currentTrack.thumbnail, currentTrack.title, currentTrack.artist, currentTrack.videoId) || undefined;
              await startNativeEnginePlayback(currentTrack, urlToLoad, posSec, lockArt, Math.floor((currentTrack.duration || 180000) / 1000));
            } else if (hasValidYtId) {
              if (backgroundAudioEnabled) startSilentBackgroundKeepAlive().catch(() => { });
              bridge?.loadVideo?.(currentTrack.videoId, posSec, true);
              set({
                activeEngine: 'youtube',
                isOfflinePlayback: false,
                isPlaying: true,
                isUserPauseAction: false,
                isLoading: true,
                loadingTrackId: currentTrack.videoId,
                audioEngineAction: bridge?.loadVideo ? null : { type: 'play', videoId: currentTrack.videoId, position: posSec, id: Date.now() },
              });
              return;
            }
          } else {
            await TrackPlayer.setVolume(
              isNativeSystemAudioAvailable() ? 1.0 : get().appVolume
            );
            await TrackPlayer.play();
          }
        } catch {
          try {
            await TrackPlayer.play();
          } catch { }
        }
      } else {
        // Expo Go: if nativeAudioService lost its player (e.g. previous 403/stop), self-heal back to YoutubePlayer
        const hasLocalOfflineUri = Boolean(
          currentTrack.audioUrl?.startsWith('file://') || currentTrack.videoUrl?.startsWith('file://')
        );
        if (nativeAudioService && hasValidYtId && !hasLocalOfflineUri) {
          const posSec = Math.max(0, Math.floor(positionMillis / 1000));
          if (backgroundAudioEnabled) startSilentBackgroundKeepAlive().catch(() => { });
          bridge?.loadVideo?.(currentTrack.videoId, posSec, true);
          set({
            activeEngine: 'youtube',
            isOfflinePlayback: false,
            isPlaying: true,
            isUserPauseAction: false,
            isLoading: true,
            loadingTrackId: currentTrack.videoId,
            audioEngineAction: bridge?.loadVideo ? null : { type: 'play', videoId: currentTrack.videoId, position: posSec, id: Date.now() },
          });
          return;
        }
        nativeAudioService.resume().catch(() => { });
      }
    } else if (activeEngine === 'youtube') {
      if (backgroundAudioEnabled) {
        startSilentBackgroundKeepAlive().catch(() => { });
      }
      bridge?.play?.();
      // Recover cleanly ONLY if snapshot positively confirms the embed player is unstarted or on wrong video;
      // NEVER reload when getSnapshot() times out (`!snap`) in background, which would cut playback.
      if (hasValidYtId && bridge?.getSnapshot && bridge?.loadVideo) {
        bridge.getSnapshot().then((snap) => {
          if (!snap) return;
          const latest = get();
          if (latest.activeEngine !== 'youtube' || !latest.isPlaying || latest.isUserPauseAction || latest.currentTrack?.videoId !== currentTrack.videoId) {
            return;
          }
          if (!snap.isReady || snap.ytState === -1 || snap.ytState === -99 || (snap.videoId && snap.videoId !== currentTrack.videoId)) {
            const posSec = Math.max(0, Math.floor(usePlaybackProgressStore.getState().positionMillis / 1000));
            bridge.loadVideo?.(currentTrack.videoId, posSec, true, {
              videoId: currentTrack.videoId,
              title: currentTrack.title || 'A7 MUSIC',
              artist: cleanArtistForLockScreen(currentTrack.artist),
              artworkUrl: getUniversalStudioArtwork(currentTrack.thumbnail, currentTrack.title, currentTrack.artist, currentTrack.videoId),
              durationSec: currentTrack.duration ? Math.floor(currentTrack.duration / 1000) : undefined,
            });
          }
        }).catch(() => {});
      }
    }

    set({
      isPlaying: true,
      isUserPauseAction: false,
      audioEngineAction: activeEngine === 'youtube' && !bridge ? { type: 'resume', id: Date.now() } : null,
    });
    const state = get();
    const { positionMillis: pMs, durationMillis: dMs } = usePlaybackProgressStore.getState();
    updateNowPlayingLockScreen(state.currentTrack, pMs, dMs, true);
  },

  seekTo: async (position) => {
    lastUserToggleTimestamp = Date.now();
    const validPos = Math.max(0, position);
    const { activeEngine } = get();
    const bridge = getActivePlayerBridge();

    // Update positionMillis & bump seekVersion so OfflineVideoStage snaps immediately without polling
    usePlaybackProgressStore.getState().notifySeek(validPos);
    if (activeEngine === 'youtube' && !bridge?.seekTo) {
      set({
        audioEngineAction: { type: 'seek', position: validPos / 1000, id: Date.now() },
      });
    }

    if (activeEngine === 'native') {
      if (NativeModules.TrackPlayerModule) {
        try {
          await TrackPlayer.seekTo(validPos / 1000);
        } catch { }
      } else {
        nativeAudioService.seekTo(validPos).catch(() => { });
      }
    } else if (activeEngine === 'youtube') {
      bridge?.seekTo?.(validPos / 1000);
    }

    const state = get();
    updateNowPlayingLockScreen(state.currentTrack, validPos, usePlaybackProgressStore.getState().durationMillis, true);
  },

  updateProgress: (pos, dur) => {
    const state = get();
    if (state.isPlaying && state.activeUserId) {
      const currentSec = Math.floor(pos / 1000);
      if (currentSec > 0 && currentSec !== lastReportedPlaybackSec) {
        const delta = (lastReportedPlaybackSec > 0 && currentSec > lastReportedPlaybackSec && currentSec - lastReportedPlaybackSec <= 5)
          ? currentSec - lastReportedPlaybackSec
          : 1;
        lastReportedPlaybackSec = currentSec;
        trackListeningSecond(state.activeUserId, delta);
      }
    }

    // Synchronize Lock Screen & Control Center position (skipped in iOS background where OS ticks natively)
    if (Platform.OS !== 'ios' || AppState.currentState === 'active') {
      updateNowPlayingLockScreen(state.currentTrack, pos, dur);
    }

    usePlaybackProgressStore.getState().setProgress(pos, dur);
  },

  handleTrackEnded: async () => {
    const { positionMillis: currentPos, durationMillis: totalDuration } = usePlaybackProgressStore.getState();

    // Ignore ultra-early ad-end false positives (< 5s on tracks > 30s), but allow genuine track endings
    if (currentPos < 5000 && totalDuration > 30000) {
      console.log('[AudioStore] 🛡️ Ignored premature track-end (< 5s)...');
      return;
    }

    flushListeningSecondsToFirebase();
    const { repeatMode, currentTrack, activeEngine } = get();
    if (currentTrack) {
      musicDnaService.recordListeningSignal(currentTrack, 'complete').catch(() => { });
    }
    if (repeatMode === 'one' && currentTrack) {
      await get().seekTo(0);
      if (activeEngine === 'native') {
        await get().resumeTrack();
      } else {
        getActivePlayerBridge()?.play?.();
        set({
          audioEngineAction: {
            type: 'play',
            videoId: currentTrack.videoId,
            url: currentTrack.audioUrl,
            position: 0,
            id: Date.now(),
          },
          isPlaying: true,
          isUserPauseAction: false,
        });
      }
    } else {
      await get().nextTrack();
    }
  },

  upgradeTrackToNativeStream: async (streamUrl: string, startPositionSec: number, expectedVideoId?: string): Promise<boolean> => {
    const s = get();
    const targetTrack = s.currentTrack;
    if (!targetTrack || !targetTrack.videoId) return false;
    if (expectedVideoId && targetTrack.videoId !== expectedVideoId) return false;
    if (!s.isPlaying || s.isUserPauseAction) return false;

    const reqId = s.playRequestId;
    const lockArtwork = getUniversalStudioArtwork(targetTrack.thumbnail, targetTrack.title, targetTrack.artist, targetTrack.videoId) || undefined;
    const storeDur = usePlaybackProgressStore.getState().durationMillis;
    const durationSec = storeDur > 1000 ? Math.floor(storeDur / 1000) : Math.floor((targetTrack.duration || 180000) / 1000);

    try {
      await startNativeEnginePlayback(targetTrack, streamUrl, startPositionSec, lockArtwork, durationSec);
      const latest = get();
      if (latest.playRequestId !== reqId || latest.currentTrack?.videoId !== targetTrack.videoId) {
        return false;
      }
      getActivePlayerBridge()?.pause?.();
      set({
        activeEngine: 'native',
        isLoading: false,
        loadingTrackId: null,
        isSwitchingToFallback: false,
        audioEngineAction: { type: 'stop', id: Date.now() },
      });
      return true;
    } catch {
      return false;
    }
  },

  ensureBackgroundNativeHandoff: () => {
    const s = get();
    if (
      s.activeEngine === 'youtube' &&
      s.isPlaying &&
      !s.isUserPauseAction &&
      s.currentTrack?.videoId
    ) {
      scheduleRustProxyNativeUpgrade(s.currentTrack, s.playRequestId, 0, true);
    }
  },

  handlePlaybackFallback: async (fallbackVideoId?: string, startPositionSec: number = 0) => {
    const { currentTrack, isSwitchingToFallback, playRequestId } = get();
    const targetTrack = currentTrack;
    if (!targetTrack || !targetTrack.videoId) return;

    const currentVid = fallbackVideoId || targetTrack.videoId;
    if (currentVid !== targetTrack.videoId) return;

    if (isSwitchingToFallback || fallbackInProgressVideoId === currentVid) {
      return;
    }

    fallbackInProgressVideoId = currentVid;
    set({
      isSwitchingToFallback: true,
      isLoading: true,
      loadingTrackId: currentVid,
    });

    try {
      // Only probe non-403 sources (local downloads / Piped parallel / converter) on fatal YouTube embed restriction
      const local = await downloadService.getLocalTrack(currentVid).catch(() => null);
      let resolvedUrl = local?.audioLocalUri || null;
      if (!resolvedUrl) {
        const { streamUrl } = await downloadService.probeAudioStream(targetTrack);
        resolvedUrl = streamUrl;
      }

      if (get().playRequestId !== playRequestId || get().currentTrack?.videoId !== targetTrack.videoId) {
        return;
      }

      if (resolvedUrl) {
        getActivePlayerBridge()?.pause?.();
        pauseSilentBackgroundKeepAlive();
        const lockArtwork = getUniversalStudioArtwork(targetTrack.thumbnail, targetTrack.title, targetTrack.artist, currentVid) || undefined;
        const storeDur = usePlaybackProgressStore.getState().durationMillis;
        const durSec = storeDur > 1000 ? Math.floor(storeDur / 1000) : Math.floor((targetTrack.duration || 180000) / 1000);
        await startNativeEnginePlayback(targetTrack, resolvedUrl, startPositionSec, lockArtwork, durSec);

        if (get().playRequestId !== playRequestId) return;

        set({
          isPlaying: true,
          isLoading: false,
          loadingTrackId: null,
          isOfflinePlayback: resolvedUrl.startsWith('file://'),
          activeEngine: 'native',
          isSwitchingToFallback: false,
          audioEngineAction: { type: 'stop', id: Date.now() },
        });
        return;
      }
      throw new Error('No stream URL extracted');
    } catch (fallbackErr: any) {
      console.warn('[AudioStore] Embed fallback unavailable:', fallbackErr?.message);
      set({ isLoading: false, loadingTrackId: null, isSwitchingToFallback: false });
      ToastManager.show({
        title: 'تخطي مسار غير متاح',
        subtitle: 'جاري الانتقال للمسار التالي...',
        icon: 'alert-circle',
        duration: 1800,
      });
      get().nextTrack();
    } finally {
      if (fallbackInProgressVideoId === currentVid) {
        fallbackInProgressVideoId = null;
      }
    }
  },

  recoverFromNativeError: async () => {
    const state = get();
    const track = state.currentTrack;
    if (!track || state.activeEngine !== 'native') return;

    const recoveryKey = `${track.videoId || 't'}_${state.playRequestId}`;
    if (lastNativeErrorRecoveryKey === recoveryKey) {
      // Already attempted recovery on this request -> advance smoothly without freezing
      await state.nextTrack();
      return;
    }
    lastNativeErrorRecoveryKey = recoveryKey;

    const hasValidYtId = Boolean(track.videoId && !track.videoId.startsWith('http') && track.videoId.length >= 5);
    const isOnlineNow = useNetworkStore.getState().isOnline;
    if (hasValidYtId && isOnlineNow) {
      const posSec = Math.max(0, Math.floor(usePlaybackProgressStore.getState().positionMillis / 1000));
      if (state.backgroundAudioEnabled) {
        startSilentBackgroundKeepAlive().catch(() => { });
      }
      set({
        activeEngine: 'youtube',
        isOfflinePlayback: false,
        isPlaying: true,
        isUserPauseAction: false,
        isLoading: false,
        loadingTrackId: null,
        isSwitchingToFallback: false,
        audioEngineAction: {
          type: 'play',
          videoId: track.videoId,
          position: posSec,
          isOfflinePlayback: false,
          id: Date.now(),
        },
      });
      return;
    }

    set({ isPlaying: false, isLoading: false, loadingTrackId: null });
    await state.nextTrack();
  },

  stopTrack: async () => {
    flushListeningSecondsToFirebase();
    fallbackInProgressVideoId = null;
    lastNativeErrorRecoveryKey = null;
    beginTrackPlayerTransition(1000);
    stopSilentBackgroundKeepAlive();
    getActivePlayerBridge()?.pause?.();
    try {
      nativeAudioService.stop().catch(() => { });
    } catch (e) { }
    usePlaybackProgressStore.getState().resetProgress(180000);
    set({
      currentTrack: null,
      isPlaying: false,
      activeEngine: 'youtube',
      isSwitchingToFallback: false,
      audioEngineAction: { type: 'stop', id: Date.now() },
    });
    if (NativeModules.TrackPlayerModule) {
      try {
        await TrackPlayer.stop();
        await TrackPlayer.reset();
      } catch (e) { }
    }
  }
}));

let lastHeartbeatKey = '';
useAudioStore.subscribe((state) => {
  // ⚡ 1-Second Heartbeat Engine — only toggles when playback or active user changes (0ms overhead on progress ticks)
  const nextKey = state.isPlaying && state.activeUserId ? state.activeUserId : '';
  if (nextKey === lastHeartbeatKey) return;
  lastHeartbeatKey = nextKey;
  if (nextKey) {
    startListeningHeartbeat(nextKey);
  } else {
    stopListeningHeartbeat();
  }
});

// Hydrate listening history and followed artists on startup
useAudioStore.getState().loadHistory();
useAudioStore.getState().loadFollowedArtists();
useAudioStore.getState().loadSavedCollections();
useAudioStore.getState().loadSavedLibraryTracks();
useAudioStore.getState().loadPlayerMediaMode();

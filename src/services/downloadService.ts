import { AppState } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as FileSystem from 'expo-file-system/legacy';
import { create } from 'zustand';
import {
  getNativeMediaEngine,
  isNativeMediaEngineAvailable,
  subscribeRustDownloadProgress,
  type RustDownloadRequest,
  type RustStoredTrack,
} from '../../modules/a7-media-engine/src';
import { auth } from '../lib/firebase';
import type { Track } from '../store/useAudioStore';
import {
  getUniversalStudioArtwork,
  resolveLockScreenSquareArtworkAsync,
} from '../utils/artworkHelper';
import { addFirebaseDownloadedCatalogItem } from './firebaseMusicDb';
import {
  buildJsFallbackArtworkPath,
  buildJsFallbackMediaPath,
  clearAllJsFallbackTracks,
  deleteJsFallbackTrackMode,
  deleteJsFallbackTracksBatch,
  ensureJsFallbackDirs,
  getJsFallbackTrack,
  listJsFallbackTracks,
  sanitizeDiskFileId,
  upsertJsFallbackTrack,
} from '../features/downloads/core/jsFallbackStorage';
import {
  cancelBackgroundFileDownload,
  downloadFileWithBackgroundSession,
  pauseBackgroundFileDownload,
  resumeBackgroundFileDownload,
  saveLocalMediaToFilesApp,
  saveLocalVideoToPhotos,
  saveVideoToPhotosAndFiles,
  shareLocalMediaFile,
  type BackgroundDownloadError,
} from '../features/downloads/core/mediaExportService';
import {
  computeMonotonicProgress,
  universalDownloadQueue,
} from '../features/downloads/core/downloadQueueManager';
import {
  PROGRESS_THROTTLE_MS,
  useDownloadProgressStore,
} from '../features/downloads/core/useDownloadProgressStore';
import {
  hydrateSourceMetadataStore,
  inferSourcePlatform,
  removeDownloadedSourceMetadata,
  saveDownloadedSourceMetadata,
} from '../features/downloads/core/sourceMetadataStore';
import type {
  MediaContentKind,
  SaveDestination,
  SupportedPlatformId,
} from '../features/downloads/types/universalDownload.types';
import {
  extractMirrorMediaStream,
  extractPipedDirectAudioStream,
  extractRealYouTubeAudioStream,
  isValidYouTubeId,
  MOBILE_SAFARI_USER_AGENT,
  streamProbeService,
  type AudioQualityOption,
  type ResolvedStreamCandidate,
  type StreamProbeResult,
} from './streamProbeService';

export { extractPipedDirectAudioStream, extractRealYouTubeAudioStream };
export type { AudioQualityOption, ResolvedStreamCandidate };

const LEGACY_MANIFEST_FILE_PATH = `${FileSystem.documentDirectory}a7flow_download_music/a7flow_manifest.json`;
const RUST_MIGRATION_FLAG_KEY = '@a7_rust_media_migrated_v1';
export const DEVICE_OFFLINE_MANIFEST_KEY = '@a7flow_device_offline_manifest';

const PAUSE_SENTINEL = '__DOWNLOAD_PAUSED__';
const CANCEL_SENTINEL = '__DOWNLOAD_CANCELLED__';

export type DownloadMediaMode = 'audio' | 'video' | 'full';

export interface DownloadMetadataOverride {
  storageId: string;
  title: string;
  artist: string;
  album?: string;
  thumbnail: string;
  durationMs?: number;
  platform: SupportedPlatformId;
  sourceUrl: string;
  contentKind: MediaContentKind;
}

export interface DownloadTrackOptions {
  quality?: AudioQualityOption;
  mode?: DownloadMediaMode;
  onProgressUpdate?: (progress: number) => void;
  /** Optional Spotify/Apple Music identity override so downloads reuse the proven YouTube pipeline */
  overrideMetadata?: DownloadMetadataOverride;
}

export interface ResolvedMediaDownloadRequest {
  contentId: string;
  platform: SupportedPlatformId;
  sourceUrl: string;
  contentKind: MediaContentKind;
  title: string;
  artist: string;
  album?: string;
  thumbnail: string;
  durationMs: number;
  mode: DownloadMediaMode;
  saveDestination: SaveDestination;
  bitrateLabel?: string;
  videoQualityLabel?: string;
  /** Matched 11-char YouTube Art Track videoId for unified VideoId Handoff (Spotify / Apple Music) */
  matchedYoutubeId?: string;
  audioCandidates?: ResolvedStreamCandidate[];
  videoCandidates?: ResolvedStreamCandidate[];
  onProgressUpdate?: (progress: number) => void;
  /** Invoked automatically when a signed CDN URL expires (HTTP 403/410) to fetch fresh stream URLs */
  onUrlExpired?: () => Promise<{
    audioCandidates?: ResolvedStreamCandidate[];
    videoCandidates?: ResolvedStreamCandidate[];
  } | null>;
  /** 3-Stage Self-Healing Audio Waterfall: Stage 1 (Next Client) -> Stage 2 (Proxy Node) -> Stage 3 (Fallback Source) */
  onResolveAudioStage?: (stage: 1 | 2 | 3) => Promise<ResolvedStreamCandidate[]>;
  /** Legacy alias invoked silently when YouTube googlevideo.com returns HTTP 403 */
  onAudio403Fallback?: () => Promise<ResolvedStreamCandidate[]>;
}

export interface DownloadedTrack {
  videoId: string;
  title: string;
  artist: string;
  album?: string;
  thumbnail: string;
  artworkLocalUri: string;
  audioLocalUri: string;
  videoLocalUri?: string;
  mediaType?: DownloadMediaMode;
  sourcePlatform?: SupportedPlatformId;
  sourceUrl?: string;
  duration: number; // milliseconds
  quality: AudioQualityOption;
  bitrateLabel: string;
  videoQualityLabel?: string;
  audioFileSizeBytes?: number;
  videoFileSizeBytes?: number;
  fileSizeBytes: number;
  fileSizeMB: string;
  downloadedAt: number;
  // Rust media engine enrichment fields
  codec?: string;
  sampleRate?: number;
  waveformPeaks?: number[];
  integratedLufs?: number;
  replayGainDb?: number;
  peakLinear?: number;
}

export function resolveDownloadedMediaMode(track?: DownloadedTrack | null): DownloadMediaMode {
  if (!track) return 'audio';
  const hasAudio = Boolean(track.audioLocalUri);
  const hasVideo = Boolean(track.videoLocalUri);
  if (hasAudio && hasVideo) return 'full';
  if (hasVideo) return 'video';
  return track.mediaType || 'audio';
}

export interface DownloadProgressState {
  videoId: string;
  title?: string;
  artist?: string;
  thumbnail?: string;
  progress: number; // 0.0 -> 1.0
  totalBytes: number;
  writtenBytes: number;
  downloadingMode?: DownloadMediaMode;
  status: 'probing' | 'downloading' | 'paused' | 'completed' | 'error';
  error?: string;
}

interface DownloadStoreState {
  downloadedTracks: DownloadedTrack[];
  activeDownloads: Record<string, DownloadProgressState>;
  totalStorageMB: string;
  totalTrackCount: number;
  isLoadingManifest: boolean;

  loadManifest: () => Promise<void>;
  getDownloadedTrack: (videoId?: string | null) => DownloadedTrack | undefined;
  isTrackDownloaded: (videoId?: string | null) => boolean;
  hasAudioDownloaded: (videoId?: string | null) => boolean;
  hasVideoDownloaded: (videoId?: string | null) => boolean;
  isFullyDownloaded: (videoId?: string | null) => boolean;
  getTrackProgress: (videoId?: string | null) => DownloadProgressState | undefined;
}

export const useDownloadStore = create<DownloadStoreState>((set, get) => ({
  downloadedTracks: [],
  activeDownloads: {},
  totalStorageMB: '0.0 MB',
  totalTrackCount: 0,
  isLoadingManifest: true,

  loadManifest: async () => {
    try {
      const tracks = await downloadService.getDownloadedTracks();
      const totalBytes = tracks.reduce((sum, t) => sum + (t.fileSizeBytes || 0), 0);
      const mb = (totalBytes / (1024 * 1024)).toFixed(1);

      set({
        downloadedTracks: tracks,
        totalStorageMB: `${mb} MB`,
        totalTrackCount: tracks.length,
        isLoadingManifest: false,
      });
    } catch {
      set({ isLoadingManifest: false });
    }
  },

  getDownloadedTrack: (videoId) => {
    if (!videoId) return undefined;
    return get().downloadedTracks.find((t) => t.videoId === videoId);
  },

  isTrackDownloaded: (videoId) => {
    if (!videoId) return false;
    return get().downloadedTracks.some((t) => t.videoId === videoId);
  },

  hasAudioDownloaded: (videoId) => Boolean(get().getDownloadedTrack(videoId)?.audioLocalUri),
  hasVideoDownloaded: (videoId) => Boolean(get().getDownloadedTrack(videoId)?.videoLocalUri),
  isFullyDownloaded: (videoId) => {
    const found = get().getDownloadedTrack(videoId);
    return Boolean(found?.audioLocalUri && found?.videoLocalUri);
  },
  getTrackProgress: (videoId) => (videoId ? get().activeDownloads[videoId] : undefined),
}));

function mapRustTrackToDownloadedTrack(t: RustStoredTrack): DownloadedTrack {
  const bytes = t.fileSizeBytes || 0;
  const base: DownloadedTrack = {
    videoId: t.videoId,
    title: t.title,
    artist: t.artist,
    album: t.album || undefined,
    thumbnail: t.thumbnailUrl || '',
    artworkLocalUri: t.artworkLocalPath || '',
    audioLocalUri: t.audioLocalPath || '',
    videoLocalUri: t.videoLocalPath || undefined,
    mediaType: t.mediaType,
    duration: t.durationMs || 180000,
    quality: t.quality || 'auto',
    bitrateLabel: t.bitrateLabel || 'AAC Master',
    videoQualityLabel: t.videoQualityLabel || undefined,
    audioFileSizeBytes: t.audioSizeBytes || 0,
    videoFileSizeBytes: t.videoSizeBytes || 0,
    fileSizeBytes: bytes,
    fileSizeMB: `${(bytes / (1024 * 1024)).toFixed(1)} MB`,
    downloadedAt: t.downloadedAtMs || Date.now(),
    codec: t.codec,
    sampleRate: t.sampleRate,
    waveformPeaks: Array.isArray(t.waveformPeaks) ? t.waveformPeaks : undefined,
    integratedLufs: t.integratedLufs,
    replayGainDb: t.replayGainDb,
    peakLinear: t.peakLinear,
  };
  const platform = inferSourcePlatform(base);
  if (platform) base.sourcePlatform = platform;
  return base;
}

class RustAudioDownloadService {
  private cachedTracksById = new Map<string, DownloadedTrack>();
  private inFlightDownloads = new Map<string, Promise<DownloadedTrack>>();
  private activeJobMeta = new Map<
    string,
    {
      title?: string;
      artist?: string;
      thumbnail?: string;
      mode: DownloadMediaMode;
      onProgress?: (progress: number) => void;
    }
  >();
  private pausedTrackMeta = new Map<
    string,
    { track: Track; quality: AudioQualityOption; mode: DownloadMediaMode }
  >();
  private pausedResolvedMeta = new Map<string, ResolvedMediaDownloadRequest>();
  private hasMigrated = false;
  private migrationPromise: Promise<void> | null = null;
  private progressUnsub: (() => void) | null = null;
  private hasLoadedOnce = false;
  private hasPrunedMissingThisSession = false;
  private lastGlobalProgressEmitMs = new Map<string, number>();

  constructor() {
    this.ensureProgressSubscription();
  }

  private clearActiveTaskUi(videoId: string) {
    this.lastGlobalProgressEmitMs.delete(videoId);
    useDownloadProgressStore.getState().clearTaskProgress(videoId);
    useDownloadStore.setState((s) => {
      if (!s.activeDownloads[videoId]) return s;
      const copy = { ...s.activeDownloads };
      delete copy[videoId];
      return { activeDownloads: copy };
    });
  }

  private pushThrottledTaskUi(
    videoId: string,
    defaults: {
      title?: string;
      artist?: string;
      thumbnail?: string;
      mode: DownloadMediaMode;
    },
    partial: Partial<DownloadProgressState>,
    onProgress?: (progress: number) => void
  ) {
    const prevStoreTask = useDownloadStore.getState().activeDownloads[videoId];
    const prevProgTask = useDownloadProgressStore.getState().tasks[videoId];
    const prevStatus = prevProgTask?.status ?? prevStoreTask?.status ?? 'probing';
    const prevProgress = prevProgTask?.progress ?? prevStoreTask?.progress ?? 0;

    const nextStatus = partial.status ?? prevStatus;
    const monotonicProgress = computeMonotonicProgress(
      prevProgress,
      partial.progress,
      nextStatus
    );

    const title = partial.title ?? defaults.title ?? prevStoreTask?.title;
    const artist = partial.artist ?? defaults.artist ?? prevStoreTask?.artist;
    const thumbnail = partial.thumbnail ?? defaults.thumbnail ?? prevStoreTask?.thumbnail ?? '';
    const writtenBytes = partial.writtenBytes ?? prevProgTask?.writtenBytes ?? prevStoreTask?.writtenBytes ?? 0;
    const totalBytes = partial.totalBytes ?? prevProgTask?.totalBytes ?? prevStoreTask?.totalBytes ?? 0;
    const downloadingMode = partial.downloadingMode ?? defaults.mode ?? prevStoreTask?.downloadingMode ?? 'audio';
    const error = partial.error;

    // 1) Push to isolated 250ms throttled progress store (CompactQueuePill & QueueManagerModal)
    useDownloadProgressStore.getState().pushThrottledProgress(videoId, {
      title,
      artist,
      thumbnail,
      progress: monotonicProgress,
      writtenBytes,
      totalBytes,
      status: nextStatus,
      error,
    });

    // 2) Throttle global `useDownloadStore.activeDownloads` updates (>= 250ms during active download)
    //    so Library / AlbumDetails NEVER experience a global re-render storm!
    const now = Date.now();
    const isStatusTransition = nextStatus !== prevStatus || nextStatus !== 'downloading';
    const lastGlobal = this.lastGlobalProgressEmitMs.get(videoId) || 0;
    if (isStatusTransition || now - lastGlobal >= PROGRESS_THROTTLE_MS) {
      this.lastGlobalProgressEmitMs.set(videoId, now);
      useDownloadStore.setState((s) => ({
        activeDownloads: {
          ...s.activeDownloads,
          [videoId]: {
            videoId,
            title,
            artist,
            thumbnail,
            progress: monotonicProgress,
            writtenBytes,
            totalBytes,
            downloadingMode,
            status: nextStatus,
            error,
          },
        },
      }));
      onProgress?.(monotonicProgress);
    }
  }

  private ensureProgressSubscription() {
    if (this.progressUnsub || !isNativeMediaEngineAvailable()) return;
    this.progressUnsub = subscribeRustDownloadProgress((ev) => {
      const meta = this.activeJobMeta.get(ev.videoId);
      const mappedStatus: DownloadProgressState['status'] =
        ev.status === 'analyzing'
          ? 'downloading'
          : ev.status === 'cancelled'
            ? 'error'
            : ev.status;

      if (ev.status === 'cancelled') {
        this.clearActiveTaskUi(ev.videoId);
        return;
      }

      this.pushThrottledTaskUi(
        ev.videoId,
        {
          title: meta?.title,
          artist: meta?.artist,
          thumbnail: meta?.thumbnail,
          mode: (ev.mode as DownloadMediaMode) || meta?.mode || 'audio',
        },
        {
          progress: ev.progress,
          writtenBytes: ev.writtenBytes,
          totalBytes: ev.totalBytes,
          downloadingMode: (ev.mode as DownloadMediaMode) || meta?.mode || 'audio',
          status: mappedStatus,
          error: ev.errorMessage || undefined,
        },
        meta?.onProgress
      );
    });
  }

  private syncMemoryCache(tracks: DownloadedTrack[]) {
    this.cachedTracksById.clear();
    for (const tr of tracks) {
      if (tr?.videoId) {
        this.cachedTracksById.set(tr.videoId, tr);
      }
    }
    this.hasLoadedOnce = true;
  }

  private async runLegacyMigrationIfNeeded(): Promise<void> {
    if (this.hasMigrated) return;
    if (this.migrationPromise) {
      await this.migrationPromise;
      return;
    }

    this.migrationPromise = (async () => {
      const rust = getNativeMediaEngine();
      if (!rust) {
        this.hasMigrated = true;
        return;
      }
      try {
        const flag = await AsyncStorage.getItem(RUST_MIGRATION_FLAG_KEY);
        if (flag === '1') {
          this.hasMigrated = true;
          return;
        }

        let legacyJson = '';
        try {
          const info = await FileSystem.getInfoAsync(LEGACY_MANIFEST_FILE_PATH);
          if (info.exists) {
            legacyJson = await FileSystem.readAsStringAsync(LEGACY_MANIFEST_FILE_PATH);
          }
        } catch { }

        if (!legacyJson) {
          try {
            legacyJson = (await AsyncStorage.getItem(DEVICE_OFFLINE_MANIFEST_KEY)) || '';
          } catch { }
        }

        if (legacyJson && legacyJson.trim().startsWith('[')) {
          await rust.migrateLegacyManifest(legacyJson).catch(() => 0);
        }

        await AsyncStorage.setItem(RUST_MIGRATION_FLAG_KEY, '1').catch(() => { });
        await AsyncStorage.removeItem(DEVICE_OFFLINE_MANIFEST_KEY).catch(() => { });
        await FileSystem.deleteAsync(LEGACY_MANIFEST_FILE_PATH, { idempotent: true }).catch(() => { });
        this.hasMigrated = true;
      } finally {
        this.migrationPromise = null;
      }
    })();

    await this.migrationPromise;
  }

  /**
   * 0ms synchronous in-memory lookup once SQLite manifest has primed.
   */
  getLocalTrackFastSync(videoId?: string | null): DownloadedTrack | null {
    if (!videoId) return null;
    return this.cachedTracksById.get(videoId) ?? null;
  }

  async ensureDirectories(): Promise<void> {
    await ensureJsFallbackDirs();
  }

  async getDownloadedTracks(): Promise < DownloadedTrack[] > {
  await hydrateSourceMetadataStore();
    const rust = getNativeMediaEngine();
  const jsTracks = await listJsFallbackTracks().catch(() => []);

  if(!rust) {
    const enriched = jsTracks.map((t) => {
      const plat = t.sourcePlatform || inferSourcePlatform(t);
      return plat ? { ...t, sourcePlatform: plat } : t;
    });
    this.syncMemoryCache(enriched);
    return enriched;
  }

    await this.runLegacyMigrationIfNeeded();
  const rawTracks = await rust.listDownloadedTracks();
  const rustMapped = rawTracks.map(mapRustTrackToDownloadedTrack);

  // Merge Rust SQLite library + any JS fallback tracks without duplicating IDs
  const seenIds = new Set(rustMapped.map((t) => t.videoId));
  const merged = [...rustMapped];
  for(const jt of jsTracks) {
    if (!seenIds.has(jt.videoId)) {
      const plat = jt.sourcePlatform || inferSourcePlatform(jt);
      merged.push(plat ? { ...jt, sourcePlatform: plat } : jt);
    }
  }
  this.syncMemoryCache(merged);

  // NOTE: Intentionally DO NOT fire background Symphonia full-file audio decodes
  // (`backfillTrackAnalysis`) on library loads/offline boot — decoding multiple files
  // concurrently spikes CPU & overheats iPhones during offline listening.
  // Self-heal missing physical files at most ONCE per active foreground session.
  if (!this.hasPrunedMissingThisSession && AppState.currentState === 'active') {
    this.hasPrunedMissingThisSession = true;
    setTimeout(() => {
      if (AppState.currentState === 'active') {
        rust.pruneMissingFiles().catch(() => { });
      }
    }, 3000);
  }

  return merged;
  }

  async searchDownloadedTracks(query: string, limit: number = 100): Promise < DownloadedTrack[] > {
  const rust = getNativeMediaEngine();
  if(!rust) {
    const q = query.trim().toLowerCase();
    return Array.from(this.cachedTracksById.values()).filter(
      (t) =>
        t.title.toLowerCase().includes(q) ||
        t.artist.toLowerCase().includes(q) ||
        (t.album || '').toLowerCase().includes(q)
    );
  }
    const raw = await rust.searchDownloadedTracks(query, limit);
  return raw.map(mapRustTrackToDownloadedTrack);
}

  async getLocalTrack(videoId ?: string | null): Promise < DownloadedTrack | null > {
  if(!videoId) return null;
  if(this.hasLoadedOnce) {
  const fast = this.cachedTracksById.get(videoId);
  if (fast) return fast;
}

const rust = getNativeMediaEngine();
if (rust) {
  await this.runLegacyMigrationIfNeeded();
  const found = await rust.getLocalTrack(videoId);
  if (found) {
    const mapped = mapRustTrackToDownloadedTrack(found);
    this.cachedTracksById.set(videoId, mapped);
    return mapped;
  }
}

const jsFound = await getJsFallbackTrack(videoId).catch(() => null);
if (jsFound) {
  this.cachedTracksById.set(videoId, jsFound);
  return jsFound;
}

this.cachedTracksById.delete(videoId);
return null;
  }

getCachedAudioProbe(videoId ?: string | null): StreamProbeResult | null {
  return streamProbeService.getCachedAudioProbe(videoId);
}

  async prewarmOnlineTrackForNativeProxy(track: Track): Promise < string | null > {
  const probe = await streamProbeService.prewarmAudioProbe(track).catch(() => null);
  if(!probe) return null;
  return this.registerOnlineAudioProxy(track, probe).catch(() => null);
}

  async probeAudioStream(
  track: Track,
  quality: AudioQualityOption = 'auto',
  onProgress ?: (progressRatio: number, statusText: string) => void
  ): Promise < StreamProbeResult > {
  return streamProbeService.probeAudioStream(track, quality, onProgress);
}

  async probeVideoStream(
  track: Track,
  onProgress ?: (progressRatio: number, statusText: string) => void
  ) {
  return streamProbeService.probeVideoStream(track, onProgress);
}

  /**
   * Registers an online audio URL on the Rust localhost HTTP Range proxy (127.0.0.1)
   * so iOS AVPlayer / TrackPlayer streams natively with custom headers and zero WKWebView stutter.
   */
  async registerOnlineAudioProxy(
  track: Track,
  probe: StreamProbeResult
): Promise < string | null > {
  const rust = getNativeMediaEngine();
  if(!rust) return null;
  const directCandidate = probe.candidates.find((c) => c.kind === 'direct');
  if(!directCandidate) return null;

  const mimeType = directCandidate.ext === 'mp3' ? 'audio/mpeg' : 'audio/mp4';
  const streamId = track.videoId || `stream_${Date.now()}`;
  try {
    const localUrl = await rust.registerProxyStream({
      streamId,
      upstreamUrl: directCandidate.url,
      headers: directCandidate.headers || { 'User-Agent': MOBILE_SAFARI_USER_AGENT },
      mimeType,
    });
    if(localUrl) {
      rust.prefetchProxyStream(streamId).catch(() => { });
    }
      return localUrl;
  } catch {
    return null;
  }
}

  async downloadTrack(
  track: Track,
  qualityOrOptions: AudioQualityOption | DownloadTrackOptions = 'auto',
  onProgressUpdate ?: (progress: number) => void
  ): Promise < DownloadedTrack > {
  const videoId = track.videoId || String((track as any).id || '').trim();
  if(!videoId) {
    throw new Error('Track must have a valid videoId to download.');
  }

    const opts: DownloadTrackOptions =
  typeof qualityOrOptions === 'string'
    ? { quality: qualityOrOptions, mode: 'audio', onProgressUpdate }
    : {
      quality: qualityOrOptions?.quality || 'auto',
      mode: qualityOrOptions?.mode || 'audio',
      onProgressUpdate: qualityOrOptions?.onProgressUpdate || onProgressUpdate,
      overrideMetadata: qualityOrOptions?.overrideMetadata,
    };

  const storageId = opts.overrideMetadata?.storageId?.trim() || videoId;
  const existingPromise = this.inFlightDownloads.get(storageId);
  if(existingPromise) return existingPromise;

  const promise = this.executeRustDownload(
    track,
    videoId,
    opts.quality || 'auto',
    opts.mode || 'audio',
    opts.onProgressUpdate,
    opts.overrideMetadata
  );
  this.inFlightDownloads.set(storageId, promise);
  try {
    return await promise;
  } finally {
    this.inFlightDownloads.delete(storageId);
  }
}

  private async executeRustDownload(
  track: Track,
  videoId: string,
  quality: AudioQualityOption,
  mode: DownloadMediaMode,
  onProgressUpdate ?: (progress: number) => void,
  overrideMetadata ?: DownloadMetadataOverride
): Promise < DownloadedTrack > {
  const rust = getNativeMediaEngine();
  const storageId = overrideMetadata?.storageId?.trim() || videoId;
  const displayTitle = overrideMetadata?.title || track.title || 'Track';
  const displayArtist = overrideMetadata?.artist || track.artist || 'Artist';
  const displayAlbum = overrideMetadata?.album ?? track.album;
  const displayThumb = overrideMetadata?.thumbnail || track.thumbnail || '';
  const displayDuration = overrideMetadata?.durationMs || track.duration || 180000;

  this.ensureProgressSubscription();
  this.activeJobMeta.set(storageId, {
    title: displayTitle,
    artist: displayArtist,
    thumbnail: displayThumb,
    mode,
    onProgress: onProgressUpdate,
  });

    const pushUiStatus = (partial: Partial<DownloadProgressState>) => {
      this.pushThrottledTaskUi(
        storageId,
        {
          title: displayTitle,
          artist: displayArtist,
          thumbnail: displayThumb,
          mode,
        },
        partial,
        onProgressUpdate
      );
    };

// Keep progress cleanly at 0 during probing ("Finding best stream...")
pushUiStatus({ status: 'probing', progress: 0 });

try {
  const existing = await this.getLocalTrack(storageId);
  const needAudio = (mode === 'audio' || mode === 'full') && !existing?.audioLocalUri;
  const needVideo = (mode === 'video' || mode === 'full') && !existing?.videoLocalUri;

  const remoteArt =
    overrideMetadata?.thumbnail ||
    getUniversalStudioArtwork(track.thumbnail, displayTitle, displayArtist, videoId) ||
    displayThumb ||
    '';

  // Preserve official 1200x1200 Spotify/Apple Music cover when provided; otherwise resolve square artwork
  const artworkPromise = existing?.artworkLocalUri
    ? Promise.resolve(existing.artworkLocalUri)
    : overrideMetadata?.thumbnail
      ? Promise.resolve(overrideMetadata.thumbnail)
      : resolveLockScreenSquareArtworkAsync(remoteArt, displayTitle, displayArtist, videoId).catch(
        () => remoteArt
      );

  let audioCandidates: ResolvedStreamCandidate[] = [];
  let videoCandidates: ResolvedStreamCandidate[] = [];
  let bitrateLabelHint = existing?.bitrateLabel || 'AAC Master';
  let videoQualityLabelHint = existing?.videoQualityLabel;

  if (needAudio) {
    const audioProbe = await streamProbeService.probeAudioStream(track, quality);
    audioCandidates = audioProbe.candidates;
    bitrateLabelHint = audioProbe.bitrateLabel || 'AAC Master';
  }

  if (needVideo) {
    const videoProbe = await streamProbeService.probeVideoStream(track);
    videoCandidates = videoProbe.candidates;
    videoQualityLabelHint = videoProbe.videoQualityLabel;
  }

  const resolvedArt = await Promise.race([
    artworkPromise,
    new Promise<string>((r) => setTimeout(() => r(remoteArt), 1800)),
  ]);

  // Seamless Single-Stream JS Fallback Adapter when native Rust bridge is unavailable
  if (!rust) {
    const res = await this.executeJsBackgroundDownload({
      contentId: storageId,
      platform: overrideMetadata?.platform || 'youtube',
      sourceUrl: overrideMetadata?.sourceUrl || `https://www.youtube.com/watch?v=${videoId}`,
      contentKind: overrideMetadata?.contentKind || (mode === 'audio' ? 'music_only' : 'video_with_audio'),
      title: displayTitle || existing?.title || 'Track',
      artist: displayArtist || existing?.artist || 'Artist',
      album: displayAlbum || existing?.album,
      thumbnail: resolvedArt || displayThumb || existing?.thumbnail || '',
      durationMs: displayDuration || existing?.duration || 180000,
      mode,
      saveDestination: 'library',
      bitrateLabel: bitrateLabelHint || 'AAC Master',
      videoQualityLabel: videoQualityLabelHint,
      matchedYoutubeId: videoId,
      audioCandidates,
      videoCandidates,
      onProgressUpdate,
      onAudio403Fallback:
        mode === 'audio' && isValidYouTubeId(videoId)
          ? async () => {
            const mirrorUrl = await extractMirrorMediaStream(videoId, 'm4a').catch(() => '');
            if (!mirrorUrl || !mirrorUrl.startsWith('http')) return [];
            return [
              {
                url: mirrorUrl,
                kind: 'direct' as const,
                ext: 'm4a' as const,
                qualityLabel: 'AAC Master',
                headers: { 'User-Agent': MOBILE_SAFARI_USER_AGENT },
              },
            ];
          }
          : undefined,
    }, pushUiStatus);
    if (!res.savedTrack) {
      throw new Error('تعذر حفظ المقطع محلياً.');
    }
    return res.savedTrack;
  }

  const request: RustDownloadRequest = {
    videoId: storageId,
    title: displayTitle || existing?.title || 'Track',
    artist: displayArtist || existing?.artist || 'Artist',
    album: displayAlbum || existing?.album,
    thumbnailUrl: displayThumb || existing?.thumbnail || '',
    artworkUrl: resolvedArt.startsWith('http') ? resolvedArt : remoteArt || undefined,
    existingArtworkPath: resolvedArt.startsWith('file://') ? resolvedArt : existing?.artworkLocalUri,
    mode,
    quality,
    durationHintMs: displayDuration || existing?.duration || 180000,
    bitrateLabelHint,
    videoQualityLabelHint,
    audioCandidates,
    videoCandidates,
  };

  const storedRaw = await rust.startDownload(request);
  const savedTrack = mapRustTrackToDownloadedTrack(storedRaw);
  if (overrideMetadata) {
    savedTrack.sourcePlatform = overrideMetadata.platform;
    savedTrack.sourceUrl = overrideMetadata.sourceUrl;
    await saveDownloadedSourceMetadata({
      videoId: storageId,
      platform: overrideMetadata.platform,
      sourceUrl: overrideMetadata.sourceUrl,
      contentKind: overrideMetadata.contentKind,
      savedToPhotos: false,
      addedAtMs: Date.now(),
    });
  }
  this.cachedTracksById.set(storageId, savedTrack);
  this.pausedTrackMeta.delete(storageId);

  const currentUid = auth.currentUser?.uid;
  if (currentUid && isValidYouTubeId(storageId)) {
    addFirebaseDownloadedCatalogItem(currentUid, {
      ...savedTrack,
      thumbnail: displayThumb || savedTrack.thumbnail,
    }).catch(() => { });
  }

  await useDownloadStore.getState().loadManifest();

  setTimeout(() => {
    useDownloadStore.setState((s) => {
      const copy = { ...s.activeDownloads };
      delete copy[storageId];
      return { activeDownloads: copy };
    });
    this.clearActiveTaskUi(storageId);
  }, 900);

  return savedTrack;
} catch (error: any) {
  const msg = String(error?.message || error || '');
  if (error?.isPaused || msg.toLowerCase().includes('paused')) {
    this.pausedTrackMeta.set(storageId, { track, quality, mode });
    pushUiStatus({ status: 'paused' });
    throw Object.assign(new Error(PAUSE_SENTINEL), { isPaused: true });
  }
  if (error?.isCancelled || msg.toLowerCase().includes('cancelled')) {
    useDownloadStore.setState((s) => {
      const copy = { ...s.activeDownloads };
      delete copy[storageId];
      return { activeDownloads: copy };
    });
    this.clearActiveTaskUi(storageId);
    throw Object.assign(new Error(CANCEL_SENTINEL), { isCancelled: true });
  }

  pushUiStatus({ status: 'error', progress: 0, error: msg || 'Download failed' });
  setTimeout(() => {
    useDownloadStore.setState((s) => {
      if (s.activeDownloads[storageId]?.status !== 'error') return s;
      const copy = { ...s.activeDownloads };
      delete copy[storageId];
      return { activeDownloads: copy };
    });
    if (useDownloadStore.getState().activeDownloads[storageId]?.status !== 'error') return;
    this.clearActiveTaskUi(storageId);
  }, 2500);
  throw error;
} finally {
  this.activeJobMeta.delete(storageId);
}
  }

  /**
   * JS Background Download Adapter (`URLSessionConfiguration.background` via expo-file-system):
   * Automatically activates when the native Rust bridge isn't compiled into the running binary
   * (Expo Go, dev builds, or older `.ipa` binaries receiving OTA updates).
   * - Saves files strictly under sanitized IDs (never raw titles with `/` or non-ASCII)
   * - Locks file extension from actual server `Content-Type` (`audio/mp4` -> `.m4a`, `audio/mpeg` -> `.mp3`)
   * - Auto-refreshes expired signed CDN URLs (`403` / `410`) via `onUrlExpired`
   */
  private async executeJsBackgroundDownload(
  payload: ResolvedMediaDownloadRequest,
  pushUiStatus: (partial: Partial<DownloadProgressState>) => void
  ): Promise < { savedTrack: DownloadedTrack | null; savedToPhotos: boolean; exportedToFiles?: boolean } > {
  const contentId = payload.contentId.trim();
  await ensureJsFallbackDirs();

    const existing = await this.getLocalTrack(contentId);
  const needAudio = (payload.mode === 'audio' || payload.mode === 'full') && !existing?.audioLocalUri;
  const needVideo = (payload.mode === 'video' || payload.mode === 'full') && !existing?.videoLocalUri;

  // Fetch cover artwork locally in parallel using sanitized ID filename
  const artTargetPath = buildJsFallbackArtworkPath(contentId);
  const artworkPromise = existing?.artworkLocalUri
    ? Promise.resolve(existing.artworkLocalUri)
    : payload.thumbnail?.startsWith('http')
      ? FileSystem.downloadAsync(payload.thumbnail, artTargetPath)
        .then((res) => (res.status < 400 ? res.uri : ''))
        .catch(() => '')
      : Promise.resolve('');

  const tryDownloadCandidateList = async (
    candidates: ResolvedStreamCandidate[],
    mediaKind: 'audio' | 'video',
    progressStart: number,
    progressEnd: number,
    seenUrls: Set<string>
  ) => {
    let lastErr: BackgroundDownloadError | null = null;
    let sawExpired = false;

    for (const cand of candidates) {
      if (!cand?.url || cand.kind === 'hls_m4a' || cand.kind === 'hls_mp3') continue;
      if (seenUrls.has(cand.url)) continue;
      seenUrls.add(cand.url);

      const expectedExt: 'm4a' | 'mp3' | 'mp4' =
        mediaKind === 'video' ? 'mp4' : cand.ext === 'mp3' ? 'mp3' : cand.ext === 'mp4' ? 'mp4' : 'm4a';
      const destUri = buildJsFallbackMediaPath(contentId, expectedExt, mediaKind);
      // Only switch UI from "Finding best stream..." to smooth 0%->100% progress
      // once actual bytes begin flowing from a valid stream!
      const onProg = (ratio: number, written: number, total: number) => {
        if (written <= 0) return;
        const scaled = progressStart + ratio * (progressEnd - progressStart);
        pushUiStatus({
          status: 'downloading',
          progress: Math.min(0.96, scaled),
          writtenBytes: written,
          totalBytes: total,
        });
      };

      // Single continuous stream transfer via FileSystem.createDownloadResumable (NO 512KB Range slicing!)
      try {
        return {
          result: await downloadFileWithBackgroundSession({
            taskId: contentId,
            url: cand.url,
            headers: cand.headers,
            destUri,
            expectedExt,
            mediaKind,
            minBytes: mediaKind === 'video' ? 40 * 1024 : 24 * 1024,
            onProgress: onProg,
          }),
          lastErr: null,
          sawExpired: false,
        };
      } catch (err: any) {
        const bgErr = err as BackgroundDownloadError;
        if (bgErr?.isPaused || bgErr?.isCancelled) {
          throw bgErr;
        }
        lastErr = bgErr;
        if (bgErr?.isExpiredUrl) {
          sawExpired = true;
        }
      }
    }

    return { result: null, lastErr, sawExpired };
  };

  const runCandidatesWithRefresh = async (
    initialCandidates: ResolvedStreamCandidate[],
    mediaKind: 'audio' | 'video',
    progressStart: number,
    progressEnd: number
  ) => {
    const seenUrls = new Set<string>();
    let lastErr: BackgroundDownloadError | null = null;

    // Pass 1: Proven single-stream candidates
    const initialTry = await tryDownloadCandidateList(
      initialCandidates,
      mediaKind,
      progressStart,
      progressEnd,
      seenUrls
    );
    if (initialTry.result) return initialTry.result;
    lastErr = initialTry.lastErr;

    // Video Expired URL Refresh
    if (mediaKind === 'video' && initialTry.sawExpired && payload.onUrlExpired) {
      pushUiStatus({ status: 'probing', progress: 0 });
      const fresh = await payload.onUrlExpired().catch(() => null);
      if (fresh?.videoCandidates?.length) {
        const retryVid = await tryDownloadCandidateList(
          fresh.videoCandidates,
          'video',
          progressStart,
          progressEnd,
          seenUrls
        );
        if (retryVid.result) return retryVid.result;
        lastErr = retryVid.lastErr || lastErr;
      }
    }

    // Clean Audio Fallback on 403 (single-stream Mirror M4A / SoundCloud, 3000ms cap, zero progress glitch)
    if (mediaKind === 'audio' && payload.onAudio403Fallback) {
      pushUiStatus({ status: 'probing', progress: 0 });
      const fallbackCands = await payload.onAudio403Fallback().catch(() => []);
      const fbTry = await tryDownloadCandidateList(
        fallbackCands,
        'audio',
        progressStart,
        progressEnd,
        seenUrls
      );
      if (fbTry.result) return fbTry.result;
      if (fbTry.lastErr) lastErr = fbTry.lastErr;
    }

    throw lastErr || new Error(mediaKind === 'video' ? 'تعذر تحميل ملف الفيديو.' : 'تعذر تحميل الملف الصوتي.');
  };

  let audioLocalUri = existing?.audioLocalUri || '';
  let videoLocalUri = existing?.videoLocalUri;
  let audioSizeBytes = existing?.audioFileSizeBytes || 0;
  let videoSizeBytes = existing?.videoFileSizeBytes || 0;
  let resolvedAudioExt: 'm4a' | 'mp3' | 'mp4' = 'm4a';

  if(needAudio) {
    const audioCands = payload.audioCandidates || [];
    if (audioCands.length === 0) {
      throw new Error('لا يوجد مصدر صوت خام متاح للتحميل.');
    }
    const res = await runCandidatesWithRefresh(
      audioCands,
      'audio',
      0.06,
      needVideo ? 0.48 : 0.92
    );
    audioLocalUri = res.uri;
    audioSizeBytes = res.sizeBytes;
    resolvedAudioExt = res.resolvedExt;
  }

    if(needVideo) {
    const videoCands = payload.videoCandidates || [];
    if (videoCands.length === 0) {
      throw new Error('لا يوجد مصدر فيديو متاح للتحميل.');
    }
    const res = await runCandidatesWithRefresh(
      videoCands,
      'video',
      needAudio ? 0.50 : 0.08,
      0.92
    );
    videoLocalUri = res.uri;
    videoSizeBytes = res.sizeBytes;
  }

    const artworkLocalUri = await Promise.race([
    artworkPromise,
    new Promise<string>((r) => setTimeout(() => r(''), 2500)),
  ]);

  let savedToPhotos = false;
  let exportedToFiles = false;
  if(payload.saveDestination === 'both' && videoLocalUri) {
  try {
    const bothRes = await saveVideoToPhotosAndFiles(videoLocalUri, payload.title);
    savedToPhotos = bothRes.savedToPhotos;
    exportedToFiles = bothRes.savedToFiles;
  } catch {
    // Non-fatal: still persisted inside A7 Library
  }
}

const totalBytes = audioSizeBytes + videoSizeBytes;
const resolvedMode: DownloadMediaMode =
  audioLocalUri && videoLocalUri ? 'full' : videoLocalUri ? 'video' : 'audio';

const cleanBitrateLabel =
  resolvedAudioExt === 'm4a'
    ? payload.bitrateLabel && !/mp3/i.test(payload.bitrateLabel)
      ? payload.bitrateLabel
      : 'Raw M4A (AAC)'
    : resolvedAudioExt === 'mp3'
      ? 'Raw MP3'
      : payload.bitrateLabel || 'Raw Audio';

const savedTrack: DownloadedTrack = {
  videoId: contentId,
  title: payload.title || existing?.title || 'Media',
  artist: payload.artist || existing?.artist || 'Creator',
  album: payload.album || existing?.album,
  thumbnail: payload.thumbnail || existing?.thumbnail || '',
  artworkLocalUri: artworkLocalUri || existing?.artworkLocalUri || '',
  audioLocalUri,
  videoLocalUri,
  mediaType: resolvedMode,
  sourcePlatform: payload.platform,
  sourceUrl: payload.sourceUrl,
  duration: Math.max(1000, payload.durationMs || existing?.duration || 180000),
  quality: 'high',
  bitrateLabel: cleanBitrateLabel,
  videoQualityLabel: payload.videoQualityLabel || existing?.videoQualityLabel,
  audioFileSizeBytes: audioSizeBytes,
  videoFileSizeBytes: videoSizeBytes,
  fileSizeBytes: totalBytes,
  fileSizeMB: `${(totalBytes / (1024 * 1024)).toFixed(1)} MB`,
  downloadedAt: Date.now(),
  codec: resolvedAudioExt === 'mp3' ? 'mp3' : 'aac',
};

await upsertJsFallbackTrack(savedTrack);
await saveDownloadedSourceMetadata({
  videoId: contentId,
  platform: payload.platform,
  sourceUrl: payload.sourceUrl,
  contentKind: payload.contentKind,
  savedToPhotos,
  addedAtMs: Date.now(),
});

this.cachedTracksById.set(contentId, savedTrack);
this.pausedResolvedMeta.delete(contentId);
await useDownloadStore.getState().loadManifest();

pushUiStatus({ status: 'completed', progress: 1 });
setTimeout(() => {
  useDownloadStore.setState((s) => {
    const copy = { ...s.activeDownloads };
    delete copy[contentId];
    return { activeDownloads: copy };
  });
  this.clearActiveTaskUi(contentId);
}, 900);

return { savedTrack, savedToPhotos, exportedToFiles };
  }

  /**
   * Downloads pre-resolved universal link media (YouTube, TikTok, Spotify, Apple Music, Instagram, Facebook, X, Pinterest)
   * via unified DownloadAdapter:
   * - Uses native Rust `a7-media-core` when compiled into the binary
   * - Seamlessly falls back to iOS `URLSessionConfiguration.background` (`expo-file-system`) when absent
   * - Supports direct iPhone Photos (Camera Roll), iOS Files app (`expo-sharing`), & expired URL (`403`/`410`) auto-refresh
   */
  async downloadResolvedMedia(
  payload: ResolvedMediaDownloadRequest
): Promise < { savedTrack: DownloadedTrack | null; savedToPhotos: boolean; exportedToFiles?: boolean } > {
  const contentId = payload.contentId.trim();
  if(!contentId) {
    throw new Error('معرّف المحتوى غير صالح.');
  }

    // PROVEN UNIFIED HANDOFF:
    // Route Spotify / Apple Music / YT Music audio directly through the EXACT same `downloadTrack`
    // pipeline that downloads native YouTube tracks (`AAC Master`), while saving under the official
    // Spotify/Apple Music storageId, title, artist, album, and 1200x1200 cover art!
    if(
    payload.mode === 'audio' &&
      payload.saveDestination === 'library' &&
      payload.matchedYoutubeId &&
      isValidYouTubeId(payload.matchedYoutubeId)
    ) {
  const handoffTrack: Track = {
    videoId: payload.matchedYoutubeId,
    title: payload.title,
    artist: payload.artist,
    album: payload.album,
    thumbnail: payload.thumbnail,
    duration: payload.durationMs || 180000,
  };
  const savedTrack = await this.downloadTrack(handoffTrack, {
    mode: 'audio',
    quality: 'auto',
    onProgressUpdate: payload.onProgressUpdate,
    overrideMetadata: {
      storageId: contentId,
      title: payload.title,
      artist: payload.artist,
      album: payload.album,
      thumbnail: payload.thumbnail,
      durationMs: payload.durationMs,
      platform: payload.platform,
      sourceUrl: payload.sourceUrl,
      contentKind: payload.contentKind,
    },
  });
  return { savedTrack, savedToPhotos: false };
}

    const pushUiStatus = (partial: Partial<DownloadProgressState>) => {
      this.pushThrottledTaskUi(
        contentId,
        {
          title: payload.title,
          artist: payload.artist,
          thumbnail: payload.thumbnail || '',
          mode: payload.mode,
        },
        partial,
        payload.onProgressUpdate
      );
    };

// Case 1: Save directly to iPhone Photos ONLY (uses URLSessionConfiguration.background — zero Library clutter)
if (payload.saveDestination === 'photos' && payload.mode === 'video') {
  const videoCandidates = payload.videoCandidates || [];
  if (videoCandidates.length === 0) {
    throw new Error('لا يوجد رابط فيديو متاح للحفظ في الصور.');
  }

  pushUiStatus({ status: 'downloading', progress: 0.06 });
  const safeName = sanitizeDiskFileId(contentId);
  const tempUri = `${FileSystem.cacheDirectory}a7_photos_${safeName}_${Date.now()}.mp4`;

  let lastErr: any = null;
  let downloadedUri: string | null = null;

  try {
    let activeCandidates = [...videoCandidates];
    for (let attempt = 0; attempt < 2; attempt++) {
      let sawExpired = false;
      for (const cand of activeCandidates) {
        try {
          const out = await downloadFileWithBackgroundSession({
            taskId: contentId,
            url: cand.url,
            headers: cand.headers,
            destUri: tempUri,
            expectedExt: 'mp4',
            mediaKind: 'video',
            minBytes: 40 * 1024,
            onProgress: (ratio, written, total) => {
              pushUiStatus({
                status: 'downloading',
                progress: Math.min(0.92, ratio * 0.92),
                writtenBytes: written,
                totalBytes: total,
              });
            },
          });
          downloadedUri = out.uri;
          break;
        } catch (err: any) {
          lastErr = err;
          if (err?.isExpiredUrl) sawExpired = true;
        }
      }
      if (downloadedUri) break;
      if (sawExpired && attempt === 0 && payload.onUrlExpired) {
        const fresh = await payload.onUrlExpired().catch(() => null);
        if (fresh?.videoCandidates?.length) {
          activeCandidates = fresh.videoCandidates;
          continue;
        }
      }
      break;
    }

    if (!downloadedUri) {
      throw lastErr || new Error('تعذر تحميل ملف الفيديو من المصدر.');
    }

    pushUiStatus({ status: 'downloading', progress: 0.96 });
    await saveLocalVideoToPhotos(downloadedUri);
    pushUiStatus({ status: 'completed', progress: 1 });

    setTimeout(() => {
      useDownloadStore.setState((s) => {
        const copy = { ...s.activeDownloads };
        delete copy[contentId];
        return { activeDownloads: copy };
      });
      this.clearActiveTaskUi(contentId);
    }, 900);

    return { savedTrack: null, savedToPhotos: true };
  } catch (error: any) {
    const msg = String(error?.message || error || 'فشل الحفظ في الصور');
    pushUiStatus({ status: 'error', progress: 0, error: msg });
    setTimeout(() => {
      useDownloadStore.setState((s) => {
        if (s.activeDownloads[contentId]?.status !== 'error') return s;
        const copy = { ...s.activeDownloads };
        delete copy[contentId];
        return { activeDownloads: copy };
      });
      if (useDownloadStore.getState().activeDownloads[contentId]?.status !== 'error') return;
      this.clearActiveTaskUi(contentId);
    }, 2500);
    throw error;
  } finally {
    await FileSystem.deleteAsync(tempUri, { idempotent: true }).catch(() => { });
    if (downloadedUri && downloadedUri !== tempUri) {
      await FileSystem.deleteAsync(downloadedUri, { idempotent: true }).catch(() => { });
    }
  }
}

// Case 1B: Save directly to iOS Files app / Share Sheet (video OR raw audio — zero Library clutter)
if (payload.saveDestination === 'files') {
  const isVideoExport = payload.mode === 'video';
  let activeCandidates: ResolvedStreamCandidate[] = isVideoExport
    ? [...(payload.videoCandidates || [])]
    : [...(payload.audioCandidates || [])];

  if (
    !isVideoExport &&
    payload.matchedYoutubeId &&
    isValidYouTubeId(payload.matchedYoutubeId)
  ) {
    pushUiStatus({ status: 'probing', progress: 0 });
    const freshProbe = await streamProbeService
      .probeAudioStream(
        {
          videoId: payload.matchedYoutubeId,
          title: payload.title,
          artist: payload.artist,
          album: payload.album,
          thumbnail: payload.thumbnail,
          duration: payload.durationMs || 180000,
        },
        'high'
      )
      .catch(() => null);
    if (freshProbe?.candidates?.length) {
      activeCandidates = [...freshProbe.candidates, ...activeCandidates];
    }
  }

  if (activeCandidates.length === 0) {
    throw new Error(
      isVideoExport
        ? 'لا يوجد رابط فيديو متاح للحفظ في الملفات.'
        : 'لا يوجد مسار صوتي متاح للحفظ في الملفات.'
    );
  }

  pushUiStatus({ status: 'downloading', progress: 0.05 });
  const safeName = sanitizeDiskFileId(contentId);
  const expectedExt: 'mp4' | 'm4a' = isVideoExport ? 'mp4' : 'm4a';
  const tempUri = `${FileSystem.cacheDirectory}a7_files_${safeName}_${Date.now()}.${expectedExt}`;

  let lastErr: any = null;
  let downloadedUri: string | null = null;
  let resolvedExt: 'm4a' | 'mp3' | 'mp4' = expectedExt;

  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      let sawExpired = false;
      for (const cand of activeCandidates) {
        try {
          const out = await downloadFileWithBackgroundSession({
            taskId: contentId,
            url: cand.url,
            headers: cand.headers,
            destUri: tempUri,
            expectedExt,
            mediaKind: isVideoExport ? 'video' : 'audio',
            minBytes: isVideoExport ? 40 * 1024 : 24 * 1024,
            onProgress: (ratio, written, total) => {
              pushUiStatus({
                status: 'downloading',
                progress: Math.min(0.94, ratio * 0.94),
                writtenBytes: written,
                totalBytes: total,
              });
            },
          });
          downloadedUri = out.uri;
          resolvedExt = out.resolvedExt;
          break;
        } catch (err: any) {
          lastErr = err;
          if (err?.isExpiredUrl) sawExpired = true;
        }
      }
      if (downloadedUri) break;
      if (sawExpired && attempt === 0 && payload.onUrlExpired) {
        const fresh = await payload.onUrlExpired().catch(() => null);
        const nextList = isVideoExport ? fresh?.videoCandidates : fresh?.audioCandidates;
        if (nextList?.length) {
          activeCandidates = nextList;
          continue;
        }
      }
      break;
    }

    if (!downloadedUri) {
      throw lastErr || new Error('تعذر تحميل الملف للحفظ في تطبيق الملفات.');
    }

    pushUiStatus({ status: 'downloading', progress: 0.96 });
    await saveLocalMediaToFilesApp(
      downloadedUri,
      payload.title,
      isVideoExport ? 'mp4' : resolvedExt
    );
    pushUiStatus({ status: 'completed', progress: 1 });

    setTimeout(() => {
      useDownloadStore.setState((s) => {
        const copy = { ...s.activeDownloads };
        delete copy[contentId];
        return { activeDownloads: copy };
      });
      this.clearActiveTaskUi(contentId);
    }, 900);

    return { savedTrack: null, savedToPhotos: false, exportedToFiles: true };
  } catch (error: any) {
    const msg = String(error?.message || error || 'فشل الحفظ في تطبيق الملفات');
    pushUiStatus({ status: 'error', progress: 0, error: msg });
    setTimeout(() => {
      useDownloadStore.setState((s) => {
        if (s.activeDownloads[contentId]?.status !== 'error') return s;
        const copy = { ...s.activeDownloads };
        delete copy[contentId];
        return { activeDownloads: copy };
      });
      if (useDownloadStore.getState().activeDownloads[contentId]?.status !== 'error') return;
      this.clearActiveTaskUi(contentId);
    }, 2500);
    throw error;
  } finally {
    await FileSystem.deleteAsync(tempUri, { idempotent: true }).catch(() => { });
    if (downloadedUri && downloadedUri !== tempUri) {
      await FileSystem.deleteAsync(downloadedUri, { idempotent: true }).catch(() => { });
    }
  }
}

// Case 2: Save to A7 Offline Library (and optionally export to Photos too when saveDestination === 'both')
const rust = getNativeMediaEngine();

this.ensureProgressSubscription();
this.activeJobMeta.set(contentId, {
  title: payload.title,
  artist: payload.artist,
  thumbnail: payload.thumbnail || '',
  mode: payload.mode,
  onProgress: payload.onProgressUpdate,
});

pushUiStatus({ status: 'downloading', progress: 0.05 });

try {
  // Seamless JS Background Adapter when native Rust bridge isn't attached (Expo Go / Dev / OTA)
  if (!rust) {
    return await this.executeJsBackgroundDownload(payload, pushUiStatus);
  }

  // Unified VideoId Handoff for Native Rust Path:
  // Probe fresh streams on matchedYoutubeId through the proven YouTube pipeline (same as SKORP - GOAT II)
  let rustAudioCandidates = payload.mode === 'video' ? [] : [...(payload.audioCandidates || [])];
  if (
    payload.mode === 'audio' &&
    payload.matchedYoutubeId &&
    isValidYouTubeId(payload.matchedYoutubeId)
  ) {
    pushUiStatus({ status: 'probing', progress: 0.08 });
    const freshProbe = await streamProbeService
      .probeAudioStream(
        {
          videoId: payload.matchedYoutubeId,
          title: payload.title,
          artist: payload.artist,
          album: payload.album,
          thumbnail: payload.thumbnail,
          duration: payload.durationMs || 180000,
        },
        'high'
      )
      .catch(() => null);
    if (freshProbe?.candidates?.length) {
      rustAudioCandidates = [...freshProbe.candidates, ...rustAudioCandidates];
    }
  }

  const request: RustDownloadRequest = {
    videoId: contentId,
    title: payload.title || 'Media',
    artist: payload.artist || 'Creator',
    album: payload.album,
    thumbnailUrl: payload.thumbnail || '',
    artworkUrl: payload.thumbnail?.startsWith('http') ? payload.thumbnail : undefined,
    mode: payload.mode,
    quality: 'high',
    durationHintMs: Math.max(1000, payload.durationMs || 180000),
    bitrateLabelHint: payload.bitrateLabel || 'Raw M4A (AAC)',
    videoQualityLabelHint: payload.videoQualityLabel,
    audioCandidates: rustAudioCandidates,
    videoCandidates: payload.mode === 'audio' ? [] : payload.videoCandidates || [],
  };

  let storedRaw: RustStoredTrack;
  try {
    storedRaw = await rust.startDownload(request);
  } catch (rustErr: any) {
    const rustMsg = String(rustErr?.message || rustErr || '');
    const isInterrupt =
      rustMsg.toLowerCase().includes('paused') || rustMsg.toLowerCase().includes('cancelled');
    if (payload.mode === 'audio' && !isInterrupt && (payload.onResolveAudioStage || payload.onAudio403Fallback)) {
      let recovered: RustStoredTrack | null = null;
      const stages: Array<1 | 2 | 3> = [1, 2, 3];
      for (const stage of stages) {
        if (!payload.onResolveAudioStage) break;
        pushUiStatus({ status: 'probing', progress: 0.1 + stage * 0.03 });
        const cands = await payload.onResolveAudioStage(stage).catch(() => []);
        if (!cands.length) continue;
        try {
          recovered = await rust.startDownload({ ...request, audioCandidates: cands });
          break;
        } catch {
          // Advance to next waterfall stage
        }
      }
      if (!recovered && payload.onAudio403Fallback) {
        const cands = await payload.onAudio403Fallback().catch(() => []);
        if (cands.length > 0) {
          recovered = await rust.startDownload({ ...request, audioCandidates: cands });
        }
      }
      if (recovered) {
        storedRaw = recovered;
      } else {
        throw rustErr;
      }
    } else {
      throw rustErr;
    }
  }
  let savedToPhotos = false;
  let exportedToFiles = false;

  if (payload.saveDestination === 'both' && storedRaw.videoLocalPath) {
    try {
      const bothRes = await saveVideoToPhotosAndFiles(storedRaw.videoLocalPath, payload.title);
      savedToPhotos = bothRes.savedToPhotos;
      exportedToFiles = bothRes.savedToFiles;
    } catch {
      // Non-fatal: file is safely persisted in A7 Library even if export failed
    }
  }

  await saveDownloadedSourceMetadata({
    videoId: contentId,
    platform: payload.platform,
    sourceUrl: payload.sourceUrl,
    contentKind: payload.contentKind,
    savedToPhotos,
    addedAtMs: Date.now(),
  });

  const savedTrack = mapRustTrackToDownloadedTrack(storedRaw);
  savedTrack.sourcePlatform = payload.platform;
  savedTrack.sourceUrl = payload.sourceUrl;
  this.cachedTracksById.set(contentId, savedTrack);
  this.pausedResolvedMeta.delete(contentId);

  const currentUid = auth.currentUser?.uid;
  if (currentUid && isValidYouTubeId(contentId)) {
    addFirebaseDownloadedCatalogItem(currentUid, {
      ...savedTrack,
      thumbnail: payload.thumbnail || savedTrack.thumbnail,
    }).catch(() => { });
  }

  await useDownloadStore.getState().loadManifest();

  setTimeout(() => {
    useDownloadStore.setState((s) => {
      const copy = { ...s.activeDownloads };
      delete copy[contentId];
      return { activeDownloads: copy };
    });
    this.clearActiveTaskUi(contentId);
  }, 900);

  return { savedTrack, savedToPhotos, exportedToFiles };
} catch (error: any) {
  const msg = String(error?.message || error || '');
  if (error?.isPaused || msg.toLowerCase().includes('paused')) {
    this.pausedResolvedMeta.set(contentId, payload);
    pushUiStatus({ status: 'paused' });
    throw Object.assign(new Error(PAUSE_SENTINEL), { isPaused: true });
  }
  if (error?.isCancelled || msg.toLowerCase().includes('cancelled')) {
    useDownloadStore.setState((s) => {
      const copy = { ...s.activeDownloads };
      delete copy[contentId];
      return { activeDownloads: copy };
    });
    this.clearActiveTaskUi(contentId);
    throw Object.assign(new Error(CANCEL_SENTINEL), { isCancelled: true });
  }

  pushUiStatus({ status: 'error', progress: 0, error: msg || 'Download failed' });
  setTimeout(() => {
    useDownloadStore.setState((s) => {
      if (s.activeDownloads[contentId]?.status !== 'error') return s;
      const copy = { ...s.activeDownloads };
      delete copy[contentId];
      return { activeDownloads: copy };
    });
    if (useDownloadStore.getState().activeDownloads[contentId]?.status !== 'error') return;
    this.clearActiveTaskUi(contentId);
  }, 2500);
  throw error;
} finally {
  this.activeJobMeta.delete(contentId);
}
  }

  async exportDownloadedVideoToPhotos(item: DownloadedTrack): Promise < void> {
  if(!item?.videoLocalUri) {
    throw new Error('لا يوجد ملف فيديو محلي لهذا العنصر.');
  }
    await saveLocalVideoToPhotos(item.videoLocalUri);
}

  async pauseDownload(videoId: string): Promise < boolean > {
  const bgPaused = await pauseBackgroundFileDownload(videoId);
  const rust = getNativeMediaEngine();
  const ok = bgPaused || (rust && videoId ? await rust.pauseDownload(videoId).catch(() => false) : false);
  if(ok) {
    const curProg = useDownloadProgressStore.getState().tasks[videoId];
    if (curProg) {
      useDownloadProgressStore.getState().pushThrottledProgress(
        videoId,
        {
          title: curProg.title,
          artist: curProg.artist,
          thumbnail: curProg.thumbnail,
          progress: curProg.progress,
          writtenBytes: curProg.writtenBytes,
          totalBytes: curProg.totalBytes,
          status: 'paused',
        },
        true
      );
    }
    useDownloadStore.setState((s) => {
      const cur = s.activeDownloads[videoId];
      if (!cur) return s;
      return {
        activeDownloads: {
          ...s.activeDownloads,
          [videoId]: { ...cur, status: 'paused' },
        },
      };
    });
  }
    return ok;
}

  async resumeDownload(videoId: string): Promise < DownloadedTrack | null > {
  if(!videoId) return null;
  const rust = getNativeMediaEngine();

  if(!rust) {
    const resumed = await resumeBackgroundFileDownload(videoId).catch(() => false);
    if (resumed) return null;
    const resolvedMeta = this.pausedResolvedMeta.get(videoId);
    if (resolvedMeta) {
      const res = await this.downloadResolvedMedia(resolvedMeta);
      return res.savedTrack;
    }
    const trackMeta = this.pausedTrackMeta.get(videoId);
    if (trackMeta) {
      return this.downloadTrack(trackMeta.track, {
        mode: trackMeta.mode,
        quality: trackMeta.quality,
      });
    }
    return null;
  }

    this.ensureProgressSubscription();
  const meta = this.pausedTrackMeta.get(videoId);
  this.activeJobMeta.set(videoId, {
    title: meta?.track.title,
    artist: meta?.track.artist,
    thumbnail: meta?.track.thumbnail || undefined,
    mode: meta?.mode || 'audio',
  });

  try {
    const res = await rust.resumePausedDownload(videoId);
    if(!res) {
      const resolvedMeta = this.pausedResolvedMeta.get(videoId);
      if (resolvedMeta) {
        const out = await this.downloadResolvedMedia(resolvedMeta);
        return out.savedTrack;
      }
      if (meta) {
        return this.downloadTrack(meta.track, { mode: meta.mode, quality: meta.quality });
      }
      return null;
    }
      const mapped = mapRustTrackToDownloadedTrack(res);
    this.cachedTracksById.set(videoId, mapped);
    this.pausedTrackMeta.delete(videoId);
    this.pausedResolvedMeta.delete(videoId);
    await useDownloadStore.getState().loadManifest();
    return mapped;
  } finally {
    this.activeJobMeta.delete(videoId);
  }
}

  async cancelDownload(videoId: string): Promise < void> {
  const rust = getNativeMediaEngine();
  this.pausedTrackMeta.delete(videoId);
  this.pausedResolvedMeta.delete(videoId);
  this.activeJobMeta.delete(videoId);
  universalDownloadQueue.cancelQueued(videoId);
  await cancelBackgroundFileDownload(videoId).catch(() => false);
  if(rust && videoId) {
  await rust.cancelDownload(videoId).catch(() => false);
}
useDownloadStore.setState((s) => {
  const copy = { ...s.activeDownloads };
  delete copy[videoId];
  return { activeDownloads: copy };
});
this.clearActiveTaskUi(videoId);
  }

  async deleteDownloadedTrack(
  videoId: string,
  removeMode: 'audio' | 'video' | 'all' = 'all'
): Promise < boolean > {
  const rust = getNativeMediaEngine();
  const rustOk = rust ? await rust.deleteDownloadedTrackMode(videoId, removeMode).catch(() => false) : false;
  const jsOk = await deleteJsFallbackTrackMode(videoId, removeMode).catch(() => false);
  const ok = rustOk || jsOk;
  if(ok) {
    if (removeMode === 'all') {
      this.cachedTracksById.delete(videoId);
      await removeDownloadedSourceMetadata([videoId]).catch(() => { });
    }
    await useDownloadStore.getState().loadManifest();
  }
    return ok;
}

  async deleteDownloadedTracksBatch(videoIds: string[]): Promise < number > {
  if(!videoIds.length) return 0;
  const rust = getNativeMediaEngine();
  const rustCount = rust ? await rust.deleteDownloadedTracksBatch(videoIds).catch(() => 0) : 0;
  const jsCount = await deleteJsFallbackTracksBatch(videoIds).catch(() => 0);
  for(const id of videoIds) {
    this.cachedTracksById.delete(id);
  }
    await removeDownloadedSourceMetadata(videoIds).catch(() => { });
  await useDownloadStore.getState().loadManifest();
  return Math.max(rustCount, jsCount);
}

  async clearAllDownloads(): Promise < boolean > {
  const rust = getNativeMediaEngine();
  const rustOk = rust ? await rust.clearAllDownloads().catch(() => false) : false;
  const jsOk = await clearAllJsFallbackTracks().catch(() => false);
  const ok = rustOk || jsOk;
  if(ok) {
    this.cachedTracksById.clear();
    await useDownloadStore.getState().loadManifest();
  }
    return ok;
}

  async getStorageUsage(): Promise < { totalBytes: number; totalMB: string; trackCount: number } > {
  const tracks = await this.getDownloadedTracks();
  const totalBytes = tracks.reduce((sum, t) => sum + (t.fileSizeBytes || 0), 0);
  return {
    totalBytes,
    totalMB: `${(totalBytes / (1024 * 1024)).toFixed(1)} MB`,
    trackCount: tracks.length,
  };
}
}

export const downloadService = new RustAudioDownloadService();

export const inspectOfflineStorage = async (): Promise<void> => {
  await downloadService.getStorageUsage().catch(() => { });
};

export function isDownloadInterruptedError(error: any): boolean {
  return Boolean(
    error?.isPaused ||
    error?.isCancelled ||
    error?.message === PAUSE_SENTINEL ||
    error?.message === CANCEL_SENTINEL
  );
}

export function downloadedTrackToQueueTrack(d: DownloadedTrack): Track {
  const mode = resolveDownloadedMediaMode(d);
  return {
    videoId: d.videoId,
    title: d.title,
    artist: d.artist,
    album: d.album,
    thumbnail: d.artworkLocalUri || d.thumbnail,
    audioUrl: d.audioLocalUri || d.videoLocalUri,
    videoUrl: d.videoLocalUri,
    offlineMode: mode,
    duration: d.duration,
    waveformPeaks: d.waveformPeaks,
    replayGainDb: d.replayGainDb,
  };
}

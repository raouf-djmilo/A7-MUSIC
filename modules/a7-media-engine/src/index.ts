import { Platform } from 'react-native';
import { requireOptionalNativeModule } from 'expo-modules-core';

export interface RustStreamCandidate {
  url: string;
  kind: 'direct' | 'hls_m4a' | 'hls_mp3';
  ext: 'm4a' | 'mp3' | 'mp4';
  qualityLabel?: string;
  headers?: Record<string, string>;
}

export interface RustDownloadRequest {
  videoId: string;
  title: string;
  artist: string;
  album?: string;
  thumbnailUrl: string;
  artworkUrl?: string;
  existingArtworkPath?: string;
  mode: 'audio' | 'video' | 'full';
  quality: 'auto' | 'high' | 'medium';
  durationHintMs: number;
  bitrateLabelHint?: string;
  videoQualityLabelHint?: string;
  audioCandidates: RustStreamCandidate[];
  videoCandidates: RustStreamCandidate[];
}

export interface RustStoredTrack {
  videoId: string;
  title: string;
  artist: string;
  album?: string | null;
  thumbnailUrl: string;
  artworkLocalPath: string;
  audioLocalPath: string;
  videoLocalPath?: string | null;
  mediaType: 'audio' | 'video' | 'full';
  durationMs: number;
  quality: 'auto' | 'high' | 'medium';
  bitrateLabel: string;
  videoQualityLabel?: string | null;
  audioSizeBytes: number;
  videoSizeBytes: number;
  fileSizeBytes: number;
  downloadedAtMs: number;
  codec: string;
  sampleRate: number;
  waveformPeaks: number[];
  integratedLufs: number;
  replayGainDb: number;
  peakLinear: number;
}

export interface RustDownloadProgressEvent {
  videoId: string;
  status: 'probing' | 'downloading' | 'analyzing' | 'paused' | 'completed' | 'error' | 'cancelled';
  progress: number;
  writtenBytes: number;
  totalBytes: number;
  mode: 'audio' | 'video' | 'full';
  errorMessage?: string | null;
}

export interface RustAudioInspection {
  isValid: boolean;
  format: string;
  codec: string;
  durationMs: number;
  sampleRate: number;
  channels: number;
  bitrateKbps: number;
  fileSizeBytes: number;
}

export interface RustAudioAnalysis {
  inspection: RustAudioInspection;
  waveformPeaks: number[];
  integratedLufs: number;
  replayGainDb: number;
  peakLinear: number;
}

export interface RustCoverPalette {
  primaryHex: string;
  secondaryHex: string;
  accentHex: string;
  topLeftHex?: string;
  topRightHex?: string;
  bottomLeftHex?: string;
  bottomRightHex?: string;
  isDark: boolean;
}

export interface RustResolvedCover {
  cacheKey: string;
  resolvedUrl: string;
  sourceKind: 'local' | 'youtube' | 'itunes' | 'direct' | 'none';
  width: number;
  height: number;
  palette?: RustCoverPalette | null;
}

export interface RustHomeCacheEntry {
  compositeKey: string;
  scopeKey: string;
  kind: string;
  payloadJson: string;
  generatedAtMs: number;
}

export interface RustStorageUsage {
  totalBytes: number;
  trackCount: number;
}

export interface RustProxyRegistration {
  streamId: string;
  upstreamUrl: string;
  headers?: Record<string, string>;
  mimeType?: string;
  contentLengthHint?: number;
}

interface A7MediaEngineNativeModule {
  getEngineVersion: () => Promise<string>;
  getProxyPort: () => Promise<number>;
  registerProxyStream: (registration: RustProxyRegistration) => Promise<string>;
  prefetchProxyStream: (streamId: string) => Promise<void>;
  unregisterProxyStream: (streamId: string) => Promise<void>;
  startDownload: (request: RustDownloadRequest) => Promise<RustStoredTrack>;
  resumePausedDownload: (videoId: string) => Promise<RustStoredTrack | null>;
  pauseDownload: (videoId: string) => Promise<boolean>;
  cancelDownload: (videoId: string) => Promise<boolean>;
  getLocalTrack: (videoId: string) => Promise<RustStoredTrack | null>;
  listDownloadedTracks: () => Promise<RustStoredTrack[]>;
  searchDownloadedTracks: (query: string, limit?: number) => Promise<RustStoredTrack[]>;
  deleteDownloadedTrackMode: (videoId: string, removeMode: 'audio' | 'video' | 'all') => Promise<boolean>;
  deleteDownloadedTracksBatch: (videoIds: string[]) => Promise<number>;
  clearAllDownloads: () => Promise<boolean>;
  getStorageUsage: () => Promise<RustStorageUsage>;
  migrateLegacyManifest: (manifestJson: string) => Promise<number>;
  pruneMissingFiles: () => Promise<number>;
  backfillTrackAnalysis: (videoId: string) => Promise<RustStoredTrack | null>;
  inspectAudioFile: (filePath: string) => Promise<RustAudioInspection>;
  analyzeAudioFile: (
    filePath: string,
    waveformBins?: number,
    skipHeavyDecode?: boolean
  ) => Promise<RustAudioAnalysis>;
  extractCoverPalette: (imagePath: string) => Promise<RustCoverPalette>;
  extractCoverPaletteSmart: (source: string, cacheKey: string) => Promise<RustCoverPalette>;
  resolveSmartCover: (
    videoId: string | null,
    thumbnailUrl: string,
    title: string,
    artist: string
  ) => Promise<RustResolvedCover>;
  getHomeCache: (compositeKey: string) => Promise<RustHomeCacheEntry | null>;
  saveHomeCache: (
    compositeKey: string,
    scopeKey: string,
    kind: string,
    payloadJson: string,
    generatedAtMs: number
  ) => Promise<boolean>;
  clearHomeCacheScope: (scopeKey: string) => Promise<number>;
  getTasteGraph: (scopeKey: string) => Promise<string | null>;
  saveTasteGraph: (
    scopeKey: string,
    graphJson: string,
    updatedAtMs: number
  ) => Promise<boolean>;
  scoreQuickPicksJson: (requestJson: string) => Promise<string>;
  rankHomeTracksJson: (requestJson: string) => Promise<string>;
  fetchHomeBundleJson: (requestJson: string) => Promise<string>;
  prewarmHomeCovers: (itemsJson: string) => Promise<number>;
  /** Native iOS URLSessionConfiguration.background file download (available in builds with Swift v2+) */
  downloadFileInBackground?: (
    taskId: string,
    url: string,
    headers: Record<string, string>,
    destPath: string
  ) => Promise<string>;
  /** Zero-reencode MP4 passthrough muxing via iOS AVAssetExportPresetPassthrough */
  muxPassthroughMp4?: (
    videoPath: string,
    audioPath: string,
    outputPath: string
  ) => Promise<string>;
  /** Reads and clears the latest URL saved by A7ShareExtension in App Group UserDefaults */
  consumeSharedUrl?: () => Promise<string | null>;
  /** Donates INSendMessageIntent so iOS promotes A7 MUSIC into top Siri Share Suggestions */
  donateShareSuggestion?: (title?: string | null) => Promise<boolean>;
  /** Hardware-accelerated iOS AVFoundation Video Clip Trimmer & Aspect Cropper (max 60s) */
  exportTrimmedVideoClip?: (
    inputPath: string,
    startSec: number,
    endSec: number,
    targetAspect: number,
    cropFit: 'fill' | 'fit',
    outputPath: string,
    separateAudioPath?: string | null
  ) => Promise<string>;
  /** Hardware-accelerated Cover Artwork + Trimmed AAC Audio -> Shareable HD MP4 Video Clip (max 60s) */
  exportCoverAudioClip?: (
    imagePath: string,
    audioPath: string,
    startSec: number,
    endSec: number,
    targetAspect: number,
    outputPath: string
  ) => Promise<string>;
  addListener?: (eventName: string, listener: (payload: any) => void) => { remove: () => void };
}

let cachedModule: A7MediaEngineNativeModule | null | undefined;

export function getNativeMediaEngine(): A7MediaEngineNativeModule | null {
  if (Platform.OS !== 'ios') return null;
  if (cachedModule !== undefined) return cachedModule;
  try {
    cachedModule = requireOptionalNativeModule<A7MediaEngineNativeModule>('A7MediaEngine');
  } catch {
    cachedModule = null;
  }
  return cachedModule ?? null;
}

export function isNativeMediaEngineAvailable(): boolean {
  return Boolean(getNativeMediaEngine());
}

export function subscribeRustDownloadProgress(
  listener: (event: RustDownloadProgressEvent) => void
): () => void {
  const mod = getNativeMediaEngine();
  if (!mod || typeof mod.addListener !== 'function') {
    return () => {};
  }
  try {
    const sub = mod.addListener('onRustDownloadProgress', (payload: any) => {
      if (payload?.videoId) {
        listener(payload as RustDownloadProgressEvent);
      }
    });
    return () => sub?.remove?.();
  } catch {
    return () => {};
  }
}

import type { ResolvedStreamCandidate } from '../../../services/streamProbeService';

export type SupportedPlatformId =
  | 'youtube'
  | 'youtube_music'
  | 'tiktok'
  | 'spotify'
  | 'twitter_x'
  | 'pinterest'
  | 'instagram'
  | 'threads'
  | 'facebook'
  | 'snapchat'
  | 'telegram'
  | 'discord'
  | 'soundcloud'
  | 'apple_music';

export type PhaseOnePlatformId =
  | 'youtube'
  | 'youtube_music'
  | 'tiktok'
  | 'spotify'
  | 'twitter_x'
  | 'pinterest';

/**
 * Classifies how the Adaptive Quality Sheet renders:
 * - 'music_only': Hides video options completely; downloads highest raw audio automatically.
 * - 'video_with_audio': Exposes all available video resolutions + Raw Audio Only extraction.
 */
export type MediaContentKind = 'music_only' | 'video_with_audio' | 'collection';

export type SaveDestination = 'library' | 'photos' | 'files' | 'both';

export type CollectionItemKind = 'album' | 'playlist' | 'ep' | 'single';

export interface ResolvedCollectionTrack {
  /** Namespaced ID: `sp_<trackId>` or `am_<trackId>` */
  contentId: string;
  trackNumber: number;
  title: string;
  artist: string;
  album?: string;
  thumbnail: string;
  /** True ONLY when `thumbnail` is the track's own individual artwork (not inherited from playlist/album cover) */
  hasOwnArtwork?: boolean;
  durationMs: number;
  sourceUrl: string;
  isrc?: string;
}

export interface ResolvedLinkCollection {
  /** Namespaced collection ID: `sp_alb_...`, `sp_pl_...`, `am_alb_...`, `am_pl_...` */
  collectionId: string;
  platform: 'spotify' | 'apple_music';
  collectionType: CollectionItemKind;
  sourceUrl: string;
  canonicalUrl: string;
  title: string;
  artist: string;
  description?: string;
  year?: string;
  coverUrl: string;
  totalDurationMs: number;
  tracks: ResolvedCollectionTrack[];
  resolvedAtMs: number;
  fromCache?: boolean;
}

export type DownloadSegmentTab = 'app_music' | 'imported' | 'videos';

export interface PlatformVisualMeta {
  id: SupportedPlatformId;
  name: string;
  nameAr: string;
  accentColor: string;
  /** Ionicons icon name */
  icon: string;
  implemented: boolean;
  defaultContentKind: MediaContentKind;
}

export interface VideoQualityVariant {
  id: string;
  label: string; // e.g., "1080p Full HD"
  shortLabel: string; // e.g., "1080p"
  height: number;
  width?: number;
  fps?: number;
  codec: 'hevc' | 'h264' | 'vp9' | 'av1' | 'mp4';
  container: 'mp4' | 'webm' | 'hls';
  iosNativeCompatible: boolean;
  hasAudio: boolean;
  needsMux: boolean;
  bitrateBps?: number;
  fileSizeBytes?: number;
  fileSizeLabel?: string;
  candidate: ResolvedStreamCandidate;
  /** Optional fallback candidates for the same resolution tier */
  fallbackCandidates?: ResolvedStreamCandidate[];
  badge?: string; // e.g., "HD • No Watermark", "Best iOS"
}

export interface RawAudioVariant {
  id: string;
  label: string; // e.g., "Raw M4A • 256 kbps"
  codec: 'aac' | 'alac' | 'flac' | 'opus' | 'mp3';
  container: 'm4a' | 'mp3' | 'mp4';
  bitrateKbps?: number;
  fileSizeBytes?: number;
  fileSizeLabel?: string;
  isStudioMaster: boolean;
  matchConfidence?: number; // 0..100 for matched tracks (Spotify -> Studio Master)
  matchMethod?: 'direct' | 'odesli' | 'isrc' | 'normalized_search' | 'soundcloud';
  matchedYoutubeId?: string;
  candidates: ResolvedStreamCandidate[];
}

export interface ResolvedLinkMedia {
  /** Namespaced unique ID (e.g., "tt_12345", "sp_4cOd", "x_987", "pin_555", or 11-char YT ID) */
  contentId: string;
  platform: SupportedPlatformId;
  sourceUrl: string;
  canonicalUrl: string;
  contentKind: MediaContentKind;

  title: string;
  artist: string;
  album?: string;
  thumbnail: string;
  durationMs: number;
  isrc?: string;

  /** Present when contentKind === 'video_with_audio' */
  videoVariants: VideoQualityVariant[];
  /** Always populated with the single best raw audio candidate stack */
  bestAudio: RawAudioVariant | null;

  /** Helpful metadata shown on the Adaptive Media Sheet */
  qualitySummary: string;
  resolvedAtMs: number;
  fromCache?: boolean;
}

export interface NormalizedUrlResult {
  rawInput: string;
  extractedUrl: string;
  cleanedUrl: string;
  finalUrl: string;
  hostname: string;
  platform: SupportedPlatformId | null;
  wasUnshortened: boolean;
}

export interface ExtractionContext {
  normalized: NormalizedUrlResult;
  signal?: AbortSignal;
  onStatus?: (messageAr: string, messageEn: string) => void;
}

export interface PlatformExtractor {
  readonly id: SupportedPlatformId;
  readonly supportedPlatforms: SupportedPlatformId[];
  canHandle(url: string, hostname: string): boolean;
  extract(ctx: ExtractionContext): Promise<ResolvedLinkMedia>;
}

export interface DownloadedSourceMetadata {
  videoId: string;
  platform: SupportedPlatformId;
  sourceUrl: string;
  contentKind: MediaContentKind;
  savedToPhotos?: boolean;
  addedAtMs: number;
}

export interface RemoteExtractorRulesConfig {
  version: number;
  updatedAt?: string;
  userAgents?: {
    mobileSafari?: string;
    desktopChrome?: string;
  };
  tikwmEndpoints?: string[];
  fxTwitterHosts?: string[];
  vxTwitterHosts?: string[];
  odesliEndpoint?: string;
  pipedInstances?: string[];
  invidiousInstances?: string[];
  cloudResolverInstances?: string[];
}

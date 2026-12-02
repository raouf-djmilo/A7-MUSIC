import type { Track } from '../../store/useAudioStore';
import type { ArtistAlbumItem } from '../youtubeMusicService';
import type { YouTubeAccountTasteProfile } from '../youtubeAccountSyncService';

export type RecommendationMode = 'google_youtube' | 'guest';

export type TasteConfidence = 'high' | 'medium' | 'cold_start';

export type HomeMoodFilter = 'all' | 'energize' | 'chill' | 'discover' | 'workout';

export type DiscoverySignalEvent =
  | 'play'
  | 'complete'
  | 'skip'
  | 'like'
  | 'unlike'
  | 'search'
  | 'artist_visit'
  | 'album_open';

export interface LearnedArtistNode {
  displayName: string;
  score: number;
  plays: number;
  completions: number;
  likes: number;
  skips: number;
  lastInteractedAt: number;
}

export interface AdjacentArtistEdge {
  displayName: string;
  discoveredFrom: string;
  weight: number;
  discoveredAt: number;
}

export interface DeepTasteGraph {
  scopeKey: string;
  artists: Record<string, LearnedArtistNode>;
  adjacentGraph: Record<string, AdjacentArtistEdge>;
  skippedTracks: Record<string, number>;
  recentSearches: Array<{ query: string; ts: number }>;
  horizonCursor: number;
  totalInteractions: number;
  updatedAt: number;
}

export interface TasteSnapshotInput {
  uid: string | null;
  activeTrack?: Track | null;
  history?: Track[];
  likedTrackIds?: string[];
  likedTracks?: Track[];
  followedArtists?: { id: string; name: string; avatar: string }[];
  youtubeTaste?: YouTubeAccountTasteProfile | null;
  skippedVideoIds?: Set<string>;
}

export interface UnifiedTasteVector {
  mode: RecommendationMode;
  scopeKey: string;
  confidence: TasteConfidence;
  artistWeights: Record<string, number>;
  topArtists: string[];
  horizonArtists: string[];
  recentQueries: string[];
  horizonCursor: number;
  seedVideoIds: string[];
  seedQueries: string[];
  familiarPool: Track[];
  excludedVideoIds: Set<string>;
  updatedAt: number;
}

export interface HomeRecommendationBatch {
  mode: RecommendationMode;
  scopeKey: string;
  tracks: Track[];
  generatedAt: number;
  seedLabel: string;
}

export type MixCoverTemplate =
  | 'editorial_portrait'
  | 'africa_kinetic'
  | 'silk_wave'
  | 'sunburst_rays'
  | 'sticky_note_pop'
  | 'minimal_orbit'
  | 'bauhaus_numeral'
  | 'daylist_aurora'
  | 'apple_radio_station'
  | 'apple_rap_brutalist'
  | 'apple_genre_minimal'
  | 'apple_radio_editorial';

export interface MixCoverSpec {
  template: MixCoverTemplate;
  palette: [string, string, string];
  accentBlob: string;
  headlineTop: string;
  headlineMain: string;
  categoryTag?: string;
  artistPortraitUri?: string | null;
  artistName?: string;
  logoColor: '#0A0C12' | '#FFFFFF';
  inkColor: '#0A0C12' | '#FFFFFF';
  logoPosition: 'top-left' | 'top-right';
  wordmarkVariant?: 'a7music' | 'music' | 'compact';
}

export interface HomeMixCollection {
  id: string;
  title: string;
  subtitle: string;
  badgeColor: string;
  cover: string | null;
  coverSpec?: MixCoverSpec;
  tracks: Track[];
  kind:
    | 'supermix'
    | 'discovery'
    | 'replay'
    | 'chill'
    | 'artist_radio'
    | 'new_music'
    | 'genre_station'
    | 'unheard_gems';
}

export interface HomeArtistRecommendation {
  name: string;
  avatar: string;
  channelId?: string;
  isOfficial?: boolean;
  badgeText?: string;
  isHorizonDiscovery?: boolean;
}

export interface HomeDashboardFeed {
  mode: RecommendationMode;
  scopeKey: string;
  mood: HomeMoodFilter;
  heroTracks: Track[];
  quickPicks: Track[];
  forYouMixes: HomeMixCollection[];
  albums: ArtistAlbumItem[];
  newReleases: ArtistAlbumItem[];
  artists: HomeArtistRecommendation[];
  musicVideos: Track[];
  playlists: ArtistAlbumItem[];
  exploreTracks: Track[];
  generatedAt: number;
  seedSummary: string;
}

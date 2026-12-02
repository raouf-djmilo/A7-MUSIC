import type { Track } from '../../../store/useAudioStore';
import type { HomeMixCollection, MixCoverSpec } from '../../../services/recommendation/types';

export type LibrarySectionRoute =
  | 'playlists'
  | 'artists'
  | 'albums'
  | 'songs'
  | 'downloaded';

export type LibrarySortMode = 'recent' | 'title' | 'artist';

export interface LibraryPlaylistItem {
  id: string;
  name: string;
  artist?: string;
  cover?: string;
  coverSpec?: MixCoverSpec;
  mixKind?: HomeMixCollection['kind'];
  tracks: Track[];
  isCustomFirebase?: boolean;
}

export interface LibraryArtistItem {
  id: string;
  name: string;
  avatar: string;
  songCount: number;
  isFollowed: boolean;
  tracks: Track[];
}

export interface LibraryAlbumItem {
  id: string;
  title: string;
  artist: string;
  cover: string;
  type: 'album' | 'single' | 'ep';
  year?: string;
  tracks: Track[];
}

export interface LibraryPalette {
  baseBg: string;
  surface: string;
  surfaceSubtle: string;
  glassBg: string;
  glassBorder: string;
  hairline: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  accent: string;
  accentSoft: string;
  activeHighlight: string;
  downloadGreen: string;
}

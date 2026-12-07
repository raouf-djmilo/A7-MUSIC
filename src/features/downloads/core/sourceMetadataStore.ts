import AsyncStorage from '@react-native-async-storage/async-storage';
import type { DownloadedTrack } from '../../../services/downloadService';
import type {
  DownloadedSourceMetadata,
  SupportedPlatformId,
} from '../types/universalDownload.types';

const SOURCE_META_STORAGE_KEY = '@a7flow_download_source_meta_v1';

let memoryMap: Record<string, DownloadedSourceMetadata> = {};
let isHydrated = false;
let hydratePromise: Promise<void> | null = null;

export async function hydrateSourceMetadataStore(): Promise<void> {
  if (isHydrated) return;
  if (hydratePromise) return hydratePromise;

  hydratePromise = (async () => {
    try {
      const raw = await AsyncStorage.getItem(SOURCE_META_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          memoryMap = parsed;
        }
      }
    } catch {
      memoryMap = {};
    } finally {
      isHydrated = true;
      hydratePromise = null;
    }
  })();

  await hydratePromise;
}

async function persistMap(): Promise<void> {
  try {
    await AsyncStorage.setItem(SOURCE_META_STORAGE_KEY, JSON.stringify(memoryMap));
  } catch {
    // Non-fatal persistence error
  }
}

export async function saveDownloadedSourceMetadata(
  meta: DownloadedSourceMetadata
): Promise<void> {
  await hydrateSourceMetadataStore();
  memoryMap[meta.videoId] = meta;
  await persistMap();
}

export async function removeDownloadedSourceMetadata(videoIds: string[]): Promise<void> {
  if (!videoIds.length) return;
  await hydrateSourceMetadataStore();
  let changed = false;
  for (const id of videoIds) {
    if (memoryMap[id]) {
      delete memoryMap[id];
      changed = true;
    }
  }
  if (changed) {
    await persistMap();
  }
}

export function getDownloadedSourceMetadataSync(
  videoId?: string | null
): DownloadedSourceMetadata | null {
  if (!videoId) return null;
  return memoryMap[videoId] || null;
}

/**
 * Infers source platform from stored metadata first, falling back cleanly
 * to namespaced content ID prefixes (`tt_`, `sp_`, `x_`, `pin_`, or 11-char YT ID).
 */
export function inferSourcePlatform(item?: DownloadedTrack | null): SupportedPlatformId | null {
  if (!item?.videoId) return null;
  const stored = memoryMap[item.videoId];
  if (stored?.platform) return stored.platform;

  const id = item.videoId;
  if (id.startsWith('tt_')) return 'tiktok';
  if (id.startsWith('sp_')) return 'spotify';
  if (id.startsWith('am_')) return 'apple_music';
  if (id.startsWith('x_')) return 'twitter_x';
  if (id.startsWith('pin_')) return 'pinterest';
  if (id.startsWith('ig_')) return 'instagram';
  if (id.startsWith('fb_')) return 'facebook';
  if (id.startsWith('sc_')) return 'soundcloud';
  if (id.startsWith('tg_')) return 'telegram';
  if (/^[a-zA-Z0-9_-]{11}$/.test(id)) return 'youtube';
  return null;
}

/**
 * Strictly separates Downloaded Music (Audio) from standalone Downloaded Videos.
 * Ensures TikTok / X / Pinterest videos NEVER leak into Music Play-All or Shuffle queues.
 */
export function isDownloadedAudioTrack(item?: DownloadedTrack | null): boolean {
  if (!item) return false;
  if (item.audioLocalUri && item.audioLocalUri.trim().length > 0) return true;
  if (!item.videoLocalUri && item.mediaType !== 'video') return true;
  return false;
}

/**
 * Identifies downloaded items that possess a playable local video file.
 */
export function isDownloadedVideoItem(item?: DownloadedTrack | null): boolean {
  if (!item) return false;
  return Boolean(item.videoLocalUri && item.videoLocalUri.trim().length > 0);
}

const IMPORTED_AUDIO_PREFIXES = ['sp_', 'am_', 'tt_', 'ig_', 'fb_', 'x_', 'pin_', 'sc_', 'tg_'];
const IMPORTED_AUDIO_PLATFORMS = new Set<SupportedPlatformId>([
  'spotify',
  'apple_music',
  'tiktok',
  'instagram',
  'facebook',
  'twitter_x',
  'pinterest',
  'soundcloud',
  'telegram',
  'threads',
  'snapchat',
  'discord',
]);

/**
 * Identifies audio tracks imported from external links (Spotify, Apple Music, TikTok/IG/FB audio, etc.).
 * Strictly excludes standalone videos (those belong in the Videos tab).
 */
export function isImportedAudioTrack(item?: DownloadedTrack | null): boolean {
  if (!item || !isDownloadedAudioTrack(item) || isDownloadedVideoItem(item)) return false;
  const id = item.videoId || '';
  if (IMPORTED_AUDIO_PREFIXES.some((prefix) => id.startsWith(prefix))) {
    return true;
  }
  const stored = memoryMap[id];
  if (stored?.platform && IMPORTED_AUDIO_PLATFORMS.has(stored.platform)) {
    return true;
  }
  if (item.sourcePlatform && IMPORTED_AUDIO_PLATFORMS.has(item.sourcePlatform)) {
    return true;
  }
  return false;
}

/**
 * Identifies native A7 App Music downloads (songs saved from inside A7 Music / YouTube,
 * including `full` audio+video downloads that contain an offline audio track).
 */
export function isAppMusicTrack(item?: DownloadedTrack | null): boolean {
  if (!item || !isDownloadedAudioTrack(item)) return false;
  return !isImportedAudioTrack(item);
}

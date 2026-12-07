import AsyncStorage from '@react-native-async-storage/async-storage';
import * as FileSystem from 'expo-file-system/legacy';
import type { DownloadedTrack } from '../../../services/downloadService';

const JS_FALLBACK_MANIFEST_KEY = '@a7flow_js_offline_manifest_v1';

/**
 * Sanitizes any contentId (e.g. `sp_4cOd...`, `am_1440...`, `pin_3YSBBuWuy`) into an
 * OS-safe filename stem. Raw media titles (which may contain `/`, `:`, Cyrillic, or Arabic)
 * are NEVER used as disk filenames.
 */
export function sanitizeDiskFileId(rawId: string): string {
  const cleaned = String(rawId || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .replace(/_+/g, '_')
    .slice(0, 64);
  return cleaned || `media_${Date.now()}`;
}

export function getJsFallbackTracksDir(): string {
  return `${FileSystem.documentDirectory}a7flow_download_music/tracks/`;
}

export async function ensureJsFallbackDirs(): Promise<void> {
  const dir = getJsFallbackTracksDir();
  const info = await FileSystem.getInfoAsync(dir);
  if (!info.exists) {
    await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
  }
}

export function buildJsFallbackMediaPath(
  contentId: string,
  ext: 'm4a' | 'mp3' | 'mp4',
  kind: 'audio' | 'video'
): string {
  const stem = sanitizeDiskFileId(contentId);
  const suffix = kind === 'audio' && ext === 'mp4' ? '_aud.mp4' : `.${ext}`;
  return `${getJsFallbackTracksDir()}${stem}${suffix}`;
}

export function buildJsFallbackArtworkPath(contentId: string): string {
  const stem = sanitizeDiskFileId(contentId);
  return `${getJsFallbackTracksDir()}${stem}_art.jpg`;
}

async function readManifestRaw(): Promise<DownloadedTrack[]> {
  try {
    const raw = await AsyncStorage.getItem(JS_FALLBACK_MANIFEST_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function writeManifestRaw(list: DownloadedTrack[]): Promise<void> {
  try {
    await AsyncStorage.setItem(JS_FALLBACK_MANIFEST_KEY, JSON.stringify(list));
  } catch {
    // Non-fatal
  }
}

export async function listJsFallbackTracks(): Promise<DownloadedTrack[]> {
  const raw = await readManifestRaw();
  if (raw.length === 0) return [];

  const valid: DownloadedTrack[] = [];
  let pruned = false;

  for (const item of raw) {
    if (!item?.videoId) {
      pruned = true;
      continue;
    }
    const audioPath = item.audioLocalUri || '';
    const videoPath = item.videoLocalUri || '';

    const [audioOk, videoOk] = await Promise.all([
      audioPath
        ? FileSystem.getInfoAsync(audioPath)
            .then((i) => i.exists)
            .catch(() => false)
        : Promise.resolve(false),
      videoPath
        ? FileSystem.getInfoAsync(videoPath)
            .then((i) => i.exists)
            .catch(() => false)
        : Promise.resolve(false),
    ]);

    if (!audioOk && !videoOk) {
      pruned = true;
      continue;
    }

    valid.push({
      ...item,
      audioLocalUri: audioOk ? audioPath : '',
      videoLocalUri: videoOk ? videoPath : undefined,
      mediaType: audioOk && videoOk ? 'full' : videoOk ? 'video' : 'audio',
    });
  }

  if (pruned) {
    await writeManifestRaw(valid);
  }

  return valid.sort((a, b) => (b.downloadedAt || 0) - (a.downloadedAt || 0));
}

export async function getJsFallbackTrack(videoId: string): Promise<DownloadedTrack | null> {
  if (!videoId) return null;
  const list = await listJsFallbackTracks();
  return list.find((t) => t.videoId === videoId) || null;
}

export async function upsertJsFallbackTrack(track: DownloadedTrack): Promise<void> {
  const list = await readManifestRaw();
  const idx = list.findIndex((t) => t.videoId === track.videoId);
  if (idx >= 0) {
    list[idx] = track;
  } else {
    list.unshift(track);
  }
  await writeManifestRaw(list);
}

export async function deleteJsFallbackTrackMode(
  videoId: string,
  removeMode: 'audio' | 'video' | 'all' = 'all'
): Promise<boolean> {
  const list = await readManifestRaw();
  const idx = list.findIndex((t) => t.videoId === videoId);
  if (idx < 0) return false;

  const target = list[idx];
  const sharedFile = Boolean(
    target.audioLocalUri && target.videoLocalUri && target.audioLocalUri === target.videoLocalUri
  );

  if (removeMode === 'all') {
    if (target.audioLocalUri) {
      await FileSystem.deleteAsync(target.audioLocalUri, { idempotent: true }).catch(() => {});
    }
    if (target.videoLocalUri && !sharedFile) {
      await FileSystem.deleteAsync(target.videoLocalUri, { idempotent: true }).catch(() => {});
    }
    if (target.artworkLocalUri) {
      await FileSystem.deleteAsync(target.artworkLocalUri, { idempotent: true }).catch(() => {});
    }
    list.splice(idx, 1);
  } else if (removeMode === 'video') {
    if (target.videoLocalUri && !sharedFile) {
      await FileSystem.deleteAsync(target.videoLocalUri, { idempotent: true }).catch(() => {});
    }
    if (!target.audioLocalUri || sharedFile) {
      if (target.videoLocalUri) {
        await FileSystem.deleteAsync(target.videoLocalUri, { idempotent: true }).catch(() => {});
      }
      list.splice(idx, 1);
    } else {
      const nextBytes = target.audioFileSizeBytes || 0;
      list[idx] = {
        ...target,
        videoLocalUri: undefined,
        videoFileSizeBytes: 0,
        mediaType: 'audio',
        fileSizeBytes: nextBytes,
        fileSizeMB: `${(nextBytes / (1024 * 1024)).toFixed(1)} MB`,
      };
    }
  } else if (removeMode === 'audio') {
    if (target.audioLocalUri && !sharedFile) {
      await FileSystem.deleteAsync(target.audioLocalUri, { idempotent: true }).catch(() => {});
    }
    if (!target.videoLocalUri || sharedFile) {
      if (target.audioLocalUri) {
        await FileSystem.deleteAsync(target.audioLocalUri, { idempotent: true }).catch(() => {});
      }
      list.splice(idx, 1);
    } else {
      const nextBytes = target.videoFileSizeBytes || 0;
      list[idx] = {
        ...target,
        audioLocalUri: '',
        audioFileSizeBytes: 0,
        mediaType: 'video',
        fileSizeBytes: nextBytes,
        fileSizeMB: `${(nextBytes / (1024 * 1024)).toFixed(1)} MB`,
      };
    }
  }

  await writeManifestRaw(list);
  return true;
}

export async function deleteJsFallbackTracksBatch(videoIds: string[]): Promise<number> {
  let deleted = 0;
  for (const id of videoIds) {
    const ok = await deleteJsFallbackTrackMode(id, 'all');
    if (ok) deleted += 1;
  }
  return deleted;
}

export async function clearAllJsFallbackTracks(): Promise<boolean> {
  const list = await readManifestRaw();
  for (const item of list) {
    if (item.audioLocalUri) {
      await FileSystem.deleteAsync(item.audioLocalUri, { idempotent: true }).catch(() => {});
    }
    if (item.videoLocalUri) {
      await FileSystem.deleteAsync(item.videoLocalUri, { idempotent: true }).catch(() => {});
    }
    if (item.artworkLocalUri) {
      await FileSystem.deleteAsync(item.artworkLocalUri, { idempotent: true }).catch(() => {});
    }
  }
  await writeManifestRaw([]);
  return true;
}

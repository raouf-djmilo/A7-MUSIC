import * as FileSystem from 'expo-file-system/legacy';
import * as MediaLibrary from 'expo-media-library/legacy';
import * as Sharing from 'expo-sharing';
import { Share } from 'react-native';
import { buildExactDownloadHeaders } from '../downloads/core/mediaExportService';

const SHARE_EXPORT_DIR = `${FileSystem.cacheDirectory || ''}a7_share_exports/`;
const SHARE_MEDIA_CACHE_DIR = `${FileSystem.cacheDirectory || ''}a7_share_media/`;

function sanitizeReadableFilename(rawTitle: string | undefined, fallback = 'A7 Music'): string {
  const cleaned = (rawTitle || '')
    .replace(/[\\/:*?"<>|\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 56);
  return cleaned ? `${cleaned} - A7 Music` : fallback;
}

export function normalizeLocalFileUri(uri: string): string {
  const trimmed = (uri || '').trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('file://') || trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    return trimmed;
  }
  return `file://${trimmed}`;
}

async function ensureDirExists(dirUri: string): Promise<void> {
  if (!dirUri) return;
  const info = await FileSystem.getInfoAsync(dirUri).catch(() => ({ exists: false }));
  if (!info.exists) {
    await FileSystem.makeDirectoryAsync(dirUri, { intermediates: true });
  }
}

async function pruneOldCacheFiles(dirUri: string, maxFiles = 6): Promise<void> {
  try {
    const names = await FileSystem.readDirectoryAsync(dirUri);
    if (names.length <= maxFiles) return;
    const withMeta = await Promise.all(
      names.map(async (name) => {
        const full = `${dirUri}${name}`;
        const info = await FileSystem.getInfoAsync(full).catch(() => null);
        return {
          full,
          mtime: info && 'modificationTime' in info ? Number(info.modificationTime || 0) : 0,
        };
      })
    );
    withMeta.sort((a, b) => a.mtime - b.mtime);
    const excess = withMeta.slice(0, Math.max(0, withMeta.length - maxFiles));
    await Promise.all(
      excess.map((item) => FileSystem.deleteAsync(item.full, { idempotent: true }).catch(() => {}))
    );
  } catch {
    // Non-fatal cache housekeeping
  }
}

/**
 * Copies any captured ViewShot PNG, exported MP4, or M4A audio clip into a clean readable
 * filename (`<Title> - A7 Music.png / .mp4 / .m4a`) so iOS Share Sheet never displays raw UUIDs.
 */
export async function copyToCleanShareFile(
  sourceUri: string,
  trackTitle: string | undefined,
  ext: 'png' | 'mp4' | 'm4a'
): Promise<string> {
  const normalizedSrc = normalizeLocalFileUri(sourceUri);
  if (!normalizedSrc) {
    throw new Error('Missing export source file.');
  }

  const srcInfo = await FileSystem.getInfoAsync(normalizedSrc);
  if (!srcInfo.exists) {
    throw new Error('Export file could not be read from device storage.');
  }

  if (!FileSystem.cacheDirectory) {
    return normalizedSrc;
  }

  await ensureDirExists(SHARE_EXPORT_DIR);
  const safeBase = sanitizeReadableFilename(
    trackTitle,
    ext === 'mp4' ? 'A7 Video Clip' : ext === 'm4a' ? 'A7 Audio Clip' : 'A7 Music Card'
  );
  const destUri = `${SHARE_EXPORT_DIR}${safeBase}.${ext}`;

  if (normalizedSrc !== destUri) {
    await FileSystem.deleteAsync(destUri, { idempotent: true }).catch(() => {});
    await FileSystem.copyAsync({ from: normalizedSrc, to: destUri });
  }

  pruneOldCacheFiles(SHARE_EXPORT_DIR, 6).catch(() => {});
  return destUri;
}

/**
 * Saves an exported Share Studio 4K PNG card or MP4 video clip directly into iPhone Photos.
 * Uses `expo-media-library/legacy` with `writeOnly = true` (Add-Only permission on iOS).
 */
export async function saveShareAssetToPhotos(
  sourceUri: string,
  trackTitle: string | undefined,
  ext: 'png' | 'mp4',
  isAr: boolean
): Promise<string> {
  const cleanUri = await copyToCleanShareFile(sourceUri, trackTitle, ext);
  const check = await FileSystem.getInfoAsync(cleanUri);
  if (!check.exists) {
    throw new Error(isAr ? 'الملف غير موجود للحفظ.' : 'Exported file is missing.');
  }

  const perm = await MediaLibrary.requestPermissionsAsync(true);
  const accessDenied = !perm.granted && perm.accessPrivileges === 'none';
  if (accessDenied) {
    const deniedErr = new Error(
      isAr
        ? 'يرجى السماح لتطبيق A7 MUSIC بإضافة الصور والفيديوهات إلى معرض الصور من إعدادات iPhone.'
        : 'Please allow A7 MUSIC to add photos and videos in iPhone Settings > Privacy > Photos.'
    );
    (deniedErr as any).isPermissionDenied = true;
    throw deniedErr;
  }

  try {
    await MediaLibrary.saveToLibraryAsync(cleanUri);
  } catch (primaryErr) {
    try {
      await MediaLibrary.createAssetAsync(cleanUri);
    } catch {
      throw primaryErr;
    }
  }

  return cleanUri;
}

/**
 * Opens the native iOS Share Sheet (`UIActivityViewController`) with a cleanly named file.
 */
export async function openNativeIosShareSheet(
  sourceUri: string,
  opts: {
    trackTitle?: string;
    ext: 'png' | 'mp4' | 'm4a';
    fallbackMessage?: string;
    isAr: boolean;
  }
): Promise<void> {
  const cleanUri = await copyToCleanShareFile(sourceUri, opts.trackTitle, opts.ext);
  const mimeType =
    opts.ext === 'mp4' ? 'video/mp4' : opts.ext === 'm4a' ? 'audio/mp4' : 'image/png';
  const uti =
    opts.ext === 'mp4'
      ? 'public.mpeg-4'
      : opts.ext === 'm4a'
        ? 'public.mpeg-4-audio'
        : 'public.png';

  const canShare = await Sharing.isAvailableAsync();
  if (canShare) {
    await Sharing.shareAsync(cleanUri, {
      mimeType,
      UTI: uti,
      dialogTitle: opts.isAr ? 'مشاركة من A7 Music' : 'Share from A7 Music',
    });
    return;
  }

  await Share.share({
    url: cleanUri,
    message: opts.fallbackMessage || opts.trackTitle || 'A7 Music',
  });
}

/**
 * Downloads an online probed MP4 or M4A stream into temporary cache on-demand (with live progress).
 * Caches by key so repeated Share/Save taps don't re-download!
 */
export async function materializeOnlineMediaForShare(
  mediaUrl: string,
  headers: Record<string, string> | undefined,
  cacheTag: string,
  ext: 'mp4' | 'm4a',
  onProgress?: (ratio: number) => void
): Promise<string> {
  if (mediaUrl.startsWith('file://')) {
    onProgress?.(1);
    return mediaUrl;
  }
  if (!FileSystem.cacheDirectory) {
    throw new Error('Cache directory unavailable.');
  }

  await ensureDirExists(SHARE_MEDIA_CACHE_DIR);
  const safeId = (cacheTag || 'clip').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 36);
  const destUri = `${SHARE_MEDIA_CACHE_DIR}${safeId}.${ext}`;

  const existing = await FileSystem.getInfoAsync(destUri).catch(() => null);
  if (existing?.exists && 'size' in existing && Number(existing.size || 0) > 64 * 1024) {
    onProgress?.(1);
    return destUri;
  }

  const exactHeaders = buildExactDownloadHeaders(mediaUrl, headers);
  const resumable = FileSystem.createDownloadResumable(
    mediaUrl,
    destUri,
    { headers: exactHeaders },
    (evt) => {
      if (evt.totalBytesExpectedToWrite > 0) {
        onProgress?.(Math.min(0.98, evt.totalBytesWritten / evt.totalBytesExpectedToWrite));
      }
    }
  );

  const res = await resumable.downloadAsync();
  if (!res || (res.status !== 200 && res.status !== 206)) {
    await FileSystem.deleteAsync(destUri, { idempotent: true }).catch(() => {});
    throw new Error(`Stream download failed (HTTP ${res?.status ?? 'error'}).`);
  }

  const downloadedInfo = await FileSystem.getInfoAsync(destUri).catch(() => null);
  if (!downloadedInfo?.exists || !('size' in downloadedInfo) || Number(downloadedInfo.size || 0) < 32 * 1024) {
    await FileSystem.deleteAsync(destUri, { idempotent: true }).catch(() => {});
    throw new Error('Downloaded media file was empty or invalid.');
  }

  pruneOldCacheFiles(SHARE_MEDIA_CACHE_DIR, 4).catch(() => {});
  onProgress?.(1);
  return destUri;
}

export async function materializeOnlineVideoForShare(
  videoUrl: string,
  headers: Record<string, string> | undefined,
  trackId: string,
  onProgress?: (ratio: number) => void
): Promise<string> {
  return materializeOnlineMediaForShare(videoUrl, headers, `vid_${trackId}`, 'mp4', onProgress);
}

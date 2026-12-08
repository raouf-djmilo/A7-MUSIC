import * as FileSystem from 'expo-file-system/legacy';
import * as MediaLibrary from 'expo-media-library/legacy';
import * as Sharing from 'expo-sharing';
import { Platform } from 'react-native';
import { getDefaultMobileHeaders } from '../extractors/baseExtractor';

export interface BackgroundDownloadOutput {
  uri: string;
  mimeType: string | null;
  status: number;
  resolvedExt: 'm4a' | 'mp3' | 'mp4';
  sizeBytes: number;
}

export interface BackgroundDownloadError extends Error {
  statusCode?: number;
  isExpiredUrl?: boolean;
  isPaused?: boolean;
  isCancelled?: boolean;
}

const activeResumables = new Map<string, FileSystem.DownloadResumable>();
const activeFetchControllers = new Map<string, AbortController>();

const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function uint8ArrayToBase64(bytes: Uint8Array): string {
  const len = bytes.length;
  const parts: string[] = [];
  // MUST be an exact multiple of 3 so '=' padding only ever appears at the very end!
  const chunkLimit = 3 * 12288; // 36,864 bytes
  for (let offset = 0; offset < len; offset += chunkLimit) {
    const end = Math.min(offset + chunkLimit, len);
    let out = '';
    for (let i = offset; i < end; i += 3) {
      const a = bytes[i];
      const b = i + 1 < end ? bytes[i + 1] : 0;
      const c = i + 2 < end ? bytes[i + 2] : 0;
      const triplet = (a << 16) | (b << 8) | c;
      out += BASE64_CHARS[(triplet >> 18) & 63];
      out += BASE64_CHARS[(triplet >> 12) & 63];
      out += i + 1 < end ? BASE64_CHARS[(triplet >> 6) & 63] : '=';
      out += i + 2 < end ? BASE64_CHARS[triplet & 63] : '=';
    }
    parts.push(out);
  }
  return parts.join('');
}

/**
 * Resolves the true container extension strictly from server `Content-Type` header
 * (e.g. `audio/mp4` / `audio/aac` -> `.m4a`, `audio/mpeg` -> `.mp3`, `video/mp4` -> `.mp4`).
 * Prevents AAC audio streams from ever being saved with a mismatched `.mp3` extension on iOS.
 */
export function resolveExtensionFromContentType(
  contentType?: string | null,
  fallbackExt: 'm4a' | 'mp3' | 'mp4' = 'm4a',
  mediaKind: 'audio' | 'video' = 'audio'
): 'm4a' | 'mp3' | 'mp4' {
  const ct = (contentType || '').toLowerCase().split(';')[0].trim();
  if (!ct) return fallbackExt;

  if (
    ct === 'audio/mp4' ||
    ct === 'audio/x-m4a' ||
    ct === 'audio/m4a' ||
    ct === 'audio/aac' ||
    ct === 'audio/aacp' ||
    ct === 'audio/mp4a-latm'
  ) {
    return 'm4a';
  }
  if (ct === 'audio/mpeg' || ct === 'audio/mp3' || ct === 'audio/x-mpeg') {
    return 'mp3';
  }
  if (ct === 'video/mp4' || ct === 'video/quicktime' || ct === 'video/x-m4v') {
    return mediaKind === 'audio' && fallbackExt === 'm4a' ? 'm4a' : 'mp4';
  }
  return fallbackExt;
}

function swapFileExtension(uri: string, targetExt: 'm4a' | 'mp3' | 'mp4', mediaKind: 'audio' | 'video'): string {
  const targetSuffix = mediaKind === 'audio' && targetExt === 'mp4' ? '_aud.mp4' : `.${targetExt}`;
  return uri.replace(/(?:_aud\.mp4|\.(?:m4a|mp3|mp4|tmp|part))$/i, targetSuffix);
}

/**
 * Saves a local video file (file://...mp4) directly into iPhone Photos (Camera Roll).
 * Uses write-only permission on iOS so user isn't prompted for full library read access.
 */
export async function saveLocalVideoToPhotos(localUri: string): Promise<void> {
  if (!localUri) {
    throw new Error('لا يوجد ملف فيديو محلي لحفظه.');
  }

  const normalizedUri = localUri.startsWith('file://') ? localUri : `file://${localUri}`;
  const info = await FileSystem.getInfoAsync(normalizedUri);
  if (!info.exists) {
    throw new Error('ملف الفيديو غير موجود على الجهاز.');
  }

  const perm = await MediaLibrary.requestPermissionsAsync(true);
  if (!perm.granted && perm.accessPrivileges === 'none') {
    throw new Error(
      'يرجى السماح لتطبيق A7 MUSIC بإضافة الفيديوهات إلى معرض الصور من إعدادات iPhone.'
    );
  }

  await MediaLibrary.saveToLibraryAsync(normalizedUri);
}

const FILES_APP_DIR_NAME = 'A7_Downloads';

function sanitizeExportFilename(rawTitle?: string, fallback = 'A7_Media'): string {
  const cleaned = (rawTitle || fallback)
    .replace(/[\\/:*?"<>|\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 68);
  return cleaned || fallback;
}

export interface SaveToFilesResult {
  filesUri: string;
  fileName: string;
}

/**
 * Saves a downloaded video or audio file permanently into the app's Files-exposed
 * Documents folder (`Files -> On My iPhone -> A7 MUSIC -> A7_Downloads`).
 * Works seamlessly with `UIFileSharingEnabled` & `LSSupportsOpeningDocumentsInPlace` in app.json.
 */
export async function saveLocalMediaToFilesApp(
  localUri: string,
  suggestedTitle?: string,
  ext: 'mp4' | 'm4a' | 'mp3' = 'mp4'
): Promise<SaveToFilesResult> {
  if (!localUri) {
    throw new Error('لا يوجد ملف محلي لحفظه في الملفات.');
  }

  const normalizedUri = localUri.startsWith('file://') ? localUri : `file://${localUri}`;
  const srcInfo = await FileSystem.getInfoAsync(normalizedUri);
  if (!srcInfo.exists) {
    throw new Error('الملف غير موجود على الجهاز.');
  }

  const docsBase = FileSystem.documentDirectory;
  if (!docsBase) {
    throw new Error('مجلد المستندات غير متاح على هذا الجهاز.');
  }

  const exportDir = `${docsBase}${FILES_APP_DIR_NAME}/`;
  const dirInfo = await FileSystem.getInfoAsync(exportDir);
  if (!dirInfo.exists) {
    await FileSystem.makeDirectoryAsync(exportDir, { intermediates: true });
  }

  const baseName = sanitizeExportFilename(suggestedTitle, ext === 'mp4' ? 'A7_Video' : 'A7_Audio');
  let fileName = `${baseName}.${ext}`;
  let destUri = `${exportDir}${fileName}`;

  const existing = await FileSystem.getInfoAsync(destUri);
  if (existing.exists) {
    const suffix = Date.now().toString(36).slice(-4);
    fileName = `${baseName}_${suffix}.${ext}`;
    destUri = `${exportDir}${fileName}`;
  }

  await FileSystem.copyAsync({ from: normalizedUri, to: destUri });
  return { filesUri: destUri, fileName };
}

export interface SaveToBothResult {
  savedToPhotos: boolean;
  savedToFiles: boolean;
  filesUri?: string;
  fileName?: string;
  photosError?: string;
  filesError?: string;
}

/**
 * Dual-destination Video Export (`Both`):
 * Saves a copy directly to iPhone Photos (Camera Roll) AND a copy to the iOS Files app
 * (`On My iPhone -> A7 MUSIC -> A7_Downloads`) in one single operation.
 */
export async function saveVideoToPhotosAndFiles(
  localUri: string,
  suggestedTitle?: string
): Promise<SaveToBothResult> {
  const [photosRes, filesRes] = await Promise.allSettled([
    saveLocalVideoToPhotos(localUri),
    saveLocalMediaToFilesApp(localUri, suggestedTitle, 'mp4'),
  ]);

  const savedToPhotos = photosRes.status === 'fulfilled';
  const savedToFiles = filesRes.status === 'fulfilled';

  if (!savedToPhotos && !savedToFiles) {
    const pMsg = photosRes.status === 'rejected' ? String(photosRes.reason?.message || photosRes.reason) : '';
    const fMsg = filesRes.status === 'rejected' ? String(filesRes.reason?.message || filesRes.reason) : '';
    throw new Error(pMsg || fMsg || 'تعذر حفظ الفيديو في الصور والملفات.');
  }

  return {
    savedToPhotos,
    savedToFiles,
    filesUri: filesRes.status === 'fulfilled' ? filesRes.value.filesUri : undefined,
    fileName: filesRes.status === 'fulfilled' ? filesRes.value.fileName : undefined,
    photosError: photosRes.status === 'rejected' ? String(photosRes.reason?.message || photosRes.reason) : undefined,
    filesError: filesRes.status === 'rejected' ? String(filesRes.reason?.message || filesRes.reason) : undefined,
  };
}

/**
 * Opens the native iOS Share Sheet for any downloaded audio or video file.
 */
export async function shareLocalMediaFile(localUri: string, mimeType = 'video/mp4'): Promise<void> {
  const normalizedUri = localUri.startsWith('file://') ? localUri : `file://${localUri}`;
  const available = await Sharing.isAvailableAsync();
  if (!available) {
    throw new Error('المشاركة غير متاحة على هذا الجهاز.');
  }
  await Sharing.shareAsync(normalizedUri, {
    mimeType,
    UTI: mimeType.startsWith('video') ? 'public.mpeg-4' : 'public.mpeg-4-audio',
  });
}

/**
 * Deduplicates HTTP headers case-insensitively while preserving the exact User-Agent
 * (plus Origin/Referer/Accept) passed by the extractor so googlevideo.com never receives
 * iOS CFNetwork default UA or colliding lowercase/uppercase header keys.
 */
export function buildExactDownloadHeaders(
  url: string,
  customHeaders?: Record<string, string>
): Record<string, string> {
  const defaults = getDefaultMobileHeaders();
  const out: Record<string, string> = {};
  const lowerKeys = new Set<string>();

  // 1) Custom extractor headers ALWAYS take top precedence verbatim
  if (customHeaders) {
    for (const [k, v] of Object.entries(customHeaders)) {
      if (!k || typeof v !== 'string' || !v.trim()) continue;
      out[k] = v;
      lowerKeys.add(k.toLowerCase());
    }
  }

  // 2) Fill safe defaults only when extractor did not specify them
  if (!lowerKeys.has('user-agent')) {
    out['User-Agent'] = defaults['User-Agent'];
    lowerKeys.add('user-agent');
  }
  if (!lowerKeys.has('accept')) {
    out['Accept'] = '*/*';
    lowerKeys.add('accept');
  }

  // 3) Only attach Origin & Referer for googlevideo.com when the stream is NOT a native mobile client
  // (Native IOS/ANDROID_VR clients do NOT send web Origin/Referer; TVHTML5/WEB clients do)
  if (url.includes('googlevideo.com')) {
    const isNativeMobileClient =
      /[?&]c=(?:IOS|ANDROID|ANDROID_VR)\b/i.test(url) ||
      /com\.google\.(?:ios|android)\.youtube/i.test(out['User-Agent'] || '');
    if (!isNativeMobileClient) {
      if (!lowerKeys.has('origin')) out['Origin'] = 'https://www.youtube.com';
      if (!lowerKeys.has('referer')) out['Referer'] = 'https://www.youtube.com/';
    }
  }

  return out;
}

/**
 * Same-Session Chunked `fetch()` Downloader (Anti-IPv6/IPv4 Mismatch on LTE):
 * Uses React Native's exact same `NSURLSession` / IP family that ran InnerTube + preflight,
 * fetching audio in 512KB Range chunks (matching YouTube's native DASH player) so
 * `googlevideo.com` NEVER sees an IPv4/IPv6 mismatch or CFNetwork header rewrite.
 */
export async function downloadAudioViaUnifiedFetchSession(params: {
  taskId: string;
  url: string;
  headers?: Record<string, string>;
  destUri: string;
  expectedExt?: 'm4a' | 'mp3' | 'mp4';
  minBytes?: number;
  maxBytes?: number;
  onProgress?: (progress: number, writtenBytes: number, totalBytes: number) => void;
}): Promise<BackgroundDownloadOutput> {
  const {
    taskId,
    url,
    headers,
    destUri,
    expectedExt = 'm4a',
    minBytes = 24 * 1024,
    maxBytes = 32 * 1024 * 1024,
    onProgress,
  } = params;

  const mergedHeaders = buildExactDownloadHeaders(url, headers);
  const controller = new AbortController();
  activeFetchControllers.set(taskId, controller);

  const CHUNK_SIZE = 512 * 1024; // 512 KB per Range request
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  let receivedBytes = 0;
  let serverContentType: string | null = null;

  try {
    // Chunk 0: Range bytes=0-524287
    const firstRes = await fetch(url, {
      method: 'GET',
      signal: controller.signal,
      headers: {
        ...mergedHeaders,
        Range: `bytes=0-${CHUNK_SIZE - 1}`,
      },
    });

    if (!firstRes.ok) {
      const err: BackgroundDownloadError = new Error(`فشل التحميل من المصدر (HTTP ${firstRes.status}).`);
      err.statusCode = firstRes.status;
      err.isExpiredUrl = firstRes.status === 403 || firstRes.status === 410;
      throw err;
    }

    serverContentType = firstRes.headers.get('content-type');
    if (serverContentType && serverContentType.toLowerCase().includes('text/html')) {
      const err: BackgroundDownloadError = new Error('أعاد الخادم صفحة ويب بدلاً من ملف الصوت.');
      err.isExpiredUrl = true;
      throw err;
    }

    const firstBuf = new Uint8Array(await firstRes.arrayBuffer());
    chunks.push(firstBuf);
    receivedBytes += firstBuf.byteLength;

    // Parse total size from Content-Range ("bytes 0-524287/3842100") or Content-Length
    const contentRange = firstRes.headers.get('content-range') || '';
    const rangeMatch = contentRange.match(/\/(\d+)$/);
    if (rangeMatch?.[1]) {
      totalBytes = Number(rangeMatch[1]);
    } else if (firstRes.status === 200) {
      // Server ignored Range and returned the full file in chunk 0
      totalBytes = firstBuf.byteLength;
    } else {
      const cl = Number(firstRes.headers.get('content-length') || 0);
      totalBytes = cl > firstBuf.byteLength ? cl : firstBuf.byteLength;
    }

    if (totalBytes > maxBytes) {
      throw new Error('حجم الملف أكبر من حد التنزيل السريع.');
    }

    onProgress?.(
      totalBytes > 0 ? Math.min(0.95, receivedBytes / totalBytes) : 0.2,
      receivedBytes,
      totalBytes
    );

    // Stream remaining chunks using exact same session + Range headers
    while (firstRes.status === 206 && receivedBytes < totalBytes) {
      if (controller.signal.aborted) {
        const err: BackgroundDownloadError = new Error('Download paused or cancelled');
        err.isPaused = true;
        throw err;
      }

      const rangeStart = receivedBytes;
      const rangeEnd = Math.min(rangeStart + CHUNK_SIZE - 1, totalBytes - 1);
      const chunkRes = await fetch(url, {
        method: 'GET',
        signal: controller.signal,
        headers: {
          ...mergedHeaders,
          Range: `bytes=${rangeStart}-${rangeEnd}`,
        },
      });

      if (!chunkRes.ok) {
        const err: BackgroundDownloadError = new Error(`فشل التحميل من المصدر (HTTP ${chunkRes.status}).`);
        err.statusCode = chunkRes.status;
        err.isExpiredUrl = chunkRes.status === 403 || chunkRes.status === 410;
        throw err;
      }

      const part = new Uint8Array(await chunkRes.arrayBuffer());
      if (part.byteLength === 0) break;
      chunks.push(part);
      receivedBytes += part.byteLength;
      onProgress?.(
        Math.min(0.96, receivedBytes / Math.max(totalBytes, receivedBytes)),
        receivedBytes,
        totalBytes
      );
    }

    if (receivedBytes < minBytes) {
      const err: BackgroundDownloadError = new Error('الملف الذي تم تنزيله غير مكتمل أو تالف.');
      err.isExpiredUrl = true;
      throw err;
    }

    // Merge chunks and persist directly to disk with locked Content-Type extension
    const combined = new Uint8Array(receivedBytes);
    let offset = 0;
    for (const part of chunks) {
      combined.set(part, offset);
      offset += part.byteLength;
    }

    const resolvedExt = resolveExtensionFromContentType(serverContentType, expectedExt, 'audio');
    const finalUri = swapFileExtension(destUri, resolvedExt, 'audio');
    const base64Data = uint8ArrayToBase64(combined);

    await FileSystem.writeAsStringAsync(finalUri, base64Data, {
      encoding: FileSystem.EncodingType.Base64,
    });

    return {
      uri: finalUri,
      mimeType: serverContentType,
      status: 200,
      resolvedExt,
      sizeBytes: receivedBytes,
    };
  } catch (err: any) {
    if (controller.signal.aborted) {
      const pauseErr: BackgroundDownloadError = new Error('Download paused or cancelled');
      pauseErr.isPaused = true;
      throw pauseErr;
    }
    throw err;
  } finally {
    activeFetchControllers.delete(taskId);
  }
}

/**
 * Downloads a direct media file using native iOS `URLSessionConfiguration.background`
 * (`FileSystemSessionType.BACKGROUND`), preserving exact extractor headers.
 * If iOS background daemon (`nsurlsessiond`) receives HTTP 403 on a header-locked CDN
 * (e.g. `googlevideo.com`), automatically retries once with `FileSystemSessionType.FOREGROUND`
 * so verbatim `User-Agent` / `Origin` / `Referer` headers are honored 100%.
 */
export async function downloadFileWithBackgroundSession(params: {
  taskId: string;
  url: string;
  headers?: Record<string, string>;
  destUri: string;
  expectedExt?: 'm4a' | 'mp3' | 'mp4';
  mediaKind?: 'audio' | 'video';
  minBytes?: number;
  onProgress?: (progress: number, writtenBytes: number, totalBytes: number) => void;
}): Promise<BackgroundDownloadOutput> {
  const {
    taskId,
    url,
    headers,
    destUri,
    expectedExt = 'm4a',
    mediaKind = 'audio',
    minBytes = 24 * 1024,
    onProgress,
  } = params;

  const mergedHeaders = buildExactDownloadHeaders(url, headers);
  const isGoogleVideo = url.includes('googlevideo.com');

  // For header-locked googlevideo.com URLs on iOS, try FOREGROUND first (guarantees exact custom User-Agent
  // without nsurlsessiond rewriting it to CFNetwork), otherwise use true BACKGROUND URLSession first.
  const sessionModes: Array<FileSystem.FileSystemSessionType | undefined> =
    Platform.OS === 'ios'
      ? isGoogleVideo
        ? [FileSystem.FileSystemSessionType.FOREGROUND, FileSystem.FileSystemSessionType.BACKGROUND]
        : [FileSystem.FileSystemSessionType.BACKGROUND, FileSystem.FileSystemSessionType.FOREGROUND]
      : [undefined];

  let result: FileSystem.FileSystemDownloadResult | undefined;

  for (let modeIdx = 0; modeIdx < sessionModes.length; modeIdx++) {
    const sessionType = sessionModes[modeIdx];
    const resumable = FileSystem.createDownloadResumable(
      url,
      destUri,
      {
        headers: mergedHeaders,
        ...(sessionType !== undefined ? { sessionType } : {}),
      },
      (dlProg) => {
        const written = dlProg.totalBytesWritten || 0;
        const expected = dlProg.totalBytesExpectedToWrite || 0;
        if (written <= 0) return;
        const ratio =
          expected > 0
            ? Math.min(0.99, Math.max(0.01, written / expected))
            : Math.min(0.88, written / (written + 2 * 1024 * 1024));
        onProgress?.(ratio, written, expected);
      }
    );

    activeResumables.set(taskId, resumable);
    try {
      result = await resumable.downloadAsync();
    } finally {
      activeResumables.delete(taskId);
    }

    if (!result) {
      const err: BackgroundDownloadError = new Error('Download paused or cancelled');
      err.isPaused = true;
      throw err;
    }

    // If first session mode returned 403/401, seamlessly retry with the alternate iOS session mode
    if (
      (result.status === 403 || result.status === 401) &&
      modeIdx < sessionModes.length - 1
    ) {
      await FileSystem.deleteAsync(result.uri, { idempotent: true }).catch(() => {});
      continue;
    }
    break;
  }

  if (!result) {
    const err: BackgroundDownloadError = new Error('Download paused or cancelled');
    err.isPaused = true;
    throw err;
  }

  if (result.status && result.status >= 400) {
    await FileSystem.deleteAsync(result.uri, { idempotent: true }).catch(() => {});
    const err: BackgroundDownloadError = new Error(`فشل التحميل من المصدر (HTTP ${result.status}).`);
    err.statusCode = result.status;
    err.isExpiredUrl = result.status === 403 || result.status === 410;
    throw err;
  }

  const serverContentType =
    result.headers?.['Content-Type'] ||
    result.headers?.['content-type'] ||
    result.mimeType ||
    null;

  // Reject HTML error pages accidentally returned with HTTP 200
  if (serverContentType && serverContentType.toLowerCase().includes('text/html')) {
    await FileSystem.deleteAsync(result.uri, { idempotent: true }).catch(() => {});
    const err: BackgroundDownloadError = new Error('أعاد الخادم صفحة ويب بدلاً من ملف الوسائط.');
    err.isExpiredUrl = true;
    throw err;
  }

  const info = await FileSystem.getInfoAsync(result.uri);
  const sizeBytes = info.exists && 'size' in info ? Number(info.size) || 0 : 0;
  if (sizeBytes < minBytes) {
    await FileSystem.deleteAsync(result.uri, { idempotent: true }).catch(() => {});
    const err: BackgroundDownloadError = new Error('الملف الذي تم تنزيله غير مكتمل أو تالف.');
    err.isExpiredUrl = true;
    throw err;
  }

  // Lock disk filename extension to actual server Content-Type
  const resolvedExt = resolveExtensionFromContentType(serverContentType, expectedExt, mediaKind);
  let finalUri = result.uri;
  const desiredUri = swapFileExtension(result.uri, resolvedExt, mediaKind);

  if (desiredUri !== result.uri) {
    await FileSystem.deleteAsync(desiredUri, { idempotent: true }).catch(() => {});
    await FileSystem.moveAsync({ from: result.uri, to: desiredUri });
    finalUri = desiredUri;
  }

  return {
    uri: finalUri,
    mimeType: serverContentType,
    status: result.status || 200,
    resolvedExt,
    sizeBytes,
  };
}

export async function pauseBackgroundFileDownload(taskId: string): Promise<boolean> {
  const fetchCtrl = activeFetchControllers.get(taskId);
  if (fetchCtrl) {
    fetchCtrl.abort();
    activeFetchControllers.delete(taskId);
    return true;
  }
  const handle = activeResumables.get(taskId);
  if (!handle) return false;
  try {
    await handle.pauseAsync();
    return true;
  } catch {
    return false;
  }
}

export async function resumeBackgroundFileDownload(taskId: string): Promise<boolean> {
  const handle = activeResumables.get(taskId);
  if (!handle) return false;
  try {
    await handle.resumeAsync();
    return true;
  } catch {
    return false;
  }
}

export async function cancelBackgroundFileDownload(taskId: string): Promise<boolean> {
  const fetchCtrl = activeFetchControllers.get(taskId);
  if (fetchCtrl) {
    fetchCtrl.abort();
    activeFetchControllers.delete(taskId);
    return true;
  }
  const handle = activeResumables.get(taskId);
  if (!handle) return false;
  try {
    await handle.cancelAsync();
    activeResumables.delete(taskId);
    return true;
  } catch {
    return false;
  }
}

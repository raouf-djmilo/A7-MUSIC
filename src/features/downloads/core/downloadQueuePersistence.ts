import AsyncStorage from '@react-native-async-storage/async-storage';
import * as FileSystem from 'expo-file-system/legacy';
import type { PersistentDownloadQueueItem } from './useDownloadProgressStore';

const QUEUE_FILE_PATH = `${FileSystem.documentDirectory || ''}a7flow_download_queue_v1.json`;
const QUEUE_STORAGE_KEY = '@a7flow_download_queue_v1';
const CONCURRENCY_STORAGE_KEY = '@a7flow_download_concurrency_v1';

let writeChain: Promise<void> = Promise.resolve();

function sanitizeLoadedItems(raw: unknown): PersistentDownloadQueueItem[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const clean: PersistentDownloadQueueItem[] = [];

  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Partial<PersistentDownloadQueueItem>;
    const contentId = typeof rec.contentId === 'string' ? rec.contentId.trim() : '';
    if (!contentId || seen.has(contentId)) continue;
    if (rec.status === 'completed') continue; // Completed tracks are already persisted in offline manifest
    seen.add(contentId);

    // Any track that was mid-probe or mid-download when the app closed/crashed
    // is safely restored to `'queued'` so zero songs are lost on restart!
    const restoredStatus =
      rec.status === 'failed'
        ? 'failed'
        : rec.status === 'paused'
          ? 'paused'
          : 'queued';

    clean.push({
      contentId,
      collectionId: typeof rec.collectionId === 'string' ? rec.collectionId : undefined,
      collectionTitle: typeof rec.collectionTitle === 'string' ? rec.collectionTitle : undefined,
      collectionArtist: typeof rec.collectionArtist === 'string' ? rec.collectionArtist : undefined,
      collectionCover: typeof rec.collectionCover === 'string' ? rec.collectionCover : undefined,
      collectionYear: typeof rec.collectionYear === 'string' ? rec.collectionYear : undefined,
      collectionType: rec.collectionType,
      trackNumber: typeof rec.trackNumber === 'number' ? rec.trackNumber : undefined,
      platform: rec.platform || 'spotify',
      sourceUrl: typeof rec.sourceUrl === 'string' ? rec.sourceUrl : '',
      title: typeof rec.title === 'string' && rec.title.trim() ? rec.title.trim() : 'Track',
      artist: typeof rec.artist === 'string' && rec.artist.trim() ? rec.artist.trim() : 'Artist',
      album: typeof rec.album === 'string' ? rec.album : undefined,
      thumbnail: typeof rec.thumbnail === 'string' ? rec.thumbnail : '',
      hasOwnArtwork: Boolean(rec.hasOwnArtwork),
      durationMs: Math.max(0, Number(rec.durationMs) || 180000),
      isrc: typeof rec.isrc === 'string' ? rec.isrc : undefined,
      status: restoredStatus,
      addedAtMs: Number(rec.addedAtMs) || Date.now(),
      errorMessage: typeof rec.errorMessage === 'string' ? rec.errorMessage : undefined,
      retryCount: Number(rec.retryCount) || 0,
    });
  }

  return clean;
}

/**
 * Pure parser/normalizer for persisted queue payloads (exported for unit tests).
 */
export function parsePersistedDownloadQueuePayload(rawJson: string | null | undefined): PersistentDownloadQueueItem[] {
  if (!rawJson) return [];
  try {
    return sanitizeLoadedItems(JSON.parse(rawJson));
  } catch {
    return [];
  }
}

/**
 * Loads durable download queue from disk file first, falling back to AsyncStorage mirror.
 * Survives app force-quit, crashes, and OS background termination.
 */
export async function loadPersistedDownloadQueue(): Promise<PersistentDownloadQueueItem[]> {
  // 1) Try atomic FileSystem ledger first
  if (QUEUE_FILE_PATH && QUEUE_FILE_PATH.startsWith('file://')) {
    try {
      const info = await FileSystem.getInfoAsync(QUEUE_FILE_PATH);
      if (info.exists) {
        const raw = await FileSystem.readAsStringAsync(QUEUE_FILE_PATH);
        return parsePersistedDownloadQueuePayload(raw);
      }
    } catch {
      // Fallback to AsyncStorage below
    }
  }

  // 2) AsyncStorage mirror fallback
  try {
    const raw = await AsyncStorage.getItem(QUEUE_STORAGE_KEY);
    return parsePersistedDownloadQueuePayload(raw);
  } catch {
    return [];
  }
}

/**
 * Serialized durable write of the active/queued/failed download queue to disk + AsyncStorage.
 */
export function savePersistedDownloadQueue(items: PersistentDownloadQueueItem[]): Promise<void> {
  const persistable = items.filter((i) => i && i.contentId && i.status !== 'completed');
  const payload = JSON.stringify(persistable);

  writeChain = writeChain
    .catch(() => {})
    .then(async () => {
      if (QUEUE_FILE_PATH && QUEUE_FILE_PATH.startsWith('file://')) {
        await FileSystem.writeAsStringAsync(QUEUE_FILE_PATH, payload).catch(() => {});
      }
      await AsyncStorage.setItem(QUEUE_STORAGE_KEY, payload).catch(() => {});
    });

  return writeChain;
}

export async function loadPersistedConcurrency(): Promise<1 | 2> {
  try {
    const val = await AsyncStorage.getItem(CONCURRENCY_STORAGE_KEY);
    return val === '2' ? 2 : 1;
  } catch {
    return 1;
  }
}

export async function savePersistedConcurrency(mode: 1 | 2): Promise<void> {
  try {
    await AsyncStorage.setItem(CONCURRENCY_STORAGE_KEY, String(mode));
  } catch {
    // Non-fatal
  }
}

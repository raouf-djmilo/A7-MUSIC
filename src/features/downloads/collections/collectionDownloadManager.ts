import * as FileSystem from 'expo-file-system/legacy';
import {
  downloadService,
  isDownloadInterruptedError,
  resolveDownloadedMediaMode,
  useDownloadStore,
} from '../../../services/downloadService';
import {
  useAudioStore,
  type SavedCollection,
  type Track,
} from '../../../store/useAudioStore';
import { universalDownloadQueue } from '../core/downloadQueueManager';
import {
  loadPersistedConcurrency,
  loadPersistedDownloadQueue,
  savePersistedConcurrency,
  savePersistedDownloadQueue,
} from '../core/downloadQueuePersistence';
import {
  buildJsFallbackArtworkPath,
  ensureJsFallbackDirs,
} from '../core/jsFallbackStorage';
import {
  resolveAudioFallbackOn403,
  resolveStudioMasterAudio,
} from '../core/musicMatcher';
import {
  useDownloadProgressStore,
  type PersistentDownloadQueueItem,
} from '../core/useDownloadProgressStore';
import type {
  ResolvedCollectionTrack,
  ResolvedLinkCollection,
} from '../types/universalDownload.types';

export interface StartCollectionDownloadOptions {
  collection: ResolvedLinkCollection;
  selectedTrackIds: string[];
  onBatchFinished?: (summary: {
    collection: SavedCollection;
    completedCount: number;
    skippedCount: number;
    failedCount: number;
  }) => void;
}

export interface CollectionDownloadKickoffResult {
  savedCollection: SavedCollection;
  queuedCount: number;
  skippedCount: number;
}

// Active runner state (strictly Just-In-Time: zero probing for queued items!)
const activeWorkerIds = new Set<string>();
const cancelledWorkerIds = new Set<string>();
let hasHydratedQueueOnBoot = false;
let activeBatchFinishCallbacks: Array<() => void> = [];

async function cacheCollectionCoverLocally(
  collectionId: string,
  coverUrl?: string
): Promise<string> {
  if (!coverUrl || !coverUrl.startsWith('http')) {
    return coverUrl || '';
  }
  try {
    await ensureJsFallbackDirs();
    const targetPath = buildJsFallbackArtworkPath(collectionId);
    const info = await FileSystem.getInfoAsync(targetPath);
    if (info.exists && 'size' in info && Number(info.size) > 1024) {
      return targetPath;
    }
    const dl = await FileSystem.downloadAsync(coverUrl, targetPath);
    if (dl.status === 200) {
      return dl.uri;
    }
  } catch {
    // Non-fatal: fall back cleanly to remote cover URL
  }
  return coverUrl;
}

function buildLibraryTrackFromCollectionItem(
  item: ResolvedCollectionTrack,
  collectionCover: string
): Track {
  const existing = useDownloadStore.getState().getDownloadedTrack(item.contentId);
  return {
    videoId: item.contentId,
    title: item.title,
    artist: item.artist,
    album: item.album,
    thumbnail: existing?.artworkLocalUri || item.thumbnail || collectionCover,
    audioUrl: existing?.audioLocalUri || undefined,
    videoUrl: existing?.videoLocalUri || undefined,
    offlineMode: existing ? resolveDownloadedMediaMode(existing) : undefined,
    duration: item.durationMs || 180000,
  };
}

function syncQueueToDisk(): void {
  const items = useDownloadProgressStore.getState().queueItems;
  savePersistedDownloadQueue(items).catch(() => {});
}

function removeQueueItem(contentId: string): void {
  const prev = useDownloadProgressStore.getState().queueItems;
  const next = prev.filter((it) => it.contentId !== contentId);
  useDownloadProgressStore.getState().setQueueItems(next);
  syncQueueToDisk();
}

function updateQueueItem(
  contentId: string,
  patch: Partial<PersistentDownloadQueueItem>
): void {
  useDownloadProgressStore.getState().patchQueueItem(contentId, patch);
  syncQueueToDisk();
}

/**
 * Executes ONE single queued track Just-In-Time (resolves `matchedYoutubeId` ONLY
 * when its turn arrives, then hands off to the proven single-stream `downloadTrack`).
 */
async function executeSinglePersistentQueueItem(item: PersistentDownloadQueueItem): Promise<void> {
  const { contentId } = item;

  // Fast skip if already downloaded on disk
  const alreadyLocal = useDownloadStore.getState().getDownloadedTrack(contentId);
  if (alreadyLocal?.audioLocalUri) {
    if (item.collectionId) {
      await useAudioStore.getState().upsertTrackInSavedCollection(
        {
          id: item.collectionId,
          title: item.collectionTitle || item.album || 'Collection',
          artist: item.collectionArtist || item.artist,
          cover: item.collectionCover || item.thumbnail,
          year: item.collectionYear,
          type: item.collectionType || 'playlist',
        },
        {
          videoId: contentId,
          title: alreadyLocal.title || item.title,
          artist: alreadyLocal.artist || item.artist,
          album: alreadyLocal.album || item.album,
          thumbnail: alreadyLocal.artworkLocalUri || alreadyLocal.thumbnail || item.thumbnail,
          audioUrl: alreadyLocal.audioLocalUri,
          offlineMode: 'audio',
          duration: alreadyLocal.duration || item.durationMs,
        }
      );
    }
    useDownloadProgressStore.getState().incrementSessionCompleted();
    removeQueueItem(contentId);
    return;
  }

  // Mark ONLY this active track as probing (remaining 49+ songs stay completely idle!)
  updateQueueItem(contentId, { status: 'probing', errorMessage: undefined });
  useDownloadProgressStore.getState().pushThrottledProgress(
    contentId,
    {
      title: item.title,
      artist: item.artist,
      thumbnail: item.thumbnail,
      progress: 0,
      writtenBytes: 0,
      totalBytes: 0,
      status: 'probing',
    },
    true
  );

  // Check if user paused or cancelled right before starting lookup
  if (cancelledWorkerIds.has(contentId)) {
    useDownloadProgressStore.getState().clearTaskProgress(contentId);
    removeQueueItem(contentId);
    return;
  }
  if (useDownloadProgressStore.getState().isQueuePaused) {
    useDownloadProgressStore.getState().clearTaskProgress(contentId);
    updateQueueItem(contentId, { status: 'queued' });
    return;
  }

  try {
    // Just-In-Time Studio Master lookup:
    // Pass `thumbnail: undefined` when this track only inherited the playlist/album cover,
    // so Odesli / Deezer / YT Music Art Track fetches THIS SONG'S genuine individual cover art & metadata!
    const matched = await resolveStudioMasterAudio({
      sourceUrl: item.sourceUrl,
      title: item.title,
      artist: item.artist,
      album: item.album || (item.collectionType === 'album' ? item.collectionTitle : undefined),
      thumbnail: item.hasOwnArtwork ? item.thumbnail : undefined,
      durationMs: item.durationMs,
      isrc: item.isrc,
    });

    if (cancelledWorkerIds.has(contentId)) {
      useDownloadProgressStore.getState().clearTaskProgress(contentId);
      removeQueueItem(contentId);
      return;
    }
    if (useDownloadProgressStore.getState().isQueuePaused) {
      useDownloadProgressStore.getState().clearTaskProgress(contentId);
      updateQueueItem(contentId, { status: 'queued' });
      return;
    }

    updateQueueItem(contentId, { status: 'downloading' });

    // Always prefer the track's own genuine individual artwork over the collection/playlist cover!
    const individualArtwork =
      (item.hasOwnArtwork ? item.thumbnail : '') ||
      matched.thumbnail ||
      item.thumbnail ||
      item.collectionCover ||
      '';
    const individualAlbum =
      item.album ||
      matched.album ||
      (item.collectionType === 'album' ? item.collectionTitle : undefined);

    const res = await downloadService.downloadResolvedMedia({
      contentId,
      platform: item.platform,
      sourceUrl: item.sourceUrl,
      contentKind: 'music_only',
      title: item.title || matched.title,
      artist: item.artist || matched.artist,
      album: individualAlbum,
      thumbnail: individualArtwork,
      durationMs: item.durationMs || matched.durationMs || 180000,
      mode: 'audio',
      saveDestination: 'library',
      bitrateLabel: matched.bestAudio?.label || 'AAC Master',
      matchedYoutubeId: matched.matchedYoutubeId,
      audioCandidates: matched.bestAudio?.candidates || [],
      onAudio403Fallback: async () =>
        resolveAudioFallbackOn403({
          title: item.title,
          artist: item.artist,
          durationMs: item.durationMs || matched.durationMs,
          youtubeId: matched.matchedYoutubeId,
        }),
    });

    // Append ONLY this completed downloaded track into the saved Album / Playlist,
    // preserving the Album/Playlist's official HD cover while giving each song its OWN cover & metadata!
    if (res.savedTrack && item.collectionId) {
      await useAudioStore.getState().upsertTrackInSavedCollection(
        {
          id: item.collectionId,
          title: item.collectionTitle || item.album || 'Collection',
          artist: item.collectionArtist || item.artist,
          cover: item.collectionCover || individualArtwork,
          year: item.collectionYear,
          type: item.collectionType || 'playlist',
        },
        {
          videoId: contentId,
          title: res.savedTrack.title || item.title,
          artist: res.savedTrack.artist || item.artist,
          album: res.savedTrack.album || individualAlbum,
          thumbnail: res.savedTrack.artworkLocalUri || individualArtwork,
          audioUrl: res.savedTrack.audioLocalUri,
          offlineMode: 'audio',
          duration: res.savedTrack.duration || item.durationMs,
        }
      );
    }

    useDownloadProgressStore.getState().incrementSessionCompleted();
    removeQueueItem(contentId);
  } catch (err: any) {
    if (cancelledWorkerIds.has(contentId) || err?.isCancelled) {
      useDownloadProgressStore.getState().clearTaskProgress(contentId);
      removeQueueItem(contentId);
      return;
    }
    if (isDownloadInterruptedError(err) || useDownloadProgressStore.getState().isQueuePaused) {
      useDownloadProgressStore.getState().clearTaskProgress(contentId);
      updateQueueItem(contentId, { status: 'queued' });
      return;
    }

    // Record failure cleanly on disk so user can retry later without blocking the rest of the playlist
    useDownloadProgressStore.getState().clearTaskProgress(contentId);
    updateQueueItem(contentId, {
      status: 'failed',
      errorMessage: String(err?.message || 'فشل تحميل المقطع'),
      retryCount: (item.retryCount || 0) + 1,
    });
  }
}

/**
 * Pumps the persistent queue strictly respecting `concurrencyMode` (`1` = 1-by-1 default, `2` = Fast 2x).
 */
function pumpPersistentQueue(): void {
  const store = useDownloadProgressStore.getState();
  if (store.isQueuePaused) {
    if (activeWorkerIds.size === 0) {
      store.setQueueRunning(false);
    }
    return;
  }

  const limit = store.concurrencyMode === 2 ? 2 : 1;

  while (activeWorkerIds.size < limit) {
    const currentItems = useDownloadProgressStore.getState().queueItems;
    const nextItem = currentItems.find(
      (it) => it.status === 'queued' && !activeWorkerIds.has(it.contentId)
    );
    if (!nextItem) break;

    activeWorkerIds.add(nextItem.contentId);
    cancelledWorkerIds.delete(nextItem.contentId);
    useDownloadProgressStore.getState().setQueueRunning(true);
    useDownloadProgressStore.getState().setHasRestoredPendingQueue(false);

    executeSinglePersistentQueueItem(nextItem).finally(() => {
      activeWorkerIds.delete(nextItem.contentId);
      cancelledWorkerIds.delete(nextItem.contentId);

      // Schedule next track cleanly on a micro-yield so UI gestures stay 60/120fps smooth
      setTimeout(() => {
        const after = useDownloadProgressStore.getState();
        const stillQueued = after.queueItems.some((it) => it.status === 'queued');
        if (!after.isQueuePaused && stillQueued) {
          pumpPersistentQueue();
        } else if (activeWorkerIds.size === 0) {
          after.setQueueRunning(false);
          if (!stillQueued) {
            const cbs = activeBatchFinishCallbacks.splice(0, activeBatchFinishCallbacks.length);
            for (const cb of cbs) {
              try {
                cb();
              } catch {
                // Non-fatal callback error
              }
            }
          }
        }
      }, 60);
    });
  }

  if (activeWorkerIds.size === 0) {
    useDownloadProgressStore.getState().setQueueRunning(false);
  }
}

/**
 * Hydrates unfinished queued downloads & saved concurrency mode on App Boot.
 * Restores any songs left pending before an app close/restart and surfaces
 * a 1-tap Resume capsule without auto-flooding the network on cold start.
 */
export async function hydratePersistentDownloadQueueOnBoot(): Promise<number> {
  if (hasHydratedQueueOnBoot) {
    return useDownloadProgressStore
      .getState()
      .queueItems.filter((i) => i.status === 'queued' || i.status === 'paused').length;
  }
  hasHydratedQueueOnBoot = true;

  const [savedConcurrency, savedItems] = await Promise.all([
    loadPersistedConcurrency(),
    loadPersistedDownloadQueue(),
  ]);

  universalDownloadQueue.setConcurrency(savedConcurrency);
  useDownloadProgressStore.getState().setConcurrencyMode(savedConcurrency);

  if (savedItems.length === 0) return 0;

  // Ensure manifest is primed so we don't re-queue already-completed tracks
  const dlStore = useDownloadStore.getState();
  if (dlStore.isLoadingManifest) {
    await dlStore.loadManifest().catch(() => {});
  }
  const downloadedIds = new Set(
    useDownloadStore
      .getState()
      .downloadedTracks.filter((d) => Boolean(d.audioLocalUri))
      .map((d) => d.videoId)
  );

  const remaining = savedItems.filter((it) => !downloadedIds.has(it.contentId));
  if (remaining.length !== savedItems.length) {
    await savePersistedDownloadQueue(remaining);
  }

  if (remaining.length === 0) return 0;

  const hasPending = remaining.some((i) => i.status === 'queued' || i.status === 'paused');
  const progStore = useDownloadProgressStore.getState();
  progStore.setQueueItems(remaining);
  progStore.resetSessionCompleted();
  progStore.setQueuePaused(true);
  progStore.setQueueRunning(false);
  progStore.setHasRestoredPendingQueue(hasPending);

  return remaining.filter((i) => i.status === 'queued' || i.status === 'paused').length;
}

export function resumePersistentDownloadQueue(): void {
  const store = useDownloadProgressStore.getState();
  const normalized = store.queueItems.map((it) =>
    it.status === 'paused' ? { ...it, status: 'queued' as const } : it
  );
  store.setQueueItems(normalized);
  store.setQueuePaused(false);
  store.setHasRestoredPendingQueue(false);
  syncQueueToDisk();
  pumpPersistentQueue();
}

export async function pausePersistentDownloadQueue(): Promise<void> {
  const store = useDownloadProgressStore.getState();
  store.setQueuePaused(true);
  store.setHasRestoredPendingQueue(false);

  // Pause any currently running track cleanly
  for (const id of Array.from(activeWorkerIds)) {
    await downloadService.pauseDownload(id).catch(() => false);
  }

  const next = useDownloadProgressStore.getState().queueItems.map((it) =>
    it.status === 'probing' || it.status === 'downloading'
      ? { ...it, status: 'queued' as const }
      : it
  );
  useDownloadProgressStore.getState().setQueueItems(next);
  syncQueueToDisk();
}

export async function cancelPersistentQueueItem(contentId: string): Promise<void> {
  cancelledWorkerIds.add(contentId);
  if (activeWorkerIds.has(contentId)) {
    await downloadService.cancelDownload(contentId).catch(() => {});
  }
  useDownloadProgressStore.getState().clearTaskProgress(contentId);
  removeQueueItem(contentId);
}

export function retryFailedPersistentQueueItems(): void {
  const store = useDownloadProgressStore.getState();
  const next = store.queueItems.map((it) =>
    it.status === 'failed'
      ? { ...it, status: 'queued' as const, errorMessage: undefined }
      : it
  );
  store.setQueueItems(next);
  store.setQueuePaused(false);
  store.setHasRestoredPendingQueue(false);
  syncQueueToDisk();
  pumpPersistentQueue();
}

export async function clearPersistentDownloadQueue(): Promise<void> {
  const store = useDownloadProgressStore.getState();
  store.setQueuePaused(true);
  for (const id of Array.from(activeWorkerIds)) {
    cancelledWorkerIds.add(id);
    await downloadService.cancelDownload(id).catch(() => {});
    store.clearTaskProgress(id);
  }
  activeWorkerIds.clear();
  store.setQueueItems([]);
  store.resetSessionCompleted();
  store.setQueueRunning(false);
  store.setQueuePaused(false);
  store.setHasRestoredPendingQueue(false);
  await savePersistedDownloadQueue([]);
}

export async function setPersistentQueueConcurrency(mode: 1 | 2): Promise<void> {
  universalDownloadQueue.setConcurrency(mode);
  useDownloadProgressStore.getState().setConcurrencyMode(mode);
  await savePersistedConcurrency(mode);
  if (!useDownloadProgressStore.getState().isQueuePaused) {
    pumpPersistentQueue();
  }
}

/**
 * Orchestrates full Album & Playlist downloads from Spotify & Apple Music:
 * 1) Persists a real native `SavedCollection` into `useAudioStore` immediately so the Album
 *    or Playlist appears instantly under `Library -> Albums` or `Library -> Playlists`.
 * 2) Persists ALL selected tracks cleanly to disk (`downloadQueuePersistence.ts`) as `'queued'`.
 * 3) Runs strictly 1-by-1 (default, or Fast 2x if selected) with true Just-In-Time Probing
 *    so waiting songs consume ZERO CPU/network and Library scrolling stays locked at 60/120fps.
 */
export async function startCollectionDownload(
  options: StartCollectionDownloadOptions
): Promise<CollectionDownloadKickoffResult> {
  const { collection, selectedTrackIds, onBatchFinished } = options;

  const selectedSet = new Set(selectedTrackIds);
  const chosenTracks = collection.tracks.filter((t) => selectedSet.has(t.contentId));
  if (chosenTracks.length === 0) {
    throw new Error('الرجاء اختيار أغنية واحدة على الأقل للتحميل.');
  }

  // 1) Cache official HD album/playlist artwork locally for 100% offline rendering
  const cachedCover = await cacheCollectionCoverLocally(
    collection.collectionId,
    collection.coverUrl
  );

  // 2) Only insert tracks ALREADY downloaded on disk into the SavedCollection right now;
  //    each newly queued track is appended dynamically as soon as its download completes
  //    so the Album/Playlist screen NEVER displays undownloaded ghost tracks!
  const dlStore = useDownloadStore.getState();
  const alreadyDownloadedTracks: Track[] = chosenTracks
    .filter((item) => Boolean(dlStore.getDownloadedTrack(item.contentId)?.audioLocalUri))
    .map((item) => buildLibraryTrackFromCollectionItem(item, cachedCover));

  const collectionBaseMeta = {
    id: collection.collectionId,
    title: collection.title,
    artist: collection.artist,
    cover: cachedCover || collection.coverUrl,
    year: collection.year,
    type: collection.collectionType,
  };

  let savedCollection: SavedCollection;
  if (alreadyDownloadedTracks.length > 0) {
    savedCollection = await useAudioStore.getState().upsertSavedCollection({
      ...collectionBaseMeta,
      tracks: alreadyDownloadedTracks,
    });
  } else {
    savedCollection = {
      ...collectionBaseMeta,
      tracks: [],
      savedAt: new Date().toISOString(),
    };
  }

  // 3) Build persistent queue items, skipping tracks already downloaded or already queued
  const progStore = useDownloadProgressStore.getState();
  const existingQueueIds = new Set(progStore.queueItems.map((i) => i.contentId));

  const newQueueItems: PersistentDownloadQueueItem[] = [];
  let skippedCount = 0;

  for (const item of chosenTracks) {
    const existingDl = dlStore.getDownloadedTrack(item.contentId);
    if (existingDl?.audioLocalUri) {
      skippedCount += 1;
      continue;
    }
    if (existingQueueIds.has(item.contentId)) {
      skippedCount += 1;
      continue;
    }
    newQueueItems.push({
      contentId: item.contentId,
      collectionId: collection.collectionId,
      collectionTitle: collection.title,
      collectionArtist: collection.artist,
      collectionCover: cachedCover || collection.coverUrl,
      collectionYear: collection.year,
      collectionType: collection.collectionType,
      trackNumber: item.trackNumber,
      platform: collection.platform,
      sourceUrl: item.sourceUrl,
      title: item.title,
      artist: item.artist,
      album: item.album || (collection.collectionType === 'album' ? collection.title : undefined),
      thumbnail: item.thumbnail || cachedCover || collection.coverUrl,
      hasOwnArtwork: Boolean(item.hasOwnArtwork),
      durationMs: item.durationMs || 180000,
      isrc: item.isrc,
      status: 'queued',
      addedAtMs: Date.now(),
      retryCount: 0,
    });
  }

  if (newQueueItems.length === 0) {
    onBatchFinished?.({
      collection: savedCollection,
      completedCount: 0,
      skippedCount,
      failedCount: 0,
    });
    return { savedCollection, queuedCount: 0, skippedCount };
  }

  // 4) Persist immediately to disk BEFORE starting download #1 (100% crash-proof!)
  if (progStore.queueItems.length === 0) {
    progStore.resetSessionCompleted();
  }
  const mergedQueue = [...progStore.queueItems, ...newQueueItems];
  progStore.setQueueItems(mergedQueue);
  progStore.setQueuePaused(false);
  progStore.setHasRestoredPendingQueue(false);
  await savePersistedDownloadQueue(mergedQueue);

  if (onBatchFinished) {
    const queuedIds = new Set(newQueueItems.map((n) => n.contentId));
    activeBatchFinishCallbacks.push(() => {
      const dlNow = useDownloadStore.getState();
      let done = 0;
      let failed = 0;
      for (const id of queuedIds) {
        if (dlNow.getDownloadedTrack(id)?.audioLocalUri) done += 1;
        else failed += 1;
      }
      onBatchFinished({
        collection: savedCollection,
        completedCount: done,
        skippedCount,
        failedCount: failed,
      });
    });
  }

  // 5) Kick off strict 1-by-1 (or Fast 2x) Just-In-Time runner!
  pumpPersistentQueue();

  return {
    savedCollection,
    queuedCount: newQueueItems.length,
    skippedCount,
  };
}

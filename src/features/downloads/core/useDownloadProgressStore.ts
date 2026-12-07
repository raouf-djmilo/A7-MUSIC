import { create } from 'zustand';
import type {
  CollectionItemKind,
  SupportedPlatformId,
} from '../types/universalDownload.types';

export type PersistentQueueItemStatus =
  | 'queued'
  | 'probing'
  | 'downloading'
  | 'paused'
  | 'completed'
  | 'failed';

export interface PersistentDownloadQueueItem {
  contentId: string;
  collectionId?: string;
  collectionTitle?: string;
  collectionArtist?: string;
  collectionCover?: string;
  collectionYear?: string;
  collectionType?: CollectionItemKind;
  trackNumber?: number;
  platform: SupportedPlatformId;
  sourceUrl: string;
  title: string;
  artist: string;
  album?: string;
  thumbnail: string;
  /** True ONLY when `thumbnail` is this individual song's own artwork (not inherited from playlist cover) */
  hasOwnArtwork?: boolean;
  durationMs: number;
  isrc?: string;
  status: PersistentQueueItemStatus;
  addedAtMs: number;
  errorMessage?: string;
  retryCount?: number;
}

export interface ThrottledTaskProgress {
  videoId: string;
  title?: string;
  artist?: string;
  thumbnail?: string;
  progress: number; // 0..1
  writtenBytes: number;
  totalBytes: number;
  status: 'probing' | 'downloading' | 'paused' | 'completed' | 'error';
  error?: string;
  updatedAtMs: number;
}

export interface DownloadProgressStoreState {
  /** Live per-task progress map (throttled to >= 250ms during active downloads) */
  tasks: Record<string, ThrottledTaskProgress>;
  /** Full ordered persistent queue items (active, waiting, paused, failed) */
  queueItems: PersistentDownloadQueueItem[];
  /** Number of items completed in the current session batch (for `Downloading 3/45`) */
  sessionCompletedCount: number;
  /** Concurrency mode: 1 = 1-by-1 Stable (default), 2 = Fast 2x */
  concurrencyMode: 1 | 2;
  /** Whether the persistent queue runner is paused by the user */
  isQueuePaused: boolean;
  /** Whether the queue runner loop is currently draining items */
  isQueueRunning: boolean;
  /** True when App Boot detected unfinished queued items saved before a previous close */
  hasRestoredPendingQueue: boolean;

  pushThrottledProgress: (
    videoId: string,
    patch: Omit<ThrottledTaskProgress, 'videoId' | 'updatedAtMs'>,
    forceImmediate?: boolean
  ) => void;
  clearTaskProgress: (videoId: string) => void;
  setQueueItems: (items: PersistentDownloadQueueItem[]) => void;
  patchQueueItem: (
    contentId: string,
    patch: Partial<PersistentDownloadQueueItem>
  ) => void;
  incrementSessionCompleted: () => void;
  resetSessionCompleted: () => void;
  setConcurrencyMode: (mode: 1 | 2) => void;
  setQueuePaused: (paused: boolean) => void;
  setQueueRunning: (running: boolean) => void;
  setHasRestoredPendingQueue: (flag: boolean) => void;
}

export const PROGRESS_THROTTLE_MS = 250;

const lastEmitTimestamps = new Map<string, number>();
const pendingTimers = new Map<string, ReturnType<typeof setTimeout>>();
const pendingPayloads = new Map<string, ThrottledTaskProgress>();

export function resetProgressThrottleTimers(): void {
  for (const t of pendingTimers.values()) clearTimeout(t);
  pendingTimers.clear();
  pendingPayloads.clear();
  lastEmitTimestamps.clear();
}

export const useDownloadProgressStore = create<DownloadProgressStoreState>((set) => ({
  tasks: {},
  queueItems: [],
  sessionCompletedCount: 0,
  concurrencyMode: 1,
  isQueuePaused: false,
  isQueueRunning: false,
  hasRestoredPendingQueue: false,

  pushThrottledProgress: (videoId, patch, forceImmediate = false) => {
    if (!videoId) return;
    const now = Date.now();
    const isDiscreteTransition =
      forceImmediate ||
      patch.status === 'probing' ||
      patch.status === 'paused' ||
      patch.status === 'completed' ||
      patch.status === 'error';

    const payload: ThrottledTaskProgress = {
      ...patch,
      videoId,
      updatedAtMs: now,
    };

    const commit = (entry: ThrottledTaskProgress) => {
      lastEmitTimestamps.set(videoId, Date.now());
      pendingPayloads.delete(videoId);
      const existingTimer = pendingTimers.get(videoId);
      if (existingTimer) {
        clearTimeout(existingTimer);
        pendingTimers.delete(videoId);
      }
      set((state) => {
        const prev = state.tasks[videoId];
        // Enforce monotonic progress during active downloading
        const safeProgress =
          entry.status === 'completed'
            ? 1
            : entry.status === 'error' || entry.status === 'probing'
              ? 0
              : Math.max(prev?.status === 'downloading' ? prev.progress : 0, entry.progress || 0);

        return {
          tasks: {
            ...state.tasks,
            [videoId]: {
              ...prev,
              ...entry,
              title: entry.title || prev?.title,
              artist: entry.artist || prev?.artist,
              thumbnail: entry.thumbnail || prev?.thumbnail,
              progress: Math.min(1, Math.max(0, safeProgress)),
            },
          },
        };
      });
    };

    const lastEmit = lastEmitTimestamps.get(videoId) || 0;
    const elapsed = now - lastEmit;

    if (isDiscreteTransition || elapsed >= PROGRESS_THROTTLE_MS) {
      commit(payload);
      return;
    }

    // Coalesce trailing update so the final tick before a pause/finish is never lost
    pendingPayloads.set(videoId, payload);
    if (!pendingTimers.has(videoId)) {
      const delay = Math.max(20, PROGRESS_THROTTLE_MS - elapsed);
      const timer = setTimeout(() => {
        pendingTimers.delete(videoId);
        const latest = pendingPayloads.get(videoId);
        if (latest) commit(latest);
      }, delay);
      pendingTimers.set(videoId, timer);
    }
  },

  clearTaskProgress: (videoId) => {
    if (!videoId) return;
    const existingTimer = pendingTimers.get(videoId);
    if (existingTimer) {
      clearTimeout(existingTimer);
      pendingTimers.delete(videoId);
    }
    pendingPayloads.delete(videoId);
    lastEmitTimestamps.delete(videoId);
    set((state) => {
      if (!state.tasks[videoId]) return state;
      const copy = { ...state.tasks };
      delete copy[videoId];
      return { tasks: copy };
    });
  },

  setQueueItems: (items) => set({ queueItems: items }),

  patchQueueItem: (contentId, patch) =>
    set((state) => {
      let changed = false;
      const next = state.queueItems.map((it) => {
        if (it.contentId !== contentId) return it;
        changed = true;
        return { ...it, ...patch };
      });
      return changed ? { queueItems: next } : state;
    }),

  incrementSessionCompleted: () =>
    set((state) => ({ sessionCompletedCount: state.sessionCompletedCount + 1 })),

  resetSessionCompleted: () => set({ sessionCompletedCount: 0 }),

  setConcurrencyMode: (mode) => set({ concurrencyMode: mode }),

  setQueuePaused: (paused) => set({ isQueuePaused: paused }),

  setQueueRunning: (running) => set({ isQueueRunning: running }),

  setHasRestoredPendingQueue: (flag) => set({ hasRestoredPendingQueue: flag }),
}));

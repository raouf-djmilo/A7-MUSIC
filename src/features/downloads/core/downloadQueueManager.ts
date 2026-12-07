/**
 * Controlled Sequential / Concurrent Download Queue Manager
 *
 * Defaults to strict 1-by-1 sequential execution (`maxConcurrency = 1`) so
 * large playlists (50+ tracks) NEVER flood the JS thread, CPU, or mobile LTE
 * connection with parallel stream probing. Users can optionally enable Fast 2x
 * (`setConcurrency(2)`) inside Queue Manager.
 */

interface QueuedDownloadJob<T> {
  id: string;
  task: () => Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: any) => void;
}

export class ConcurrentDownloadQueue {
  private maxConcurrency: number;
  private activeCount = 0;
  private activeIds = new Set<string>();
  private pendingQueue: Array<QueuedDownloadJob<any>> = [];
  private paused = false;

  constructor(maxConcurrency: number = 1) {
    this.maxConcurrency = Math.max(1, Math.min(2, maxConcurrency));
  }

  setConcurrency(next: 1 | 2): void {
    this.maxConcurrency = next === 2 ? 2 : 1;
    this.drain();
  }

  getConcurrency(): 1 | 2 {
    return this.maxConcurrency >= 2 ? 2 : 1;
  }

  pause(): void {
    this.paused = true;
  }

  resume(): void {
    this.paused = false;
    this.drain();
  }

  isPaused(): boolean {
    return this.paused;
  }

  has(id: string): boolean {
    return this.activeIds.has(id) || this.pendingQueue.some((j) => j.id === id);
  }

  enqueue<T>(id: string, task: () => Promise<T>): Promise<T> {
    if (this.has(id)) {
      return Promise.reject(new Error('هذا الملف موجود بالفعل في قائمة التحميل.'));
    }

    return new Promise<T>((resolve, reject) => {
      this.pendingQueue.push({ id, task, resolve, reject });
      this.drain();
    });
  }

  cancelQueued(id: string): boolean {
    const idx = this.pendingQueue.findIndex((j) => j.id === id);
    if (idx < 0) return false;
    const [removed] = this.pendingQueue.splice(idx, 1);
    removed.reject(Object.assign(new Error('__DOWNLOAD_CANCELLED__'), { isCancelled: true }));
    return true;
  }

  clearPending(): number {
    const count = this.pendingQueue.length;
    while (this.pendingQueue.length > 0) {
      const removed = this.pendingQueue.shift()!;
      removed.reject(Object.assign(new Error('__DOWNLOAD_CANCELLED__'), { isCancelled: true }));
    }
    return count;
  }

  getStats(): {
    activeCount: number;
    pendingCount: number;
    maxConcurrency: number;
    paused: boolean;
  } {
    return {
      activeCount: this.activeCount,
      pendingCount: this.pendingQueue.length,
      maxConcurrency: this.maxConcurrency,
      paused: this.paused,
    };
  }

  private drain(): void {
    if (this.paused) return;
    while (this.activeCount < this.maxConcurrency && this.pendingQueue.length > 0) {
      const next = this.pendingQueue.shift()!;
      this.activeCount += 1;
      this.activeIds.add(next.id);

      next
        .task()
        .then((res) => next.resolve(res))
        .catch((err) => next.reject(err))
        .finally(() => {
          this.activeCount = Math.max(0, this.activeCount - 1);
          this.activeIds.delete(next.id);
          this.drain();
        });
    }
  }
}

/**
 * Monotonic Progress Guard:
 * - Keeps progress pinned at 0 while probing / switching sources ("Finding best stream...")
 *   so the bar NEVER flickers or jumps backwards during retries.
 * - Once real bytes flow (`downloading`), strictly enforces `next >= current`.
 */
export function computeMonotonicProgress(
  currentProgress: number,
  incomingProgress: number | undefined,
  nextStatus: 'probing' | 'downloading' | 'paused' | 'completed' | 'error'
): number {
  if (nextStatus === 'completed') return 1;
  if (nextStatus === 'error') return 0;
  if (nextStatus === 'probing') return 0;
  const safeCurrent = Number.isFinite(currentProgress) ? Math.max(0, currentProgress) : 0;
  if (typeof incomingProgress !== 'number' || !Number.isFinite(incomingProgress)) {
    return safeCurrent;
  }
  const clamped = Math.min(0.99, Math.max(0, incomingProgress));
  return Math.max(safeCurrent, clamped);
}

export const universalDownloadQueue = new ConcurrentDownloadQueue(1);

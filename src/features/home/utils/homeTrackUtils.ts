import type { Track } from '../../../store/useAudioStore';
import type { HomeTrack } from '../types/home.types';

/**
 * Strips decorative emojis from track titles for clean Apple Music typography.
 */
export const cleanCardText = (str?: string): string => {
  if (!str) return '';
  return str
    .replace(/[\u{1F300}-\u{1F9FF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}\u{1F600}-\u{1F64F}\u{1F680}-\u{1F6FF}]/gu, '')
    .trim();
};

/**
 * Resolves an unbounded virtual carousel position into a valid circular array index.
 */
export const wrapCircularIndex = (index: number, length: number): number => {
  if (length <= 0) return 0;
  return ((index % length) + length) % length;
};

/**
 * Computes the shortest signed delta between two indices on a circular track list.
 */
export const shortestCircularDelta = (
  fromVirtualIndex: number,
  targetArrayIndex: number,
  length: number
): number => {
  if (length <= 0) return 0;
  const currentWrapped = wrapCircularIndex(fromVirtualIndex, length);
  let delta = targetArrayIndex - currentWrapped;
  if (delta > length / 2) delta -= length;
  if (delta < -length / 2) delta += length;
  return delta;
};

/**
 * Builds the initial Home queue prioritizing:
 * 1) Active playing/paused track & its active queue
 * 2) Last persisted listening session queue (exact list the user was listening to)
 * 3) Recent listening history
 */
export const buildInitialHomeQueue = (
  activeTrack: Track | null,
  history: Track[],
  activeQueue?: Track[] | null,
  lastSession?: {
    currentTrack: Track | null;
    queue: Track[];
    currentIndex: number;
  } | null
): HomeTrack[] => {
  const result: HomeTrack[] = [];
  const seenIds = new Set<string>();

  const addTrack = (t?: Track | null) => {
    if (!t) return;
    const vid = t.videoId || (t as HomeTrack).id;
    if (!vid || seenIds.has(vid)) return;
    seenIds.add(vid);
    result.push({
      ...t,
      id: vid,
      videoId: vid,
      duration: t.duration || 180000,
    });
  };

  if (activeTrack) {
    addTrack(activeTrack);
    if (Array.isArray(activeQueue) && activeQueue.length > 0) {
      const activeIdx = activeQueue.findIndex((t) => t?.videoId === activeTrack.videoId);
      if (activeIdx >= 0) {
        activeQueue.slice(activeIdx + 1).forEach(addTrack);
        activeQueue.slice(0, activeIdx).forEach(addTrack);
      } else {
        activeQueue.forEach(addTrack);
      }
    }
  } else if (lastSession) {
    if (lastSession.currentTrack) {
      addTrack(lastSession.currentTrack);
    }
    const q = Array.isArray(lastSession.queue) ? lastSession.queue : [];
    if (q.length > 0) {
      const startIdx =
        lastSession.currentTrack?.videoId
          ? q.findIndex((t) => t?.videoId === lastSession.currentTrack?.videoId)
          : lastSession.currentIndex;
      if (startIdx >= 0 && startIdx < q.length) {
        q.slice(startIdx).forEach(addTrack);
        q.slice(0, startIdx).forEach(addTrack);
      } else {
        q.forEach(addTrack);
      }
    }
  }

  if (history && history.length > 0) {
    history.slice(0, 15).forEach(addTrack);
  }

  return result;
};

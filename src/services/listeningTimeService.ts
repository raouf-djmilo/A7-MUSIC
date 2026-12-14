import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppState } from 'react-native';
import { doc, getDoc, setDoc } from 'firebase/firestore';
import { db } from '../lib/firebase';
import { useNetworkStore } from './networkService';

const LISTENING_TIME_CACHE_KEY = '@nouble_listening_seconds_';

type ListeningTimeListener = (totalSeconds: number) => void;
const listeners = new Set<ListeningTimeListener>();

let pendingDeltaSeconds = 0;
let syncTimer: ReturnType<typeof setTimeout> | null = null;
let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
let storageSaveCounter = 0;
let activeUserId: string | null = null;
let lastKnownTotal = 0;
let isHeartbeatDesired = false;
let backgroundedAtMs: number | null = null;
let appStateSub: { remove: () => void } | null = null;

/**
 * Derives and formats listening time into hours and minutes
 * e.g., 67500s (1125m) -> "18h 45m", 7500s -> "2h 05m", 125m, 45s -> "1m", 0s -> "0m"
 */
export const formatListeningTime = (totalSeconds: number): string => {
  const safeSeconds = Math.max(0, Math.floor(totalSeconds || 0));
  if (safeSeconds === 0) return '0m';
  if (safeSeconds < 60) return '1m';

  const totalMinutes = Math.floor(safeSeconds / 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;

  if (hours > 0) {
    const paddedMins = minutes < 10 ? `0${minutes}` : `${minutes}`;
    return `${hours}h ${paddedMins}m`;
  }
  return `${minutes}m`;
};

/**
 * Register listener for live listening time changes (used by ProfileTab)
 */
export const subscribeListeningTime = (listener: ListeningTimeListener) => {
  listeners.add(listener);
  // Immediately emit latest known total so profile shows current count on mount
  listener(lastKnownTotal);
  return () => {
    listeners.delete(listener);
  };
};

const notifyListeners = (total: number) => {
  lastKnownTotal = total;
  listeners.forEach((listener) => {
    try {
      listener(total);
    } catch (e) {}
  });
};

/**
 * Load total listening seconds from Firebase profile, falling back to local cache
 */
export const fetchTotalListeningSeconds = async (userId: string): Promise<number> => {
  if (!userId) return lastKnownTotal;
  activeUserId = userId;

  // 1. Immediately read cached value first to display instantaneously with 0ms delay
  try {
    const cached = await AsyncStorage.getItem(`${LISTENING_TIME_CACHE_KEY}${userId}`);
    if (cached) {
      const parsed = parseInt(cached, 10);
      if (!isNaN(parsed) && parsed > 0) {
        lastKnownTotal = parsed + pendingDeltaSeconds;
        notifyListeners(lastKnownTotal);
      }
    }
  } catch (e) {}

  // 2. Fetch fresh ground-truth from Firestore users/{userId}
  try {
    const snap = await getDoc(doc(db, 'users', userId));
    const data = snap.exists() ? snap.data() : null;

    if (data && typeof data.total_listening_seconds === 'number') {
      const dbTotal = Math.max(0, data.total_listening_seconds);
      if (dbTotal >= lastKnownTotal - pendingDeltaSeconds) {
        lastKnownTotal = dbTotal + pendingDeltaSeconds;
        await AsyncStorage.setItem(`${LISTENING_TIME_CACHE_KEY}${userId}`, String(lastKnownTotal));
        notifyListeners(lastKnownTotal);
        return lastKnownTotal;
      }
    }
  } catch {
    // Firestore offline fallback; cached value remains active
  }

  return lastKnownTotal;
};

/**
 * Flush accumulated pending seconds to Firestore users/{userId}
 */
export const flushListeningSecondsToFirebase = async () => {
  if (!activeUserId || pendingDeltaSeconds <= 0) return;
  if (!useNetworkStore.getState().isOnline) return;

  const deltaToFlush = pendingDeltaSeconds;
  pendingDeltaSeconds = 0;

  try {
    const userRef = doc(db, 'users', activeUserId);
    const snap = await getDoc(userRef);
    const data = snap.exists() ? snap.data() : null;

    const currentInDb =
      data && typeof data.total_listening_seconds === 'number'
        ? data.total_listening_seconds
        : lastKnownTotal - deltaToFlush;

    const newTotal = currentInDb + deltaToFlush;

    await setDoc(
      userRef,
      {
        total_listening_seconds: newTotal,
        updated_at: new Date().toISOString(),
      },
      { merge: true }
    );

    await AsyncStorage.setItem(
      `${LISTENING_TIME_CACHE_KEY}${activeUserId}`,
      String(newTotal)
    );

    lastKnownTotal = newTotal;
    notifyListeners(newTotal);
  } catch (e) {
    // On failure, re-add delta to pending to flush on next opportunity
    pendingDeltaSeconds += deltaToFlush;
  }
};

/**
 * Increments listening seconds by delta and updates listeners
 */
export const trackListeningSecond = (userId: string, secondsDelta: number = 1) => {
  if (!userId) return;
  activeUserId = userId;
  pendingDeltaSeconds += secondsDelta;
  lastKnownTotal += secondsDelta;

  notifyListeners(lastKnownTotal);

  if (syncTimer) clearTimeout(syncTimer);
  if (!useNetworkStore.getState().isOnline) return;
  // Debounce sync to Firebase every 30 seconds when online
  syncTimer = setTimeout(() => {
    flushListeningSecondsToFirebase();
  }, 30000);
};

const persistListeningSecondsLocal = () => {
  if (!activeUserId || lastKnownTotal <= 0) return;
  AsyncStorage.setItem(
    `${LISTENING_TIME_CACHE_KEY}${activeUserId}`,
    String(lastKnownTotal)
  ).catch(() => {});
};

const settleBackgroundListeningDelta = () => {
  if (backgroundedAtMs === null || !activeUserId) return;
  const elapsedSec = Math.floor((Date.now() - backgroundedAtMs) / 1000);
  backgroundedAtMs = null;
  // Clamp single background session reasonably (1s .. 4 hours) to ignore clock skew
  if (elapsedSec >= 1 && elapsedSec <= 14400) {
    trackListeningSecond(activeUserId, elapsedSec);
    persistListeningSecondsLocal();
  }
};

const startHeartbeatIntervalIfActive = () => {
  if (!isHeartbeatDesired || !activeUserId) return;
  if (AppState.currentState !== 'active') return;
  settleBackgroundListeningDelta();
  if (heartbeatTimer) return;

  heartbeatTimer = setInterval(() => {
    if (!activeUserId || AppState.currentState !== 'active') return;
    trackListeningSecond(activeUserId, 1);

    storageSaveCounter += 1;
    // Save to AsyncStorage every 30 seconds
    if (storageSaveCounter >= 30) {
      storageSaveCounter = 0;
      persistListeningSecondsLocal();
    }
  }, 1000);
};

const pauseHeartbeatInterval = (enteringBackground: boolean = false) => {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
  storageSaveCounter = 0;
  if (enteringBackground && isHeartbeatDesired && backgroundedAtMs === null) {
    backgroundedAtMs = Date.now();
  }
  persistListeningSecondsLocal();
};

/**
 * ⚡ Real-Time Heartbeat Timer (Interval 1s while active in foreground)
 * Automatically pauses when AppState leaves 'active' and computes elapsed lock-screen
 * playback via Date.now() delta upon foreground return or pause (zero background wakeups).
 */
export const startListeningHeartbeat = (userId: string) => {
  if (!userId) return;
  activeUserId = userId;
  isHeartbeatDesired = true;
  if (AppState.currentState !== 'active' && backgroundedAtMs === null) {
    backgroundedAtMs = Date.now();
  }

  if (!appStateSub) {
    appStateSub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        startHeartbeatIntervalIfActive();
      } else {
        pauseHeartbeatInterval(true);
      }
    });
  }

  startHeartbeatIntervalIfActive();
};

/**
 * Stops the Heartbeat Timer, settles any lock-screen elapsed delta, and flushes pending seconds
 */
export const stopListeningHeartbeat = () => {
  settleBackgroundListeningDelta();
  isHeartbeatDesired = false;
  pauseHeartbeatInterval(false);
  flushListeningSecondsToFirebase();
};

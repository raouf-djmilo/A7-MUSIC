import { AppState } from 'react-native';
import { create } from 'zustand';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { auth, setFirestoreNetworkEnabled } from '../lib/firebase';

// Key for recording whether this device has ever had an authenticated session
export const HAS_EVER_LOGGED_IN_KEY = '@a7flow_has_ever_logged_in';
export const PENDING_ACTIVITIES_KEY = '@a7flow_pending_offline_activities';

// Event bus for network state changes
type NetworkListener = (isOnline: boolean) => void;
const listeners: Set<NetworkListener> = new Set();

export const NetworkEventBus = {
  subscribe: (listener: NetworkListener) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  emit: (isOnline: boolean) => {
    listeners.forEach((listener) => {
      try {
        listener(isOnline);
      } catch (e) {
        console.warn('[NetworkEventBus] Error in listener:', e);
      }
    });
  },
};

export interface NetworkState {
  isOnline: boolean;
  isConnected: boolean;
  isInternetReachable: boolean | null;
  connectionType: string;
  isAuthBlockedDueToNoNetwork: boolean;
  hasCachedSession: boolean;
  isCheckingPrerequisite: boolean;

  setNetworkState: (state: Partial<NetworkState>) => void;
  checkSessionAndNetwork: () => Promise<void>;
  recordSuccessfulLogin: () => Promise<void>;
}

// ── Dynamic NetInfo Loader ──
let NetInfoModule: any = null;
try {
  const mod = require('@react-native-community/netinfo');
  NetInfoModule = mod.default || mod;
} catch (e) {
  // Graceful fallback for non-native environments
}

export const useNetworkStore = create<NetworkState>((set, get) => ({
  isOnline: true,
  isConnected: true,
  isInternetReachable: true,
  connectionType: 'unknown',
  isAuthBlockedDueToNoNetwork: false,
  hasCachedSession: true,
  isCheckingPrerequisite: false,

  setNetworkState: (partial) => {
    const prevState = get();
    set(partial);

    // If connectivity state changed, keep Firestore transport synced & notify subscribers
    if (partial.isOnline !== undefined && partial.isOnline !== prevState.isOnline) {
      setFirestoreNetworkEnabled(partial.isOnline && AppState.currentState === 'active').catch(() => {});
      NetworkEventBus.emit(partial.isOnline);
    }
  },

  checkSessionAndNetwork: async () => {
    set({ isCheckingPrerequisite: true });
    try {
      // 1. Check cached session across storage sources
      const userToken = await AsyncStorage.getItem('userToken');
      const userData = await AsyncStorage.getItem('userData');
      const hasEver = await AsyncStorage.getItem(HAS_EVER_LOGGED_IN_KEY);
      
      const firebaseSessionExists = Boolean(auth.currentUser);
      const hasSession = Boolean(userToken || userData || hasEver === 'true' || firebaseSessionExists);

      // 2. Query hardware connectivity
      let online = get().isOnline;
      if (NetInfoModule?.fetch) {
        try {
          const state = await NetInfoModule.fetch();
          online = Boolean(state.isConnected && (state.isInternetReachable === null || state.isInternetReachable));
          set({
            isConnected: Boolean(state.isConnected),
            isInternetReachable: state.isInternetReachable,
            connectionType: state.type || 'unknown',
            isOnline: online,
          });
        } catch (e) {
          // fallback
        }
      }

      // Allow opening & using the app completely offline (Downloads & Library remain accessible)
      setFirestoreNetworkEnabled(online && AppState.currentState === 'active').catch(() => {});
      set({
        hasCachedSession: hasSession,
        isAuthBlockedDueToNoNetwork: false,
        isCheckingPrerequisite: false,
      });
    } catch (e) {
      console.warn('[NetworkService] Error checking session prerequisite:', e);
      set({ isCheckingPrerequisite: false });
    }
  },

  recordSuccessfulLogin: async () => {
    try {
      await AsyncStorage.setItem(HAS_EVER_LOGGED_IN_KEY, 'true');
      set({ hasCachedSession: true, isAuthBlockedDueToNoNetwork: false });
    } catch (e) {}
  },
}));

// ── Background Network Hardware Listener ──
let isListenerActive = false;
let netInfoUnsubscribe: (() => void) | null = null;

export function initNetworkMonitor() {
  if (isListenerActive) return;
  isListenerActive = true;

  if (NetInfoModule?.addEventListener) {
    netInfoUnsubscribe = NetInfoModule.addEventListener((state: any) => {
      const isConnected = Boolean(state.isConnected);
      const isReachable = state.isInternetReachable;
      // In offline / airplane mode: isConnected is false or isInternetReachable is false
      const isOnline = isConnected && (isReachable === null || isReachable);

      const store = useNetworkStore.getState();
      const wasOnline = store.isOnline;

      store.setNetworkState({
        isConnected,
        isInternetReachable: isReachable,
        connectionType: state.type || 'unknown',
        isOnline,
        // If network is restored, instantly unblock any initial lock
        ...(isOnline ? { isAuthBlockedDueToNoNetwork: false } : {}),
      });

      if (!wasOnline && isOnline) {
        console.log('[NetworkService] 🌐 Connection restored! Re-checking session & unlocking.');
        store.checkSessionAndNetwork();
      } else if (wasOnline && !isOnline) {
        console.log('[NetworkService] ⚠️ Device went OFFLINE. Activating Offline-First guard.');
        store.checkSessionAndNetwork();
      }
    });
  } else {
    // Lightweight HTTP health probe for web / fallback environments (paused when backgrounded)
    const checkInterval = setInterval(async () => {
      if (AppState.currentState !== 'active') return;
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 4000);
        const res = await fetch('https://clients3.google.com/generate_204', {
          method: 'HEAD',
          signal: controller.signal,
        });
        clearTimeout(timeout);
        const isOnline = res.status === 204 || res.ok;
        useNetworkStore.getState().setNetworkState({ isOnline });
      } catch (e) {
        useNetworkStore.getState().setNetworkState({ isOnline: false });
      }
    }, 15000);

    netInfoUnsubscribe = () => clearInterval(checkInterval);
  }

  // Initial check on boot
  useNetworkStore.getState().checkSessionAndNetwork();
}

export async function syncPendingOfflineActivities(): Promise<void> {}
export async function queueOfflineActivity(_activityData: any): Promise<void> {}

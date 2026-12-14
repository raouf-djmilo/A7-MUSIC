import React, { useRef } from 'react';
import { NavigationContainer, DefaultTheme as NavDefaultTheme, DarkTheme as NavDarkTheme } from '@react-navigation/native';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider, initialWindowMetrics } from 'react-native-safe-area-context';
import { View, StyleSheet, Platform, AppState } from 'react-native';
import 'react-native-gesture-handler';
import { GestureHandlerRootView } from 'react-native-gesture-handler';

// Providers
import { AuthProvider, useAuth } from './src/providers/AuthProvider';
import { ThemeProvider, useTheme } from './src/theme/ThemeContext';
import { useSyncNativeAppearance } from './src/hooks/useSyncNativeAppearance';

// Navigator & Components
import { RootNavigator } from './src/navigation/RootNavigator';
import { InAppToast, setupToast } from './src/components/InAppToast';
import { AuthPromptModal, setupAuthPrompt } from './src/components/AuthPromptModal';
import { navigationRef } from './src/navigation/navigationService';
import { UnifiedPlayerSheet } from './src/components/UnifiedPlayerSheet';
import { GlobalAudioBridge } from './src/components/GlobalAudioBridge';
import { Image } from 'expo-image';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { SetupService, setTrackPlayerBackgroundMode } from './src/lib/trackPlayerServices';
import { setFirestoreNetworkEnabled } from './src/lib/firebase';
import { configureAudioSession, stopSilentBackgroundKeepAlive } from './src/services/audioSessionService';
import { nativeAudioService } from './src/services/nativeAudioService';
import { useAudioStore } from './src/store/useAudioStore';
import { initNetworkMonitor, useNetworkStore } from './src/services/networkService';
import { OfflineGuardModal } from './src/components/OfflineGuardModal';
import { OfflineStatusBanner } from './src/components/OfflineStatusBanner';
import { inspectOfflineStorage } from './src/services/downloadService';
import { useUpdateStore, runSmartOtaMigrationIfNeeded } from './src/services/updateService';
import { OtaUpdateProgressModal } from './src/components/OtaUpdateProgressModal';
import { GlobalShareLinkBridge } from './src/features/downloads/components/GlobalShareLinkBridge';
import {
  getNotifications,
  safeGetPermissionsAsync,
  safeRequestPermissionsAsync,
  safeSetNotificationHandler,
} from './src/services/notificationService';
import { initPushNotificationService } from './src/services/pushNotificationService';

const AppContent = () => {
  const { theme, isDark } = useTheme();
  const { session } = useAuth();
  const toastRef = useRef<any>(null);
  const authPromptRef = useRef<any>(null);

  // Synchronize internal app theme preference with native UIWindow (iOS UITabBar & Android System)
  useSyncNativeAppearance(isDark);

  return (
    <View style={[styles.root, { backgroundColor: theme.background }]}>
      <StatusBar style={theme.statusBar} />
      <RootNavigator />
      
      {/* 🎵 Global Audio Bridge & Unified Player active for all users (Registered & Guests) */}
      <UnifiedPlayerSheet />
      <GlobalAudioBridge />

      {/* 🛡️ Enterprise First-Time Offline Session Guard */}
      <OfflineGuardModal />

      {/* ☁️ Non-blocking Apple Liquid Glass Offline Notification Pill */}
      <OfflineStatusBanner />

      {/* ⚡ Professional OTA Update Progress & Restart Modal */}
      <OtaUpdateProgressModal />

      {/* 🔗 Global iOS Share Extension & Deep-Link Download Sheet Bridge */}
      <GlobalShareLinkBridge />

      <InAppToast
        ref={(r) => {
          toastRef.current = r;
          if (r) setupToast(r);
        }}
      />

      <AuthPromptModal
        ref={(r) => {
          authPromptRef.current = r;
          if (r) setupAuthPrompt(r);
        }}
      />
    </View>
  );
};

export default function App() {
  React.useEffect(() => {
    // 🌐 Real-Time Network Hardware Monitor & Offline Guard
    initNetworkMonitor();

    // 🧠 Smart Data Schema Migration (cleans stale caches across OTA updates safely)
    runSmartOtaMigrationIfNeeded().catch(() => {});

    // 💾 Physical Offline Storage Inspection (deferred to ensure 0ms UI mount)
    const storageTimer = setTimeout(() => {
      inspectOfflineStorage();
    }, 2000);

    // 🔔 Configure foreground notification presentation on every launch + handle notification tap
    safeSetNotificationHandler({
      handleNotification: async () => ({
        shouldShowAlert: true,
        shouldPlaySound: true,
        shouldSetBadge: true,
        shouldShowBanner: true,
        shouldShowList: true,
      }),
    });

    // ⚡ Silent iOS Fast OTA Check & Background Pre-Fetch (skipped completely while offline)
    const otaTimer = setTimeout(() => {
      if (useNetworkStore.getState().isOnline && AppState.currentState === 'active') {
        useUpdateStore.getState().checkAndStageOtaInBackground().catch(() => {});
      }
    }, 4500);

    // 🔔 Open OTA Update Progress Modal when user taps the system update notification (foreground or cold launch)
    const notif = getNotifications();
    notif
      ?.getLastNotificationResponseAsync?.()
      .then((response: any) => {
        const data = response?.notification?.request?.content?.data;
        if (data?.action === 'ota_update') {
          notif?.setBadgeCountAsync?.(0).catch(() => {});
          useUpdateStore.getState().openOtaModal();
        }
      })
      .catch(() => {});

    const notifSub = notif?.addNotificationResponseReceivedListener?.((response: any) => {
      const data = response?.notification?.request?.content?.data;
      if (data?.action === 'ota_update') {
        notif?.setBadgeCountAsync?.(0).catch(() => {});
        useUpdateStore.getState().openOtaModal();
      }
    });

    const cleanupPushNotifications = initPushNotificationService();

    let lastForegroundOtaCheck = Date.now();

    // 🚀 Prepare TrackPlayer lazily without activating AVAudioSession / silent keep-alive until play starts
    const setupAudio = async () => {
      try {
        const savedBg = await AsyncStorage.getItem('@nouble_background_playback_pref');
        const bgEnabled = savedBg !== null ? savedBg === 'true' : true;
        await SetupService();
        useAudioStore.getState().setBackgroundAudioEnabled(bgEnabled);
      } catch (e) {
        console.warn('Audio Setup Error:', e);
      }
    };
    setupAudio();

    // 🔔 Request System Media/Notification Permission cleanly once on initial app entry
    const permissionTimer = setTimeout(async () => {
      try {
        const alreadyPrompted = await AsyncStorage.getItem('@a7music_initial_notif_prompt_v1');
        if (alreadyPrompted) return;
        await AsyncStorage.setItem('@a7music_initial_notif_prompt_v1', 'true');

        const perms = await safeGetPermissionsAsync();
        let granted = perms.granted;
        if (!granted && perms.canAskAgain) {
          const req = await safeRequestPermissionsAsync();
          granted = req.granted;
        }
        if (granted) {
          await AsyncStorage.setItem('@a7music_notifications_opt_in', 'true');
        }
      } catch {}
    }, 1400);

    // 📱 Ultra-Low-Footprint Background Lifecycle & Deterministic Background Audio Guard
    const appStateSubscription = AppState.addEventListener('change', (nextAppState) => {
      const { isPlaying, backgroundAudioEnabled, activeEngine, pauseTrack } = useAudioStore.getState();

      if (nextAppState === 'background') {
        // 1. Silence Firestore long-polling retries while user is in another app or screen is locked
        setFirestoreNetworkEnabled(false).catch(() => {});
        // 2. Stop 2x-3x/sec native-to-JS progress bridge wakeups so iOS hardware AVPlayer runs at ~1% CPU
        setTrackPlayerBackgroundMode(true).catch(() => {});
        nativeAudioService.setBackgroundPowerSaving(true);
        // 3. Hand decoded artwork bitmap RAM back to iOS so other apps stay lag-free
        Image.clearMemoryCache().catch(() => {});

        // 4. Never keep the silent PCM anchor running for native/paused playback
        if (!backgroundAudioEnabled || !isPlaying || activeEngine === 'native') {
          stopSilentBackgroundKeepAlive();
        }
        // 5. When Background Playback is OFF: exiting the app or locking stops playback completely
        if (!backgroundAudioEnabled && isPlaying) {
          console.log('[Background Guard] App backgrounded/locked with background audio OFF -> Stopping playback');
          pauseTrack();
        }
      } else if (nextAppState === 'active') {
        const isOnlineNow = useNetworkStore.getState().isOnline;
        // Restore Firestore transport ONLY when actually online
        setFirestoreNetworkEnabled(isOnlineNow).catch(() => {});
        // Restore live foreground timeline ticks & snap immediately to current timestamp
        setTrackPlayerBackgroundMode(false).catch(() => {});
        nativeAudioService.setBackgroundPowerSaving(false);

        if (backgroundAudioEnabled && isPlaying) {
          configureAudioSession(true, false, activeEngine).catch(() => {});
        }
        // Check OTA silently when returning to foreground ONLY while online (throttled every 10 minutes)
        if (isOnlineNow && Date.now() - lastForegroundOtaCheck > 10 * 60 * 1000) {
          lastForegroundOtaCheck = Date.now();
          useUpdateStore.getState().checkAndStageOtaInBackground().catch(() => {});
        }
      }
    });

    return () => {
      clearTimeout(storageTimer);
      clearTimeout(otaTimer);
      clearTimeout(permissionTimer);
      notifSub?.remove?.();
      cleanupPushNotifications();
      appStateSubscription.remove();
    };
  }, []);

  const getActiveRouteName = (state: any): string => {
    if (!state) return '';
    const route = state.routes[state.index ?? 0];
    if (route.state) {
      return getActiveRouteName(route.state);
    }
    return route.name || '';
  };

  const navRef = useRef<any>(null);

  return (
    <GestureHandlerRootView style={{ flex: 1, backgroundColor: '#0D1117' }}>
      <SafeAreaProvider initialMetrics={Platform.OS === 'web' ? undefined : initialWindowMetrics}>
        <AuthProvider>
          <ThemeProvider>
            <ThemedNavigationContainer getActiveRouteName={getActiveRouteName} />
          </ThemeProvider>
        </AuthProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

const ThemedNavigationContainer = ({ getActiveRouteName }: any) => {
  const { theme, isDark } = useTheme();

  const navigationTheme = React.useMemo(() => {
    const base = isDark ? NavDarkTheme : NavDefaultTheme;
    return {
      ...base,
      colors: {
        ...base.colors,
        background: theme.background,
        card: theme.surface,
        text: theme.textPrimary,
        border: theme.border,
        primary: theme.accentSport,
      },
    };
  }, [isDark, theme]);

  return (
    <NavigationContainer
      ref={navigationRef}
      theme={navigationTheme}
      onReady={() => {
        const state = navigationRef.getRootState();
        const activeRouteName = getActiveRouteName(state);
        if (activeRouteName) {
          useAudioStore.getState().setCurrentRouteName(activeRouteName);
        }
      }}
      onStateChange={(state) => {
        const activeRouteName = getActiveRouteName(state);
        if (activeRouteName) {
          useAudioStore.getState().setCurrentRouteName(activeRouteName);
        }
      }}
    >
      <AppContent />
    </NavigationContainer>
  );
};

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000' },
});

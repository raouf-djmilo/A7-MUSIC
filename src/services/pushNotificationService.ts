import { Platform } from 'react-native';
import Constants from 'expo-constants';
import * as Updates from 'expo-updates';
import { doc, serverTimestamp, setDoc } from 'firebase/firestore';
import { auth, db } from '../lib/firebase';
import { useNetworkStore } from './networkService';
import {
  getNotifications,
  isPushSupported,
  safeGetPermissionsAsync,
  safeRequestPermissionsAsync,
} from './notificationService';

const DEVICE_TOKENS_COLLECTION = 'device_tokens';

function getRuntimeVersion(): string {
  return String(
    Updates.runtimeVersion ||
      Constants?.expoConfig?.runtimeVersion ||
      Constants?.expoConfig?.version ||
      '1.6.5'
  );
}

/**
 * Requests notification permission, fetches the Expo Push Token,
 * and upserts it into Firestore `device_tokens` for OTA push delivery.
 */
export async function registerDevicePushToken(): Promise<string | null> {
  if (!isPushSupported) return null;
  if (!useNetworkStore.getState().isOnline) return null;

  const notif = getNotifications();
  if (!notif?.getExpoPushTokenAsync) return null;

  try {
    const perms = await safeGetPermissionsAsync();
    let granted = perms.granted;

    if (!granted && perms.canAskAgain) {
      const req = await safeRequestPermissionsAsync();
      granted = req.granted;
    }

    if (!granted) return null;

    const projectId =
      Constants?.expoConfig?.extra?.eas?.projectId ??
      (Constants as any)?.easConfig?.projectId;

    const tokenResult = projectId
      ? await notif.getExpoPushTokenAsync({ projectId })
      : await notif.getExpoPushTokenAsync();

    const token = tokenResult?.data;
    if (!token) return null;

    const docId = token.replace(/[^a-zA-Z0-9_-]/g, '_');
    await setDoc(
      doc(db, DEVICE_TOKENS_COLLECTION, docId),
      {
        token,
        platform: Platform.OS,
        runtimeVersion: getRuntimeVersion(),
        userId: auth.currentUser?.uid ?? null,
        updatedAt: serverTimestamp(),
      },
      { merge: true }
    );

    return token;
  } catch (error) {
    console.warn('[pushNotificationService] Failed to register device token:', error);
    return null;
  }
}

/**
 * Checks, fetches, and immediately reloads the app when an OTA update is available.
 */
export async function applyOtaUpdateFromPush(): Promise<void> {
  try {
    if (!Updates.isEnabled) return;
    const check = await Updates.checkForUpdateAsync();
    if (!check.isAvailable) return;
    const fetched = await Updates.fetchUpdateAsync();
    if (fetched.isNew) {
      await Updates.reloadAsync();
    }
  } catch (error) {
    console.warn('[pushNotificationService] Auto-OTA reload failed:', error);
  }
}

function handleNotificationResponse(response: any): void {
  const data = response?.notification?.request?.content?.data;
  if (data?.type === 'ota_update' || data?.action === 'ota_update') {
    const notif = getNotifications();
    notif?.setBadgeCountAsync?.(0).catch(() => {});
    applyOtaUpdateFromPush().catch(() => {});
  }
}

/**
 * Initializes Firebase push token registration and lock-screen OTA tap handling.
 * Returns a cleanup callback for the notification response listener.
 */
export function initPushNotificationService(): () => void {
  registerDevicePushToken().catch(() => {});

  const notif = getNotifications();
  if (!notif) return () => {};

  notif
    .getLastNotificationResponseAsync?.()
    .then((response: any) => {
      if (response) handleNotificationResponse(response);
    })
    .catch(() => {});

  const subscription = notif.addNotificationResponseReceivedListener?.(
    (response: any) => {
      handleNotificationResponse(response);
    }
  );

  return () => {
    subscription?.remove?.();
  };
}

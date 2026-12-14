import AsyncStorage from '@react-native-async-storage/async-storage';
import { initializeApp, getApps, getApp, FirebaseApp } from 'firebase/app';
import {
  getAuth,
  initializeAuth,
  Auth,
  // @ts-ignore: getReactNativePersistence is exported in RN bundle of firebase/auth
  getReactNativePersistence,
} from 'firebase/auth';
import {
  disableNetwork,
  enableNetwork,
  getFirestore,
  initializeFirestore,
  Firestore,
} from 'firebase/firestore';

export const firebaseConfig = {
  apiKey: 'AIzaSyAEU3BZteq_OvKEWmK7GKJZAZH5zV4WTNs',
  authDomain: 'music.a7guide.click',
  projectId: 'a7-music-app-dz',
  storageBucket: 'a7-music-app-dz.firebasestorage.app',
  messagingSenderId: '311336299532',
  appId: '1:311336299532:web:87de6d86f7bb0c755a1229',
};

const app: FirebaseApp = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);

let authInstance: Auth;
try {
  authInstance =
    typeof getReactNativePersistence === 'function'
      ? initializeAuth(app, {
          persistence: getReactNativePersistence(AsyncStorage),
        })
      : getAuth(app);
} catch {
  authInstance = getAuth(app);
}

let dbInstance: Firestore;
try {
  dbInstance = initializeFirestore(app, {
    experimentalForceLongPolling: true,
  });
} catch {
  dbInstance = getFirestore(app);
}

export const firebaseApp = app;
export const auth = authInstance;
export const db: Firestore = dbInstance;

// Idempotent Firestore network toggle so `experimentalForceLongPolling` NEVER spins
// background/offline XHR retry loops when the device has no internet or is in another app.
let _firestoreNetworkEnabled: boolean | null = null;
export const setFirestoreNetworkEnabled = async (enabled: boolean): Promise<void> => {
  if (_firestoreNetworkEnabled === enabled) return;
  _firestoreNetworkEnabled = enabled;
  try {
    if (enabled) {
      await enableNetwork(dbInstance);
    } else {
      await disableNetwork(dbInstance);
    }
  } catch {
    // Non-fatal if Firestore is mid-transition
  }
};

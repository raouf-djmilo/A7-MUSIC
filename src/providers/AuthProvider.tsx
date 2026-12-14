import React, { createContext, useState, useEffect, useContext, useRef, useCallback } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithCredential,
  signOut,
  updateProfile,
  User as FirebaseAuthUser,
} from 'firebase/auth';
import { auth } from '../lib/firebase';
import {
  getFirebaseUserProfile,
  upsertFirebaseUserProfile,
} from '../services/firebaseMusicDb';
import { useAudioStore } from '../store/useAudioStore';
import { NetworkEventBus, useNetworkStore } from '../services/networkService';
import { useLanguageStore } from '../store/useLanguageStore';
import {
  clearGoogleOAuthTokens,
  getValidGoogleAccessToken,
  isRunningInExpoGo,
  runGoogleOAuthFlowAsync,
  saveGoogleOAuthTokens,
} from '../config/googleAuth';
import {
  clearYouTubeTasteCache,
  getCachedYouTubeTasteProfile,
  syncYouTubeAccountData,
  YouTubeAccountTasteProfile,
} from '../services/youtubeAccountSyncService';
import {
  resetInfiniteRadioSession,
  setRecommendationUserScope,
} from '../services/infiniteRecommendationEngine';
import { clearHomeFeedCache } from '../services/recommendation';
import { flushListeningSecondsToFirebase } from '../services/listeningTimeService';

export type User = {
  id: string;
  email: string;
  full_name?: string;
  username?: string;
  bio?: string;
  phone_number?: string;
  avatar_url?: string;
  total_listening_seconds?: number;
  auth_provider?: 'google';
  youtube_channel_id?: string;
  youtube_channel_title?: string;
  created_at?: string;
  updated_at?: string;
};

type AuthSession = {
  token: string;
  user: User;
};

type AuthContextType = {
  session: AuthSession | null;
  user: User | null;
  loading: boolean;
  isGuest: boolean;
  youtubeProfile: YouTubeAccountTasteProfile | null;
  youtubeSyncing: boolean;
  signInWithGoogle: (options?: {
    includeYouTubeScope?: boolean;
  }) => Promise<{ data: AuthSession | null; error: string | null }>;
  syncYouTubeNow: (options?: {
    promptReauthIfMissingScope?: boolean;
  }) => Promise<YouTubeAccountTasteProfile | null>;
  logout: () => Promise<void>;
  updateUser: (updates: Partial<User>) => Promise<void>;
};

const AuthContext = createContext<AuthContextType>({
  session: null,
  user: null,
  loading: true,
  isGuest: true,
  youtubeProfile: null,
  youtubeSyncing: false,
  signInWithGoogle: async () => ({ data: null, error: null }),
  syncYouTubeNow: async () => null,
  logout: async () => {},
  updateUser: async () => {},
});

function buildFallbackHandle(email?: string | null, displayName?: string | null, uid?: string): string {
  const rawBase = (email ? email.split('@')[0] : displayName) || '';
  const cleaned = rawBase.toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 18);
  if (cleaned.length >= 3) return cleaned;
  return `a7_${(uid || 'listener').slice(0, 6).toLowerCase()}`;
}

function mapGoogleAuthError(error: any, isAr: boolean): string {
  const msg = String(error?.message || error?.code || '');
  if (msg === 'OAUTH_CANCELLED') {
    return isAr ? 'تم إلغاء تسجيل الدخول عبر Google.' : 'Google sign-in was cancelled.';
  }
  if (msg === 'OAUTH_REQUIRES_NATIVE_IPA') {
    return isAr
      ? 'تسجيل الدخول عبر Google يتطلب تثبيت أحدث ملف IPA، يمكنك الدخول بالبريد الإلكتروني أو متابعة الاستماع كضيف.'
      : 'Google sign-in requires the latest IPA build. You can sign in via Email or continue as Guest.';
  }
  if (msg.includes('network-request-failed') || msg.toLowerCase().includes('network')) {
    return isAr
      ? 'تعذر الاتصال بالإنترنت. تحقق من الشبكة وحاول مجدداً.'
      : 'Network error. Please check your connection and try again.';
  }
  if (msg.includes('redirect_uri_mismatch') || msg.includes('invalid_request')) {
    return isAr
      ? 'تعذر التحقق من رابط العودة OAuth، يرجى المحاولة مرة أخرى.'
      : 'OAuth redirect verification failed. Please try again.';
  }
  if (msg.includes('access_denied')) {
    return isAr
      ? 'لم يتم منح صلاحية الوصول إلى حساب Google / YouTube.'
      : 'Access to your Google / YouTube account was denied.';
  }
  return isAr
    ? 'تعذر تسجيل الدخول عبر Google. يرجى المحاولة مرة أخرى.'
    : 'Could not sign in with Google. Please try again.';
}

export const AuthProvider = ({ children }: { children: React.ReactNode }) => {
  const [session, setSession] = useState<AuthSession | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [youtubeProfile, setYoutubeProfile] = useState<YouTubeAccountTasteProfile | null>(null);
  const [youtubeSyncing, setYoutubeSyncing] = useState(false);

  const activeSignInUidRef = useRef<string | null>(null);
  const manualSignInInFlightRef = useRef(false);

  const runYouTubeSyncForUser = useCallback(
    async (
      uid: string,
      options?: { syncPlaylistsToFirestore?: boolean; force?: boolean }
    ): Promise<YouTubeAccountTasteProfile | null> => {
      if (!uid) return null;
      setYoutubeSyncing(true);
      try {
        const profile = await syncYouTubeAccountData(uid, {
          syncPlaylistsToFirestore: options?.syncPlaylistsToFirestore ?? true,
          force: options?.force ?? false,
        });
        setYoutubeProfile(profile);

        if (profile.likedMusicTracks.length > 0) {
          await useAudioStore
            .getState()
            .ingestExternalLikedTracks(profile.likedMusicTracks, uid);
        }

        // Enrich user state locally with synced YouTube channel info
        if (profile.channelId || profile.channelTitle || profile.channelAvatar) {
          setUser((prev) => {
            if (!prev || prev.id !== uid) return prev;
            const nextUser: User = {
              ...prev,
              youtube_channel_id: profile.channelId || prev.youtube_channel_id,
              youtube_channel_title: profile.channelTitle || prev.youtube_channel_title,
              avatar_url: prev.avatar_url || profile.channelAvatar || undefined,
            };
            AsyncStorage.setItem('userData', JSON.stringify(nextUser)).catch(() => {});
            setSession((prevSess) =>
              prevSess && prevSess.user.id === uid ? { ...prevSess, user: nextUser } : prevSess
            );
            return nextUser;
          });
        }

        if (profile.syncStatus === 'synced') {
          resetInfiniteRadioSession();
        }
        return profile;
      } catch (e) {
        console.warn('[AuthProvider] YouTube sync warning:', e);
        return null;
      } finally {
        setYoutubeSyncing(false);
      }
    },
    []
  );

  const hydrateFirebaseUser = useCallback(
    async (fbUser: FirebaseAuthUser, options?: { awaitYouTubeSync?: boolean }): Promise<AuthSession> => {
      const isOnlineNow = useNetworkStore.getState().isOnline;

      // Offline-first fast path: NEVER spin remote Firebase Auth/Firestore/YouTube calls when offline
      if (!isOnlineNow) {
        let cachedUser: Partial<User> | null = null;
        let cachedToken = '';
        try {
          const [storedToken, storedUser] = await Promise.all([
            AsyncStorage.getItem('userToken'),
            AsyncStorage.getItem('userData'),
          ]);
          cachedToken = storedToken || '';
          if (storedUser) cachedUser = JSON.parse(storedUser);
        } catch {}

        const offlineUser: User = {
          id: fbUser.uid,
          email: fbUser.email || cachedUser?.email || '',
          full_name: fbUser.displayName || cachedUser?.full_name || 'A7 Listener',
          username:
            cachedUser?.username ||
            buildFallbackHandle(fbUser.email, fbUser.displayName || 'A7 Listener', fbUser.uid),
          bio: cachedUser?.bio,
          phone_number: cachedUser?.phone_number,
          avatar_url: cachedUser?.avatar_url || fbUser.photoURL || undefined,
          total_listening_seconds: cachedUser?.total_listening_seconds ?? 0,
          auth_provider: 'google',
          created_at: cachedUser?.created_at,
          updated_at: cachedUser?.updated_at || new Date().toISOString(),
        };

        const offlineSession: AuthSession = { token: cachedToken || fbUser.uid, user: offlineUser };
        setSession(offlineSession);
        setUser(offlineUser);
        await setRecommendationUserScope(fbUser.uid);
        await useAudioStore.getState().setActiveUserId(fbUser.uid);
        const cachedYt = await getCachedYouTubeTasteProfile(fbUser.uid);
        if (cachedYt) {
          setYoutubeProfile(cachedYt);
        }
        return offlineSession;
      }

      const token = await fbUser.getIdToken();
      let remoteProfile = null;
      try {
        remoteProfile = await getFirebaseUserProfile(fbUser.uid);
      } catch {}

      const resolvedAvatar =
        remoteProfile?.avatar_url && !remoteProfile.avatar_url.startsWith('avatar:')
          ? remoteProfile.avatar_url
          : fbUser.photoURL || remoteProfile?.avatar_url || undefined;

      const resolvedName =
        fbUser.displayName || remoteProfile?.full_name || 'A7 Listener';

      const resolvedUsername =
        remoteProfile?.username || buildFallbackHandle(fbUser.email, resolvedName, fbUser.uid);

      const appUser: User = {
        id: fbUser.uid,
        email: fbUser.email || remoteProfile?.email || '',
        full_name: resolvedName,
        username: resolvedUsername,
        bio: remoteProfile?.bio,
        phone_number: remoteProfile?.phone_number,
        avatar_url: resolvedAvatar,
        total_listening_seconds: remoteProfile?.total_listening_seconds ?? 0,
        auth_provider: 'google',
        created_at: remoteProfile?.created_at,
        updated_at: new Date().toISOString(),
      };

      // Persist ONLY strict firestore.rules-whitelisted fields
      upsertFirebaseUserProfile(fbUser.uid, {
        id: appUser.id,
        email: appUser.email,
        full_name: appUser.full_name,
        username: appUser.username,
        bio: appUser.bio,
        phone_number: appUser.phone_number,
        avatar_url: appUser.avatar_url,
      }).catch(() => {});

      const nextSession: AuthSession = { token, user: appUser };
      setSession(nextSession);
      setUser(appUser);
      await AsyncStorage.multiSet([
        ['userToken', token],
        ['userData', JSON.stringify(appUser)],
      ]);

      await setRecommendationUserScope(fbUser.uid);
      const audioStore = useAudioStore.getState();
      await audioStore.setActiveUserId(fbUser.uid);
      await audioStore.fetchInitialLikes(fbUser.uid);

      const cachedYt = await getCachedYouTubeTasteProfile(fbUser.uid);
      if (cachedYt) {
        setYoutubeProfile(cachedYt);
        if (cachedYt.likedMusicTracks.length > 0) {
          await useAudioStore
            .getState()
            .ingestExternalLikedTracks(cachedYt.likedMusicTracks, fbUser.uid);
        }
      }

      const tokenStatus = await getValidGoogleAccessToken(fbUser.uid).catch(() => ({
        accessToken: null,
        hasYouTubeScope: false,
      }));
      if (tokenStatus.accessToken && tokenStatus.hasYouTubeScope) {
        if (options?.awaitYouTubeSync) {
          await runYouTubeSyncForUser(fbUser.uid, {
            syncPlaylistsToFirestore: true,
            force: true,
          });
        } else {
          // Background sync uses 6-hour quota-safe cache unless expired or stale
          runYouTubeSyncForUser(fbUser.uid, {
            syncPlaylistsToFirestore: true,
            force: false,
          }).catch(() => {});
        }
      }

      return nextSession;
    },
    [runYouTubeSyncForUser]
  );

  // Restore local cache fast & subscribe to Firebase Auth state
  useEffect(() => {
    let mounted = true;

    const loadCachedSession = async () => {
      try {
        const [token, userDataStr] = await Promise.all([
          AsyncStorage.getItem('userToken'),
          AsyncStorage.getItem('userData'),
        ]);
        if (mounted && token && userDataStr) {
          const parsedUser: User = JSON.parse(userDataStr);
          setSession({ token, user: parsedUser });
          setUser(parsedUser);
          await setRecommendationUserScope(parsedUser.id);
          await useAudioStore.getState().setActiveUserId(parsedUser.id);

          const cachedYt = await getCachedYouTubeTasteProfile(parsedUser.id);
          if (mounted && cachedYt) {
            setYoutubeProfile(cachedYt);
          }
        } else if (mounted) {
          await setRecommendationUserScope(null);
          await useAudioStore.getState().setActiveUserId(null);
        }
      } catch {
      } finally {
        if (mounted) setLoading(false);
      }
    };
    loadCachedSession();

    const unsubscribe = onAuthStateChanged(auth, async (fbUser) => {
      if (!mounted) return;
      if (fbUser) {
        // Avoid double-sync race while signInWithGoogle is saving OAuth tokens & hydrating
        if (manualSignInInFlightRef.current && activeSignInUidRef.current === fbUser.uid) {
          return;
        }
        try {
          await hydrateFirebaseUser(fbUser, { awaitYouTubeSync: false });
          await useNetworkStore.getState().recordSuccessfulLogin();
        } catch (err) {
          console.warn('[AuthProvider] Auth state hydrate warning:', err);
        } finally {
          if (mounted) setLoading(false);
        }
      } else {
        setSession(null);
        setUser(null);
        setYoutubeProfile(null);
        await AsyncStorage.multiRemove(['userToken', 'userData']);
        await setRecommendationUserScope(null);
        await useAudioStore.getState().setActiveUserId(null);
        resetInfiniteRadioSession();
        if (mounted) setLoading(false);
      }
    });

    // Lazily re-hydrate cloud profile/likes once when returning from offline -> online
    const unsubNet = NetworkEventBus.subscribe((online) => {
      if (!mounted || !online) return;
      const fbUser = auth.currentUser;
      if (fbUser && !manualSignInInFlightRef.current) {
        hydrateFirebaseUser(fbUser, { awaitYouTubeSync: false }).catch(() => {});
      }
    });

    return () => {
      mounted = false;
      unsubscribe();
      unsubNet();
    };
  }, [hydrateFirebaseUser]);

  const signInWithGoogle = useCallback(
    async (options?: {
      includeYouTubeScope?: boolean;
    }): Promise<{ data: AuthSession | null; error: string | null }> => {
      const isAr = useLanguageStore.getState().language === 'ar';
      manualSignInInFlightRef.current = true;
      activeSignInUidRef.current = null;

      try {
        const tokens = await runGoogleOAuthFlowAsync({
          includeYouTubeScope: options?.includeYouTubeScope ?? false,
          language: isAr ? 'ar' : 'en',
        });

        const credential = GoogleAuthProvider.credential(
          tokens.idToken || null,
          tokens.accessToken || null
        );
        const userCredential = await signInWithCredential(auth, credential);
        const fbUser = userCredential.user;
        activeSignInUidRef.current = fbUser.uid;

        // Save Google OAuth + YouTube tokens BEFORE hydrating so YouTube API calls succeed immediately
        await saveGoogleOAuthTokens(fbUser.uid, tokens);

        const nextSession = await hydrateFirebaseUser(fbUser, {
          awaitYouTubeSync: true,
        });
        await useNetworkStore.getState().recordSuccessfulLogin();

        return { data: nextSession, error: null };
      } catch (err: any) {
        console.warn('[AuthProvider] Google sign-in error:', err?.message || err);
        return { data: null, error: mapGoogleAuthError(err, isAr) };
      } finally {
        manualSignInInFlightRef.current = false;
        activeSignInUidRef.current = null;
      }
    },
    [hydrateFirebaseUser]
  );

  const syncYouTubeNow = useCallback(
    async (options?: {
      promptReauthIfMissingScope?: boolean;
    }): Promise<YouTubeAccountTasteProfile | null> => {
      if (!user?.id) return null;
      const isAr = useLanguageStore.getState().language === 'ar';

      const tokenStatus = await getValidGoogleAccessToken(user.id);
      if (
        (!tokenStatus.accessToken || !tokenStatus.hasYouTubeScope) &&
        options?.promptReauthIfMissingScope
      ) {
        try {
          const freshTokens = await runGoogleOAuthFlowAsync({
            includeYouTubeScope: true,
            loginHint: user.email || undefined,
            language: isAr ? 'ar' : 'en',
          });
          await saveGoogleOAuthTokens(user.id, freshTokens);
        } catch (err) {
          console.warn('[AuthProvider] YouTube scope re-auth cancelled/failed:', err);
          return null;
        }
      }

      return runYouTubeSyncForUser(user.id, {
        syncPlaylistsToFirestore: true,
        force: true,
      });
    },
    [user?.id, user?.email, runYouTubeSyncForUser]
  );

  const updateUser = useCallback(
    async (updates: Partial<User>) => {
      try {
        if (auth.currentUser && (updates.full_name || updates.avatar_url)) {
          await updateProfile(auth.currentUser, {
            displayName: updates.full_name || auth.currentUser.displayName || undefined,
            photoURL:
              updates.avatar_url && !updates.avatar_url.startsWith('avatar:')
                ? updates.avatar_url
                : auth.currentUser.photoURL || undefined,
          }).catch(() => {});
        }
        if (user?.id) {
          const allowedFirestoreUpdates: Record<string, any> = {};
          if (updates.full_name !== undefined) allowedFirestoreUpdates.full_name = updates.full_name;
          if (updates.username !== undefined) allowedFirestoreUpdates.username = updates.username;
          if (updates.bio !== undefined) allowedFirestoreUpdates.bio = updates.bio;
          if (updates.phone_number !== undefined) allowedFirestoreUpdates.phone_number = updates.phone_number;
          if (updates.avatar_url !== undefined) allowedFirestoreUpdates.avatar_url = updates.avatar_url;

          if (Object.keys(allowedFirestoreUpdates).length > 0) {
            await upsertFirebaseUserProfile(user.id, allowedFirestoreUpdates);
          }
        }

        setUser((prev) => {
          const updated = prev ? { ...prev, ...updates } : (updates as User);
          AsyncStorage.setItem('userData', JSON.stringify(updated)).catch(() => {});
          setSession((prevSess) =>
            prevSess ? { ...prevSess, user: updated } : prevSess
          );
          return updated;
        });
      } catch (error) {
        console.error('Failed to update user:', error);
      }
    },
    [user?.id]
  );

  const logout = useCallback(async () => {
    const uidToClear = user?.id;
    try {
      try {
        await useAudioStore.getState().stopTrack();
      } catch (audioErr) {
        console.warn('Error stopping audio on logout:', audioErr);
      }

      await flushListeningSecondsToFirebase().catch(() => {});
      if (uidToClear) {
        await clearGoogleOAuthTokens(uidToClear).catch(() => {});
        await clearYouTubeTasteCache(uidToClear).catch(() => {});
        await clearHomeFeedCache(uidToClear).catch(() => {});
      }

      await signOut(auth);
      setSession(null);
      setUser(null);
      setYoutubeProfile(null);
      await AsyncStorage.multiRemove(['userToken', 'userData']);

      await setRecommendationUserScope(null);
      await useAudioStore.getState().setActiveUserId(null);
      resetInfiniteRadioSession();
    } catch (error) {
      console.error('Error during logout:', error);
    }
  }, [user?.id]);

  const isGuest = !session;

  return (
    <AuthContext.Provider
      value={{
        session,
        user,
        loading,
        isGuest,
        youtubeProfile,
        youtubeSyncing,
        signInWithGoogle,
        syncYouTubeNow,
        logout,
        updateUser,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => useContext(AuthContext);

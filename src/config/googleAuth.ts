import AsyncStorage from '@react-native-async-storage/async-storage';
import { requireOptionalNativeModule } from 'expo';
import Constants, { ExecutionEnvironment } from 'expo-constants';
import { Platform } from 'react-native';

const hasNativeWebBrowserModule = (): boolean => {
  try {
    return Boolean(requireOptionalNativeModule('ExpoWebBrowser'));
  } catch {
    return false;
  }
};

const hasNativeCryptoModule = (): boolean => {
  try {
    return Boolean(requireOptionalNativeModule('ExpoCrypto'));
  } catch {
    return false;
  }
};

function getWebBrowserModule(): typeof import('expo-web-browser') | null {
  if (!hasNativeWebBrowserModule()) return null;
  try {
    return require('expo-web-browser');
  } catch {
    return null;
  }
}

function getAuthSessionModule(): typeof import('expo-auth-session') | null {
  if (!hasNativeWebBrowserModule()) return null;
  try {
    return require('expo-auth-session');
  } catch {
    return null;
  }
}

function getCryptoModule(): typeof import('expo-crypto') | null {
  if (!hasNativeCryptoModule()) return null;
  try {
    return require('expo-crypto');
  } catch {
    return null;
  }
}

// Safely complete web/auth session only when native ExpoWebBrowser exists (guards legacy 1.6.5 IPA OTA launches)
try {
  getWebBrowserModule()?.maybeCompleteAuthSession?.();
} catch {
  // Non-fatal on binaries without native ExpoWebBrowser
}

export const FIREBASE_AUTH_BRIDGE_URL =
  'https://music.a7guide.click/auth-bridge.html';

export const GOOGLE_IOS_CLIENT_ID =
  '311336299532-42qcpnj6esn14i3a88fi6nrb0cbiueen.apps.googleusercontent.com';

export const GOOGLE_REVERSED_CLIENT_ID =
  'com.googleusercontent.apps.311336299532-42qcpnj6esn14i3a88fi6nrb0cbiueen';

export const YOUTUBE_READONLY_SCOPE = 'https://www.googleapis.com/auth/youtube.readonly';

export const GOOGLE_BASIC_SCOPES = [
  'openid',
  'https://www.googleapis.com/auth/userinfo.profile',
  'https://www.googleapis.com/auth/userinfo.email',
];

export const GOOGLE_YOUTUBE_SCOPES = [
  ...GOOGLE_BASIC_SCOPES,
  YOUTUBE_READONLY_SCOPE,
];

export const GOOGLE_DISCOVERY = {
  authorizationEndpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
  tokenEndpoint: 'https://oauth2.googleapis.com/token',
  revocationEndpoint: 'https://oauth2.googleapis.com/revoke',
  userInfoEndpoint: 'https://openidconnect.googleapis.com/userinfo',
};

export interface StoredGoogleOAuthTokens {
  accessToken: string;
  idToken?: string;
  refreshToken?: string;
  scope?: string;
  issuedAt: number; // epoch seconds
  expiresIn?: number; // seconds
  hasYouTubeScope: boolean;
}

const TOKEN_STORAGE_PREFIX = '@a7_google_oauth_v1_';

export function isRunningInExpoGo(): boolean {
  return Constants.executionEnvironment === ExecutionEnvironment.StoreClient;
}

export function getGoogleOAuthRedirectUri(): string {
  const AuthSession = getAuthSessionModule();
  if (!AuthSession) {
    return `${GOOGLE_REVERSED_CLIENT_ID}:/oauthredirect`;
  }
  if (Platform.OS === 'web') {
    return AuthSession.makeRedirectUri({ path: 'oauthredirect' });
  }
  return AuthSession.makeRedirectUri({
    native: `${GOOGLE_REVERSED_CLIENT_ID}:/oauthredirect`,
    scheme: GOOGLE_REVERSED_CLIENT_ID,
    path: 'oauthredirect',
  });
}

export function checkHasYouTubeScope(scopeStr?: string): boolean {
  if (!scopeStr) return false;
  return (
    scopeStr.includes('youtube.readonly') ||
    scopeStr.includes('https://www.googleapis.com/auth/youtube')
  );
}

function parseOAuthCallbackParams(url: string): Record<string, string> {
  const result: Record<string, string> = {};
  if (!url) return result;

  const parseSegment = (segment: string) => {
    if (!segment) return;
    for (const pair of segment.split('&')) {
      if (!pair) continue;
      const eqIdx = pair.indexOf('=');
      const rawKey = eqIdx >= 0 ? pair.slice(0, eqIdx) : pair;
      const rawVal = eqIdx >= 0 ? pair.slice(eqIdx + 1) : '';
      try {
        const key = decodeURIComponent(rawKey.replace(/\+/g, ' '));
        const val = decodeURIComponent(rawVal.replace(/\+/g, ' '));
        result[key] = val;
      } catch {
        result[rawKey] = rawVal;
      }
    }
  };

  const hashIdx = url.indexOf('#');
  const queryIdx = url.indexOf('?');
  if (queryIdx >= 0) {
    const queryEnd = hashIdx >= 0 && hashIdx > queryIdx ? hashIdx : url.length;
    parseSegment(url.slice(queryIdx + 1, queryEnd));
  }
  if (hashIdx >= 0) {
    parseSegment(url.slice(hashIdx + 1));
  }
  return result;
}

async function generateRandomHexState(): Promise<string> {
  const Crypto = getCryptoModule();
  if (Crypto?.getRandomBytesAsync) {
    const stateBytes = await Crypto.getRandomBytesAsync(16);
    return Array.from(stateBytes)
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  return `${Date.now().toString(16)}${Math.random().toString(16).slice(2, 14)}`;
}

async function runExpoGoBridgeOAuthAsync(options?: {
  includeYouTubeScope?: boolean;
  loginHint?: string;
  language?: string;
}): Promise<StoredGoogleOAuthTokens> {
  const AuthSession = getAuthSessionModule();
  const WebBrowser = getWebBrowserModule();
  if (!AuthSession || !WebBrowser) {
    throw new Error('OAUTH_REQUIRES_NATIVE_IPA');
  }

  const includeYt = options?.includeYouTubeScope !== false;
  const returnUrl = AuthSession.makeRedirectUri({ path: 'oauthredirect' });
  const state = await generateRandomHexState();

  const qs = new URLSearchParams({
    redirect_uri: returnUrl,
    state,
    include_youtube: includeYt ? '1' : '0',
  });
  if (options?.language) qs.set('lang', options.language);
  if (options?.loginHint) qs.set('login_hint', options.loginHint);

  const authUrl = `${FIREBASE_AUTH_BRIDGE_URL}?${qs.toString()}`;
  const result = await WebBrowser.openAuthSessionAsync(authUrl, returnUrl);

  if (result.type === 'cancel' || result.type === 'dismiss') {
    throw new Error('OAUTH_CANCELLED');
  }
  if (result.type !== 'success' || !result.url) {
    throw new Error('OAUTH_FAILED');
  }

  const params = parseOAuthCallbackParams(result.url);
  if (params.error) {
    if (params.error === 'OAUTH_CANCELLED' || params.error.includes('popup-closed')) {
      throw new Error('OAUTH_CANCELLED');
    }
    throw new Error(params.error);
  }
  if (!params.state || params.state !== state) {
    throw new Error('OAUTH_STATE_MISMATCH');
  }

  const accessToken = params.access_token || '';
  const idToken = params.id_token || '';
  if (!accessToken && !idToken) {
    throw new Error('OAUTH_MISSING_TOKENS');
  }

  const grantedScope =
    params.scope ||
    (includeYt ? GOOGLE_YOUTUBE_SCOPES.join(' ') : GOOGLE_BASIC_SCOPES.join(' '));

  return {
    accessToken,
    idToken: idToken || undefined,
    scope: grantedScope,
    issuedAt: Math.floor(Date.now() / 1000),
    expiresIn: 3500,
    hasYouTubeScope:
      checkHasYouTubeScope(grantedScope) || params.has_yt === '1' || includeYt,
  };
}

export async function runGoogleOAuthFlowAsync(options?: {
  includeYouTubeScope?: boolean;
  loginHint?: string;
  language?: string;
}): Promise<StoredGoogleOAuthTokens> {
  const AuthSession = getAuthSessionModule();
  if (!AuthSession || !hasNativeWebBrowserModule() || !hasNativeCryptoModule()) {
    throw new Error('OAUTH_REQUIRES_NATIVE_IPA');
  }

  if (Platform.OS !== 'web' && isRunningInExpoGo()) {
    return runExpoGoBridgeOAuthAsync(options);
  }

  const includeYt = options?.includeYouTubeScope !== false;
  const scopes = includeYt ? GOOGLE_YOUTUBE_SCOPES : GOOGLE_BASIC_SCOPES;
  const redirectUri = getGoogleOAuthRedirectUri();

  const extraParams: Record<string, string> = {
    prompt: 'select_account',
    include_granted_scopes: 'true',
  };
  if (options?.loginHint) {
    extraParams.login_hint = options.loginHint;
  }
  if (options?.language) {
    extraParams.hl = options.language;
  }

  const request = await AuthSession.loadAsync(
    {
      clientId: GOOGLE_IOS_CLIENT_ID,
      redirectUri,
      scopes,
      responseType: AuthSession.ResponseType.Code,
      usePKCE: true,
      extraParams,
    },
    GOOGLE_DISCOVERY
  );

  const result = await request.promptAsync(GOOGLE_DISCOVERY);
  if (result.type === 'cancel' || result.type === 'dismiss') {
    throw new Error('OAUTH_CANCELLED');
  }
  if (result.type !== 'success') {
    const errMsg =
      (result as any)?.error?.message ||
      (result as any)?.params?.error_description ||
      (result as any)?.params?.error ||
      'OAUTH_FAILED';
    throw new Error(errMsg);
  }

  const code = result.params?.code;
  if (!code) {
    throw new Error('OAUTH_MISSING_CODE');
  }

  const tokenResp = await AuthSession.exchangeCodeAsync(
    {
      clientId: GOOGLE_IOS_CLIENT_ID,
      redirectUri,
      code,
      scopes,
      extraParams: request.codeVerifier
        ? { code_verifier: request.codeVerifier }
        : undefined,
    },
    GOOGLE_DISCOVERY
  );

  const resolvedScope = tokenResp.scope || result.params?.scope || scopes.join(' ');
  return {
    accessToken: tokenResp.accessToken,
    idToken: tokenResp.idToken,
    refreshToken: tokenResp.refreshToken,
    scope: resolvedScope,
    issuedAt: tokenResp.issuedAt || AuthSession.getCurrentTimeInSeconds(),
    expiresIn: tokenResp.expiresIn,
    hasYouTubeScope: checkHasYouTubeScope(resolvedScope) || includeYt,
  };
}

export async function saveGoogleOAuthTokens(
  uid: string,
  tokens: StoredGoogleOAuthTokens
): Promise<void> {
  if (!uid) return;
  try {
    await AsyncStorage.setItem(`${TOKEN_STORAGE_PREFIX}${uid}`, JSON.stringify(tokens));
  } catch (e) {
    console.warn('[GoogleAuth] Failed saving tokens:', e);
  }
}

export async function getStoredGoogleOAuthTokens(
  uid: string
): Promise<StoredGoogleOAuthTokens | null> {
  if (!uid) return null;
  try {
    const raw = await AsyncStorage.getItem(`${TOKEN_STORAGE_PREFIX}${uid}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredGoogleOAuthTokens;
    return parsed?.accessToken ? parsed : null;
  } catch {
    return null;
  }
}

export async function clearGoogleOAuthTokens(uid: string): Promise<void> {
  if (!uid) return;
  try {
    const existing = await getStoredGoogleOAuthTokens(uid);
    const AuthSession = getAuthSessionModule();
    if (existing?.accessToken && AuthSession) {
      await AuthSession.revokeAsync(
        {
          clientId: GOOGLE_IOS_CLIENT_ID,
          token: existing.accessToken,
        },
        GOOGLE_DISCOVERY
      ).catch(() => {});
    }
    await AsyncStorage.removeItem(`${TOKEN_STORAGE_PREFIX}${uid}`);
  } catch {
    // Non-fatal
  }
}

export async function getValidGoogleAccessToken(
  uid: string
): Promise<{ accessToken: string | null; hasYouTubeScope: boolean }> {
  const stored = await getStoredGoogleOAuthTokens(uid);
  if (!stored?.accessToken) {
    return { accessToken: null, hasYouTubeScope: false };
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const expiresAt = (stored.issuedAt || 0) + (stored.expiresIn || 3600);
  if (expiresAt > nowSec + 120) {
    return {
      accessToken: stored.accessToken,
      hasYouTubeScope: stored.hasYouTubeScope,
    };
  }

  if (!stored.refreshToken) {
    return {
      accessToken: stored.accessToken,
      hasYouTubeScope: stored.hasYouTubeScope,
    };
  }

  const AuthSession = getAuthSessionModule();
  if (!AuthSession) {
    return {
      accessToken: stored.accessToken,
      hasYouTubeScope: stored.hasYouTubeScope,
    };
  }

  try {
    const refreshed = await AuthSession.refreshAsync(
      {
        clientId: GOOGLE_IOS_CLIENT_ID,
        refreshToken: stored.refreshToken,
      },
      GOOGLE_DISCOVERY
    );

    const updated: StoredGoogleOAuthTokens = {
      accessToken: refreshed.accessToken || stored.accessToken,
      idToken: refreshed.idToken || stored.idToken,
      refreshToken: refreshed.refreshToken || stored.refreshToken,
      scope: refreshed.scope || stored.scope,
      issuedAt: refreshed.issuedAt || AuthSession.getCurrentTimeInSeconds(),
      expiresIn: refreshed.expiresIn ?? stored.expiresIn,
      hasYouTubeScope:
        checkHasYouTubeScope(refreshed.scope || stored.scope) || stored.hasYouTubeScope,
    };
    await saveGoogleOAuthTokens(uid, updated);
    return {
      accessToken: updated.accessToken,
      hasYouTubeScope: updated.hasYouTubeScope,
    };
  } catch {
    return {
      accessToken: null,
      hasYouTubeScope: stored.hasYouTubeScope,
    };
  }
}

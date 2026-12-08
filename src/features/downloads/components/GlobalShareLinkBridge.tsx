import React, { useCallback, useEffect, useMemo, useRef } from 'react';
import {
  ActivityIndicator,
  AppState,
  Linking,
  Platform,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { BlurView } from 'expo-blur';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { getNativeMediaEngine } from '../../../../modules/a7-media-engine/src';
import { ToastManager } from '../../../components/InAppToast';
import { useLanguageStore } from '../../../store/useLanguageStore';
import { useTheme } from '../../../theme/ThemeContext';
import { getPlatformMeta } from '../core/platformMetadata';
import { detectPlatformFromUrl, extractUrlFromText } from '../core/urlNormalizer';
import { useUniversalLinkDownloader } from '../hooks/useUniversalLinkDownloader';
import {
  buildDownloadGlassTokens,
  buildStandaloneLibraryPalette,
} from '../theme/downloadGlassTokens';
import { AdaptiveMediaSheet } from './AdaptiveMediaSheet';
import { CollectionDownloadSheet } from './CollectionDownloadSheet';

/**
 * Parses `a7music://share?url=<encoded>` deep links sent by A7ShareExtension
 * or direct shared URLs passed via Universal/Custom URL scheme.
 */
export function parseIncomingShareDeepLink(rawDeepLink?: string | null): string | null {
  if (!rawDeepLink || typeof rawDeepLink !== 'string') return null;
  const trimmed = rawDeepLink.trim();
  if (!trimmed) return null;

  // Match custom scheme a7music://share?url=... or com.a77jmilo.myapp://share?url=...
  if (/^(?:a7music|com\.a77jmilo\.myapp):\/\/share/i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      const qUrl = parsed.searchParams.get('url') || parsed.searchParams.get('text');
      if (qUrl) {
        return extractUrlFromText(qUrl) || qUrl.trim();
      }
    } catch {
      const m = trimmed.match(/[?&](?:url|text)=([^&]+)/i);
      if (m?.[1]) {
        try {
          const decoded = decodeURIComponent(m[1]);
          return extractUrlFromText(decoded) || decoded.trim();
        } catch {
          return m[1];
        }
      }
    }
    return null;
  }

  return null;
}

/**
 * Root-level iOS Share Extension & Deep Link Receiver.
 * Mounted once inside AppContent so sharing a link to A7 MUSIC from Instagram,
 * Facebook, Snapchat, Spotify, Apple Music, TikTok, YouTube, X, or Pinterest
 * immediately resolves and presents the Liquid Glass download sheet (<500ms)
 * from ANY active screen in the app.
 */
export const GlobalShareLinkBridge: React.FC = () => {
  const { isDark } = useTheme();
  const language = useLanguageStore((s) => s.language);
  const isAr = language === 'ar';
  const insets = useSafeAreaInsets();

  const linkDownloader = useUniversalLinkDownloader(isAr);
  const lastHandledRef = useRef<{ url: string; at: number }>({ url: '', at: 0 });
  const mountedRef = useRef(true);

  const handleIncomingSharedUrl = useCallback(
    async (rawSharedUrl: string) => {
      const cleanUrl = extractUrlFromText(rawSharedUrl) || rawSharedUrl.trim();
      if (!cleanUrl || !cleanUrl.startsWith('http')) return;

      const now = Date.now();
      if (
        lastHandledRef.current.url === cleanUrl &&
        now - lastHandledRef.current.at < 2600
      ) {
        return;
      }
      lastHandledRef.current = { url: cleanUrl, at: now };

      // Reinforce iOS Siri Share Suggestions ranking on every incoming share
      getNativeMediaEngine()?.donateShareSuggestion?.('A7 MUSIC').catch(() => {});

      await linkDownloader.analyzeUrl(cleanUrl);
    },
    [linkDownloader]
  );

  const checkAppGroupSharedPayload = useCallback(async () => {
    if (Platform.OS !== 'ios') return;
    const mod = getNativeMediaEngine();
    if (!mod?.consumeSharedUrl) return;
    try {
      const queuedUrl = await mod.consumeSharedUrl();
      if (queuedUrl && mountedRef.current) {
        await handleIncomingSharedUrl(queuedUrl);
      }
    } catch {
      // Non-fatal on builds without App Group entitlement
    }
  }, [handleIncomingSharedUrl]);

  // Surface extraction errors cleanly as an in-app Liquid Glass toast
  useEffect(() => {
    if (!linkDownloader.errorMessage) return;
    ToastManager.show({
      title: isAr ? 'تعذر تحليل الرابط المشارك' : 'Could Not Load Shared Link',
      subtitle: linkDownloader.errorMessage,
      icon: 'alert-circle-outline',
      duration: 3200,
    });
  }, [linkDownloader.errorMessage, isAr]);

  useEffect(() => {
    mountedRef.current = true;

    // 1. Handle cold-launch deep link (app opened directly from Share Sheet)
    Linking.getInitialURL()
      .then((initialUrl) => {
        if (!mountedRef.current || !initialUrl) return;
        const shared = parseIncomingShareDeepLink(initialUrl);
        if (shared) {
          handleIncomingSharedUrl(shared);
        } else {
          checkAppGroupSharedPayload();
        }
      })
      .catch(() => {});

    // 2. Handle warm-launch deep links while app is running in background
    const urlSub = Linking.addEventListener('url', ({ url }) => {
      const shared = parseIncomingShareDeepLink(url);
      if (shared) {
        handleIncomingSharedUrl(shared);
      } else {
        checkAppGroupSharedPayload();
      }
    });

    // 3. Check shared App Group container whenever app returns to foreground
    const appStateSub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        checkAppGroupSharedPayload();
      }
    });

    return () => {
      mountedRef.current = false;
      urlSub.remove();
      appStateSub.remove();
    };
  }, [handleIncomingSharedUrl, checkAppGroupSharedPayload]);

  const palette = useMemo(() => buildStandaloneLibraryPalette(isDark), [isDark]);
  const activePlatform = useMemo(
    () => detectPlatformFromUrl(linkDownloader.urlInput),
    [linkDownloader.urlInput]
  );
  const activePlatformMeta = getPlatformMeta(activePlatform);
  const glass = useMemo(
    () => buildDownloadGlassTokens(isDark, activePlatform, activePlatformMeta?.accentColor),
    [isDark, activePlatform, activePlatformMeta?.accentColor]
  );

  return (
    <>
      {/* Sleek floating Liquid Glass resolving pill while extracting a shared link */}
      {linkDownloader.isResolving && (
        <View
          pointerEvents="box-none"
          style={[styles.floatingWrap, { top: Math.max(insets.top, 14) + 10 }]}
        >
          <View
            style={[
              styles.resolvingPill,
              {
                borderColor: glass.sheetBorder,
                flexDirection: isAr ? 'row-reverse' : 'row',
              },
            ]}
          >
            <BlurView
              intensity={glass.blurIntensity}
              tint={glass.blurTint}
              style={StyleSheet.absoluteFill}
            />
            <View
              style={[
                StyleSheet.absoluteFill,
                { backgroundColor: glass.sheetFill },
              ]}
            />
            <ActivityIndicator size="small" color={glass.accent} />
            <Text
              style={[styles.resolvingTxt, { color: glass.textPrimary }]}
              numberOfLines={1}
            >
              {activePlatformMeta
                ? isAr
                  ? activePlatformMeta.nameAr
                  : activePlatformMeta.name
                : isAr
                  ? 'جاري التحميل...'
                  : 'Loading...'}
            </Text>
            <TouchableOpacity
              onPress={linkDownloader.cancelResolve}
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              style={[styles.cancelMiniBtn, { backgroundColor: glass.closeBg }]}
            >
              <Ionicons name="close" size={14} color={glass.textSecondary} />
            </TouchableOpacity>
          </View>
        </View>
      )}

      {/* Adaptive Liquid Glass Single-Media Sheet */}
      <AdaptiveMediaSheet
        visible={linkDownloader.isSheetVisible}
        media={linkDownloader.resolvedMedia}
        isDark={isDark}
        isAr={isAr}
        palette={palette}
        onClose={linkDownloader.closeSheet}
        onConfirmDownload={linkDownloader.startDownload}
      />

      {/* Album / Playlist Collection Sheet for shared Spotify & Apple Music collections */}
      <CollectionDownloadSheet
        visible={linkDownloader.isCollectionSheetVisible}
        collection={linkDownloader.resolvedCollection}
        isDark={isDark}
        isAr={isAr}
        palette={palette}
        onClose={linkDownloader.closeCollectionSheet}
        onConfirmDownload={linkDownloader.startCollectionDownloadAction}
      />
    </>
  );
};

const styles = StyleSheet.create({
  floatingWrap: {
    position: 'absolute',
    left: 0,
    right: 0,
    alignItems: 'center',
    zIndex: 9990,
  },
  resolvingPill: {
    height: 40,
    paddingHorizontal: 14,
    borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth * 1.6,
    alignItems: 'center',
    gap: 10,
    overflow: 'hidden',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.22,
    shadowRadius: 16,
    elevation: 8,
  },
  resolvingTxt: {
    fontSize: 13.5,
    fontWeight: '600',
    letterSpacing: -0.2,
    maxWidth: 180,
  },
  cancelMiniBtn: {
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
});

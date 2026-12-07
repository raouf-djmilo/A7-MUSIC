import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { detectPlatformFromUrl, extractUrlFromText } from '../core/urlNormalizer';
import type { SupportedPlatformId } from '../types/universalDownload.types';

export interface DetectedClipboardLink {
  url: string;
  platform: SupportedPlatformId;
}

/**
 * Gently monitors the clipboard for supported media links when a screen is active
 * or when returning to foreground. On iOS 16+, checks `hasUrlAsync()` first so
 * users are not needlessly prompted when the clipboard has no URL.
 */
export function useClipboardLinkDetector(enabled: boolean = true) {
  const [detectedLink, setDetectedLink] = useState<DetectedClipboardLink | null>(null);
  const dismissedUrlsRef = useRef<Set<string>>(new Set());

  const inspectClipboard = useCallback(async (forceReadText = false): Promise<DetectedClipboardLink | null> => {
    try {
      let rawText = '';

      if (Platform.OS === 'ios' && !forceReadText) {
        const hasUrl = await Clipboard.hasUrlAsync().catch(() => false);
        if (!hasUrl) {
          setDetectedLink(null);
          return null;
        }
        rawText = (await Clipboard.getUrlAsync().catch(() => null)) || '';
      } else {
        const hasStr = await Clipboard.hasStringAsync().catch(() => false);
        if (!hasStr) {
          setDetectedLink(null);
          return null;
        }
        rawText = (await Clipboard.getStringAsync().catch(() => '')) || '';
      }

      const extracted = extractUrlFromText(rawText);
      if (!extracted) {
        setDetectedLink(null);
        return null;
      }

      const platform = detectPlatformFromUrl(extracted);
      if (!platform) {
        setDetectedLink(null);
        return null;
      }

      if (!forceReadText && dismissedUrlsRef.current.has(extracted)) {
        setDetectedLink(null);
        return null;
      }

      const found: DetectedClipboardLink = { url: extracted, platform };
      setDetectedLink(found);
      return found;
    } catch {
      return null;
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    inspectClipboard(false);

    const sub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        inspectClipboard(false);
      }
    });
    return () => {
      sub.remove();
    };
  }, [enabled, inspectClipboard]);

  const dismissDetectedLink = useCallback(() => {
    if (detectedLink?.url) {
      dismissedUrlsRef.current.add(detectedLink.url);
    }
    setDetectedLink(null);
  }, [detectedLink?.url]);

  const readClipboardForPaste = useCallback(async (): Promise<string> => {
    try {
      const str = await Clipboard.getStringAsync();
      return str?.trim() || '';
    } catch {
      return '';
    }
  }, []);

  return {
    detectedLink,
    inspectClipboard,
    dismissDetectedLink,
    readClipboardForPaste,
  };
}

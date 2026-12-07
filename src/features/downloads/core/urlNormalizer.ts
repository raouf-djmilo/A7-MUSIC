import type { NormalizedUrlResult, SupportedPlatformId } from '../types/universalDownload.types';
import { getExtractorRulesSync } from './remoteRules';

const TRACKING_PARAMS = new Set([
  'si',
  'igsh',
  'igshid',
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'fbclid',
  'gclid',
  'ref',
  'ref_src',
  'ref_url',
  's',
  'pp',
  'feature',
  'is_from_webapp',
  'sender_device',
  'sender_web_id',
  '_r',
  '_t',
]);

const SHORTENER_HOSTS = new Set([
  'vm.tiktok.com',
  'vt.tiktok.com',
  'm.tiktok.com',
  'pin.it',
  't.co',
  'spotify.link',
  'spoti.fi',
  'fb.watch',
  'instagr.am',
  'on.soundcloud.com',
]);

/**
 * Extracts the first valid HTTP(S) URL or spotify: URI from messy clipboard/share text
 * (e.g. "Check this video out! https://vm.tiktok.com/ZM8abc/ #fyp").
 */
export function extractUrlFromText(rawInput: string): string | null {
  if (!rawInput || typeof rawInput !== 'string') return null;
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  const spotifyUriMatch = trimmed.match(/spotify:(track|album|playlist):([a-zA-Z0-9]{15,32})/i);
  if (spotifyUriMatch?.[1] && spotifyUriMatch?.[2]) {
    return `https://open.spotify.com/${spotifyUriMatch[1].toLowerCase()}/${spotifyUriMatch[2]}`;
  }

  const httpMatch = trimmed.match(/https?:\/\/[^\s"'<>)\]]+/i);
  if (httpMatch?.[0]) {
    return httpMatch[0].replace(/[.,!?;:]+$/, '');
  }

  // Support bare domain pasted without protocol (e.g., "youtu.be/xyz", "tiktok.com/@a/video/1")
  const bareMatch = trimmed.match(
    /\b((?:www\.|m\.|vm\.|vt\.|music\.|open\.)?(?:youtube\.com|youtu\.be|tiktok\.com|spotify\.com|spotify\.link|spoti\.fi|apple\.com|x\.com|twitter\.com|fxtwitter\.com|vxtwitter\.com|pinterest\.[a-z.]+|pin\.it|instagram\.com|instagr\.am|threads\.net|facebook\.com|fb\.watch|snapchat\.com|t\.me|soundcloud\.com)\/[^\s"'<>)\]]+)/i
  );
  if (bareMatch?.[1]) {
    return `https://${bareMatch[1].replace(/[.,!?;:]+$/, '')}`;
  }

  return null;
}

/**
 * Fast synchronous platform classifier from URL string (used for instant UI icon/accent badge).
 */
export function detectPlatformFromUrl(rawUrl?: string | null): SupportedPlatformId | null {
  if (!rawUrl) return null;
  const extracted = extractUrlFromText(rawUrl);
  if (!extracted) return null;

  let host = '';
  try {
    host = new URL(extracted).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return null;
  }

  if (host === 'music.youtube.com') return 'youtube_music';
  if (
    host === 'youtube.com' ||
    host === 'm.youtube.com' ||
    host === 'youtu.be' ||
    host.endsWith('.youtube.com')
  ) {
    return 'youtube';
  }
  if (host === 'tiktok.com' || host.endsWith('.tiktok.com')) return 'tiktok';
  if (host === 'open.spotify.com' || host === 'spotify.com' || host === 'spotify.link' || host === 'spoti.fi') {
    return 'spotify';
  }
  if (
    host === 'x.com' ||
    host === 'twitter.com' ||
    host === 'mobile.twitter.com' ||
    host === 'mobile.x.com' ||
    host === 'fxtwitter.com' ||
    host === 'vxtwitter.com' ||
    host === 'fixvx.com' ||
    host === 't.co'
  ) {
    return 'twitter_x';
  }
  if (host === 'pin.it' || host === 'pinterest.com' || /(^|\.)pinterest\.[a-z.]+$/.test(host)) {
    return 'pinterest';
  }
  if (host === 'instagram.com' || host === 'instagr.am' || host.endsWith('.instagram.com')) {
    return 'instagram';
  }
  if (host === 'threads.net' || host === 'threads.com') return 'threads';
  if (host === 'facebook.com' || host === 'm.facebook.com' || host === 'fb.watch' || host.endsWith('.facebook.com')) {
    return 'facebook';
  }
  if (host === 'snapchat.com' || host.endsWith('.snapchat.com')) return 'snapchat';
  if (host === 't.me' || host === 'telegram.me' || host === 'telegram.dog') return 'telegram';
  if (host === 'discord.com' || host === 'discordapp.com' || host === 'cdn.discordapp.com' || host === 'media.discordapp.net') {
    return 'discord';
  }
  if (host === 'soundcloud.com' || host.endsWith('.soundcloud.com')) return 'soundcloud';
  if (host === 'music.apple.com' || host === 'itunes.apple.com') return 'apple_music';

  return null;
}

export function cleanTrackingParameters(urlStr: string): string {
  try {
    const parsed = new URL(urlStr);
    for (const key of Array.from(parsed.searchParams.keys())) {
      if (TRACKING_PARAMS.has(key.toLowerCase())) {
        parsed.searchParams.delete(key);
      }
    }
    return parsed.toString();
  } catch {
    return urlStr;
  }
}

function shouldUnshortenHost(hostname: string, urlStr: string): boolean {
  const lower = hostname.toLowerCase().replace(/^www\./, '');
  if (SHORTENER_HOSTS.has(lower)) return true;
  // Unshorten Facebook & Instagram share links (/share/v/, /share/r/, /share/reel/)
  if (
    (lower === 'facebook.com' || lower === 'm.facebook.com' || lower === 'instagram.com') &&
    /\/share\/[a-z0-9_-]+\//i.test(urlStr)
  ) {
    return true;
  }
  return false;
}

/**
 * Resolves redirect short links (vm.tiktok.com, pin.it, t.co, spotify.link) safely with AbortController.
 */
async function unshortenUrl(urlStr: string, signal?: AbortSignal): Promise<string> {
  const rules = getExtractorRulesSync();
  const ua = rules.userAgents?.mobileSafari || 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X)';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5500);

  const onExternalAbort = () => controller.abort();
  signal?.addEventListener('abort', onExternalAbort, { once: true });

  try {
    const res = await fetch(urlStr, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent': ua,
        Accept: 'text/html,application/xhtml+xml,*/*;q=0.8',
      },
    });
    if (res.url && res.url.startsWith('http') && res.url !== urlStr) {
      return res.url;
    }
    return urlStr;
  } catch {
    return urlStr;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onExternalAbort);
  }
}

/**
 * Full async URL normalization pipeline:
 * 1) Extracts URL from messy text
 * 2) Strips tracking params
 * 3) Unshortens known redirect hosts
 * 4) Detects final canonical platform
 */
export async function normalizeAndResolveUrl(
  rawInput: string,
  signal?: AbortSignal
): Promise<NormalizedUrlResult> {
  const extractedUrl = extractUrlFromText(rawInput);
  if (!extractedUrl) {
    throw new Error('الرابط غير صالح. يرجى لصق رابط صحيح من منصة مدعومة.');
  }

  const cleanedUrl = cleanTrackingParameters(extractedUrl);
  let hostname = '';
  try {
    hostname = new URL(cleanedUrl).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    throw new Error('تعذر قراءة صيغة الرابط.');
  }

  let finalUrl = cleanedUrl;
  let wasUnshortened = false;

  if (shouldUnshortenHost(hostname, cleanedUrl)) {
    const expanded = await unshortenUrl(cleanedUrl, signal);
    if (expanded && expanded !== cleanedUrl) {
      finalUrl = cleanTrackingParameters(expanded);
      wasUnshortened = true;
      try {
        hostname = new URL(finalUrl).hostname.toLowerCase().replace(/^www\./, '');
      } catch {
        // Keep previous hostname
      }
    }
  }

  const platform = detectPlatformFromUrl(finalUrl) || detectPlatformFromUrl(cleanedUrl);

  return {
    rawInput,
    extractedUrl,
    cleanedUrl,
    finalUrl,
    hostname,
    platform,
    wasUnshortened,
  };
}

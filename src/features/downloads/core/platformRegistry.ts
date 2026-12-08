import { appleMusicExtractor } from '../extractors/appleMusic.extractor';
import { facebookExtractor } from '../extractors/facebook.extractor';
import { instagramExtractor } from '../extractors/instagram.extractor';
import { pinterestExtractor } from '../extractors/pinterest.extractor';
import { snapchatExtractor } from '../extractors/snapchat.extractor';
import { spotifyExtractor } from '../extractors/spotify.extractor';
import { tiktokExtractor } from '../extractors/tiktok.extractor';
import { twitterXExtractor } from '../extractors/twitterX.extractor';
import { youtubeExtractor } from '../extractors/youtube.extractor';
import type {
  PlatformExtractor,
  ResolvedLinkMedia,
  SupportedPlatformId,
} from '../types/universalDownload.types';
import { getPlatformMeta } from './platformMetadata';
import { normalizeAndResolveUrl } from './urlNormalizer';

const REGISTERED_EXTRACTORS: PlatformExtractor[] = [
  youtubeExtractor,
  tiktokExtractor,
  spotifyExtractor,
  appleMusicExtractor,
  instagramExtractor,
  facebookExtractor,
  snapchatExtractor,
  twitterXExtractor,
  pinterestExtractor,
];

const RESOLUTION_CACHE_TTL_MS = 12 * 60 * 1000; // 12 minutes
const MAX_RESOLUTION_CACHE = 40;

const resolutionCache = new Map<string, { data: ResolvedLinkMedia; expiresAt: number }>();

export function registerPlatformExtractor(extractor: PlatformExtractor): void {
  const existingIdx = REGISTERED_EXTRACTORS.findIndex((e) => e.id === extractor.id);
  if (existingIdx >= 0) {
    REGISTERED_EXTRACTORS[existingIdx] = extractor;
  } else {
    REGISTERED_EXTRACTORS.push(extractor);
  }
}

export function getRegisteredPlatforms(): SupportedPlatformId[] {
  return REGISTERED_EXTRACTORS.flatMap((e) => e.supportedPlatforms);
}

export function clearResolvedLinkCache(): void {
  resolutionCache.clear();
}

function getCachedResolution(key: string): ResolvedLinkMedia | null {
  const hit = resolutionCache.get(key);
  if (!hit) return null;
  if (Date.now() > hit.expiresAt) {
    resolutionCache.delete(key);
    return null;
  }
  return { ...hit.data, fromCache: true };
}

function setCachedResolution(key: string, data: ResolvedLinkMedia): void {
  if (resolutionCache.size >= MAX_RESOLUTION_CACHE) {
    const oldest = resolutionCache.keys().next().value;
    if (oldest) resolutionCache.delete(oldest);
  }
  resolutionCache.set(key, {
    data,
    expiresAt: Date.now() + RESOLUTION_CACHE_TTL_MS,
  });
}

export interface ResolveLinkOptions {
  signal?: AbortSignal;
  bypassCache?: boolean;
  onStatus?: (messageAr: string, messageEn: string) => void;
}

/**
 * Unified entry point for Universal Link Resolution:
 * 1) Normalizes + unshortens pasted URL
 * 2) Checks session cache (~10ms cache hit)
 * 3) Dispatches to the isolated PlatformExtractor plugin
 * 4) Returns normalized ResolvedLinkMedia ready for the Adaptive Quality Sheet
 */
export async function resolveMediaLink(
  rawInput: string,
  options: ResolveLinkOptions = {}
): Promise<ResolvedLinkMedia> {
  const { signal, bypassCache = false, onStatus } = options;

  onStatus?.('جاري تحليل الرابط والتعرف على المنصة...', 'Analyzing link & detecting platform...');
  const normalized = await normalizeAndResolveUrl(rawInput, signal);

  if (signal?.aborted) {
    throw new Error('تم إلغاء عملية التحليل.');
  }

  const cacheKey = normalized.finalUrl.toLowerCase();
  if (!bypassCache) {
    const cached = getCachedResolution(cacheKey);
    if (cached) {
      return cached;
    }
  }

  const extractor = REGISTERED_EXTRACTORS.find((ext) =>
    ext.canHandle(normalized.finalUrl, normalized.hostname)
  );

  if (!extractor) {
    const meta = getPlatformMeta(normalized.platform);
    if (meta && !meta.implemented) {
      throw new Error(
        `منصة ${meta.nameAr} (${meta.name}) مجدولة في المرحلة القادمة. المنصات الجاهزة حالياً: YouTube، TikTok، Spotify، Apple Music، Instagram، Facebook، Snapchat، X، Pinterest.`
      );
    }
    throw new Error(
      'هذا الرابط غير مدعوم حالياً. جرّب رابطاً من YouTube أو TikTok أو Spotify أو Apple Music أو Instagram أو Facebook أو Snapchat أو X أو Pinterest.'
    );
  }

  const resolved = await extractor.extract({
    normalized,
    signal,
    onStatus,
  });

  if (signal?.aborted) {
    throw new Error('تم إلغاء عملية التحليل.');
  }

  setCachedResolution(cacheKey, resolved);
  return resolved;
}

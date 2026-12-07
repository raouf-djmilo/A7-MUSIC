import { normalizeAndResolveUrl } from '../core/urlNormalizer';
import type {
  NormalizedUrlResult,
  ResolvedLinkCollection,
} from '../types/universalDownload.types';
import { resolveAppleMusicCollection } from './appleMusicCollection.resolver';
import { detectCollectionUrl, type DetectedCollectionUrl } from './collectionUrlDetector';
import { resolveSpotifyCollection } from './spotifyCollection.resolver';

const COLLECTION_CACHE_TTL_MS = 12 * 60 * 1000;
const MAX_COLLECTION_CACHE = 20;

const collectionCache = new Map<string, { data: ResolvedLinkCollection; expiresAt: number }>();

export function clearResolvedCollectionCache(): void {
  collectionCache.clear();
}

function getCachedCollection(key: string): ResolvedLinkCollection | null {
  const hit = collectionCache.get(key);
  if (!hit) return null;
  if (Date.now() > hit.expiresAt) {
    collectionCache.delete(key);
    return null;
  }
  return { ...hit.data, fromCache: true };
}

function setCachedCollection(key: string, data: ResolvedLinkCollection): void {
  if (collectionCache.size >= MAX_COLLECTION_CACHE) {
    const oldest = collectionCache.keys().next().value;
    if (oldest) collectionCache.delete(oldest);
  }
  collectionCache.set(key, {
    data,
    expiresAt: Date.now() + COLLECTION_CACHE_TTL_MS,
  });
}

export interface ResolveCollectionOptions {
  signal?: AbortSignal;
  bypassCache?: boolean;
  preNormalized?: NormalizedUrlResult;
  preDetected?: DetectedCollectionUrl;
  onStatus?: (messageAr: string, messageEn: string) => void;
}

/**
 * Resolves a Spotify or Apple Music Album/Playlist URL into a full ordered `ResolvedLinkCollection`.
 */
export async function resolveMediaCollection(
  rawInput: string,
  options: ResolveCollectionOptions = {}
): Promise<ResolvedLinkCollection> {
  const { signal, bypassCache = false, preNormalized, preDetected, onStatus } = options;

  const normalized = preNormalized ?? (await normalizeAndResolveUrl(rawInput, signal));
  if (signal?.aborted) {
    throw new Error('تم إلغاء عملية التحليل.');
  }

  const detected = preDetected ?? detectCollectionUrl(normalized.finalUrl);
  if (!detected) {
    throw new Error('هذا الرابط ليس ألبوماً أو قائمة تشغيل مدعومة.');
  }

  const cacheKey = `${detected.platform}:${detected.collectionType}:${detected.id}:${detected.country || 'us'}`;
  if (!bypassCache) {
    const cached = getCachedCollection(cacheKey);
    if (cached) return cached;
  }

  const resolved =
    detected.platform === 'apple_music'
      ? await resolveAppleMusicCollection(detected, normalized.finalUrl, signal, onStatus)
      : await resolveSpotifyCollection(detected, normalized.finalUrl, signal, onStatus);

  if (signal?.aborted) {
    throw new Error('تم إلغاء عملية التحليل.');
  }

  setCachedCollection(cacheKey, resolved);
  return resolved;
}

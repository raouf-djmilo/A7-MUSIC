import AsyncStorage from '@react-native-async-storage/async-storage';
import { getNativeMediaEngine } from '../../../modules/a7-media-engine/src';
import type { ArtistAlbumItem } from '../youtubeMusicService';
import type {
  HomeDashboardFeed,
  HomeMoodFilter,
  HomeRecommendationBatch,
} from './types';

const HOME_FEED_CACHE_PREFIX = '@a7_home_rec_feed_v3_';
const DASHBOARD_CACHE_PREFIX = '@a7_home_dash_v3_';
const ALBUMS_EXT_CACHE_PREFIX = '@a7_albums_ext_v1_';
export const HOME_FEED_FRESH_TTL_MS = 25 * 60 * 1000; // 25 min quota-friendly TTL
export const DASHBOARD_FRESH_TTL_MS = 20 * 60 * 1000; // 20 min Home dashboard TTL

interface AlbumsExtendedPayload {
  albums: ArtistAlbumItem[];
  generatedAt: number;
}

const memoryBatchCache = new Map<string, HomeRecommendationBatch>();
const inFlightBatchFetch = new Map<string, Promise<HomeRecommendationBatch | null>>();

const memoryDashboardCache = new Map<string, HomeDashboardFeed>();
const inFlightDashboardFetch = new Map<string, Promise<HomeDashboardFeed | null>>();

const memoryAlbumsExtendedCache = new Map<string, AlbumsExtendedPayload>();

function resolveScope(scopeKey?: string | null): string {
  return scopeKey && scopeKey.trim() ? scopeKey.trim() : 'guest';
}

function getDashboardCompositeKey(scopeKey: string, mood: HomeMoodFilter): string {
  return `${resolveScope(scopeKey)}::${mood || 'all'}`;
}

async function readSqliteOrLegacyJson<T>(options: {
  sqliteKey: string;
  scopeKey: string;
  kind: string;
  legacyAsyncKey: string;
  validate: (val: unknown) => val is T;
  extractGeneratedAt?: (val: T) => number;
}): Promise<T | null> {
  const rust = getNativeMediaEngine();
  if (rust?.getHomeCache) {
    try {
      const row = await rust.getHomeCache(options.sqliteKey);
      if (row?.payloadJson) {
        const parsed: unknown = JSON.parse(row.payloadJson);
        if (options.validate(parsed)) {
          return parsed;
        }
      }
    } catch {
      // Fall through to legacy migration read
    }
  }

  try {
    const raw = await AsyncStorage.getItem(options.legacyAsyncKey);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!options.validate(parsed)) return null;

    if (rust?.saveHomeCache) {
      const ts = options.extractGeneratedAt ? options.extractGeneratedAt(parsed) : Date.now();
      rust
        .saveHomeCache(
          options.sqliteKey,
          options.scopeKey,
          options.kind,
          JSON.stringify(parsed),
          ts
        )
        .then((saved) => {
          if (saved) {
            AsyncStorage.removeItem(options.legacyAsyncKey).catch(() => {});
          }
        })
        .catch(() => {});
    }
    return parsed;
  } catch {
    return null;
  }
}

async function writeSqliteOrLegacyJson(options: {
  sqliteKey: string;
  scopeKey: string;
  kind: string;
  payload: unknown;
  generatedAtMs: number;
  legacyAsyncKey: string;
}): Promise<void> {
  const json = JSON.stringify(options.payload);
  const rust = getNativeMediaEngine();
  if (rust?.saveHomeCache) {
    try {
      const ok = await rust.saveHomeCache(
        options.sqliteKey,
        options.scopeKey,
        options.kind,
        json,
        options.generatedAtMs
      );
      if (ok) return;
    } catch {
      // Fallback to AsyncStorage if native save fails
    }
  }

  try {
    await AsyncStorage.setItem(options.legacyAsyncKey, json);
  } catch {
    // Non-fatal write warning
  }
}

export function getHomeFeedCacheSync(scopeKey: string): HomeRecommendationBatch | null {
  return memoryBatchCache.get(resolveScope(scopeKey)) || null;
}

export async function getHomeFeedCache(scopeKey: string): Promise<HomeRecommendationBatch | null> {
  const key = resolveScope(scopeKey);
  const mem = memoryBatchCache.get(key);
  if (mem) return mem;

  const parsed = await readSqliteOrLegacyJson<HomeRecommendationBatch>({
    sqliteKey: `batch::${key}`,
    scopeKey: key,
    kind: 'home_batch',
    legacyAsyncKey: `${HOME_FEED_CACHE_PREFIX}${key}`,
    validate: (val): val is HomeRecommendationBatch =>
      Boolean(
        val &&
          typeof val === 'object' &&
          Array.isArray((val as HomeRecommendationBatch).tracks) &&
          (val as HomeRecommendationBatch).tracks.length > 0
      ),
    extractGeneratedAt: (val) => val.generatedAt || Date.now(),
  });

  if (parsed) {
    memoryBatchCache.set(key, parsed);
    return parsed;
  }
  return null;
}

export async function saveHomeFeedCache(batch: HomeRecommendationBatch): Promise<void> {
  if (!batch?.scopeKey || !Array.isArray(batch.tracks) || batch.tracks.length === 0) return;
  const key = resolveScope(batch.scopeKey);
  const trimmed: HomeRecommendationBatch = {
    ...batch,
    scopeKey: key,
    tracks: batch.tracks.slice(0, 32),
  };
  memoryBatchCache.set(key, trimmed);
  await writeSqliteOrLegacyJson({
    sqliteKey: `batch::${key}`,
    scopeKey: key,
    kind: 'home_batch',
    payload: trimmed,
    generatedAtMs: trimmed.generatedAt || Date.now(),
    legacyAsyncKey: `${HOME_FEED_CACHE_PREFIX}${key}`,
  });
}

export function getDashboardFeedCacheSync(
  scopeKey: string,
  mood: HomeMoodFilter = 'all'
): HomeDashboardFeed | null {
  return memoryDashboardCache.get(getDashboardCompositeKey(scopeKey, mood)) || null;
}

export async function getDashboardFeedCache(
  scopeKey: string,
  mood: HomeMoodFilter = 'all'
): Promise<HomeDashboardFeed | null> {
  const key = resolveScope(scopeKey);
  const composite = getDashboardCompositeKey(key, mood);
  const mem = memoryDashboardCache.get(composite);
  if (mem) return mem;

  const parsed = await readSqliteOrLegacyJson<HomeDashboardFeed>({
    sqliteKey: `dash::${composite}`,
    scopeKey: key,
    kind: 'dashboard_feed',
    legacyAsyncKey: `${DASHBOARD_CACHE_PREFIX}${composite}`,
    validate: (val): val is HomeDashboardFeed =>
      Boolean(val && typeof val === 'object' && Array.isArray((val as HomeDashboardFeed).heroTracks)),
    extractGeneratedAt: (val) => val.generatedAt || Date.now(),
  });

  if (parsed) {
    memoryDashboardCache.set(composite, parsed);
    return parsed;
  }
  return null;
}

export async function saveDashboardFeedCache(feed: HomeDashboardFeed): Promise<void> {
  if (!feed?.scopeKey) return;
  const key = resolveScope(feed.scopeKey);
  const composite = getDashboardCompositeKey(key, feed.mood);
  memoryDashboardCache.set(composite, feed);
  await writeSqliteOrLegacyJson({
    sqliteKey: `dash::${composite}`,
    scopeKey: key,
    kind: 'dashboard_feed',
    payload: feed,
    generatedAtMs: feed.generatedAt || Date.now(),
    legacyAsyncKey: `${DASHBOARD_CACHE_PREFIX}${composite}`,
  });
}

export async function getAlbumsExtendedCache(scopeKey: string): Promise<ArtistAlbumItem[] | null> {
  const key = resolveScope(scopeKey);
  const mem = memoryAlbumsExtendedCache.get(key);
  if (mem && Date.now() - mem.generatedAt < DASHBOARD_FRESH_TTL_MS && mem.albums.length > 0) {
    return mem.albums;
  }

  const parsed = await readSqliteOrLegacyJson<AlbumsExtendedPayload>({
    sqliteKey: `albums_ext::${key}`,
    scopeKey: key,
    kind: 'albums_extended',
    legacyAsyncKey: `${ALBUMS_EXT_CACHE_PREFIX}${key}`,
    validate: (val): val is AlbumsExtendedPayload =>
      Boolean(
        val &&
          typeof val === 'object' &&
          Array.isArray((val as AlbumsExtendedPayload).albums) &&
          (val as AlbumsExtendedPayload).albums.length > 0
      ),
    extractGeneratedAt: (val) => val.generatedAt || Date.now(),
  });

  if (parsed && Date.now() - (parsed.generatedAt || 0) < DASHBOARD_FRESH_TTL_MS) {
    memoryAlbumsExtendedCache.set(key, parsed);
    return parsed.albums;
  }
  return null;
}

export async function saveAlbumsExtendedCache(
  scopeKey: string,
  albums: ArtistAlbumItem[]
): Promise<void> {
  if (!Array.isArray(albums) || albums.length === 0) return;
  const key = resolveScope(scopeKey);
  const payload: AlbumsExtendedPayload = {
    albums: albums.slice(0, 60),
    generatedAt: Date.now(),
  };
  memoryAlbumsExtendedCache.set(key, payload);
  await writeSqliteOrLegacyJson({
    sqliteKey: `albums_ext::${key}`,
    scopeKey: key,
    kind: 'albums_extended',
    payload,
    generatedAtMs: payload.generatedAt,
    legacyAsyncKey: `${ALBUMS_EXT_CACHE_PREFIX}${key}`,
  });
}

export function isDashboardFeedFresh(feed: HomeDashboardFeed | null): boolean {
  if (!feed) return false;
  const hasContent =
    (feed.heroTracks?.length || 0) > 0 ||
    (feed.quickPicks?.length || 0) > 0 ||
    (feed.forYouMixes?.length || 0) > 0;
  if (!hasContent) return false;
  return Date.now() - (feed.generatedAt || 0) < DASHBOARD_FRESH_TTL_MS;
}

export function getInFlightDashboardFetch(
  scopeKey: string,
  mood: HomeMoodFilter = 'all'
): Promise<HomeDashboardFeed | null> | undefined {
  return inFlightDashboardFetch.get(getDashboardCompositeKey(scopeKey, mood));
}

export function setInFlightDashboardFetch(
  scopeKey: string,
  mood: HomeMoodFilter,
  promise: Promise<HomeDashboardFeed | null> | null
): void {
  const composite = getDashboardCompositeKey(scopeKey, mood);
  if (!promise) {
    inFlightDashboardFetch.delete(composite);
  } else {
    inFlightDashboardFetch.set(composite, promise);
  }
}

export async function clearHomeFeedCache(scopeKey?: string | null): Promise<void> {
  const key = resolveScope(scopeKey);
  memoryBatchCache.delete(key);
  inFlightBatchFetch.delete(key);
  memoryAlbumsExtendedCache.delete(key);

  const moods: HomeMoodFilter[] = ['all', 'energize', 'chill', 'discover', 'workout'];
  const keysToRemove = [`${HOME_FEED_CACHE_PREFIX}${key}`, `${ALBUMS_EXT_CACHE_PREFIX}${key}`];
  for (const m of moods) {
    const composite = getDashboardCompositeKey(key, m);
    memoryDashboardCache.delete(composite);
    inFlightDashboardFetch.delete(composite);
    keysToRemove.push(`${DASHBOARD_CACHE_PREFIX}${composite}`);
  }

  const rust = getNativeMediaEngine();
  if (rust?.clearHomeCacheScope) {
    await rust.clearHomeCacheScope(key).catch(() => 0);
  }

  try {
    await AsyncStorage.multiRemove(keysToRemove);
  } catch {
    // Ignore
  }
}

export function isHomeBatchFresh(batch: HomeRecommendationBatch | null): boolean {
  if (!batch || !batch.tracks?.length) return false;
  return Date.now() - (batch.generatedAt || 0) < HOME_FEED_FRESH_TTL_MS;
}

export function getInFlightHomeFetch(scopeKey: string): Promise<HomeRecommendationBatch | null> | undefined {
  return inFlightBatchFetch.get(scopeKey);
}

export function setInFlightHomeFetch(
  scopeKey: string,
  promise: Promise<HomeRecommendationBatch | null> | null
): void {
  if (!promise) {
    inFlightBatchFetch.delete(scopeKey);
  } else {
    inFlightBatchFetch.set(scopeKey, promise);
  }
}

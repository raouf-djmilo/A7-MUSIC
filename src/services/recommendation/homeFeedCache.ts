import AsyncStorage from '@react-native-async-storage/async-storage';
import type {
  HomeDashboardFeed,
  HomeMoodFilter,
  HomeRecommendationBatch,
} from './types';

const HOME_FEED_CACHE_PREFIX = '@a7_home_rec_feed_v3_';
const DASHBOARD_CACHE_PREFIX = '@a7_home_dash_v3_';
export const HOME_FEED_FRESH_TTL_MS = 25 * 60 * 1000; // 25 min quota-friendly TTL
export const DASHBOARD_FRESH_TTL_MS = 20 * 60 * 1000; // 20 min Home dashboard TTL

const memoryBatchCache = new Map<string, HomeRecommendationBatch>();
const inFlightBatchFetch = new Map<string, Promise<HomeRecommendationBatch | null>>();

const memoryDashboardCache = new Map<string, HomeDashboardFeed>();
const inFlightDashboardFetch = new Map<string, Promise<HomeDashboardFeed | null>>();

function getDashboardCompositeKey(scopeKey: string, mood: HomeMoodFilter): string {
  return `${scopeKey || 'guest'}::${mood || 'all'}`;
}

export function getHomeFeedCacheSync(scopeKey: string): HomeRecommendationBatch | null {
  return memoryBatchCache.get(scopeKey) || null;
}

export async function getHomeFeedCache(scopeKey: string): Promise<HomeRecommendationBatch | null> {
  const mem = memoryBatchCache.get(scopeKey);
  if (mem) return mem;

  try {
    const raw = await AsyncStorage.getItem(`${HOME_FEED_CACHE_PREFIX}${scopeKey}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as HomeRecommendationBatch;
    if (parsed && Array.isArray(parsed.tracks) && parsed.tracks.length > 0) {
      memoryBatchCache.set(scopeKey, parsed);
      return parsed;
    }
  } catch {
    // Non-fatal cache miss
  }
  return null;
}

export async function saveHomeFeedCache(batch: HomeRecommendationBatch): Promise<void> {
  if (!batch?.scopeKey || !Array.isArray(batch.tracks) || batch.tracks.length === 0) return;
  const trimmed: HomeRecommendationBatch = {
    ...batch,
    tracks: batch.tracks.slice(0, 32),
  };
  memoryBatchCache.set(batch.scopeKey, trimmed);
  try {
    await AsyncStorage.setItem(
      `${HOME_FEED_CACHE_PREFIX}${batch.scopeKey}`,
      JSON.stringify(trimmed)
    );
  } catch {
    // Non-fatal write warning
  }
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
  const composite = getDashboardCompositeKey(scopeKey, mood);
  const mem = memoryDashboardCache.get(composite);
  if (mem) return mem;

  try {
    const raw = await AsyncStorage.getItem(`${DASHBOARD_CACHE_PREFIX}${composite}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as HomeDashboardFeed;
    if (parsed && Array.isArray(parsed.heroTracks)) {
      memoryDashboardCache.set(composite, parsed);
      return parsed;
    }
  } catch {
    // Non-fatal cache miss
  }
  return null;
}

export async function saveDashboardFeedCache(feed: HomeDashboardFeed): Promise<void> {
  if (!feed?.scopeKey) return;
  const composite = getDashboardCompositeKey(feed.scopeKey, feed.mood);
  memoryDashboardCache.set(composite, feed);
  try {
    await AsyncStorage.setItem(`${DASHBOARD_CACHE_PREFIX}${composite}`, JSON.stringify(feed));
  } catch {
    // Non-fatal
  }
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
  const key = scopeKey || 'guest';
  memoryBatchCache.delete(key);
  inFlightBatchFetch.delete(key);

  const moods: HomeMoodFilter[] = ['all', 'energize', 'chill', 'discover', 'workout'];
  const keysToRemove = [`${HOME_FEED_CACHE_PREFIX}${key}`];
  for (const m of moods) {
    const composite = getDashboardCompositeKey(key, m);
    memoryDashboardCache.delete(composite);
    inFlightDashboardFetch.delete(composite);
    keysToRemove.push(`${DASHBOARD_CACHE_PREFIX}${composite}`);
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

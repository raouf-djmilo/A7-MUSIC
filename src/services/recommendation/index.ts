import type { Track } from '../../store/useAudioStore';
import { buildUnifiedTasteVector } from './tasteAggregator';
import { generateHomeRecommendationBatch, rankAndBlendHomeTracks } from './homeFeedBlender';
import {
  fetchExtendedAlbumsForYou,
  generateHomeDashboardFeed,
} from './homeDashboardEngine';
import {
  clearQuickPicksCache,
  generateReactiveQuickPicks,
  getCachedReactiveQuickPicksSync,
} from './quickPicksEngine';
import {
  clearHomeFeedCache,
  DASHBOARD_FRESH_TTL_MS,
  getDashboardFeedCache,
  getDashboardFeedCacheSync,
  getHomeFeedCache,
  getHomeFeedCacheSync,
  HOME_FEED_FRESH_TTL_MS,
  isDashboardFeedFresh,
  isHomeBatchFresh,
  saveDashboardFeedCache,
  saveHomeFeedCache,
} from './homeFeedCache';
import {
  clearDeepTasteGraph,
  computeDecayedArtistWeights,
  getDeepTasteGraphSync,
  incrementHorizonCursor,
  learnAdjacentArtists,
  learnFromSignal,
  loadDeepTasteGraph,
} from './tasteLearningEngine';
import type {
  HomeDashboardFeed,
  HomeMoodFilter,
  HomeRecommendationBatch,
  TasteSnapshotInput,
  UnifiedTasteVector,
} from './types';

export * from './types';
export { buildUnifiedTasteVector } from './tasteAggregator';
export { generateHomeRecommendationBatch, rankAndBlendHomeTracks } from './homeFeedBlender';
export {
  buildInstantLocalDashboardFeed,
  fetchExtendedAlbumsForYou,
  generateHomeDashboardFeed,
} from './homeDashboardEngine';
export {
  buildMixCoverSpec,
  cacheArtistPortrait,
  getCachedArtistPortraitSync,
  preloadArtistPortraitCache,
  resolveArtistPortraitForCoverAsync,
} from './mixCoverEngine';
export {
  clearQuickPicksCache,
  generateReactiveQuickPicks,
  getCachedReactiveQuickPicksSync,
  seedQuickPicksPool,
} from './quickPicksEngine';
export {
  clearDeepTasteGraph,
  computeDecayedArtistWeights,
  getDeepTasteGraphSync,
  incrementHorizonCursor,
  learnAdjacentArtists,
  learnFromSignal,
  loadDeepTasteGraph,
} from './tasteLearningEngine';
export {
  clearHomeFeedCache,
  DASHBOARD_FRESH_TTL_MS,
  getAlbumsExtendedCache,
  getDashboardFeedCache,
  getDashboardFeedCacheSync,
  getHomeFeedCache,
  getHomeFeedCacheSync,
  HOME_FEED_FRESH_TTL_MS,
  isDashboardFeedFresh,
  isHomeBatchFresh,
  saveAlbumsExtendedCache,
  saveDashboardFeedCache,
  saveHomeFeedCache,
} from './homeFeedCache';

export interface HomeRecommendationResult {
  taste: UnifiedTasteVector;
  batch: HomeRecommendationBatch;
}

export interface HomeDashboardResult {
  taste: UnifiedTasteVector;
  feed: HomeDashboardFeed;
}

/**
 * Builds the Hero CoverFlow Radio batch (used by queue hydration & CoverFlow).
 */
export async function getHomeRecommendations(
  input: TasteSnapshotInput,
  options?: {
    activeTrack?: Track | null;
    forceRefresh?: boolean;
    learnedArtistScores?: Record<string, number>;
  }
): Promise<HomeRecommendationResult> {
  await loadDeepTasteGraph(input.uid).catch(() => null);
  const taste = buildUnifiedTasteVector(input, options?.learnedArtistScores || {});
  const batch = await generateHomeRecommendationBatch(taste, {
    activeTrack: options?.activeTrack ?? input.activeTrack,
    forceRefresh: options?.forceRefresh,
  });

  return { taste, batch };
}

/**
 * Builds the complete Apple Music Liquid Glass x YouTube Music multi-section Home feed.
 */
export async function getHomeDashboardFeed(
  input: TasteSnapshotInput,
  options?: {
    mood?: HomeMoodFilter;
    activeTrack?: Track | null;
    forceRefresh?: boolean;
    learnedArtistScores?: Record<string, number>;
    onPartialFeed?: (feed: HomeDashboardFeed) => void;
  }
): Promise<HomeDashboardResult> {
  await loadDeepTasteGraph(input.uid).catch(() => null);
  const taste = buildUnifiedTasteVector(input, options?.learnedArtistScores || {});
  const feed = await generateHomeDashboardFeed(taste, {
    mood: options?.mood || 'all',
    activeTrack: options?.activeTrack ?? input.activeTrack,
    forceRefresh: options?.forceRefresh,
    youtubeTaste: input.youtubeTaste,
    onPartialFeed: options?.onPartialFeed,
  });

  return { taste, feed };
}

export async function clearAllRecommendationCaches(uid?: string | null): Promise<void> {
  clearQuickPicksCache();
  await clearHomeFeedCache(uid || 'guest');
}

import type { Track } from '../../store/useAudioStore';
import { getNativeMediaEngine } from '../../../modules/a7-media-engine/src';
import {
  cleanArtistName,
  isFakeArtistChannel,
  searchYouTubeMusicAlbums,
  searchYouTubeMusicSongs,
  type ArtistAlbumItem,
} from '../youtubeMusicService';
import { getUniversalArtistAvatar, getUniversalStudioArtwork } from '../../utils/artworkHelper';
import { getRegionProfile, getRegionSeedQueries } from '../regionService';
import type { YouTubeAccountTasteProfile } from '../youtubeAccountSyncService';
import {
  generateHomeRecommendationBatch,
  rankAndBlendHomeTracks,
  rankAndBlendHomeTracksAsync,
} from './homeFeedBlender';
import { buildUnifiedTasteVector } from './tasteAggregator';
import { generateReactiveQuickPicks, seedQuickPicksPool } from './quickPicksEngine';
import {
  getAlbumsExtendedCache,
  getDashboardFeedCache,
  getInFlightDashboardFetch,
  isDashboardFeedFresh,
  saveAlbumsExtendedCache,
  saveDashboardFeedCache,
  setInFlightDashboardFetch,
} from './homeFeedCache';
import { incrementHorizonCursor, learnAdjacentArtists } from './tasteLearningEngine';
import {
  buildMixCoverSpec,
  preloadArtistPortraitCache,
  resolveArtistPortraitForCoverAsync,
  seedPortraitCacheFromMatches,
} from './mixCoverEngine';
import type {
  HomeDashboardFeed,
  HomeMixCollection,
  HomeMoodFilter,
  MixCoverTemplate,
  UnifiedTasteVector,
} from './types';

const MOOD_QUERY_FLAVORS: Record<HomeMoodFilter, string[]> = {
  all: ['official music mix', 'trending hits official audio'],
  energize: ['upbeat dance pop electronic hits', 'energetic hip hop beats official'],
  chill: ['late night chill R&B acoustic', 'lofi chill sessions official'],
  discover: ['fresh emerging artists official audio', 'hidden gems indie electronic'],
  workout: ['high energy workout phonk trap mix', 'fast tempo running cardio hits'],
};

function rotatePick<T>(arr: T[], cursor: number, fallback: T): T {
  if (!arr || arr.length === 0) return fallback;
  return arr[Math.abs(cursor) % arr.length];
}

function normalizeTrackVisuals(t: Track): Track {
  return {
    ...t,
    thumbnail: getUniversalStudioArtwork(t.thumbnail, t.title, t.artist, t.videoId),
    artistAvatar: t.artistAvatar || getUniversalArtistAvatar(null, t.artist),
  };
}

function deduplicateTracks(list: Track[], excludedIds?: Set<string>): Track[] {
  const seen = new Set<string>();
  const out: Track[] = [];
  for (const t of list) {
    if (!t?.videoId || seen.has(t.videoId) || excludedIds?.has(t.videoId)) continue;
    seen.add(t.videoId);
    out.push(normalizeTrackVisuals(t));
  }
  return out;
}

function deduplicateAlbums(list: ArtistAlbumItem[]): ArtistAlbumItem[] {
  const seenIds = new Set<string>();
  const seenTitles = new Set<string>();
  const out: ArtistAlbumItem[] = [];
  for (const item of list) {
    if (!item?.id || seenIds.has(item.id)) continue;
    const normTitle = `${(item.title || '').toLowerCase()}::${(item.artist || '').toLowerCase()}`;
    if (seenTitles.has(normTitle)) continue;
    seenIds.add(item.id);
    seenTitles.add(normTitle);
    out.push(item);
  }
  return out;
}

function extractDistinctArtists(tracks: Track[], maxCount = 3): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of tracks) {
    const clean = cleanArtistName(t?.artist || '').trim();
    if (!clean || clean.length < 2 || isFakeArtistChannel(clean) || /^(artist|unknown)$/i.test(clean)) {
      continue;
    }
    const k = clean.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(clean);
    if (out.length >= maxCount) break;
  }
  return out;
}

function buildArtistFocusedQueue(
  artistName: string,
  primaryPool: Track[],
  fallbackPool: Track[],
  excludedIds?: Set<string>,
  limit = 16
): { tracks: Track[]; exactMatchCount: number } {
  const target = cleanArtistName(artistName).toLowerCase();
  const matching = deduplicateTracks(
    primaryPool.filter((t) => {
      const art = cleanArtistName(t.artist).toLowerCase();
      const titleLow = (t.title || '').toLowerCase();
      return (target && art.includes(target)) || (target.length >= 4 && titleLow.includes(target));
    }),
    excludedIds
  );
  const queue = deduplicateTracks([...matching, ...fallbackPool], excludedIds).slice(0, limit);
  return { tracks: queue, exactMatchCount: matching.length };
}

function buildDynamicForYouMixes(
  taste: UnifiedTasteVector,
  mood: HomeMoodFilter,
  blendedPool: Track[],
  explorePool: Track[],
  unheardExplorePool: Track[],
  albums: ArtistAlbumItem[],
  ytTaste?: YouTubeAccountTasteProfile | null
): HomeMixCollection[] {
  const mixes: HomeMixCollection[] = [];
  const cursor = Math.abs(taste.horizonCursor || 0);
  const fullCombinedPool = deduplicateTracks(
    [
      ...blendedPool,
      ...explorePool,
      ...unheardExplorePool,
      ...taste.familiarPool,
      ...(ytTaste?.likedMusicTracks || []),
    ],
    taste.excludedVideoIds
  );

  const leadArtist = taste.topArtists[0] || '';
  const secondArtist = taste.topArtists[1] || '';
  const thirdArtist = taste.topArtists[2] || '';
  const horizonLead = rotatePick(taste.horizonArtists, cursor, '');
  const horizonAlt = rotatePick(taste.horizonArtists, cursor + 1, horizonLead);

  const heardVideoIds = new Set<string>();
  taste.familiarPool.forEach((t) => t?.videoId && heardVideoIds.add(t.videoId));
  taste.excludedVideoIds.forEach((id) => heardVideoIds.add(id));
  (ytTaste?.likedMusicTracks || []).forEach((t) => t?.videoId && heardVideoIds.add(t.videoId));

  const knownArtistKeys = new Set(
    taste.topArtists.map((a) => cleanArtistName(a).toLowerCase()).filter(Boolean)
  );

  const combinedFresh = deduplicateTracks(
    [...unheardExplorePool, ...explorePool, ...blendedPool],
    taste.excludedVideoIds
  );

  // Strictly unheard songs first (never played/liked by user)
  const strictlyUnheardTracks = combinedFresh.filter(
    (t) => !heardVideoIds.has(t.videoId)
  );
  // Strictly unheard artists + unheard songs
  const unheardArtistTracks = strictlyUnheardTracks.filter((t) => {
    const k = cleanArtistName(t.artist).toLowerCase();
    return Boolean(k) && !knownArtistKeys.has(k);
  });

  // 1. My Supermix / For You Supermix
  const supermixTracks = blendedPool.slice(0, 18);
  if (supermixTracks.length >= 3) {
    const feat = extractDistinctArtists(supermixTracks, 3);
    mixes.push({
      id: `mix-super-${mood}-${cursor}`,
      title: taste.mode === 'google_youtube' ? 'My Supermix' : 'For You Supermix',
      subtitle:
        feat.length > 0
          ? `${feat.slice(0, 2).join(', ')}${feat.length > 2 ? ` & ${feat[2]}` : ''}`
          : 'Tailored live to your listening taste',
      badgeColor: '#38BDF8',
      cover: supermixTracks[0]?.thumbnail || null,
      tracks: supermixTracks,
      kind: 'supermix',
    });
  }

  // 2. Discovery Mix (prioritizes unheard tracks matching horizon artists)
  const discoveryTracks = deduplicateTracks(
    [...strictlyUnheardTracks, ...explorePool, ...blendedPool.slice().reverse()],
    taste.excludedVideoIds
  ).slice(0, 18);
  if (discoveryTracks.length >= 3) {
    const freshNames = extractDistinctArtists(discoveryTracks, 2);
    mixes.push({
      id: `mix-discover-${cursor}`,
      title: 'Discovery Mix',
      subtitle:
        freshNames.length > 0
          ? `${freshNames.join(', ')} & unheard picks`
          : horizonLead
            ? `Unheard songs leaning toward ${horizonLead}`
            : 'Fresh voices matched to your vibe',
      badgeColor: '#A78BFA',
      cover: discoveryTracks[0]?.thumbnail || null,
      tracks: discoveryTracks,
      kind: 'discovery',
    });
  }

  // 3. New Music Mix (fresh drops & emerging releases)
  const newMusicTracks = deduplicateTracks(
    [...unheardExplorePool, ...strictlyUnheardTracks.slice(3), ...blendedPool.slice(5)],
    taste.excludedVideoIds
  ).slice(0, 16);
  if (newMusicTracks.length >= 3) {
    const newNames = extractDistinctArtists(newMusicTracks, 2);
    mixes.push({
      id: `mix-new-music-${mood}-${cursor}`,
      title: 'New Music Mix',
      subtitle:
        newNames.length > 0
          ? `Fresh from ${newNames.join(' & ')}`
          : 'Fresh releases & emerging picks for you',
      badgeColor: '#FB7185',
      cover: newMusicTracks[0]?.thumbnail || null,
      tracks: newMusicTracks,
      kind: 'new_music',
    });
  }

  // 4. Lead Artist Radio (Lead Artist tracks sit at the top of the queue)
  if (leadArtist) {
    const { tracks: stationTracks } = buildArtistFocusedQueue(
      leadArtist,
      fullCombinedPool,
      blendedPool,
      taste.excludedVideoIds,
      16
    );
    if (stationTracks.length >= 3) {
      const companions = extractDistinctArtists(
        stationTracks.filter((t) => !cleanArtistName(t.artist).toLowerCase().includes(leadArtist.toLowerCase())),
        2
      );
      mixes.push({
        id: `mix-radio-${leadArtist.toLowerCase()}-${cursor}`,
        title: `${leadArtist} Radio`,
        subtitle:
          companions.length > 0
            ? `${leadArtist}, ${companions.join(' & ')} • Station`
            : `${leadArtist} & closely related artists`,
        badgeColor: '#F59E0B',
        cover: stationTracks[0]?.thumbnail || null,
        tracks: stationTracks,
        kind: 'artist_radio',
      });
    }
  }

  // 5. Unheard Artists Gems (strictly voices not yet in user's core history)
  const gemPool = unheardArtistTracks.length >= 4 ? unheardArtistTracks : strictlyUnheardTracks;
  if (gemPool.length >= 3) {
    const gemNames = extractDistinctArtists(gemPool, 2);
    mixes.push({
      id: `mix-unheard-gems-${cursor}`,
      title: 'Unheard Gems',
      subtitle:
        gemNames.length > 0
          ? `${gemNames.join(', ')} • Brand-new to you`
          : 'Brand-new artists matched to your DNA',
      badgeColor: '#EAB308',
      cover: gemPool[0]?.thumbnail || null,
      tracks: gemPool.slice(0, 16),
      kind: 'unheard_gems',
    });
  }

  // 6. Replay Mix (strictly from familiar core tracks & liked history)
  const replaySource = deduplicateTracks(
    [...taste.familiarPool, ...(ytTaste?.likedMusicTracks || []), ...blendedPool],
    taste.excludedVideoIds
  ).slice(0, 16);
  if (replaySource.length >= 3) {
    const replayNames = extractDistinctArtists(replaySource, 2);
    mixes.push({
      id: `mix-replay-${cursor}`,
      title: 'Replay Mix',
      subtitle:
        replayNames.length > 0
          ? `${replayNames.join(', ')} & heavy rotation`
          : 'Most replayed tracks ready to loop',
      badgeColor: '#34D399',
      cover: replaySource[0]?.thumbnail || null,
      tracks: replaySource,
      kind: 'replay',
    });
  }

  // 7. Horizon Spotlight Artist Radio (pick an adjacent/unheard artist who ACTUALLY has tracks in pool!)
  const poolArtists = extractDistinctArtists(combinedFresh, 8);
  const spotlightCandidate =
    (horizonLead &&
      horizonLead.toLowerCase() !== leadArtist.toLowerCase() &&
      buildArtistFocusedQueue(horizonLead, fullCombinedPool, [], taste.excludedVideoIds, 16).exactMatchCount >= 1
      ? horizonLead
      : poolArtists.find((a) => a.toLowerCase() !== leadArtist.toLowerCase())) || horizonLead;

  if (spotlightCandidate && spotlightCandidate.toLowerCase() !== leadArtist.toLowerCase()) {
    const { tracks: spotlightTracks } = buildArtistFocusedQueue(
      spotlightCandidate,
      fullCombinedPool,
      unheardArtistTracks.length > 0 ? unheardArtistTracks : explorePool,
      taste.excludedVideoIds,
      16
    );
    if (spotlightTracks.length >= 3) {
      mixes.push({
        id: `mix-horizon-artist-${spotlightCandidate.toLowerCase()}-${cursor}`,
        title: `${spotlightCandidate} Spotlight`,
        subtitle: `${spotlightCandidate} & similar frequencies`,
        badgeColor: '#EC4899',
        cover: spotlightTracks[0]?.thumbnail || null,
        tracks: spotlightTracks,
        kind: 'artist_radio',
      });
    }
  }

  // 8. Secondary Artist or Curated Album Showcase Mix
  const altCandidatePool = [
    horizonAlt,
    thirdArtist,
    secondArtist,
    albums[0]?.artist || '',
    ...poolArtists,
  ].filter(Boolean);
  const altArtist =
    altCandidatePool.find(
      (a) =>
        a.toLowerCase() !== leadArtist.toLowerCase() &&
        a.toLowerCase() !== (spotlightCandidate || '').toLowerCase() &&
        buildArtistFocusedQueue(a, fullCombinedPool, [], taste.excludedVideoIds, 16).exactMatchCount >= 1
    ) ||
    altCandidatePool.find(
      (a) =>
        a.toLowerCase() !== leadArtist.toLowerCase() &&
        a.toLowerCase() !== (spotlightCandidate || '').toLowerCase()
    ) ||
    '';

  if (altArtist) {
    const { tracks: altTracks } = buildArtistFocusedQueue(
      altArtist,
      fullCombinedPool,
      blendedPool.slice(3),
      taste.excludedVideoIds,
      15
    );
    if (altTracks.length >= 3) {
      mixes.push({
        id: `mix-alt-radio-${altArtist.toLowerCase()}-${cursor}`,
        title: `${altArtist} & Similar`,
        subtitle: albums[0]?.title && albums[0]?.artist?.toLowerCase().includes(altArtist.toLowerCase())
          ? `Inspired by ${albums[0].title}`
          : `${altArtist} + related session`,
        badgeColor: '#6366F1',
        cover: altTracks[0]?.thumbnail || albums[0]?.cover || null,
        tracks: altTracks,
        kind: 'artist_radio',
      });
    }
  }

  // 9. Live Genre / Station Radio (A7 1 / Club / Unheard Wave)
  if (combinedFresh.length >= 4) {
    const stationSlice = deduplicateTracks(
      [...unheardExplorePool.slice(2), ...combinedFresh.slice(4)],
      taste.excludedVideoIds
    ).slice(0, 16);
    if (stationSlice.length >= 3) {
      const stationFeat = extractDistinctArtists(stationSlice, 2);
      mixes.push({
        id: `mix-genre-station-${mood}-${cursor}`,
        title:
          mood === 'workout' || mood === 'energize'
            ? 'Club Pulse'
            : mood === 'chill'
              ? 'Chill Station'
              : 'A7 Radio 1',
        subtitle:
          stationFeat.length > 0
            ? `Featuring ${stationFeat.join(' & ')}`
            : 'Non-stop station adapting live to you',
        badgeColor: '#FA233B',
        cover: stationSlice[0]?.thumbnail || null,
        tracks: stationSlice,
        kind: 'genre_station',
      });
    }
  }

  // 10. Chill & Atmospheric Closing Mix
  if (explorePool.length >= 3) {
    const flowTracks = deduplicateTracks(
      [...explorePool.slice(2), ...strictlyUnheardTracks.slice(2), ...blendedPool],
      taste.excludedVideoIds
    ).slice(0, 15);
    if (flowTracks.length >= 3) {
      const flowFeat = extractDistinctArtists(flowTracks, 2);
      mixes.push({
        id: `mix-mood-${mood}-${cursor}`,
        title:
          mood === 'chill'
            ? 'Chill & Late Night'
            : mood === 'workout' || mood === 'energize'
              ? 'Energy Boost Mix'
              : 'New Horizons Flow',
        subtitle:
          flowFeat.length > 0
            ? `${flowFeat.join(', ')} • Evolving flow`
            : 'Continuously evolving horizon station',
        badgeColor: '#F472B6',
        cover: flowTracks[0]?.thumbnail || null,
        tracks: flowTracks,
        kind: 'chill',
      });
    }
  }

  return mixes.slice(0, 10);
}

/**
 * Modular, non-static Home Dashboard generator (Apple Music + YouTube Music architecture).
 * Executes zero YouTube Data API v3 quota calls (uses free InnerTube + local/YouTube cached taste).
 */
function firePrewarmDashboardCovers(
  quickPicks: Track[],
  albums: ArtistAlbumItem[]
): void {
  const rust = getNativeMediaEngine();
  if (!rust?.prewarmHomeCovers) return;
  const seeds = [
    ...quickPicks.slice(0, 6).map((t) => ({
      videoId: t.videoId,
      thumbnailUrl: t.thumbnail || '',
      title: t.title || '',
      artist: t.artist || '',
    })),
    ...albums.slice(0, 6).map((a) => ({
      videoId: undefined,
      thumbnailUrl: a.cover || '',
      title: a.title || '',
      artist: a.artist || '',
    })),
  ].filter((s) => Boolean(s.thumbnailUrl || s.title));
  if (seeds.length > 0) {
    rust.prewarmHomeCovers(JSON.stringify(seeds)).catch(() => 0);
  }
}

function applyMixCoverSpecs(
  rawMixes: HomeMixCollection[],
  taste: UnifiedTasteVector,
  resolvedPortraits: Record<string, string | null>
): HomeMixCollection[] {
  const usedTemplates = new Set<MixCoverTemplate>();
  return rawMixes.map((mix, idx) => {
    const coverSpec = buildMixCoverSpec({
      mix,
      mixIndex: idx,
      preferredArtists: [...taste.topArtists, ...taste.horizonArtists],
      resolvedPortraitsByArtist: resolvedPortraits,
      usedTemplates,
    });
    return {
      ...mix,
      cover: coverSpec.artistPortraitUri || mix.cover,
      coverSpec,
    };
  });
}

/**
 * Zero-latency (<3ms) synchronous local dashboard bootstrap from history, likes, or active queue.
 * Ensures Quick Picks & Made For You render immediately even on a cold cache miss while
 * network/Rust streams load in parallel.
 */
export function buildInstantLocalDashboardFeed(params: {
  uid?: string | null;
  mood?: HomeMoodFilter;
  activeTrack?: Track | null;
  history?: Track[];
  likedTrackIds?: string[];
  likedTracks?: Track[];
  followedArtists?: { id: string; name: string; avatar: string }[];
  youtubeTaste?: YouTubeAccountTasteProfile | null;
  seedTracks?: Track[];
  learnedArtistScores?: Record<string, number>;
}): HomeDashboardFeed | null {
  const mood: HomeMoodFilter = params.mood || 'all';
  const taste = buildUnifiedTasteVector(
    {
      uid: params.uid ?? null,
      activeTrack: params.activeTrack,
      history: params.history || [],
      likedTrackIds: params.likedTrackIds || [],
      likedTracks: params.likedTracks || [],
      followedArtists: params.followedArtists || [],
      youtubeTaste: params.youtubeTaste,
    },
    params.learnedArtistScores || {}
  );

  const localPool = deduplicateTracks(
    [
      ...(params.seedTracks || []),
      ...taste.familiarPool,
      ...(params.history || []),
      ...(params.likedTracks || []),
    ],
    taste.excludedVideoIds
  );

  if (localPool.length < 3) return null;

  const heroTracks = rankAndBlendHomeTracks(localPool, taste, params.activeTrack, 16);
  const qpCandidates = localPool.filter((t) => t.videoId !== params.activeTrack?.videoId);
  const quickPicks = qpCandidates.slice(0, 9);
  const rawMixes = buildDynamicForYouMixes(
    taste,
    mood,
    heroTracks,
    localPool.slice(0, 14),
    localPool.slice(4, 14),
    [],
    params.youtubeTaste
  );
  const forYouMixes = applyMixCoverSpecs(rawMixes, taste, {});

  return {
    mode: taste.mode,
    scopeKey: taste.scopeKey,
    mood,
    heroTracks,
    quickPicks,
    forYouMixes,
    albums: [],
    newReleases: [],
    artists: [],
    musicVideos: [],
    playlists: [],
    exploreTracks: localPool.slice(0, 12),
    generatedAt: 0, // Stale bootstrap marker so Phase 2 silently upgrades with live data
    seedSummary: taste.topArtists[0] || 'Discovery',
  };
}

export async function generateHomeDashboardFeed(
  taste: UnifiedTasteVector,
  options?: {
    mood?: HomeMoodFilter;
    activeTrack?: Track | null;
    forceRefresh?: boolean;
    youtubeTaste?: YouTubeAccountTasteProfile | null;
    onPartialFeed?: (feed: HomeDashboardFeed) => void;
  }
): Promise<HomeDashboardFeed> {
  const mood: HomeMoodFilter = options?.mood || 'all';
  const existingInFlight = getInFlightDashboardFetch(taste.scopeKey, mood);
  if (existingInFlight) {
    const awaited = await existingInFlight;
    if (awaited) return awaited;
  }

  if (!options?.forceRefresh) {
    const cached = await getDashboardFeedCache(taste.scopeKey, mood);
    if (isDashboardFeedFresh(cached)) {
      return cached!;
    }
  }

  const runPromise = (async (): Promise<HomeDashboardFeed> => {
    if (options?.forceRefresh) {
      await incrementHorizonCursor(taste.scopeKey === 'guest' ? null : taste.scopeKey).catch(() => {});
    }

    const region = await getRegionProfile().catch(() => null);
    const regionSeeds = region ? getRegionSeedQueries(region) : null;
    const regionTrending = rotatePick(
      regionSeeds?.trending || MOOD_QUERY_FLAVORS.all,
      taste.horizonCursor,
      'top music trending official'
    );
    const regionStation = rotatePick(
      regionSeeds?.stations || MOOD_QUERY_FLAVORS.discover,
      taste.horizonCursor,
      'new music releases official'
    );

    const corePool = taste.topArtists.length > 0 ? taste.topArtists : [];
    const horizonPool = taste.horizonArtists.length > 0 ? taste.horizonArtists : [];

    const primaryArtist = rotatePick(corePool, taste.horizonCursor, '');
    const secondaryArtist = rotatePick(corePool, taste.horizonCursor + 1, primaryArtist);
    const horizonArtist = rotatePick(horizonPool, taste.horizonCursor, secondaryArtist);

    const albumSeedA =
      mood === 'discover' && horizonArtist
        ? `${horizonArtist} album`
        : primaryArtist
          ? `${primaryArtist} album`
          : `${regionTrending} album`;

    const secondAlbumArtist =
      secondaryArtist && secondaryArtist !== primaryArtist
        ? secondaryArtist
        : horizonArtist && horizonArtist !== primaryArtist
          ? horizonArtist
          : '';
    const albumSeedB = secondAlbumArtist
      ? `${secondAlbumArtist} album`
      : `${regionStation} official album`;

    const releaseSeed = secondaryArtist
      ? `${secondaryArtist} new release 2025 2026`
      : `${regionStation} 2026`;

    const moodFlavor = rotatePick(MOOD_QUERY_FLAVORS[mood], taste.horizonCursor, MOOD_QUERY_FLAVORS.all[0]);
    const videoQuery =
      mood === 'chill' || mood === 'workout'
        ? `${primaryArtist || regionTrending} ${moodFlavor}`
        : primaryArtist
          ? `${primaryArtist} official music video`
          : `${regionTrending} official music video`;

    const exploreQuery = horizonArtist
      ? `${horizonArtist} ${mood === 'discover' ? 'best songs' : moodFlavor}`
      : `${moodFlavor} ${regionStation}`;

    const playlistQuery =
      mood !== 'all'
        ? `${moodFlavor} ${primaryArtist || ''}`.trim()
        : primaryArtist
          ? `${primaryArtist} essentials mix`
          : `${regionStation} hits`;

    const unheardQuery =
      horizonPool[1]
        ? `${horizonPool[1]} official audio`
        : mood === 'discover'
          ? `${regionStation} emerging artists official`
          : `${rotatePick(MOOD_QUERY_FLAVORS.discover, taste.horizonCursor + 1, 'rising artists mix')} ${region?.countryName || ''}`.trim();

    const primarySongQuery =
      taste.topArtists[0]
        ? `${taste.topArtists[0]} official music`
        : taste.horizonArtists[0]
          ? `${taste.horizonArtists[0]} official music`
          : regionTrending;

    let heroTracks: Track[] = [];
    let exploreRaw: Track[] = [];
    let unheardRaw: Track[] = [];
    let blendedExplore: Track[] = [];
    let blendedUnheard: Track[] = [];
    let quickPicks: Track[] = [];
    let albums: ArtistAlbumItem[] = [];
    let seedSummary = primaryArtist || 'Discovery';

    // Native Rust HTTP/2 Accelerator Path (iPhone Dev Build / .ipa): fetches + parses + scores in Tokio off JS thread
    const rust = getNativeMediaEngine();
    let handledByRust = false;
    if (rust?.fetchHomeBundleJson) {
      try {
        const rawBundle = await rust.fetchHomeBundleJson(
          JSON.stringify({
            seedVideoIds: taste.seedVideoIds.slice(0, 2),
            songQueries: [primarySongQuery, exploreQuery, unheardQuery],
            albumQueries: albumSeedB !== albumSeedA ? [albumSeedA, albumSeedB] : [albumSeedA],
            excludedIds: Array.from(taste.excludedVideoIds),
            artistWeights: taste.artistWeights,
            horizonArtists: taste.horizonArtists,
            horizonCursor: taste.horizonCursor,
            epoch: taste.horizonCursor,
            mood,
            seedVideoId: options?.activeTrack?.videoId || taste.seedVideoIds[0] || '',
            seedArtist: options?.activeTrack?.artist || '',
            familiarTracks: taste.familiarPool,
            familiarQuota: taste.mode === 'google_youtube' ? 4 : 2,
            activeTrack: options?.activeTrack || null,
          })
        );
        const parsed = JSON.parse(rawBundle) as {
          heroTracks?: Track[];
          quickPicks?: Track[];
          exploreTracks?: Track[];
          unheardTracks?: Track[];
          albums?: ArtistAlbumItem[];
        };

        const rHero = deduplicateTracks(parsed?.heroTracks || [], taste.excludedVideoIds);
        const rExplore = deduplicateTracks(parsed?.exploreTracks || [], taste.excludedVideoIds);
        const rUnheard = deduplicateTracks(parsed?.unheardTracks || [], taste.excludedVideoIds);
        const rAlbums = deduplicateAlbums(parsed?.albums || []).slice(0, 20);
        const rQuickPicks = deduplicateTracks(parsed?.quickPicks || [], taste.excludedVideoIds).slice(0, 9);

        if (rHero.length > 0 || rQuickPicks.length > 0 || rAlbums.length > 0) {
          handledByRust = true;
          heroTracks = rHero;
          exploreRaw = rExplore;
          unheardRaw = rUnheard;
          blendedExplore = rExplore;
          blendedUnheard = rUnheard;
          albums = rAlbums;
          quickPicks =
            rQuickPicks.length > 0
              ? rQuickPicks
              : deduplicateTracks([...rUnheard, ...rExplore, ...rHero], taste.excludedVideoIds).slice(0, 9);
        }
      } catch {
        handledByRust = false;
      }
    }

    if (!handledByRust) {
      // Streaming Progressive JS Path (Expo Go Live Preview + fallback):
      // Emit each section immediately as its stream settles instead of blocking on all calls
      let streamHero: Track[] = [];
      let streamAlbumsA: ArtistAlbumItem[] = [];
      let streamAlbumsB: ArtistAlbumItem[] = [];
      let streamExplore: Track[] = [];
      let streamUnheard: Track[] = [];
      let flushQueued = false;

      const buildInterleavedAlbums = (): ArtistAlbumItem[] => {
        const interleaved: ArtistAlbumItem[] = [];
        const maxLen = Math.max(streamAlbumsA.length, streamAlbumsB.length);
        for (let i = 0; i < maxLen; i++) {
          if (streamAlbumsA[i]) interleaved.push(streamAlbumsA[i]);
          if (streamAlbumsB[i]) interleaved.push(streamAlbumsB[i]);
        }
        return deduplicateAlbums(interleaved).slice(0, 20);
      };

      const schedulePartialFlush = () => {
        if (!options?.onPartialFeed || flushQueued) return;
        flushQueued = true;
        Promise.resolve().then(() => {
          flushQueued = false;
          const partialUnheard = deduplicateTracks(streamUnheard, taste.excludedVideoIds);
          const partialExplore = deduplicateTracks(
            [...streamExplore, ...partialUnheard],
            taste.excludedVideoIds
          );
          const partialAlbums = buildInterleavedAlbums();
          const partialPool = deduplicateTracks(
            [...partialUnheard, ...partialExplore, ...streamHero, ...taste.familiarPool],
            taste.excludedVideoIds
          );
          if (partialPool.length === 0 && partialAlbums.length === 0) return;

          const activeId = options?.activeTrack?.videoId;
          const partialPicks = partialPool.filter((t) => t.videoId !== activeId).slice(0, 9);
          const partialHero = streamHero.length > 0 ? streamHero : partialPool.slice(0, 16);
          const partialMixesRaw = buildDynamicForYouMixes(
            taste,
            mood,
            deduplicateTracks([...partialHero, ...partialExplore], taste.excludedVideoIds),
            partialExplore,
            partialUnheard,
            partialAlbums,
            options?.youtubeTaste
          );
          const partialMixes = applyMixCoverSpecs(partialMixesRaw, taste, {});
          options.onPartialFeed?.({
            mode: taste.mode,
            scopeKey: taste.scopeKey,
            mood,
            heroTracks: partialHero,
            quickPicks: partialPicks,
            forYouMixes: partialMixes,
            albums: partialAlbums,
            newReleases: [],
            artists: [],
            musicVideos: [],
            playlists: [],
            exploreTracks: partialExplore.slice(0, 12),
            generatedAt: Date.now(),
            seedSummary,
          });
        });
      };

      const heroBatchPromise = generateHomeRecommendationBatch(taste, {
        activeTrack: options?.activeTrack,
        forceRefresh: options?.forceRefresh,
        skipHorizonIncrement: true,
      }).then((res) => {
        streamHero = res.tracks || [];
        seedSummary = primaryArtist || res.seedLabel || 'Discovery';
        schedulePartialFlush();
        return res;
      });

      const albumsAPromise = searchYouTubeMusicAlbums(albumSeedA, 14)
        .catch(() => [] as ArtistAlbumItem[])
        .then((res) => {
          streamAlbumsA = res;
          if (res.length > 0) schedulePartialFlush();
          return res;
        });

      const albumsBPromise = (
        albumSeedB !== albumSeedA
          ? searchYouTubeMusicAlbums(albumSeedB, 14).catch(() => [] as ArtistAlbumItem[])
          : Promise.resolve([] as ArtistAlbumItem[])
      ).then((res) => {
        streamAlbumsB = res;
        if (res.length > 0) schedulePartialFlush();
        return res;
      });

      const exploreSongsPromise = searchYouTubeMusicSongs(exploreQuery, 14)
        .catch(() => [] as Track[])
        .then((res) => {
          streamExplore = res;
          if (res.length > 0) schedulePartialFlush();
          return res;
        });

      const unheardSongsPromise = searchYouTubeMusicSongs(unheardQuery, 14)
        .catch(() => [] as Track[])
        .then((res) => {
          streamUnheard = res;
          return res;
        });

      const [heroBatch, , , exploreTracksRes, unheardTracksRes] = await Promise.all([
        heroBatchPromise,
        albumsAPromise,
        albumsBPromise,
        exploreSongsPromise,
        unheardSongsPromise,
      ]);

      albums = buildInterleavedAlbums();
      heroTracks = heroBatch.tracks || [];
      seedSummary = primaryArtist || heroBatch.seedLabel || 'Discovery';
      unheardRaw = deduplicateTracks(unheardTracksRes || [], taste.excludedVideoIds);
      exploreRaw = deduplicateTracks(
        [...(exploreTracksRes || []), ...unheardRaw],
        taste.excludedVideoIds
      );
      [blendedExplore, blendedUnheard] = await Promise.all([
        rankAndBlendHomeTracksAsync(exploreRaw, taste, null, 24),
        rankAndBlendHomeTracksAsync(unheardRaw, taste, null, 18),
      ]);

      const quickPicksCandidatePool = deduplicateTracks(
        [...blendedUnheard, ...blendedExplore, ...heroTracks],
        taste.excludedVideoIds
      );
      seedQuickPicksPool(taste.scopeKey, mood, quickPicksCandidatePool);

      quickPicks = await generateReactiveQuickPicks({
        seedTrack: options?.activeTrack || heroTracks[0] || null,
        taste,
        mood,
        fallbackPool: quickPicksCandidatePool,
        forceRefresh: options?.forceRefresh,
        advanceRotation: Boolean(options?.forceRefresh),
        skipNetwork: true,
      });
    } else {
      const quickPicksCandidatePool = deduplicateTracks(
        [...blendedUnheard, ...blendedExplore, ...heroTracks],
        taste.excludedVideoIds
      );
      seedQuickPicksPool(taste.scopeKey, mood, quickPicksCandidatePool);
    }

    // Feed real newly surfaced adjacent artists back into the self-learning graph
    const allNewTracks = [...heroTracks, ...exploreRaw];
    if (allNewTracks.length > 0) {
      learnAdjacentArtists(
        taste.scopeKey === 'guest' ? null : taste.scopeKey,
        taste.topArtists.slice(0, 6),
        allNewTracks
      ).catch(() => {});
    }

    firePrewarmDashboardCovers(quickPicks, albums);
    if (albums.length >= 12) {
      saveAlbumsExtendedCache(taste.scopeKey, albums).catch(() => {});
    }

    const resolvedPortraits: Record<string, string | null> = {};

    const mixSeedPool = deduplicateTracks(
      [...heroTracks, ...blendedExplore],
      taste.excludedVideoIds
    );
    const rawMixes = buildDynamicForYouMixes(
      taste,
      mood,
      mixSeedPool,
      blendedExplore,
      blendedUnheard,
      albums,
      options?.youtubeTaste
    );

    // Stage 1: Emit & immediately persist Stage 1 HomeDashboardFeed BEFORE waiting on portraits
    const stage1Feed: HomeDashboardFeed = {
      mode: taste.mode,
      scopeKey: taste.scopeKey,
      mood,
      heroTracks,
      quickPicks,
      forYouMixes: applyMixCoverSpecs(rawMixes, taste, resolvedPortraits),
      albums,
      newReleases: [],
      artists: [],
      musicVideos: [],
      playlists: [],
      exploreTracks: blendedExplore.slice(0, 12),
      generatedAt: Date.now(),
      seedSummary,
    };

    if (options?.onPartialFeed) {
      options.onPartialFeed(stage1Feed);
    }
    if (heroTracks.length > 0 || quickPicks.length > 0 || albums.length > 0) {
      saveDashboardFeedCache(stage1Feed).catch(() => {});
    }

    // Stage 2 (Non-blocking Portrait Enrichment capped at 1.4s)
    await Promise.race([
      (async () => {
        await preloadArtistPortraitCache().catch(() => {});
        seedPortraitCacheFromMatches([
          ...(options?.youtubeTaste?.subscribedArtists || []),
        ]);

        const mixExtraArtists = rawMixes
          .map((m) =>
            m.kind === 'artist_radio'
              ? m.title.replace(/\s+(Radio|Spotlight|&\s*Similar)$/i, '').trim()
              : cleanArtistName(m.tracks[0]?.artist || '')
          )
          .filter((n) => n && !resolvedPortraits[n.toLowerCase()]);

        if (mixExtraArtists.length > 0) {
          await Promise.all(
            Array.from(new Set(mixExtraArtists)).slice(0, 4).map(async (artName) => {
              const url = await resolveArtistPortraitForCoverAsync(artName).catch(() => null);
              if (url) resolvedPortraits[artName.toLowerCase()] = url;
            })
          );
        }
      })(),
      new Promise<void>((resolve) => setTimeout(resolve, 1400)),
    ]);

    const forYouMixes = applyMixCoverSpecs(rawMixes, taste, resolvedPortraits);

    const feed: HomeDashboardFeed = {
      ...stage1Feed,
      forYouMixes,
      generatedAt: Date.now(),
    };

    await saveDashboardFeedCache(feed);
    return feed;
  })();

  setInFlightDashboardFetch(taste.scopeKey, mood, runPromise);
  try {
    return await runPromise;
  } finally {
    setInFlightDashboardFetch(taste.scopeKey, mood, null);
  }
}

/**
 * Expands the Albums For You shelf to up to 20 tailored albums when the user
 * opens the dedicated 20-album list window from the Home Screen header.
 */
export async function fetchExtendedAlbumsForYou(
  seedArtists: string[],
  existingAlbums: ArtistAlbumItem[],
  targetCount: number = 20,
  scopeKey: string = 'guest'
): Promise<ArtistAlbumItem[]> {
  const dedupedExisting = deduplicateAlbums(existingAlbums || []);
  if (dedupedExisting.length >= targetCount) {
    return dedupedExisting.slice(0, targetCount);
  }

  const cachedExtended = await getAlbumsExtendedCache(scopeKey).catch(() => null);
  if (cachedExtended && cachedExtended.length > 0) {
    const mergedFromCache = deduplicateAlbums([...dedupedExisting, ...cachedExtended]);
    if (mergedFromCache.length >= targetCount) {
      return mergedFromCache.slice(0, targetCount);
    }
  }

  const queries: string[] = [];
  for (const raw of seedArtists) {
    const clean = cleanArtistName(raw).trim();
    if (clean.length >= 2) {
      queries.push(`${clean} album`);
    }
    if (queries.length >= 3) break;
  }
  if (queries.length === 0) {
    queries.push('top albums official audio', 'best new albums official');
  } else if (queries.length < 2) {
    queries.push('popular music albums official');
  }

  const batches = await Promise.all(
    queries.map((q) => searchYouTubeMusicAlbums(q, 14).catch(() => [] as ArtistAlbumItem[]))
  );

  const merged: ArtistAlbumItem[] = [...dedupedExisting];
  const maxBatch = batches.reduce((m, b) => Math.max(m, b.length), 0);
  for (let i = 0; i < maxBatch; i++) {
    for (const batch of batches) {
      if (batch[i]) merged.push(batch[i]);
    }
  }

  const finalAlbums = deduplicateAlbums(merged).slice(0, targetCount);
  if (finalAlbums.length > 0) {
    saveAlbumsExtendedCache(scopeKey, finalAlbums).catch(() => {});
  }
  return finalAlbums;
}

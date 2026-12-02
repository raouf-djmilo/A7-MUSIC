import type { Track } from '../../store/useAudioStore';
import {
  cleanArtistName,
  isFakeArtistChannel,
  searchYouTubeMusicAlbums,
  searchYouTubeMusicWithArtist,
  searchYouTubePlaylists,
  type ArtistAlbumItem,
  type ArtistMatch,
} from '../youtubeMusicService';
import { getUniversalArtistAvatar, getUniversalStudioArtwork } from '../../utils/artworkHelper';
import { getRegionProfile, getRegionSeedQueries } from '../regionService';
import type { YouTubeAccountTasteProfile } from '../youtubeAccountSyncService';
import { generateHomeRecommendationBatch, rankAndBlendHomeTracks } from './homeFeedBlender';
import {
  getDashboardFeedCache,
  getInFlightDashboardFetch,
  isDashboardFeedFresh,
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
  HomeArtistRecommendation,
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

function buildDynamicArtistsList(
  taste: UnifiedTasteVector,
  matchedArtists: ArtistMatch[],
  discoveredTracks: Track[],
  ytTaste?: YouTubeAccountTasteProfile | null
): HomeArtistRecommendation[] {
  const byKey = new Map<string, HomeArtistRecommendation>();
  const coreSet = new Set(taste.topArtists.slice(0, 5).map((a) => a.toLowerCase()));

  const upsertArtist = (
    nameRaw: string | undefined,
    opts?: Partial<HomeArtistRecommendation>
  ) => {
    const clean = cleanArtistName(nameRaw || '').trim();
    if (!clean || clean.length < 2 || isFakeArtistChannel(clean) || /^(artist|unknown)$/i.test(clean)) {
      return;
    }
    const key = clean.toLowerCase();
    const existing = byKey.get(key);
    const avatar = opts?.avatar || existing?.avatar || getUniversalArtistAvatar(null, clean);
    byKey.set(key, {
      name: clean,
      avatar,
      channelId: opts?.channelId || existing?.channelId,
      isOfficial: opts?.isOfficial ?? existing?.isOfficial,
      badgeText: opts?.badgeText || existing?.badgeText,
      isHorizonDiscovery: opts?.isHorizonDiscovery ?? existing?.isHorizonDiscovery,
    });
  };

  // 1. Subscribed YouTube artists (when linked)
  (ytTaste?.subscribedArtists || []).slice(0, 8).forEach((sub) => {
    upsertArtist(sub.name, {
      avatar: sub.avatar,
      channelId: sub.channelId,
      isOfficial: true,
      badgeText: 'YouTube',
      isHorizonDiscovery: false,
    });
  });

  // 2. Real resolved YouTube Music artist matches from live search
  matchedArtists.forEach((m) => {
    if (m?.name) {
      const isHorizon = !coreSet.has(cleanArtistName(m.name).toLowerCase());
      upsertArtist(m.name, {
        avatar: m.avatar,
        channelId: m.channelId,
        isOfficial: m.isOfficial,
        badgeText: isHorizon ? 'Discover' : 'For You',
        isHorizonDiscovery: isHorizon,
      });
    }
  });

  // 3. Top weighted core artists
  taste.topArtists.slice(0, 8).forEach((name) => {
    upsertArtist(name, { badgeText: 'For You', isHorizonDiscovery: false });
  });

  // 4. Horizon-expanded adjacent artists
  taste.horizonArtists.slice(0, 6).forEach((name) => {
    upsertArtist(name, { badgeText: 'New Sound', isHorizonDiscovery: true });
  });

  // 5. Fallback extraction from fresh discovered tracks so cold-start Guests also get real artists
  if (byKey.size < 6) {
    for (const tr of discoveredTracks) {
      if (byKey.size >= 10) break;
      upsertArtist(tr.artist, {
        avatar: tr.artistAvatar || getUniversalArtistAvatar(null, tr.artist),
        channelId: tr.channelId,
        isOfficial: tr.isOfficial,
        badgeText: 'Trending',
        isHorizonDiscovery: true,
      });
    }
  }

  return Array.from(byKey.values()).slice(0, 12);
}

/**
 * Modular, non-static Home Dashboard generator (Apple Music + YouTube Music architecture).
 * Executes zero YouTube Data API v3 quota calls (uses free InnerTube + local/YouTube cached taste).
 */
export async function generateHomeDashboardFeed(
  taste: UnifiedTasteVector,
  options?: {
    mood?: HomeMoodFilter;
    activeTrack?: Track | null;
    forceRefresh?: boolean;
    youtubeTaste?: YouTubeAccountTasteProfile | null;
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

    // Parallel lean fetch: reuses hero batch + albums + new releases + videos + playlists + unheard discovery
    const [
      heroBatch,
      albumsRes,
      newReleasesRes,
      videoSearchRes,
      exploreSearchRes,
      unheardSearchRes,
      playlistsRes,
    ] = await Promise.all([
      generateHomeRecommendationBatch(taste, {
        activeTrack: options?.activeTrack,
        forceRefresh: options?.forceRefresh,
      }),
      searchYouTubeMusicAlbums(albumSeedA, 8).catch(() => [] as ArtistAlbumItem[]),
      searchYouTubeMusicAlbums(releaseSeed, 8).catch(() => [] as ArtistAlbumItem[]),
      searchYouTubeMusicWithArtist(videoQuery).catch(() => ({ artist: null, tracks: [] as Track[] })),
      searchYouTubeMusicWithArtist(exploreQuery).catch(() => ({ artist: null, tracks: [] as Track[] })),
      searchYouTubeMusicWithArtist(unheardQuery).catch(() => ({ artist: null, tracks: [] as Track[] })),
      searchYouTubePlaylists(playlistQuery).catch(() => [] as ArtistAlbumItem[]),
    ]);

    const heroTracks = heroBatch.tracks || [];
    const unheardRaw = deduplicateTracks(
      unheardSearchRes?.tracks || [],
      taste.excludedVideoIds
    );
    const exploreRaw = deduplicateTracks(
      [...(exploreSearchRes?.tracks || []), ...(videoSearchRes?.tracks || []), ...unheardRaw],
      taste.excludedVideoIds
    );
    const blendedExplore = rankAndBlendHomeTracks(exploreRaw, taste, null, 24);
    const blendedUnheard = rankAndBlendHomeTracks(unheardRaw, taste, null, 18);

    // Feed real newly surfaced adjacent artists back into the self-learning graph
    const allNewTracks = [...heroTracks, ...exploreRaw];
    if (allNewTracks.length > 0) {
      learnAdjacentArtists(
        taste.scopeKey === 'guest' ? null : taste.scopeKey,
        taste.topArtists.slice(0, 6),
        allNewTracks
      ).catch(() => {});
    }

    const quickPicks = deduplicateTracks(
      [...heroTracks, ...blendedExplore],
      taste.excludedVideoIds
    ).slice(0, 9);

    const musicVideos = deduplicateTracks(
      [...(videoSearchRes?.tracks || []), ...blendedExplore],
      taste.excludedVideoIds
    ).slice(0, 10);

    const albums = deduplicateAlbums(albumsRes).slice(0, 10);
    const seenAlbumIds = new Set(albums.map((a) => a.id));
    const newReleases = deduplicateAlbums(newReleasesRes)
      .filter((r) => !seenAlbumIds.has(r.id))
      .slice(0, 10);

    // Combine user's synced YouTube playlists + live YouTube mixes
    const syncedYtPlaylists: ArtistAlbumItem[] = (options?.youtubeTaste?.playlists || []).map((pl) => ({
      id: pl.id,
      title: pl.title,
      artist: options?.youtubeTaste?.channelTitle || 'YouTube Music',
      year: 'YouTube',
      cover: pl.cover || pl.tracks?.[0]?.thumbnail || '',
      trackCount: pl.trackCount,
      type: 'playlist' as const,
    }));
    const playlists = deduplicateAlbums([...syncedYtPlaylists, ...playlistsRes]).slice(0, 12);

    const matchedArtists: ArtistMatch[] = [];
    if (videoSearchRes?.artist) matchedArtists.push(videoSearchRes.artist);
    if (exploreSearchRes?.artist) matchedArtists.push(exploreSearchRes.artist);
    if (unheardSearchRes?.artist) matchedArtists.push(unheardSearchRes.artist);

    await preloadArtistPortraitCache().catch(() => {});
    seedPortraitCacheFromMatches([
      ...matchedArtists,
      ...(options?.youtubeTaste?.subscribedArtists || []),
    ]);

    const artists = buildDynamicArtistsList(
      taste,
      matchedArtists,
      allNewTracks,
      options?.youtubeTaste
    );

    // Resolve and persist genuine artist profile portraits (cached forever in AsyncStorage)
    const resolvedPortraits: Record<string, string | null> = {};
    const portraitTargets = Array.from(
      new Set(
        [
          ...taste.topArtists.slice(0, 3),
          ...taste.horizonArtists.slice(0, 2),
          ...artists.slice(0, 4).map((a) => a.name),
        ].filter(Boolean)
      )
    ).slice(0, 6);

    await Promise.all(
      portraitTargets.map(async (artName) => {
        const url = await resolveArtistPortraitForCoverAsync(artName).catch(() => null);
        if (url) {
          resolvedPortraits[artName.toLowerCase()] = url;
        }
      })
    );

    const enrichedArtists: HomeArtistRecommendation[] = artists.map((art) => {
      const hit = resolvedPortraits[art.name.toLowerCase()];
      return hit ? { ...art, avatar: hit } : art;
    });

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

    // Ensure portraits are also resolved for any lead artist surfaced in rawMixes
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

    const usedTemplates = new Set<MixCoverTemplate>();
    const forYouMixes = rawMixes.map((mix, idx) => {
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

    const feed: HomeDashboardFeed = {
      mode: taste.mode,
      scopeKey: taste.scopeKey,
      mood,
      heroTracks,
      quickPicks,
      forYouMixes,
      albums,
      newReleases: newReleases.length > 0 ? newReleases : albums.slice(0, 6),
      artists: enrichedArtists,
      musicVideos,
      playlists,
      exploreTracks: blendedExplore.slice(0, 12),
      generatedAt: Date.now(),
      seedSummary: primaryArtist || heroBatch.seedLabel || 'Discovery',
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

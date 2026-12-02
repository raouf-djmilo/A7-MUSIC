import { cleanArtistName, isFakeArtistChannel } from '../youtubeMusicService';
import type { Track } from '../../store/useAudioStore';
import {
  computeDecayedArtistWeights,
  getDeepTasteGraphSync,
  getRecentlySkippedSet,
} from './tasteLearningEngine';
import type { TasteSnapshotInput, UnifiedTasteVector } from './types';

function addArtistWeight(
  weights: Record<string, number>,
  displayNames: Map<string, string>,
  rawName: string | undefined,
  delta: number
): void {
  if (!rawName || delta <= 0) return;
  const clean = cleanArtistName(rawName).trim();
  if (!clean || clean.length < 2 || /^(artist|unknown)$/i.test(clean) || isFakeArtistChannel(clean)) {
    return;
  }
  const key = clean.toLowerCase();
  weights[key] = (weights[key] || 0) + delta;
  if (!displayNames.has(key)) {
    displayNames.set(key, clean);
  }
}

/**
 * Pure dual-mode Taste Aggregator.
 * Strictly isolates Signed-In Google+YouTube taste from Guest on-device taste,
 * producing one normalized UnifiedTasteVector for Home and Music recommendations.
 */
export function buildUnifiedTasteVector(
  input: TasteSnapshotInput,
  learnedArtistScores: Record<string, number> = {}
): UnifiedTasteVector {
  const scopeKey = input.uid ? input.uid : 'guest';
  const mode = input.uid ? 'google_youtube' : 'guest';

  const artistWeights: Record<string, number> = {};
  const displayNames = new Map<string, string>();
  const deepGraph = getDeepTasteGraphSync(input.uid);
  const excludedVideoIds = new Set<string>([
    ...(input.skippedVideoIds || []),
    ...getRecentlySkippedSet(deepGraph),
  ]);
  const seedVideoSet = new Set<string>();
  const seedQuerySet = new Set<string>();
  const familiarPool: Track[] = [];
  const familiarSeen = new Set<string>();

  const pushFamiliar = (tr?: Track | null) => {
    if (!tr?.videoId || excludedVideoIds.has(tr.videoId) || familiarSeen.has(tr.videoId)) return;
    familiarSeen.add(tr.videoId);
    familiarPool.push(tr);
  };

  if (input.activeTrack?.videoId) {
    seedVideoSet.add(input.activeTrack.videoId);
    addArtistWeight(artistWeights, displayNames, input.activeTrack.artist, 3.0);
  }

  // 1. In-app listening history & likes (applies cleanly within active scope only)
  const history = input.history || [];
  history.slice(0, 20).forEach((tr, idx) => {
    if (tr?.videoId) seedVideoSet.add(tr.videoId);
    addArtistWeight(artistWeights, displayNames, tr?.artist, idx < 6 ? 2.4 : 1.3);
  });

  const likedTracks = input.likedTracks || [];
  likedTracks.slice(0, 35).forEach((tr, idx) => {
    if (tr?.videoId) seedVideoSet.add(tr.videoId);
    if (idx < 8) pushFamiliar(tr);
    addArtistWeight(artistWeights, displayNames, tr?.artist, idx < 10 ? 3.2 : 2.0);
  });

  (input.likedTrackIds || []).slice(0, 10).forEach((vid) => {
    if (vid) seedVideoSet.add(vid);
  });

  (input.followedArtists || []).slice(0, 20).forEach((art) => {
    addArtistWeight(artistWeights, displayNames, art?.name, 3.0);
  });

  // 2. Scoped on-device learned telemetry + Deep time-decayed behavior graph
  Object.entries(learnedArtistScores || {}).forEach(([artistName, score]) => {
    if (score > 0) {
      addArtistWeight(artistWeights, displayNames, artistName, Math.min(6, score * 0.4));
    }
  });
  Object.entries(computeDecayedArtistWeights(deepGraph)).forEach(([artistKey, decayed]) => {
    const label = deepGraph.artists[artistKey]?.displayName || artistKey;
    addArtistWeight(artistWeights, displayNames, label, Math.min(9, decayed * 0.65));
  });

  // Recent searches add explicit discovery intent without overriding core taste
  const recentQueries = (deepGraph.recentSearches || [])
    .slice(0, 6)
    .map((s) => s.query)
    .filter(Boolean);
  recentQueries.slice(0, 3).forEach((q) => seedQuerySet.add(q));

  // 3. Google+YouTube Account Signals (ONLY when signed in with Google)
  if (mode === 'google_youtube' && input.youtubeTaste) {
    const yt = input.youtubeTaste;

    Object.entries(yt.artistWeights || {}).forEach(([artistName, w]) => {
      addArtistWeight(artistWeights, displayNames, artistName, w * 1.4);
    });

    yt.subscribedArtists.slice(0, 20).forEach((sub) => {
      addArtistWeight(artistWeights, displayNames, sub.name, 3.2);
    });

    yt.likedMusicTracks.slice(0, 40).forEach((tr, idx) => {
      if (tr?.videoId) seedVideoSet.add(tr.videoId);
      if (idx < 14) pushFamiliar(tr);
      addArtistWeight(artistWeights, displayNames, tr.artist, idx < 12 ? 3.8 : 2.2);
    });

    yt.playlists.slice(0, 4).forEach((pl) => {
      pl.tracks.slice(0, 12).forEach((tr, idx) => {
        if (tr?.videoId && idx < 4) seedVideoSet.add(tr.videoId);
        if (idx < 3) pushFamiliar(tr);
        addArtistWeight(artistWeights, displayNames, tr.artist, 1.4);
      });
    });

    (yt.seedQueries || []).slice(0, 8).forEach((q) => {
      if (q) seedQuerySet.add(q);
    });
  }

  const topArtists = Object.entries(artistWeights)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 18)
    .map(([k]) => displayNames.get(k) || k);

  const topCoreSet = new Set(topArtists.slice(0, 5).map((a) => a.toLowerCase()));
  const horizonArtists = Object.values(deepGraph.adjacentGraph || {})
    .filter((edge) => edge?.displayName && !topCoreSet.has(edge.displayName.toLowerCase()))
    .sort((a, b) => b.weight - a.weight)
    .slice(0, 12)
    .map((edge) => edge.displayName);

  topArtists.slice(0, 6).forEach((artist) => {
    seedQuerySet.add(`${artist} official music`);
    seedQuerySet.add(`${artist} radio mix`);
  });

  const seedVideoIds = Array.from(seedVideoSet).filter((v) => !excludedVideoIds.has(v));
  const confidence =
    topArtists.length >= 3 || seedVideoIds.length >= 4
      ? 'high'
      : topArtists.length >= 1 || seedVideoIds.length >= 1
        ? 'medium'
        : 'cold_start';

  return {
    mode,
    scopeKey,
    confidence,
    artistWeights,
    topArtists,
    horizonArtists,
    recentQueries,
    horizonCursor: deepGraph.horizonCursor || 0,
    seedVideoIds,
    seedQueries: Array.from(seedQuerySet),
    familiarPool,
    excludedVideoIds,
    updatedAt: Date.now(),
  };
}

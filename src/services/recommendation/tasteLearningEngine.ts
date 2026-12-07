import AsyncStorage from '@react-native-async-storage/async-storage';
import { getNativeMediaEngine } from '../../../modules/a7-media-engine/src';
import type { Track } from '../../store/useAudioStore';
import { cleanArtistName, isFakeArtistChannel } from '../youtubeMusicService';
import type {
  AdjacentArtistEdge,
  DeepTasteGraph,
  DiscoverySignalEvent,
  LearnedArtistNode,
} from './types';

const DEEP_TASTE_KEY_PREFIX = '@a7_deep_taste_graph_v1_';
const DECAY_LAMBDA_PER_DAY = 0.045; // Smooth ~15-day half-life
const SKIP_COOLDOWN_MS = 24 * 60 * 60 * 1000; // 24h exclusion after explicit skip
const MAX_STORED_ARTISTS = 80;
const MAX_ADJACENT_EDGES = 60;
const MAX_SKIPPED_ENTRIES = 120;

const memoryGraphCache = new Map<string, DeepTasteGraph>();
const persistTimers = new Map<string, ReturnType<typeof setTimeout>>();

function createEmptyGraph(scopeKey: string): DeepTasteGraph {
  return {
    scopeKey,
    artists: {},
    adjacentGraph: {},
    skippedTracks: {},
    recentSearches: [],
    horizonCursor: 0,
    totalInteractions: 0,
    updatedAt: Date.now(),
  };
}

export function resolveScopeKey(uid?: string | null): string {
  return uid && uid.trim() ? uid.trim() : 'guest';
}

export function getDeepTasteGraphSync(uid?: string | null): DeepTasteGraph {
  const scopeKey = resolveScopeKey(uid);
  const existing = memoryGraphCache.get(scopeKey);
  if (existing) return existing;
  const fresh = createEmptyGraph(scopeKey);
  memoryGraphCache.set(scopeKey, fresh);
  return fresh;
}

function parseNormalizedGraph(scopeKey: string, raw: string | null): DeepTasteGraph | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as DeepTasteGraph;
    if (parsed && typeof parsed === 'object' && parsed.artists) {
      return {
        scopeKey,
        artists: parsed.artists || {},
        adjacentGraph: parsed.adjacentGraph || {},
        skippedTracks: parsed.skippedTracks || {},
        recentSearches: Array.isArray(parsed.recentSearches) ? parsed.recentSearches : [],
        horizonCursor: Number(parsed.horizonCursor) || 0,
        totalInteractions: Number(parsed.totalInteractions) || 0,
        updatedAt: Number(parsed.updatedAt) || Date.now(),
      };
    }
  } catch {
    // Non-fatal parse error
  }
  return null;
}

async function persistGraphPayload(scopeKey: string, graph: DeepTasteGraph): Promise<void> {
  const json = JSON.stringify(graph);
  const rust = getNativeMediaEngine();
  if (rust?.saveTasteGraph) {
    try {
      const ok = await rust.saveTasteGraph(scopeKey, json, graph.updatedAt || Date.now());
      if (ok) return;
    } catch {
      // Fallback to AsyncStorage below
    }
  }
  await AsyncStorage.setItem(`${DEEP_TASTE_KEY_PREFIX}${scopeKey}`, json).catch(() => {});
}

export async function loadDeepTasteGraph(uid?: string | null): Promise<DeepTasteGraph> {
  const scopeKey = resolveScopeKey(uid);
  const cached = memoryGraphCache.get(scopeKey);
  if (cached && cached.totalInteractions > 0) {
    return cached;
  }

  const rust = getNativeMediaEngine();
  if (rust?.getTasteGraph) {
    try {
      const rawSql = await rust.getTasteGraph(scopeKey);
      const fromSql = parseNormalizedGraph(scopeKey, rawSql);
      if (fromSql) {
        memoryGraphCache.set(scopeKey, fromSql);
        return fromSql;
      }
    } catch {
      // Fall through to legacy migration read
    }
  }

  try {
    const legacyKey = `${DEEP_TASTE_KEY_PREFIX}${scopeKey}`;
    const raw = await AsyncStorage.getItem(legacyKey);
    const normalized = parseNormalizedGraph(scopeKey, raw);
    if (normalized) {
      memoryGraphCache.set(scopeKey, normalized);
      if (rust?.saveTasteGraph) {
        rust
          .saveTasteGraph(scopeKey, JSON.stringify(normalized), normalized.updatedAt)
          .then((saved) => {
            if (saved) {
              AsyncStorage.removeItem(legacyKey).catch(() => {});
            }
          })
          .catch(() => {});
      }
      return normalized;
    }
  } catch {
    // Non-fatal storage read failure
  }

  const fallback = cached || createEmptyGraph(scopeKey);
  memoryGraphCache.set(scopeKey, fallback);
  return fallback;
}

function schedulePersistGraph(scopeKey: string): void {
  const existingTimer = persistTimers.get(scopeKey);
  if (existingTimer) clearTimeout(existingTimer);

  const timer = setTimeout(() => {
    persistTimers.delete(scopeKey);
    const graph = memoryGraphCache.get(scopeKey);
    if (!graph) return;
    trimGraphInPlace(graph);
    persistGraphPayload(scopeKey, graph).catch(() => {});
  }, 350);

  persistTimers.set(scopeKey, timer);
}

function trimGraphInPlace(graph: DeepTasteGraph): void {
  const artistEntries = Object.entries(graph.artists);
  if (artistEntries.length > MAX_STORED_ARTISTS) {
    artistEntries.sort((a, b) => b[1].score - a[1].score);
    graph.artists = Object.fromEntries(artistEntries.slice(0, MAX_STORED_ARTISTS));
  }

  const adjEntries = Object.entries(graph.adjacentGraph);
  if (adjEntries.length > MAX_ADJACENT_EDGES) {
    adjEntries.sort((a, b) => b[1].weight - a[1].weight);
    graph.adjacentGraph = Object.fromEntries(adjEntries.slice(0, MAX_ADJACENT_EDGES));
  }

  const now = Date.now();
  const skipEntries = Object.entries(graph.skippedTracks).filter(
    ([, ts]) => now - ts < SKIP_COOLDOWN_MS
  );
  if (skipEntries.length > MAX_SKIPPED_ENTRIES) {
    skipEntries.sort((a, b) => b[1] - a[1]);
  }
  graph.skippedTracks = Object.fromEntries(skipEntries.slice(0, MAX_SKIPPED_ENTRIES));
}

function splitArtistCredits(rawArtist?: string | null): string[] {
  if (!rawArtist) return [];
  const cleanedPrimary = cleanArtistName(rawArtist).trim();
  const pieces = cleanedPrimary
    .split(/\s*(?:,|&|\bfeat\.?\b|\bft\.?\b|\bx\b|\/)\s*/i)
    .map((p) => cleanArtistName(p).trim())
    .filter((p) => p.length >= 2 && !/^(artist|unknown|various)$/i.test(p) && !isFakeArtistChannel(p));

  return Array.from(new Set(pieces));
}

function bumpArtistNode(
  graph: DeepTasteGraph,
  rawName: string,
  scoreDelta: number,
  signal: DiscoverySignalEvent
): void {
  const clean = cleanArtistName(rawName).trim();
  if (!clean || clean.length < 2 || /^(artist|unknown)$/i.test(clean) || isFakeArtistChannel(clean)) {
    return;
  }
  const key = clean.toLowerCase();
  const prev: LearnedArtistNode = graph.artists[key] || {
    displayName: clean,
    score: 0,
    plays: 0,
    completions: 0,
    likes: 0,
    skips: 0,
    lastInteractedAt: Date.now(),
  };

  prev.displayName = clean;
  prev.score = Math.max(0, prev.score + scoreDelta);
  prev.lastInteractedAt = Date.now();

  if (signal === 'play') prev.plays += 1;
  else if (signal === 'complete') prev.completions += 1;
  else if (signal === 'like') prev.likes += 1;
  else if (signal === 'skip') prev.skips += 1;

  graph.artists[key] = prev;
}

/**
 * Feeds live user behavioral signals into the self-learning taste graph.
 * Also dynamically extracts collaborators into adjacentGraph for continuous discovery.
 */
export async function learnFromSignal(
  uid: string | null | undefined,
  payload: {
    track?: Partial<Track> | null;
    artistName?: string;
    searchQuery?: string;
  },
  signal: DiscoverySignalEvent
): Promise<void> {
  const scopeKey = resolveScopeKey(uid);
  const graph = await loadDeepTasteGraph(scopeKey);
  const now = Date.now();

  if (payload.searchQuery && payload.searchQuery.trim().length >= 2) {
    const q = payload.searchQuery.trim();
    const deduped = graph.recentSearches.filter(
      (item) => item.query.toLowerCase() !== q.toLowerCase()
    );
    graph.recentSearches = [{ query: q, ts: now }, ...deduped].slice(0, 12);
  }

  const rawArtist = payload.artistName || payload.track?.artist || '';
  const credits = splitArtistCredits(rawArtist);
  const videoId = payload.track?.videoId;

  const weightBySignal: Record<DiscoverySignalEvent, number> = {
    play: 2.5,
    complete: 6.0,
    like: 9.0,
    unlike: -4.0,
    skip: -3.5,
    artist_visit: 4.5,
    album_open: 4.0,
    search: 3.5,
  };

  const delta = weightBySignal[signal] ?? 0;
  credits.forEach((artist, idx) => {
    // Primary artist gets full weight; featured collaborators build the adjacent expansion graph
    if (idx === 0) {
      bumpArtistNode(graph, artist, delta, signal);
    } else if (delta > 0) {
      const adjKey = artist.toLowerCase();
      const prevEdge: AdjacentArtistEdge = graph.adjacentGraph[adjKey] || {
        displayName: artist,
        discoveredFrom: credits[0] || 'mix',
        weight: 0,
        discoveredAt: now,
      };
      prevEdge.weight = Math.min(20, prevEdge.weight + delta * 0.75);
      prevEdge.discoveredAt = now;
      graph.adjacentGraph[adjKey] = prevEdge;
    }
  });

  if (videoId) {
    if (signal === 'skip') {
      graph.skippedTracks[videoId] = now;
    } else if (signal === 'play' || signal === 'like' || signal === 'complete') {
      delete graph.skippedTracks[videoId];
    }
  }

  graph.totalInteractions += 1;
  graph.updatedAt = now;
  schedulePersistGraph(scopeKey);
}

/**
 * Discovers & reinforces new adjacent artists directly from real Up-Next / Radio streams.
 * Guarantees recommendations evolve naturally beyond the user's initial seed artists.
 */
export async function learnAdjacentArtists(
  uid: string | null | undefined,
  seedArtists: string[],
  discoveredTracks: Track[]
): Promise<void> {
  if (!discoveredTracks.length) return;
  const scopeKey = resolveScopeKey(uid);
  const graph = await loadDeepTasteGraph(scopeKey);
  const coreKeys = new Set(seedArtists.map((s) => cleanArtistName(s).toLowerCase()));
  const now = Date.now();
  let addedAny = false;

  for (const track of discoveredTracks) {
    const credits = splitArtistCredits(track?.artist);
    for (const candidate of credits) {
      const k = candidate.toLowerCase();
      if (coreKeys.has(k)) continue;

      const prev = graph.adjacentGraph[k];
      graph.adjacentGraph[k] = {
        displayName: candidate,
        discoveredFrom: seedArtists[0] || 'radio',
        weight: Math.min(18, (prev?.weight || 0) + 1.2),
        discoveredAt: now,
      };
      addedAny = true;
    }
  }

  if (addedAny) {
    graph.updatedAt = now;
    schedulePersistGraph(scopeKey);
  }
}

export async function incrementHorizonCursor(uid?: string | null): Promise<number> {
  const scopeKey = resolveScopeKey(uid);
  const graph = await loadDeepTasteGraph(scopeKey);
  graph.horizonCursor = (graph.horizonCursor + 1) % 1000;
  schedulePersistGraph(scopeKey);
  return graph.horizonCursor;
}

export async function clearDeepTasteGraph(uid?: string | null): Promise<void> {
  const scopeKey = resolveScopeKey(uid);
  const timer = persistTimers.get(scopeKey);
  if (timer) {
    clearTimeout(timer);
    persistTimers.delete(scopeKey);
  }
  memoryGraphCache.delete(scopeKey);
  const rust = getNativeMediaEngine();
  if (rust?.saveTasteGraph) {
    await rust
      .saveTasteGraph(scopeKey, JSON.stringify(createEmptyGraph(scopeKey)), Date.now())
      .catch(() => false);
  }
  await AsyncStorage.removeItem(`${DEEP_TASTE_KEY_PREFIX}${scopeKey}`).catch(() => {});
}

export function computeDecayedArtistWeights(graph: DeepTasteGraph): Record<string, number> {
  const out: Record<string, number> = {};
  const now = Date.now();

  for (const [key, node] of Object.entries(graph.artists || {})) {
    const daysElapsed = Math.max(0, (now - (node.lastInteractedAt || now)) / (1000 * 60 * 60 * 24));
    const decay = Math.exp(-DECAY_LAMBDA_PER_DAY * daysElapsed);
    const effective = node.score * decay;
    if (effective > 0.1) {
      out[key] = effective;
    }
  }
  return out;
}

export function getRecentlySkippedSet(graph: DeepTasteGraph): Set<string> {
  const now = Date.now();
  const out = new Set<string>();
  for (const [vid, ts] of Object.entries(graph.skippedTracks || {})) {
    if (now - ts < SKIP_COOLDOWN_MS) {
      out.add(vid);
    }
  }
  return out;
}

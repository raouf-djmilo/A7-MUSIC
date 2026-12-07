import AsyncStorage from '@react-native-async-storage/async-storage';
import type { RemoteExtractorRulesConfig } from '../types/universalDownload.types';

const REMOTE_RULES_STORAGE_KEY = '@a7flow_universal_extractor_rules_v1';
const REMOTE_RULES_URL =
  'https://raouf-djmilo.github.io/A7-MUSIC/ota/extractor-rules.json';
const REFRESH_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours

export const DEFAULT_EXTRACTOR_RULES: RemoteExtractorRulesConfig = {
  version: 1,
  userAgents: {
    mobileSafari:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1',
    desktopChrome:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  },
  tikwmEndpoints: ['https://www.tikwm.com/api/'],
  fxTwitterHosts: ['https://api.fxtwitter.com'],
  vxTwitterHosts: ['https://api.vxtwitter.com'],
  odesliEndpoint: 'https://api.song.link/v1-alpha.1/links',
  // Dead public Piped/Invidious/Cobalt hosts removed to eliminate 10s stalls & 403s.
  // Can still be populated dynamically via remote extractor-rules.json when self-hosted nodes exist.
  pipedInstances: [],
  invidiousInstances: [],
  cloudResolverInstances: [],
};

let cachedRules: RemoteExtractorRulesConfig = DEFAULT_EXTRACTOR_RULES;
let lastRefreshAt = 0;
let initialized = false;

function mergeRules(raw?: Partial<RemoteExtractorRulesConfig> | null): RemoteExtractorRulesConfig {
  if (!raw || typeof raw !== 'object') return DEFAULT_EXTRACTOR_RULES;
  return {
    version: typeof raw.version === 'number' ? raw.version : DEFAULT_EXTRACTOR_RULES.version,
    updatedAt: raw.updatedAt,
    userAgents: {
      mobileSafari: raw.userAgents?.mobileSafari || DEFAULT_EXTRACTOR_RULES.userAgents?.mobileSafari,
      desktopChrome: raw.userAgents?.desktopChrome || DEFAULT_EXTRACTOR_RULES.userAgents?.desktopChrome,
    },
    tikwmEndpoints:
      Array.isArray(raw.tikwmEndpoints) && raw.tikwmEndpoints.length > 0
        ? raw.tikwmEndpoints
        : DEFAULT_EXTRACTOR_RULES.tikwmEndpoints,
    fxTwitterHosts:
      Array.isArray(raw.fxTwitterHosts) && raw.fxTwitterHosts.length > 0
        ? raw.fxTwitterHosts
        : DEFAULT_EXTRACTOR_RULES.fxTwitterHosts,
    vxTwitterHosts:
      Array.isArray(raw.vxTwitterHosts) && raw.vxTwitterHosts.length > 0
        ? raw.vxTwitterHosts
        : DEFAULT_EXTRACTOR_RULES.vxTwitterHosts,
    odesliEndpoint: raw.odesliEndpoint || DEFAULT_EXTRACTOR_RULES.odesliEndpoint,
    pipedInstances:
      Array.isArray(raw.pipedInstances) && raw.pipedInstances.length > 0
        ? raw.pipedInstances
        : DEFAULT_EXTRACTOR_RULES.pipedInstances,
    invidiousInstances:
      Array.isArray(raw.invidiousInstances) && raw.invidiousInstances.length > 0
        ? raw.invidiousInstances
        : DEFAULT_EXTRACTOR_RULES.invidiousInstances,
    cloudResolverInstances:
      Array.isArray(raw.cloudResolverInstances) && raw.cloudResolverInstances.length > 0
        ? raw.cloudResolverInstances
        : DEFAULT_EXTRACTOR_RULES.cloudResolverInstances,
  };
}

/**
 * Synchronous read of active extractor rules (returns built-in defaults immediately,
 * automatically upgraded whenever remote JSON rules refresh in background).
 */
export function getExtractorRulesSync(): RemoteExtractorRulesConfig {
  if (!initialized) {
    initialized = true;
    hydrateAndRefreshRemoteRules().catch(() => {});
  }
  return cachedRules;
}

export async function hydrateAndRefreshRemoteRules(force = false): Promise<RemoteExtractorRulesConfig> {
  try {
    const rawStored = await AsyncStorage.getItem(REMOTE_RULES_STORAGE_KEY);
    if (rawStored) {
      const parsed = JSON.parse(rawStored);
      if (parsed?.rules) {
        cachedRules = mergeRules(parsed.rules);
        lastRefreshAt = Number(parsed.fetchedAt) || 0;
      }
    }
  } catch {
    // Ignore corrupt cache
  }

  if (!force && Date.now() - lastRefreshAt < REFRESH_TTL_MS) {
    return cachedRules;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3500);
  try {
    const res = await fetch(REMOTE_RULES_URL, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (res.ok) {
      const json = (await res.json()) as Partial<RemoteExtractorRulesConfig>;
      cachedRules = mergeRules(json);
      lastRefreshAt = Date.now();
      await AsyncStorage.setItem(
        REMOTE_RULES_STORAGE_KEY,
        JSON.stringify({ rules: cachedRules, fetchedAt: lastRefreshAt })
      ).catch(() => {});
    }
  } catch {
    // Non-fatal: built-in defaults always stay active
  } finally {
    clearTimeout(timer);
  }

  return cachedRules;
}

import AsyncStorage from '@react-native-async-storage/async-storage';
import type { Track } from '../../store/useAudioStore';
import {
  cleanArtistName,
  fetchRealYouTubeChannel,
  isFakeArtistChannel,
  type ArtistMatch,
} from '../youtubeMusicService';
import {
  fetchArtistStudioAvatarAsync,
  getUniversalArtistAvatar,
  registerDynamicArtistAvatar,
} from '../../utils/artworkHelper';
import type { HomeMixCollection, MixCoverSpec, MixCoverTemplate } from './types';

const PERSISTENT_AVATAR_CACHE_KEY = '@a7_artist_profile_cache_v1';
const AVATAR_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days persistent profile cache

interface CachedArtistPortraitEntry {
  url: string;
  updatedAt: number;
}

const artistPortraitMemory = new Map<string, CachedArtistPortraitEntry>();
const inFlightPortraitLookups = new Map<string, Promise<string | null>>();
const failedPortraitLookups = new Map<string, number>();
const PORTRAIT_MISS_TTL_MS = 15 * 60 * 1000;
let cacheHydrated = false;
let persistTimeout: ReturnType<typeof setTimeout> | null = null;

const TEMPLATE_PALETTES: Record<
  MixCoverTemplate,
  Array<{
    palette: [string, string, string];
    accentBlob: string;
    logoColor: '#0A0C12' | '#FFFFFF';
    inkColor: '#0A0C12' | '#FFFFFF';
  }>
> = {
  editorial_portrait: [
    { palette: ['#5BA098', '#B7CFC3', '#F2D0C2'], accentBlob: '#4B8982', logoColor: '#0A0C12', inkColor: '#FFFFFF' },
    { palette: ['#4F46E5', '#DB2777', '#F59E0B'], accentBlob: '#7C3AED', logoColor: '#FFFFFF', inkColor: '#FFFFFF' },
    { palette: ['#7C3AED', '#EC4899', '#FB923C'], accentBlob: '#9333EA', logoColor: '#FFFFFF', inkColor: '#FFFFFF' },
  ],
  africa_kinetic: [
    { palette: ['#0055D4', '#0041B8', '#002B8A'], accentBlob: '#3B82F6', logoColor: '#FFFFFF', inkColor: '#FFFFFF' },
    { palette: ['#047857', '#065F46', '#064E3B'], accentBlob: '#34D399', logoColor: '#FFFFFF', inkColor: '#FFFFFF' },
    { palette: ['#B91C1C', '#991B1B', '#7F1D1D'], accentBlob: '#F87171', logoColor: '#FFFFFF', inkColor: '#FFFFFF' },
  ],
  silk_wave: [
    { palette: ['#FB7185', '#F43F5E', '#FDA4AF'], accentBlob: '#E11D48', logoColor: '#FFFFFF', inkColor: '#FFFFFF' },
    { palette: ['#818CF8', '#A855F7', '#FBCFE8'], accentBlob: '#6366F1', logoColor: '#FFFFFF', inkColor: '#FFFFFF' },
    { palette: ['#38BDF8', '#818CF8', '#E0E7FF'], accentBlob: '#6366F1', logoColor: '#0A0C12', inkColor: '#FFFFFF' },
  ],
  sunburst_rays: [
    { palette: ['#FFFFFF', '#FDF2F8', '#FCE7F3'], accentBlob: '#E879F9', logoColor: '#0A0C12', inkColor: '#0A0C12' },
    { palette: ['#FFFFFF', '#F0FDF4', '#DCFCE7'], accentBlob: '#34D399', logoColor: '#0A0C12', inkColor: '#0A0C12' },
    { palette: ['#FFFFFF', '#FFF7ED', '#FFEDD5'], accentBlob: '#FB923C', logoColor: '#0A0C12', inkColor: '#0A0C12' },
  ],
  sticky_note_pop: [
    { palette: ['#E29ED4', '#DC8ECA', '#D07EC0'], accentBlob: '#8AC4FA', logoColor: '#0A0C12', inkColor: '#0A0C12' },
    { palette: ['#A5B4FC', '#93C5FD', '#C4B5FD'], accentBlob: '#FDE047', logoColor: '#0A0C12', inkColor: '#0A0C12' },
    { palette: ['#FDBA74', '#FCA5A5', '#F9A8D4'], accentBlob: '#FEF08A', logoColor: '#0A0C12', inkColor: '#0A0C12' },
  ],
  minimal_orbit: [
    { palette: ['#FAFAFC', '#F4F4F6', '#ECECEF'], accentBlob: '#FACC15', logoColor: '#0A0C12', inkColor: '#0A0C12' },
    { palette: ['#F8FAFC', '#F1F5F9', '#E2E8F0'], accentBlob: '#FB7185', logoColor: '#0A0C12', inkColor: '#0A0C12' },
  ],
  bauhaus_numeral: [
    { palette: ['#67E8F9', '#818CF8', '#FB923C'], accentBlob: '#4F46E5', logoColor: '#FFFFFF', inkColor: '#FFFFFF' },
    { palette: ['#C084FC', '#F472B6', '#FBBF24'], accentBlob: '#7E22CE', logoColor: '#FFFFFF', inkColor: '#FFFFFF' },
  ],
  daylist_aurora: [
    { palette: ['#93A8FA', '#D8B4FE', '#FB923C'], accentBlob: '#F97316', logoColor: '#0A0C12', inkColor: '#FFFFFF' },
    { palette: ['#A5F3FC', '#C4B5FD', '#FDA4AF'], accentBlob: '#EC4899', logoColor: '#0A0C12', inkColor: '#FFFFFF' },
  ],
  apple_radio_station: [
    { palette: ['#F8F8FA', '#F2F2F7', '#E8E8EE'], accentBlob: '#FA233B', logoColor: '#0A0C12', inkColor: '#0A0C12' },
    { palette: ['#F8FAFC', '#F1F5F9', '#E2E8F0'], accentBlob: '#0A84FF', logoColor: '#0A0C12', inkColor: '#0A0C12' },
    { palette: ['#FFF9FC', '#FDF2F8', '#FCE7F3'], accentBlob: '#E11D89', logoColor: '#0A0C12', inkColor: '#0A0C12' },
  ],
  apple_rap_brutalist: [
    { palette: ['#EFEFEF', '#E7E8EC', '#DCDFE5'], accentBlob: '#E6F527', logoColor: '#0A0C12', inkColor: '#0A0C12' },
    { palette: ['#F3F4F6', '#E5E7EB', '#D1D5DB'], accentBlob: '#38BDF8', logoColor: '#0A0C12', inkColor: '#0A0C12' },
    { palette: ['#F4F3EF', '#E7E5DE', '#DCD9CF'], accentBlob: '#FB7185', logoColor: '#0A0C12', inkColor: '#0A0C12' },
  ],
  apple_genre_minimal: [
    { palette: ['#7F1D1D', '#E11D48', '#BE123C'], accentBlob: '#FB7185', logoColor: '#FFFFFF', inkColor: '#FFFFFF' },
    { palette: ['#1E3A8A', '#2563EB', '#7C3AED'], accentBlob: '#60A5FA', logoColor: '#FFFFFF', inkColor: '#FFFFFF' },
    { palette: ['#064E3B', '#059669', '#0D9488'], accentBlob: '#34D399', logoColor: '#FFFFFF', inkColor: '#FFFFFF' },
    { palette: ['#9A3412', '#EA580C', '#DC2626'], accentBlob: '#FDBA74', logoColor: '#FFFFFF', inkColor: '#FFFFFF' },
  ],
  apple_radio_editorial: [
    { palette: ['#090A0F', '#18181B', '#27272A'], accentBlob: '#DC2626', logoColor: '#FFFFFF', inkColor: '#FFFFFF' },
    { palette: ['#1E1B4B', '#4338CA', '#7E22CE'], accentBlob: '#EC4899', logoColor: '#FFFFFF', inkColor: '#FFFFFF' },
    { palette: ['#FBCFE8', '#F9A8D4', '#F472B6'], accentBlob: '#BE185D', logoColor: '#0A0C12', inkColor: '#0A0C12' },
  ],
};

function hashString(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

function scheduleAvatarCacheFlush(): void {
  if (persistTimeout) clearTimeout(persistTimeout);
  persistTimeout = setTimeout(() => {
    persistTimeout = null;
    const entries = Array.from(artistPortraitMemory.entries()).slice(0, 120);
    AsyncStorage.setItem(
      PERSISTENT_AVATAR_CACHE_KEY,
      JSON.stringify(Object.fromEntries(entries))
    ).catch(() => {});
  }, 400);
}

export async function preloadArtistPortraitCache(): Promise<void> {
  if (cacheHydrated) return;
  cacheHydrated = true;
  try {
    const raw = await AsyncStorage.getItem(PERSISTENT_AVATAR_CACHE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, CachedArtistPortraitEntry>;
    const now = Date.now();
    for (const [k, entry] of Object.entries(parsed || {})) {
      if (entry?.url && now - (entry.updatedAt || 0) < AVATAR_CACHE_TTL_MS) {
        artistPortraitMemory.set(k, entry);
        registerDynamicArtistAvatar(k, entry.url);
      }
    }
  } catch {
    // Non-fatal
  }
}

/**
 * Checks if URL is an actual clear Artist Portrait / Channel Avatar or Apple Studio Profile
 * (rejects raw 16:9 YouTube video screenshots with text overlays).
 */
export function isGenuineArtistPortraitUrl(url?: string | null): boolean {
  if (!url || typeof url !== 'string') return false;
  const clean = url.trim().toLowerCase();
  if (!clean.startsWith('http')) return false;
  if (clean.includes('ytimg.com/vi/') || clean.includes('/vi/')) return false;
  return (
    clean.includes('yt3.googleusercontent.com') ||
    clean.includes('yt3.ggpht.com') ||
    clean.includes('lh3.googleusercontent.com') ||
    clean.includes('mzstatic.com') ||
    clean.includes('googleusercontent.com')
  );
}

export function cacheArtistPortrait(artistName: string, url: string): void {
  const clean = cleanArtistName(artistName).trim();
  if (!clean || !isGenuineArtistPortraitUrl(url)) return;
  const highRes = getUniversalArtistAvatar(url, clean);
  if (!highRes) return;
  artistPortraitMemory.set(clean.toLowerCase(), {
    url: highRes,
    updatedAt: Date.now(),
  });
  registerDynamicArtistAvatar(clean, highRes);
  scheduleAvatarCacheFlush();
}

export function getCachedArtistPortraitSync(artistName?: string | null): string | null {
  if (!artistName) return null;
  const clean = cleanArtistName(artistName).trim();
  if (!clean || isFakeArtistChannel(clean)) return null;
  const key = clean.toLowerCase();
  const mem = artistPortraitMemory.get(key);
  if (mem?.url && isGenuineArtistPortraitUrl(mem.url)) {
    return mem.url;
  }
  const helperAvatar = getUniversalArtistAvatar(null, clean);
  if (isGenuineArtistPortraitUrl(helperAvatar)) {
    return helperAvatar;
  }
  return null;
}

/**
 * Resolves & caches a clean Artist Profile Portrait for Made For You editorial covers.
 * Uses free InnerTube channel lookup + persistent AsyncStorage caching (0 API quota units).
 */
export async function resolveArtistPortraitForCoverAsync(
  artistName?: string | null
): Promise<string | null> {
  if (!artistName) return null;
  const clean = cleanArtistName(artistName).trim();
  if (!clean || clean.length < 2 || isFakeArtistChannel(clean) || /^(artist|unknown)$/i.test(clean)) {
    return null;
  }

  await preloadArtistPortraitCache();
  const syncHit = getCachedArtistPortraitSync(clean);
  if (syncHit) return syncHit;

  const key = clean.toLowerCase();
  const failedAt = failedPortraitLookups.get(key);
  if (failedAt && Date.now() - failedAt < PORTRAIT_MISS_TTL_MS) {
    return null;
  }

  const inFlight = inFlightPortraitLookups.get(key);
  if (inFlight) return inFlight;

  const runPromise = (async (): Promise<string | null> => {
    try {
      const ch = await fetchRealYouTubeChannel(clean).catch(() => null);
      if (ch?.avatar && isGenuineArtistPortraitUrl(ch.avatar)) {
        cacheArtistPortrait(clean, ch.avatar);
        return getCachedArtistPortraitSync(clean);
      }

      const studioArt = await fetchArtistStudioAvatarAsync(clean).catch(() => null);
      if (studioArt && isGenuineArtistPortraitUrl(studioArt)) {
        cacheArtistPortrait(clean, studioArt);
        return getCachedArtistPortraitSync(clean);
      }
    } catch {
      // Fall back smoothly to gradient mesh cover
    }
    failedPortraitLookups.set(key, Date.now());
    return null;
  })();

  inFlightPortraitLookups.set(key, runPromise);
  try {
    return await runPromise;
  } finally {
    inFlightPortraitLookups.delete(key);
  }
}

export function seedPortraitCacheFromMatches(
  artists: Array<Partial<ArtistMatch> & { name?: string; avatar?: string }>
): void {
  for (const item of artists) {
    if (item?.name && item?.avatar && isGenuineArtistPortraitUrl(item.avatar)) {
      cacheArtistPortrait(item.name, item.avatar);
    }
  }
}

function resolveLeadArtistForMix(
  mix: HomeMixCollection,
  preferredArtists: string[]
): string | null {
  if (mix.kind === 'artist_radio') {
    const radioArtist = mix.title
      .replace(/\s+(Radio|Spotlight|&\s*Similar)$/i, '')
      .trim();
    if (radioArtist && !isFakeArtistChannel(radioArtist)) return radioArtist;
  }

  // Only count dominant artists from actual tracks inside the mix (prefer track #1)
  for (const tr of mix.tracks || []) {
    const clean = cleanArtistName(tr?.artist || '').trim();
    if (clean && clean.length >= 2 && !isFakeArtistChannel(clean) && !/^(artist|unknown)$/i.test(clean)) {
      return clean;
    }
  }

  return preferredArtists[0] || null;
}

function deriveHeadline(
  mix: HomeMixCollection,
  artistName: string | null,
  template: MixCoverTemplate
): { headlineTop: string; headlineMain: string; categoryTag?: string } {
  if (template === 'apple_radio_station') {
    if (mix.kind === 'artist_radio' && artistName) {
      return { headlineTop: 'RADIO', headlineMain: artistName.slice(0, 11).toUpperCase(), categoryTag: 'radio' };
    }
    if (mix.kind === 'chill') {
      return { headlineTop: 'STATION', headlineMain: 'Chill', categoryTag: 'radio' };
    }
    if (mix.kind === 'genre_station') {
      if (/club/i.test(mix.title)) return { headlineTop: 'LIVE', headlineMain: 'club', categoryTag: 'radio' };
      if (/chill/i.test(mix.title)) return { headlineTop: 'LIVE', headlineMain: 'Chill', categoryTag: 'radio' };
      return { headlineTop: 'A7 LIVE', headlineMain: '1', categoryTag: 'radio' };
    }
    if (mix.kind === 'new_music') {
      return { headlineTop: 'NEW MUSIC', headlineMain: 'LIVE', categoryTag: 'radio' };
    }
    return { headlineTop: 'A7 LIVE', headlineMain: '1', categoryTag: 'radio' };
  }

  if (template === 'apple_rap_brutalist') {
    if (mix.kind === 'artist_radio' && artistName) {
      return { headlineTop: artistName.toUpperCase().slice(0, 9), headlineMain: 'RADIO' };
    }
    if (mix.kind === 'unheard_gems') {
      return { headlineTop: 'UNHEARD', headlineMain: 'GEMS' };
    }
    if (mix.kind === 'discovery') {
      return { headlineTop: 'NEW', headlineMain: 'WAVE' };
    }
    if (mix.kind === 'replay') {
      return { headlineTop: 'REPLAY', headlineMain: 'HITS' };
    }
    return { headlineTop: 'FRESH', headlineMain: 'SOUNDS' };
  }

  if (template === 'apple_genre_minimal') {
    if (mix.kind === 'genre_station') {
      return { headlineTop: 'Station', headlineMain: mix.title.replace(/\s+(Mix|Radio)$/i, '') };
    }
    if (mix.kind === 'unheard_gems') {
      return { headlineTop: 'Discovery', headlineMain: 'Unheard Gems' };
    }
    if (mix.kind === 'new_music') {
      return { headlineTop: 'Fresh', headlineMain: 'New Drops' };
    }
    if (mix.kind === 'chill') {
      return { headlineTop: 'Mood', headlineMain: mix.title };
    }
    return { headlineTop: 'Station', headlineMain: mix.title };
  }

  if (template === 'apple_radio_editorial') {
    if (mix.kind === 'artist_radio' && artistName) {
      return {
        headlineTop: artistName.toUpperCase().slice(0, 12),
        headlineMain: 'RADIO SHOW',
      };
    }
    if (mix.kind === 'unheard_gems') {
      return { headlineTop: 'UNHEARD', headlineMain: 'GEMS RADIO' };
    }
    if (mix.kind === 'discovery') {
      return { headlineTop: 'DISCOVERY', headlineMain: 'HORIZON' };
    }
    return { headlineTop: mix.title.toUpperCase().slice(0, 12), headlineMain: 'RADIO' };
  }

  if (template === 'editorial_portrait' || template === 'africa_kinetic') {
    if (mix.kind === 'artist_radio' && artistName) {
      return {
        headlineTop: artistName.toUpperCase().slice(0, 14),
        headlineMain: template === 'africa_kinetic' ? 'RISING' : 'RADIO',
      };
    }
    if (mix.kind === 'replay') {
      return { headlineTop: 'REPLAY', headlineMain: 'NOW' };
    }
    if (mix.kind === 'supermix') {
      return { headlineTop: 'SUPERMIX', headlineMain: 'FOR YOU' };
    }
    if (mix.kind === 'new_music') {
      return { headlineTop: 'NEW MUSIC', headlineMain: 'NOW' };
    }
    if (mix.kind === 'unheard_gems') {
      return { headlineTop: 'UNHEARD', headlineMain: 'GEMS' };
    }
    return { headlineTop: 'DISCOVERY', headlineMain: 'NOW' };
  }

  if (template === 'silk_wave') {
    if (mix.kind === 'replay') return { headlineTop: 'Favorites', headlineMain: 'Mix' };
    if (mix.kind === 'discovery' || mix.kind === 'unheard_gems') {
      return { headlineTop: 'Discovery', headlineMain: 'Mix' };
    }
    if (mix.kind === 'new_music') return { headlineTop: 'New Music', headlineMain: 'Mix' };
    if (mix.kind === 'chill') return { headlineTop: 'Chill Wave', headlineMain: 'Mix' };
    return { headlineTop: 'My Super', headlineMain: 'Mix' };
  }

  if (template === 'sunburst_rays') {
    if (mix.kind === 'replay') return { headlineTop: '', headlineMain: 'Replay Vibes' };
    if (mix.kind === 'chill') return { headlineTop: '', headlineMain: mix.title };
    if (mix.kind === 'unheard_gems') return { headlineTop: '', headlineMain: 'Unheard Gems' };
    if (mix.kind === 'discovery') return { headlineTop: '', headlineMain: 'Discovery' };
    return { headlineTop: '', headlineMain: 'Supermix' };
  }

  if (template === 'sticky_note_pop') {
    if (mix.kind === 'discovery') return { headlineTop: 'DAILY', headlineMain: 'DISCOVER' };
    if (mix.kind === 'unheard_gems') return { headlineTop: 'FRESH', headlineMain: 'UNHEARD' };
    if (mix.kind === 'chill') return { headlineTop: 'MOOD', headlineMain: 'SESSION' };
    return { headlineTop: 'CURATED', headlineMain: mix.title.toUpperCase().slice(0, 12) };
  }

  if (template === 'minimal_orbit') {
    return { headlineTop: 'A7 STUDIO', headlineMain: mix.title };
  }

  if (template === 'bauhaus_numeral') {
    if (mix.kind === 'replay') return { headlineTop: 'REPLAY', headlineMain: 'ESSENTIALS' };
    if (mix.kind === 'new_music') return { headlineTop: 'NEW DROPS', headlineMain: 'FOR YOU' };
    if (mix.kind === 'supermix') return { headlineTop: 'MY SUPER', headlineMain: 'MIX' };
    return { headlineTop: mix.title.toUpperCase().slice(0, 12), headlineMain: 'FOR YOU' };
  }

  if (mix.kind === 'discovery' || mix.kind === 'unheard_gems') {
    return { headlineTop: '', headlineMain: 'discovery' };
  }
  if (mix.kind === 'chill') return { headlineTop: '', headlineMain: 'horizon' };
  if (mix.kind === 'new_music') return { headlineTop: '', headlineMain: 'new music' };
  return { headlineTop: '', headlineMain: 'supermix' };
}

/**
 * Generates 12 distinct Apple-Music-grade MixCoverSpecs with zero duplicate
 * templates within a single Made For You carousel and strict track-to-cover
 * identity matching.
 */
export function buildMixCoverSpec(params: {
  mix: HomeMixCollection;
  mixIndex: number;
  preferredArtists?: string[];
  resolvedPortraitsByArtist?: Record<string, string | null>;
  usedTemplates?: Set<MixCoverTemplate>;
}): MixCoverSpec {
  const {
    mix,
    mixIndex,
    preferredArtists = [],
    resolvedPortraitsByArtist = {},
    usedTemplates,
  } = params;

  const leadArtist = resolveLeadArtistForMix(mix, preferredArtists);
  const portraitUri =
    (leadArtist && resolvedPortraitsByArtist[leadArtist.toLowerCase()]) ||
    getCachedArtistPortraitSync(leadArtist) ||
    null;

  const seedHash = hashString(`${mix.id}::${mix.title}::${leadArtist || ''}::${mixIndex}`);

  const portraitTemplates: MixCoverTemplate[] = [
    'editorial_portrait',
    'apple_radio_editorial',
    'africa_kinetic',
    'apple_rap_brutalist',
  ];
  const graphicTemplates: MixCoverTemplate[] = [
    'silk_wave',
    'apple_radio_station',
    'apple_genre_minimal',
    'bauhaus_numeral',
    'daylist_aurora',
    'sunburst_rays',
    'sticky_note_pop',
    'minimal_orbit',
  ];

  // Kind-specific candidate priorities ensure visual aesthetic & metadata always harmonize
  let candidates: MixCoverTemplate[];
  if (mix.kind === 'supermix') {
    candidates = ['silk_wave', 'bauhaus_numeral', 'daylist_aurora', 'sunburst_rays'];
  } else if (mix.kind === 'discovery') {
    candidates = ['sticky_note_pop', 'daylist_aurora', 'minimal_orbit', 'sunburst_rays'];
  } else if (mix.kind === 'new_music') {
    candidates = ['silk_wave', 'apple_genre_minimal', 'apple_radio_station', 'sunburst_rays'];
  } else if (mix.kind === 'replay') {
    candidates = portraitUri
      ? ['bauhaus_numeral', 'editorial_portrait', 'sunburst_rays', 'apple_genre_minimal']
      : ['bauhaus_numeral', 'sunburst_rays', 'sticky_note_pop', 'minimal_orbit'];
  } else if (mix.kind === 'artist_radio') {
    candidates = portraitUri
      ? portraitTemplates
      : ['apple_radio_editorial', 'apple_rap_brutalist', 'minimal_orbit', 'bauhaus_numeral'];
  } else if (mix.kind === 'unheard_gems') {
    candidates = portraitUri
      ? ['apple_radio_editorial', 'apple_rap_brutalist', 'africa_kinetic', 'editorial_portrait']
      : ['apple_rap_brutalist', 'apple_genre_minimal', 'sticky_note_pop', 'sunburst_rays'];
  } else if (mix.kind === 'genre_station') {
    candidates = ['apple_radio_station', 'apple_genre_minimal', 'minimal_orbit', 'apple_radio_editorial'];
  } else {
    candidates = ['daylist_aurora', 'apple_genre_minimal', 'minimal_orbit', 'sunburst_rays'];
  }

  const allFallbackPool: MixCoverTemplate[] = [
    ...(portraitUri ? portraitTemplates : []),
    ...graphicTemplates,
    'apple_radio_editorial',
    'apple_rap_brutalist',
  ];

  const rotatedCandidates = candidates.map(
    (_, i) => candidates[(i + (seedHash % candidates.length)) % candidates.length]
  );

  let template: MixCoverTemplate | undefined = rotatedCandidates.find(
    (tpl) => !usedTemplates?.has(tpl)
  );
  if (!template) {
    template = allFallbackPool.find((tpl) => !usedTemplates?.has(tpl)) || rotatedCandidates[0];
  }
  usedTemplates?.add(template);

  const paletteChoices = TEMPLATE_PALETTES[template];
  const paletteDef = paletteChoices[(seedHash + mixIndex) % paletteChoices.length];
  const { headlineTop, headlineMain, categoryTag } = deriveHeadline(mix, leadArtist, template);

  const logoPosition =
    template === 'silk_wave' || template === 'daylist_aurora' || template === 'africa_kinetic'
      ? 'top-left'
      : 'top-right';

  const wordmarkVariant =
    template === 'apple_radio_station'
      ? 'a7music'
      : template === 'daylist_aurora'
        ? 'compact'
        : 'music';

  const usesPortrait =
    template === 'editorial_portrait' ||
    template === 'africa_kinetic' ||
    template === 'apple_rap_brutalist' ||
    template === 'apple_radio_editorial';

  const exposesSingleArtist =
    mix.kind === 'artist_radio' || (usesPortrait && Boolean(portraitUri) && mix.kind === 'unheard_gems');

  return {
    template,
    palette: paletteDef.palette,
    accentBlob: paletteDef.accentBlob,
    headlineTop,
    headlineMain,
    categoryTag,
    artistPortraitUri: usesPortrait ? portraitUri : null,
    artistName: exposesSingleArtist ? leadArtist || undefined : undefined,
    logoColor: paletteDef.logoColor,
    inkColor: paletteDef.inkColor,
    logoPosition,
    wordmarkVariant,
  };
}

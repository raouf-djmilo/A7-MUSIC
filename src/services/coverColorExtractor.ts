import AsyncStorage from '@react-native-async-storage/async-storage';
import { getNativeMediaEngine, type RustCoverPalette } from '../../modules/a7-media-engine/src';
import type { MixCoverSpec } from './recommendation/types';
import { extractCoverColorsFromImageUri } from './tinyPngPixelDecoder';

export interface ReactiveCoverPalette {
  key: string;
  dominantHex: string;
  secondaryHex: string;
  accentHex: string;
  cornerTopLeftHex: string;
  cornerTopRightHex: string;
  cornerBottomLeftHex: string;
  cornerBottomRightHex: string;
  isDark: boolean;
  baseBg: string;
  gradientTop: string;
  gradientMid: string;
  gradientBottom: string;
  orbPrimary: string;
  orbSecondary: string;
  orbTertiary: string;
  orbPrimaryHex: string;
  orbSecondaryHex: string;
  orbTertiaryHex: string;
  resolvedArtworkUrl?: string;
}

interface RGB {
  r: number;
  g: number;
  b: number;
}

interface HSL {
  h: number; // 0..360
  s: number; // 0..100
  l: number; // 0..100
}

interface ExtractedRawColors {
  dominant: RGB;
  secondary: RGB;
  accent: RGB;
  topLeft?: RGB;
  topRight?: RGB;
  bottomLeft?: RGB;
  bottomRight?: RGB;
  resolvedArtworkUrl?: string;
}

export interface PaletteExtractHints {
  videoId?: string | null;
  title?: string | null;
  artist?: string | null;
}

const PALETTE_STORAGE_PREFIX = '@a7_cover_rgb_v4_';
const MAX_LRU_PALETTES = 220;
const rawColorMemoryCache = new Map<string, ExtractedRawColors>();
const inFlightExtractions = new Map<string, Promise<ExtractedRawColors | null>>();
const failedExtractionCache = new Map<string, number>();
const FAILED_TTL_MS = 20 * 1000;

function lruGet(key: string): ExtractedRawColors | undefined {
  const hit = rawColorMemoryCache.get(key);
  if (!hit) return undefined;
  // Refresh LRU recency
  rawColorMemoryCache.delete(key);
  rawColorMemoryCache.set(key, hit);
  return hit;
}

function lruSet(key: string, val: ExtractedRawColors): void {
  if (!key) return;
  if (rawColorMemoryCache.has(key)) {
    rawColorMemoryCache.delete(key);
  } else if (rawColorMemoryCache.size >= MAX_LRU_PALETTES) {
    const oldestKey = rawColorMemoryCache.keys().next().value;
    if (oldestKey) rawColorMemoryCache.delete(oldestKey);
  }
  rawColorMemoryCache.set(key, val);
}

function clampByte(n: number): number {
  return Math.max(0, Math.min(255, Math.round(n)));
}

function rgbToHex({ r, g, b }: RGB): string {
  return (
    '#' +
    clampByte(r).toString(16).padStart(2, '0') +
    clampByte(g).toString(16).padStart(2, '0') +
    clampByte(b).toString(16).padStart(2, '0')
  );
}

export function hexToRgb(hex: string): RGB | null {
  if (!hex || typeof hex !== 'string') return null;
  const clean = hex.trim().replace(/^#/, '');
  if (clean.length === 3) {
    const r = parseInt(clean[0] + clean[0], 16);
    const g = parseInt(clean[1] + clean[1], 16);
    const b = parseInt(clean[2] + clean[2], 16);
    if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return null;
    return { r, g, b };
  }
  if (clean.length >= 6) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return null;
    return { r, g, b };
  }
  return null;
}

function rgbToHsl({ r, g, b }: RGB): HSL {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  let h = 0;
  const l = (max + min) / 2;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));

  if (d !== 0) {
    if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) * 60;
    else if (max === gn) h = ((bn - rn) / d + 2) * 60;
    else h = ((rn - gn) / d + 4) * 60;
  }

  return {
    h: (h + 360) % 360,
    s: Math.max(0, Math.min(100, s * 100)),
    l: Math.max(0, Math.min(100, l * 100)),
  };
}

function hslToRgb(h: number, s: number, l: number): RGB {
  const sn = Math.max(0, Math.min(100, s)) / 100;
  const ln = Math.max(0, Math.min(100, l)) / 100;
  const hn = ((h % 360) + 360) % 360;
  const c = (1 - Math.abs(2 * ln - 1)) * sn;
  const x = c * (1 - Math.abs(((hn / 60) % 2) - 1));
  const m = ln - c / 2;
  let r1 = 0;
  let g1 = 0;
  let b1 = 0;

  if (hn < 60) {
    r1 = c; g1 = x; b1 = 0;
  } else if (hn < 120) {
    r1 = x; g1 = c; b1 = 0;
  } else if (hn < 180) {
    r1 = 0; g1 = c; b1 = x;
  } else if (hn < 240) {
    r1 = 0; g1 = x; b1 = c;
  } else if (hn < 300) {
    r1 = x; g1 = 0; b1 = c;
  } else {
    r1 = c; g1 = 0; b1 = x;
  }

  return {
    r: clampByte((r1 + m) * 255),
    g: clampByte((g1 + m) * 255),
    b: clampByte((b1 + m) * 255),
  };
}

function hslToRgba(h: number, s: number, l: number, alpha: number): string {
  const { r, g, b } = hslToRgb(h, s, l);
  return `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(3)})`;
}

function hueDistance(h1: number, h2: number): number {
  const diff = Math.abs(h1 - h2) % 360;
  return diff > 180 ? 360 - diff : diff;
}

/**
 * Converts swampy olive/khaki hue zones (46°..104°) into rich burnished amber
 * or deep botanical emerald (ported from A7 Flow Web Player) so gradients always
 * stay vivid, crisp, and Apple Music–grade without muddy brown-greens.
 */
function sculptPerceptualHue(rawHue: number): number {
  const h = ((rawHue % 360) + 360) % 360;
  if (h >= 46 && h < 72) {
    return 28 + ((h - 46) / 26) * 14;
  }
  if (h >= 72 && h <= 104) {
    return 118 + ((h - 72) / 32) * 30;
  }
  return h;
}

/**
 * Apple Music / A7 Flow vivid saturation sculpting: preserves crisp chromatic
 * clarity and richness without muddy desaturation or neon eye-fatigue.
 */
function preserveNaturalSat(rawSat: number, minSat: number, maxSat: number): number {
  if (rawSat < 8) return rawSat * 0.85;
  const boosted = rawSat < 34 ? rawSat * 1.08 + 5 : 38 + (rawSat - 34) * 0.72;
  return Math.max(minSat, Math.min(maxSat, boosted));
}

function harmonizeSurfaceTone(rgb: RGB, isDark: boolean, role: 'base' | 'corner' | 'accent'): { hex: string; hsl: HSL } {
  const rawHsl = rgbToHsl(rgb);
  const h = sculptPerceptualHue(rawHsl.h);
  const isWarmAmber = h >= 18 && h <= 45;
  const sat = preserveNaturalSat(
    rawHsl.s,
    isDark ? 24 : 18,
    isDark ? (isWarmAmber ? 62 : 76) : (isWarmAmber ? 44 : 52)
  );

  if (isDark) {
    // Rich, crisp Apple Music studio tones (clear pigment, never muddy gray or flat black)
    const l =
      role === 'base'
        ? Math.min(16, Math.max(9, rawHsl.l * 0.14 + 8))
        : role === 'corner'
          ? Math.min(44, Math.max(24, rawHsl.l * 0.36 + 18))
          : Math.min(62, Math.max(38, rawHsl.l * 0.44 + 26));
    const adjusted = hslToRgb(h, sat, l);
    return { hex: rgbToHex(adjusted), hsl: { h, s: sat, l } };
  }

  // Light Mode: luminous airy Apple Music daylight tint melting cleanly into snow-alabaster
  const l =
    role === 'base'
      ? Math.min(97, Math.max(93, rawHsl.l * 0.08 + 92))
      : role === 'corner'
        ? Math.min(88, Math.max(76, rawHsl.l * 0.18 + 72))
        : Math.min(54, Math.max(36, rawHsl.l * 0.38 + 22));
  const adjusted = hslToRgb(h, sat, l);
  return { hex: rgbToHex(adjusted), hsl: { h, s: sat, l } };
}

export function buildReactivePaletteFromRawColors(
  key: string,
  raw: ExtractedRawColors,
  isDark: boolean
): ReactiveCoverPalette {
  const domHsl = rgbToHsl(raw.dominant);
  const secHsl = rgbToHsl(raw.secondary);
  const accHsl = rgbToHsl(raw.accent);

  const isMonochrome = domHsl.s < 9 && secHsl.s < 9 && accHsl.s < 11;

  if (isMonochrome) {
    // Sleek Apple Music liquid silver-slate atmosphere for B&W / monochrome album art
    const slateHue = 218;
    if (isDark) {
      return {
        key: `${key}::dark`,
        dominantHex: rgbToHex(hslToRgb(slateHue, 14, 34)),
        secondaryHex: rgbToHex(hslToRgb(214, 12, 24)),
        accentHex: rgbToHex(hslToRgb(slateHue, 34, 68)),
        cornerTopLeftHex: rgbToHex(hslToRgb(slateHue, 16, 36)),
        cornerTopRightHex: rgbToHex(hslToRgb(208, 16, 30)),
        cornerBottomLeftHex: rgbToHex(hslToRgb(222, 14, 20)),
        cornerBottomRightHex: rgbToHex(hslToRgb(212, 16, 28)),
        isDark: true,
        baseBg: '#0E1117',
        gradientTop: hslToRgba(slateHue, 15, 34, 1),
        gradientMid: hslToRgba(216, 13, 21, 1),
        gradientBottom: hslToRgba(222, 14, 11, 1),
        orbPrimary: hslToRgba(210, 18, 48, 0.34),
        orbSecondary: hslToRgba(220, 16, 40, 0.28),
        orbTertiary: hslToRgba(205, 18, 36, 0.22),
        orbPrimaryHex: rgbToHex(hslToRgb(210, 18, 48)),
        orbSecondaryHex: rgbToHex(hslToRgb(220, 16, 40)),
        orbTertiaryHex: rgbToHex(hslToRgb(205, 18, 36)),
        resolvedArtworkUrl: raw.resolvedArtworkUrl,
      };
    }

    return {
      key: `${key}::light`,
      dominantHex: rgbToHex(hslToRgb(slateHue, 16, 46)),
      secondaryHex: rgbToHex(hslToRgb(214, 14, 54)),
      accentHex: rgbToHex(hslToRgb(slateHue, 38, 48)),
      cornerTopLeftHex: rgbToHex(hslToRgb(slateHue, 14, 84)),
      cornerTopRightHex: rgbToHex(hslToRgb(210, 14, 88)),
      cornerBottomLeftHex: rgbToHex(hslToRgb(220, 12, 92)),
      cornerBottomRightHex: rgbToHex(hslToRgb(212, 14, 86)),
      isDark: false,
      baseBg: '#F4F6FA',
      gradientTop: hslToRgba(slateHue, 16, 84, 1),
      gradientMid: hslToRgba(216, 12, 92, 1),
      gradientBottom: '#F8FAFC',
      orbPrimary: hslToRgba(210, 18, 76, 0.34),
      orbSecondary: hslToRgba(222, 16, 80, 0.28),
      orbTertiary: hslToRgba(205, 18, 78, 0.24),
      orbPrimaryHex: rgbToHex(hslToRgb(210, 18, 76)),
      orbSecondaryHex: rgbToHex(hslToRgb(222, 16, 80)),
      orbTertiaryHex: rgbToHex(hslToRgb(205, 18, 78)),
      resolvedArtworkUrl: raw.resolvedArtworkUrl,
    };
  }

  const dHue = sculptPerceptualHue(domHsl.h);
  const rawSecHue = sculptPerceptualHue(secHsl.h);
  // Preserve rich contrasting secondary pigment (up to 135° apart) just like A7 Flow Web Player
  const sHue =
    secHsl.s >= 14 && hueDistance(dHue, rawSecHue) >= 20 && hueDistance(dHue, rawSecHue) <= 135
      ? rawSecHue
      : (dHue + 22) % 360;
  const aHue = accHsl.s >= 18 ? sculptPerceptualHue(accHsl.h) : sHue;

  const isWarmAmber = dHue >= 18 && dHue <= 45;
  const domSat = preserveNaturalSat(domHsl.s, isDark ? 32 : 24, isDark ? (isWarmAmber ? 64 : 76) : 48);
  const secSat = preserveNaturalSat(secHsl.s, isDark ? 26 : 20, isDark ? 68 : 42);
  const accSat = preserveNaturalSat(accHsl.s, isDark ? 38 : 30, isDark ? 82 : 62);

  const tlRgb = raw.topLeft || raw.dominant;
  const trRgb = raw.topRight || raw.secondary;
  const blRgb = raw.bottomLeft || raw.secondary;
  const brRgb = raw.bottomRight || raw.accent;

  const tlTone = harmonizeSurfaceTone(tlRgb, isDark, 'corner');
  const trTone = harmonizeSurfaceTone(trRgb, isDark, 'corner');
  const blTone = harmonizeSurfaceTone(blRgb, isDark, 'corner');
  const brTone = harmonizeSurfaceTone(brRgb, isDark, 'corner');

  if (isDark) {
    // Vivid, unmistakable Apple Music / A7 Flow cover-matched dark studio canvas
    const isBrightCover = domHsl.l > 68;
    const baseBg = rgbToHex(hslToRgb(dHue, Math.min(54, domSat * 0.68), 13));
    const domOut = rgbToHex(hslToRgb(dHue, Math.max(46, domSat), Math.min(52, Math.max(34, domHsl.l * 0.42 + 22))));
    const secOut = rgbToHex(hslToRgb(sHue, Math.max(40, secSat), Math.min(44, Math.max(26, secHsl.l * 0.38 + 18))));
    const accOut = harmonizeSurfaceTone(raw.accent, true, 'accent').hex;

    const topLum = isBrightCover
      ? Math.min(40, Math.max(30, domHsl.l * 0.28 + 18))
      : Math.min(46, Math.max(32, domHsl.l * 0.34 + 22));
    const midLum = isBrightCover
      ? Math.min(28, Math.max(19, secHsl.l * 0.22 + 13))
      : Math.min(32, Math.max(21, secHsl.l * 0.26 + 15));

    return {
      key: `${key}::dark`,
      dominantHex: domOut,
      secondaryHex: secOut,
      accentHex: accOut,
      cornerTopLeftHex: tlTone.hex,
      cornerTopRightHex: trTone.hex,
      cornerBottomLeftHex: blTone.hex,
      cornerBottomRightHex: brTone.hex,
      isDark: true,
      baseBg,
      // Vivid cover-matched top -> harmonious secondary mid -> rich chromatic dark bottom
      gradientTop: hslToRgba(dHue, Math.max(44, domSat), topLum, 1),
      gradientMid: hslToRgba(sHue, Math.max(38, Math.min(72, secSat * 0.96)), midLum, 1),
      gradientBottom: hslToRgba(blTone.hsl.h, Math.max(32, Math.min(56, domSat * 0.72)), 13, 1),
      orbPrimary: hslToRgba(tlTone.hsl.h, Math.min(84, Math.max(48, tlTone.hsl.s * 1.12)), Math.min(50, tlTone.hsl.l + 6), 0.52),
      orbSecondary: hslToRgba(trTone.hsl.h, Math.min(82, Math.max(46, trTone.hsl.s * 1.10)), Math.min(48, trTone.hsl.l + 5), 0.48),
      orbTertiary: hslToRgba(brTone.hsl.h, Math.min(82, Math.max(accSat, brTone.hsl.s)), 40, 0.42),
      orbPrimaryHex: tlTone.hex,
      orbSecondaryHex: trTone.hex,
      orbTertiaryHex: brTone.hex,
      resolvedArtworkUrl: raw.resolvedArtworkUrl,
    };
  }

  const baseBg = rgbToHex(hslToRgb(dHue, Math.min(24, domSat * 0.42), 96));
  const domOut = rgbToHex(hslToRgb(dHue, domSat, Math.min(54, Math.max(36, domHsl.l * 0.42 + 18))));
  const secOut = rgbToHex(hslToRgb(sHue, secSat, Math.min(56, Math.max(38, secHsl.l * 0.42 + 20))));
  const accOut = harmonizeSurfaceTone(raw.accent, false, 'accent').hex;

  return {
    key: `${key}::light`,
    dominantHex: domOut,
    secondaryHex: secOut,
    accentHex: accOut,
    cornerTopLeftHex: tlTone.hex,
    cornerTopRightHex: trTone.hex,
    cornerBottomLeftHex: blTone.hex,
    cornerBottomRightHex: brTone.hex,
    isDark: false,
    baseBg,
    gradientTop: hslToRgba(dHue, Math.min(54, domSat * 1.06), Math.min(86, Math.max(76, domHsl.l * 0.16 + 72)), 1),
    gradientMid: hslToRgba(sHue, Math.min(44, secSat * 0.85), 91, 1),
    gradientBottom: hslToRgba(dHue, Math.min(24, domSat * 0.45), 96, 1),
    orbPrimary: hslToRgba(tlTone.hsl.h, Math.min(58, tlTone.hsl.s * 1.1), 76, 0.42),
    orbSecondary: hslToRgba(trTone.hsl.h, Math.min(54, trTone.hsl.s * 1.06), 79, 0.36),
    orbTertiary: hslToRgba(aHue, Math.min(62, accSat), 72, 0.28),
    orbPrimaryHex: tlTone.hex,
    orbSecondaryHex: trTone.hex,
    orbTertiaryHex: brTone.hex,
    resolvedArtworkUrl: raw.resolvedArtworkUrl,
  };
}

export function buildPaletteFromMixCoverSpec(
  spec: MixCoverSpec,
  isDark: boolean,
  key: string
): ReactiveCoverPalette | null {
  const c0 = hexToRgb(spec.palette?.[0] || '');
  const c1 = hexToRgb(spec.accentBlob || spec.palette?.[1] || '');
  const c2 = hexToRgb(spec.palette?.[2] || spec.palette?.[1] || '');
  if (!c0) return null;

  return buildReactivePaletteFromRawColors(
    key,
    {
      dominant: c0,
      secondary: c1 || c2 || c0,
      accent: c2 || c1 || c0,
      topLeft: c0,
      topRight: c1 || c0,
      bottomLeft: c2 || c0,
      bottomRight: c1 || c2 || c0,
    },
    isDark
  );
}

function normalizeSamplingUrl(rawUrl: string): string {
  let clean = rawUrl.trim();
  if (clean.startsWith('//')) clean = `https:${clean}`;
  if (clean.includes('ytimg.com/vi/')) {
    const vid = clean.split('/vi/')[1]?.split('/')[0];
    if (vid && vid.length >= 6) {
      return clean;
    }
  }
  if (clean.includes('googleusercontent.com') || clean.includes('ggpht.com')) {
    if (/=w\d+-h\d+[^?&]*/.test(clean)) {
      return clean.replace(/=w\d+-h\d+[^?&]*/, '=w160-h160-l85-rj');
    }
    if (/=s\d+[^?&]*/.test(clean)) {
      return clean.replace(/=s\d+[^?&]*/, '=s160-l85-rj');
    }
  }
  if (clean.includes('mzstatic.com') && /\d+x\d+bb\.jpg/i.test(clean)) {
    return clean.replace(/\d+x\d+bb\.jpg/i, '160x160bb.jpg');
  }
  return clean;
}

function getCacheKey(url: string): string {
  let h = 2166136261;
  for (let i = 0; i < url.length; i++) {
    h ^= url.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `p3_${(h >>> 0).toString(36)}`;
}

function parseRustPalette(pal: RustCoverPalette): ExtractedRawColors | null {
  const dom = hexToRgb(pal.primaryHex);
  const sec = hexToRgb(pal.secondaryHex);
  const acc = hexToRgb(pal.accentHex);
  if (!dom || !sec || !acc) return null;
  return {
    dominant: dom,
    secondary: sec,
    accent: acc,
    topLeft: hexToRgb(pal.topLeftHex || '') || dom,
    topRight: hexToRgb(pal.topRightHex || '') || sec,
    bottomLeft: hexToRgb(pal.bottomLeftHex || '') || sec,
    bottomRight: hexToRgb(pal.bottomRightHex || '') || acc,
  };
}

export function getExtractedCoverPaletteSync(
  imageUrl?: string | null,
  isDark: boolean = true,
  videoId?: string | null
): ReactiveCoverPalette | null {
  const vid = videoId?.trim();
  if (vid) {
    const vidKey = `vid_${vid}`;
    const byVid = lruGet(vidKey);
    if (byVid) {
      return buildReactivePaletteFromRawColors(vidKey, byVid, isDark);
    }
  }
  if (!imageUrl) return null;
  const trimmed = imageUrl.trim();
  const sampleUrl = normalizeSamplingUrl(trimmed);
  const key = getCacheKey(sampleUrl);
  const raw = lruGet(key) || lruGet(getCacheKey(trimmed));
  if (!raw) return null;
  return buildReactivePaletteFromRawColors(key, raw, isDark);
}

/**
 * Rust-backed Perceptual Cover Color Engine with bounded in-memory LRU cache keyed by trackId + URL.
 */
export async function extractCoverPaletteAsync(
  imageUrl?: string | null,
  isDark: boolean = true,
  hints?: PaletteExtractHints,
  cancelToken?: { aborted: boolean }
): Promise<ReactiveCoverPalette | null> {
  if (cancelToken?.aborted) return null;
  const vid = hints?.videoId?.trim() || '';
  const vidKey = vid ? `vid_${vid}` : '';
  const trimmed = typeof imageUrl === 'string' ? imageUrl.trim() : '';
  const hasHttpOrFile = trimmed.startsWith('http') || trimmed.startsWith('file://');
  if (!hasHttpOrFile && !vid && !hints?.title) return null;

  if (vidKey) {
    const vidMem = lruGet(vidKey);
    if (vidMem) {
      return buildReactivePaletteFromRawColors(vidKey, vidMem, isDark);
    }
  }

  const sampleUrl = hasHttpOrFile
    ? normalizeSamplingUrl(trimmed)
    : `yt:${vid || hints?.title || ''}`;
  const cacheKey = getCacheKey(sampleUrl);

  const mem = lruGet(cacheKey);
  if (mem) {
    if (vidKey) lruSet(vidKey, mem);
    return buildReactivePaletteFromRawColors(vidKey || cacheKey, mem, isDark);
  }

  const failedAt = failedExtractionCache.get(cacheKey);
  if (failedAt && Date.now() - failedAt < FAILED_TTL_MS) {
    return null;
  }

  const existing = inFlightExtractions.get(cacheKey);
  if (existing) {
    const res = await existing;
    if (cancelToken?.aborted) return null;
    return res ? buildReactivePaletteFromRawColors(vidKey || cacheKey, res, isDark) : null;
  }

  const task = (async (): Promise<ExtractedRawColors | null> => {
    try {
      // 0. Check fast offline AsyncStorage cache first (instant on repeat tracks & 100% offline-ready)
      const storedKey = vidKey || cacheKey;
      const stored =
        (await AsyncStorage.getItem(`${PALETTE_STORAGE_PREFIX}${storedKey}`).catch(() => null)) ||
        (storedKey !== cacheKey
          ? await AsyncStorage.getItem(`${PALETTE_STORAGE_PREFIX}${cacheKey}`).catch(() => null)
          : null);
      if (stored) {
        const parsed = JSON.parse(stored) as ExtractedRawColors;
        if (parsed?.dominant && parsed?.secondary && parsed?.accent) {
          lruSet(cacheKey, parsed);
          if (vidKey) lruSet(vidKey, parsed);
          if (trimmed && trimmed !== sampleUrl) lruSet(getCacheKey(trimmed), parsed);
          return parsed;
        }
      }

      if (cancelToken?.aborted) return null;

      // 1. Primary Universal Hardware 16×16 Real-Pixel Extractor (iOS CoreGraphics + 18-hue chromatic clustering)
      // Works on BOTH online https:// AND offline file:// covers across ALL .ipa builds without ever producing gray!
      const candidateImageUrls: string[] = [];
      if (hasHttpOrFile) {
        candidateImageUrls.push(sampleUrl);
        if (trimmed !== sampleUrl) candidateImageUrls.push(trimmed);
      }
      if (vid && /^[a-zA-Z0-9_-]{11}$/.test(vid)) {
        candidateImageUrls.push(`https://i.ytimg.com/vi/${vid}/hqdefault.jpg`);
      }

      for (const candidateUrl of candidateImageUrls) {
        if (cancelToken?.aborted) return null;
        const pixelColors = await extractCoverColorsFromImageUri(candidateUrl).catch(() => null);
        if (pixelColors) {
          const parsed: ExtractedRawColors = {
            ...pixelColors,
            resolvedArtworkUrl: candidateUrl,
          };
          lruSet(cacheKey, parsed);
          if (vidKey) lruSet(vidKey, parsed);
          if (trimmed && trimmed !== sampleUrl) lruSet(getCacheKey(trimmed), parsed);
          AsyncStorage.setItem(`${PALETTE_STORAGE_PREFIX}${storedKey}`, JSON.stringify(parsed)).catch(() => {});
          return parsed;
        }
      }

      if (cancelToken?.aborted) return null;

      // 2. Secondary Rust Native Cover Engine fallback
      const rust = getNativeMediaEngine();
      if (rust) {
        if (hasHttpOrFile && rust.extractCoverPaletteSmart) {
          let rustPal = await rust.extractCoverPaletteSmart(sampleUrl, cacheKey).catch(() => null);
          if (cancelToken?.aborted) return null;
          if (!rustPal && sampleUrl !== trimmed) {
            rustPal = await rust.extractCoverPaletteSmart(trimmed, cacheKey).catch(() => null);
          }
          if (rustPal) {
            const parsed = parseRustPalette(rustPal);
            if (parsed) {
              lruSet(cacheKey, parsed);
              if (vidKey) lruSet(vidKey, parsed);
              if (trimmed && trimmed !== sampleUrl) {
                lruSet(getCacheKey(trimmed), parsed);
              }
              AsyncStorage.setItem(`${PALETTE_STORAGE_PREFIX}${storedKey}`, JSON.stringify(parsed)).catch(() => {});
              return parsed;
            }
          }
        }

        if (cancelToken?.aborted) return null;
        if (rust.resolveSmartCover && (vid || hasHttpOrFile || hints?.title)) {
          const resolved = await rust
            .resolveSmartCover(
              vid || null,
              hasHttpOrFile ? trimmed : '',
              hints?.title || '',
              hints?.artist || ''
            )
            .catch(() => null);
          if (resolved?.palette) {
            const parsed = parseRustPalette(resolved.palette);
            if (parsed) {
              if (resolved.resolvedUrl) {
                parsed.resolvedArtworkUrl = resolved.resolvedUrl;
                lruSet(getCacheKey(resolved.resolvedUrl), parsed);
              }
              lruSet(cacheKey, parsed);
              if (vidKey) lruSet(vidKey, parsed);
              AsyncStorage.setItem(`${PALETTE_STORAGE_PREFIX}${storedKey}`, JSON.stringify(parsed)).catch(() => {});
              return parsed;
            }
          }
        }
      }

      failedExtractionCache.set(cacheKey, Date.now());
      return null;
    } catch {
      failedExtractionCache.set(cacheKey, Date.now());
      return null;
    } finally {
      inFlightExtractions.delete(cacheKey);
    }
  })();

  inFlightExtractions.set(cacheKey, task);
  const result = await task;
  if (cancelToken?.aborted) return null;
  return result ? buildReactivePaletteFromRawColors(vidKey || cacheKey, result, isDark) : null;
}

/**
 * Seeds Rust-computed CoverPalette directly into JS LRU cache for 0ms transitions.
 */
export function seedExtractedCoverPalette(
  imageUrl: string | null | undefined,
  palette: RustCoverPalette | null | undefined,
  videoId?: string | null
): void {
  if (!palette) return;
  const raw = parseRustPalette(palette);
  if (!raw) return;
  if (videoId?.trim()) {
    lruSet(`vid_${videoId.trim()}`, raw);
  }
  if (imageUrl?.trim()) {
    const sampleUrl = normalizeSamplingUrl(imageUrl.trim());
    lruSet(getCacheKey(sampleUrl), raw);
    lruSet(getCacheKey(imageUrl.trim()), raw);
  }
}

/**
 * Quietly pre-warms cover colors for upcoming queue tracks so track transitions render with 0ms delay.
 */
export function prewarmCoverPalette(
  imageUrl?: string | null,
  hints?: PaletteExtractHints
): void {
  if (!imageUrl || typeof imageUrl !== 'string') return;
  const trimmed = imageUrl.trim();
  if (!trimmed.startsWith('http') && !trimmed.startsWith('file://')) return;
  const vidKey = hints?.videoId?.trim() ? `vid_${hints.videoId.trim()}` : '';
  if (vidKey && rawColorMemoryCache.has(vidKey)) return;
  const sampleUrl = normalizeSamplingUrl(trimmed);
  const cacheKey = getCacheKey(sampleUrl);
  if (rawColorMemoryCache.has(cacheKey) || inFlightExtractions.has(cacheKey)) return;
  extractCoverPaletteAsync(trimmed, true, hints).catch(() => {});
}

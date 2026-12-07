import AsyncStorage from '@react-native-async-storage/async-storage';
import { getNativeMediaEngine, type RustCoverPalette } from '../../modules/a7-media-engine/src';
import type { MixCoverSpec } from './recommendation/types';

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

const PALETTE_STORAGE_PREFIX = '@a7_cover_rgb_v3_';
const rawColorMemoryCache = new Map<string, ExtractedRawColors>();
const inFlightExtractions = new Map<string, Promise<ExtractedRawColors | null>>();
const failedExtractionCache = new Map<string, number>();
const FAILED_TTL_MS = 3 * 60 * 1000;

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
 * Preserves authentic saturation proportionally so neutral grey, champagne, beige, and sand
 * images NEVER get over-saturated or shifted toward blue/cyan artifacts.
 */
function preserveNaturalSat(rawSat: number, maxSat: number): number {
  if (rawSat < 10) return rawSat * 0.92;
  if (rawSat < 32) return Math.min(maxSat, rawSat * 1.10);
  return Math.min(maxSat, Math.max(rawSat, rawSat * 1.06));
}

function harmonizeSurfaceTone(rgb: RGB, isDark: boolean, role: 'base' | 'corner' | 'accent'): { hex: string; hsl: HSL } {
  const hsl = rgbToHsl(rgb);
  const sat = preserveNaturalSat(hsl.s, isDark ? 88 : 82);

  if (isDark) {
    // Velvet Apple Music dark player tones: bright beige (L=80%) -> rich espresso/caramel (L=28..38%)
    const l =
      role === 'base'
        ? Math.min(18, Math.max(8, hsl.l * 0.20 + 6))
        : role === 'corner'
          ? Math.min(44, Math.max(18, hsl.l * 0.42 + 12))
          : Math.min(58, Math.max(30, hsl.l * 0.52 + 16));
    const adjusted = hslToRgb(hsl.h, sat, l);
    return { hex: rgbToHex(adjusted), hsl: { h: hsl.h, s: sat, l } };
  }

  // Light Mode: luminous real cover tint without chalky grey or alien saturation boost
  const l =
    role === 'base'
      ? Math.min(92, Math.max(80, hsl.l * 0.25 + 72))
      : role === 'corner'
        ? Math.min(78, Math.max(50, hsl.l * 0.45 + 34))
        : Math.min(62, Math.max(38, hsl.l * 0.48 + 18));
  const adjusted = hslToRgb(hsl.h, sat, l);
  return { hex: rgbToHex(adjusted), hsl: { h: hsl.h, s: sat, l } };
}

export function buildReactivePaletteFromRawColors(
  key: string,
  raw: ExtractedRawColors,
  isDark: boolean
): ReactiveCoverPalette {
  const domHsl = rgbToHsl(raw.dominant);
  const secHsl = rgbToHsl(raw.secondary);
  const accHsl = rgbToHsl(raw.accent);

  const dHue = domHsl.h;
  const sHue =
    hueDistance(domHsl.h, secHsl.h) >= 14 || Math.abs(domHsl.l - secHsl.l) >= 10
      ? secHsl.h
      : dHue;
  const aHue = accHsl.s >= 16 ? accHsl.h : dHue;

  const domSat = preserveNaturalSat(domHsl.s, isDark ? 90 : 82);
  const secSat = preserveNaturalSat(secHsl.s, isDark ? 86 : 78);
  const accSat = preserveNaturalSat(accHsl.s, isDark ? 92 : 84);

  const tlRgb = raw.topLeft || raw.dominant;
  const trRgb = raw.topRight || raw.secondary;
  const blRgb = raw.bottomLeft || raw.secondary;
  const brRgb = raw.bottomRight || raw.accent;

  const tlTone = harmonizeSurfaceTone(tlRgb, isDark, 'corner');
  const trTone = harmonizeSurfaceTone(trRgb, isDark, 'corner');
  const blTone = harmonizeSurfaceTone(blRgb, isDark, 'corner');
  const brTone = harmonizeSurfaceTone(brRgb, isDark, 'corner');

  if (isDark) {
    const baseBg = harmonizeSurfaceTone(raw.dominant, true, 'base').hex;
    const domOut = rgbToHex(hslToRgb(dHue, domSat, Math.min(54, Math.max(24, domHsl.l * 0.55 + 14))));
    const secOut = rgbToHex(hslToRgb(sHue, secSat, Math.min(50, Math.max(22, secHsl.l * 0.52 + 12))));
    const accOut = harmonizeSurfaceTone(raw.accent, true, 'accent').hex;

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
      gradientTop: hslToRgba(dHue, domSat, Math.min(34, Math.max(16, domHsl.l * 0.34 + 10)), 1),
      gradientMid: hslToRgba(sHue, secSat * 0.94, Math.min(24, Math.max(12, secHsl.l * 0.24 + 8)), 1),
      gradientBottom: hslToRgba(dHue, domSat * 0.72, 8, 1),
      orbPrimary: hslToRgba(tlTone.hsl.h, tlTone.hsl.s, tlTone.hsl.l, 0.54),
      orbSecondary: hslToRgba(trTone.hsl.h, trTone.hsl.s, trTone.hsl.l, 0.46),
      orbTertiary: hslToRgba(brTone.hsl.h, brTone.hsl.s, brTone.hsl.l, 0.36),
      orbPrimaryHex: tlTone.hex,
      orbSecondaryHex: trTone.hex,
      orbTertiaryHex: brTone.hex,
      resolvedArtworkUrl: raw.resolvedArtworkUrl,
    };
  }

  const baseBg = harmonizeSurfaceTone(raw.dominant, false, 'base').hex;
  const domOut = rgbToHex(hslToRgb(dHue, domSat, Math.min(58, Math.max(36, domHsl.l * 0.58 + 14))));
  const secOut = rgbToHex(hslToRgb(sHue, secSat, Math.min(60, Math.max(38, secHsl.l * 0.58 + 16))));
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
    gradientTop: hslToRgba(dHue, domSat, Math.min(76, Math.max(54, domHsl.l * 0.40 + 42)), 1),
    gradientMid: hslToRgba(sHue, secSat, Math.min(83, Math.max(66, secHsl.l * 0.32 + 56)), 1),
    gradientBottom: hslToRgba(dHue, domSat * 0.65, 90, 1),
    orbPrimary: hslToRgba(tlTone.hsl.h, tlTone.hsl.s, tlTone.hsl.l, 0.52),
    orbSecondary: hslToRgba(trTone.hsl.h, trTone.hsl.s, trTone.hsl.l, 0.46),
    orbTertiary: hslToRgba(aHue, accSat, 58, 0.34),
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
  isDark: boolean = true
): ReactiveCoverPalette | null {
  if (!imageUrl) return null;
  const trimmed = imageUrl.trim();
  const sampleUrl = normalizeSamplingUrl(trimmed);
  const key = getCacheKey(sampleUrl);
  const raw = rawColorMemoryCache.get(key) || rawColorMemoryCache.get(getCacheKey(trimmed));
  if (!raw) return null;
  return buildReactivePaletteFromRawColors(key, raw, isDark);
}

/**
 * Rust-backed Perceptual 5-Zone (All 4 Corners + Global) Cover Color Engine:
 * - Zero JS image decoding or random hue hallucination
 * - Self-heals 404/broken YouTube thumbnails via Rust `resolveSmartCover`
 * - Persists all 4 spatial corners + global colors in SQLite WAL (`cover_palettes_v2`)
 */
export async function extractCoverPaletteAsync(
  imageUrl?: string | null,
  isDark: boolean = true,
  hints?: PaletteExtractHints
): Promise<ReactiveCoverPalette | null> {
  const trimmed = typeof imageUrl === 'string' ? imageUrl.trim() : '';
  const hasHttpOrFile = trimmed.startsWith('http') || trimmed.startsWith('file://');
  if (!hasHttpOrFile && !hints?.videoId && !hints?.title) return null;

  const sampleUrl = hasHttpOrFile
    ? normalizeSamplingUrl(trimmed)
    : `yt:${hints?.videoId || hints?.title || ''}`;
  const cacheKey = getCacheKey(sampleUrl);

  const mem = rawColorMemoryCache.get(cacheKey);
  if (mem) {
    return buildReactivePaletteFromRawColors(cacheKey, mem, isDark);
  }

  const failedAt = failedExtractionCache.get(cacheKey);
  if (failedAt && Date.now() - failedAt < FAILED_TTL_MS) {
    return null;
  }

  const existing = inFlightExtractions.get(cacheKey);
  if (existing) {
    const res = await existing;
    return res ? buildReactivePaletteFromRawColors(cacheKey, res, isDark) : null;
  }

  const task = (async (): Promise<ExtractedRawColors | null> => {
    try {
      const rust = getNativeMediaEngine();
      if (rust) {
        if (hasHttpOrFile && rust.extractCoverPaletteSmart) {
          let rustPal = await rust.extractCoverPaletteSmart(sampleUrl, cacheKey).catch(() => null);
          if (!rustPal && sampleUrl !== trimmed) {
            rustPal = await rust.extractCoverPaletteSmart(trimmed, cacheKey).catch(() => null);
          }
          if (rustPal) {
            const parsed = parseRustPalette(rustPal);
            if (parsed) {
              rawColorMemoryCache.set(cacheKey, parsed);
              if (trimmed && trimmed !== sampleUrl) {
                rawColorMemoryCache.set(getCacheKey(trimmed), parsed);
              }
              return parsed;
            }
          }
        }

        if (rust.resolveSmartCover && (hints?.videoId || hasHttpOrFile || hints?.title)) {
          const resolved = await rust
            .resolveSmartCover(
              hints?.videoId || null,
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
                rawColorMemoryCache.set(getCacheKey(resolved.resolvedUrl), parsed);
              }
              rawColorMemoryCache.set(cacheKey, parsed);
              return parsed;
            }
          }
        }
      }

      const stored = await AsyncStorage.getItem(`${PALETTE_STORAGE_PREFIX}${cacheKey}`).catch(() => null);
      if (stored) {
        const parsed = JSON.parse(stored) as ExtractedRawColors;
        if (parsed?.dominant && parsed?.secondary && parsed?.accent) {
          rawColorMemoryCache.set(cacheKey, parsed);
          return parsed;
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
  return result ? buildReactivePaletteFromRawColors(cacheKey, result, isDark) : null;
}

/**
 * Seeds Rust-computed 4-Corner CoverPalette directly into JS memory caches for 0ms transitions.
 */
export function seedExtractedCoverPalette(
  imageUrl: string | null | undefined,
  palette: RustCoverPalette | null | undefined
): void {
  if (!imageUrl || !palette) return;
  const raw = parseRustPalette(palette);
  if (!raw) return;
  const sampleUrl = normalizeSamplingUrl(imageUrl.trim());
  rawColorMemoryCache.set(getCacheKey(sampleUrl), raw);
  rawColorMemoryCache.set(getCacheKey(imageUrl.trim()), raw);
}

/**
 * Quietly pre-warms cover colors for upcoming queue tracks so track transitions render at 120fps with 0ms delay.
 */
export function prewarmCoverPalette(
  imageUrl?: string | null,
  hints?: PaletteExtractHints
): void {
  if (!imageUrl || typeof imageUrl !== 'string') return;
  const trimmed = imageUrl.trim();
  if (!trimmed.startsWith('http') && !trimmed.startsWith('file://')) return;
  const sampleUrl = normalizeSamplingUrl(trimmed);
  const cacheKey = getCacheKey(sampleUrl);
  if (rawColorMemoryCache.has(cacheKey) || inFlightExtractions.has(cacheKey)) return;
  extractCoverPaletteAsync(trimmed, true, hints).catch(() => {});
}

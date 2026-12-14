import type { ReactiveCoverPalette } from '../../services/coverColorExtractor';
import type { Track } from '../../store/useAudioStore';
import type { LyricLine } from '../lyrics/lrcParser';

export const A7_WATERMARK_DARK = require('../../../assets/a7-watermark-dark.png');
export const A7_WATERMARK_LIGHT = require('../../../assets/a7-watermark-light.png');

export type ShareMode = 'song' | 'lyrics' | 'video';

export type LyricsBgMode = 'color' | 'cover' | 'custom-photo';

export type LyricsFontPreset = 'classic' | 'wide' | 'narrow' | 'slanted';

export type LyricsTextAlign = 'auto' | 'left' | 'center' | 'right';

export type VideoClipAspectId = '9:16' | '4:5' | '1:1' | '16:9' | 'free';

export type VideoCropFit = 'fill' | 'fit';

export type ShareSwatchCategory = 'recommended' | 'gradient' | 'standard';

export interface ShareStickerItem {
  id: string;
  emoji: string;
  /** Offset relative to card center in points (at base preview size ~300pt) */
  x: number;
  y: number;
  scale: number;
}

export interface ShareCardSwatch {
  id: string;
  labelEn: string;
  labelAr: string;
  category: ShareSwatchCategory;
  /** 2 or 3 stops for LinearGradient (even solid swatches provide a smooth 2-stop harmonic sheen) */
  gradientColors: [string, string] | [string, string, string];
  /** Primary preview color for UI studio backdrop tinting */
  bgStart: string;
  bgEnd: string;
  swatchColor: string;
  useDarkInk: boolean;
  /** True RGBA Transparent PNG mode (no card background fill — floating sticker!) */
  isTransparent?: boolean;
  /** Full blurred cover art backdrop mode */
  isPhotoBackdrop?: boolean;
}

export interface VideoAspectPresetMeta {
  id: VideoClipAspectId;
  labelEn: string;
  labelAr: string;
  platformEn: string;
  platformAr: string;
  ratio: number; // width / height
}

export const MAX_VIDEO_CLIP_SECONDS = 60;
export const MIN_VIDEO_CLIP_SECONDS = 2;

/** Spotify-inspired strict Lyrics Quote Card budget rules */
export const MAX_LYRICS_QUOTE_LINES = 4;
export const MAX_LYRICS_QUOTE_CHARS = 155;
export const IDEAL_AUTO_QUOTE_CHARS = 115;

/** Target short-edge pixel width for Ultra-HD 4K-class card export (2160 × ~2420 px) */
export const SHARE_EXPORT_4K_PIXEL_WIDTH = 2160;

export const VIDEO_ASPECT_PRESETS: readonly VideoAspectPresetMeta[] = [
  { id: '9:16', labelEn: '9:16', labelAr: '9:16', platformEn: 'TikTok / Story', platformAr: 'تيك توك / ستوري', ratio: 9 / 16 },
  { id: '4:5', labelEn: '4:5', labelAr: '4:5', platformEn: 'Facebook / IG', platformAr: 'فيسبوك / إنستغرام', ratio: 4 / 5 },
  { id: '1:1', labelEn: '1:1', labelAr: '1:1', platformEn: 'Square', platformAr: 'مربع', ratio: 1 },
  { id: '16:9', labelEn: '16:9', labelAr: '16:9', platformEn: 'Wide', platformAr: 'عريض', ratio: 16 / 9 },
  { id: 'free', labelEn: 'Free', labelAr: 'حر', platformEn: 'Custom', platformAr: 'حجم حر', ratio: 3 / 4 },
];

export const SHARE_STICKER_PACK: readonly string[] = [
  '🪩', '☀️', '🍀', '🌸', '🫶', '🔥',
  '✨', '🎧', '💿', '🎵', '👑', '⚡',
  '💫', '🦋', '🌙', '❤️‍🔥', '🌊', '🎸',
];

function hexToRgbTuple(hex?: string | null): [number, number, number] | null {
  const clean = (hex || '').replace(/^#/, '').trim();
  if (clean.length !== 6) return null;
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return null;
  return [r, g, b];
}

function rgbToHex(r: number, g: number, b: number): string {
  const c = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return `#${c(r)}${c(g)}${c(b)}`;
}

function rgbToHsl([r, g, b]: [number, number, number]): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  const l = (max + min) / 2;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  let h = 0;
  if (d !== 0) {
    if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) * 60;
    else if (max === gn) h = ((bn - rn) / d + 2) * 60;
    else h = ((rn - gn) / d + 4) * 60;
  }
  return [(h + 360) % 360, s * 100, l * 100];
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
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
    r1 = c; g1 = x;
  } else if (hn < 120) {
    r1 = x; g1 = c;
  } else if (hn < 180) {
    g1 = c; b1 = x;
  } else if (hn < 240) {
    g1 = x; b1 = c;
  } else if (hn < 300) {
    r1 = x; b1 = c;
  } else {
    r1 = c; b1 = x;
  }
  return [
    Math.round((r1 + m) * 255),
    Math.round((g1 + m) * 255),
    Math.round((b1 + m) * 255),
  ];
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

function hueGap(h1: number, h2: number): number {
  const d = Math.abs(h1 - h2) % 360;
  return d > 180 ? 360 - d : d;
}

/**
 * Extracts up to 3 genuinely distinct real chromatic hues directly from the song's cover art
 * palette (dominant, secondary, accent, and 4 spatial corners).
 */
function extractDistinctCoverHues(
  coverPalette: ReactiveCoverPalette | null | undefined
): { primary: [number, number, number]; secondary: [number, number, number]; accent: [number, number, number] } {
  const rawHexCandidates = [
    coverPalette?.dominantHex,
    coverPalette?.accentHex,
    coverPalette?.secondaryHex,
    coverPalette?.cornerTopLeftHex,
    coverPalette?.cornerTopRightHex,
    coverPalette?.cornerBottomLeftHex,
    coverPalette?.cornerBottomRightHex,
    coverPalette?.orbPrimaryHex,
    coverPalette?.orbSecondaryHex,
  ];

  const parsed: Array<{ hsl: [number, number, number]; score: number }> = [];
  for (let i = 0; i < rawHexCandidates.length; i++) {
    const rgb = hexToRgbTuple(rawHexCandidates[i]);
    if (!rgb) continue;
    const hsl = rgbToHsl(rgb);
    const [, s, l] = hsl;
    const lumBonus = l >= 16 && l <= 84 ? 18 : 6;
    const score = s * 1.5 + lumBonus + (i <= 2 ? 8 : 0);
    parsed.push({ hsl, score });
  }

  parsed.sort((a, b) => b.score - a.score);

  const primary: [number, number, number] = parsed[0]?.hsl || [342, 74, 50];
  const secondaryEntry = parsed.find((p) => hueGap(p.hsl[0], primary[0]) >= 34 && p.hsl[1] >= 14);
  const secondary: [number, number, number] = secondaryEntry
    ? secondaryEntry.hsl
    : [(primary[0] + 42) % 360, Math.max(48, primary[1] * 0.9), Math.max(36, primary[2])];

  const accentEntry = parsed.find(
    (p) => hueGap(p.hsl[0], primary[0]) >= 50 && hueGap(p.hsl[0], secondary[0]) >= 32 && p.hsl[1] >= 16
  );
  const accent: [number, number, number] = accentEntry
    ? accentEntry.hsl
    : [(primary[0] + 310) % 360, Math.max(54, primary[1]), Math.min(58, primary[2] + 6)];

  return { primary, secondary, accent };
}

/**
 * Synthesizes a rich, authentic Spotify/Apple-grade palette suite directly from the song's
 * real album cover:
 * - Recommended Cover Solids (Vivid Primary, Contrasting Secondary, Deep Jewel, Soft Pastel)
 * - Recommended Cover Multi-Color Gradients (Dégradé blending 2-3 real cover colors!)
 * - Transparent PNG (floating RGBA sticker with zero background!)
 * - Standard Curated Studio Colors & Gradients (Noir, Snow, Sunset, Ocean, Emerald)
 */
export function buildShareSwatchesFromCover(
  coverPalette: ReactiveCoverPalette | null | undefined
): ShareCardSwatch[] {
  const { primary, secondary, accent } = extractDistinctCoverHues(coverPalette);
  const [h1, s1, l1] = primary;
  const [h2, s2] = secondary;
  const [h3, s3] = accent;

  const isTrueMono = s1 < 8 && s2 < 8;

  // 1. Recommended Cover Primary (punchy signature tone)
  const pSat = isTrueMono ? 8 : Math.max(62, Math.min(88, s1 * 1.25));
  const pLum = isTrueMono ? 34 : Math.max(40, Math.min(53, l1 * 0.65 + 18));
  const pStartRgb = hslToRgb(h1, pSat, pLum);
  const pEndRgb = hslToRgb((h1 + 10) % 360, Math.max(pSat - 6, 4), Math.max(25, pLum - 10));
  const pStartHex = rgbToHex(pStartRgb[0], pStartRgb[1], pStartRgb[2]);
  const pEndHex = rgbToHex(pEndRgb[0], pEndRgb[1], pEndRgb[2]);

  // 2. Recommended Cover Dégradé Blend (Primary -> Contrasting Secondary -> Deep Accent)
  const secSat = isTrueMono ? 10 : Math.max(58, Math.min(86, s2 * 1.2 + 12));
  const accSat = isTrueMono ? 12 : Math.max(56, Math.min(84, s3 * 1.2 + 10));
  const g1Rgb = hslToRgb(h1, pSat, Math.min(54, pLum + 3));
  const g2Rgb = hslToRgb(h2, secSat, 42);
  const g3Rgb = hslToRgb(h3, accSat, 24);
  const g1Hex = rgbToHex(g1Rgb[0], g1Rgb[1], g1Rgb[2]);
  const g2Hex = rgbToHex(g2Rgb[0], g2Rgb[1], g2Rgb[2]);
  const g3Hex = rgbToHex(g3Rgb[0], g3Rgb[1], g3Rgb[2]);

  // 3. Recommended Cover Accent Tone (real second color from cover!)
  const aStartRgb = hslToRgb(h2, secSat, 46);
  const aEndRgb = hslToRgb((h2 + 16) % 360, Math.max(secSat - 8, 6), 31);
  const aStartHex = rgbToHex(aStartRgb[0], aStartRgb[1], aStartRgb[2]);
  const aEndHex = rgbToHex(aEndRgb[0], aEndRgb[1], aEndRgb[2]);

  // 4. Recommended Cover Deep Jewel Tone
  const dSat = isTrueMono ? 8 : Math.max(48, Math.min(76, pSat * 0.85));
  const dStartRgb = hslToRgb(h1, dSat, 24);
  const dEndRgb = hslToRgb(h2, Math.max(38, dSat * 0.82), 11);
  const dStartHex = rgbToHex(dStartRgb[0], dStartRgb[1], dStartRgb[2]);
  const dEndHex = rgbToHex(dEndRgb[0], dEndRgb[1], dEndRgb[2]);

  // 5. Recommended Cover Soft Pastel Dégradé (dark ink + dark A7 Music PNG watermark)
  const pas1Rgb = hslToRgb(h1, isTrueMono ? 6 : Math.min(64, pSat * 0.72), 84);
  const pas2Rgb = hslToRgb(h2, isTrueMono ? 6 : Math.min(56, secSat * 0.65), 76);
  const pas1Hex = rgbToHex(pas1Rgb[0], pas1Rgb[1], pas1Rgb[2]);
  const pas2Hex = rgbToHex(pas2Rgb[0], pas2Rgb[1], pas2Rgb[2]);

  // 6. Recommended Cover Aurora 3-Stop Dark Neon Dégradé
  const au1Rgb = hslToRgb(h2, secSat, 36);
  const au2Rgb = hslToRgb(h1, pSat, 28);
  const au3Rgb = hslToRgb(h3, accSat, 13);
  const au1Hex = rgbToHex(au1Rgb[0], au1Rgb[1], au1Rgb[2]);
  const au2Hex = rgbToHex(au2Rgb[0], au2Rgb[1], au2Rgb[2]);
  const au3Hex = rgbToHex(au3Rgb[0], au3Rgb[1], au3Rgb[2]);

  return [
    // ── RECOMMENDED FROM COVER ART ──
    {
      id: 'cover-degrade',
      labelEn: 'Cover Blend',
      labelAr: 'تدرج الغلاف',
      category: 'gradient',
      gradientColors: [g1Hex, g2Hex, g3Hex],
      bgStart: g1Hex,
      bgEnd: g3Hex,
      swatchColor: g1Hex,
      useDarkInk: false,
    },
    {
      id: 'cover-vivid',
      labelEn: 'Cover Primary',
      labelAr: 'لون الغلاف',
      category: 'recommended',
      gradientColors: [pStartHex, pEndHex],
      bgStart: pStartHex,
      bgEnd: pEndHex,
      swatchColor: pStartHex,
      useDarkInk: relativeLuminance(pStartRgb) > 0.58,
    },
    {
      id: 'cover-accent',
      labelEn: 'Cover Accent',
      labelAr: 'لون ثانوي',
      category: 'recommended',
      gradientColors: [aStartHex, aEndHex],
      bgStart: aStartHex,
      bgEnd: aEndHex,
      swatchColor: aStartHex,
      useDarkInk: relativeLuminance(aStartRgb) > 0.58,
    },
    {
      id: 'cover-deep',
      labelEn: 'Deep Cover',
      labelAr: 'عميق',
      category: 'recommended',
      gradientColors: [dStartHex, dEndHex],
      bgStart: dStartHex,
      bgEnd: dEndHex,
      swatchColor: dStartHex,
      useDarkInk: false,
    },
    {
      id: 'cover-aurora',
      labelEn: 'Aurora Mix',
      labelAr: 'أورورا',
      category: 'gradient',
      gradientColors: [au1Hex, au2Hex, au3Hex],
      bgStart: au1Hex,
      bgEnd: au3Hex,
      swatchColor: au1Hex,
      useDarkInk: false,
    },
    {
      id: 'cover-pastel',
      labelEn: 'Pastel',
      labelAr: 'باستيل',
      category: 'gradient',
      gradientColors: [pas1Hex, pas2Hex],
      bgStart: pas1Hex,
      bgEnd: pas2Hex,
      swatchColor: pas1Hex,
      useDarkInk: true,
    },
    // ── TRANSPARENT STICKER PNG (RECOMMENDED FOR STORIES / TIKTOK / CAPCUT!) ──
    {
      id: 'transparent',
      labelEn: 'Transparent',
      labelAr: 'شفاف PNG',
      category: 'recommended',
      gradientColors: ['transparent', 'transparent'],
      bgStart: '#14161D',
      bgEnd: '#0D0E13',
      swatchColor: 'transparent',
      useDarkInk: false,
      isTransparent: true,
    },
    // ── STANDARD CURATED STUDIO PRESETS ──
    {
      id: 'std-noir',
      labelEn: 'Noir',
      labelAr: 'أسود',
      category: 'standard',
      gradientColors: ['#1A1C23', '#0B0C10'],
      bgStart: '#1A1C23',
      bgEnd: '#0B0C10',
      swatchColor: '#1A1C23',
      useDarkInk: false,
    },
    {
      id: 'std-snow',
      labelEn: 'Pure White',
      labelAr: 'أبيض نقي',
      category: 'standard',
      gradientColors: ['#FFFFFF', '#EEF2F7'],
      bgStart: '#FFFFFF',
      bgEnd: '#EEF2F7',
      swatchColor: '#FFFFFF',
      useDarkInk: true,
    },
    {
      id: 'std-sunset',
      labelEn: 'Sunset',
      labelAr: 'غروب',
      category: 'standard',
      gradientColors: ['#FF5E62', '#D92B6B', '#4A154B'],
      bgStart: '#FF5E62',
      bgEnd: '#4A154B',
      swatchColor: '#FF5E62',
      useDarkInk: false,
    },
    {
      id: 'std-ocean',
      labelEn: 'Ocean',
      labelAr: 'محيط',
      category: 'standard',
      gradientColors: ['#1A5F7A', '#0F3443', '#091B24'],
      bgStart: '#1A5F7A',
      bgEnd: '#091B24',
      swatchColor: '#1A5F7A',
      useDarkInk: false,
    },
    {
      id: 'std-emerald',
      labelEn: 'Emerald',
      labelAr: 'زمردي',
      category: 'standard',
      gradientColors: ['#137A5A', '#0B4635', '#071E18'],
      bgStart: '#137A5A',
      bgEnd: '#071E18',
      swatchColor: '#137A5A',
      useDarkInk: false,
    },
  ];
}

/**
 * Picks a clean, Spotify-balanced default stanza (2–4 lines, staying comfortably inside
 * the card character budget) so opening the Lyrics card immediately looks crisp with zero overflow.
 */
export function pickSmartDefaultLyricIndices(lines: readonly LyricLine[]): number[] {
  if (!lines || lines.length === 0) return [];

  let startIdx = 0;
  for (let i = 0; i < Math.min(lines.length, 6); i++) {
    const txt = (lines[i]?.text || '').trim();
    if (txt.length >= 8 && !/^\[.*\]$/.test(txt) && !/^♪+$/.test(txt)) {
      startIdx = i;
      break;
    }
  }

  const picked: number[] = [];
  let charBudget = 0;

  for (let i = startIdx; i < lines.length && picked.length < MAX_LYRICS_QUOTE_LINES; i++) {
    const txt = (lines[i]?.text || '').trim();
    if (!txt || /^\[.*\]$/.test(txt)) continue;

    if (picked.length > 0 && charBudget + txt.length > IDEAL_AUTO_QUOTE_CHARS) {
      break;
    }
    picked.push(i);
    charBudget += txt.length + 1;
  }

  return picked.length > 0 ? picked : [0];
}

export function buildTrackShareUrl(track: Track | null | undefined): string {
  const vid = (track?.videoId || '').trim();
  if (vid && /^[a-zA-Z0-9_-]{11}$/.test(vid)) {
    return `https://music.youtube.com/watch?v=${vid}`;
  }
  const q = encodeURIComponent(`${track?.artist || ''} ${track?.title || ''}`.trim());
  return q ? `https://music.youtube.com/search?q=${q}` : 'https://music.a7guide.click';
}

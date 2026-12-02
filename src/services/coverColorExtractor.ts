import AsyncStorage from '@react-native-async-storage/async-storage';
import * as FileSystem from 'expo-file-system/legacy';
import { manipulateAsync, SaveFormat } from 'expo-image-manipulator';
import type { MixCoverSpec } from './recommendation/types';

export interface ReactiveCoverPalette {
  key: string;
  dominantHex: string;
  secondaryHex: string;
  accentHex: string;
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
}

const PALETTE_STORAGE_PREFIX = '@a7_cover_rgb_v1_';
const rawColorMemoryCache = new Map<string, ExtractedRawColors>();
const inFlightExtractions = new Map<string, Promise<ExtractedRawColors | null>>();
const failedExtractionCache = new Map<string, number>();
const FAILED_TTL_MS = 10 * 60 * 1000;

// ── Color Conversion Helpers ──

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

// ── Pure TypeScript Base64 + Zlib/DEFLATE + PNG Pixel Decoder (Zero Native Deps) ──

const BASE64_LOOKUP = (() => {
  const table = new Int16Array(256).fill(-1);
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < chars.length; i++) {
    table[chars.charCodeAt(i)] = i;
  }
  return table;
})();

function decodeBase64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/[^A-Za-z0-9+/=]/g, '');
  const len = clean.length;
  let padding = 0;
  if (len >= 2 && clean[len - 1] === '=') padding++;
  if (len >= 2 && clean[len - 2] === '=') padding++;
  const outLen = (len >> 2) * 3 - padding;
  const out = new Uint8Array(Math.max(0, outLen));

  let j = 0;
  for (let i = 0; i < len; i += 4) {
    const c0 = BASE64_LOOKUP[clean.charCodeAt(i)] & 0xff;
    const c1 = BASE64_LOOKUP[clean.charCodeAt(i + 1)] & 0xff;
    const c2 = clean[i + 2] === '=' ? 0 : BASE64_LOOKUP[clean.charCodeAt(i + 2)] & 0xff;
    const c3 = clean[i + 3] === '=' ? 0 : BASE64_LOOKUP[clean.charCodeAt(i + 3)] & 0xff;

    const triple = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    if (j < outLen) out[j++] = (triple >> 16) & 0xff;
    if (j < outLen) out[j++] = (triple >> 8) & 0xff;
    if (j < outLen) out[j++] = triple & 0xff;
  }
  return out;
}

interface HuffmanTree {
  table: Map<number, number>; // key = (len << 16) | code -> symbol
  maxLen: number;
}

function buildHuffmanTree(lengths: number[]): HuffmanTree {
  let maxLen = 0;
  for (const len of lengths) {
    if (len > maxLen) maxLen = len;
  }
  const blCount = new Int32Array(maxLen + 1);
  for (const len of lengths) {
    if (len > 0) blCount[len]++;
  }

  let code = 0;
  const nextCode = new Int32Array(maxLen + 1);
  for (let bits = 1; bits <= maxLen; bits++) {
    code = (code + blCount[bits - 1]) << 1;
    nextCode[bits] = code;
  }

  const table = new Map<number, number>();
  for (let sym = 0; sym < lengths.length; sym++) {
    const len = lengths[sym];
    if (len !== 0) {
      table.set((len << 16) | nextCode[len], sym);
      nextCode[len]++;
    }
  }
  return { table, maxLen };
}

const FIXED_LIT_TREE = (() => {
  const lens = new Array<number>(288);
  for (let i = 0; i <= 143; i++) lens[i] = 8;
  for (let i = 144; i <= 255; i++) lens[i] = 9;
  for (let i = 256; i <= 279; i++) lens[i] = 7;
  for (let i = 280; i <= 287; i++) lens[i] = 8;
  return buildHuffmanTree(lens);
})();

const FIXED_DIST_TREE = (() => {
  const lens = new Array<number>(32).fill(5);
  return buildHuffmanTree(lens);
})();

const LEN_BASE = [
  3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31,
  35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258,
];
const LEN_EXTRA = [
  0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2,
  3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0,
];
const DIST_BASE = [
  1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193,
  257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577,
];
const DIST_EXTRA = [
  0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6,
  7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13,
];
const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

function inflateZlib(src: Uint8Array): Uint8Array | null {
  if (src.length < 6) return null;
  const cmf = src[0];
  const flg = src[1];
  if ((cmf & 0x0f) !== 8) return null;
  if (((cmf << 8) | flg) % 31 !== 0) return null;
  let bytePos = (flg & 0x20) !== 0 ? 6 : 2;
  let bitBuf = 0;
  let bitCount = 0;

  const ensureBits = (n: number) => {
    while (bitCount < n) {
      if (bytePos >= src.length) return false;
      bitBuf |= src[bytePos++] << bitCount;
      bitCount += 8;
    }
    return true;
  };

  const readBits = (n: number): number => {
    if (n === 0) return 0;
    if (!ensureBits(n)) return 0;
    const val = bitBuf & ((1 << n) - 1);
    bitBuf >>>= n;
    bitCount -= n;
    return val;
  };

  const readSymbol = (tree: HuffmanTree): number => {
    let code = 0;
    for (let len = 1; len <= tree.maxLen; len++) {
      code = (code << 1) | readBits(1);
      const sym = tree.table.get((len << 16) | code);
      if (sym !== undefined) return sym;
    }
    return -1;
  };

  const out: number[] = [];
  let bfinal = 0;

  while (!bfinal) {
    if (!ensureBits(3)) break;
    bfinal = readBits(1);
    const btype = readBits(2);

    if (btype === 0) {
      // Stored uncompressed block
      bitBuf = 0;
      bitCount = 0;
      if (bytePos + 4 > src.length) return null;
      const blockLen = src[bytePos] | (src[bytePos + 1] << 8);
      bytePos += 4;
      for (let i = 0; i < blockLen && bytePos < src.length; i++) {
        out.push(src[bytePos++]);
      }
    } else if (btype === 1 || btype === 2) {
      let litTree = FIXED_LIT_TREE;
      let distTree = FIXED_DIST_TREE;

      if (btype === 2) {
        const hlit = readBits(5) + 257;
        const hdist = readBits(5) + 1;
        const hclen = readBits(4) + 4;
        const clLens = new Array<number>(19).fill(0);
        for (let i = 0; i < hclen; i++) {
          clLens[CL_ORDER[i]] = readBits(3);
        }
        const clTree = buildHuffmanTree(clLens);
        const totalLens = hlit + hdist;
        const allLens = new Array<number>(totalLens).fill(0);
        let idx = 0;
        while (idx < totalLens) {
          const sym = readSymbol(clTree);
          if (sym < 0) return null;
          if (sym < 16) {
            allLens[idx++] = sym;
          } else {
            let repeat = 0;
            let val = 0;
            if (sym === 16) {
              val = idx > 0 ? allLens[idx - 1] : 0;
              repeat = 3 + readBits(2);
            } else if (sym === 17) {
              val = 0;
              repeat = 3 + readBits(3);
            } else {
              val = 0;
              repeat = 11 + readBits(7);
            }
            for (let r = 0; r < repeat && idx < totalLens; r++) {
              allLens[idx++] = val;
            }
          }
        }
        litTree = buildHuffmanTree(allLens.slice(0, hlit));
        distTree = buildHuffmanTree(allLens.slice(hlit));
      }

      while (true) {
        const sym = readSymbol(litTree);
        if (sym < 0) return null;
        if (sym < 256) {
          out.push(sym);
        } else if (sym === 256) {
          break;
        } else {
          const lenIdx = sym - 257;
          if (lenIdx < 0 || lenIdx >= LEN_BASE.length) return null;
          const length = LEN_BASE[lenIdx] + readBits(LEN_EXTRA[lenIdx]);
          const distSym = readSymbol(distTree);
          if (distSym < 0 || distSym >= DIST_BASE.length) return null;
          const distance = DIST_BASE[distSym] + readBits(DIST_EXTRA[distSym]);
          for (let k = 0; k < length; k++) {
            const copyPos = out.length - distance;
            out.push(copyPos >= 0 ? out[copyPos] : 0);
          }
        }
      }
    } else {
      return null;
    }
  }

  return new Uint8Array(out);
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

export function decodePngPixelsFromBase64(b64: string): RGB[] | null {
  try {
    const bytes = decodeBase64ToBytes(b64);
    if (bytes.length < 33) return null;
    // Check PNG signature 89 50 4E 47 0D 0A 1A 0A
    if (
      bytes[0] !== 0x89 ||
      bytes[1] !== 0x50 ||
      bytes[2] !== 0x4e ||
      bytes[3] !== 0x47
    ) {
      return null;
    }

    let offset = 8;
    let width = 0;
    let height = 0;
    let bitDepth = 8;
    let colorType = 6;
    const idatChunks: Uint8Array[] = [];
    let paletteBytes: Uint8Array | null = null;

    while (offset + 8 <= bytes.length) {
      const chunkLen =
        ((bytes[offset] << 24) |
          (bytes[offset + 1] << 16) |
          (bytes[offset + 2] << 8) |
          bytes[offset + 3]) >>>
        0;
      const type = String.fromCharCode(
        bytes[offset + 4],
        bytes[offset + 5],
        bytes[offset + 6],
        bytes[offset + 7]
      );
      const dataStart = offset + 8;
      const dataEnd = Math.min(bytes.length, dataStart + chunkLen);

      if (type === 'IHDR' && dataEnd - dataStart >= 13) {
        width =
          ((bytes[dataStart] << 24) |
            (bytes[dataStart + 1] << 16) |
            (bytes[dataStart + 2] << 8) |
            bytes[dataStart + 3]) >>>
          0;
        height =
          ((bytes[dataStart + 4] << 24) |
            (bytes[dataStart + 5] << 16) |
            (bytes[dataStart + 6] << 8) |
            bytes[dataStart + 7]) >>>
          0;
        bitDepth = bytes[dataStart + 8];
        colorType = bytes[dataStart + 9];
      } else if (type === 'PLTE') {
        paletteBytes = bytes.slice(dataStart, dataEnd);
      } else if (type === 'IDAT') {
        idatChunks.push(bytes.slice(dataStart, dataEnd));
      } else if (type === 'IEND') {
        break;
      }

      offset = dataEnd + 4; // skip CRC
    }

    if (width <= 0 || height <= 0 || width > 64 || height > 64 || bitDepth !== 8) {
      return null;
    }

    let totalIdat = 0;
    for (const c of idatChunks) totalIdat += c.length;
    if (totalIdat === 0) return null;

    const joined = new Uint8Array(totalIdat);
    let pos = 0;
    for (const c of idatChunks) {
      joined.set(c, pos);
      pos += c.length;
    }

    const raw = inflateZlib(joined);
    if (!raw) return null;

    const channels =
      colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : 1;
    const bpp = channels;
    const stride = width * bpp;
    if (raw.length < height * (stride + 1)) return null;

    const reconstructed = new Uint8Array(height * stride);
    for (let y = 0; y < height; y++) {
      const filterType = raw[y * (stride + 1)];
      const rowSrc = y * (stride + 1) + 1;
      const rowDst = y * stride;

      for (let x = 0; x < stride; x++) {
        const val = raw[rowSrc + x];
        const a = x >= bpp ? reconstructed[rowDst + x - bpp] : 0;
        const b = y > 0 ? reconstructed[rowDst - stride + x] : 0;
        const c = x >= bpp && y > 0 ? reconstructed[rowDst - stride + x - bpp] : 0;

        let outByte = val;
        if (filterType === 1) outByte = (val + a) & 0xff;
        else if (filterType === 2) outByte = (val + b) & 0xff;
        else if (filterType === 3) outByte = (val + ((a + b) >> 1)) & 0xff;
        else if (filterType === 4) outByte = (val + paethPredictor(a, b, c)) & 0xff;

        reconstructed[rowDst + x] = outByte;
      }
    }

    const pixels: RGB[] = [];
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const p = (y * width + x) * bpp;
        if (colorType === 6 || colorType === 2) {
          const alpha = colorType === 6 ? reconstructed[p + 3] : 255;
          if (alpha >= 60) {
            pixels.push({
              r: reconstructed[p],
              g: reconstructed[p + 1],
              b: reconstructed[p + 2],
            });
          }
        } else if (colorType === 3 && paletteBytes) {
          const idx = reconstructed[p] * 3;
          if (idx + 2 < paletteBytes.length) {
            pixels.push({
              r: paletteBytes[idx],
              g: paletteBytes[idx + 1],
              b: paletteBytes[idx + 2],
            });
          }
        } else if (colorType === 0 || colorType === 4) {
          const v = reconstructed[p];
          pixels.push({ r: v, g: v, b: v });
        }
      }
    }

    return pixels.length > 0 ? pixels : null;
  } catch {
    return null;
  }
}

// ── Perceptual Apple Music Dominant / Secondary / Accent Quantizer ──

export function extractAppleMusicColorsFromPixels(pixels: RGB[]): ExtractedRawColors | null {
  if (!pixels || pixels.length === 0) return null;

  interface Bucket {
    sumR: number;
    sumG: number;
    sumB: number;
    count: number;
    weightedScore: number;
    avgSat: number;
    avgLum: number;
    hueCenter: number;
  }

  const BUCKET_COUNT = 18; // 20-degree chromatic buckets + bucket 18 for neutrals
  const buckets: Bucket[] = Array.from({ length: BUCKET_COUNT + 1 }, (_, idx) => ({
    sumR: 0,
    sumG: 0,
    sumB: 0,
    count: 0,
    weightedScore: 0,
    avgSat: 0,
    avgLum: 0,
    hueCenter: idx * 20,
  }));

  let fallbackR = 0;
  let fallbackG = 0;
  let fallbackB = 0;

  for (let i = 0; i < pixels.length; i++) {
    const px = pixels[i];
    fallbackR += px.r;
    fallbackG += px.g;
    fallbackB += px.b;

    const hsl = rgbToHsl(px);
    // Ignore clipped pure black borders and pure white margins when chromatic regions exist
    if (hsl.l < 6 || hsl.l > 94) continue;

    const isNeutral = hsl.s < 14;
    const bIdx = isNeutral ? BUCKET_COUNT : Math.floor(hsl.h / 20) % BUCKET_COUNT;
    const b = buckets[bIdx];

    // Weight by saturation & mid-tone visual prominence (like Apple Music color extraction)
    const lumWeight = 1 - Math.abs(hsl.l - 52) / 72;
    const satWeight = isNeutral ? 0.22 : 0.45 + (hsl.s / 100) * 1.35;
    const score = Math.max(0.15, satWeight * Math.max(0.25, lumWeight));

    b.sumR += px.r;
    b.sumG += px.g;
    b.sumB += px.b;
    b.count += 1;
    b.weightedScore += score;
    b.avgSat += hsl.s;
    b.avgLum += hsl.l;
  }

  const validBuckets = buckets
    .filter((b) => b.count > 0)
    .map((b) => {
      const avgRgb: RGB = {
        r: clampByte(b.sumR / b.count),
        g: clampByte(b.sumG / b.count),
        b: clampByte(b.sumB / b.count),
      };
      return {
        ...b,
        avgRgb,
        hsl: rgbToHsl(avgRgb),
      };
    })
    .sort((a, b) => b.weightedScore - a.weightedScore);

  if (validBuckets.length === 0) {
    const avg: RGB = {
      r: clampByte(fallbackR / pixels.length),
      g: clampByte(fallbackG / pixels.length),
      b: clampByte(fallbackB / pixels.length),
    };
    const hsl = rgbToHsl(avg);
    return {
      dominant: avg,
      secondary: hslToRgb((hsl.h + 26) % 360, Math.max(24, hsl.s), hsl.l),
      accent: hslToRgb(hsl.h, Math.max(45, hsl.s), Math.min(68, Math.max(42, hsl.l))),
    };
  }

  // Prefer the strongest chromatic bucket over neutral grey if chromatic coverage is meaningful
  const topChromatic = validBuckets.find((b) => b.hsl.s >= 16);
  const primaryBucket =
    topChromatic && topChromatic.weightedScore >= validBuckets[0].weightedScore * 0.38
      ? topChromatic
      : validBuckets[0];

  // Pick a distinct secondary color (>= 26 deg away) so the gradient feels multi-tonal, not flat!
  const secondaryBucket =
    validBuckets.find(
      (b) =>
        b !== primaryBucket &&
        b.hsl.s >= 14 &&
        hueDistance(b.hsl.h, primaryBucket.hsl.h) >= 26
    ) ||
    validBuckets.find((b) => b !== primaryBucket && b.count >= 2);

  // Pick brightest vibrant accent
  const vividBucket = [...validBuckets].sort(
    (a, b) => b.hsl.s * 1.4 + b.count * 2 - (a.hsl.s * 1.4 + a.count * 2)
  )[0];

  const dominant = primaryBucket.avgRgb;
  const secondary = secondaryBucket
    ? secondaryBucket.avgRgb
    : hslToRgb(
        (primaryBucket.hsl.h + 28) % 360,
        Math.min(82, Math.max(36, primaryBucket.hsl.s * 0.92)),
        Math.min(68, Math.max(34, primaryBucket.hsl.l + 8))
      );
  const accent = vividBucket ? vividBucket.avgRgb : dominant;

  return { dominant, secondary, accent };
}

// ── Build Calibrated Light & Dark Apple Music Surfaces from Extracted Colors ──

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
    hueDistance(domHsl.h, secHsl.h) >= 18
      ? secHsl.h
      : (domHsl.h + 28) % 360;
  const aHue = accHsl.s >= 22 ? accHsl.h : dHue;

  const domSat = domHsl.s < 12 ? 18 : Math.min(86, Math.max(40, domHsl.s * 1.05));
  const secSat = secHsl.s < 12 ? 22 : Math.min(82, Math.max(36, secHsl.s * 0.98));
  const accSat = accHsl.s < 15 ? 28 : Math.min(92, Math.max(52, accHsl.s * 1.1));

  if (isDark) {
    const baseBg = rgbToHex(hslToRgb(dHue, Math.min(38, domSat * 0.48), 8));
    return {
      key: `${key}::dark`,
      dominantHex: rgbToHex(hslToRgb(dHue, domSat, 48)),
      secondaryHex: rgbToHex(hslToRgb(sHue, secSat, 44)),
      accentHex: rgbToHex(hslToRgb(aHue, accSat, 60)),
      isDark: true,
      baseBg,
      gradientTop: hslToRgba(dHue, domSat, 28, 1),
      gradientMid: hslToRgba(sHue, secSat * 0.92, 17, 1),
      gradientBottom: hslToRgba(dHue, Math.min(38, domSat * 0.48), 8, 1),
      orbPrimary: hslToRgba(dHue, Math.min(94, domSat * 1.12), 44, 0.60),
      orbSecondary: hslToRgba(sHue, Math.min(90, secSat * 1.08), 40, 0.48),
      orbTertiary: hslToRgba(aHue, accSat, 46, 0.28),
      orbPrimaryHex: rgbToHex(hslToRgb(dHue, Math.min(94, domSat * 1.12), 46)),
      orbSecondaryHex: rgbToHex(hslToRgb(sHue, Math.min(90, secSat * 1.08), 42)),
      orbTertiaryHex: rgbToHex(hslToRgb(aHue, accSat, 48)),
    };
  }

  // Light Mode: Rich, luminous chromatic wash directly reflecting the cover's real colors
  // while keeping dark foreground typography (#0F172A / #1E293B) at high contrast!
  const lightDomSat = domHsl.s < 10 ? 14 : Math.min(82, Math.max(48, domHsl.s * 1.02));
  const lightSecSat = secHsl.s < 10 ? 14 : Math.min(76, Math.max(42, secHsl.s * 0.95));
  const baseBg = rgbToHex(hslToRgb(dHue, Math.min(42, lightDomSat * 0.54), 90));

  return {
    key: `${key}::light`,
    dominantHex: rgbToHex(hslToRgb(dHue, lightDomSat, 44)),
    secondaryHex: rgbToHex(hslToRgb(sHue, lightSecSat, 46)),
    accentHex: rgbToHex(hslToRgb(aHue, Math.min(86, accSat), 46)),
    isDark: false,
    baseBg,
    gradientTop: hslToRgba(dHue, lightDomSat, 72, 1),
    gradientMid: hslToRgba(sHue, lightSecSat, 81, 1),
    gradientBottom: hslToRgba(dHue, Math.min(44, lightDomSat * 0.56), 90, 1),
    orbPrimary: hslToRgba(dHue, Math.min(88, lightDomSat * 1.12), 58, 0.54),
    orbSecondary: hslToRgba(sHue, Math.min(84, lightSecSat * 1.1), 62, 0.48),
    orbTertiary: hslToRgba(aHue, Math.min(82, accSat), 66, 0.32),
    orbPrimaryHex: rgbToHex(hslToRgb(dHue, Math.min(88, lightDomSat * 1.12), 58)),
    orbSecondaryHex: rgbToHex(hslToRgb(sHue, Math.min(84, lightSecSat * 1.1), 62)),
    orbTertiaryHex: rgbToHex(hslToRgb(aHue, Math.min(82, accSat), 66)),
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

  // Pick chromatic entries rather than pure white/dark canvas base if template uses light canvas
  const candidates = [c1, c0, c2].filter((c): c is RGB => Boolean(c));
  const sortedBySat = [...candidates].sort((a, b) => rgbToHsl(b).s - rgbToHsl(a).s);

  return buildReactivePaletteFromRawColors(
    key,
    {
      dominant: sortedBySat[0] || c0,
      secondary: sortedBySat[1] || c2 || c0,
      accent: c1 || sortedBySat[0] || c0,
    },
    isDark
  );
}

// ── Async Cover Extraction & Caching ──

function normalizeSamplingUrl(rawUrl: string): string {
  let clean = rawUrl.trim();
  if (clean.startsWith('//')) clean = `https:${clean}`;
  // Downsize Google / YouTube CDN query parameters ONLY for ultra-fast ~4KB palette sampling
  if (clean.includes('ytimg.com/vi/')) {
    const vid = clean.split('/vi/')[1]?.split('/')[0];
    if (vid && vid.length >= 6) {
      return `https://i.ytimg.com/vi/${vid}/mqdefault.jpg`;
    }
  }
  if (clean.includes('googleusercontent.com') || clean.includes('ggpht.com')) {
    if (/=w\d+-h\d+[^?&]*/.test(clean)) {
      return clean.replace(/=w\d+-h\d+[^?&]*/, '=w96-h96-l80-rj');
    }
    if (/=s\d+[^?&]*/.test(clean)) {
      return clean.replace(/=s\d+[^?&]*/, '=s96-l80-rj');
    }
  }
  if (clean.includes('mzstatic.com') && /\d+x\d+bb\.jpg/i.test(clean)) {
    return clean.replace(/\d+x\d+bb\.jpg/i, '100x100bb.jpg');
  }
  return clean;
}

function getCacheKey(url: string): string {
  // Hash to concise safe AsyncStorage key
  let h = 2166136261;
  for (let i = 0; i < url.length; i++) {
    h ^= url.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `p_${(h >>> 0).toString(36)}`;
}

export function getExtractedCoverPaletteSync(
  imageUrl?: string | null,
  isDark: boolean = true
): ReactiveCoverPalette | null {
  if (!imageUrl) return null;
  const sampleUrl = normalizeSamplingUrl(imageUrl);
  const key = getCacheKey(sampleUrl);
  const raw = rawColorMemoryCache.get(key);
  if (!raw) return null;
  return buildReactivePaletteFromRawColors(key, raw, isDark);
}

export async function extractCoverPaletteAsync(
  imageUrl?: string | null,
  isDark: boolean = true
): Promise<ReactiveCoverPalette | null> {
  if (!imageUrl || typeof imageUrl !== 'string') return null;
  const trimmed = imageUrl.trim();
  if (!trimmed.startsWith('http') && !trimmed.startsWith('file://')) return null;

  const sampleUrl = normalizeSamplingUrl(trimmed);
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
      // 1. Persistent AsyncStorage hit (0ms network)
      const stored = await AsyncStorage.getItem(`${PALETTE_STORAGE_PREFIX}${cacheKey}`).catch(() => null);
      if (stored) {
        const parsed = JSON.parse(stored) as ExtractedRawColors;
        if (parsed?.dominant && parsed?.secondary && parsed?.accent) {
          rawColorMemoryCache.set(cacheKey, parsed);
          return parsed;
        }
      }

      // 2. Download tiny thumbnail sample if remote (fast ~4KB)
      let localPath = sampleUrl;
      let tempCreated = false;
      if (sampleUrl.startsWith('http')) {
        const tmpFile = `${FileSystem.cacheDirectory}a7_sample_${cacheKey}.jpg`;
        const dl = await FileSystem.downloadAsync(sampleUrl, tmpFile).catch(() => null);
        if (!dl || dl.status !== 200) {
          // Retry original URL once if resized variant returned non-200
          if (sampleUrl !== trimmed) {
            const fallbackDl = await FileSystem.downloadAsync(trimmed, tmpFile).catch(() => null);
            if (!fallbackDl || fallbackDl.status !== 200) {
              failedExtractionCache.set(cacheKey, Date.now());
              return null;
            }
          } else {
            failedExtractionCache.set(cacheKey, Date.now());
            return null;
          }
        }
        localPath = tmpFile;
        tempCreated = true;
      }

      // 3. Resize to 10x10 PNG in memory & decode actual pixels
      const manip = await manipulateAsync(
        localPath,
        [{ resize: { width: 10, height: 10 } }],
        { format: SaveFormat.PNG, base64: true }
      ).catch(() => null);

      if (tempCreated) {
        FileSystem.deleteAsync(localPath, { idempotent: true }).catch(() => {});
      }

      if (!manip?.base64) {
        failedExtractionCache.set(cacheKey, Date.now());
        return null;
      }

      const pixels = decodePngPixelsFromBase64(manip.base64);
      if (!pixels || pixels.length === 0) {
        failedExtractionCache.set(cacheKey, Date.now());
        return null;
      }

      const extracted = extractAppleMusicColorsFromPixels(pixels);
      if (!extracted) {
        failedExtractionCache.set(cacheKey, Date.now());
        return null;
      }

      rawColorMemoryCache.set(cacheKey, extracted);
      AsyncStorage.setItem(`${PALETTE_STORAGE_PREFIX}${cacheKey}`, JSON.stringify(extracted)).catch(
        () => {}
      );
      return extracted;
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

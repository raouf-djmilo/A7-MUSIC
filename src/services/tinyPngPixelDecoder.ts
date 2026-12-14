import * as FileSystem from 'expo-file-system/legacy';
import * as ImageManipulator from 'expo-image-manipulator';

export interface DecodedRgb {
  r: number;
  g: number;
  b: number;
}

export interface SpatialCoverRawColors {
  dominant: DecodedRgb;
  secondary: DecodedRgb;
  accent: DecodedRgb;
  topLeft: DecodedRgb;
  topRight: DecodedRgb;
  bottomLeft: DecodedRgb;
  bottomRight: DecodedRgb;
}

const TEMP_SAMPLE_DIR = `${FileSystem.cacheDirectory || ''}a7_cover_px/`;

// ─── Zero-Dependency Base64 -> Uint8Array (Hermes / RN Safe) ───

const B64_LOOKUP = new Uint8Array(128).fill(255);
const B64_ALPHA = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
for (let i = 0; i < B64_ALPHA.length; i++) {
  B64_LOOKUP[B64_ALPHA.charCodeAt(i)] = i;
}

function base64ToUint8Array(b64: string): Uint8Array {
  const clean = b64.replace(/[^A-Za-z0-9+/=]/g, '');
  let pad = 0;
  if (clean.endsWith('==')) pad = 2;
  else if (clean.endsWith('=')) pad = 1;
  const outLen = Math.max(0, ((clean.length * 3) >> 2) - pad);
  const out = new Uint8Array(outLen);
  let p = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const a = B64_LOOKUP[clean.charCodeAt(i)] & 63;
    const b = B64_LOOKUP[clean.charCodeAt(i + 1)] & 63;
    const c = B64_LOOKUP[clean.charCodeAt(i + 2)] & 63;
    const d = B64_LOOKUP[clean.charCodeAt(i + 3)] & 63;
    const trip = (a << 18) | (b << 12) | (c << 6) | d;
    if (p < outLen) out[p++] = (trip >> 16) & 255;
    if (p < outLen) out[p++] = (trip >> 8) & 255;
    if (p < outLen) out[p++] = trip & 255;
  }
  return out;
}

// ─── Minimal RFC 1951 Zlib/Deflate Inflater (for 16x16 iOS PNGs, <0.4ms on Hermes) ───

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

interface HuffTree {
  counts: Int32Array;
  symbols: Int32Array;
}

function buildHuffmanTree(lengths: Int32Array | number[], count: number): HuffTree {
  const counts = new Int32Array(16);
  for (let i = 0; i < count; i++) {
    const l = lengths[i];
    if (l > 0 && l < 16) counts[l]++;
  }
  const offsets = new Int32Array(16);
  let sum = 0;
  for (let i = 1; i < 16; i++) {
    offsets[i] = sum;
    sum += counts[i];
  }
  const symbols = new Int32Array(sum);
  for (let i = 0; i < count; i++) {
    const l = lengths[i];
    if (l > 0 && l < 16) {
      symbols[offsets[l]++] = i;
    }
  }
  return { counts, symbols };
}

const FIXED_LIT_TREE = (() => {
  const lens = new Int32Array(288);
  for (let i = 0; i <= 143; i++) lens[i] = 8;
  for (let i = 144; i <= 255; i++) lens[i] = 9;
  for (let i = 256; i <= 279; i++) lens[i] = 7;
  for (let i = 280; i <= 287; i++) lens[i] = 8;
  return buildHuffmanTree(lens, 288);
})();

const FIXED_DIST_TREE = (() => {
  const lens = new Int32Array(32);
  lens.fill(5);
  return buildHuffmanTree(lens, 32);
})();

function inflateZlib(zlibBytes: Uint8Array): Uint8Array | null {
  if (zlibBytes.length < 6) return null;
  // Standard zlib header is 2 bytes (CMF + FLG); skip optional FDICT (4 bytes)
  const flg = zlibBytes[1];
  let bytePos = 2 + ((flg & 0x20) ? 4 : 0);
  let bitBuf = 0;
  let bitCount = 0;

  const readBits = (n: number): number => {
    while (bitCount < n) {
      if (bytePos >= zlibBytes.length) return 0;
      bitBuf |= zlibBytes[bytePos++] << bitCount;
      bitCount += 8;
    }
    const val = bitBuf & ((1 << n) - 1);
    bitBuf >>>= n;
    bitCount -= n;
    return val;
  };

  const decodeSym = (tree: HuffTree): number => {
    let code = 0;
    let first = 0;
    let index = 0;
    for (let len = 1; len <= 15; len++) {
      code |= readBits(1);
      const count = tree.counts[len];
      if (code - count < first) {
        return tree.symbols[index + (code - first)];
      }
      index += count;
      first = (first + count) << 1;
      code <<= 1;
    }
    return -1;
  };

  const out: number[] = [];
  let isFinal = 0;
  while (!isFinal) {
    isFinal = readBits(1);
    const btype = readBits(2);
    if (btype === 0) {
      // Stored uncompressed block
      bitBuf = 0;
      bitCount = 0;
      if (bytePos + 4 > zlibBytes.length) return null;
      const len = zlibBytes[bytePos] | (zlibBytes[bytePos + 1] << 8);
      bytePos += 4; // skip len & nlen
      for (let i = 0; i < len && bytePos < zlibBytes.length; i++) {
        out.push(zlibBytes[bytePos++]);
      }
    } else if (btype === 1 || btype === 2) {
      let litTree = FIXED_LIT_TREE;
      let distTree = FIXED_DIST_TREE;

      if (btype === 2) {
        const hlit = readBits(5) + 257;
        const hdist = readBits(5) + 1;
        const hclen = readBits(4) + 4;
        const clLens = new Int32Array(19);
        for (let i = 0; i < hclen; i++) {
          clLens[CL_ORDER[i]] = readBits(3);
        }
        const clTree = buildHuffmanTree(clLens, 19);
        const totalCodes = hlit + hdist;
        const lengths = new Int32Array(totalCodes);
        let idx = 0;
        while (idx < totalCodes) {
          const sym = decodeSym(clTree);
          if (sym < 0) return null;
          if (sym < 16) {
            lengths[idx++] = sym;
          } else if (sym === 16) {
            const repeat = readBits(2) + 3;
            const prev = idx > 0 ? lengths[idx - 1] : 0;
            for (let r = 0; r < repeat && idx < totalCodes; r++) lengths[idx++] = prev;
          } else if (sym === 17) {
            const repeat = readBits(3) + 3;
            for (let r = 0; r < repeat && idx < totalCodes; r++) lengths[idx++] = 0;
          } else if (sym === 18) {
            const repeat = readBits(7) + 11;
            for (let r = 0; r < repeat && idx < totalCodes; r++) lengths[idx++] = 0;
          }
        }
        litTree = buildHuffmanTree(lengths.subarray(0, hlit), hlit);
        distTree = buildHuffmanTree(lengths.subarray(hlit, totalCodes), hdist);
      }

      for (;;) {
        const sym = decodeSym(litTree);
        if (sym < 0) return null;
        if (sym < 256) {
          out.push(sym);
        } else if (sym === 256) {
          break;
        } else {
          const lenIdx = sym - 257;
          if (lenIdx < 0 || lenIdx >= LEN_BASE.length) return null;
          const length = LEN_BASE[lenIdx] + (LEN_EXTRA[lenIdx] ? readBits(LEN_EXTRA[lenIdx]) : 0);
          const distSym = decodeSym(distTree);
          if (distSym < 0 || distSym >= DIST_BASE.length) return null;
          const dist = DIST_BASE[distSym] + (DIST_EXTRA[distSym] ? readBits(DIST_EXTRA[distSym]) : 0);
          for (let i = 0; i < length; i++) {
            out.push(out[out.length - dist] ?? 0);
          }
        }
        if (out.length > 65536) return null; // safety cap for 16x16 sample
      }
    } else {
      return null;
    }
  }

  return new Uint8Array(out);
}

function readUint32BE(buf: Uint8Array, off: number): number {
  return (
    ((buf[off] << 24) | (buf[off + 1] << 16) | (buf[off + 2] << 8) | buf[off + 3]) >>> 0
  );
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

interface DecodedPngGrid {
  width: number;
  height: number;
  rgba: Uint8Array;
}

function decodeTinyPng(pngBytes: Uint8Array): DecodedPngGrid | null {
  // Verify PNG signature (89 50 4E 47 0D 0A 1A 0A)
  if (
    pngBytes.length < 33 ||
    pngBytes[0] !== 0x89 ||
    pngBytes[1] !== 0x50 ||
    pngBytes[2] !== 0x4e ||
    pngBytes[3] !== 0x47
  ) {
    return null;
  }

  let width = 0;
  let height = 0;
  let bitDepth = 8;
  let colorType = 6;
  let palette: Uint8Array | null = null;
  const idatChunks: Uint8Array[] = [];
  let totalIdatLen = 0;

  let pos = 8;
  while (pos + 8 <= pngBytes.length) {
    const length = readUint32BE(pngBytes, pos);
    const type =
      String.fromCharCode(
        pngBytes[pos + 4],
        pngBytes[pos + 5],
        pngBytes[pos + 6],
        pngBytes[pos + 7]
      );
    const dataStart = pos + 8;
    if (dataStart + length > pngBytes.length) break;

    if (type === 'IHDR' && length >= 13) {
      width = readUint32BE(pngBytes, dataStart);
      height = readUint32BE(pngBytes, dataStart + 4);
      bitDepth = pngBytes[dataStart + 8];
      colorType = pngBytes[dataStart + 9];
    } else if (type === 'PLTE') {
      palette = pngBytes.subarray(dataStart, dataStart + length);
    } else if (type === 'IDAT') {
      idatChunks.push(pngBytes.subarray(dataStart, dataStart + length));
      totalIdatLen += length;
    } else if (type === 'IEND') {
      break;
    }

    pos = dataStart + length + 4; // skip CRC
  }

  if (width <= 0 || height <= 0 || width > 64 || height > 64 || bitDepth !== 8 || totalIdatLen === 0) {
    return null;
  }

  const bpp =
    colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : colorType === 0 || colorType === 3 ? 1 : 0;
  if (bpp === 0) return null;

  const combined = new Uint8Array(totalIdatLen);
  let offset = 0;
  for (const chunk of idatChunks) {
    combined.set(chunk, offset);
    offset += chunk.length;
  }

  const raw = inflateZlib(combined);
  if (!raw) return null;

  const stride = width * bpp;
  if (raw.length < height * (stride + 1)) return null;

  const recon = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const srcRow = y * (stride + 1) + 1;
    const dstRow = y * stride;
    for (let x = 0; x < stride; x++) {
      const xByte = raw[srcRow + x];
      const a = x >= bpp ? recon[dstRow + x - bpp] : 0;
      const b = y > 0 ? recon[dstRow - stride + x] : 0;
      const c = x >= bpp && y > 0 ? recon[dstRow - stride + x - bpp] : 0;
      let val = xByte;
      if (filter === 1) val = (xByte + a) & 255;
      else if (filter === 2) val = (xByte + b) & 255;
      else if (filter === 3) val = (xByte + ((a + b) >> 1)) & 255;
      else if (filter === 4) val = (xByte + paethPredictor(a, b, c)) & 255;
      recon[dstRow + x] = val;
    }
  }

  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const di = i * 4;
    if (colorType === 6) {
      rgba[di] = recon[di];
      rgba[di + 1] = recon[di + 1];
      rgba[di + 2] = recon[di + 2];
      rgba[di + 3] = recon[di + 3];
    } else if (colorType === 2) {
      const si = i * 3;
      rgba[di] = recon[si];
      rgba[di + 1] = recon[si + 1];
      rgba[di + 2] = recon[si + 2];
      rgba[di + 3] = 255;
    } else if (colorType === 4) {
      const si = i * 2;
      rgba[di] = recon[si];
      rgba[di + 1] = recon[si];
      rgba[di + 2] = recon[si];
      rgba[di + 3] = recon[si + 1];
    } else if (colorType === 0) {
      const v = recon[i];
      rgba[di] = v;
      rgba[di + 1] = v;
      rgba[di + 2] = v;
      rgba[di + 3] = 255;
    } else if (colorType === 3 && palette) {
      const pi = recon[i] * 3;
      rgba[di] = palette[pi] ?? 0;
      rgba[di + 1] = palette[pi + 1] ?? 0;
      rgba[di + 2] = palette[pi + 2] ?? 0;
      rgba[di + 3] = 255;
    }
  }

  return { width, height, rgba };
}

// ─── Perceptual Hue-Bucket Spatial Color Extraction (Apple Music / A7 Flow) ───

function pixelHsl(r: number, g: number, b: number): [number, number, number] {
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

function circularHueDist(h1: number, h2: number): number {
  const d = Math.abs(h1 - h2) % 360;
  return d > 180 ? 360 - d : d;
}

function extractSpatialPaletteFromGrid(grid: DecodedPngGrid): SpatialCoverRawColors {
  const { width, height, rgba } = grid;
  const midX = width >> 1;
  const midY = height >> 1;

  // 18 perceptual hue bins (20° each) for crisp chromatic clustering (never averages pink+blue into gray!)
  const bins = Array.from({ length: 18 }, () => ({ w: 0, r: 0, g: 0, b: 0, maxSat: 0, bestRgb: null as DecodedRgb | null }));
  const quadSums = [
    { w: 0, r: 0, g: 0, b: 0, bestW: 0, bestRgb: null as DecodedRgb | null }, // TL
    { w: 0, r: 0, g: 0, b: 0, bestW: 0, bestRgb: null as DecodedRgb | null }, // TR
    { w: 0, r: 0, g: 0, b: 0, bestW: 0, bestRgb: null as DecodedRgb | null }, // BL
    { w: 0, r: 0, g: 0, b: 0, bestW: 0, bestRgb: null as DecodedRgb | null }, // BR
  ];
  let fallbackSum = { n: 0, r: 0, g: 0, b: 0 };

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const a = rgba[idx + 3];
      if (a < 100) continue;
      const r = rgba[idx];
      const g = rgba[idx + 1];
      const b = rgba[idx + 2];

      fallbackSum.n++;
      fallbackSum.r += r;
      fallbackSum.g += g;
      fallbackSum.b += b;

      const [h, s, l] = pixelHsl(r, g, b);
      // Skip near-black letterbox bars and blown-out pure white borders from chromatic voting
      const isUsableLum = l >= 9 && l <= 91;
      const chromaWeight = isUsableLum ? Math.pow(s / 100, 1.4) * (1 - Math.abs(l - 50) / 62) + 0.04 : 0.01;

      const qIdx = (y >= midY ? 2 : 0) + (x >= midX ? 1 : 0);
      const q = quadSums[qIdx];
      q.w += chromaWeight;
      q.r += r * chromaWeight;
      q.g += g * chromaWeight;
      q.b += b * chromaWeight;
      if (s > 18 && isUsableLum && chromaWeight > q.bestW) {
        q.bestW = chromaWeight;
        q.bestRgb = { r, g, b };
      }

      if (s >= 12 && isUsableLum) {
        const binIdx = Math.min(17, Math.floor(h / 20));
        const bin = bins[binIdx];
        const vote = (0.35 + (s / 100) * 1.8) * (1 - Math.abs(l - 48) / 70);
        bin.w += vote;
        bin.r += r * vote;
        bin.g += g * vote;
        bin.b += b * vote;
        if (s > bin.maxSat && l >= 20 && l <= 78) {
          bin.maxSat = s;
          bin.bestRgb = { r, g, b };
        }
      }
    }
  }

  const avgFallback: DecodedRgb =
    fallbackSum.n > 0
      ? {
          r: Math.round(fallbackSum.r / fallbackSum.n),
          g: Math.round(fallbackSum.g / fallbackSum.n),
          b: Math.round(fallbackSum.b / fallbackSum.n),
        }
      : { r: 120, g: 80, b: 140 };

  // Rank chromatic hue clusters
  const rankedBins = bins
    .map((bin, idx) => ({
      idx,
      hueCenter: idx * 20 + 10,
      w: bin.w,
      rgb:
        bin.w > 0
          ? {
              r: Math.round(bin.r / bin.w),
              g: Math.round(bin.g / bin.w),
              b: Math.round(bin.b / bin.w),
            }
          : null,
      accentRgb: bin.bestRgb,
      maxSat: bin.maxSat,
    }))
    .filter((entry) => entry.w > 0 && entry.rgb !== null)
    .sort((a, b) => b.w - a.w);

  const dominant = rankedBins[0]?.rgb || avgFallback;

  // Pick a true contrasting secondary cluster (>= 35° away on color wheel when available)
  const secondaryEntry =
    rankedBins.find(
      (b, idx) => idx > 0 && circularHueDist(b.hueCenter, rankedBins[0].hueCenter) >= 35
    ) || rankedBins[1];
  const secondary = secondaryEntry?.rgb || dominant;

  // Pick the punchiest vibrant accent from top chromatic clusters
  const accentSorted = [...rankedBins.slice(0, 5)].sort((a, b) => b.maxSat - a.maxSat);
  const accent = accentSorted[0]?.accentRgb || accentSorted[0]?.rgb || dominant;

  const resolveQuad = (q: (typeof quadSums)[number], fallback: DecodedRgb): DecodedRgb => {
    if (q.bestRgb) {
      // Blend quadrant weighted mean + chromatic peak for authentic corner glow without gray mud
      if (q.w > 0) {
        const mr = q.r / q.w;
        const mg = q.g / q.w;
        const mb = q.b / q.w;
        return {
          r: Math.round(mr * 0.45 + q.bestRgb.r * 0.55),
          g: Math.round(mg * 0.45 + q.bestRgb.g * 0.55),
          b: Math.round(mb * 0.45 + q.bestRgb.b * 0.55),
        };
      }
      return q.bestRgb;
    }
    if (q.w > 0) {
      return {
        r: Math.round(q.r / q.w),
        g: Math.round(q.g / q.w),
        b: Math.round(q.b / q.w),
      };
    }
    return fallback;
  };

  return {
    dominant,
    secondary,
    accent,
    topLeft: resolveQuad(quadSums[0], dominant),
    topRight: resolveQuad(quadSums[1], secondary),
    bottomLeft: resolveQuad(quadSums[2], secondary),
    bottomRight: resolveQuad(quadSums[3], accent),
  };
}

let tempDirReady = false;

async function ensureSampleDir(): Promise<void> {
  if (tempDirReady || !TEMP_SAMPLE_DIR) return;
  const info = await FileSystem.getInfoAsync(TEMP_SAMPLE_DIR).catch(() => ({ exists: false }));
  if (!info.exists) {
    await FileSystem.makeDirectoryAsync(TEMP_SAMPLE_DIR, { intermediates: true }).catch(() => {});
  }
  tempDirReady = true;
}

/**
 * Hardware-Accelerated Zero-Rebuild Cover Color Extractor:
 * Works on ANY iPhone .ipa right now (both online `https://` AND offline `file://` covers!)
 * using iOS CoreGraphics (`expo-image-manipulator` 16×16 downsample) + <0.5ms pure-JS PNG decoder.
 */
export async function extractCoverColorsFromImageUri(
  imageUri: string
): Promise<SpatialCoverRawColors | null> {
  const clean = (imageUri || '').trim();
  if (!clean) return null;

  let localFileUri = clean;
  let tempDownloadedUri: string | null = null;

  try {
    if (clean.startsWith('http://') || clean.startsWith('https://')) {
      if (!FileSystem.cacheDirectory) return null;
      await ensureSampleDir();
      const tmp = `${TEMP_SAMPLE_DIR}px_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.jpg`;
      const dl = await FileSystem.downloadAsync(clean, tmp);
      if (dl.status < 200 || dl.status >= 300) {
        await FileSystem.deleteAsync(tmp, { idempotent: true }).catch(() => {});
        return null;
      }
      localFileUri = dl.uri;
      tempDownloadedUri = dl.uri;
    } else if (!clean.startsWith('file://')) {
      localFileUri = `file://${clean}`;
    }

    const resized = await ImageManipulator.manipulateAsync(
      localFileUri,
      [{ resize: { width: 16, height: 16 } }],
      { format: ImageManipulator.SaveFormat.PNG, base64: true }
    );

    // Clean up ImageManipulator's tiny output temp file immediately
    if (resized.uri) {
      FileSystem.deleteAsync(resized.uri, { idempotent: true }).catch(() => {});
    }

    if (!resized.base64) return null;
    const pngBytes = base64ToUint8Array(resized.base64);
    const grid = decodeTinyPng(pngBytes);
    if (!grid) return null;

    return extractSpatialPaletteFromGrid(grid);
  } catch {
    return null;
  } finally {
    if (tempDownloadedUri) {
      FileSystem.deleteAsync(tempDownloadedUri, { idempotent: true }).catch(() => {});
    }
  }
}

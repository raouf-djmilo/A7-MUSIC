import type { ResolvedStreamCandidate } from '../../../services/streamProbeService';
import type { RawAudioVariant, VideoQualityVariant } from '../types/universalDownload.types';

export interface RawVideoInput {
  url: string;
  height?: number;
  width?: number;
  fps?: number;
  mimeType?: string;
  codecHint?: string;
  bitrateBps?: number;
  fileSizeBytes?: number;
  hasAudio?: boolean;
  needsMux?: boolean;
  qualityLabel?: string;
  badge?: string;
  headers?: Record<string, string>;
  ext?: 'mp4';
  kind?: 'direct';
}

export interface RawAudioInput {
  url: string;
  mimeType?: string;
  codecHint?: string;
  bitrateKbps?: number;
  fileSizeBytes?: number;
  kind?: 'direct' | 'hls_m4a' | 'hls_mp3';
  ext?: 'm4a' | 'mp3' | 'mp4';
  headers?: Record<string, string>;
  label?: string;
  /** Video metadata flags so muxed 360p/720p video streams are rejected from Raw Audio selection */
  hasVideo?: boolean;
  width?: number;
  height?: number;
}

export function formatBytesCompact(bytes?: number | null): string | undefined {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return undefined;
  const mb = bytes / (1024 * 1024);
  if (mb >= 100) return `${Math.round(mb)} MB`;
  if (mb >= 1) return `${mb.toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function detectVideoCodec(mimeOrHint?: string): VideoQualityVariant['codec'] {
  const s = (mimeOrHint || '').toLowerCase();
  if (s.includes('hev') || s.includes('hvc') || s.includes('h265') || s.includes('hevc')) return 'hevc';
  if (s.includes('avc') || s.includes('h264') || s.includes('h.264')) return 'h264';
  if (s.includes('av01') || s.includes('av1')) return 'av1';
  if (s.includes('vp9') || s.includes('vp09')) return 'vp9';
  return 'mp4';
}

function detectVideoContainer(url: string, mimeOrHint?: string): VideoQualityVariant['container'] {
  const combined = `${url} ${mimeOrHint || ''}`.toLowerCase();
  if (combined.includes('.m3u8')) return 'hls';
  if (combined.includes('webm')) return 'webm';
  return 'mp4';
}

function parseHeightFromLabel(label?: string): number {
  if (!label) return 0;
  const m = label.match(/(\d{3,4})\s*p/i);
  if (m?.[1]) return parseInt(m[1], 10);
  if (/\b4k\b|uhd/i.test(label)) return 2160;
  if (/\b2k\b|qhd/i.test(label)) return 1440;
  if (/\bfhd\b|full\s*hd/i.test(label)) return 1080;
  if (/\bhd\b/i.test(label)) return 720;
  return 0;
}

export function buildResolutionLabel(height: number, fps?: number): { label: string; shortLabel: string } {
  const fpsSuffix = fps && fps >= 50 ? ` ${Math.round(fps)}fps` : '';
  if (height >= 2160) return { label: `2160p 4K${fpsSuffix}`, shortLabel: '4K' };
  if (height >= 1440) return { label: `1440p QHD${fpsSuffix}`, shortLabel: '1440p' };
  if (height >= 1080) return { label: `1080p Full HD${fpsSuffix}`, shortLabel: '1080p' };
  if (height >= 720) return { label: `720p HD${fpsSuffix}`, shortLabel: '720p' };
  if (height >= 480) return { label: `480p SD${fpsSuffix}`, shortLabel: '480p' };
  if (height >= 360) return { label: `360p${fpsSuffix}`, shortLabel: '360p' };
  if (height > 0) return { label: `${height}p${fpsSuffix}`, shortLabel: `${height}p` };
  return { label: 'Original HD MP4', shortLabel: 'HD' };
}

/**
 * iOS-First Codec-Aware Video Quality Ranker:
 * - Prioritizes native iOS AVPlayer & Photos compatible MP4 (H.264 / HEVC) streams.
 * - Prefers progressive muxed streams over separate video-only streams when height matches.
 * - Deduplicates identical height tiers while keeping alternate streams as fallbacks.
 */
export function rankVideoVariantsForIOS(inputs: RawVideoInput[]): VideoQualityVariant[] {
  const valid = inputs.filter(
    (item) => typeof item?.url === 'string' && item.url.startsWith('http') && !item.url.includes('.m3u8')
  );
  if (valid.length === 0) return [];

  const enriched = valid.map((item, idx) => {
    const height = item.height || parseHeightFromLabel(item.qualityLabel) || 0;
    const codec = detectVideoCodec(`${item.mimeType || ''} ${item.codecHint || ''}`);
    const container = detectVideoContainer(item.url, item.mimeType);
    const iosNativeCompatible = container === 'mp4' && (codec === 'h264' || codec === 'hevc' || codec === 'mp4');
    const hasAudio = item.hasAudio !== false;
    const needsMux = item.needsMux === true || !hasAudio;

    // Codec score tuned specifically for iPhone AVPlayer + Photos Camera Roll
    const codecScore =
      codec === 'h264'
        ? 40
        : codec === 'hevc'
          ? 38
          : codec === 'mp4'
            ? 34
            : codec === 'av1'
              ? 18
              : 10;

    const totalScore =
      (iosNativeCompatible ? 500 : 0) +
      (hasAudio && !needsMux ? 200 : 0) +
      height * 2 +
      codecScore +
      Math.min(50, Math.round((item.bitrateBps || 0) / 100000));

    const { label, shortLabel } = buildResolutionLabel(height, item.fps);

    const candidate: ResolvedStreamCandidate = {
      url: item.url,
      kind: 'direct',
      ext: 'mp4',
      qualityLabel: item.qualityLabel || label,
      headers: item.headers || {},
    };

    const variant: VideoQualityVariant = {
      id: `v_${height || idx}_${codec}_${idx}`,
      label: item.qualityLabel || label,
      shortLabel,
      height,
      width: item.width,
      fps: item.fps,
      codec,
      container,
      iosNativeCompatible,
      hasAudio,
      needsMux,
      bitrateBps: item.bitrateBps,
      fileSizeBytes: item.fileSizeBytes,
      fileSizeLabel: formatBytesCompact(item.fileSizeBytes),
      candidate,
      fallbackCandidates: [],
      badge: item.badge,
    };

    return { variant, totalScore };
  });

  // Sort strictly by resolution descending, then iOS compatibility & audio presence
  enriched.sort((a, b) => {
    if (a.variant.iosNativeCompatible !== b.variant.iosNativeCompatible) {
      return a.variant.iosNativeCompatible ? -1 : 1;
    }
    if (a.variant.hasAudio !== b.variant.hasAudio) {
      return a.variant.hasAudio ? -1 : 1;
    }
    if (b.variant.height !== a.variant.height) {
      return b.variant.height - a.variant.height;
    }
    return b.totalScore - a.totalScore;
  });

  // Group by height tier (keeping exact height + mux state unique, pushing duplicates as fallbackCandidates)
  const grouped = new Map<string, VideoQualityVariant>();
  for (const { variant } of enriched) {
    const tierKey = `${variant.height > 0 ? variant.height : variant.label}_${variant.hasAudio ? 'mux' : 'vid'}`;
    const existing = grouped.get(tierKey);
    if (!existing) {
      grouped.set(tierKey, variant);
    } else if (existing.candidate.url !== variant.candidate.url) {
      existing.fallbackCandidates = [...(existing.fallbackCandidates || []), variant.candidate];
    }
  }

  const out = Array.from(grouped.values()).sort((a, b) => {
    if (b.height !== a.height) return b.height - a.height;
    return (b.bitrateBps || 0) - (a.bitrateBps || 0);
  });

  if (out.length > 0 && !out[0].badge) {
    out[0].badge = out[0].iosNativeCompatible ? 'Best Quality' : undefined;
  }

  return out;
}

function detectAudioCodec(mimeOrHint?: string, ext?: string): RawAudioVariant['codec'] {
  const s = `${mimeOrHint || ''} ${ext || ''}`.toLowerCase();
  if (s.includes('flac')) return 'flac';
  if (s.includes('alac')) return 'alac';
  if (s.includes('mp4a') || s.includes('aac') || s.includes('m4a') || s.includes('audio/mp4')) return 'aac';
  if (s.includes('opus') || s.includes('webm')) return 'opus';
  if (s.includes('mpeg') || s.includes('mp3')) return 'mp3';
  return ext === 'mp3' ? 'mp3' : 'aac';
}

const VIDEO_RES_LABEL_REGEX = /^\s*\d{3,4}\s*p\b|\b(360p|480p|720p|1080p|1440p|2160p|4k)\b/i;

export function isVideoMuxedAudioInput(item: RawAudioInput): boolean {
  if (item.hasVideo === true) return true;
  if ((item.width && item.width > 0) || (item.height && item.height > 0)) return true;
  const mime = (item.mimeType || '').toLowerCase();
  if (mime.startsWith('video/')) return true;
  if (item.label && VIDEO_RES_LABEL_REGEX.test(item.label)) return true;
  return false;
}

/**
 * Prevents video resolution labels ("360p", "720p MP4") from ever leaking into Raw Audio UI cards.
 */
export function sanitizeAudioQualityLabel(
  rawLabel: string | undefined,
  codec: RawAudioVariant['codec'],
  bitrateKbps?: number
): string {
  const codecTitle =
    codec === 'flac'
      ? 'FLAC Lossless'
      : codec === 'alac'
        ? 'ALAC Lossless'
        : codec === 'aac'
          ? 'Raw M4A (AAC)'
          : codec === 'mp3'
            ? 'Raw MP3'
            : codec === 'opus'
              ? 'Raw Opus'
              : 'Raw Audio';

  const cleanBitrate = bitrateKbps && bitrateKbps >= 32 ? ` • ${Math.round(bitrateKbps)} kbps` : '';

  if (rawLabel && rawLabel.trim() && !VIDEO_RES_LABEL_REGEX.test(rawLabel)) {
    return rawLabel.trim();
  }
  return `${codecTitle}${cleanBitrate}`;
}

/**
 * Automatically selects the single highest RAW audio quality candidate stack (Zero-Reencode).
 * - Strictly excludes video-muxed formats (e.g. itag 18 360p MP4) whenever pure audio/* streams exist.
 * - iOS-First Priority: Raw AAC-LC inside audio/mp4 (.m4a, Hardware Decoded on AVPlayer) >
 *   FLAC/ALAC > Raw MP3 > WebM/Opus (deprioritized because iOS AVPlayer does not play WebM natively).
 */
export function selectBestRawAudioVariant(
  inputs: RawAudioInput[],
  meta?: {
    isStudioMaster?: boolean;
    matchConfidence?: number;
    matchMethod?: RawAudioVariant['matchMethod'];
    matchedYoutubeId?: string;
    strictAudioOnly?: boolean;
  }
): RawAudioVariant | null {
  const valid = inputs.filter((i) => typeof i?.url === 'string' && i.url.startsWith('http'));
  if (valid.length === 0) return null;

  // Separate pure audio/* streams from video-muxed fallback streams (such as 360p MP4)
  const pureAudioInputs = valid.filter((i) => !isVideoMuxedAudioInput(i));
  const pool =
    pureAudioInputs.length > 0
      ? pureAudioInputs
      : meta?.strictAudioOnly
        ? []
        : valid;

  if (pool.length === 0) return null;

  const ranked = pool
    .map((item) => {
      const mimeLower = (item.mimeType || '').toLowerCase();
      const isWebm = mimeLower.includes('webm') || item.url.toLowerCase().includes('.webm');
      const isVideoFallback = isVideoMuxedAudioInput(item);
      const codec = detectAudioCodec(`${item.mimeType || ''} ${item.codecHint || ''}`, item.ext);
      const ext: 'm4a' | 'mp3' | 'mp4' =
        item.ext || (codec === 'mp3' ? 'mp3' : isVideoFallback ? 'mp4' : 'm4a');
      const kind = item.kind || 'direct';
      const bitrate = item.bitrateKbps || 0;

      // iOS AVPlayer Native Priority: audio/mp4 (AAC .m4a) & ALAC/FLAC first; WebM/Opus strongly penalized
      let codecWeight = 220;
      if (isVideoFallback) {
        codecWeight = 60;
      } else if (isWebm || codec === 'opus') {
        codecWeight = 110; // iOS AVPlayer lacks native WebM container support
      } else if (codec === 'alac' || codec === 'flac') {
        codecWeight = 520;
      } else if (codec === 'aac' || mimeLower.includes('audio/mp4') || ext === 'm4a') {
        codecWeight = 480; // Hardware AAC-LC in .m4a (best native iOS format)
      } else if (codec === 'mp3') {
        codecWeight = 340;
      }

      const directBonus = kind === 'direct' ? 80 : 20;
      const score = codecWeight + directBonus + Math.min(320, bitrate);

      return { item, codec, ext, kind, bitrate, score, isVideoFallback };
    })
    .sort((a, b) => b.score - a.score);

  const best = ranked[0];
  const seen = new Set<string>();
  const candidates: ResolvedStreamCandidate[] = [];

  for (const r of ranked) {
    if (seen.has(r.item.url)) continue;
    seen.add(r.item.url);
    const cleanCandLabel = sanitizeAudioQualityLabel(r.item.label, r.codec, r.bitrate);
    candidates.push({
      url: r.item.url,
      kind: r.kind,
      ext: r.ext,
      qualityLabel: cleanCandLabel,
      headers: r.item.headers || {},
    });
  }

  const finalLabel = sanitizeAudioQualityLabel(best.item.label, best.codec, best.bitrate);

  return {
    id: `audio_best_${best.codec}`,
    label: finalLabel,
    codec: best.codec,
    container: best.ext,
    bitrateKbps: best.bitrate || undefined,
    fileSizeBytes: best.item.fileSizeBytes,
    fileSizeLabel: formatBytesCompact(best.item.fileSizeBytes),
    isStudioMaster: meta?.isStudioMaster ?? !best.isVideoFallback,
    matchConfidence: meta?.matchConfidence,
    matchMethod: meta?.matchMethod || 'direct',
    matchedYoutubeId: meta?.matchedYoutubeId,
    candidates,
  };
}

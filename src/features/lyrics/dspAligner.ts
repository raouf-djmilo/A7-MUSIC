/**
 * Ultra-Lightweight Pure-Math Text-to-Timeline Pacer (ZERO AI, ZERO Audio Decoding, 0 MB RAM).
 * Ported from A7 Flow Web Player: converts plain lyrics (from YouTube Music, LRCLIB plain,
 * Lyrics.ovh, or user-pasted text) into smoothly paced synced lines in <1ms using syllable
 * clusters, punctuation pauses, and stanza breaks — enabling smooth scrolling, Tap-to-Seek,
 * and 1-tap Sync Calibration with zero battery or RAM impact.
 */

import type { LyricLine, LyricsSource, ParsedLyrics } from './lrcParser';

export interface TextPaceOptions {
  trackKey: string;
  source?: LyricsSource;
  language?: string;
  fetchedAt?: number;
}

const ARABIC_RE = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/g;
const LATIN_VOWEL_GROUP_RE = /[aeiouyàâäéèêëîïôöùûüœæ]+/gi;
const CJK_RE = /[\u3040-\u30FF\u3400-\u9FFF\uAC00-\uD7AF]/g;

function estimateLineWeight(text: string): number {
  const clean = text.trim();
  if (!clean) return 0;

  const latinSyllables = (clean.match(LATIN_VOWEL_GROUP_RE) ?? []).length;
  const arabicChars = (clean.match(ARABIC_RE) ?? []).length;
  const cjkChars = (clean.match(CJK_RE) ?? []).length;

  const approxSyllables = Math.max(
    1,
    latinSyllables + arabicChars * 0.48 + cjkChars * 0.95
  );

  const commaCount = (clean.match(/[,،;؛]/g) ?? []).length;
  const stopCount = (clean.match(/[.!?؟…]/g) ?? []).length;
  return 3.2 + approxSyllables + commaCount * 0.65 + stopCount * 1.0;
}

export function alignPlainTextToTimeline(
  plainTextOrLines: string | readonly string[],
  durationSec: number,
  options: TextPaceOptions
): ParsedLyrics {
  const rawLines =
    typeof plainTextOrLines === 'string'
      ? plainTextOrLines.replace(/\r\n?/g, '\n').split('\n')
      : [...plainTextOrLines];

  const cleanLines: string[] = [];
  const stanzaPauseAfter: number[] = [];

  for (const rawLine of rawLines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      if (cleanLines.length > 0) {
        stanzaPauseAfter[cleanLines.length - 1] =
          (stanzaPauseAfter[cleanLines.length - 1] ?? 0) + 4.2;
      }
      continue;
    }
    if (
      /^\[(?:verse|chorus|bridge|intro|outro|pre-chorus|hook|refrain|couplet)[^\]]*\]$/i.test(
        trimmed
      )
    ) {
      if (cleanLines.length > 0) {
        stanzaPauseAfter[cleanLines.length - 1] =
          (stanzaPauseAfter[cleanLines.length - 1] ?? 0) + 4.8;
      }
      continue;
    }
    cleanLines.push(trimmed);
    stanzaPauseAfter.push(0);
  }

  const effectiveDurationSec =
    Number.isFinite(durationSec) && durationSec > 15
      ? durationSec
      : Math.max(30, cleanLines.length * 3.1);

  if (cleanLines.length === 0) {
    return {
      trackKey: options.trackKey,
      synced: false,
      hasWordTimings: false,
      instrumental: false,
      source: options.source ?? 'plain',
      lines: [],
      plainText: '',
      language: options.language,
      isEstimatedSync: false,
      fetchedAt: options.fetchedAt ?? Date.now(),
    };
  }

  const weights = cleanLines.map(estimateLineWeight);
  const totalWeight = weights.reduce(
    (acc, w, idx) => acc + w + (stanzaPauseAfter[idx] ?? 0),
    0
  );

  const introSec = Math.min(20, Math.max(4, effectiveDurationSec * 0.07));
  const outroSec = Math.min(18, Math.max(4, effectiveDurationSec * 0.06));
  const activeSpanSec = Math.max(10, effectiveDurationSec - introSec - outroSec);

  const lines: LyricLine[] = [];
  let cursor = 0;

  for (let i = 0; i < cleanLines.length; i++) {
    const startFrac = cursor / Math.max(1, totalWeight);
    cursor += weights[i];
    const endFrac = cursor / Math.max(1, totalWeight);
    cursor += stanzaPauseAfter[i] ?? 0;

    let startSec = introSec + startFrac * activeSpanSec;
    let endSec = introSec + endFrac * activeSpanSec;

    if (i > 0) {
      const prevStartSec = lines[i - 1].startMs / 1000;
      if (startSec < prevStartSec + 0.35) {
        startSec = prevStartSec + 0.35;
      }
    }
    if (endSec <= startSec + 0.65) {
      endSec = Math.min(effectiveDurationSec, startSec + 0.65);
    }

    lines.push({
      index: i,
      startMs: Math.round(startSec * 1000),
      endMs: Math.round(endSec * 1000),
      text: cleanLines[i],
    });
  }

  return {
    trackKey: options.trackKey,
    synced: true,
    hasWordTimings: false,
    instrumental: false,
    source: options.source ?? 'plain',
    lines,
    plainText: cleanLines.join('\n'),
    language: options.language,
    isEstimatedSync: true,
    fetchedAt: options.fetchedAt ?? Date.now(),
  };
}

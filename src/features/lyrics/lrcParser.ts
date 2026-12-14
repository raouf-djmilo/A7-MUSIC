/**
 * Fast, zero-dependency lyrics & YouTube transcript parser for A7 Music iOS/Android.
 * Parses LRC, Enhanced LRC, YouTube `fmt=json3` (including ASR auto-transcription),
 * WebVTT/SRT, and plain lyrics ONCE upon fetch into a sorted array ready for O(log N) binary search.
 */

export interface LyricWord {
  text: string;
  startMs: number;
  endMs: number;
}

export interface LyricLine {
  index: number;
  startMs: number;
  endMs: number;
  text: string;
  words?: LyricWord[];
}

export type LyricsSource =
  | 'lrclib'
  | 'youtube-captions'
  | 'youtube-asr'
  | 'youtube-music'
  | 'lyrics-ovh'
  | 'manual-studio'
  | 'plain';

export interface ParsedLyrics {
  trackKey: string;
  synced: boolean;
  hasWordTimings: boolean;
  instrumental: boolean;
  source: LyricsSource;
  lines: LyricLine[];
  plainText: string;
  language?: string;
  isLiveEstimated?: boolean;
  isEstimatedSync?: boolean;
  manualSelection?: boolean;
  offsetMs?: number;
  fetchedAt: number;
}

const LINE_TIMESTAMP_RE = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;
const ENHANCED_WORD_RE = /<(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?>([^<]*)/g;
const OFFSET_TAG_RE = /^\[offset\s*:\s*([+-]?\d+)\s*\]$/i;
const METADATA_TAG_RE = /^\[(ti|ar|al|au|by|length|re|ve|la|id)\s*:.*\]$/i;
const NOISE_ONLY_CAPTION_RE =
  /^(?:\[|\()(?:music|musique|música|applause|laughter|cheering|singing|instrumental|موسيقى|تصفيق|غناء)(?:\]|\))$/i;

function toMs(minutesStr: string, secondsStr: string, fracStr?: string): number {
  const mins = Number.parseInt(minutesStr, 10) || 0;
  const secs = Number.parseInt(secondsStr, 10) || 0;
  let ms = 0;
  if (fracStr) {
    if (fracStr.length === 1) ms = Number.parseInt(fracStr, 10) * 100;
    else if (fracStr.length === 2) ms = Number.parseInt(fracStr, 10) * 10;
    else ms = Number.parseInt(fracStr.slice(0, 3), 10);
  }
  return mins * 60_000 + secs * 1_000 + ms;
}

function parseVttTimestamp(raw: string): number {
  const cleaned = raw.trim().replace(',', '.');
  const parts = cleaned.split(':');
  if (parts.length === 3) {
    const hours = Number.parseInt(parts[0], 10) || 0;
    const mins = Number.parseInt(parts[1], 10) || 0;
    const [secStr, msStr = '0'] = parts[2].split('.');
    return hours * 3_600_000 + toMs(String(mins), secStr, msStr);
  }
  if (parts.length === 2) {
    const [secStr, msStr = '0'] = parts[1].split('.');
    return toMs(parts[0], secStr, msStr);
  }
  return 0;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, code) => String.fromCharCode(Number.parseInt(code, 10)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => String.fromCharCode(Number.parseInt(hex, 16)));
}

function stripTags(input: string): string {
  return decodeHtmlEntities(input.replace(/<[^>]+>/g, ''))
    .replace(/\s+/g, ' ')
    .trim();
}

function finalizeLines(
  rawLines: { startMs: number; endMs?: number; text: string; words?: LyricWord[] }[]
): { lines: LyricLine[]; hasWordTimings: boolean } {
  const sorted = rawLines
    .filter((entry) => entry.text.length > 0)
    .sort((a, b) => a.startMs - b.startMs);

  let hasWordTimings = false;
  const lines: LyricLine[] = sorted.map((entry, idx) => {
    const nextStart = sorted[idx + 1]?.startMs;
    const fallbackEnd =
      nextStart !== undefined && nextStart > entry.startMs
        ? nextStart
        : entry.startMs + 5_000;
    const endMs =
      entry.endMs !== undefined && entry.endMs > entry.startMs
        ? Math.min(
            entry.endMs,
            nextStart !== undefined && nextStart > entry.startMs ? nextStart : entry.endMs
          )
        : fallbackEnd;

    let words = entry.words;
    if (words && words.length > 0) {
      hasWordTimings = true;
      words = words.map((w, wi) => {
        const nextWordStart = words![wi + 1]?.startMs;
        const wEnd =
          w.endMs > w.startMs
            ? w.endMs
            : nextWordStart !== undefined && nextWordStart > w.startMs
              ? nextWordStart
              : endMs;
        return {
          text: w.text,
          startMs: w.startMs,
          endMs: Math.max(w.startMs + 80, wEnd),
        };
      });
    }

    return {
      index: idx,
      startMs: entry.startMs,
      endMs: Math.max(entry.startMs + 250, endMs),
      text: entry.text,
      ...(words && words.length > 0 ? { words } : {}),
    };
  });

  return { lines, hasWordTimings };
}

/**
 * Parses standard `[mm:ss.xx]` LRC and Enhanced LRC `<mm:ss.xx>` word-level timestamps.
 */
export function parseLrc(
  rawLrc: string,
  trackKey: string,
  source: LyricsSource = 'lrclib'
): ParsedLyrics {
  const rows = rawLrc.replace(/\r\n?/g, '\n').split('\n');
  let offsetMs = 0;

  const extracted: { startMs: number; text: string; words?: LyricWord[] }[] = [];

  for (const rawRow of rows) {
    const row = rawRow.trim();
    if (!row) continue;

    const offsetMatch = OFFSET_TAG_RE.exec(row);
    if (offsetMatch) {
      offsetMs = Number.parseInt(offsetMatch[1], 10) || 0;
      continue;
    }

    if (METADATA_TAG_RE.test(row)) continue;

    LINE_TIMESTAMP_RE.lastIndex = 0;
    const timestamps: number[] = [];
    let match: RegExpExecArray | null;
    let lastMatchEnd = 0;

    while ((match = LINE_TIMESTAMP_RE.exec(row)) !== null) {
      const ms = Math.max(0, toMs(match[1], match[2], match[3]) + offsetMs);
      timestamps.push(ms);
      lastMatchEnd = LINE_TIMESTAMP_RE.lastIndex;
    }

    if (timestamps.length === 0) continue;

    const remainder = row.slice(lastMatchEnd).trim();
    if (!remainder) continue;

    ENHANCED_WORD_RE.lastIndex = 0;
    const rawWords: { startMs: number; text: string }[] = [];
    let wMatch: RegExpExecArray | null;
    while ((wMatch = ENHANCED_WORD_RE.exec(remainder)) !== null) {
      const wText = wMatch[4].trim();
      if (!wText) continue;
      rawWords.push({
        startMs: Math.max(0, toMs(wMatch[1], wMatch[2], wMatch[3]) + offsetMs),
        text: wText,
      });
    }

    const cleanText =
      rawWords.length > 0
        ? rawWords.map((w) => w.text).join(' ').replace(/\s+/g, ' ').trim()
        : remainder.replace(/\s+/g, ' ').trim();

    if (!cleanText) continue;

    for (const startMs of timestamps) {
      const words: LyricWord[] | undefined =
        rawWords.length > 0
          ? rawWords.map((w, wi) => ({
              text: w.text,
              startMs: w.startMs,
              endMs: rawWords[wi + 1]?.startMs ?? w.startMs + 450,
            }))
          : undefined;
      extracted.push({ startMs, text: cleanText, words });
    }
  }

  const { lines, hasWordTimings } = finalizeLines(extracted);
  return {
    trackKey,
    synced: lines.length > 0,
    hasWordTimings,
    instrumental: false,
    source,
    lines,
    plainText: lines.map((l) => l.text).join('\n'),
    fetchedAt: Date.now(),
  };
}

/**
 * Parses WebVTT / SRT timed captions (deduplicates YouTube rolling auto-captions).
 */
export function parseVttOrSrt(
  raw: string,
  trackKey: string,
  source: LyricsSource = 'youtube-captions'
): ParsedLyrics {
  const normalized = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const blocks = normalized.split(/\n{2,}/);
  const extracted: { startMs: number; endMs?: number; text: string }[] = [];

  for (const block of blocks) {
    const blockLines = block
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    if (blockLines.length === 0) continue;
    if (blockLines[0].startsWith('WEBVTT') || blockLines[0].startsWith('NOTE')) continue;

    const arrowIdx = blockLines.findIndex((l) => l.includes('-->'));
    if (arrowIdx === -1) continue;

    const [startRaw, endRawWithSettings] = blockLines[arrowIdx].split('-->');
    if (!startRaw || !endRawWithSettings) continue;

    const startMs = parseVttTimestamp(startRaw);
    const endToken = endRawWithSettings.trim().split(/\s+/)[0] ?? '';
    const endMs = parseVttTimestamp(endToken);

    const payloadRaw = blockLines.slice(arrowIdx + 1).join(' ');
    const cleanText = stripTags(payloadRaw).replace(/^[♪♫\s]+|[♪♫\s]+$/g, '').trim();
    if (!cleanText || NOISE_ONLY_CAPTION_RE.test(cleanText)) continue;

    const prev = extracted[extracted.length - 1];
    if (prev && prev.text === cleanText && Math.abs(prev.startMs - startMs) < 1500) {
      prev.endMs = Math.max(prev.endMs ?? startMs, endMs);
      continue;
    }

    extracted.push({
      startMs,
      endMs: endMs > startMs ? endMs : undefined,
      text: cleanText,
    });
  }

  const { lines, hasWordTimings } = finalizeLines(extracted);
  return {
    trackKey,
    synced: lines.length > 0,
    hasWordTimings,
    instrumental: false,
    source,
    lines,
    plainText: lines.map((l) => l.text).join('\n'),
    fetchedAt: Date.now(),
  };
}

export interface YoutubeJson3Payload {
  events?: Array<{
    tStartMs?: number;
    dDurationMs?: number;
    segs?: Array<{ utf8?: string; tOffsetMs?: number }>;
  }>;
}

/**
 * Parses YouTube `fmt=json3` timed captions AND auto-generated ASR transcriptions.
 * Intelligently coalesces micro-fragments (common in YouTube ASR) into natural singing lines
 * while preserving exact millisecond alignment and stripping `[Music]` / `[Applause]` filler.
 */
export function parseYoutubeJson3(
  payload: YoutubeJson3Payload,
  trackKey: string,
  source: LyricsSource = 'youtube-captions',
  isAsr: boolean = false
): ParsedLyrics {
  const events = Array.isArray(payload?.events) ? payload.events : [];
  const extracted: { startMs: number; endMs?: number; text: string; words?: LyricWord[] }[] = [];

  for (const ev of events) {
    if (typeof ev.tStartMs !== 'number' || !Array.isArray(ev.segs) || ev.segs.length === 0) {
      continue;
    }

    const startMs = Math.max(0, Math.round(ev.tStartMs));
    const endMs =
      typeof ev.dDurationMs === 'number' && ev.dDurationMs > 0
        ? startMs + Math.round(ev.dDurationMs)
        : undefined;

    const words: LyricWord[] = [];
    const textParts: string[] = [];

    for (const seg of ev.segs) {
      const rawUtf8 = typeof seg.utf8 === 'string' ? seg.utf8 : '';
      const clean = decodeHtmlEntities(rawUtf8).replace(/\s+/g, ' ').trim();
      if (!clean || clean === '\n') continue;
      textParts.push(clean);

      if (typeof seg.tOffsetMs === 'number' && seg.tOffsetMs >= 0) {
        const wStart = startMs + Math.round(seg.tOffsetMs);
        words.push({ text: clean, startMs: wStart, endMs: wStart + 320 });
      }
    }

    const lineText = textParts
      .join(' ')
      .replace(/\s+/g, ' ')
      .replace(/^[♪♫\s]+|[♪♫\s]+$/g, '')
      .trim();
    if (!lineText || NOISE_ONLY_CAPTION_RE.test(lineText)) continue;

    const prev = extracted[extracted.length - 1];
    if (prev && prev.text === lineText && Math.abs(prev.startMs - startMs) < 1400) {
      prev.endMs = Math.max(prev.endMs ?? startMs, endMs ?? startMs);
      continue;
    }

    // Coalesce ultra-short adjacent ASR bursts (<22 chars & <1.2s gap) into crisp singable lines
    if (
      isAsr &&
      prev &&
      prev.text.length < 22 &&
      prev.text.length + lineText.length + 1 <= 54 &&
      startMs - (prev.endMs ?? prev.startMs) < 950 &&
      startMs - prev.startMs < 3200
    ) {
      prev.text = `${prev.text} ${lineText}`.trim();
      prev.endMs = endMs ?? startMs + 1200;
      if (prev.words && words.length > 0) {
        prev.words = [...prev.words, ...words];
      }
      continue;
    }

    extracted.push({
      startMs,
      endMs,
      text: lineText,
      words: words.length > 1 ? words : undefined,
    });
  }

  const { lines, hasWordTimings } = finalizeLines(extracted);
  return {
    trackKey,
    synced: lines.length > 0,
    hasWordTimings,
    instrumental: false,
    source: isAsr ? 'youtube-asr' : source,
    lines,
    plainText: lines.map((l) => l.text).join('\n'),
    fetchedAt: Date.now(),
  };
}

export function parsePlainLyrics(
  rawText: string,
  trackKey: string,
  source: LyricsSource = 'plain'
): ParsedLyrics {
  const textLines = rawText
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  const lines: LyricLine[] = textLines.map((text, index) => ({
    index,
    startMs: 0,
    endMs: 0,
    text,
  }));

  return {
    trackKey,
    synced: false,
    hasWordTimings: false,
    instrumental: false,
    source,
    lines,
    plainText: textLines.join('\n'),
    fetchedAt: Date.now(),
  };
}

/**
 * Pure O(log N) binary search returning the active lyric line index for `positionMs`,
 * or -1 before the first lyric line.
 */
export function findActiveLineIndex(lines: readonly LyricLine[], positionMs: number): number {
  const len = lines.length;
  if (len === 0) return -1;
  if (positionMs < lines[0].startMs) return -1;

  let lo = 0;
  let hi = len - 1;
  let best = -1;

  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (lines[mid].startMs <= positionMs) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  return best;
}

const INTRO_INTERLUDE_MIN_MS = 4_000;
const GAP_INTERLUDE_MIN_MS = 5_000;

/**
 * Detects intro silence (>4s) or mid-song instrumental breaks (>5s) for Apple Music pulsing dots.
 * Returns `-1` for intro, `lineIdx` for gap after `lineIdx`, or `null`.
 */
export function computeInterludeAfterIndex(
  lines: readonly LyricLine[],
  activeIdx: number,
  effectiveMs: number
): number | null {
  if (lines.length === 0) return null;

  if (activeIdx < 0) {
    const firstStart = lines[0].startMs;
    if (firstStart >= INTRO_INTERLUDE_MIN_MS && effectiveMs < firstStart - 250) {
      return -1;
    }
    return null;
  }

  const cur = lines[activeIdx];
  const next = lines[activeIdx + 1];
  if (!cur || !next) return null;

  const estimatedSpeechMs = Math.min(4_200, Math.max(1_800, cur.text.length * 65));
  const vocalEndMs =
    cur.words && cur.words.length > 0
      ? cur.words[cur.words.length - 1].endMs
      : Math.min(cur.endMs, cur.startMs + estimatedSpeechMs);

  const gapMs = next.startMs - vocalEndMs;
  if (gapMs >= GAP_INTERLUDE_MIN_MS && effectiveMs >= vocalEndMs && effectiveMs < next.startMs - 250) {
    return activeIdx;
  }

  return null;
}

export function isArabicDominantLine(text: string): boolean {
  const arMatches = text.match(/[\u0600-\u06FF]/g)?.length ?? 0;
  const latMatches = text.match(/[A-Za-z]/g)?.length ?? 0;
  return arMatches > 0 && arMatches >= latMatches;
}

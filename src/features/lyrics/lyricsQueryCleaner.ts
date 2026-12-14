/**
 * Smart Metadata Sanitizer, Arabic/Maghrebi Transliterator, and Strict Artist Identity Gate
 * (ported from A7 Flow Web Player for mobile RN/Expo with zero extra dependencies).
 */

export interface SanitizedLyricsQuery {
  displayQuery: string;
  cleanTitle: string;
  cleanArtist: string;
  artistWasNoisyChannel: boolean;
  isLive: boolean;
  languageHint?: string;
  fuzzyQueries: string[];
  scoringText: string;
}

const ARABIC_SCRIPT_RE = /[\u0600-\u06FF]/;
const LATIN_SCRIPT_RE = /[a-zA-Z]/;

const ARABIC_CHAR_MAP: Record<string, string> = {
  أ: 'a', إ: 'i', آ: 'a', ا: 'a', ى: 'a', ة: 'a',
  ب: 'b', ت: 't', ث: 'th', ج: 'j', ح: 'h', خ: 'kh',
  د: 'd', ذ: 'dh', ر: 'r', ز: 'z', س: 's', ش: 'sh',
  ص: 's', ض: 'd', ط: 't', ظ: 'z', ع: 'a', غ: 'gh',
  ف: 'f', ق: 'q', ك: 'k', ل: 'l', م: 'm', ن: 'n',
  ه: 'h', و: 'w', ي: 'y', ئ: 'y', ؤ: 'w', ء: '',
};

export function stripArabicDiacritics(input: string): string {
  return (input || '')
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/\s+/g, ' ')
    .trim();
}

export function transliterateArabicToLatin(input: string): string {
  const clean = stripArabicDiacritics(input);
  let out = '';
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    out += ARABIC_CHAR_MAP[ch] ?? ch;
  }
  return out.replace(/\s+/g, ' ').trim();
}

function normalizeMusicText(input: string): string {
  const base = ARABIC_SCRIPT_RE.test(input || '')
    ? transliterateArabicToLatin(input)
    : (input || '');
  return base
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function computeTokenSimilarity(a: string, b: string): number {
  const aTokens = normalizeMusicText(a).split(' ').filter((t) => t.length >= 2);
  const bTokens = normalizeMusicText(b).split(' ').filter((t) => t.length >= 2);
  if (aTokens.length === 0 || bTokens.length === 0) return 0;

  const setA = new Set(aTokens);
  const setB = new Set(bTokens);
  let hits = 0;
  for (const tok of setA) {
    if (setB.has(tok)) hits++;
  }
  return (2 * hits) / (setA.size + setB.size);
}

const GENERIC_CHANNEL_RE =
  /\b(?:mega\s*mix|music\s*mix|top\s*hits?|best\s*of|various\s*artists?|rai\s*(?:music|mix|hits|dz|club|tv|tube)|arabic\s*(?:music|songs?|hits?)|maghreb\s*music|dz\s*music|maroc\s*music|lyrics?\s*(?:channel|hub|video|tv|world)?|music\s*(?:tv|tube|world|channel|official|box|station|club|house|records?|prod(?:uction)?)|prod(?:uction)?s?|records?|entertainment|media|studios?|channel|officiel|official\s*channel|clips?\s*tv|dj\s*mix|non\s*stop|compilation|playlist|radio\s*fm)\b/i;

const LIVE_MARKER_RE =
  /\b(?:live(?:\s+(?:at|in|from|à|a|en|performance|version|session|concert|tour))?|en\s+direct|concert|unplugged|acoustic\s+session|tiny\s+desk|colors\s+show|festival|olympia|bercy|z[eé]nith|stage\s+version|live\s+in\s+\d{4})\b|(?:حفلة|حفل\s+مباشر|مباشر|لايف|على\s+المسرح|سهرة)/i;

const LIVE_STRIP_BRACKET_RE =
  /\s*[([【「]\s*(?:[^)\]】」]*\b(?:live|en\s+direct|concert|unplugged|session|festival|bercy|olympia|z[eé]nith)\b[^)\]】」]*|[^)\]】」]*(?:حفلة|مباشر|لايف|سهرة)[^)\]】」]*)[)\]】」]/gi;

const LIVE_STRIP_INLINE_RE =
  /\b(?:live\s+(?:performance|version|session|concert)|en\s+direct|unplugged|live)\b|(?:حفلة\s+مباشرة|حفل\s+مباشر|حفلة|مباشر|لايف)/gi;

const BRACKETED_NOISE_RE =
  /\s*[([【「]\s*(?:official\s*(?:music\s*)?(?:video|audio|lyric\s*video|visualizer|clip)|clip\s*officiel|video\s*oficial|videoclip\s*oficial|lyrics?|paroles?|audio|hd|4k|8k|hq|mv|remix|remaster(?:ed)?(?:\s*\d{4})?|explicit|clean|radio\s*edit|single\s*version|album\s*version|mega\s*mix|exclusiv(?:it[eé]|e)?|new\s*20\d{2}|20\d{2}|حصريا|حصرياً|فيديو\s*كليب|كليب\s*رسمي|كلمات|أغنية\s*جديدة|جديد\s*20\d{2})[^)\]】」]*[)\]】」]/gi;

const INLINE_NOISE_RE =
  /\b(?:official\s*(?:music\s*)?(?:video|audio|lyric\s*video|visualizer|clip)|clip\s*officiel|video\s*oficial|mega\s*mix|music\s*video|lyric\s*video|lyrics?|paroles?|full\s*audio|hq\s*audio|hd|4k|8k|hq|mv|vevo|exclusiv(?:it[eé]|e)?)\b/gi;

const ARABIC_NOISE_RE =
  /(?:فيديو\s*كليب\s*رسمي|فيديو\s*كليب|كليب\s*رسمي|أغنية\s*جديدة|اغنية\s*جديدة|حصرياً|حصريا|بالكلمات|مع\s*الكلمات|كلمات\s*الأغنية|كلمات|جديد\s*20\d{2}|نسخة\s*أصلية|صوت\s*فقط|ميجا\s*ميكس|ميغا\s*ميكس)/g;

const ARABIC_TITLE_AND_ARTIST_ALIASES: [RegExp, string][] = [
  [/(?:الشاب|شاب)\s+خالد/g, 'Cheb Khaled'],
  [/(?:الشاب|شاب)\s+حسني/g, 'Cheb Hasni'],
  [/(?:الشاب|شاب)\s+مامي/g, 'Cheb Mami'],
  [/(?:الشاب|شاب)\s+بلال/g, 'Cheb Bilal'],
  [/(?:الشاب|شاب)\s+نصرو/g, 'Cheb Nasro'],
  [/(?:الشاب|شاب)\s+عقيل/g, 'Cheb Akil'],
  [/سعد\s+لمجرد/g, 'Saad Lamjarred'],
  [/عمرو\s+دياب/g, 'Amr Diab'],
  [/نانسي\s+عجرم/g, 'Nancy Ajram'],
  [/كاظم\s+الساهر/g, 'Kadim Al Sahir'],
  [/أم\s+كلثوم|ام\s+كلثوم/g, 'Umm Kulthum'],
  [/زهير\s+بهاوي/g, 'Zouhair Bahaoui'],
  [/هاي\s+ولفي|هاي\s+والفي/g, 'Hay Welfi'],
  [/ولفي|والفي/g, 'Welfi'],
  [/عيش[ةه]|عايش[ةه]|عائش[ةه]/g, 'Aicha'],
  [/عبد\s*القادر/g, 'Abdel Kader'],
  [/يا\s*رايح/g, 'Ya Rayah'],
  [/سي\s*لا\s*في|سي\s*لافي/g, "C'est La Vie"],
  [/ديدي/g, 'Didi'],
  [/نبغيك/g, 'Nebghik'],
  [/بغيت/g, 'Bghit'],
  [/علاش/g, 'Alach'],
  [/ديما/g, 'Dima'],
  [/خلوني/g, 'Khalouni'],
  [/مزال|مازال/g, 'Mazal'],
  [/عمري/g, 'Omri'],
  [/قلبي/g, 'Galbi'],
  [/وهران/g, 'Oran'],
  [/المعلم/g, 'Lm3allem'],
  [/تملي\s*معاك/g, 'Tamally Maak'],
  [/نور\s*العين/g, 'Nour El Ein'],
  [/خالد/g, 'Khaled'],
  [/فيروز/g, 'Fairuz'],
  [/إليسا|اليسا/g, 'Elissa'],
  [/شيرين/g, 'Sherine'],
];

const MAGHREBI_PHONETIC_FIXES: [RegExp, string][] = [
  [/\b(?:shab|chab|chebb)\b/gi, 'Cheb'],
  [/\b(?:shaba|chaba|chebba)\b/gi, 'Cheba'],
  [/\b(?:khaled|khalid)\b/gi, 'Khaled'],
  [/\b(?:a[ïiî]cha|aisha|aysha|aycha|3icha)\b/gi, 'Aicha'],
  [/\b(?:hay\s+welfi|hai\s+welfi|hay\s+oulfi|hay\s+welphi|ha[iy]\s+w[ae]lfi)\b/gi, 'Hay Welfi'],
  [/\b(?:welfi|oulfi|walfi)\b/gi, 'Welfi'],
  [/\b(?:nbghyk|nabghik|nebghik|nbghik)\b/gi, 'Nebghik'],
  [/\b(?:nhebek|nhabek|nhbk)\b/gi, 'Nhebek'],
  [/\b(?:habibi|7abibi)\b/gi, 'Habibi'],
  [/\b(?:omri|3omri)\b/gi, 'Omri'],
  [/\b(?:galbi|9albi|kalbi)\b/gi, 'Galbi'],
  [/\b(?:didi)\b/gi, 'Didi'],
  [/\b(?:abdelkader|abdel\s+kader)\b/gi, 'Abdel Kader'],
  [/\b(?:c'?est\s+la\s+vie)\b/gi, "C'est La Vie"],
];

const NON_DISTINCTIVE_ARTIST_PREFIXES = new Set([
  'cheb', 'cheba', 'chab', 'shab', 'dj', 'mc', 'lil', 'little',
  'young', 'yung', 'big', 'the', 'el', 'al', 'la', 'le', 'les',
  'los', 'las', 'mr', 'mrs', 'ms', 'dr', 'sir', 'king', 'queen',
  'saint', 'st',
]);

function isGenericChannelName(rawArtist: string): boolean {
  const cleaned = (rawArtist || '')
    .replace(/\s*-\s*Topic$/i, '')
    .replace(/\s+VEVO$/i, '')
    .trim();
  if (!cleaned) return true;
  return GENERIC_CHANNEL_RE.test(cleaned);
}

function applyAliases(input: string): string {
  let out = input || '';
  for (const [re, replacement] of ARABIC_TITLE_AND_ARTIST_ALIASES) {
    out = out.replace(re, replacement);
  }
  for (const [re, replacement] of MAGHREBI_PHONETIC_FIXES) {
    out = out.replace(re, replacement);
  }
  return out;
}

function stripDiacriticsLower(input: string): string {
  return (input || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function normalizeArtistForGate(raw: string): string {
  const aliased = applyAliases(raw || '');
  const base = ARABIC_SCRIPT_RE.test(aliased)
    ? transliterateArabicToLatin(aliased)
    : stripDiacriticsLower(aliased);
  return base
    .replace(/\s*-\s*topic$/i, '')
    .replace(/\bvevo\b/gi, '')
    .replace(/\b(?:official|officiel|music|channel)\b/gi, '')
    .replace(/[^a-z0-9\s,&/+]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractDistinctiveArtistTokens(raw: string): string[] {
  const norm = normalizeArtistForGate(raw);
  const all = norm
    .replace(/[,&/+]/g, ' ')
    .split(' ')
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);
  const distinctive = all.filter((t) => !NON_DISTINCTIVE_ARTIST_PREFIXES.has(t));
  return distinctive.length > 0 ? distinctive : all;
}

function splitArtistCredits(raw: string): string[] {
  return (raw || '')
    .split(/\s*(?:,|&|\+|\/|\bx\b|\b×\b|\bfeat\.?\b|\bft\.?\b|\bfeaturing\b|\band\b|\bet\b|\bwith\b|\bavec\b|\bو\b|\bمع\b)\s*/i)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2);
}

function isEditDistanceAtMostOne(a: string, b: string): boolean {
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < la && j < lb) {
    if (a[i] === b[j]) {
      i++;
      j++;
    } else {
      edits++;
      if (edits > 1) return false;
      if (la > lb) i++;
      else if (lb > la) j++;
      else {
        i++;
        j++;
      }
    }
  }
  if (i < la || j < lb) edits++;
  return edits <= 1;
}

export function computeArtistMatchScore(targetArtist: string, candidateArtist: string): number {
  const targetNorm = normalizeArtistForGate(targetArtist);
  const candNorm = normalizeArtistForGate(candidateArtist);
  if (!targetNorm || !candNorm) return 0;
  if (targetNorm === candNorm) return 1;

  const targetParts = splitArtistCredits(targetArtist);
  const candParts = splitArtistCredits(candidateArtist);

  let best = 0;
  for (const tp of targetParts.length > 0 ? targetParts : [targetArtist]) {
    const tTokens = extractDistinctiveArtistTokens(tp);
    if (tTokens.length === 0) continue;
    const tCore = tTokens.join(' ');

    for (const cp of candParts.length > 0 ? candParts : [candidateArtist]) {
      const cTokens = extractDistinctiveArtistTokens(cp);
      if (cTokens.length === 0) continue;
      const cCore = cTokens.join(' ');
      if (tCore === cCore) return 1;

      const tSet = new Set(tTokens);
      const cSet = new Set(cTokens);
      let overlap = 0;
      for (const tok of tSet) {
        if (cSet.has(tok)) {
          overlap++;
        } else if (tok.length >= 5) {
          for (const cTok of cSet) {
            if (
              cTok.length >= 5 &&
              Math.abs(cTok.length - tok.length) <= 1 &&
              isEditDistanceAtMostOne(tok, cTok)
            ) {
              overlap += 0.9;
              break;
            }
          }
        }
      }

      if (overlap > 0) {
        const dice = (2 * overlap) / (tSet.size + cSet.size);
        const recall = overlap / tSet.size;
        const score = Math.max(dice, recall >= 0.9 ? 0.85 : 0);
        if (score > best) best = score;
      }
    }
  }
  return best;
}

function inferLanguageHint(rawTitle: string, rawArtist: string): string | undefined {
  const combined = `${rawTitle || ''} ${rawArtist || ''}`;
  if (ARABIC_SCRIPT_RE.test(combined)) {
    if (/\b(?:cheb|khaled|a[ïi]cha|c'est|en\s+direct|clip\s+officiel|avec|pour)\b/i.test(combined)) {
      return 'fr';
    }
    return 'ar';
  }
  if (/[éèêëàâçùûôîïœ]|(?:\b(?:en\s+direct|clip\s+officiel|avec|dans|pour|c'est|je\s+t'aime|mon\s+amour)\b)/i.test(combined)) {
    return 'fr';
  }
  if (/[ñ¿¡]|(?:\b(?:video\s+oficial|en\s+vivo|coraz[oó]n|contigo|siempre|noche|canci[oó]n)\b)/i.test(combined)) {
    return 'es';
  }
  if (/[ãõ]|(?:\b(?:ao\s+vivo|voc[eê]|cora[cç][aã]o|saudade|n[aã]o)\b)/i.test(combined)) {
    return 'pt';
  }
  return undefined;
}

function stripTitleNoise(raw: string, stripLive: boolean): string {
  let out = raw || '';
  if (stripLive) {
    out = out.replace(LIVE_STRIP_BRACKET_RE, ' ').replace(LIVE_STRIP_INLINE_RE, ' ');
  }
  return out
    .replace(BRACKETED_NOISE_RE, ' ')
    .replace(INLINE_NOISE_RE, ' ')
    .replace(ARABIC_NOISE_RE, ' ')
    .replace(/[#@]\S+/g, ' ')
    .replace(/\s*\.{2,}\s*$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripFeaturedTokens(raw: string): string {
  return raw
    .replace(/\s*(?:[([]\s*)?(?:feat\.?|ft\.?|featuring|with|avec|مع)\s+[^)\]]+[)\]]?/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanChannelSuffix(raw: string): string {
  return (raw || '')
    .replace(/\s*-\s*Topic$/i, '')
    .replace(/\s+VEVO$/i, '')
    .replace(/\s+Official$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function sanitizeTrackForLyrics(
  rawTitle: string,
  rawArtist: string
): SanitizedLyricsQuery {
  const isLive = LIVE_MARKER_RE.test(`${rawTitle || ''} ${rawArtist || ''}`);
  const languageHint = inferLanguageHint(rawTitle, rawArtist);

  const artistClean = cleanChannelSuffix(rawArtist || '');
  const artistNoisy = isGenericChannelName(artistClean);
  const trustedArtist = artistNoisy ? '' : applyAliases(artistClean);

  const rawSegments = (rawTitle || '')
    .split(/\s*(?:\|\||\|+|—|–|\s+-\s+|\s+\/\s+|•)\s*/)
    .map((seg) => seg.trim())
    .filter(Boolean);

  const arabicSegments: string[] = [];
  const latinSegments: string[] = [];

  for (const seg of rawSegments) {
    const cleaned = stripTitleNoise(seg, isLive);
    if (!cleaned || cleaned.length < 2) continue;
    const hasAr = ARABIC_SCRIPT_RE.test(cleaned);
    const hasLat = LATIN_SCRIPT_RE.test(cleaned);
    if (hasAr && !hasLat) {
      arabicSegments.push(cleaned);
    } else if (hasLat && !hasAr) {
      latinSegments.push(applyAliases(cleaned));
    } else if (hasAr && hasLat) {
      const arPart = cleaned.replace(/[a-zA-Z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
      const latPart = applyAliases(cleaned.replace(/[\u0600-\u06FF]+/g, ' ').replace(/\s+/g, ' ').trim());
      if (arPart.length >= 2) arabicSegments.push(arPart);
      if (latPart.length >= 2) latinSegments.push(latPart);
    }
  }

  let inferredArtist = trustedArtist;
  let inferredTitle = '';

  if (latinSegments.length >= 2) {
    if (!inferredArtist) {
      inferredArtist = latinSegments[0];
      inferredTitle = latinSegments[latinSegments.length - 1];
    } else {
      const nonArtistLat = latinSegments.filter(
        (seg) => computeArtistMatchScore(inferredArtist, seg) < 0.7
      );
      inferredTitle = nonArtistLat.join(' ') || latinSegments[latinSegments.length - 1];
    }
  } else if (latinSegments.length === 1) {
    inferredTitle = latinSegments[0];
  } else if (arabicSegments.length > 0) {
    if (!inferredArtist && arabicSegments.length >= 2) {
      inferredArtist = arabicSegments[0];
      inferredTitle = arabicSegments[arabicSegments.length - 1];
    } else {
      inferredTitle = arabicSegments[0];
    }
  }

  if (!inferredTitle) {
    inferredTitle = applyAliases(stripTitleNoise(rawTitle || '', isLive)) || (rawTitle || '').trim();
  }

  const aliasedTitle = applyAliases(inferredTitle);
  const coreTitle = stripFeaturedTokens(aliasedTitle) || aliasedTitle;
  const primaryArtist =
    stripFeaturedTokens(applyAliases(inferredArtist)).split(/[,&×+]/)[0]?.trim() ||
    applyAliases(inferredArtist);

  const fuzzyQueries: string[] = [];
  const pushQuery = (q: string) => {
    const clean = q.replace(/\s+/g, ' ').trim();
    if (clean.length < 2) return;
    if (!fuzzyQueries.some((ex) => ex.toLowerCase() === clean.toLowerCase())) {
      fuzzyQueries.push(clean);
    }
  };

  if (primaryArtist && coreTitle) {
    pushQuery(`${primaryArtist} ${coreTitle}`);
    if (/^khaled$/i.test(primaryArtist)) {
      pushQuery(`Cheb Khaled ${coreTitle}`);
    }
  }

  if (arabicSegments.length > 0) {
    const arJoined = arabicSegments.join(' ');
    const arAliased = applyAliases(arJoined);
    const arTranslit = ARABIC_SCRIPT_RE.test(arAliased)
      ? applyAliases(transliterateArabicToLatin(arAliased))
      : arAliased;
    if (arTranslit) {
      if (primaryArtist && !arTranslit.toLowerCase().includes(primaryArtist.toLowerCase())) {
        pushQuery(`${primaryArtist} ${arTranslit}`);
      }
      pushQuery(arTranslit);
    }
    pushQuery(stripArabicDiacritics(arJoined));
  }

  if (coreTitle && coreTitle.length >= 3) {
    pushQuery(coreTitle);
  }

  const displayQuery =
    (primaryArtist && coreTitle && !coreTitle.toLowerCase().includes(primaryArtist.toLowerCase())
      ? `${primaryArtist} ${coreTitle}`
      : coreTitle || primaryArtist || stripTitleNoise(rawTitle, isLive))
      .replace(/\s+/g, ' ')
      .trim();

  const scoringText = normalizeMusicText(
    [primaryArtist, coreTitle, ...latinSegments, ...arabicSegments.map(applyAliases)]
      .filter(Boolean)
      .join(' ')
  );

  return {
    displayQuery,
    cleanTitle: coreTitle,
    cleanArtist: primaryArtist,
    artistWasNoisyChannel: artistNoisy,
    isLive,
    languageHint,
    fuzzyQueries: fuzzyQueries.slice(0, 4),
    scoringText,
  };
}

export function scoreLyricsCandidate(
  candidate: {
    trackName?: string;
    name?: string;
    artistName?: string;
    duration?: number;
    syncedLyrics?: string | null;
    plainLyrics?: string | null;
    instrumental?: boolean;
  },
  query: SanitizedLyricsQuery,
  durationSec: number,
  options?: { enforceArtistGate?: boolean }
): number {
  if (!candidate.syncedLyrics && !candidate.plainLyrics && !candidate.instrumental) {
    return -1000;
  }

  const enforceGate = options?.enforceArtistGate ?? true;
  const candTitleRaw = candidate.trackName || candidate.name || '';
  const candArtistRaw = candidate.artistName || '';

  let artistSim = 0;
  const hasExpectedArtist = Boolean(query.cleanArtist) && !query.artistWasNoisyChannel;
  if (query.cleanArtist) {
    artistSim = computeArtistMatchScore(query.cleanArtist, candArtistRaw);
    if (enforceGate && hasExpectedArtist && artistSim < 0.45) {
      return -1000;
    }
    if (enforceGate && !hasExpectedArtist && artistSim < 0.4) {
      return -500;
    }
  }

  let score = 0;
  if (candidate.syncedLyrics) score += 34;
  else if (candidate.plainLyrics) score += 14;

  const candDur = typeof candidate.duration === 'number' ? candidate.duration : 0;
  if (durationSec > 15 && candDur > 0) {
    const diff = Math.abs(candDur - durationSec);
    if (query.isLive) {
      if (diff <= 10) score += 32;
      else if (diff <= 45) score += 24;
      else if (diff <= 75) score += 8;
      else score -= 18;
    } else {
      if (diff <= 3) score += 40;
      else if (diff <= 6) score += 30;
      else if (diff <= 14) score += 12;
      else if (diff <= 28) score -= 6;
      else score -= 34;
    }
  }

  const candTitleNorm = applyAliases(candTitleRaw);
  const candArtistNorm = applyAliases(candArtistRaw);
  const candCombined = `${candArtistNorm} ${candTitleNorm}`.trim();

  const titleSim = computeTokenSimilarity(candTitleNorm, query.cleanTitle);
  const combinedSim = computeTokenSimilarity(candCombined, query.scoringText);

  if (enforceGate && titleSim < 0.25 && combinedSim < 0.3) {
    return -500;
  }

  score += Math.round(titleSim * 36);
  score += Math.round(combinedSim * 28);
  score += Math.round(artistSim * 44);
  return score;
}

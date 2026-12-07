/**
 * Arabic & Maghrebi Transliteration & Music Text Normalizer
 *
 * Bridges spelling drift between Latinized Maghrebi/Arabic artist & track names
 * (e.g. "Cheb" / "Chab" / "الشاب", "Khaled" / "Khallad" / "خالد",
 * "Assala" / "Asala" / "أصالة", "Ouarda" / "Warda" / "وردة", "Chaba" / "الشابة")
 * to maximize Studio Master hit rate on YouTube Music Art Tracks & SoundCloud.
 */

const ARABIC_DIACRITICS_REGEX = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u0640]/g;

/**
 * Common Arabic & Maghrebi artist / honorific equivalences (bidirectional canonical groups).
 * The first entry is the canonical Latin lookup form; all entries map cleanly during search/scoring.
 */
const CANONICAL_PHRASE_MAP: Array<{ patterns: RegExp[]; latin: string; arabic?: string }> = [
  // Put feminine / longer phrases BEFORE shorter prefixes (الشابة before الشاب)
  { patterns: [/\b(cheba|chaba|shaba|chebba)\b/gi, /الشابه/g, /الشابة/g, /شابه/g, /شابة/g], latin: 'cheba', arabic: 'الشابة' },
  { patterns: [/\b(cheb|chab|shab|echab|el\s*cheb)\b/gi, /الشاب/g, /\bشاب\b/g], latin: 'cheb', arabic: 'الشاب' },
  { patterns: [/\b(khaled|khalid|khallad|khalad)\b/gi, /خالد/g], latin: 'khaled', arabic: 'خالد' },
  { patterns: [/\b(hasni|hassni|hasny)\b/gi, /حسني/g], latin: 'hasni', arabic: 'حسني' },
  { patterns: [/\b(bilal|billal|bilel)\b/gi, /بلال/g], latin: 'bilal', arabic: 'بلال' },
  { patterns: [/\b(mami|mammy)\b/gi, /مامي/g], latin: 'mami', arabic: 'مامي' },
  { patterns: [/\b(nasro|nassro|nasrou)\b/gi, /نصرو/g], latin: 'nasro', arabic: 'نصرو' },
  { patterns: [/\b(assala|asala|assalah|asalah)\b/gi, /اصاله/g, /اصالة/g, /أصالة/g, /أصاله/g], latin: 'assala', arabic: 'أصالة' },
  { patterns: [/\b(warda|ouarda|wardah)\b/gi, /ورده/g, /وردة/g], latin: 'warda', arabic: 'وردة' },
  { patterns: [/\b(amr\s*diab|amro\s*diab)\b/gi, /عمرو\s*دياب/g], latin: 'amr diab', arabic: 'عمرو دياب' },
  { patterns: [/\b(tamer\s*hosny|tamir\s*hosni)\b/gi, /تامر\s*حسني/g], latin: 'tamer hosny', arabic: 'تامر حسني' },
  { patterns: [/\b(elissa|elisa|ilissa)\b/gi, /اليسا/g, /إليسا/g], latin: 'elissa', arabic: 'إليسا' },
  { patterns: [/\b(sherine|shereen|shirin|cherine)\b/gi, /شيرين/g], latin: 'sherine', arabic: 'شيرين' },
  { patterns: [/\b(fayrouz|fairuz|feirouz|fairouz)\b/gi, /فيروز/g], latin: 'fairuz', arabic: 'فيروز' },
  { patterns: [/\b(kadim|kazem|kadhem)\b/gi, /كاظم/g], latin: 'kadim', arabic: 'كاظم' },
  { patterns: [/\b(saad\s*lamjarred|saad\s*lmjarred|lamjarred)\b/gi, /سعد\s*لمجرد/g], latin: 'saad lamjarred', arabic: 'سعد لمجرد' },
  { patterns: [/\b(soolking|solking|soulking)\b/gi, /سولكينغ/g, /سولكينج/g], latin: 'soolking', arabic: 'سولكينغ' },
  { patterns: [/\b(djalil\s*palermo|jalil\s*palermo)\b/gi, /جليل\s*باليرمو/g], latin: 'djalil palermo', arabic: 'جليل باليرمو' },
  { patterns: [/\b(didne|didine|didou)\s*canon\s*16\b/gi, /ديدين\s*كانون/g], latin: 'didine canon 16', arabic: 'ديدين كانون 16' },
  { patterns: [/\b(mohamed|mohammed|muhammad|mhamed|mohammad)\b/gi, /محمد/g], latin: 'mohamed', arabic: 'محمد' },
  { patterns: [/\b(abdel|abdelkader|abdul)\b/gi, /عبد\s*ال/g], latin: 'abdel', arabic: 'عبد ال' },
  { patterns: [/\b(youssef|yousef|yusuf)\b/gi, /يوسف/g], latin: 'youssef', arabic: 'يوسف' },
  { patterns: [/\b(hussein|hussain|hossein|houcine)\b/gi, /حسين/g], latin: 'hussein', arabic: 'حسين' },
  { patterns: [/\b(nassif|nasif)\b/gi, /ناصيف/g], latin: 'nassif', arabic: 'ناصيف' },
  { patterns: [/\b(nancy\s*ajram)\b/gi, /نانسي\s*عجرم/g], latin: 'nancy ajram', arabic: 'نانسي عجرم' },
  { patterns: [/\b(wael\s*kfoury|wael\s*kafoury)\b/gi, /وائل\s*كفوري/g], latin: 'wael kfoury', arabic: 'وائل كفوري' },
  { patterns: [/\b(ragheb\s*alama)\b/gi, /راغب\s*علامة/g, /راغب\s*علامه/g], latin: 'ragheb alama', arabic: 'راغب علامة' },
  { patterns: [/\b(umm\s*kulthum|oum\s*kalthoum|om\s*kalthoum)\b/gi, /ام\s*كلثوم/g, /أم\s*كلثوم/g], latin: 'umm kulthum', arabic: 'أم كلثوم' },
];

const ARABIC_CHAR_TO_LATIN: Record<string, string> = {
  ا: 'a',
  أ: 'a',
  إ: 'i',
  آ: 'a',
  ء: '',
  ؤ: 'o',
  ئ: 'i',
  ب: 'b',
  ت: 't',
  ث: 'th',
  ج: 'j',
  ح: 'h',
  خ: 'kh',
  د: 'd',
  ذ: 'dh',
  ر: 'r',
  ز: 'z',
  س: 's',
  ش: 'sh',
  ص: 's',
  ض: 'd',
  ط: 't',
  ظ: 'z',
  ع: 'a',
  غ: 'gh',
  ف: 'f',
  ق: 'q',
  ك: 'k',
  ل: 'l',
  م: 'm',
  ن: 'n',
  ه: 'h',
  ة: 'a',
  و: 'w',
  ي: 'i',
  ى: 'a',
  گ: 'g',
  ڨ: 'g',
  ڤ: 'v',
  پ: 'p',
  چ: 'ch',
};

export function hasArabicScript(input: string): boolean {
  return /[\u0600-\u06FF]/.test(input);
}

/**
 * Normalizes Arabic script orthography (removes tashkeel/tatweel, unifies alef/teh marbuta/alef maqsura).
 */
export function normalizeArabicScript(input: string): string {
  if (!input) return '';
  return input
    .replace(ARABIC_DIACRITICS_REGEX, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/گ|ڨ/g, 'ق')
    .replace(/ڤ/g, 'ف')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Strips noisy parenthetical suffixes from track/video titles while keeping meaningful words.
 */
export function stripMusicNoiseSuffixes(input: string): string {
  if (!input) return '';
  return input
    .replace(
      /\((?:official\s*(?:music\s*)?video|official\s*audio|lyric\s*video|lyrics?|audio|hd|4k|hq|visualizer|clip\s*officiel|vid[eé]o\s*officielle|feat\.?[^)]*|ft\.?[^)]*)\)/gi,
      ' '
    )
    .replace(
      /\[(?:official\s*(?:music\s*)?video|official\s*audio|lyric\s*video|lyrics?|audio|hd|4k|hq|visualizer|clip\s*officiel|feat\.?[^\]]*|ft\.?[^\]]*)\]/gi,
      ' '
    )
    .replace(
      /\b(?:official\s*music\s*video|official\s*video|official\s*audio|clip\s*officiel|audio\s*officiel|hq\s*audio)\b/gi,
      ' '
    )
    .replace(/\s*[-–—|•]+\s*topic\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Transliterates Arabic text into a clean phonetic Latin key.
 * Also applies Maghrebi/French orthographic folding (ou->w, ch->sh, dj->j, ph->f, double letters).
 */
export function toPhoneticLatinKey(input: string): string {
  if (!input) return '';
  let text = normalizeArabicScript(input).toLowerCase();

  // First substitute known canonical Arabic/Maghrebi artist phrases
  for (const entry of CANONICAL_PHRASE_MAP) {
    for (const pattern of entry.patterns) {
      text = text.replace(pattern, ` ${entry.latin} `);
    }
  }

  // Handle Arabic definite article "ال" -> "el "
  text = text.replace(/(^|\s)ال/g, '$1el ');

  // Transliterate remaining Arabic letters
  let out = '';
  for (const ch of text) {
    if (ARABIC_CHAR_TO_LATIN[ch] !== undefined) {
      out += ARABIC_CHAR_TO_LATIN[ch];
    } else {
      out += ch;
    }
  }

  // Normalize Latin accents & French/Maghrebi phonetic digraphs + Arabizi
  return out
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/([a-z])3([a-z])|3([a-z])/g, '$1a$2$3')
    .replace(/7([a-z])/g, 'h$1')
    .replace(/9([a-z])/g, 'q$1')
    .replace(/5([a-z])/g, 'kh$1')
    .replace(/\b(el|al|ul)[-\s]+/g, 'el ')
    .replace(/dj/g, 'j')
    .replace(/ou/g, 'w')
    .replace(/ch/g, 'sh')
    .replace(/ph/g, 'f')
    .replace(/kh/g, 'kh')
    .replace(/gh/g, 'gh')
    .replace(/y/g, 'i')
    .replace(/([a-z])\1+/g, '$1') // fold double consonants/vowels (Assala->Asala, Billal->Bilal)
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Generates an alternate Arabic-script query variant if input uses known Maghrebi/Arabic Latin names.
 */
export function buildAlternateArabicVariant(input: string): string | null {
  if (!input) return null;
  let transformed = input;
  let changed = false;

  for (const entry of CANONICAL_PHRASE_MAP) {
    if (!entry.arabic) continue;
    for (const pattern of entry.patterns) {
      if (pattern.test(transformed)) {
        pattern.lastIndex = 0;
        transformed = transformed.replace(pattern, entry.arabic);
        changed = true;
      }
      pattern.lastIndex = 0;
    }
  }

  return changed ? transformed.replace(/\s+/g, ' ').trim() : null;
}

/**
 * Generates an alternate Latinized variant if input has Arabic script or French/Maghrebi drift.
 */
export function buildCanonicalLatinVariant(input: string): string | null {
  if (!input) return null;
  let transformed = normalizeArabicScript(input);
  let changed = false;

  for (const entry of CANONICAL_PHRASE_MAP) {
    for (const pattern of entry.patterns) {
      if (pattern.test(transformed)) {
        pattern.lastIndex = 0;
        transformed = transformed.replace(pattern, entry.latin);
        changed = true;
      }
      pattern.lastIndex = 0;
    }
  }

  if (hasArabicScript(transformed)) {
    const phonetic = toPhoneticLatinKey(transformed);
    if (phonetic && phonetic !== input.toLowerCase().trim()) {
      return phonetic;
    }
  }

  const cleaned = transformed.replace(/\s+/g, ' ').trim();
  if (changed && cleaned.toLowerCase() !== input.toLowerCase().trim()) {
    return cleaned;
  }
  return null;
}

/**
 * Produces prioritized deduplicated search queries for music matching
 * (original cleaned + canonical Latin/Maghrebi + Arabic alternate).
 */
export function expandMusicSearchQueries(title: string, artist: string): string[] {
  const cleanTitle = stripMusicNoiseSuffixes(title);
  const cleanArtist = stripMusicNoiseSuffixes(artist);

  const primary = `${cleanArtist} ${cleanTitle}`.trim();
  const candidates: string[] = [];
  const seen = new Set<string>();

  const push = (q?: string | null) => {
    const trimmed = (q || '').replace(/\s+/g, ' ').trim();
    if (trimmed.length < 2) return;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push(trimmed);
  };

  push(primary);

  // Variant 2: Canonical Latinized artist + title (fixes Cheb/Chab/الشاب, Khaled/خالد, Assala/أصالة)
  const latinArtist = buildCanonicalLatinVariant(cleanArtist) || cleanArtist;
  const latinTitle = buildCanonicalLatinVariant(cleanTitle) || cleanTitle;
  push(`${latinArtist} ${latinTitle}`);

  // Variant 3: Arabic script variant if known artist was spelled in Latin
  const arArtist = buildAlternateArabicVariant(cleanArtist);
  if (arArtist) {
    push(`${arArtist} ${cleanTitle}`);
  }

  // Variant 4: Explicit phonetic key fallback when Arabic script is present
  if (hasArabicScript(primary)) {
    push(toPhoneticLatinKey(primary));
  }

  // Variant 5: Title + Topic hint for rare studio tracks
  if (cleanTitle.length >= 3 && cleanArtist.length >= 2) {
    push(`${cleanTitle} ${cleanArtist} audio`);
  }

  return candidates.slice(0, 4);
}

/**
 * Computes token overlap similarity [0..1] resilient to Arabic/Maghrebi transliteration drift.
 */
export function computeTransliteratedSimilarity(a: string, b: string): number {
  const normA = toPhoneticLatinKey(stripMusicNoiseSuffixes(a));
  const normB = toPhoneticLatinKey(stripMusicNoiseSuffixes(b));
  if (!normA || !normB) return 0;
  if (normA === normB) return 1;
  if (normA.includes(normB) || normB.includes(normA)) {
    const ratio = Math.min(normA.length, normB.length) / Math.max(normA.length, normB.length);
    return Math.max(0.75, ratio);
  }

  const tokensA = new Set(normA.split(' ').filter((w) => w.length >= 2));
  const tokensB = new Set(normB.split(' ').filter((w) => w.length >= 2));
  if (tokensA.size === 0 || tokensB.size === 0) return 0;

  let hits = 0;
  for (const token of tokensA) {
    if (tokensB.has(token)) {
      hits += 1;
      continue;
    }
    // Partial prefix match for minor Maghrebi vowel/ending variations (e.g. khalid vs khaled)
    for (const cand of tokensB) {
      if (token.length >= 4 && cand.length >= 4 && (token.startsWith(cand.slice(0, 4)) || cand.startsWith(token.slice(0, 4)))) {
        hits += 0.75;
        break;
      }
    }
  }

  const union = Math.max(tokensA.size, tokensB.size);
  return Math.min(1, hits / union);
}

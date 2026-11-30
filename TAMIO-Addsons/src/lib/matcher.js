// ============================================
// Shared Title & Release Matching Helpers
// ============================================
// Used by both scraper.js (topic matching) and torrent.js (multi-file pack matching)
// so word-level matching, sequel guards, and typo tolerance stay consistent.

const EDITION_WORDS = new Set([
  "trilogy",
  "triology",
  "collection",
  "complete",
  "series",
  "movie",
  "movies",
  "film",
  "films",
  "uncut",
  "uncensored",
  "extended",
  "remastered",
  "proper",
  "repack",
  "part",
  "edition",
  "imax",
  "hd",
  "true",
  "hq",
  "tamil",
  "dubbed",
  "multi",
  "lang",
]);

const STOPWORDS = new Set(["the", "a", "an", "of", "in", "on", "at", "and"]);

const SEQUEL_TOKENS = new Set([
  "2",
  "3",
  "4",
  "5",
  "6",
  "7",
  "8",
  "ii",
  "iii",
  "iv",
  "v",
  "vi",
]);

function normalizeWords(str) {
  return String(str || "")
    .replace(/\u00A0/g, " ")
    .toLowerCase()
    .replace(/\btriology\b/g, "trilogy")
    .replace(/['’]/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

/**
 * Simple Levenshtein edit distance for fuzzy word matching (transliterations).
 */
function levenshtein(a, b) {
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > 2) return 99;
  const dp = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + cost
      );
    }
  }
  return dp[m][n];
}

/**
 * Check if a query word matches a word in targetWords (exact or 1-char typo for long words).
 */
function findBestWordMatch(qWord, targetWords, usedIndices) {
  for (let i = 0; i < targetWords.length; i++) {
    if (usedIndices.has(i)) continue;
    if (targetWords[i] === qWord) return { index: i, quality: 1.0 };
  }
  // Fuzzy transliteration tolerance ONLY for words >= 5 chars starting with same letter
  if (qWord.length >= 5) {
    for (let i = 0; i < targetWords.length; i++) {
      if (usedIndices.has(i)) continue;
      const tw = targetWords[i];
      if (tw.length >= 5 && tw[0] === qWord[0] && levenshtein(qWord, tw) <= 1) {
        return { index: i, quality: 0.85 };
      }
    }
  }
  return null;
}

/**
 * Cut release/topic header before metadata markers (year, season, quality, language)
 * and extract clean title words, year range, and season range.
 */
function parseReleaseHeader(rawTitle) {
  let cleaned = String(rawTitle || "").replace(/\u00A0/g, " ").trim();

  // Strip site prefix (e.g. "www.1TamilMV.world - "), bracket tags, emojis/banners
  cleaned = cleaned.replace(/^www\.1tamilmv\.[a-z]+\s*[-–—]?\s*/i, "").trim();
  cleaned = cleaned.replace(/^(?:\[[^\]]+\]\s*)+/g, "");
  cleaned = cleaned.replace(/^[^\w(]+/, "").trim();
  cleaned = cleaned.replace(/^high\s+speed\s+download\s+links\s*/i, "").trim();

  // Extract year range e.g. (2008 - 2013) or (2011-2019)
  let minYear = null;
  let maxYear = null;
  const rangeMatch = cleaned.match(/\b(19\d{2}|20\d{2})\s*[-–to]+\s*(19\d{2}|20\d{2})\b/i);
  if (rangeMatch) {
    minYear = parseInt(rangeMatch[1], 10);
    maxYear = parseInt(rangeMatch[2], 10);
  } else {
    const yearMatch = cleaned.match(/(?:\(|\[|\b)(19\d{2}|20\d{2})(?:\)|\]|\b)/);
    if (yearMatch) {
      minYear = parseInt(yearMatch[1], 10);
      maxYear = minYear;
    }
  }

  // Extract season range e.g. S01 - S08, S01 to S08, Season 1, S01, S01E(01-08)
  let minSeason = null;
  let maxSeason = null;
  const sRange = cleaned.match(
    /(?:S|Season\s*)0?(\d{1,2})\s*(?:-|–|to)\s*(?:S|Season\s*)?0?(\d{1,2})\b/i
  );
  if (sRange) {
    minSeason = parseInt(sRange[1], 10);
    maxSeason = parseInt(sRange[2], 10);
  } else {
    const sSingle = cleaned.match(
      /\b(?:S0?(\d{1,2})(?=[\s._-]|E|\(|$)|Season\s*0?(\d{1,2})\b)/i
    );
    if (sSingle) {
      const s = parseInt(sSingle[1] || sSingle[2], 10);
      minSeason = s;
      maxSeason = s;
    }
  }

  // Cut title before metadata markers (year, season, quality, language, extension)
  let titlePart = cleaned.replace(/\.(?:mkv|mp4|avi|mov|m4v|ts|webm|wmv)$/i, "");
  const cutMarkers = [
    /\(\s*(?:19\d{2}|20\d{2})/,
    /\[\s*(?:19\d{2}|20\d{2}|S0?\d|4K|2160p|1080p|720p|480p|Tamil|Telugu|Hindi|English)/i,
    /\b(?:19\d{2}|20\d{2})\b/,
    /\b(?:S0?\d{1,2}(?:E0?\d{1,2})?|Season\s*0?\d{1,2}|Complete\s+Series|Complete\s+S0?\d)/i,
    /\b(?:2160p|4K|1080p|720p|480p|TRUE\s+WEB-DL|WEB-DL|WEBRip|HDRip|Blu-?Ray|BDRip|DVDRip|PreDVD|HDTS|HDCAM|IMAX|DSNP|AMZN|NF)\b/i,
    /\b(?:Tamil|Telugu|Hindi|English|Malayalam|Kannada)\b/i,
  ];

  let earliestCut = titlePart.length;
  for (const re of cutMarkers) {
    const m = titlePart.match(re);
    if (m && m.index > 0 && m.index < earliestCut) {
      earliestCut = m.index;
    }
  }
  titlePart = titlePart.slice(0, earliestCut);

  const words = normalizeWords(titlePart);

  return {
    words,
    minYear,
    maxYear,
    minSeason,
    maxSeason,
    isCollection: words.some(
      (w) => w === "trilogy" || w === "collection" || w === "complete"
    ),
  };
}

/**
 * Strictly match a parsed header against Cinemeta metadata + optional series season.
 * Returns { score, header } or null if rejected.
 */
function matchHeaderAgainstMeta(header, meta, context = {}) {
  if (!header || header.words.length === 0) return null;

  const { type = "movie", season = null } = context;
  const candidates = [meta.title];
  if (meta.originalTitle && meta.originalTitle !== meta.title) {
    candidates.push(meta.originalTitle);
  }

  let bestTitleMatch = null;

  for (const candidateTitle of candidates) {
    const qWords = normalizeWords(candidateTitle);
    if (qWords.length === 0) continue;

    const used = new Set();
    let matchedCount = 0;
    let fuzzyPenalty = 0;
    let missedLeadingArticle = false;
    let failedCoreWord = false;
    let skippedCollectionSequel = false;

    for (let qi = 0; qi < qWords.length; qi++) {
      const qw = qWords[qi];
      const match = findBestWordMatch(qw, header.words, used);
      if (match) {
        used.add(match.index);
        matchedCount++;
        if (match.quality < 1.0) fuzzyPenalty += 5;
      } else if (qi === 0 && STOPWORDS.has(qw) && qWords.length >= 2) {
        // Allow dropping leading "The" / "A" / "An"
        missedLeadingArticle = true;
      } else if (header.isCollection && SEQUEL_TOKENS.has(qw) && matchedCount >= 1) {
        // Allow sequel requests ("Iron Man 3") to match collection threads ("Iron Man Trilogy (2008-2013)"),
        // unless a trilogy explicitly excludes part 4+.
        const num = parseInt(qw, 10);
        if (header.words.includes("trilogy") && Number.isFinite(num) && num > 3) {
          failedCoreWord = true;
          break;
        }
        skippedCollectionSequel = true;
      } else {
        failedCoreWord = true;
        break;
      }
    }

    if (failedCoreWord || matchedCount === 0) continue;

    // Sequel / part number guard (e.g. "Iron Man" must not match "Iron Man 2/3";
    // "Iron Man 3" must not match "Iron Man" (2008);
    // for series, allow Season 2 threads titled "Title 2 ... S02")
    const qSequels = qWords.filter((w) => SEQUEL_TOKENS.has(w));
    const tSequels = header.words.filter((w) => SEQUEL_TOKENS.has(w));
    if (qSequels.length === 0 && tSequels.length > 0 && !header.isCollection) {
      const isMatchingSeasonSequel =
        type === "series" &&
        season != null &&
        tSequels.length === 1 &&
        parseInt(tSequels[0], 10) === season;
      if (!isMatchingSeasonSequel) continue;
    }
    if (qSequels.length > 0 && !skippedCollectionSequel) {
      const hasSameSequel = qSequels.every((s) => tSequels.includes(s));
      if (!hasSameSequel && !header.isCollection) continue;
    }

    // Extra unrelated words guard (blocks "The Odyssey of Destiny", "Leo Success Meet", etc.)
    const extraNonEditionWords = header.words.filter(
      (w, idx) => !used.has(idx) && !EDITION_WORDS.has(w)
    );
    if (
      extraNonEditionWords.length >= 2 ||
      (extraNonEditionWords.length > 0 && extraNonEditionWords.length >= qWords.length)
    ) {
      continue;
    }

    // Year check
    let yearBonus = 0;
    if (meta.year && header.minYear) {
      if (type === "movie") {
        if (meta.year < header.minYear - 1 || meta.year > header.maxYear + 1) {
          continue;
        }
        if (meta.year >= header.minYear && meta.year <= header.maxYear) {
          yearBonus = 35;
        } else {
          yearBonus = 15;
        }
      } else {
        // Series: Cinemeta year is premiere year; later seasons have newer years
        if (header.maxYear < meta.year - 1) continue;
        if (header.minYear === meta.year) yearBonus = 25;
      }
    }

    // Season check for series
    let seasonBonus = 0;
    if (type === "series" && season != null && header.minSeason != null) {
      if (season < header.minSeason || season > header.maxSeason) {
        continue;
      }
      if (header.minSeason === season && header.maxSeason === season) {
        seasonBonus = 35; // Exact season thread
      } else {
        seasonBonus = 20; // Multi-season pack covering requested season
      }
    }

    let score = 100 - fuzzyPenalty;
    if (
      extraNonEditionWords.length === 0 &&
      !header.isCollection &&
      !missedLeadingArticle
    ) {
      score += 40; // Exact clean title match
    } else if (missedLeadingArticle) {
      score += 20;
    }
    if (header.isCollection) {
      score -= 15; // Prefer dedicated single-movie / single-season threads within same tier
    }
    score += yearBonus + seasonBonus;

    if (!bestTitleMatch || score > bestTitleMatch.score) {
      bestTitleMatch = { score, header };
    }
  }

  return bestTitleMatch;
}

module.exports = {
  EDITION_WORDS,
  STOPWORDS,
  SEQUEL_TOKENS,
  normalizeWords,
  levenshtein,
  findBestWordMatch,
  parseReleaseHeader,
  matchHeaderAgainstMeta,
};

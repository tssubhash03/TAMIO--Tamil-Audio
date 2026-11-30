// ============================================
// 1TamilMV Scraper & Thread Parser (v5 — Direct CDN + Magnet Hybrid)
// ============================================
// Improvements in v5:
//   - Hybrid extraction: Direct CDN links ([DIRECT LINK] / file hosters) +
//     BitTorrent Magnet links (& paired .torrent attachment URLs)
//   - Prioritizes Official 1TamilMV posts (priority=true) so native magnets
//     and direct links always outrank community ad-shortener threads
//   - Searches base title fallback for sequels when only non-priority matches exist
//     (e.g. "Iron Man 3" finds "Iron Man Trilogy (2008-2013)")
//   - Reuses shared word/year/season matcher in src/lib/matcher.js

const cheerio = require("cheerio");
const { getSiteUrl } = require("./mirror");
const { getWithRetry } = require("../utils/http");
const {
  STOPWORDS,
  SEQUEL_TOKENS,
  parseReleaseHeader,
  matchHeaderAgainstMeta,
} = require("./matcher");
const { parseMagnetUri, formatBytes } = require("./torrent");
const logger = require("../utils/logger");

const NON_VIDEO_REGEX =
  /\b(flac|alac|itunes|mp3|320kbps|128kbps|full album|complete album|jukebox|success meet|audio launch|soundtracks?|bgm|ost)\b/i;
const VIDEO_HINT_REGEX =
  /\b(2160p|4k|1080p|720p|480p|360p|web-?dl|webrip|bluray|blu-ray|hdrip|bdrip|br-?rip|dvdrip|predvd|hdts|hdcam|mkv|mp4)\b/i;
const TAMIL_LANG_REGEX = /\btamil\b|\btam\b|தமிழ்/i;
const OTHER_LANG_REGEX =
  /\b(telugu|tel|hindi|hin|malayalam|mal|kannada|kan|english|eng|korean|kor|japanese|jap)\b|తెలుగు|हिन्दी|മലയാളം|ಕನ್ನಡ/i;

function slugify(s) {
  const base = String(s || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s-]+/g, " ")
    .trim()
    .replace(/\s+/g, "-")
    .slice(0, 80);
  return base || "t";
}

function isNonVideoTopic(title) {
  return NON_VIDEO_REGEX.test(title) && !VIDEO_HINT_REGEX.test(title);
}

/**
 * Inspect language tags in a topic title, release name, or CDN filename.
 * rank: 0 = Dedicated Tamil, 1 = Multi-Audio incl. Tamil, 2 = Unknown/Untagged, 3 = Non-Tamil only
 */
function classifyLanguage(text) {
  const raw = String(text || "").replace(/__/g, " + ").replace(/_/g, " ");
  // Strip release site tags & subtitle tags ("Eng Subs", "ESub") so they don't count as audio languages
  const cleaned = raw
    .replace(/www\.1tamilmv\.[a-z]+/gi, " ")
    .replace(/1tamilmv/gi, " ")
    .replace(/tamilmv/gi, " ");
  const audioText = cleaned.replace(
    /\b(?:eng(?:lish)?[\s_-]*subs?(?:titles?)?|[em]subs?)\b/gi,
    " "
  );

  const hasTamil = TAMIL_LANG_REGEX.test(audioText);
  const hasOther = OTHER_LANG_REGEX.test(audioText);
  const isMultiHint = /multi[- ]?(?:audio|lang)|dual[- ]?audio|original\s*audios?/i.test(
    audioText
  );
  const isDubbed = /tamil[\s_-]*dubbed/i.test(audioText);

  // Build readable language label
  let label = "";
  const bracketMatch = audioText.match(
    /[\[\(]([^\]\)]*(?:Tamil|Tam|Tel|Hin|Eng|Mal|Kan|தமிழ்)[^\]\)]*?)[\]\)]/i
  );
  if (bracketMatch) {
    label = bracketMatch[1].replace(/\s+/g, " ").trim();
  } else {
    const plusMatch = audioText.match(
      /((?:Tamil|Tam|Telugu|Tel|Hindi|Hin|Malayalam|Mal|Kannada|Kan|English|Eng)(?:\s*(?:\+|__|&)\s*(?:Tamil|Tam|Telugu|Tel|Hindi|Hin|Malayalam|Mal|Kannada|Kan|English|Eng))+)/i
    );
    if (plusMatch) {
      label = plusMatch[1].replace(/__/g, " + ").replace(/\s+/g, " ").trim();
    } else if (isDubbed) {
      label = "Tamil-Dubbed";
    } else if (hasTamil && !hasOther) {
      label = "Tamil";
    } else if (hasTamil && hasOther) {
      const langs = [];
      if (/\btamil\b|\btam\b|தமிழ்/i.test(audioText)) langs.push("Tamil");
      if (/\btelugu\b|\btel\b|తెలుగు/i.test(audioText)) langs.push("Telugu");
      if (/\bhindi\b|\bhin\b|हिन्दी/i.test(audioText)) langs.push("Hindi");
      if (/\bmalayalam\b|\bmal\b|മലയാളം/i.test(audioText)) langs.push("Malayalam");
      if (/\bkannada\b|\bkan\b|ಕನ್ನಡ/i.test(audioText)) langs.push("Kannada");
      if (/\benglish\b|\beng\b/i.test(audioText)) langs.push("English");
      label = langs.join(" + ") || "Tamil (Multi)";
    } else if (/multi[- ]?audio/i.test(audioText)) {
      label = "Multi-Audio";
    } else if (/\btelugu\b|\btel\b/i.test(audioText)) {
      label = "Telugu";
    } else if (/\bhindi\b|\bhin\b/i.test(audioText)) {
      label = "Hindi";
    } else if (/\bmalayalam\b|\bmal\b/i.test(audioText)) {
      label = "Malayalam";
    } else if (/\bkannada\b|\bkan\b/i.test(audioText)) {
      label = "Kannada";
    } else if (/\benglish\b|\beng\b/i.test(audioText)) {
      label = "English";
    }
  }

  let rank = 2;
  if (hasTamil && !hasOther) rank = 0;
  else if (hasTamil) rank = 1;
  else if (hasOther) rank = 3;
  else if (isMultiHint) rank = 2;

  return {
    label,
    hasTamil,
    isPureTamil: rank === 0,
    isMultiAudio: hasOther || isMultiHint,
    rank,
  };
}

/**
 * Strictly score how well a 1TamilMV topic matches the requested movie or series.
 * Returns null if the topic does NOT match (rejects wrong movies/seasons).
 */
function scoreTopicMatch(topic, meta, context = {}) {
  const rawTitle = topic.title || "";
  if (isNonVideoTopic(rawTitle)) return null;

  const header = parseReleaseHeader(rawTitle);
  const bestTitleMatch = matchHeaderAgainstMeta(header, meta, context);
  if (!bestTitleMatch) return null;

  // Add stream availability, official post priority, & strong Tamil language preference
  let totalScore = bestTitleMatch.score;
  const tLower = rawTitle.toLowerCase();

  if (topic.is_direct) totalScore += 150;
  else if (/download\s*\/\s*view\s*online|direct\s*download/i.test(tLower)) totalScore += 10;

  // Official TMV Moderator posts always contain native .torrent + MAGNET (and DIRECT LINK if direct)
  if (topic.priority) totalScore += 100;

  const langInfo = classifyLanguage(rawTitle);
  if (langInfo.rank === 0) totalScore += 400;
  else if (langInfo.rank === 1) totalScore += 320;
  else if (langInfo.rank === 2) totalScore += 20;
  else totalScore -= 400; // Explicitly non-Tamil (Telugu/Hindi/English-only)

  return totalScore;
}

/**
 * Generate sensible search queries when primary query fails, lacks official topics,
 * or has spelling differences.
 */
function getFallbackQueries(title) {
  const variants = [];

  // Strip subtitle after colon e.g. "Movie: Subtitle" -> "Movie"
  if (title.includes(":")) {
    variants.push(title.split(":")[0].trim());
  }

  // Strip trailing sequel token e.g. "Iron Man 3" -> "Iron Man" (finds collection/trilogy packs)
  const wordsRaw = title.trim().split(/\s+/);
  if (wordsRaw.length > 1 && SEQUEL_TOKENS.has(wordsRaw[wordsRaw.length - 1].toLowerCase())) {
    variants.push(wordsRaw.slice(0, -1).join(" "));
  }

  // Common Tamil transliteration differences
  const altered = title
    .replace(/rathiri/gi, "rathri")
    .replace(/theeran/gi, "thiran")
    .replace(/triology/gi, "trilogy")
    .trim();
  if (altered.toLowerCase() !== title.toLowerCase()) {
    variants.push(altered);
  }

  // First meaningful word (always filtered strictly through scoreTopicMatch!)
  const words = wordsRaw.filter((w) => !STOPWORDS.has(w.toLowerCase()));
  if (words.length > 1 && words[0].length >= 4) {
    variants.push(words[0]);
  }

  return [...new Set(variants)].filter((v) => v.toLowerCase() !== title.toLowerCase());
}

/**
 * Query 1TamilMV's search API.
 */
async function fetchSearchApi(siteUrl, query, direct, priority = 1, perPage = 50, page = 1) {
  const searchUrl = `${siteUrl}/search/api/search.php?q=${encodeURIComponent(
    query
  )}&direct=${direct}&priority=${priority}&sort=title_asc&page=${page}&per_page=${perPage}`;

  logger.info(
    `🔍 Searching: "${query}" (direct=${direct}, priority=${priority}${page > 1 ? `, page=${page}` : ""})`
  );
  const res = await getWithRetry(
    searchUrl,
    {
      timeout: 8000,
      headers: {
        Referer: `${siteUrl}/search/`,
        Accept: "application/json, text/plain, */*",
      },
    },
    2
  );

  return {
    results: res.data && Array.isArray(res.data.results) ? res.data.results : [],
    total: res.data && typeof res.data.total === "number" ? res.data.total : 0,
  };
}

/**
 * Search 1TamilMV for verified matching threads, ranked most-matched to least-matched.
 */
async function searchMovie(meta, context = {}) {
  const siteUrl = getSiteUrl();
  const title = meta.title;
  const byTid = new Map();

  const collect = (items) => {
    for (const r of items) {
      if (!byTid.has(r.tid)) byTid.set(r.tid, r);
    }
  };

  // Step 1: Query full catalog (direct=0 returns both direct=true and direct=false)
  let primaryTotal = 0;
  try {
    const res0 = await fetchSearchApi(siteUrl, title, 0, 1, 50, 1);
    collect(res0.results);
    primaryTotal = res0.total;
  } catch (err) {
    logger.warn(`Primary search "${title}" failed: ${err.message}`);
  }

  // If results overflowed 50 (e.g. long-running series), fetch page 2 and direct=1
  if (primaryTotal > 50) {
    const extraFetches = [fetchSearchApi(siteUrl, title, 0, 1, 50, 2)];
    const hasDirectAlready = [...byTid.values()].some((t) => t.is_direct);
    if (!hasDirectAlready) {
      extraFetches.push(fetchSearchApi(siteUrl, title, 1, 1, 50, 1));
    }
    const extraSettled = await Promise.allSettled(extraFetches);
    for (const s of extraSettled) {
      if (s.status === "fulfilled") collect(s.value.results);
    }
  }

  const scoreAll = () => {
    const verified = [];
    for (const topic of byTid.values()) {
      const score = scoreTopicMatch(topic, meta, context);
      if (score !== null) {
        const langInfo = classifyLanguage(topic.title || "");
        verified.push({
          tid: topic.tid,
          threadTitle: topic.title,
          threadUrl: `${siteUrl}/index.php?/forums/topic/${topic.tid}-${slugify(topic.title)}/`,
          score,
          isDirect: Boolean(topic.is_direct),
          isPriority: Boolean(topic.priority),
          langRank: langInfo.rank,
          hasTamil: langInfo.hasTamil,
          header: parseReleaseHeader(topic.title),
        });
      }
    }
    verified.sort((a, b) => b.score - a.score);
    return verified;
  };

  let matches = scoreAll();

  // Step 2: Try fallback queries when no verified official Tamil match exists yet
  // (e.g. "Iron Man 3" needing "Iron Man Trilogy" or "Suzhal: The Vortex" needing "Suzhal")
  const hasOfficialTamilMatch = matches.some(
    (m) => (m.isDirect || m.isPriority) && m.langRank <= 1
  );
  if (!hasOfficialTamilMatch) {
    const fallbacks = getFallbackQueries(title);
    for (const q of fallbacks) {
      try {
        const resFb = await fetchSearchApi(siteUrl, q, 0, 1, 50, 1);
        collect(resFb.results);
        matches = scoreAll();
        if (matches.some((m) => (m.isDirect || m.isPriority) && m.langRank <= 1)) break;
      } catch (err) {
        logger.warn(`Fallback search "${q}" failed: ${err.message}`);
      }
    }
  }

  if (matches.length === 0 && byTid.size === 0) {
    try {
      const resP0 = await fetchSearchApi(siteUrl, title, 0, 0, 50, 1);
      collect(resP0.results);
      matches = scoreAll();
    } catch (err) {
      logger.warn(`Priority=0 search "${title}" failed: ${err.message}`);
    }
  }

  logger.info(
    `✅ Verified ${matches.length} matching topic(s) out of ${byTid.size} scanned for "${title}"`
  );
  return matches;
}

function extractQuality(text) {
  const normalized = String(text || "").replace(/_/g, " ");
  const resMatch = normalized.match(/\b(2160p|4K|1080p|720p|480p|360p)\b/i);
  if (resMatch) return resMatch[1].toUpperCase();

  const srcMatch = normalized.match(
    /\b(TRUE WEB-DL|WEB-DL|WEBRip|HDRip|BluRay|BDRip|BR-?Rip|DVDRip|PreDVD|HDTS|HDCAM)\b/i
  );
  if (srcMatch) return srcMatch[1].toUpperCase();

  return "SD";
}

function extractLanguage(text, fallback = "Tamil") {
  const info = classifyLanguage(text);
  return info.label || fallback;
}

function extractSize(text) {
  const match = text.match(/(\d+(?:\.\d+)?\s*(?:GB|MB))/i);
  return match ? match[1].trim() : "";
}

function identifyDirectHoster(url) {
  if (!url) return null;
  const lc = url.toLowerCase();
  if (lc.includes("messycloud.")) return "MessyCloud";
  if (lc.includes("pixeldrain.com")) return "Pixeldrain";
  if (lc.includes("gofile.io")) return "Gofile";
  if (lc.includes("streamtape.")) return "Streamtape";
  if (lc.includes("hubcloud.") || lc.includes("hubdrive.")) return "HubCloud";
  return null;
}

function isViewOnlineHoster(url) {
  if (!url) return false;
  const lc = url.toLowerCase();
  return lc.includes("byseraguci.") && lc.includes("/e/");
}

function getPrecedingReleaseTag($, anchors, index) {
  let torrentUrl = null;
  let releaseText = "";
  let exactLength = 0;

  for (let back = 1; back <= 2 && index - back >= 0; back++) {
    const prev = $(anchors[index - back]);
    const prevHref = prev.attr("href") || "";
    const prevText = prev.text().trim();

    if (!torrentUrl && (prevHref.includes("attachment.php") || /\.torrent$/i.test(prevText))) {
      torrentUrl = prevHref;
    }

    if (prevHref.startsWith("magnet:")) {
      const parsed = parseMagnetUri(prevHref);
      if (parsed) {
        if (!releaseText && parsed.displayName) releaseText = parsed.displayName;
        if (!exactLength && parsed.exactLength) exactLength = parsed.exactLength;
      }
    }

    if (!releaseText && prevText.length > 15 && !/^direct\s*link$/i.test(prevText)) {
      releaseText = prevText.replace(/\.torrent$/i, "").trim();
    }
  }

  return { torrentUrl, releaseText, exactLength };
}

/**
 * Parse a verified topic page and extract direct links, magnet links (paired with
 * their .torrent attachment URLs for pack fileIdx resolution), and View-Online links.
 */
async function parseThread(topic, context = {}) {
  const { threadUrl, threadTitle, score: topicScore, isPriority = false, header = null } = topic;
  const { type = "movie", season = null, episode = null } = context;

  try {
    logger.info(`📄 Fetching topic (score ${topicScore}): ${threadUrl}`);
    const res = await getWithRetry(threadUrl, { timeout: 8000 }, 2);
    const $ = cheerio.load(res.data);

    const post = $(
      '[data-role="commentContent"], .cPost_contentWrap, .ipsType_richText'
    ).first();
    const scope = post.length > 0 ? post : $("body");
    const anchors = scope.find("a").toArray();

    const entries = [];
    const seenUrls = new Set();
    const seenHashes = new Set();

    for (let i = 0; i < anchors.length; i++) {
      const el = anchors[i];
      const text = $(el).text().trim();
      const href = $(el).attr("href");
      if (!href) continue;

      const isHttp = href.startsWith("http");
      const isMagnet = /^magnet:\?/i.test(href);
      if (!isHttp && !isMagnet) continue;

      const isDirectBtn = isHttp && /^direct\s*link$/i.test(text);
      const directHoster = isHttp ? identifyDirectHoster(href) : null;
      const isViewOnline = isHttp && isViewOnlineHoster(href);

      if (!isDirectBtn && !directHoster && !isViewOnline && !isMagnet) continue;
      if (seenUrls.has(href)) continue;
      seenUrls.add(href);

      let infoHash = null;
      let trackers = [];
      let torrentUrl = null;
      let releaseText = "";
      let exactLength = 0;

      if (isMagnet) {
        const parsedMagnet = parseMagnetUri(href);
        if (!parsedMagnet || !parsedMagnet.infoHash) continue;
        if (seenHashes.has(parsedMagnet.infoHash)) continue;
        seenHashes.add(parsedMagnet.infoHash);

        infoHash = parsedMagnet.infoHash;
        trackers = parsedMagnet.trackers;
        exactLength = parsedMagnet.exactLength || 0;
        const tag = getPrecedingReleaseTag($, anchors, i);
        torrentUrl = tag.torrentUrl;
        releaseText = parsedMagnet.displayName || tag.releaseText;
      } else if (isDirectBtn) {
        const tag = getPrecedingReleaseTag($, anchors, i);
        releaseText = tag.releaseText;
        exactLength = tag.exactLength || 0;
      }

      const infoSource = releaseText || threadTitle;

      // For series with episode number, skip clearly mismatched single-episode links
      // (multi-episode packs like S01 EP(01-10) pass through for .torrent fileIdx selection)
      if (type === "series" && season != null && episode != null) {
        const epMatch = infoSource.match(
          /S0?(\d{1,2})\s*E(?:P)?0?(\d{1,2})(?!\s*[-–to])/i
        );
        if (epMatch) {
          const fileSeason = parseInt(epMatch[1], 10);
          const fileEp = parseInt(epMatch[2], 10);
          if (fileSeason !== season || fileEp !== episode) continue;
        }
      }

      const quality = extractQuality(infoSource);
      const langRelease = classifyLanguage(infoSource);
      const langThread = classifyLanguage(threadTitle);
      const langInfo = langRelease.label ? langRelease : langThread;
      const language = langInfo.label || "Tamil";
      const size = extractSize(infoSource) || formatBytes(exactLength);
      const entryType = isDirectBtn || directHoster ? "direct" : isMagnet ? "magnet" : "external";

      entries.push({
        entryType,
        quality,
        language,
        langRank: langInfo.rank,
        hasTamil: langInfo.hasTamil,
        size,
        exactLength,
        topicScore,
        topicPriority: Boolean(isPriority),
        topicHeader: header,
        directLinkUrl: isDirectBtn ? href : null,
        hosterUrl: directHoster ? href : null,
        hosterName: directHoster,
        infoHash,
        trackers,
        torrentUrl,
        magnetUrl: isMagnet ? href : null,
        externalPageUrl: isViewOnline ? href : null,
        releaseName: infoSource.substring(0, 140),
        threadTitle,
        threadUrl,
      });
    }

    const directCount = entries.filter((e) => e.entryType === "direct").length;
    const magnetCount = entries.filter((e) => e.entryType === "magnet").length;
    logger.info(
      `✅ Parsed ${directCount} direct + ${magnetCount} magnet + ${entries.length - directCount - magnetCount} ext link(s) from "${threadTitle.substring(0, 50)}..."`
    );
    return entries;
  } catch (err) {
    logger.error(`Failed to parse topic ${threadUrl}: ${err.message}`);
    return [];
  }
}

/**
 * Score an individual parsed entry for final most-to-least-matched sorting.
 */
function scoreEntry(entry) {
  const prefQualities = (process.env.PREFERRED_QUALITIES || "1080p,720p,4K,2160p")
    .split(",")
    .map((q) => q.trim().toUpperCase());

  let score = entry.topicScore * 10;

  // Tamil language always takes top precedence over non-Tamil alternatives
  if (entry.langRank === 0) score += 4000;
  else if (entry.langRank === 1) score += 3200;
  else if (entry.langRank === 2) score += 200;
  else score -= 4000;

  // Within the same language availability, Direct CDN outranks P2P Magnet & View Online
  if (entry.directLinkUrl || entry.hosterUrl) {
    score += 2000;
  } else if (entry.infoHash) {
    score += 700 + (entry.topicPriority ? 80 : 0);
  }

  // Quality preference bonus
  const qualUpper = (entry.quality || "").toUpperCase();
  const qualIdx = prefQualities.indexOf(qualUpper);
  if (qualIdx !== -1) {
    score += (prefQualities.length - qualIdx) * 20;
  } else if (qualUpper === "480P") {
    score += 5;
  }

  return score;
}

/**
 * Search and parse verified matching topics, prioritizing official Tamil releases first
 * and returning all available Direct CDN, P2P Magnet, and fallback links.
 */
async function scrapeMovie(meta, context = {}) {
  const topics = await searchMovie(meta, context);
  if (topics.length === 0) {
    logger.warn(`No matching topics found on 1TamilMV for "${meta.title} (${meta.year})"`);
    return [];
  }

  const maxStreams = parseInt(process.env.MAX_STREAMS || "20", 10) || 20;
  const tamilTopics = topics.filter((t) => t.langRank <= 1);
  const ambiguousTopics = topics.filter((t) => t.langRank === 2);
  const nonTamilTopics = topics.filter((t) => t.langRank === 3);

  // When official Tamil / Multi-Tamil topics exist, focus strictly on Tamil-compatible threads first
  // so Telugu-only / Hindi-only threads aren't mixed in; fall back to non-Tamil only if needed.
  const buildTopicPool = (list) => {
    const official = list.filter((t) => t.isDirect || t.isPriority);
    const viewOnline = list.filter(
      (t) => !t.isDirect && !t.isPriority && /view\s*online/i.test(t.threadTitle || "")
    );
    if (official.length > 0) {
      return [...official.slice(0, 6), ...viewOnline.slice(0, 1)];
    }
    const others = list.filter(
      (t) => !t.isDirect && !t.isPriority && !/view\s*online/i.test(t.threadTitle || "")
    );
    return [...viewOnline.slice(0, 2), ...others.slice(0, 3)];
  };

  const primaryPool = buildTopicPool(
    tamilTopics.length > 0 ? [...tamilTopics, ...ambiguousTopics] : topics
  );

  const scanTopics = async (pool) => {
    const collected = [];
    for (let i = 0; i < pool.length; i += 2) {
      const batch = pool.slice(i, i + 2);
      const parsedGroups = await Promise.all(
        batch.map((t) => parseThread(t, context))
      );
      collected.push(...parsedGroups.flat());

      const directCount = collected.filter((e) => e.directLinkUrl || e.hosterUrl).length;
      const magnetCount = collected.filter((e) => e.infoHash).length;

      // Once all direct/priority topics in pool are processed and we have plenty of links, stop early
      const remainingHasPriorityOrDirect = pool
        .slice(i + 2)
        .some((t) => t.isDirect || t.isPriority);
      if (!remainingHasPriorityOrDirect && directCount + magnetCount >= maxStreams) {
        break;
      }
      if (directCount >= maxStreams && !remainingHasPriorityOrDirect) {
        break;
      }
    }
    return collected;
  };

  let allEntries = await scanTopics(primaryPool);

  // Graceful fallback: if Tamil topics had 0 playable links, check remaining non-Tamil topics
  const hasPlayablePrimary = allEntries.some(
    (e) => e.directLinkUrl || e.hosterUrl || e.infoHash || e.externalPageUrl
  );
  if (!hasPlayablePrimary && tamilTopics.length > 0 && nonTamilTopics.length > 0) {
    allEntries = await scanTopics(buildTopicPool(nonTamilTopics));
  }

  allEntries.sort((a, b) => scoreEntry(b) - scoreEntry(a));

  logger.info(
    `📦 Ranked ${allEntries.length} total link(s) across verified topic(s)`
  );
  return allEntries;
}

module.exports = {
  searchMovie,
  parseThread,
  scrapeMovie,
  scoreTopicMatch,
  parseTopicHeader: parseReleaseHeader,
  classifyLanguage,
  extractQuality,
  extractLanguage,
  extractSize,
};

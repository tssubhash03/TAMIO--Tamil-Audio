// ============================================
// Stream Route — /stream/:type/:id.json (v5 — Direct + Magnet Hybrid)
// ============================================
// Resolves IMDb ID -> searches 1TamilMV with strict title/year/season matching ->
// resolves direct CDN links and P2P magnet torrents (with exact pack fileIdx &
// live UDP seeder counts) -> returns ranked Stremio/Nuvio streams.

const express = require("express");
const router = express.Router();
const { resolveMetadata } = require("../lib/cinemeta");
const {
  scrapeMovie,
  classifyLanguage,
  extractQuality,
  extractSize,
} = require("../lib/scraper");
const {
  HEALTHY_PUBLIC_TRACKERS,
  DEAD_TRACKER_HOSTS,
  fetchTorrentMetadata,
  selectFileFromTorrent,
  scrapeSeeders,
  formatBytes,
} = require("../lib/torrent");
const extractors = require("../lib/extractors");
const cache = require("../lib/cache");
const logger = require("../utils/logger");

function getMaxStreams() {
  const n = parseInt(process.env.MAX_STREAMS || "20", 10);
  return Number.isFinite(n) && n > 0 ? Math.min(n, 30) : 20;
}

const MULTI_EP_PACK_REGEX =
  /S0?\d{1,2}\s*[-–to]+\s*S0?\d{1,2}|\bEP?\s*\(?\d+\s*[-–]\s*\d+/i;

function pickBestLangInfo(text, entry) {
  const parsed = classifyLanguage(text);
  const entryLang = entry.language || "Tamil";
  const entryRank = Number.isInteger(entry.langRank) ? entry.langRank : 2;
  const entryHasTamil = typeof entry.hasTamil === "boolean" ? entry.hasTamil : true;

  if (!parsed.label) {
    return { label: entryLang, rank: entryRank, hasTamil: entryHasTamil };
  }
  // Keep richer multi-language info from 1TamilMV when CDN filename strips other language tokens
  if (
    entryHasTamil &&
    parsed.hasTamil &&
    entry.langRank === 1 &&
    parsed.rank === 0 &&
    entryLang.length > parsed.label.length
  ) {
    return { label: entryLang, rank: entryRank, hasTamil: true };
  }
  return { label: parsed.label, rank: parsed.rank, hasTamil: parsed.hasTamil };
}

/**
 * Resolve a single direct/hoster entry into a Nuvio/Stremio HTTP stream object.
 */
async function resolveDirectEntry(entry) {
  const targetUrl = entry.directLinkUrl || entry.hosterUrl;
  try {
    const result = await extractors.extract(entry.hosterName || null, targetUrl);
    if (result && result.directUrl) {
      const rawName = decodeURIComponent(result.directUrl).split("?")[0].split("/").pop();
      const filename = rawName.replace(/_/g, " ");

      const q =
        extractQuality(filename) !== "SD"
          ? extractQuality(filename)
          : entry.quality || "SD";
      const langInfo = pickBestLangInfo(rawName, entry);
      const sz = extractSize(filename) || entry.size || formatBytes(entry.exactLength) || "";

      const behaviorHints = {
        notWebReady: false,
        proxyHeaders: result.headers ? { request: result.headers } : undefined,
      };
      if (rawName) behaviorHints.filename = rawName;
      if (entry.exactLength > 0) behaviorHints.videoSize = entry.exactLength;

      return {
        name: "TAMIO 🎬",
        title: `${langInfo.label} | ${q}${sz ? " | " + sz : ""}\n⚡ Direct High-Speed CDN Play`,
        url: result.directUrl,
        behaviorHints,
        _tier: 0,
        _seeders: 0,
        _langRank: langInfo.rank,
        _hasTamil: langInfo.hasTamil,
      };
    }
  } catch (err) {
    logger.warn(`Extraction error for ${targetUrl}: ${err.message}`);
  }
  return null;
}

function buildHealthySources(workingTrackers, mergedTrackers) {
  const candidates = [
    ...(workingTrackers || []),
    ...(mergedTrackers || []),
    ...HEALTHY_PUBLIC_TRACKERS,
  ];
  const seenTr = new Set();
  const clean = [];

  for (const tr of candidates) {
    if (!tr || !/^(udp|http|https):\/\//i.test(tr)) continue;
    try {
      const u = new URL(tr);
      if (DEAD_TRACKER_HOSTS.has(u.host)) continue;
    } catch {
      continue;
    }
    if (seenTr.has(tr)) continue;
    seenTr.add(tr);
    clean.push(`tracker:${tr}`);
    if (clean.length >= 18) break;
  }
  return clean;
}

/**
 * Resolve a magnet entry, downloading its paired .torrent metadata when available
 * to pick exact fileIdx inside trilogy/series packs and scrape live UDP seeders.
 */
async function resolveMagnetEntry(entry, context) {
  const { type = "movie", meta = null, season = null, episode = null } = context;

  let fileIdx;
  let fileName = "";
  let fileSize = entry.exactLength || 0;
  let mergedTrackers = [...(entry.trackers || [])];

  const isPackHint =
    (entry.topicHeader && entry.topicHeader.isCollection) ||
    (type === "series" &&
      episode != null &&
      (MULTI_EP_PACK_REGEX.test(entry.releaseName || "") ||
        MULTI_EP_PACK_REGEX.test(entry.threadTitle || "")));

  // Only download .torrent metadata when needed to pick exact fileIdx inside a pack
  // (avoids unnecessary 1TamilMV attachment requests for single-movie torrents).
  let torrentMeta = null;
  if (entry.torrentUrl && isPackHint) {
    torrentMeta = await fetchTorrentMetadata(entry.torrentUrl);
  }

  if (torrentMeta) {
    if (Array.isArray(torrentMeta.trackers) && torrentMeta.trackers.length > 0) {
      mergedTrackers = [...new Set([...torrentMeta.trackers, ...mergedTrackers])];
    }

    const selected = selectFileFromTorrent(torrentMeta, {
      type,
      meta,
      season,
      episode,
      topicHeader: entry.topicHeader,
    });

    if (!selected) {
      logger.debug(
        `Skipping magnet pack "${entry.releaseName}" — no matching file for ${type} (${meta?.title})`
      );
      return null;
    }

    fileIdx = selected.fileIdx;
    fileName = selected.fileName || "";
    fileSize = selected.fileSize || fileSize || 0;
  } else if (isPackHint) {
    // Without .torrent metadata we cannot safely pick the exact movie/episode inside a multi-file pack
    logger.debug(
      `Skipping pack magnet without .torrent metadata: "${entry.releaseName}"`
    );
    return null;
  } else if (entry.releaseName && /\.(?:mkv|mp4|avi|mov|m4v|webm)$/i.test(entry.releaseName)) {
    fileName = entry.releaseName;
  }

  const scrape = await scrapeSeeders(entry.infoHash, mergedTrackers, 1500);
  const sources = buildHealthySources(scrape.workingTrackers, mergedTrackers);

  const infoSource = fileName || entry.releaseName || entry.threadTitle || "";
  const q =
    extractQuality(infoSource) !== "SD"
      ? extractQuality(infoSource)
      : entry.quality || "SD";
  const langInfo = pickBestLangInfo(infoSource, entry);
  const displaySize = formatBytes(fileSize) || entry.size || "";
  const seederLabel = scrape.responded ? ` | 👤 ${scrape.seeders} seeders` : "";
  const fileLine =
    fileName && fileIdx !== undefined
      ? `\n📁 ${fileName.substring(0, 90)}`
      : "";

  const behaviorHints = {
    notWebReady: true,
    bingeGroup: `tamio-magnet-${q.toLowerCase()}`,
  };
  if (fileName) behaviorHints.filename = fileName;
  if (fileSize > 0) behaviorHints.videoSize = fileSize;

  return {
    name: "TAMIO 🧲",
    title: `${langInfo.label} | ${q}${displaySize ? " | " + displaySize : ""}${seederLabel}\n🧲 P2P Magnet Torrent (Stremio / Debrid)${fileLine}`,
    infoHash: entry.infoHash,
    ...(fileIdx !== undefined ? { fileIdx } : {}),
    ...(sources.length > 0 ? { sources } : {}),
    behaviorHints,
    _tier: 1,
    _seeders: scrape.responded ? scrape.seeders : -1,
    _langRank: langInfo.rank,
    _hasTamil: langInfo.hasTamil,
  };
}

/**
 * Resolve a single scraped entry into a Stremio/Nuvio stream object.
 */
async function resolveEntryToStream(entry, context = {}) {
  if (entry.directLinkUrl || entry.hosterUrl) {
    return resolveDirectEntry(entry);
  }

  if (entry.infoHash) {
    return resolveMagnetEntry(entry, context);
  }

  if (entry.externalPageUrl) {
    const langRank = Number.isInteger(entry.langRank) ? entry.langRank : 2;
    const hasTamil = typeof entry.hasTamil === "boolean" ? entry.hasTamil : true;
    return {
      name: "TAMIO 🌐",
      title: `${entry.language || "Tamil"} | ${entry.quality || "HD"}\n🌐 View Online in Browser (Not Direct Play)`,
      externalUrl: entry.externalPageUrl,
      _tier: 2,
      _seeders: 0,
      _langRank: langRank,
      _hasTamil: hasTamil,
    };
  }

  return null;
}

/**
 * Process items in bounded parallel batches so clients get fast responses
 * without flooding shortener/hoster/tracker servers.
 */
async function mapInBatches(items, batchSize, fn) {
  const results = [];
  for (let i = 0; i < items.length; i += batchSize) {
    const batch = items.slice(i, i + batchSize);
    const settled = await Promise.all(batch.map(fn));
    results.push(...settled);
  }
  return results;
}

const inFlight = new Map();

async function resolveStreamsForRequest(cacheKey, type, imdbId, season, episode) {
  const meta = await resolveMetadata(type, imdbId);
  if (!meta) {
    logger.warn(`Could not resolve metadata for ${imdbId}`);
    return [];
  }

  const entries = await scrapeMovie(meta, { type, season, episode });
  if (entries.length === 0) {
    logger.warn(`No verified matching entries on 1TamilMV for "${meta.title}"`);
    cache.set(cacheKey, [], 2);
    return [];
  }

  const maxStreams = getMaxStreams();
  const context = { type, meta, season, episode };
  const candidatePool = entries.slice(0, maxStreams + 8);
  const directCandidates = candidatePool.filter((e) => e.directLinkUrl || e.hosterUrl);
  const magnetCandidates = candidatePool.filter((e) => e.infoHash);
  const externalCandidates = candidatePool
    .filter((e) => !e.directLinkUrl && !e.hosterUrl && !e.infoHash && e.externalPageUrl)
    .slice(0, 2);

  // Resolve Direct CDN chains (concurrency 4 avoids Cyberloom burst throttling) in parallel with Magnets
  const [directFirstPass, magnetResolved, externalResolved] = await Promise.all([
    mapInBatches(directCandidates, 4, (entry) => resolveDirectEntry(entry)),
    mapInBatches(magnetCandidates, 6, (entry) => resolveMagnetEntry(entry, context)),
    Promise.all(externalCandidates.map((entry) => resolveEntryToStream(entry, context))),
  ]);

  // Retry any failed Direct CDN link once gently so no Direct High-Speed CDN stream is lost
  const directFailed = [];
  const directResolved = [];
  directFirstPass.forEach((item, idx) => {
    if (item) directResolved.push(item);
    else directFailed.push(directCandidates[idx]);
  });
  if (directFailed.length > 0) {
    await new Promise((r) => setTimeout(r, 350));
    const directRetryPass = await mapInBatches(directFailed, 2, (entry) =>
      resolveDirectEntry(entry)
    );
    directResolved.push(...directRetryPass.filter(Boolean));
  }

  const allResolved = [...directResolved, ...magnetResolved, ...externalResolved];

  // Deduplicate final URLs / torrent file targets
  const seen = new Set();
  let withOrder = [];
  allResolved.forEach((s, idx) => {
    if (!s) return;
    const key = s.url || (s.infoHash ? `${s.infoHash}:${s.fileIdx ?? "auto"}` : s.externalUrl);
    if (!key || seen.has(key)) return;
    seen.add(key);
    withOrder.push({ ...s, _order: idx });
  });

  // Strict Tamil-first filter: if at least one playable Tamil stream exists, drop non-Tamil streams
  const hasPlayableTamil = withOrder.some((s) => s._tier <= 1 && s._hasTamil);
  if (hasPlayableTamil) {
    withOrder = withOrder.filter((s) => s._hasTamil || s._langRank !== 3);
  }

  // Sort: Tamil first -> Direct CDN (_tier 0) -> P2P Magnet (_tier 1: healthy seeders desc, Pure Tamil tie-break) -> External (_tier 2)
  withOrder.sort((a, b) => {
    if (a._hasTamil !== b._hasTamil) return a._hasTamil ? -1 : 1;
    if (a._tier !== b._tier) return a._tier - b._tier;
    if (a._tier === 0) {
      if (a._langRank !== b._langRank) return a._langRank - b._langRank;
    }
    if (a._tier === 1) {
      const aHealthy = a._seeders > 0 ? 2 : a._seeders === -1 ? 1 : 0;
      const bHealthy = b._seeders > 0 ? 2 : b._seeders === -1 ? 1 : 0;
      if (aHealthy !== bHealthy) return bHealthy - aHealthy;
      if (a._seeders !== b._seeders) return b._seeders - a._seeders;
      if (a._langRank !== b._langRank) return a._langRank - b._langRank;
    }
    return a._order - b._order;
  });

  // Cap external browser-only links at 2 when playable Direct/Magnet streams are already present
  const hasPlayableAny = withOrder.some((s) => s._tier <= 1);
  let extSeen = 0;
  const finalFiltered = withOrder.filter((s) => {
    if (s._tier !== 2) return true;
    if (!hasPlayableAny) return true;
    extSeen++;
    return extSeen <= 2;
  });

  const streams = finalFiltered
    .slice(0, maxStreams)
    .map(({ _tier, _seeders, _langRank, _hasTamil, _order, ...streamObj }) => streamObj);

  logger.info(`🎉 Returning ${streams.length} ranked stream(s) for "${meta.title}"`);
  cache.set(cacheKey, streams, streams.length > 0 ? undefined : 2);
  return streams;
}

router.get("/:type/:id.json", async (req, res) => {
  const { type, id } = req.params;

  logger.info(`\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`);
  logger.info(`📡 Stream request: ${type} / ${id}`);
  logger.info(`━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`);

  let imdbId = id;
  let season = null;
  let episode = null;

  if (id.includes(":")) {
    const parts = id.split(":");
    imdbId = parts[0];
    season = parseInt(parts[1], 10);
    episode = parseInt(parts[2], 10);
    if (Number.isNaN(season)) season = null;
    if (Number.isNaN(episode)) episode = null;
  }

  const cacheKey = `${type}:${id}`;
  const cached = cache.get(cacheKey);
  if (cached) {
    logger.info(`⚡ Returning cached results for ${id} (${cached.length} streams)`);
    return res.json({ streams: cached });
  }

  try {
    let pending = inFlight.get(cacheKey);
    if (!pending) {
      pending = resolveStreamsForRequest(cacheKey, type, imdbId, season, episode).finally(() => {
        inFlight.delete(cacheKey);
      });
      inFlight.set(cacheKey, pending);
    } else {
      logger.debug(`Joining in-flight request for ${cacheKey}`);
    }

    const streams = await pending;
    return res.json({ streams });
  } catch (err) {
    logger.error(`Stream route error: ${err.message}`);
    return res.json({ streams: [] });
  }
});

module.exports = router;

// ============================================
// Torrent & Magnet Helper (Base32, Bencode, File Index, UDP Seeder Scrape)
// ============================================
// Zero external dependencies — uses Node.js built-ins (dgram) + shared HTTP client.

const dgram = require("dgram");
const crypto = require("crypto");
const { getWithRetry } = require("../utils/http");
const { parseReleaseHeader, matchHeaderAgainstMeta } = require("./matcher");
const cache = require("./cache");
const logger = require("../utils/logger");

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const VIDEO_EXT_REGEX = /\.(mkv|mp4|avi|mov|m4v|ts|webm|wmv)$/i;

const FALLBACK_UDP_TRACKERS = [
  "udp://tracker-udp.gbitt.info:80/announce",
  "udp://open.demonii.com:1337/announce",
  "udp://tracker.opentrackr.org:1337/announce",
  "udp://tracker.torrent.eu.org:451/announce",
  "udp://open.stealth.si:80/announce",
  "udp://tracker.dler.com:6969/announce",
  "udp://evan.im:6969/announce",
  "udp://explodie.org:6969/announce",
  "udp://tracker.bittor.pw:1337/announce",
];

const DEAD_TRACKER_HOSTS = new Set([
  "opentracker.i2p.rocks:6969",
  "opentracker.io:6969",
  "p4p.arenabg.com:1337",
  "ipv4.tracker.harry.lu:80",
  "tracker.dump.cl:6969",
  "open.tracker.cl:1337",
  "exodus.desync.com:6969",
  "tracker.ololosh.space:6969",
]);

const HEALTHY_PUBLIC_TRACKERS = [
  ...FALLBACK_UDP_TRACKERS,
  "http://tracker.opentrackr.org:1337/announce",
  "https://tracker.leechshield.link:443/announce",
  "https://torrents.tmtime.dev:443/announce",
  "http://bt1.archive.org:6969/announce",
];

/**
 * Normalize a BitTorrent infoHash from 40-char Hex or 32-char Base32 to lowercase Hex.
 * Stremio's protocol strictly expects 40-char hexadecimal infoHashes.
 */
function magnetHashToHex(rawHash) {
  const clean = String(rawHash || "").trim();
  if (/^[a-f0-9]{40}$/i.test(clean)) {
    return clean.toLowerCase();
  }

  if (/^[A-Z2-7]{32}$/i.test(clean)) {
    const upper = clean.toUpperCase();
    let bits = 0;
    let value = 0;
    const bytes = [];
    for (let i = 0; i < upper.length; i++) {
      const idx = BASE32_ALPHABET.indexOf(upper[i]);
      if (idx === -1) return null;
      value = (value << 5) | idx;
      bits += 5;
      if (bits >= 8) {
        bytes.push((value >>> (bits - 8)) & 0xff);
        bits -= 8;
      }
    }
    if (bytes.length === 20) {
      return Buffer.from(bytes).toString("hex");
    }
  }

  return null;
}

function safeDecode(str) {
  try {
    return decodeURIComponent(String(str || "").replace(/\+/g, " "));
  } catch {
    return String(str || "");
  }
}

/**
 * Parse a magnet:? URI into { infoHash, displayName, trackers }.
 */
function parseMagnetUri(magnetUri) {
  if (!magnetUri || typeof magnetUri !== "string") return null;

  const btihMatch = magnetUri.match(/xt=urn:btih:([^&]+)/i);
  if (!btihMatch) return null;

  const infoHash = magnetHashToHex(safeDecode(btihMatch[1]));
  if (!infoHash) return null;

  const dnMatch = magnetUri.match(/[?&]dn=([^&]+)/i);
  const displayName = dnMatch ? safeDecode(dnMatch[1]).trim() : "";

  const xlMatch = magnetUri.match(/[?&]xl=(\d+)/i);
  const exactLength = xlMatch ? parseInt(xlMatch[1], 10) : 0;

  const trackers = [];
  const seenTr = new Set();
  const trRegex = /[?&]tr=([^&]+)/gi;
  let m;
  while ((m = trRegex.exec(magnetUri)) !== null) {
    const tr = safeDecode(m[1]).trim();
    if (tr && !seenTr.has(tr)) {
      seenTr.add(tr);
      trackers.push(tr);
    }
  }

  return {
    infoHash,
    displayName,
    exactLength: Number.isFinite(exactLength) && exactLength > 0 ? exactLength : 0,
    trackers,
  };
}

/**
 * Minimal synchronous bencode decoder supporting integer, list, dict, and Buffer strings.
 */
function decodeBencode(buf, state = { pos: 0 }) {
  if (state.pos >= buf.length) {
    throw new Error("Unexpected end of bencode buffer");
  }
  const ch = buf[state.pos];
  if (ch === 0x69) {
    state.pos++;
    const end = buf.indexOf(0x65, state.pos);
    if (end === -1) throw new Error("Unterminated bencode integer");
    const num = parseInt(buf.subarray(state.pos, end).toString("ascii"), 10);
    state.pos = end + 1;
    return num;
  }
  if (ch === 0x6c) {
    state.pos++;
    const list = [];
    while (state.pos < buf.length && buf[state.pos] !== 0x65) {
      list.push(decodeBencode(buf, state));
    }
    if (buf[state.pos] !== 0x65) throw new Error("Unterminated bencode list");
    state.pos++;
    return list;
  }
  if (ch === 0x64) {
    state.pos++;
    const dict = {};
    while (state.pos < buf.length && buf[state.pos] !== 0x65) {
      const keyBuf = decodeBencode(buf, state);
      if (!Buffer.isBuffer(keyBuf)) throw new Error("Invalid bencode dict key");
      dict[keyBuf.toString("utf8")] = decodeBencode(buf, state);
    }
    if (buf[state.pos] !== 0x65) throw new Error("Unterminated bencode dict");
    state.pos++;
    return dict;
  }

  const colon = buf.indexOf(0x3a, state.pos);
  if (colon === -1) throw new Error("Invalid bencode byte string");
  const len = parseInt(buf.subarray(state.pos, colon).toString("ascii"), 10);
  if (!Number.isFinite(len) || len < 0) throw new Error("Invalid bencode length");
  const start = colon + 1;
  const end = start + len;
  if (end > buf.length) throw new Error("Truncated bencode string");
  state.pos = end;
  return buf.subarray(start, end);
}

/**
 * Fetch and parse a .torrent attachment to inspect internal files, sizes, and trackers.
 */
async function fetchTorrentMetadata(torrentUrl) {
  if (!torrentUrl) return null;

  const cacheKey = `torrent:${torrentUrl}`;
  const cached = cache.get(cacheKey);
  if (cached) return cached;

  try {
    const res = await getWithRetry(
      torrentUrl,
      { responseType: "arraybuffer", timeout: 7000 },
      1
    );
    const buf = Buffer.from(res.data);
    // Quick check: valid torrent files always start with bencoded dictionary 'd'
    if (buf.length < 20 || buf[0] !== 0x64) {
      return null;
    }

    const torrent = decodeBencode(buf);
    if (!torrent || !torrent.info) return null;

    const info = torrent.info;
    const name = Buffer.isBuffer(info.name) ? info.name.toString("utf8") : "";

    let files = null;
    if (Array.isArray(info.files)) {
      files = info.files.map((f, idx) => {
        const parts = Array.isArray(f.path)
          ? f.path.map((p) => (Buffer.isBuffer(p) ? p.toString("utf8") : String(p)))
          : [];
        return {
          idx,
          path: parts.join("/"),
          name: parts[parts.length - 1] || "",
          length: typeof f.length === "number" ? f.length : 0,
        };
      });
    }

    const trackers = [];
    const seen = new Set();
    const addTracker = (val) => {
      const tr = Buffer.isBuffer(val) ? val.toString("utf8").trim() : "";
      if (tr && !seen.has(tr)) {
        seen.add(tr);
        trackers.push(tr);
      }
    };

    if (torrent.announce) addTracker(torrent.announce);
    if (Array.isArray(torrent["announce-list"])) {
      for (const tier of torrent["announce-list"]) {
        if (Array.isArray(tier)) {
          tier.forEach(addTracker);
        } else {
          addTracker(tier);
        }
      }
    }

    const result = {
      name,
      files,
      length: typeof info.length === "number" ? info.length : 0,
      trackers,
    };

    cache.set(cacheKey, result, 1440);
    return result;
  } catch (err) {
    logger.debug(`Torrent metadata fetch failed for ${torrentUrl}: ${err.message}`);
    return null;
  }
}

function isVideoFile(filePath) {
  if (!filePath) return false;
  if (/^\.pad\/|\/\.pad\//i.test(filePath)) return false;
  if (!VIDEO_EXT_REGEX.test(filePath)) return false;
  if (/\bsample\b/i.test(filePath)) return false;
  return true;
}

function parseEpisodeTags(filePath) {
  const s = String(filePath || "");

  const fullMatch = s.match(
    /(?:S|Season[\s._-]*)0?(\d{1,2})(?:[\s._-]*[-–]\s*|[\s._-]*)E(?:P(?:ISODE)?)?[\s._-]*0?(\d{1,3})(?![0-9]|\s*[-–]\s*(?:E(?:P)?\s*)?\d)/i
  );
  if (fullMatch) {
    return {
      season: parseInt(fullMatch[1], 10),
      episode: parseInt(fullMatch[2], 10),
    };
  }

  const altMatch = s.match(
    /(?:^|[\s._/-])0?(\d{1,2})x0?(\d{1,3})(?![0-9p]|x|\s*[-–]\s*\d)/i
  );
  if (altMatch) {
    const ss = parseInt(altMatch[1], 10);
    if (ss >= 1 && ss <= 30) {
      return { season: ss, episode: parseInt(altMatch[2], 10) };
    }
  }

  const seasonOnly = s.match(/(?:S|Season[\s._-]*)0?(\d{1,2})\b/i);
  const epOnly = s.match(
    /\b(?:Episode|Ep\.?|E)[\s._-]*0?(\d{1,3})(?![0-9]|\s*[-–]\s*\d)/i
  );
  if (epOnly) {
    return {
      season: seasonOnly ? parseInt(seasonOnly[1], 10) : null,
      episode: parseInt(epOnly[1], 10),
    };
  }

  return null;
}

/**
 * Select the exact playable file inside a torrent pack (critical for multi-movie
 * collections like Iron Man Trilogy and multi-episode packs like Game of Thrones).
 * Returns { fileIdx, fileName, fileSize } or null if no matching file exists.
 */
function selectFileFromTorrent(torrentMeta, context = {}) {
  if (!torrentMeta) return null;

  const { type = "movie", meta = null, season = null, episode = null, topicHeader = null } =
    context;

  // Single-file torrent
  if (!Array.isArray(torrentMeta.files)) {
    if (!isVideoFile(torrentMeta.name || ".mkv")) return null;
    return {
      fileIdx: undefined,
      fileName: torrentMeta.name,
      fileSize: torrentMeta.length || 0,
    };
  }

  const videoFiles = torrentMeta.files.filter((f) => isVideoFile(f.path));
  if (videoFiles.length === 0) return null;

  // Multi-file torrent containing only a single video (plus .txt/.nfo)
  if (videoFiles.length === 1) {
    const vf = videoFiles[0];
    if (type === "series" && season != null && episode != null) {
      const tags = parseEpisodeTags(vf.path);
      if (tags && (tags.episode !== episode || (tags.season != null && tags.season !== season))) {
        return null;
      }
    }
    return {
      fileIdx: vf.idx,
      fileName: vf.name,
      fileSize: vf.length,
    };
  }

  // Series episode selection inside pack torrents
  if (type === "series" && season != null && episode != null) {
    const tagged = videoFiles.map((vf) => ({
      vf,
      tags: parseEpisodeTags(vf.path),
    }));

    const hasRequestedSeasonTag = tagged.some(
      (x) => x.tags && x.tags.season === season
    );
    const distinctSeasons = new Set(
      tagged.map((x) => x.tags && x.tags.season).filter((s) => s != null)
    );
    const topicSingleRequestedSeason =
      topicHeader &&
      topicHeader.minSeason === season &&
      topicHeader.maxSeason === season;

    const epMatches = tagged.filter(({ tags }) => {
      if (!tags || tags.episode !== episode) return false;
      if (hasRequestedSeasonTag) return tags.season === season;
      if (tags.season == null) return true;
      // Allow single-season pack where uploader mislabeled internal filenames (e.g. Suzhal S02 -> S01E02)
      return distinctSeasons.size <= 1 && topicSingleRequestedSeason;
    });

    if (epMatches.length === 0) return null;
    epMatches.sort((a, b) => b.vf.length - a.vf.length);
    const best = epMatches[0].vf;
    return {
      fileIdx: best.idx,
      fileName: best.name,
      fileSize: best.length,
    };
  }

  // Movie selection inside multi-movie packs (e.g. Iron Man Trilogy -> Iron Man / Iron Man 3)
  if (type === "movie" && meta && meta.title) {
    const scored = [];
    for (const vf of videoFiles) {
      const header = parseReleaseHeader(vf.name);
      const match = matchHeaderAgainstMeta(header, meta, { type: "movie" });
      if (match) {
        scored.push({ vf, score: match.score });
      }
    }

    if (scored.length === 0) return null;
    scored.sort((a, b) => b.score - a.score || b.vf.length - a.vf.length);
    const best = scored[0].vf;
    return {
      fileIdx: best.idx,
      fileName: best.name,
      fileSize: best.length,
    };
  }

  // Fallback: largest video file
  const sorted = [...videoFiles].sort((a, b) => b.length - a.length);
  return {
    fileIdx: sorted[0].idx,
    fileName: sorted[0].name,
    fileSize: sorted[0].length,
  };
}

/**
 * BEP 15 UDP tracker scrape for a single tracker + 40-char hex infoHash.
 */
function scrapeSingleUdpTracker(trackerUrl, infoHashHex, timeoutMs = 1500) {
  return new Promise((resolve) => {
    let parsed;
    try {
      parsed = new URL(trackerUrl);
    } catch {
      return resolve(null);
    }
    if (parsed.protocol !== "udp:" || !parsed.hostname) {
      return resolve(null);
    }

    const host = parsed.hostname;
    const port = parseInt(parsed.port || "80", 10);
    const socket = dgram.createSocket("udp4");
    const startedAt = Date.now();
    let settled = false;

    const finish = (val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        socket.close();
      } catch {}
      resolve(val);
    };

    const timer = setTimeout(() => finish(null), timeoutMs);
    const txConnect = crypto.randomBytes(4);
    const txScrape = crypto.randomBytes(4);
    const protocolId = Buffer.from("0000041727101980", "hex");

    const connectReq = Buffer.alloc(16);
    protocolId.copy(connectReq, 0);
    connectReq.writeUInt32BE(0, 8);
    txConnect.copy(connectReq, 12);

    let step = "connect";
    socket.on("error", () => finish(null));

    socket.on("message", (msg) => {
      if (step === "connect" && msg.length >= 16) {
        if (msg.readUInt32BE(0) !== 0 || !msg.subarray(4, 8).equals(txConnect)) return;
        const connId = msg.subarray(8, 16);
        const scrapeReq = Buffer.alloc(36);
        connId.copy(scrapeReq, 0);
        scrapeReq.writeUInt32BE(2, 8);
        txScrape.copy(scrapeReq, 12);
        Buffer.from(infoHashHex, "hex").copy(scrapeReq, 16);
        step = "scrape";
        try {
          socket.send(scrapeReq, port, host);
        } catch {
          finish(null);
        }
      } else if (step === "scrape" && msg.length >= 20) {
        if (msg.readUInt32BE(0) !== 2 || !msg.subarray(4, 8).equals(txScrape)) return;
        const seeders = msg.readUInt32BE(8);
        const leechers = msg.readUInt32BE(16);
        finish({ tr: trackerUrl, seeders, leechers, ms: Date.now() - startedAt });
      }
    });

    try {
      socket.send(connectReq, port, host);
    } catch {
      finish(null);
    }
  });
}

/**
 * Scrape live seeders/leechers across healthy + magnet UDP trackers in parallel.
 * Results are cached for 15 minutes per infoHash.
 */
async function scrapeSeeders(infoHashHex, trackers = [], timeoutMs = 1500) {
  if (!infoHashHex) {
    return { seeders: 0, leechers: 0, responded: false, workingTrackers: [] };
  }

  const cacheKey = `scrape:${infoHashHex}`;
  const cached = cache.get(cacheKey);
  if (cached) return cached;

  const udpList = [];
  const seenHosts = new Set();
  // Combine top live public trackers + magnet trackers (filtering out known dead trackers)
  const orderedCandidates = [...FALLBACK_UDP_TRACKERS.slice(0, 4), ...trackers, ...FALLBACK_UDP_TRACKERS];
  for (const tr of orderedCandidates) {
    if (!tr || !tr.startsWith("udp://")) continue;
    try {
      const u = new URL(tr);
      if (DEAD_TRACKER_HOSTS.has(u.host) || seenHosts.has(u.host)) continue;
      seenHosts.add(u.host);
      udpList.push(tr);
    } catch {}
    if (udpList.length >= 6) break;
  }

  const results = await Promise.all(
    udpList.map((tr) => scrapeSingleUdpTracker(tr, infoHashHex, timeoutMs))
  );
  const valid = results.filter(Boolean);
  valid.sort((a, b) => b.seeders - a.seeders || a.ms - b.ms);

  let maxSeeders = 0;
  let maxLeechers = 0;
  for (const r of valid) {
    if (r.seeders > maxSeeders) maxSeeders = r.seeders;
    if (r.leechers > maxLeechers) maxLeechers = r.leechers;
  }

  const summary = {
    seeders: maxSeeders,
    leechers: maxLeechers,
    responded: valid.length > 0,
    workingTrackers: valid.map((r) => r.tr),
  };
  if (summary.responded) {
    cache.set(cacheKey, summary, 15);
  }
  return summary;
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes >= 1024 ** 3) {
    return `${(bytes / 1024 ** 3).toFixed(2).replace(/\.?0+$/, "")} GB`;
  }
  if (bytes >= 1024 ** 2) {
    return `${Math.round(bytes / 1024 ** 2)} MB`;
  }
  return "";
}

module.exports = {
  FALLBACK_UDP_TRACKERS,
  HEALTHY_PUBLIC_TRACKERS,
  DEAD_TRACKER_HOSTS,
  magnetHashToHex,
  parseMagnetUri,
  decodeBencode,
  fetchTorrentMetadata,
  isVideoFile,
  parseEpisodeTags,
  selectFileFromTorrent,
  scrapeSeeders,
  formatBytes,
};

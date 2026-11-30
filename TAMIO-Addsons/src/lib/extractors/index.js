// ============================================
// File Hoster Extractors — Index (Router) v2
// ============================================
// Updated to include:
//   - Shortener resolver (stackmint.ink → destination)
//   - MessyCloud extractor (the main file hoster used by 1TamilMV)
//   - Existing extractors (Pixeldrain, Gofile, Streamtape, HubCloud)

const shortener = require("./shortener");
const messycloud = require("./messycloud");
const pixeldrain = require("./pixeldrain");
const gofile = require("./gofile");
const streamtape = require("./streamtape");
const hubcloud = require("./hubcloud");
const logger = require("../../utils/logger");

// Map of hoster name → extractor module
const extractors = {
  MessyCloud: messycloud,
  Pixeldrain: pixeldrain,
  Gofile: gofile,
  Streamtape: streamtape,
  HubCloud: hubcloud,
};

/**
 * Extract a direct playable URL.
 * Handles the full chain:
 *   shortener URL → resolve to hoster URL → extract direct download URL
 *
 * @param {string} hoster - Hoster name or null if unknown
 * @param {string} url - The URL (could be shortener or direct hoster)
 * @returns {Object|null} - { directUrl, headers } or null
 */
async function extract(hoster, url) {
  let targetUrl = url;
  let targetHoster = hoster;

  // Step 1: If the URL is a shortener, resolve it first
  if (shortener.isShortener(url)) {
    logger.info(`🔗 URL is a shortener, resolving first...`);
    const resolved = await shortener.resolve(url);
    if (resolved) {
      targetUrl = resolved;
      // Identify what hoster we ended up at
      targetHoster = identifyHosterFromUrl(targetUrl);
      logger.info(`→ Resolved to: ${targetHoster || "unknown"} — ${targetUrl}`);
    } else {
      logger.warn(`Could not resolve shortener: ${url}`);
      return null;
    }
  }

  // Step 2: Extract the direct download URL from the file hoster
  const extractor = extractors[targetHoster];

  if (!extractor) {
    logger.debug(`No extractor for "${targetHoster}" — returning page URL`);
    // Return the hoster page URL as an external link (opens in browser)
    return { directUrl: null, pageUrl: targetUrl, headers: {} };
  }

  try {
    logger.info(`🔗 Extracting from ${targetHoster}: ${targetUrl}`);
    const result = await extractor.extract(targetUrl);
    return result;
  } catch (err) {
    logger.error(`Extractor failed for ${targetHoster}: ${err.message}`);
    return null;
  }
}

/**
 * Identify file hoster from a URL.
 */
function identifyHosterFromUrl(url) {
  if (!url) return null;
  const lc = url.toLowerCase();

  if (lc.includes("messycloud.")) return "MessyCloud";
  if (lc.includes("pixeldrain.com")) return "Pixeldrain";
  if (lc.includes("gofile.io")) return "Gofile";
  if (lc.includes("streamtape.")) return "Streamtape";
  if (lc.includes("hubcloud.") || lc.includes("hubdrive.")) return "HubCloud";
  if (lc.includes("mega.nz")) return "Mega";
  if (lc.includes("mediafire.com")) return "MediaFire";

  return null;
}

function isSupported(hoster) {
  return hoster in extractors;
}

function supportedHosters() {
  return Object.keys(extractors);
}

module.exports = { extract, isSupported, supportedHosters, identifyHosterFromUrl };

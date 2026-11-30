// ============================================
// MessyCloud Extractor
// ============================================
// Fetches the MessyCloud page and extracts the [M1] DIRECT stream URL.

const cheerio = require("cheerio");
const { getWithRetry, DEFAULT_USER_AGENT } = require("../../utils/http");
const cache = require("../cache");
const logger = require("../../utils/logger");

function computeCdnCacheMinutes(directUrl) {
  try {
    const exp = parseInt(new URL(directUrl).searchParams.get("exp") || "", 10);
    if (Number.isFinite(exp) && exp > 0) {
      const minsLeft = Math.floor((exp * 1000 - Date.now()) / 60000) - 5;
      if (minsLeft > 0) return Math.min(minsLeft, 180);
      return 0;
    }
  } catch {}
  return 60;
}

/**
 * Extract direct CDN video stream URL from MessyCloud.
 *
 * @param {string} url - e.g. https://www.messycloud.ink/VVGwYQIScbKm
 * @returns {Object|null} - { directUrl, headers }
 */
async function extract(url) {
  const cacheKey = `messy:${url}`;
  const cached = cache.get(cacheKey);
  if (cached) {
    return cached;
  }

  try {
    logger.info(`☁️  Extracting from MessyCloud: ${url}`);

    const res = await getWithRetry(
      url,
      {
        headers: { Referer: "https://www.cyberloom.best/" },
        timeout: 6500,
      },
      2
    );

    const $ = cheerio.load(res.data);
    let directUrl = null;

    $("a").each((i, el) => {
      const text = $(el).text().trim();
      const href = $(el).attr("href");

      if (
        href &&
        href.startsWith("http") &&
        (text.includes("[M1]") ||
          text.includes("DIRECT") ||
          text.toLowerCase().includes("download") ||
          href.includes(".mkv") ||
          href.includes(".mp4"))
      ) {
        directUrl = href;
        logger.info(
          `✅ Found [M1] DIRECT stream URL: ${directUrl.substring(0, 80)}...`
        );
        return false;
      }
    });

    if (directUrl) {
      const out = {
        directUrl,
        headers: {
          Referer: "https://www.messycloud.ink/",
          "User-Agent": DEFAULT_USER_AGENT,
        },
      };
      const ttl = computeCdnCacheMinutes(directUrl);
      if (ttl > 0) cache.set(cacheKey, out, ttl);
      return out;
    }

    logger.warn(`Could not find download button on MessyCloud page: ${url}`);
    return null;
  } catch (err) {
    logger.error(`MessyCloud extraction failed: ${err.message}`);
    return null;
  }
}

module.exports = { extract };

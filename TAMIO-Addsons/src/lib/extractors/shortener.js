// ============================================
// Shortener / Redirect Resolver (Optimized)
// ============================================
// Handles manual HTTP 302 redirects cleanly without keep-alive socket stalls:
// 1. Cyberloom (https://www.cyberloom.best/l/...) -> 302 to Stackmint / InkVoyage
// 2. Fetch landing page -> extract "Continue to Destination" link
// 3. Fetch out link -> 302 to MessyCloud (https://www.messycloud.ink/...)

const cheerio = require("cheerio");
const { getWithRetry } = require("../../utils/http");
const cache = require("../cache");
const logger = require("../../utils/logger");

/**
 * Follow a single redirect safely, resolving relative Location URLs.
 */
function resolveLocation(location, baseUrl) {
  try {
    return new URL(location, baseUrl).toString();
  } catch {
    return location;
  }
}

/**
 * Resolve a Cyberloom / Stackmint / InkVoyage shortener URL to the final hoster.
 *
 * @param {string} url
 * @returns {string|null}
 */
async function resolve(url) {
  const cacheKey = `short:${url}`;
  const cached = cache.get(cacheKey);
  if (cached) {
    logger.debug(`⚡ Shortener cache hit: ${url} -> ${cached}`);
    return cached;
  }

  try {
    logger.info(`🔗 Resolving shortener step 1: ${url}`);

    let target = url;
    const res1 = await getWithRetry(
      target,
      {
        headers: { Referer: "https://www.1tamilmv.money/" },
        maxRedirects: 0,
        validateStatus: (s) => s < 400 || s === 302 || s === 301 || s === 307 || s === 308,
        timeout: 5500,
      },
      2
    );

    if (res1.headers.location) {
      target = resolveLocation(res1.headers.location, url);
      logger.info(`  Step 1 redirected to: ${target}`);
    }

    if (target.includes("messycloud.")) {
      cache.set(cacheKey, target, 360);
      return target;
    }

    const pageRes = await getWithRetry(
      target,
      {
        headers: { Referer: url },
        timeout: 5500,
      },
      2
    );

    const $ = cheerio.load(pageRes.data);
    let outUrl = null;

    $("a").each((i, el) => {
      const text = $(el).text().trim().toLowerCase();
      const href = $(el).attr("href");
      if (
        (text.includes("continue to destination") ||
          text.includes("destination") ||
          text.includes("proceed")) &&
        href &&
        href.startsWith("http")
      ) {
        outUrl = href;
        return false;
      }
    });

    if (!outUrl) {
      logger.warn(`Could not find "Continue to Destination" button on ${target}`);
      return null;
    }

    logger.info(`🔗 Resolving shortener step 2 (out URL): ${outUrl}`);

    const res3 = await getWithRetry(
      outUrl,
      {
        headers: { Referer: target },
        maxRedirects: 0,
        validateStatus: (s) => s < 400 || s === 302 || s === 301 || s === 307 || s === 308,
        timeout: 5500,
      },
      2
    );

    if (res3.headers.location) {
      const finalUrl = resolveLocation(res3.headers.location, outUrl);
      logger.info(`✅ Shortener successfully resolved to: ${finalUrl}`);
      cache.set(cacheKey, finalUrl, 360);
      return finalUrl;
    }

    return null;
  } catch (err) {
    logger.error(`Shortener resolution failed for ${url}: ${err.message}`);
    return null;
  }
}

function isShortener(url) {
  if (!url) return false;
  const lc = url.toLowerCase();
  return (
    lc.includes("cyberloom.") ||
    lc.includes("stackmint.") ||
    lc.includes("inkvoyage.") ||
    lc.includes("linkvertise.") ||
    lc.includes("shrinkme.")
  );
}

module.exports = { resolve, isShortener };

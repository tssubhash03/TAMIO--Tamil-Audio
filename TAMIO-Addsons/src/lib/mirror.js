// ============================================
// Site URL Manager (Locked to Configured Domain)
// ============================================

const { getWithRetry } = require("../utils/http");
const logger = require("../utils/logger");

/**
 * Get the configured 1TamilMV URL without trailing slash.
 *
 * @returns {string}
 */
function getSiteUrl() {
  const url = process.env.TAMILMV_URL || "https://www.1tamilmv.money";
  return url.replace(/\/+$/, "");
}

/**
 * Check if the configured site is reachable (also pre-scores Cloudflare edge IPs).
 *
 * @returns {string|null}
 */
async function checkSite() {
  const url = getSiteUrl();
  try {
    logger.info(`🔍 Checking site: ${url}`);
    const response = await getWithRetry(
      url,
      {
        timeout: 12000,
        maxRedirects: 5,
      },
      2
    );

    const html = response.data;
    if (typeof html === "string" && html.length > 500) {
      logger.info(`✅ Site is alive: ${url}`);
      return url;
    }
    logger.warn(`⚠️  Site responded but page looks empty: ${url}`);
    return null;
  } catch (err) {
    logger.error(`❌ Site unreachable: ${url} (${err.message})`);
    logger.warn("   Update TAMILMV_URL in .env if the domain has changed.");
    return null;
  }
}

module.exports = { getSiteUrl, checkSite };

// ============================================
// HubCloud / HubDrive Extractor
// ============================================
// HubCloud is commonly used on 1TamilMV. It acts as a redirect
// gateway — the page shows a "Download" button that leads to the
// actual file URL (sometimes through one or two intermediate pages).
//
// This extractor follows the redirect chain to find the final
// direct download URL.

const axios = require("axios");
const cheerio = require("cheerio");
const logger = require("../../utils/logger");

/**
 * Extract direct download URL from a HubCloud page.
 *
 * @param {string} url - HubCloud page URL
 * @returns {Object|null} - { directUrl, headers }
 */
async function extract(url) {
  try {
    const response = await axios.get(url, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        Referer: url,
      },
      timeout: 15000,
      maxRedirects: 0, // Don't follow redirects automatically — we want to track them
      validateStatus: (status) => status < 400 || status === 302 || status === 301,
    });

    // Check for redirect in response headers
    if (response.headers.location) {
      const redirectUrl = response.headers.location;
      // If the redirect points to a direct file, use it
      if (/\.(mp4|mkv|avi|mov|webm)/i.test(redirectUrl)) {
        return { directUrl: redirectUrl, headers: {} };
      }
      // Otherwise, follow the redirect
      return await extract(redirectUrl);
    }

    const html = response.data;
    if (typeof html !== "string") return null;

    const $ = cheerio.load(html);

    // Look for download button links
    let downloadUrl = null;

    // Pattern 1: Direct download link in a button or anchor
    $('a[href*="drive."], a[href*="download"], a.btn, button[onclick]').each(
      (i, el) => {
        const href = $(el).attr("href");
        const onclick = $(el).attr("onclick");

        if (href && /\.(mp4|mkv|avi|mov|webm)/i.test(href)) {
          downloadUrl = href;
          return false; // break
        }

        if (href && (href.includes("download") || href.includes("file"))) {
          downloadUrl = href;
          return false;
        }

        // Check onclick for window.location or similar
        if (onclick) {
          const onclickMatch = onclick.match(
            /(?:window\.location|location\.href)\s*=\s*['"]([^'"]+)['"]/
          );
          if (onclickMatch) {
            downloadUrl = onclickMatch[1];
            return false;
          }
        }
      }
    );

    // Pattern 2: Look for a direct URL in script tags
    if (!downloadUrl) {
      $("script").each((i, el) => {
        const scriptText = $(el).html();
        if (!scriptText) return;

        const urlMatch = scriptText.match(
          /(?:url|link|src|href)\s*[:=]\s*['"]?(https?:\/\/[^'">\s]+\.(?:mp4|mkv))/i
        );
        if (urlMatch) {
          downloadUrl = urlMatch[1];
          return false;
        }
      });
    }

    if (!downloadUrl) {
      logger.warn(`Could not extract download URL from HubCloud: ${url}`);
      return null;
    }

    // Make URL absolute if needed
    if (!downloadUrl.startsWith("http")) {
      const baseUrl = new URL(url);
      downloadUrl = baseUrl.origin + downloadUrl;
    }

    return {
      directUrl: downloadUrl,
      headers: {
        Referer: url,
      },
    };
  } catch (err) {
    logger.error(`HubCloud extraction failed: ${err.message}`);
    return null;
  }
}

module.exports = { extract };

// ============================================
// Streamtape Extractor
// ============================================
// Streamtape embeds the video URL inside JavaScript on the page.
// The direct video URL is built dynamically from two parts that
// are split across the page's HTML/JS.
//
// Page URL: https://streamtape.com/v/abc123/filename.mp4
// or:       https://streamtape.to/e/abc123

const axios = require("axios");
const logger = require("../../utils/logger");

/**
 * Extract direct video URL from a Streamtape page.
 *
 * @param {string} url - Streamtape page URL
 * @returns {Object|null} - { directUrl, headers }
 */
async function extract(url) {
  try {
    const response = await axios.get(url, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        Referer: "https://streamtape.com/",
      },
      timeout: 10000,
    });

    const html = response.data;

    // Streamtape hides the video URL in JavaScript.
    // The pattern typically looks like:
    //   document.getElementById('videolink').innerHTML = "//streamtape.com/get_video?id=...&expires=...&ip=...&token=..."
    // Sometimes split across multiple lines with string concatenation.

    // Method 1: Look for the videolink pattern
    const linkMatch = html.match(
      /getElementById\('videolink'\)\.innerHTML\s*=\s*["'](.*?)["']/
    );

    if (linkMatch) {
      let videoPath = linkMatch[1];

      // Sometimes there's a token appended via JS concatenation
      const tokenMatch = html.match(
        /&token=([a-zA-Z0-9_-]+)/
      );
      if (tokenMatch && !videoPath.includes("token=")) {
        videoPath += `&token=${tokenMatch[1]}`;
      }

      // Build the full URL
      let directUrl = videoPath;
      if (directUrl.startsWith("//")) {
        directUrl = "https:" + directUrl;
      } else if (!directUrl.startsWith("http")) {
        directUrl = "https://streamtape.com" + directUrl;
      }

      return {
        directUrl,
        headers: {
          Referer: "https://streamtape.com/",
        },
      };
    }

    // Method 2: Alternative pattern — look for robotsLink
    const robotsMatch = html.match(
      /document\.getElementById\('robotslink'\)\.innerHTML\s*=\s*'(\/\/[^']+)'/
    );
    if (robotsMatch) {
      let directUrl = "https:" + robotsMatch[1];
      return {
        directUrl,
        headers: {
          Referer: "https://streamtape.com/",
        },
      };
    }

    logger.warn("Could not find video URL pattern in Streamtape page");
    return null;
  } catch (err) {
    logger.error(`Streamtape extraction failed: ${err.message}`);
    return null;
  }
}

module.exports = { extract };

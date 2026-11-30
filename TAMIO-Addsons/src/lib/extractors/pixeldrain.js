// ============================================
// Pixeldrain Extractor
// ============================================
// Pixeldrain is one of the simplest file hosters to extract from.
// Their download URL pattern is very predictable:
//
//   Page URL:   https://pixeldrain.com/u/abc12345
//   Direct URL: https://pixeldrain.com/api/file/abc12345
//
// The direct URL serves the actual video file — no tricks, no ads.
// Nuvio can play this directly.

const axios = require("axios");
const logger = require("../../utils/logger");

/**
 * Extract direct download URL from a Pixeldrain page URL.
 *
 * @param {string} url - e.g. "https://pixeldrain.com/u/abc12345"
 * @returns {Object} - { directUrl, headers }
 */
async function extract(url) {
  // Extract the file ID from the URL
  // https://pixeldrain.com/u/abc12345  →  abc12345
  const match = url.match(/pixeldrain\.com\/u\/([a-zA-Z0-9]+)/);
  if (!match) {
    logger.warn(`Could not extract Pixeldrain file ID from: ${url}`);
    return null;
  }

  const fileId = match[1];

  // Pixeldrain's direct download API
  const directUrl = `https://pixeldrain.com/api/file/${fileId}`;

  // Optionally, we can check if the file exists and get its info
  try {
    const infoUrl = `https://pixeldrain.com/api/file/${fileId}/info`;
    const { data } = await axios.get(infoUrl, { timeout: 8000 });

    if (data && data.success !== false) {
      logger.debug(
        `Pixeldrain file: ${data.name}, size: ${data.size}, type: ${data.mime_type}`
      );
    }
  } catch (err) {
    // Info check is optional — the direct URL may still work
    logger.debug(`Pixeldrain info check failed (non-critical): ${err.message}`);
  }

  return {
    directUrl,
    headers: {}, // Pixeldrain doesn't require special headers
  };
}

module.exports = { extract };

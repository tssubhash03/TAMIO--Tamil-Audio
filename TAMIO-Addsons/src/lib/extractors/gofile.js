// ============================================
// Gofile Extractor
// ============================================
// Gofile requires a two-step process:
//
//   1. Get a "guest account" token from their API
//   2. Use that token to fetch the content of a folder/file page
//   3. Extract the direct download URL from the API response
//
// Page URL format: https://gofile.io/d/abc123
// The "abc123" part is the content ID.

const axios = require("axios");
const logger = require("../../utils/logger");

/**
 * Extract direct download URL(s) from a Gofile page URL.
 *
 * @param {string} url - e.g. "https://gofile.io/d/abc123"
 * @returns {Object|null} - { directUrl, headers }
 */
async function extract(url) {
  // Extract content ID from URL
  const match = url.match(/gofile\.io\/d\/([a-zA-Z0-9]+)/);
  if (!match) {
    logger.warn(`Could not extract Gofile content ID from: ${url}`);
    return null;
  }

  const contentId = match[1];

  try {
    // Step 1: Create a guest account to get a token
    const accountRes = await axios.get(
      "https://api.gofile.io/accounts",
      {
        method: "POST",
        timeout: 10000,
      }
    );

    // Gofile API may change — handle both old and new response formats
    let token = null;
    if (accountRes.data && accountRes.data.data) {
      token = accountRes.data.data.token;
    }

    if (!token) {
      // Try creating account with POST
      const postRes = await axios.post(
        "https://api.gofile.io/accounts",
        {},
        { timeout: 10000 }
      );
      if (postRes.data && postRes.data.data) {
        token = postRes.data.data.token;
      }
    }

    if (!token) {
      logger.warn("Could not get Gofile guest token");
      return null;
    }

    // Step 2: Fetch the content (file/folder) details using the token
    const contentRes = await axios.get(
      `https://api.gofile.io/contents/${contentId}?wt=4fd6sg89d7s6`,
      {
        headers: {
          Authorization: `Bearer ${token}`,
        },
        timeout: 10000,
      }
    );

    if (
      !contentRes.data ||
      contentRes.data.status !== "ok" ||
      !contentRes.data.data
    ) {
      logger.warn(`Gofile content not found or expired: ${contentId}`);
      return null;
    }

    const content = contentRes.data.data;

    // Step 3: Find the first video file in the content
    // Gofile content can be a folder with multiple files
    let directUrl = null;

    if (content.type === "file") {
      directUrl = content.link;
    } else if (content.children || content.contents) {
      // It's a folder — look for video files
      const children = content.children || content.contents;
      const entries = typeof children === "object" ? Object.values(children) : children;
      
      for (const child of entries) {
        if (
          child.type === "file" &&
          child.link &&
          /\.(mp4|mkv|avi|mov|webm)$/i.test(child.name || "")
        ) {
          directUrl = child.link;
          logger.debug(`Found video in Gofile folder: ${child.name}`);
          break;
        }
      }

      // If no video file found by extension, just take the first file
      if (!directUrl && entries.length > 0) {
        const first = entries[0];
        if (first.link) directUrl = first.link;
      }
    }

    if (!directUrl) {
      logger.warn(`No downloadable file found in Gofile: ${contentId}`);
      return null;
    }

    return {
      directUrl,
      headers: {
        Cookie: `accountToken=${token}`,
        // Some Gofile downloads need a referer
        Referer: "https://gofile.io/",
      },
    };
  } catch (err) {
    logger.error(`Gofile extraction failed: ${err.message}`);
    return null;
  }
}

module.exports = { extract };

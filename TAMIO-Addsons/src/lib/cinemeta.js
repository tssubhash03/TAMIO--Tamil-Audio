// ============================================
// Cinemeta Metadata Resolver
// ============================================
// PURPOSE:
//   When Nuvio asks for streams, it sends an IMDb ID like "tt15654328".
//   But to search 1TamilMV, we need the movie's NAME and YEAR.
//   This module calls Cinemeta (a free public movie database used by
//   Stremio/Nuvio) to convert:
//       tt15654328  →  { title: "Leo", year: 2023 }
//
// HOW IT WORKS:
//   Cinemeta has a simple URL pattern:
//     https://v3-cinemeta.strem.io/meta/movie/tt15654328.json
//   We fetch that URL, read the JSON response, and extract the title + year.

const axios = require("axios");
const logger = require("../utils/logger");

const CINEMETA_BASE = "https://v3-cinemeta.strem.io";

/**
 * Look up a movie or series by IMDb ID.
 *
 * @param {string} type - "movie" or "series"
 * @param {string} imdbId - IMDb ID like "tt15654328"
 * @returns {Object|null} - { title, year, originalTitle } or null if not found
 *
 * EXAMPLE:
 *   const meta = await resolveMetadata("movie", "tt15654328");
 *   // meta = { title: "Leo", year: 2023 }
 */
async function resolveMetadata(type, imdbId) {
  try {
    const url = `${CINEMETA_BASE}/meta/${type}/${imdbId}.json`;
    logger.debug(`Cinemeta lookup: ${url}`);

    const { data } = await axios.get(url, { timeout: 8000 });

    if (!data || !data.meta) {
      logger.warn(`Cinemeta returned no metadata for ${imdbId}`);
      return null;
    }

    const meta = data.meta;

    // Extract release year from releaseInfo (e.g. "2023" or "2023-")
    let year = null;
    if (meta.releaseInfo) {
      const match = meta.releaseInfo.match(/(\d{4})/);
      if (match) year = parseInt(match[1], 10);
    } else if (meta.year) {
      year = parseInt(meta.year, 10);
    }

    const result = {
      title: meta.name,
      year: year,
      // Some movies have alternate titles useful for searching
      originalTitle: meta.originalTitle || meta.name,
      // For series: season/episode info is extracted by the stream route
    };

    logger.info(`📽️  Resolved ${imdbId} → "${result.title}" (${result.year})`);
    return result;
  } catch (err) {
    logger.error(`Cinemeta lookup failed for ${imdbId}:`, err.message);
    return null;
  }
}

module.exports = { resolveMetadata };

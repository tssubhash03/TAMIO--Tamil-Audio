// ============================================
// Cache — Simple in-memory cache with expiry
// ============================================
// PURPOSE:
//   When you open a movie in Nuvio, our add-on scrapes 1TamilMV to find
//   download links. Scraping takes a few seconds. If you open the same
//   movie again 5 minutes later, we don't want to scrape again — we want
//   to instantly return the same results.
//
//   This cache stores results in your computer's RAM (memory) with a
//   time-to-live (TTL). After the TTL expires, the cached result is
//   automatically deleted so fresh results are fetched next time.
//
// HOW IT WORKS:
//   cache.set("tt1234567", streamResults, 120)  → stores for 120 minutes
//   cache.get("tt1234567")                      → returns stored results (or null if expired)

const logger = require("../utils/logger");

// Bounded LRU+TTL store so 24/7 cloud containers (512MB RAM) never leak memory
const MAX_CACHE_ENTRIES = 600;
const store = new Map();

// Default TTL from .env (in minutes), fallback to 120 minutes (2 hours)
function getDefaultTTL() {
  return parseInt(process.env.CACHE_TTL_MINUTES || "120", 10);
}

function sweepExpired() {
  const now = Date.now();
  for (const [k, v] of store.entries()) {
    if (now > v.expiresAt) store.delete(k);
  }
}

/**
 * Store a value in the cache.
 *
 * @param {string} key - Cache key (usually the IMDb ID like "tt1234567")
 * @param {any} data - The data to cache (stream results array)
 * @param {number} [ttlMinutes] - How many minutes to keep it (default from .env)
 */
function set(key, data, ttlMinutes) {
  const ttl = ttlMinutes || getDefaultTTL();
  const expiresAt = Date.now() + ttl * 60 * 1000;
  if (store.has(key)) store.delete(key);
  if (store.size >= MAX_CACHE_ENTRIES) {
    sweepExpired();
    while (store.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = store.keys().next().value;
      if (oldestKey === undefined) break;
      store.delete(oldestKey);
    }
  }
  store.set(key, { data, expiresAt });
  logger.debug(`Cache SET: ${key} (expires in ${ttl}m)`);
}

/**
 * Retrieve a value from the cache.
 * Returns null if the key doesn't exist or has expired.
 *
 * @param {string} key - Cache key
 * @returns {any|null} - The cached data, or null
 */
function get(key) {
  const entry = store.get(key);
  if (!entry) return null;

  // Check if it has expired
  if (Date.now() > entry.expiresAt) {
    store.delete(key);
    logger.debug(`Cache EXPIRED: ${key}`);
    return null;
  }

  // Refresh LRU order on read
  store.delete(key);
  store.set(key, entry);
  logger.debug(`Cache HIT: ${key}`);
  return entry.data;
}

/**
 * Delete a specific key from the cache.
 */
function del(key) {
  store.delete(key);
}

/**
 * Clear the entire cache.
 */
function clear() {
  store.clear();
  logger.info("Cache cleared");
}

/**
 * Get cache stats (for debugging).
 */
function stats() {
  const now = Date.now();
  let active = 0;
  for (const entry of store.values()) {
    if (entry.expiresAt > now) active++;
  }
  return { total: store.size, active, expired: store.size - active };
}

module.exports = { set, get, del, clear, stats };

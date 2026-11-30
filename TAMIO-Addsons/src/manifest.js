// ============================================
// TAMIO Add-on Manifest (Stremio / Nuvio Protocol)
// ============================================
// This file tells Nuvio what your add-on can do.
// "resources: stream"  → we provide playable video links
// "types: movie/series" → we support both movies and TV series
// "idPrefixes: tt"      → we expect IMDb IDs (like tt1234567)

const manifest = {
  id: "community.tamio.addsons",
  version: "1.0.0",
  name: "TAMIO - Tamil & Dubbed Movies",
  description:
    "Stream Tamil, Tamil-dubbed, and Multi-Audio movies & series from 1TamilMV via direct file hosters & P2P magnet fallback. Built for Stremio/Nuvio.",

  // We provide stream links (playable video URLs)
  resources: ["stream"],

  // We support movies and TV series
  types: ["movie", "series"],

  // We only understand IMDb IDs (they start with "tt")
  idPrefixes: ["tt"],

  // Catalog is not provided — we rely on Nuvio's built-in catalogs (Cinemeta)
  // to show movie posters / search. We only kick in when the user clicks a
  // movie and Nuvio asks us "do you have streams for tt1234567?"
  catalogs: [],

  behaviorHints: {
    // Allow Nuvio to send HTTP headers we specify (needed for some file hosters
    // that require a Referer or User-Agent to serve the video)
    configurable: false,
    configurationRequired: false,
  },
};

module.exports = manifest;

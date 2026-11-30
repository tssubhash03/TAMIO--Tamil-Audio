# TAMIO-Addsons 🎬

**Stremio / Nuvio Add-on for Tamil & Tamil-Dubbed Movies & Series (Hybrid Direct CDN + Magnet P2P)**

A custom Node.js add-on that scrapes 1TamilMV with strict title, sequel, year, and season/episode matching, returning **Direct High-Speed CDN** streams first (working natively in both **Nuvio** and **Stremio**) and falling back to **P2P Magnet Torrents (`infoHash`)** for older movies, series packs, or whenever direct links are unavailable.

## Hybrid Behavior (How Streams Are Returned)

1. **Direct High-Speed CDN Links (`TAMIO 🎬`) — Priority #1 (Tamil-First)**
   - Extracts playable HTTPS streams via `[DIRECT LINK]` (`Cyberloom` / `Stackmint` / `InkVoyage` → `MessyCloud`) and file hosters (`Pixeldrain`, `Gofile`, `Streamtape`, `HubCloud`), with resolved shorteners and CDN links cached in memory.
   - Plays immediately at full CDN speed in **both Nuvio and Stremio** with zero accounts or P2P required.
2. **P2P Magnet Torrents (`TAMIO 🧲`) — Hybrid Fallback & Pack Support**
   - Extracts `magnet:` `infoHash` (normalizing Base32/Hex hashes), byte size (`xl`), and trackers from official 1TamilMV releases (`priority=true`), injecting verified live public trackers first in `sources` so **both Nuvio and Stremio** discover peers quickly even on older torrents.
   - For multi-movie trilogies/collections and TV series packs, downloads the paired `.torrent` attachment (cached 24h) to compute the exact **0-based `fileIdx`** (skipping `.pad/` and `.txt` files) and per-file byte size so clicking *Iron Man*, *Iron Man 3*, or *S01E02* plays the exact right file instead of the largest file in the pack.
   - Live-scrapes UDP trackers (BEP 15) in parallel to sort **highest-seeder torrents first**.
   - Note: Play magnet streams directly inside **Nuvio** or **Stremio** via the installed TAMIO add-on (`http://localhost:7000/manifest.json`) rather than clicking `.torrent` or `MAGNET` buttons in a browser (which can fail in Stremio's external URL bar with *"Failed to parse magnet link"*).
3. **Browser View Fallback (`TAMIO 🌐`) — Last Resort**
   - If direct CDN links are unavailable, includes up to 2 `externalUrl` browser links (`byseraguci.com` Tamil Dubbed / View Online) below playable streams.

## Features

- 🇮🇳 **Strict Tamil-First Language Priority** — Official Pure Tamil and Tamil-included Multi-Audio (`Tamil + ...`) releases always outrank other languages; non-Tamil streams are hidden whenever Tamil streams exist
- 🎯 **Strict Title, Sequel & Season Matching** — Filters out unrelated sequels, audio/OST/BGM albums, and mismatched episodes
- ⚡ **Direct CDN First + Cached Extractors** — Fast HTTP streaming for new releases with shortener + CDN URL caching
- 📁 **Exact Pack `fileIdx` Selection** — Picks exact movies inside collections (`Iron Man Trilogy`) and exact episodes inside season packs (`S01-S08`, `.pad/`-aware)
- 📊 **Live UDP Seeder Sorting & Healthy Tracker Injection** — Probes live public trackers and places responding trackers first for faster P2P peer discovery
- 🧠 **Dynamic Cloudflare DNS Edge Failover** — Pre-warms fastest edge IPs at startup and recovers automatically across DNS records

## Quick Start

```bash
# 1. Navigate to the project folder
cd D:\TAMIO-Addsons

# 2. Install dependencies
npm install

# 3. Copy .env.example to .env and adjust preferences if needed
copy .env.example .env

# 4. Start the server
npm start

# 5. Add to Nuvio or Stremio
# Paste this manifest URL into Settings → Addons:
# http://localhost:7000/manifest.json
```

> **Speed Note:** New releases with `TAMIO 🎬` (Direct CDN) stream at full HTTPS speed. Older titles or multi-season series that only have native `TAMIO 🧲` P2P torrents depend on active torrent seeders; if a torrent shows low/0 seeders in free P2P, only a Debrid service can cache it for instant HTTP streaming.

## Deploy 24/7 to Cloud (Render / Koyeb / Railway)

Because **TAMIO-Addsons** uses a persistent Express server plus BitTorrent UDP tracker scraping (`dgram`), deploy it on a Node/Docker web host (Render, Koyeb, or Railway — avoid serverless workers like Vercel that block raw UDP sockets).

1. **Push this repository to GitHub:**
   ```bash
   git remote add origin https://github.com/<your-username>/TAMIO-Addsons.git
   git push -u origin main
   ```
2. **Deploy via Render, Koyeb, or Railway:**
   - **Render:** Create a **Blueprint** or **Web Service** pointing to your GitHub repo (`render.yaml` is auto-detected with `/health` check and default environment variables).
   - **Koyeb / Railway:** Connect your GitHub repo — either auto-builds with `Dockerfile` or runs `npm start`.
3. **Install in Nuvio or Stremio:**
   Copy your deployed public URL and add `/manifest.json` in **Settings → Addons**:
   ```text
   https://<your-app-domain>/manifest.json
   ```

> **Cloud IP Note:** Some cloud datacenter IPs can occasionally be rate-limited or challenged by Cloudflare on `1tamilmv.money` or `cyberloom.best`, and Render's free tier sleeps after 15 minutes of inactivity (~30–50s wake-up on the first request unless kept warm via `/health`). If a cloud region hits Cloudflare `403` blocks, try another cloud region/provider or expose your local PC via Cloudflare Tunnel (`cloudflared tunnel --url http://localhost:7000`).

## Project Structure

```
TAMIO-Addsons/
├── .env                         # Your local configuration (git-ignored)
├── .env.example                 # Template configuration
├── Dockerfile                   # Production Node 22 container image
├── .dockerignore                # Container build exclusions
├── render.yaml                  # Render Blueprint (free web service + /health)
├── package.json                 # Node.js project config & dependencies
└── src/
    ├── index.js                 # Main Express server entry point
    ├── manifest.js              # Stremio / Nuvio add-on manifest
    ├── routes/
    │   └── stream.js            # /stream/:type/:id.json hybrid resolver
    ├── lib/
    │   ├── cinemeta.js          # IMDb ID → title & year resolver
    │   ├── mirror.js            # Configured 1TamilMV URL checker
    │   ├── matcher.js           # Shared word/sequel/year/season matcher
    │   ├── scraper.js           # 1TamilMV search API & thread parser
    │   ├── torrent.js           # Magnet parser, Base32→Hex, .torrent bencode, UDP scrape
    │   ├── cache.js             # In-memory TTL cache
    │   └── extractors/          # Direct shortener & file hoster extractors
    │       ├── index.js         # Extractor router
    │       ├── shortener.js     # Cyberloom / Stackmint / InkVoyage resolver
    │       ├── messycloud.js    # MessyCloud direct CDN extractor
    │       ├── pixeldrain.js    # Pixeldrain extractor
    │       ├── gofile.js        # Gofile extractor
    │       ├── streamtape.js    # Streamtape extractor
    │       └── hubcloud.js      # HubCloud extractor
    └── utils/
        ├── http.js              # Axios client with no keep-alive & DNS failover
        └── logger.js            # Timestamped colored logger
```

## Configuration (`.env`)

| Variable | Description | Default |
|----------|-------------|---------|
| `PORT` | Server port | `7000` |
| `TAMILMV_URL` | Active 1TamilMV site URL (no trailing slash) | `https://www.1tamilmv.money` |
| `PREFERRED_LANGS` | Comma-separated language priority | `Tamil,Tamil-Dubbed,Multi-Audio` |
| `PREFERRED_QUALITIES` | Comma-separated quality priority | `1080p,720p,4K,2160p` |
| `CACHE_TTL_MINUTES` | In-memory cache duration in minutes | `120` |
| `MAX_STREAMS` | Maximum streams returned per request (capped at 30) | `20` |
| `DEBUG` | Enable debug log output (`true` / `false`) | `false` |

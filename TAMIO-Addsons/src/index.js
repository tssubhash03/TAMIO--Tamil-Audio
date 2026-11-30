// ============================================
// TAMIO Add-on — Main Server Entry Point
// ============================================
require("dotenv").config();

const express = require("express");
const cors = require("cors");
const manifest = require("./manifest");
const streamRoute = require("./routes/stream");
const siteManager = require("./lib/mirror");
const logger = require("./utils/logger");

const app = express();
const PORT = parseInt(process.env.PORT || "7000", 10) || 7000;

// Respect X-Forwarded-Proto / Host behind Render, Koyeb, Railway, or reverse proxies
app.set("trust proxy", 1);

// Allow Nuvio / Stremio to call our add-on
app.use(cors());

// GET /manifest.json — Nuvio fetches this to learn about our add-on
app.get("/manifest.json", (req, res) => {
  res.setHeader("Content-Type", "application/json");
  res.json(manifest);
});

// GET /stream/:type/:id.json — Nuvio calls this for playable video links
app.use("/stream", streamRoute);

// Lightweight health check for cloud PaaS probes (Render / Koyeb / Railway)
app.get("/health", (req, res) => {
  res.json({ ok: true, status: "healthy" });
});

// Root info endpoint
app.get("/", (req, res) => {
  const host = req.get("host") || `localhost:${PORT}`;
  const proto = req.protocol || "http";
  res.json({
    status: "TAMIO Add-on is running ✅",
    site: siteManager.getSiteUrl(),
    manifest: `${proto}://${host}/manifest.json`,
  });
});

// Start the server
async function start() {
  logger.info("🚀 Starting TAMIO Add-on...");

  // Start listening immediately on 0.0.0.0 for container/PaaS compatibility
  const server = app.listen(PORT, "0.0.0.0", () => {
    logger.info(`✅ TAMIO Add-on running on port ${PORT}`);
    logger.info(`📋 Manifest: http://localhost:${PORT}/manifest.json`);
    logger.info(`🌐 Using site: ${siteManager.getSiteUrl()}`);
  });

  const shutdown = (signal) => {
    logger.info(`Received ${signal}, shutting down gracefully...`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));

  // Check if the site is reachable (non-blocking)
  const alive = await siteManager.checkSite();
  if (!alive) {
    logger.warn("⚠️  Site may be down. Update TAMILMV_URL in .env if needed.");
  }
}

start();

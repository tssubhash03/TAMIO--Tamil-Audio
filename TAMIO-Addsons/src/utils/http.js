// ============================================
// Shared HTTP Client (No Keep-Alive + Dynamic DNS Edge Failover)
// ============================================
// Node's default keep-alive HTTPS sockets often hang or drop with ECONNRESET
// against Cloudflare-proxied sites, and OS DNS can list a throttled/blackholed
// edge IP first. Using keepAlive: false plus score-ranked dynamic failover across
// DNS A/AAAA records keeps requests fast and reliable with zero hardcoded IPs.

const dns = require("dns");
const https = require("https");
const axios = require("axios");

const DEFAULT_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const DEFAULT_HEADERS = {
  "User-Agent": DEFAULT_USER_AGENT,
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.9,ta;q=0.8",
};

const httpClient = axios.create({
  httpsAgent: new https.Agent({ keepAlive: false }),
  timeout: 8000,
  headers: DEFAULT_HEADERS,
});

const dnsCache = new Map();
const ipScores = new Map(); // key: `${hostname}:${ip}` -> number in [-4, 6]
const agentByIp = new Map();

function getAgentForAddress(addr) {
  const key = `${addr.address}:${addr.family}`;
  let agent = agentByIp.get(key);
  if (!agent) {
    agent = new https.Agent({
      keepAlive: false,
      lookup: (_host, opts, cb) => {
        process.nextTick(() => {
          if (opts && opts.all) {
            cb(null, [{ address: addr.address, family: addr.family }]);
          } else {
            cb(null, addr.address, addr.family);
          }
        });
      },
    });
    agentByIp.set(key, agent);
  }
  return agent;
}

async function resolveHostAddresses(hostname) {
  const now = Date.now();
  const cached = dnsCache.get(hostname);
  if (cached && cached.expiresAt > now) {
    return cached.addrs;
  }
  return new Promise((resolve) => {
    dns.lookup(hostname, { all: true }, (err, addrs) => {
      if (err || !Array.isArray(addrs) || addrs.length === 0) {
        return resolve([]);
      }
      const sorted = [
        ...addrs.filter((a) => a.family === 4),
        ...addrs.filter((a) => a.family !== 4),
      ];
      dnsCache.set(hostname, { addrs: sorted, expiresAt: now + 5 * 60 * 1000 });
      resolve(sorted);
    });
  });
}

function adjustIpScore(hostname, ip, delta) {
  const key = `${hostname}:${ip}`;
  const prev = ipScores.get(key) || 0;
  ipScores.set(key, Math.max(-4, Math.min(6, prev + delta)));
}

function getOrderedAddresses(hostname, addrs) {
  if (addrs.length <= 1) return addrs;
  return [...addrs].sort((a, b) => {
    const sA = ipScores.get(`${hostname}:${a.address}`) || 0;
    const sB = ipScores.get(`${hostname}:${b.address}`) || 0;
    return sB - sA;
  });
}

/**
 * GET request with dynamic DNS-IP failover + fast retry for Cloudflare resets/timeouts.
 */
async function getWithRetry(url, options = {}, retries = 3) {
  let hostname = null;
  let ordered = [];
  try {
    const u = new URL(url);
    if (u.protocol === "https:") {
      hostname = u.hostname;
      const addrs = await resolveHostAddresses(hostname);
      ordered = getOrderedAddresses(hostname, addrs);
    }
  } catch {}

  let lastErr;
  let timeoutCount = 0;
  let fastResetsUsed = 0;
  const maxFastResets = 2;
  const triedIps = new Set();

  for (let i = 0; i <= retries; i++) {
    if (hostname && ordered.length > 1) {
      ordered = getOrderedAddresses(hostname, ordered);
    }
    let chosenAddr = null;
    if (ordered.length > 0) {
      chosenAddr = ordered.find((a) => !triedIps.has(a.address));
      if (!chosenAddr) {
        triedIps.clear();
        chosenAddr = ordered[0];
      }
      triedIps.add(chosenAddr.address);
    }

    const reqOpts =
      chosenAddr && !options.httpsAgent
        ? { ...options, httpsAgent: getAgentForAddress(chosenAddr) }
        : options;

    try {
      const res = await httpClient.get(url, reqOpts);
      if (hostname && chosenAddr) {
        adjustIpScore(hostname, chosenAddr.address, 2);
      }
      return res;
    } catch (err) {
      lastErr = err;
      const status = err.response && err.response.status;
      if (status && status >= 400 && status < 500 && status !== 429) {
        throw err;
      }

      if (hostname && chosenAddr) {
        adjustIpScore(hostname, chosenAddr.address, -2);
      }

      const isFastReset = err.code === "ECONNRESET" || err.code === "EPIPE";
      if (isFastReset && fastResetsUsed < maxFastResets) {
        fastResetsUsed++;
        retries++;
        await new Promise((r) => setTimeout(r, 120 * fastResetsUsed));
        continue;
      }

      const isTimeout = err.code === "ECONNABORTED" || err.code === "ETIMEDOUT";
      if (isTimeout) {
        timeoutCount++;
        if (timeoutCount >= Math.max(3, ordered.length + 1)) break;
      }

      if (i < retries) {
        await new Promise((r) => setTimeout(r, 250 * (i + 1)));
      }
    }
  }
  throw lastErr;
}

module.exports = {
  httpClient,
  getWithRetry,
  DEFAULT_USER_AGENT,
  DEFAULT_HEADERS,
};

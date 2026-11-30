// ============================================
// Logger — Simple colored console logging
// ============================================
// Usage:
//   const logger = require('./utils/logger');
//   logger.info("Server started");
//   logger.warn("Mirror down");
//   logger.error("Failed to scrape", err);

function timestamp() {
  return new Date().toLocaleTimeString("en-IN", { hour12: false });
}

const logger = {
  info: (...args) => console.log(`[${timestamp()}] [INFO]`, ...args),
  warn: (...args) => console.warn(`[${timestamp()}] [WARN]`, ...args),
  error: (...args) => console.error(`[${timestamp()}] [ERROR]`, ...args),
  debug: (...args) => {
    if (process.env.DEBUG === "true") {
      console.log(`[${timestamp()}] [DEBUG]`, ...args);
    }
  },
};

module.exports = logger;

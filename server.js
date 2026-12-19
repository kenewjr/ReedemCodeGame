import http from "node:http";
import os from "node:os";
import { handleRequest } from "./src/routes.js";
import { initDb, pruneHistory, addLog } from "./src/db.js";
import { loadConfig } from "./src/state.js";
import { drainQueue } from "./src/delivery.js";
import { isPolling, resetPollScheduler, runPoll } from "./src/poller.js";

export { checkRateLimit, isValidChannelId } from "./src/routes.js";
export { apiCache, getCachedApi, setCachedApi } from "./src/cache.js";
export { resetPollScheduler, runPoll };

export const server = http.createServer((req, res) => {
  handleRequest(req, res).catch(err => {
    console.error("Request failed:", err.name);
    if (res.headersSent) return res.destroy();
    res.writeHead(500, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: false, error: "Internal server error" }));
  });
});

const PORT = process.env.PORT || 3000;

// Helper: Get non-internal IPv4 LAN addresses
function getLanAddresses() {
  const interfaces = os.networkInterfaces();
  const addresses = [];
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name] || []) {
      if (iface.family === "IPv4" && !iface.internal) {
        addresses.push(iface.address);
      }
    }
  }
  return addresses;
}

// Initialize Database & Start Server (Only when not running in unit test mode)
if (!process.env.TEST_DB_PATH) {
  initDb().then(() => {
    server.listen(PORT, "0.0.0.0", () => {
      const lanAddrs = getLanAddresses();
      const lanStr = lanAddrs.length > 0 ? lanAddrs.map(ip => `http://${ip}:${PORT}`).join(", ") : `http://0.0.0.0:${PORT}`;
      console.log(`🚀 RedeemRelay Server running on:`);
      console.log(`   - Local:   http://localhost:${PORT}`);
      if (lanAddrs.length > 0) {
        lanAddrs.forEach(ip => console.log(`   - Network: http://${ip}:${PORT}`));
      } else {
        console.log(`   - Network: http://0.0.0.0:${PORT}`);
      }
      addLog("INFO", "SERVER_START", `RedeemRelay server started on port ${PORT} (LAN: ${lanStr})`);

      if (process.env.PRUNE_HISTORY !== "0") {
        const prune = () => pruneHistory().catch(err => console.error("History retention:", err.message));
        prune();
        setInterval(prune, 86400000).unref();
      }

      // Retry independently of scraping, including after a process restart.
      const flush = () => {
        if (!isPolling) drainQueue(loadConfig()).catch(err => console.error("Delivery queue:", err.message));
      };
      flush();
      setInterval(flush, 2000).unref();

      // Set dynamic background poll interval scheduler
      resetPollScheduler(loadConfig().pollSeconds || 60);

      // Run initial poll after 5s
      // ponytail: 5s delay lets camofox fully ready in Docker; lower if running standalone
      setTimeout(runPoll, 5000);
    });
  }).catch(err => {
    console.error("Failed to initialize database:", err);
  });
}

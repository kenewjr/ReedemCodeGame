import { queueStatus } from "./delivery.js";
import { getCachedApi, setCachedApi, clearApiCache } from "./cache.js";
import { isPolling, lastPollMs, lastPollPhase, pollProgress, resetPollScheduler, runPoll } from "./poller.js";
import { serveStatic, respondWithCompression } from "./http.js";
import { saveCodeCandidate, getCodeRecords, getCodeCounts, updateCodeStatus, deleteExpiredCodes,
  allowsGame, recordDelivery, getAllSourceHealth, addLog, getSystemLogs } from "./db.js";
import pkg from "../package.json" with { type: "json" };
import { loadConfig, saveConfig } from "./state.js";
import { GAME_REGISTRY } from "./games/registry.js";
import { renderMessage, renderDiscordEmbed, formatTags } from "./template.js";
import { sendDiscordWebhook, publishDiscordMessage } from "./discord.js";
// Simple sliding window in-memory Rate Limiter per IP for /api/public/*
const rateLimitMap = new Map();
function checkRateLimit(ip, limit = 60, windowMs = 60000) {
  const now = Date.now();
  if (!rateLimitMap.has(ip)) {
    rateLimitMap.set(ip, []);
  }
  const timestamps = rateLimitMap.get(ip).filter(t => now - t < windowMs);
  if (timestamps.length >= limit) {
    return false;
  }
  timestamps.push(now);
  rateLimitMap.set(ip, timestamps);
  return true;
}

// Cleanup rate limit map every 5 minutes
setInterval(() => {
  const now = Date.now();
  for (const [ip, timestamps] of rateLimitMap.entries()) {
    const valid = timestamps.filter(t => now - t < 60000);
    if (valid.length === 0) rateLimitMap.delete(ip);
    else rateLimitMap.set(ip, valid);
  }
}, 5 * 60 * 1000).unref();

// Channel ID format validator (must be empty or 17-20 digit numeric snowflake)
function isValidChannelId(channelId) {
  if (channelId === undefined || channelId === null) return true;
  const str = String(channelId).trim();
  if (!str) return true;
  return /^\d{17,20}$/.test(str);
}

let requests = 0, errors5xx = 0, totalMs = 0;

export async function handleRequest(req, res) {
  const started = performance.now();
  res.once("finish", () => {
    requests++;
    totalMs += performance.now() - started;
    if (res.statusCode >= 500) errors5xx++;
  });
  const url = new URL(req.url, `http://${req.headers.host}`);
  const config = loadConfig();
  const clientIp = req.headers["x-forwarded-for"] || req.socket.remoteAddress || "127.0.0.1";

  const sendJson = (statusCode, data) => {
    const jsonStr = JSON.stringify(data);
    const headers = {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
      "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS"
    };
    return respondWithCompression(req, res, statusCode, headers, jsonStr);
  };

  if (req.method === "OPTIONS") {
    return sendJson(204, {});
  }

  const readBody = () => new Promise((resolve) => {
    let body = "";
    req.on("data", chunk => body += chunk);
    req.on("end", () => {
      try { resolve(JSON.parse(body || "{}")); } catch { resolve({}); }
    });
  });

  if (req.method === "GET" && !url.pathname.startsWith("/api")) return serveStatic(req, res, url);

  // --- PUBLIC READ-ONLY APIs (Rate Limited) ---
  if (url.pathname === "/api/version") {
    return sendJson(200, { ok: true, version: pkg.version });
  }

  if (url.pathname === "/api/run-status") {
    return sendJson(200, { ok: true, isPolling, progress: pollProgress });
  }

  if (url.pathname.startsWith("/api/public/")) {
    if (!checkRateLimit(clientIp, 60, 60000)) {
      return sendJson(429, { ok: false, error: "Rate limit exceeded. Try again in a minute." });
    }

    if (req.method === "GET" && url.pathname === "/api/public/metrics") {
      res.setHeader("Cache-Control", "no-store");
      return sendJson(200, { ok: true, requests, errors5xx, uptimeSeconds: Math.floor(process.uptime()),
        rssBytes: process.memoryUsage.rss(), averageMs: requests ? Math.round(100 * totalMs / requests) / 100 : 0,
        polling: isPolling, lastPollMs, lastPollPhase });
    }

    if (req.method === "GET" && url.pathname === "/api/public/codes") {
      const game = url.searchParams.get("game");
      const status = url.searchParams.get("status");
      const codeType = url.searchParams.get("code_type");
      const search = url.searchParams.get("search");
      const sort = url.searchParams.get("sort");
      const order = url.searchParams.get("order");
      const limit = parseInt(url.searchParams.get("limit") || "200", 10);
      const offset = parseInt(url.searchParams.get("offset") || "0", 10);

      const cacheKey = JSON.stringify([game, status, codeType, search, sort, order, limit, offset]);
      const cached = getCachedApi(cacheKey);
      if (cached) return sendJson(200, cached);

      const result = await getCodeRecords({ game, status, code_type: codeType, search, sort, order, limit, offset });
      const responsePayload = {
        ok: true,
        data: result.rows,
        pagination: { total: result.total, limit: result.limit, offset: result.offset }
      };
      setCachedApi(cacheKey, responsePayload);
      return sendJson(200, responsePayload);
    }

    if (req.method === "GET" && url.pathname === "/api/public/codes/export") {
      const game = url.searchParams.get("game");
      const status = url.searchParams.get("status") || "active";
      const result = await getCodeRecords({ game: game === "all" ? null : game, status, limit: 500 });
      const codesList = result.rows.map(r => r.code);
      const plainText = codesList.join("\n");

      res.writeHead(200, {
        "Content-Type": "text/plain; charset=utf-8",
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "no-cache"
      });
      return res.end(plainText);
    }

    if (req.method === "GET" && url.pathname === "/api/public/codes/count") {
      const cacheKey = "counts";
      const cached = getCachedApi(cacheKey);
      if (cached) return sendJson(200, cached);

      const counts = await getCodeCounts();
      const payload = { ok: true, data: counts };
      setCachedApi(cacheKey, payload);
      return sendJson(200, payload);
    }

    if (req.method === "GET" && url.pathname === "/api/public/sources") {
      const sources = await getAllSourceHealth();
      return sendJson(200, { ok: true, data: sources });
    }

    if (req.method === "GET" && url.pathname === "/api/public/games") {
      return sendJson(200, { ok: true, data: GAME_REGISTRY });
    }

    if (req.method === "GET" && url.pathname === "/api/public/status") {
      return sendJson(200, { ok: true, isPolling, pollInterval: config.pollSeconds });
    }

    if (req.method === "GET" && url.pathname === "/api/public/deliveries") {
      try {
        return sendJson(200, { ok: true, ...await queueStatus() });
      } catch {
        return sendJson(503, { ok: false, error: "Delivery queue unavailable" });
      }
    }

    if (req.method === "GET" && url.pathname === "/api/public/logs") {
      const limit = parseInt(url.searchParams.get("limit") || "100", 10);
      const level = url.searchParams.get("level") || null;
      const logs = await getSystemLogs(limit, level);
      return sendJson(200, { ok: true, data: logs });
    }

  }

  if (req.method === "POST" && url.pathname === "/api/manual-code") {
    const body = await readBody();
    if (!body.game || !body.code) {
      return sendJson(400, { ok: false, error: "Missing required game or code" });
    }
    if (!GAME_REGISTRY[body.game]) {
      return sendJson(400, { ok: false, error: "Unsupported game" });
    }

    const cand = {
      game: body.game,
      code: body.code.trim().toUpperCase(),
      status: body.status || "active",
      codeType: body.codeType || "redeem",
      server: body.server || "All",
      rewards: body.rewards || "",
      expires: body.expires || "",
      notes: body.notes || "Manually inserted code",
      isManual: true,
      sources: ["manual-entry"]
    };

    const resData = await saveCodeCandidate(cand);
    clearApiCache();
    await addLog("INFO", "MANUAL_CODE", `Manually added code ${cand.code} for ${cand.game}`);
    return sendJson(200, { ok: true, data: resData });
  }

  if (req.method === "POST" && url.pathname === "/api/code-status") {
    const body = await readBody();
    if (!body.game || !body.code || !body.status) {
      return sendJson(400, { ok: false, error: "Missing required fields: game, code, status" });
    }
    if (!GAME_REGISTRY[body.game] || !["active", "unconfirmed", "expired"].includes(body.status)) {
      return sendJson(400, { ok: false, error: "Unsupported game or status" });
    }

    const updated = await updateCodeStatus(body.game, body.code.trim().toUpperCase(), body.status);
    clearApiCache();
    await addLog("INFO", "MANUAL_STATUS_CHANGE", `Manually updated code ${body.code} (${body.game}) status to ${body.status}`);
    return sendJson(200, { ok: true, data: updated });
  }

  // --- MANAGEMENT APIs ---
  if (url.pathname.startsWith("/api/config") || ["/api/run-now", "/api/test-webhook", "/api/force-send"].includes(url.pathname)) {

    if (req.method === "DELETE" && url.pathname === "/api/config/codes/expired") {
      const game = url.searchParams.get("game") || "all";
      const deleted = await deleteExpiredCodes(game);
      clearApiCache();
      await addLog("INFO", "DELETE_EXPIRED_CODES", `Deleted ${deleted} expired code(s) for game: ${game}`);
      return sendJson(200, { ok: true, deleted });
    }

    if (req.method === "GET" && url.pathname === "/api/config") {
      return sendJson(200, { ok: true, config: loadConfig() });
    }

    if (req.method === "PUT" && url.pathname === "/api/config") {
      const body = await readBody();
      if (Array.isArray(body.webhooks)) {
        for (const hook of body.webhooks) {
          if (!isValidChannelId(hook.channelId)) {
            return sendJson(400, { ok: false, error: `Channel ID format tidak valid pada webhook "${hook.name || hook.id}". Channel ID harus berupa 17-20 digit angka.` });
          }
        }
      }
      const updatedCfg = { ...loadConfig(), ...body };
      saveConfig(updatedCfg);
      if (body.pollSeconds) {
        resetPollScheduler(body.pollSeconds);
      }
      addLog("INFO", "CONFIG_UPDATE", "Configuration updated via Admin Dashboard API", { pollSeconds: updatedCfg.pollSeconds }).catch(() => {});
      return sendJson(200, { ok: true, message: "Configuration saved successfully", config: updatedCfg });
    }

    // Granular Webhook APIs
    if (req.method === "POST" && url.pathname === "/api/config/webhooks") {
      const body = await readBody();
      if (!isValidChannelId(body.channelId)) {
        return sendJson(400, { ok: false, error: "Channel ID format tidak valid. Channel ID harus berupa 17-20 digit angka." });
      }
      const newWebhook = {
        id: body.id || "hook-" + Date.now(),
        name: body.name || "New Webhook",
        url: body.url || "",
        username: body.username || "",
        avatarUrl: body.avatarUrl || "",
        autoPublish: !!body.autoPublish,
        channelId: body.channelId || "",
        enabled: body.enabled !== false,
        allGames: body.allGames !== false,
        games: Array.isArray(body.games) ? body.games : Object.keys(GAME_REGISTRY),
        rolesToTag: Array.isArray(body.rolesToTag) ? body.rolesToTag : [],
        usersToTag: Array.isArray(body.usersToTag) ? body.usersToTag : [],
        customMessage: body.customMessage || ""
      };
      const currentCfg = loadConfig();
      const webhooks = currentCfg.webhooks || [];
      webhooks.push(newWebhook);
      saveConfig({ ...currentCfg, webhooks });
      addLog("INFO", "WEBHOOK_CREATED", `Created webhook: ${newWebhook.name}`, { webhookId: newWebhook.id }).catch(() => {});
      return sendJson(201, { ok: true, webhook: newWebhook, message: "Webhook created successfully" });
    }

    if (req.method === "PUT" && url.pathname.startsWith("/api/config/webhooks/")) {
      const hookId = url.pathname.replace("/api/config/webhooks/", "").trim();
      const body = await readBody();
      if (body.channelId !== undefined && !isValidChannelId(body.channelId)) {
        return sendJson(400, { ok: false, error: "Channel ID format tidak valid. Channel ID harus berupa 17-20 digit angka." });
      }
      const currentCfg = loadConfig();
      const webhooks = currentCfg.webhooks || [];
      const idx = webhooks.findIndex(w => w.id === hookId);

      if (idx === -1) {
        return sendJson(404, { ok: false, error: `Webhook with ID ${hookId} not found` });
      }

      webhooks[idx] = {
        ...webhooks[idx],
        ...body,
        id: hookId // Ensure ID remains immutable
      };

      saveConfig({ ...currentCfg, webhooks });
      addLog("INFO", "WEBHOOK_UPDATED", `Updated webhook ${webhooks[idx].name}`, { webhookId: hookId }).catch(() => {});
      return sendJson(200, { ok: true, webhook: webhooks[idx], message: "Webhook updated successfully" });
    }

    if (req.method === "DELETE" && url.pathname.startsWith("/api/config/webhooks/")) {
      const hookId = url.pathname.replace("/api/config/webhooks/", "").trim();
      const currentCfg = loadConfig();
      const webhooks = (currentCfg.webhooks || []).filter(w => w.id !== hookId);

      saveConfig({ ...currentCfg, webhooks });
      addLog("INFO", "WEBHOOK_DELETED", `Deleted webhook ID: ${hookId}`).catch(() => {});
      return sendJson(200, { ok: true, message: `Webhook ${hookId} deleted successfully` });
    }

    if (req.method === "POST" && url.pathname === "/api/run-now") {
      runPoll();
      await addLog("INFO", "MANUAL_POLL", "Manual poll triggered via Admin Dashboard API");
      return sendJson(200, { ok: true, message: "Manual poll triggered in background" });
    }

    if (req.method === "POST" && url.pathname === "/api/test-webhook") {
      const body = await readBody();
      const testUrl = body.url || config.webhooks?.[0]?.url || "";
      await addLog("INFO", "WEBHOOK_TEST", "Testing configured webhook");
      const result = await sendDiscordWebhook(testUrl, body.message || "🔔 Test Webhook Payload from RedeemRelay!", {
        username: body.username,
        avatarUrl: body.avatarUrl
      });
      return sendJson(200, result);
    }

    if (req.method === "POST" && url.pathname === "/api/force-send") {
      const body = await readBody();
      const targetGame = body.game === "all" ? null : body.game;
      const targetStatus = body.status === "all" ? null : (body.status || "active");
      const targetWebhookId = body.webhookId || "all";

      const queryResult = await getCodeRecords({ game: targetGame, status: targetStatus, limit: 1000 });
      // Exclude test code artifacts from broadcast
      const validRecords = queryResult.rows.filter(r => !/^(HSRTEST|TESTCODE|PAG_|EXP_)/i.test(r.code));
      const targetHooks = (config.webhooks || []).filter(w => w.enabled && w.url && (targetWebhookId === "all" || w.id === targetWebhookId));

      let sentCount = 0;
      let failedCount = 0;
      const errors = [];
      const rateLimitedHooks = new Set();

      for (const hook of targetHooks) {
        const eligibleRecords = validRecords.filter(r => allowsGame(hook, r.game));
        const totalHookItems = eligibleRecords.length;

        for (let i = 0; i < totalHookItems; i++) {
          const record = eligibleRecords[i];

          if (rateLimitedHooks.has(hook.id)) {
            failedCount++;
            errors.push(`${record.code} -> ${hook.name}: Skipped due to active HTTP 429 rate limit penalty.`);
            continue;
          }

          // Rate Limit Protection Delay: ~850ms jitter between sends to same webhook
          await new Promise(r => setTimeout(r, 850));

          const isLastItem = (i === totalHookItems - 1);
          const tags = isLastItem ? formatTags(hook.rolesToTag, hook.usersToTag) : "";

          let payloadObj;
          if (hook.customMessage && hook.customMessage.trim()) {
            payloadObj = { content: renderMessage(hook.customMessage, record, tags) };
          } else {
            payloadObj = renderDiscordEmbed(record, tags);
          }

          const delivery = await sendDiscordWebhook(hook.url, payloadObj, {
            username: hook.username,
            avatarUrl: hook.avatarUrl
          });

          if (delivery.ok) {
            sentCount++;
            await recordDelivery(record.game, record.code, hook.id, "force_send", delivery.messageId, "");

            // Execute Discord Auto-Publish Crossposting if enabled
            if (hook.autoPublish && config.discordBotToken && hook.channelId && delivery.messageId) {
              const pubRes = await publishDiscordMessage(hook.channelId, delivery.messageId, config.discordBotToken);
              if (pubRes.ok) {
                await addLog("INFO", "AUTO_PUBLISH", `Crossposted message ${delivery.messageId} to announcement channel ${hook.channelId}`);
              } else {
                await addLog("WARN", "AUTO_PUBLISH_FAILED", `Failed to crosspost message ${delivery.messageId}: ${pubRes.error}`, { channelId: hook.channelId, error: pubRes.error });
              }
            }
          } else {
            failedCount++;
            const errMsg = `${record.code} -> ${hook.name}: ${delivery.error}`;
            errors.push(errMsg);
            await recordDelivery(record.game, record.code, hook.id, "force_send", "", delivery.error);

            if (delivery.error && delivery.error.includes("Rate limited")) {
              rateLimitedHooks.add(hook.id);
              await addLog("ERROR", "WEBHOOK_RATE_LIMITED", `Webhook ${hook.name} hit rate limit. Halting subsequent sends in batch.`, { webhookId: hook.id, error: delivery.error });
            } else {
              await addLog("ERROR", "FORCE_SEND_WEBHOOK_FAILED", `Force send failed for code ${record.code} to webhook ${hook.name}: ${delivery.error}`, { webhookId: hook.id, error: delivery.error });
            }
          }
        }
      }

      await addLog("INFO", "FORCE_SEND", `Force broadcast executed for ${validRecords.length} codes. Sent: ${sentCount}, Failed: ${failedCount}`, { errors });
      return sendJson(200, { ok: true, sentCount, failedCount, totalTargetCodes: validRecords.length, errors });
    }
  }

  return sendJson(404, { ok: false, error: "Endpoint not found" });
}

export { checkRateLimit, isValidChannelId };

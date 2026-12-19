import { drainQueue } from "./delivery.js";
import { loadConfig } from "./state.js";
import { clearApiCache } from "./cache.js";
import { saveCodeBatch, runAutoExpiryCleanup, startRun, finishRun, upsertSourceHealth, getAllSourceHealth, addLog } from "./db.js";
import { SOURCES } from "./sources.js";
import { parseFandomWikitext, parseHtmlCheerio, parseHoyoCodesJson } from "./parser.js";
import { fetchWithBypass } from "./fetcher.js";

let isPolling = false;

// Global Live Progress State for /api/run-status
let pollProgress = {
  phase: "idle",
  runId: null,
  sourcesChecked: 0,
  totalSources: 0,
  newCodesFound: 0,
  savedCount: 0,
  deliveriesSent: 0,
  totalDeliveries: 0,
  startedAt: null,
  finishedAt: null,
  message: "Idle"
};

let pollSchedulerTimer = null;
export function resetPollScheduler(seconds) {
  if (pollSchedulerTimer) {
    clearInterval(pollSchedulerTimer);
    pollSchedulerTimer = null;
  }
  const sec = Math.max(1, Number(seconds) || 60);
  pollSchedulerTimer = setInterval(() => {
    runPoll();
  }, sec * 1000).unref();
}

let totalPollCount = 0;
let lastPollMs = null;
let lastPollPhase = "idle";

// Core Polling Engine
async function runPoll(signal = AbortSignal.timeout(60000)) {
  if (isPolling) return;
  const started = performance.now();
  isPolling = true;
  totalPollCount++;
  let runId = null;
  const summary = { fetchedSources: 0, newCodes: 0, sentDeliveries: 0, errors: [] };
  try {
    const config = loadConfig();
    runId = await startRun("poll");
    await addLog("INFO", "POLL_START", `Poll run #${runId} started (Cycle #${totalPollCount})`, { pollSeconds: config.pollSeconds });

    const healthRecords = await getAllSourceHealth();
    const healthMap = new Map(healthRecords.map(h => [h.id, h]));

    const activeSources = SOURCES.filter(s => s.enabled && config.games?.[s.game]?.enabled !== false);
    pollProgress = {
      phase: "fetching",
      runId,
      sourcesChecked: 0,
      totalSources: activeSources.length,
      newCodesFound: 0,
      savedCount: 0,
      deliveriesSent: 0,
      totalDeliveries: 0,
      startedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      finishedAt: null,
      message: `Checking ${activeSources.length} sources across games...`
    };

    async function fetchSource(src) {
      const hInfo = healthMap.get(src.id);
      const failures = Number(hInfo?.consecutive_failures || 0);

      // Circuit Breaker Backoff Rule: If failing 5+ times, skip fetch unless on 6th poll cycle
      if (failures >= 5 && (totalPollCount % 6 !== 0)) {
        pollProgress.sourcesChecked++;
        pollProgress.updatedAt = new Date().toISOString();
        await addLog("INFO", "CIRCUIT_BREAKER_BACKOFF", `Skipping source ${src.id} (${failures} failures, backoff active)`);
        return [];
      }

      summary.fetchedSources++;
      let status = "ok";
      let httpStatus = 0;
      let errorMsg = "";
      let foundCount = 0;
      let parsed = [];

      try {
        // Jitter delay between native source requests (50ms - 150ms)
        const jitter = Math.floor(Math.random() * 100) + 50;
        await new Promise(r => setTimeout(r, jitter));

        const res = await fetchWithBypass(src.url, { timeoutMs: src.timeoutMs ?? 10000, signal });
        httpStatus = res.status;

        if (!res.ok) {
          status = "error";
          errorMsg = `HTTP ${res.status}`;
          await addLog("WARN", "SOURCE_FETCH", `Source ${src.id} returned HTTP ${res.status}`, { url: src.url });
        } else {
          const body = await res.text();

          if (src.type === "hoyo-codes-json") {
            let json = {};
            try { json = JSON.parse(body); } catch {}
            parsed = parseHoyoCodesJson(src.game, json, src.url);
          } else if (src.type === "fandom-wikitext") {
            let wikitext = body;
            try {
              const json = JSON.parse(body);
              wikitext = json.parse?.wikitext?.["*"] || body;
            } catch {}
            parsed = parseFandomWikitext(src.game, wikitext, src.url);
          } else {
            parsed = parseHtmlCheerio(src.game, body, src.url);
          }

          foundCount = parsed.length;
        }
      } catch (err) {
        status = "error";
        errorMsg = err.message;
        await addLog("ERROR", "SOURCE_FETCH", `Source ${src.id} failed: ${err.message}`, { url: src.url });
      }

      if (status === "error") summary.errors.push(`${src.id}: ${errorMsg}`);
      await upsertSourceHealth({
        ...src,
        lastStatus: status,
        lastHttpStatus: httpStatus,
        lastSuccessAt: status === "ok" ? new Date().toISOString() : "",
        lastError: errorMsg,
        lastCodesFound: foundCount
      });

      pollProgress.sourcesChecked++;
      pollProgress.updatedAt = new Date().toISOString();
      pollProgress.message = `Scraped ${pollProgress.sourcesChecked}/${pollProgress.totalSources} sources (${src.game})...`;

      return parsed;
    }

    // One request per host, at most four hosts in flight. Preserve source priority on merge.
    const groups = Map.groupBy(activeSources, src => new URL(src.url).hostname);
    const pending = [...groups.values()].sort((a, b) => b.length - a.length).values();
    const parsedBySource = new Map();
    async function worker() {
      for (const group of pending) {
        for (const src of group) {
          if (signal.aborted) return;
          try {
            parsedBySource.set(src, await fetchSource(src));
          } catch (err) {
            summary.errors.push(`${src.id}: ${err.message}`);
          }
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(4, groups.size) }, worker));
    if (signal.aborted) summary.errors.push("Source polling cancelled or timed out");
    for (const [gameId, sources] of Map.groupBy(activeSources, src => src.game)) {
      const gameCandidates = sources.flatMap(src => parsedBySource.get(src) || []);

      // Safety Net: If a game scrape returns 0 candidates total (all sources failed/empty), skip auto-expiry for this game
      if (gameCandidates.length === 0) {
        await addLog("WARN", "EMPTY_SCRAPE_SKIPPED", `Empty scrape for ${gameId}, skipping expiry - all sources down or empty.`);
        continue;
      }

      pollProgress.phase = "saving";
      pollProgress.updatedAt = new Date().toISOString();
      pollProgress.message = `Processing ${gameCandidates.length} candidate codes for ${gameId}...`;

      // Save Candidates to DB
      const saved = await saveCodeBatch(gameCandidates, config.webhooks || []);
      for (const { record, eventType } of saved) {
        pollProgress.savedCount++;

        if (eventType === "new_code") {
          summary.newCodes++;
          pollProgress.newCodesFound++;
          await addLog("INFO", "NEW_CODE_FOUND", `Discovered new code ${record.code} for ${record.game}`, record);
        }
      }
    }

    const cleanupResult = signal.aborted ? null : await runAutoExpiryCleanup();
    pollProgress.phase = "delivering";
    const batch = await drainQueue(loadConfig());
    summary.sentDeliveries = pollProgress.deliveriesSent = batch.sent;
    summary.errors.push(...batch.errors);
    const failed = summary.errors.length > 0;
    const message = `Poll completed with ${summary.errors.length} error(s). ${summary.newCodes} new codes, ${summary.sentDeliveries} deliveries.`;
    await finishRun(runId, failed ? "error" : "success", summary.fetchedSources, summary.newCodes,
      failed ? summary.errors.join("; ") : "", { ...summary, cleanup: cleanupResult });
    await addLog(failed ? "WARN" : "INFO", "POLL_FINISH", message, summary);
    pollProgress.phase = failed ? "error" : "done";
    pollProgress.message = message;
  } catch (err) {
    summary.errors.push(err.message);
    pollProgress.runId = runId;
    if (runId !== null) {
      await finishRun(runId, "error", summary.fetchedSources, summary.newCodes, err.message, summary)
        .catch(error => console.error("Cannot finalize failed poll:", error.message));
    }
    await addLog("ERROR", "POLL_ERROR", `Poll run #${runId} failed: ${err.message}`, { error: err.message });

    pollProgress.phase = "error";
    pollProgress.finishedAt = new Date().toISOString();
    pollProgress.updatedAt = new Date().toISOString();
    pollProgress.message = `Poll failed: ${err.message}`;
  } finally {
    clearApiCache();
    isPolling = false;
    if (pollProgress.phase !== "error") {
      pollProgress.phase = "done";
    }
    if (!pollProgress.finishedAt) {
      pollProgress.finishedAt = new Date().toISOString();
    }
    pollProgress.updatedAt = new Date().toISOString();
    lastPollMs = Math.round((performance.now() - started) * 100) / 100;
    lastPollPhase = pollProgress.phase;
  }
}


export { runPoll, isPolling, pollProgress, lastPollMs, lastPollPhase };

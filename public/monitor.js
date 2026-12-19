import { getGameBadge, showToast } from "./common.js";

let cachedSources = [];
let cachedLogs = [];
// Render Sources Table & Check Warning Banner
export function renderSourcesTable(sources = cachedSources) {
  cachedSources = sources;
  const tbody = document.getElementById("sourcesTbody");
  if (!tbody) return;

  const okCount = cachedSources.filter(s => s.last_status === 'ok').length;
  document.getElementById("activeSourcesBadge").innerText = `${okCount}/${cachedSources.length}`;
  document.getElementById("statSourcesOk").innerText = `${okCount}/${cachedSources.length}`;

  // Source Health Warning Banner Check
  const failedSources = cachedSources.filter(s => Number(s.consecutive_failures || 0) >= 3);
  const banner = document.getElementById("sourceWarningBanner");
  const bannerText = document.getElementById("warningBannerText");

  if (failedSources.length > 0 && banner && bannerText) {
    const names = failedSources.map(s => `${s.id} (${s.consecutive_failures}x)`).join(", ");
    bannerText.innerText = `⚠️ Warning: ${failedSources.length} source(s) failing consecutively: ${names}. Check scraper page structure.`;
    banner.classList.remove("hidden");
  } else if (banner) {
    banner.classList.add("hidden");
  }

  if (cachedSources.length === 0) {
    tbody.innerHTML = `<tr><td colspan="8" class="text-center py-4 text-muted">No sources initialized yet. Trigger a poll.</td></tr>`;
    return;
  }

  tbody.innerHTML = cachedSources.map(s => {
    const isOk = s.last_status === "ok";
    const failures = Number(s.consecutive_failures || 0);
    const isCircuitBroken = failures >= 5 || Number(s.circuit_breaker_active || 0) === 1;

    let statusBadge = `<span class="status-badge badge-active">HEALTHY</span>`;
    if (isCircuitBroken) {
      statusBadge = `<span class="status-badge badge-unconfirmed" style="background:rgba(245,158,11,0.2); color:#f59e0b;" title="Circuit breaker active. Paused to prevent failure spam.">⚠️ BACKOFF (${failures}x)</span>`;
    } else if (!isOk) {
      statusBadge = `<span class="status-badge badge-expired">ERROR</span>`;
    }

    const httpBadge = s.last_http_status === 200 ? `<span class="text-emerald font-mono font-bold">200 OK</span>` : `<span class="text-rose font-mono font-bold">${s.last_http_status || 'FAIL'}</span>`;
    const lastChecked = s.last_success_at ? new Date(s.last_success_at).toLocaleTimeString() : "-";

    return `
      <tr>
        <td>${getGameBadge(s.game)}</td>
        <td>
          <strong>${s.id}</strong>
          <div class="text-xs text-muted">${s.type}</div>
        </td>
        <td class="cell-url"><a href="${s.url}" target="_blank" class="table-link text-truncate" title="${s.url}">${s.url}</a></td>
        <td>${statusBadge}</td>
        <td>${httpBadge}</td>
        <td><strong class="font-mono">${s.last_codes_found || 0}</strong></td>
        <td><span class="${failures >= 3 ? 'text-rose font-bold' : 'text-muted'}">${failures}</span></td>
        <td><span class="text-xs text-muted">${lastChecked}</span></td>
      </tr>
    `;
  }).join("");
}

// Render Logs
function renderLogsTable() {
  const tbody = document.getElementById("logsTbody");
  if (!tbody) return;
  const filterLevel = document.getElementById("logLevelFilter").value;

  let filtered = cachedLogs;
  if (filterLevel !== "all") {
    filtered = cachedLogs.filter(l => l.level === filterLevel);
  }

  document.getElementById("logsCountBadge").innerText = filtered.length;

  if (filtered.length === 0) {
    tbody.innerHTML = `<tr><td colspan="6" class="text-center py-4 text-muted">No logs recorded yet.</td></tr>`;
    return;
  }

  tbody.innerHTML = filtered.map(l => {
    const levelClass = l.level === "INFO" ? "log-info" : (l.level === "WARN" ? "log-warn" : "log-error");

    let timestamp = l.timestamp;
    try {
      const d = new Date(l.timestamp);
      if (!isNaN(d.getTime())) {
        const datePart = d.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
        const timePart = d.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: true });
        timestamp = `${datePart}, ${timePart}`;
      }
    } catch {}

    const detailsStr = typeof l.details_json === "string" ? l.details_json : JSON.stringify(l.details_json || {});

    return `
      <tr>
        <td>#${l.id}</td>
        <td><span class="text-muted text-xs font-mono">${timestamp}</span></td>
        <td><span class="${levelClass}">${l.level}</span></td>
        <td><strong>${l.category}</strong></td>
        <td>${l.message}</td>
        <td class="cell-details"><span class="text-xs text-muted text-truncate" title="${detailsStr.replace(/"/g, '&quot;')}">${detailsStr}</span></td>
      </tr>
    `;
  }).join("");
}

// Fetch Logs
async function loadDeliveryQueue() {
  const summary = document.getElementById("deliverySummary");
  const rows = document.getElementById("deliveryRows");
  try {
    const response = await fetch("/api/public/deliveries", { cache: "no-store" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const { counts, items } = await response.json();
    summary.textContent = `${counts.pending} pending · ${counts.sending} sending · ${counts.retry} retry · ${counts.failed} failed`;
    rows.replaceChildren();
    for (const item of items) {
      const row = rows.insertRow();
      const next = item.state === "retry" ? new Date(item.due).toLocaleString() : "—";
      for (const value of [`${item.game} / ${item.code}`, item.stage, item.state, item.attempts, next, item.error]) {
        row.insertCell().textContent = value;
      }
    }
    if (!items.length) {
      const cell = rows.insertRow().insertCell();
      cell.colSpan = 6;
      cell.textContent = "No retries or failures";
    }
  } catch {
    rows.replaceChildren();
    summary.textContent = "Queue unavailable. Refresh to retry.";
  }
}

document.getElementById("refreshQueue")?.addEventListener("click", loadDeliveryQueue);

export async function loadSystemLogs() {
  void loadMetrics();
  void loadDeliveryQueue();
  try {
    const res = await fetch("/api/public/logs?limit=150");
    if (res.ok) {
      const data = await res.json();
      cachedLogs = data.data || [];
      renderLogsTable();
    }
  } catch (err) {
    console.error("Failed to load logs:", err);
  }
}

document.getElementById("btnRefreshLogs")?.addEventListener("click", () => {
  showToast("info", "Refreshing", "Refreshing system logs...", 1500);
  loadSystemLogs();
});
document.getElementById("logLevelFilter")?.addEventListener("change", renderLogsTable);


async function loadMetrics() {
  const status = document.getElementById("runtimeMetrics");
  try {
    const response = await fetch("/api/public/metrics", { cache: "no-store" });
    if (!response.ok) throw new Error("Metrics unavailable");
    const data = await response.json();
    document.getElementById("httpMean").textContent = `${data.averageMs} ms`;
    document.getElementById("httpCount").textContent = data.requests.toLocaleString();
    document.getElementById("memoryRss").textContent = `${(data.rssBytes / 1048576).toFixed(1)} MiB`;
    document.getElementById("pollDuration").textContent = data.lastPollMs == null ? "—" : `${(data.lastPollMs / 1000).toFixed(2)} s`;
    const phase = data.polling ? "running" : data.lastPollPhase;
    status.textContent = `Uptime ${Math.floor(data.uptimeSeconds / 60)} min · HTTP 5xx: ${data.errors5xx} · Poll: ${phase} · ${new Date().toLocaleTimeString()}`;
  } catch {
    status.textContent = "Metrics unavailable. Refresh to retry.";
    for (const id of ["httpMean", "httpCount", "memoryRss", "pollDuration"]) document.getElementById(id).textContent = "—";
  }
}

document.getElementById("refreshMetrics").addEventListener("click", loadMetrics);

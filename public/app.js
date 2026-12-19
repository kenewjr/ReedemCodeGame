import { setButtonLoading, setProgressBar, showToast } from "./common.js";
import { copyAllActiveCodes, deleteExpiredCodesHandler, initTableSorting, loadCodeCounts, loadCodesFeed, totalCodesCount } from "./codes.js";
import { renderWebhooksList } from "./webhooks.js";
import { renderSourcesTable, loadSystemLogs } from "./monitor.js";

// Embedded API Documentation
const EMBEDDED_DOCS_MD = `# RedeemRelay REST API Documentation

Aplikasi ini menyediakan REST API tanpa proteksi token untuk manajemen kode redeem dan webhook:

---

### \`GET /api/public/codes\`
Mengambil daftar kode redeem dengan dukungan pagination dan filter game/status/code_type.

### \`GET /api/public/codes/count\`
Mengambil breakdown total count asli per game dan status dari database.

### \`GET /api/public/sources\`
Mengambil status kesehatan dari sumber scraper.

### \`GET /api/public/games\`
Mengambil daftar registry 7 game dan metadata.

### \`GET /api/public/logs\`
Mengambil audit logs sistem.

### \`POST /api/manual-code\`
Input kode manual.

### \`POST /api/force-send\`
Mengirim paksa ulang kode ke Webhook.

### \`PUT /api/config\`
Memperbarui konfigurasi.

### \`POST /api/test-webhook\`
Menguji pengiriman payload ke Webhook URL.
`;

// Fetch Version from API
async function loadVersion() {
  try {
    const res = await fetch("/api/version");
    if (res.ok) {
      const data = await res.json();
      const verTag = document.querySelector(".version-tag");
      if (verTag) verTag.innerText = `v${data.version || '2.2.0'} • 24/7 Engine`;
    }
  } catch {}
}

// Load Dashboard Data (Parallel Execution for Fast Page Load)
async function loadDashboardData() {
  setProgressBar("start");
  try {
    await Promise.allSettled([
      // 1. Config
      fetch("/api/config")
        .then(r => r.ok ? r.json() : null)
        .then(data => {
          if (!data) return;
          const cfg = data.config;
          const pollSec = cfg.pollSeconds || 60;
          document.getElementById("pollSeconds").value = pollSec;
          const lastPollEl = document.getElementById("lastPollTime");
          if (lastPollEl) {
            lastPollEl.innerText = `Polling every ${pollSec}s`;
          }
          document.getElementById("discordBotToken").value = cfg.discordBotToken || "";
          if (document.getElementById("defaultMessageTemplate")) {
            document.getElementById("defaultMessageTemplate").value = cfg.defaultMessageTemplate || "";
          }
          renderWebhooksList(cfg.webhooks || []);
        })
        .catch(err => console.error("Config fetch error:", err)),

      // 2. Sources Health
      fetch("/api/public/sources")
        .then(r => r.ok ? r.json() : null)
        .then(data => {
          if (!data) return;
          renderSourcesTable(data.data || []);
        })
        .catch(err => console.error("Sources fetch error:", err)),

      // 3. Counts
      loadCodeCounts(),

      // 4. Codes Feed
      loadCodesFeed(true),

      // 5. Logs
      loadSystemLogs()
    ]);
  } finally {
    setProgressBar("stop");
  }
}

// Global Config Submit Form
document.getElementById("globalConfigForm")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = document.getElementById("btnSaveGlobalConfig");
  setButtonLoading(btn, true);

  const payload = {
    pollSeconds: parseInt(document.getElementById("pollSeconds").value, 10),
    discordBotToken: document.getElementById("discordBotToken").value.trim(),
    defaultMessageTemplate: document.getElementById("defaultMessageTemplate").value
  };

  try {
    const res = await fetch("/api/config", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });

    if (res.ok) {
      const lastPollEl = document.getElementById("lastPollTime");
      if (lastPollEl) {
        lastPollEl.innerText = `Polling every ${payload.pollSeconds}s`;
      }
      showToast("success", "Saved", `Global settings saved! Polling dynamic interval updated to ${payload.pollSeconds}s.`);
    } else {
      showToast("error", "Save Failed", "Failed to save global settings.");
    }
  } catch (err) {
    showToast("error", "Error", err.message);
  } finally {
    setButtonLoading(btn, false, "Save Global Settings");
  }
});

// Manual Code Form
document.getElementById("manualCodeForm")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = document.getElementById("btnManualAdd");
  setButtonLoading(btn, true);

  const game = document.getElementById("manualGame").value;
  const codeType = document.getElementById("manualCodeType").value;
  const code = document.getElementById("manualCode").value.trim();
  const rewards = document.getElementById("manualRewards").value.trim();

  try {
    const res = await fetch("/api/manual-code", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ game, code, codeType, rewards })
    });

    if (res.ok) {
      showToast("success", "Code Pushed", `Code <strong>${code}</strong> added to DB!`);
      document.getElementById("manualCode").value = "";
      document.getElementById("manualRewards").value = "";
      loadDashboardData();
    } else {
      showToast("error", "Add Failed", "Invalid input or server error.");
    }
  } catch (err) {
    showToast("error", "Error", err.message);
  } finally {
    setButtonLoading(btn, false, "Push Code");
  }
});

// Force Send Button Handler
document.getElementById("btnForceSend")?.addEventListener("click", async () => {
  const btn = document.getElementById("btnForceSend");
  const game = document.getElementById("forceGameSelect").value;
  const status = document.getElementById("forceStatusSelect").value;

  if (totalCodesCount > 20) {
    const confirmSend = confirm(`⚠️ Mass Force Send Notice:\n\nBroadcasting codes to webhooks includes rate-limit protection (~850ms delay per message) to prevent Discord 429 bans.\n\nDo you want to proceed?`);
    if (!confirmSend) return;
  }

  setButtonLoading(btn, true);
  try {
    const res = await fetch("/api/force-send", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ game, status, webhookId: "all" })
    });
    const data = await res.json();
    if (data.ok) {
      if (data.sentCount === 0) {
        showToast("warning", "Force Send Warnings", `0 message(s) delivered out of ${data.totalTargetCodes || 0} code attempt(s). Check system logs for error details.`);
      } else {
        const failText = data.failedCount > 0 ? ` (${data.failedCount} failed)` : "";
        showToast("success", "Force Send Completed", `Broadcasted ${data.sentCount} message(s)${failText}!`);
      }
      loadSystemLogs();
    } else {
      showToast("error", "Force Send Error", data.error || "Failed to execute force send.");
    }
  } catch (err) {
    showToast("error", "Error", err.message);
  } finally {
    setButtonLoading(btn, false, "Force Send Now");
  }
});

// Helper: Enforce 10-second cooldown on Run Poll button
function startButtonCooldown(btn, cooldownSec = 10) {
  if (!btn) return;
  btn.disabled = true;
  btn.classList.remove("btn-polling-active");
  btn.classList.add("btn-cooldown");

  const spinner = btn.querySelector(".btn-spinner");
  if (spinner) spinner.classList.add("hidden");

  const label = btn.querySelector("span");
  let remaining = cooldownSec;

  if (label) label.innerText = `Cooldown (${remaining}s)...`;

  const cdTimer = setInterval(() => {
    remaining--;
    if (remaining > 0) {
      if (label) label.innerText = `Cooldown (${remaining}s)...`;
    } else {
      clearInterval(cdTimer);
      btn.disabled = false;
      btn.classList.remove("btn-cooldown");
      btn.classList.remove("btn-polling-active");
      if (label) label.innerText = "Run Poll Now";
    }
  }, 1000);
}

// Poll Run Status Helper with Real-time Progress & 10s Cooldown Safety
async function pollRunStatus(btn) {
  let isDone = false;

  if (btn) {
    btn.disabled = true;
    btn.classList.add("btn-polling-active");
    const spinner = btn.querySelector(".btn-spinner");
    if (spinner) spinner.classList.remove("hidden");
  }

  const timer = setInterval(async () => {
    try {
      const res = await fetch("/api/run-status");
      if (res.ok) {
        const data = await res.json();
        const p = data.progress;
        if (p) {
          const label = btn?.querySelector("span");
          if (label && p.message) {
            label.innerText = p.message;
          }

          if (p.phase === "done" || p.phase === "error") {
            clearInterval(timer);
            isDone = true;

            if (p.phase === "done") {
              showToast("success", "Poll Complete", p.message || "Scrape completed successfully!");
            } else {
              showToast("error", "Poll Failed", p.message || "Scrape failed!");
            }

            loadDashboardData();
            startButtonCooldown(btn, 10);
          }
        }
      }
    } catch {}
  }, 1000);

  setTimeout(() => {
    if (!isDone) {
      clearInterval(timer);
      showToast("warning", "Status Unknown", "Poll status tracking timed out. Check System Logs for details.");
      loadDashboardData();
      startButtonCooldown(btn, 10);
    }
  }, 90000);
}

// Run Now Button Handler
document.getElementById("runNowBtn")?.addEventListener("click", async () => {
  const btn = document.getElementById("runNowBtn");
  if (btn.disabled) return;

  btn.disabled = true;
  btn.classList.add("btn-polling-active");
  const spinner = btn.querySelector(".btn-spinner");
  if (spinner) spinner.classList.remove("hidden");
  const label = btn.querySelector("span");
  if (label) label.innerText = "Starting scrape...";

  try {
    const res = await fetch("/api/run-now", { method: "POST" });
    if (res.ok) {
      showToast("info", "Poll Started", "Live scrape initialized. Tracking progress...");
      pollRunStatus(btn);
    } else {
      showToast("error", "Poll Failed", "Failed to start poll run.");
      startButtonCooldown(btn, 5);
    }
  } catch (err) {
    showToast("error", "Error", err.message);
    startButtonCooldown(btn, 5);
  }
});

// Refresh Handlers
document.getElementById("btnRefreshSources")?.addEventListener("click", () => {
  showToast("info", "Refreshing", "Refreshing dashboard data...", 1500);
  loadDashboardData();
});
// Modal Controls
const docsModal = document.getElementById("docsModal");
const tokenHelpModal = document.getElementById("tokenHelpModal");

document.getElementById("btnOpenDocs")?.addEventListener("click", () => {
  docsModal?.classList.remove("hidden");
  const contentEl = document.getElementById("docsContent");
  if (contentEl) contentEl.innerText = EMBEDDED_DOCS_MD;
  showToast("info", "Documentation", "API Documentation opened", 1500);
});

document.getElementById("btnCloseDocs")?.addEventListener("click", () => docsModal?.classList.add("hidden"));

// Tab Navigation & Mobile Sidebar Handlers
function closeMobileSidebar() {
  document.getElementById("sidebar")?.classList.remove("mobile-open");
  document.getElementById("sidebarBackdrop")?.classList.remove("mobile-open");
}

function initTabNavigation() {
  const navItems = document.querySelectorAll(".nav-item[data-tab]");
  const tabPanes = document.querySelectorAll(".tab-pane");

  navItems.forEach(item => {
    item.addEventListener("click", () => {
      const targetId = item.getAttribute("data-tab");
      if (!targetId) return;

      navItems.forEach(nav => nav.classList.remove("active"));
      item.classList.add("active");

      tabPanes.forEach(pane => {
        if (pane.id === targetId) {
          pane.classList.add("active");
        } else {
          pane.classList.remove("active");
        }
      });

      if (targetId === "logsTab") {
        loadSystemLogs();
      } else if (targetId === "sourcesTab" || targetId === "overviewTab") {
        loadDashboardData();
      }

      closeMobileSidebar();
    });
  });
}

function initMobileSidebar() {
  const toggleBtn = document.getElementById("mobileToggleBtn");
  const closeBtn = document.getElementById("mobileCloseBtn");
  const backdrop = document.getElementById("sidebarBackdrop");
  const sidebar = document.getElementById("sidebar");

  toggleBtn?.addEventListener("click", () => {
    sidebar?.classList.add("mobile-open");
    backdrop?.classList.add("mobile-open");
  });

  closeBtn?.addEventListener("click", closeMobileSidebar);
  backdrop?.addEventListener("click", closeMobileSidebar);
}

function initKeyboardShortcuts() {
  document.addEventListener("keydown", (e) => {
    if (e.key === "/" && document.activeElement?.tagName !== "INPUT" && document.activeElement?.tagName !== "TEXTAREA") {
      e.preventDefault();
      const input = document.getElementById("searchInput");
      if (input) input.focus();
    } else if (e.key === "Escape") {
      document.querySelectorAll(".modal-overlay:not(.hidden)").forEach(m => m.classList.add("hidden"));
    }
  });
}

function initSidebarCollapse() {
  const btn = document.getElementById("btnToggleSidebarCollapse");
  const sidebar = document.getElementById("sidebar");
  if (!btn) return;

  const isCollapsed = localStorage.getItem("sidebar_collapsed") === "true";
  if (isCollapsed) {
    if (sidebar) sidebar.classList.add("collapsed");
    document.body.classList.add("sidebar-collapsed");
  }

  btn.addEventListener("click", () => {
    if (sidebar) sidebar.classList.toggle("collapsed");
    document.body.classList.toggle("sidebar-collapsed");
    const collapsedNow = sidebar ? sidebar.classList.contains("collapsed") : document.body.classList.contains("sidebar-collapsed");
    localStorage.setItem("sidebar_collapsed", String(collapsedNow));
    showToast("info", "Sidebar", collapsedNow ? "Sidebar collapsed for extra canvas width" : "Sidebar expanded", 1200);
  });
}

async function checkActivePollStateOnLoad() {
  const btn = document.getElementById("runNowBtn");
  try {
    const res = await fetch("/api/run-status");
    if (res.ok) {
      const data = await res.json();
      if (data.isPolling && btn) {
        pollRunStatus(btn);
      }
    }
  } catch {}
}

// Initial Run
document.addEventListener('DOMContentLoaded', () => {
  console.log('Dashboard initialized with event handlers');
  initTabNavigation();
  initMobileSidebar();
  initSidebarCollapse();
  initTableSorting();
  initKeyboardShortcuts();
  loadVersion();
  loadDashboardData();
  checkActivePollStateOnLoad();

  document.getElementById("btnCopyAllActive")?.addEventListener("click", copyAllActiveCodes);
  document.getElementById("btnDeleteExpired")?.addEventListener("click", deleteExpiredCodesHandler);
});

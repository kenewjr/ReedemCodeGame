import { getGameBadge, getRedeemUrl, removeToast, setProgressBar, showPersistentToast, showToast } from "./common.js";

let cachedCodes = [];
let currentGameFilter = "all";
let currentStatusFilter = "all";
let searchQuery = "";
let currentPage = 1;
const pageSize = 50;
let totalCodesCount = 0;
let currentSortColumn = null;
let currentSortOrder = "desc";
// Filter Pills
document.querySelectorAll("#gameFilter .pill").forEach(pill => {
  pill.addEventListener("click", () => {
    document.querySelectorAll("#gameFilter .pill").forEach(p => p.classList.remove("active"));
    pill.classList.add("active");
    currentGameFilter = pill.getAttribute("data-game");
    currentPage = 1;
    showToast("info", "Filter Applied", `Filtering by game: ${currentGameFilter === "all" ? "All Games" : currentGameFilter.toUpperCase()}...`, 2000);
    loadCodesFeed();
  });
});

document.querySelectorAll("#statusFilter .pill").forEach(pill => {
  pill.addEventListener("click", () => {
    document.querySelectorAll("#statusFilter .pill").forEach(p => p.classList.remove("active"));
    pill.classList.add("active");
    currentStatusFilter = pill.getAttribute("data-status");
    currentPage = 1;
    showToast("info", "Filter Applied", `Filtering by status: ${currentStatusFilter === "all" ? "All Status" : currentStatusFilter}...`, 2000);
    loadCodesFeed();
  });
});

// Debounced Search Input (Server-side search integration)
let searchDebounceTimer = null;
document.getElementById("searchInput")?.addEventListener("input", (e) => {
  clearTimeout(searchDebounceTimer);
  searchDebounceTimer = setTimeout(() => {
    searchQuery = e.target.value.toLowerCase().trim();
    currentPage = 1;
    loadCodesFeed();
  }, 300);
});

// Render Dashboard 7-Game Matrix Cards
function renderDashboardGameCards(summary = {}) {
  const container = document.getElementById("gameMatrixGrid");
  if (!container) return;

  const games = [
    {
      id: "hsr",
      name: "Honkai: Star Rail",
      short: "Star Rail",
      icon: "/assets/icons/hsr.png",
      emoji: "✨",
      colorClass: "card-hsr",
      type: "Turn-Based RPG",
      webRedeem: true
    },
    {
      id: "genshin",
      name: "Genshin Impact",
      short: "Genshin",
      icon: "/assets/icons/genshin.png",
      emoji: "⚔️",
      colorClass: "card-genshin",
      type: "Open-World ARPG",
      webRedeem: true
    },
    {
      id: "wuwa",
      name: "Wuthering Waves",
      short: "WuWa",
      icon: "/assets/icons/wuwa.png",
      emoji: "🌀",
      colorClass: "card-wuwa",
      type: "Action Open-World",
      webRedeem: false
    },
    {
      id: "endfield",
      name: "Arknights: Endfield",
      short: "Endfield",
      icon: "/assets/icons/endfield.png",
      emoji: "🛡️",
      colorClass: "card-endfield",
      type: "3D Real-Time RPG",
      webRedeem: false
    },
    {
      id: "nte",
      name: "Neverness to Everness",
      short: "NTE",
      icon: "/assets/icons/nte.png",
      emoji: "🌆",
      colorClass: "card-nte",
      type: "Supernatural Urban RPG",
      webRedeem: false
    },
    {
      id: "silverpalace",
      name: "Silver Palace",
      short: "Silver Palace",
      icon: "/assets/icons/silverpalace.svg",
      emoji: "♔",
      colorClass: "card-silverpalace",
      type: "Detective ARPG",
      webRedeem: false
    },
    {
      id: "zzz",
      name: "Zenless Zone Zero",
      short: "Zenless Zero",
      icon: "/assets/icons/zzz.png",
      emoji: "⚡",
      colorClass: "card-zzz",
      type: "Urban Fantasy ARPG",
      webRedeem: true
    }
  ];

  const byGame = summary.byGame || {};

  container.innerHTML = games.map(g => {
    const stats = byGame[g.id] || { active: 0, total: 0 };
    const activeCount = stats.active || 0;
    const totalCount = stats.total || 0;
    const webBadge = g.webRedeem
      ? `<span class="badge-type badge-livestream text-xs">Web Redeem ✓</span>`
      : `<span class="badge-type badge-unconfirmed text-xs">In-Game Only</span>`;

    return `
      <div class="game-matrix-card ${g.colorClass}" onclick="filterByGameFromDashboard('${g.id}')" title="Filter feed for ${g.name}">
        <div>
          <div class="card-top">
            <img src="${g.icon}" alt="${g.name}" class="game-icon-large" onerror="this.outerHTML='<span class=\\'text-2xl\\'>${g.emoji}</span>'">
            <div class="overflow-hidden">
              <div class="game-title text-truncate">${g.short}</div>
              <div class="game-meta-type text-truncate">${g.type}</div>
            </div>
          </div>
          <div class="card-counts">
            <span class="active-num">${activeCount}</span>
            <span class="total-num">/ ${totalCount} total</span>
          </div>
          <div class="mb-8">
            ${webBadge}
          </div>
        </div>
        <div class="card-action">
          <span>View Codes &rarr;</span>
          <span class="font-mono text-xs text-muted">${activeCount} active</span>
        </div>
      </div>
    `;
  }).join("");
}

// Render Latest Discovered Codes Stream on Dashboard Hub
async function renderLatestCodesStream() {
  const container = document.getElementById("recentStreamContainer");
  if (!container) return;

  try {
    const res = await fetch("/api/public/codes?limit=5&sort=first_seen_at&order=desc");
    if (res.ok) {
      const data = await res.json();
      const rows = data.data || [];
      if (rows.length === 0) {
        container.innerHTML = `<div class="text-center py-4 text-muted text-xs">No recent codes discovered yet. Trigger a poll.</div>`;
        return;
      }

      container.innerHTML = rows.map(r => {
        const gameBadge = getGameBadge(r.game);
        const status = r.status || "unconfirmed";
        const statusClass = status === "active" ? "badge-active" : (status === "expired" ? "badge-expired" : "badge-unconfirmed");
        const firstSeen = r.first_seen_at ? r.first_seen_at.split("T")[0] : (r.discovered_at || "-");

        return `
          <div class="stream-item">
            <div class="stream-left">
              ${gameBadge}
              <div class="code-clickable" onclick="copyToClipboard('${r.code}')" title="Click to copy code ${r.code}">
                <strong class="font-mono text-sm code-text">${r.code}</strong>
              </div>
              <span class="status-badge ${statusClass}">${status}</span>
            </div>
            <div class="stream-right">
              <span class="text-xs text-muted font-mono">📅 ${firstSeen}</span>
            </div>
          </div>
        `;
      }).join("");
    }
  } catch (e) {
    console.error("Recent stream fetch error:", e);
  }
}

// Navigation helpers
function navigateToTab(tabId) {
  const navBtn = document.querySelector(`.nav-item[data-tab="${tabId}"]`);
  if (navBtn) navBtn.click();
}
window.navigateToTab = navigateToTab;

function filterByGameFromDashboard(game) {
  navigateToTab("codesTab");
  const pills = document.querySelectorAll("#gameFilter .pill");
  pills.forEach(p => {
    if (p.getAttribute("data-game") === game) {
      p.click();
    }
  });
}
window.filterByGameFromDashboard = filterByGameFromDashboard;

// Render Codes Table
function renderCodesTable() {
  const tbody = document.getElementById("codesTbody");
  if (!tbody) return;

  let filtered = cachedCodes.filter(item => {
    if (searchQuery) {
      const matchCode = item.code.toLowerCase().includes(searchQuery);
      const matchRewards = (item.rewards || "").toLowerCase().includes(searchQuery);
      const matchNotes = (item.notes || "").toLowerCase().includes(searchQuery);
      if (!matchCode && !matchRewards && !matchNotes) return false;
    }
    return true;
  });

  document.getElementById("codesCountPill").innerText = `${totalCodesCount} items`;

  if (filtered.length === 0) {
    tbody.innerHTML = `<tr><td colspan="11" class="text-center py-4 text-muted">No redeem codes match your current filter.</td></tr>`;
    return;
  }

  tbody.innerHTML = filtered.map(c => {
    const status = c.status || "unconfirmed";
    const statusClass = status === "active" ? "badge-active" : (status === "expired" ? "badge-expired" : "badge-unconfirmed");
    const codeType = c.code_type || "redeem";
    const typeClass = codeType === "anniversary" ? "badge-anniversary" : (codeType === "livestream" ? "badge-livestream" : (codeType === "patch" ? "badge-patch" : "badge-redeem"));
    const verifiedCount = Number(c.verified_count || 1);
    const redeemLink = getRedeemUrl(c.game, c.code);

    const firstSeenDate = c.discovered_at || (c.first_seen_at ? c.first_seen_at.split("T")[0] : "-");
    const firstSeenTitle = c.discovered_at ? `Source Discovered: ${c.discovered_at}` : `System Recorded: ${c.first_seen_at || ''}`;

    return `
      <tr>
        <td>${getGameBadge(c.game)}</td>
        <td>
          <div class="code-clickable" onclick="copyToClipboard('${c.code}')" title="Click to copy code ${c.code}">
            <strong class="font-mono code-text">${c.code}</strong>
          </div>
        </td>
        <td><span class="badge-type ${typeClass}">${codeType}</span></td>
        <td><span class="status-badge ${statusClass}">${status}</span></td>
        <td><span class="badge-verified" title="Confirmed by ${verifiedCount} sources">${verifiedCount} src</span></td>
        <td><span class="text-muted font-mono">${c.server || "All"}</span></td>
        <td class="cell-rewards"><span class="font-medium">${c.rewards || "N/A"}</span></td>
        <td><span class="text-muted text-xs font-mono" title="${firstSeenTitle}">📅 ${firstSeenDate}</span></td>
        <td><span class="text-muted text-xs">${c.expires_at || "Unknown"}</span></td>
        <td class="cell-notes"><span class="text-xs text-dim" title="${c.notes || ''}">${c.notes || '-'}</span></td>
        <td class="text-right">
          <div class="flex-row gap-8 justify-end">
            ${status !== 'expired' ? `
              <button class="btn btn-danger-xs" onclick="markCodeExpired('${c.game}', '${c.code}')" title="Mark this code as expired">
                <span>Expire</span>
              </button>
            ` : ''}
            ${redeemLink ? `<a href="${redeemLink}" target="_blank" class="btn btn-secondary btn-sm" title="Redeem online">
              <span>Redeem</span>
            </a>` : '<span class="text-xs text-muted">Settings → Account → Redemption Code</span>'}
          </div>
        </td>
      </tr>
    `;
  }).join("");

  updatePaginationUI();
}

function updatePaginationUI() {
  const totalPages = Math.ceil(totalCodesCount / pageSize) || 1;
  document.getElementById("paginationInfo").innerText = `Page ${currentPage} of ${totalPages} (${totalCodesCount} total items)`;
  document.getElementById("btnPrevPage").disabled = currentPage <= 1;
  document.getElementById("btnNextPage").disabled = currentPage >= totalPages;
}

document.getElementById("btnPrevPage")?.addEventListener("click", () => {
  if (currentPage > 1) {
    currentPage--;
    showToast("info", "Loading", `Loading page ${currentPage}...`, 1500);
    loadCodesFeed();
  }
});

document.getElementById("btnNextPage")?.addEventListener("click", () => {
  const totalPages = Math.ceil(totalCodesCount / pageSize) || 1;
  if (currentPage < totalPages) {
    currentPage++;
    showToast("info", "Loading", `Loading page ${currentPage}...`, 1500);
    loadCodesFeed();
  }
});

let isSortingLoading = false;

// Fetch Codes Feed per game independently
async function loadCodesFeed(skipProgressStop = false, isSort = false) {
  setProgressBar("start");
  const table = document.getElementById("codesTable");
  try {
    const gameParam = currentGameFilter === "all" ? "" : `&game=${currentGameFilter}`;
    const statusParam = currentStatusFilter === "all" ? "" : `&status=${currentStatusFilter}`;
    const searchParam = searchQuery ? `&search=${encodeURIComponent(searchQuery)}` : "";
    const sortParam = currentSortColumn ? `&sort=${currentSortColumn}&order=${currentSortOrder}` : "";
    const offset = (currentPage - 1) * pageSize;

    const res = await fetch(`/api/public/codes?limit=${pageSize}&offset=${offset}${gameParam}${statusParam}${searchParam}${sortParam}`);
    if (res.ok) {
      const data = await res.json();
      cachedCodes = data.data || [];
      totalCodesCount = data.pagination?.total || cachedCodes.length;
      renderCodesTable();
    }
  } catch (err) {
    console.error("Codes feed fetch error:", err);
  } finally {
    if (!skipProgressStop) setProgressBar("stop");
    if (isSort || isSortingLoading) {
      isSortingLoading = false;
      removeToast("sortToast");
      if (table) table.classList.remove("table-sorting-locked");
      if (isSort && currentSortColumn) {
        showToast("success", "Sorting Selesai", `Data berhasil diurutkan berdasarkan <strong>${currentSortColumn.toUpperCase()}</strong> (${currentSortOrder.toUpperCase()}).`, 2500);
      }
    }
  }
}

// Manual Code Expiration Handler
async function markCodeExpired(game, code) {
  if (!confirm(`Are you sure you want to mark code "${code}" as EXPIRED?`)) return;

  try {
    const res = await fetch("/api/code-status", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ game, code, status: "expired" })
    });

    if (res.ok) {
      showToast("success", "Code Expired", `Code <strong>${code}</strong> marked as EXPIRED.`);
      loadCodesFeed();
      loadCodeCounts();
    } else {
      showToast("error", "Update Failed", "Failed to update code status.");
    }
  } catch (err) {
    showToast("error", "Error", err.message);
  }
}
window.markCodeExpired = markCodeExpired;

// Copy All Active Codes Utility
async function copyAllActiveCodes() {
  const game = currentGameFilter === "all" ? "" : currentGameFilter;
  try {
    const res = await fetch(`/api/public/codes/export?game=${game}&status=active`);
    if (res.ok) {
      const text = await res.text();
      if (!text.trim()) {
        showToast("warning", "No Active Codes", "No active codes found in current view.");
        return;
      }
      navigator.clipboard.writeText(text.trim()).then(() => {
        const count = text.trim().split("\n").length;
        const gameLabel = game ? game.toUpperCase() : "All Games";
        showToast("success", "Copied All Active!", `Copied <strong>${count} active codes</strong> (${gameLabel}) to clipboard!`);
      });
    }
  } catch (err) {
    showToast("error", "Export Failed", err.message);
  }
}

// Fetch Code Counts Breakdown & Update Dashboard Matrix
async function loadCodeCounts() {
  try {
    const res = await fetch("/api/public/codes/count");
    if (res.ok) {
      const data = await res.json();
      const summary = data.data || {};
      document.getElementById("statTotalCodes").innerText = summary.total || 0;
      document.getElementById("statActiveCodes").innerText = summary.active || 0;
      const sidebarBadge = document.getElementById("sidebarCodesBadge");
      if (sidebarBadge) sidebarBadge.innerText = summary.active || 0;
      renderDashboardGameCards(summary);
      renderLatestCodesStream();
    }
  } catch (err) {
    console.error("Counts fetch error:", err);
  }
}

function initTableSorting() {
  const headers = document.querySelectorAll("#codesTable th.sortable");
  headers.forEach(th => {
    th.addEventListener("click", () => {
      if (isSortingLoading) return;

      const col = th.getAttribute("data-sort");
      if (!col) return;

      if (currentSortColumn === col) {
        currentSortOrder = currentSortOrder === "asc" ? "desc" : "asc";
      } else {
        currentSortColumn = col;
        currentSortOrder = "desc";
      }

      // Update UI Header classes and sort icons
      headers.forEach(h => {
        h.classList.remove("sort-active");
        const icon = h.querySelector(".sort-icon");
        if (icon) icon.innerText = "↕";
      });

      th.classList.add("sort-active");
      const activeIcon = th.querySelector(".sort-icon");
      if (activeIcon) {
        activeIcon.innerText = currentSortOrder === "asc" ? "▲" : "▼";
      }

      currentPage = 1;
      isSortingLoading = true;
      const table = document.getElementById("codesTable");
      if (table) table.classList.add("table-sorting-locked");

      showPersistentToast("sortToast", "info", "Sedang Mengurutkan Data...", `Mengurutkan data berdasarkan kolom <strong>${col.toUpperCase()}</strong> (${currentSortOrder.toUpperCase()}). Harap tunggu...`);
      loadCodesFeed(false, true);
    });
  });
}

async function deleteExpiredCodesHandler() {
  const game = currentGameFilter;
  const gameLabel = game === "all" ? "SEMUA game" : `game ${game.toUpperCase()}`;

  let expiredCount = 0;
  try {
    const res = await fetch(`/api/public/codes?status=expired&game=${game === "all" ? "" : game}&limit=1`);
    if (res.ok) {
      const data = await res.json();
      expiredCount = data.pagination?.total || 0;
    }
  } catch {}

  if (expiredCount === 0) {
    showToast("info", "No Expired Codes", `Tidak ada kode status EXPIRED untuk ${gameLabel}.`);
    return;
  }

  if (!confirm(`Apakah Anda yakin ingin menghapus ${expiredCount} kode status EXPIRED untuk ${gameLabel}?\nTindakan ini tidak dapat dibatalkan.`)) {
    return;
  }

  setProgressBar("start");
  try {
    const res = await fetch(`/api/config/codes/expired?game=${game}`, {
      method: "DELETE"
    });
    if (res.ok) {
      const data = await res.json();
      showToast("success", "Deleted Expired Codes", `Berhasil menghapus ${data.deleted || 0} kode expired (${gameLabel}).`);
      loadCodesFeed();
      loadCodeCounts();
    } else {
      showToast("error", "Delete Failed", "Gagal menghapus kode expired.");
    }
  } catch (err) {
    showToast("error", "Error", err.message);
  } finally {
    setProgressBar("stop");
  }
}


export { copyAllActiveCodes, deleteExpiredCodesHandler, initTableSorting, loadCodeCounts, loadCodesFeed, totalCodesCount };
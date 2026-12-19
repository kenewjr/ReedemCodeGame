import { showToast } from "./common.js";

let cachedWebhooks = [];
let expandedWebhookIndex = null;

export function renderWebhooksList(hooks = cachedWebhooks) {
  cachedWebhooks = hooks;
  const container = document.getElementById("webhooksListContainer");
  if (!container) return;

  if (cachedWebhooks.length === 0) {
    container.innerHTML = `
      <div class="empty-state-card">
        <div class="empty-state-icon">🔔</div>
        <h4 style="margin:0; font-size:16px; color: var(--text-main);">No Webhooks Configured</h4>
        <p class="text-xs text-muted mt-4">Click <strong>+ Add Webhook</strong> above to connect your first Discord Webhook channel.</p>
      </div>
    `;
    document.getElementById("statWebhooksCount").innerText = "0";
    return;
  }

  container.innerHTML = cachedWebhooks.map((hook, index) => {
    const isExpanded = expandedWebhookIndex === index;
    const collapsedClass = isExpanded ? "" : "collapsed";
    const hookGames = Array.isArray(hook.games) ? hook.games : ["hsr", "genshin", "wuwa", "endfield", "nte", "zzz", "silverpalace"];
    const allGamesChecked = hook.allGames !== false;
    const statusBadge = hook.enabled
      ? `<span class="status-pill-enabled">ENABLED</span>`
      : `<span class="status-pill-disabled">DISABLED</span>`;

    const gamesBadge = allGamesChecked
      ? `<span class="badge-type badge-redeem text-xs">All Games</span>`
      : `<span class="badge-type badge-patch text-xs">${hookGames.length} Game(s)</span>`;

    return `
    <div class="webhook-card-item ${collapsedClass}" data-index="${index}" data-id="${hook.id}">
      <div class="webhook-card-header" onclick="toggleWebhookCard(${index}, event)">
        <div class="webhook-card-title">
          <span class="webhook-card-chevron">▼</span>
          <span>🔔 ${hook.name || `Webhook #${index + 1}`}</span>
        </div>
        <div class="flex-row gap-10 align-center">
          ${gamesBadge}
          <label class="switch-toggle" onclick="event.stopPropagation()" title="Toggle Webhook Enable/Disable">
            <input type="checkbox" ${hook.enabled ? 'checked' : ''} onchange="toggleWebhookEnabledDirect(${index}, this.checked, event)">
            <span class="switch-slider"></span>
          </label>
          ${statusBadge}
        </div>
      </div>

      <div class="webhook-card-body">
        <div class="form-row gap-8">
          <div class="form-group flex-1">
            <label>Webhook Label / Name</label>
            <input type="text" class="input-styled hook-name text-xs" value="${hook.name || ''}" placeholder="e.g. #hsr-announcements">
          </div>
          <div class="form-group flex-1">
            <label>Discord Webhook URL</label>
            <input type="url" class="input-styled hook-url text-xs font-mono" value="${hook.url || ''}" placeholder="https://discord.com/api/webhooks/...">
          </div>
        </div>

        <!-- Game Scope Selection -->
        <div class="form-group mt-6">
          <label class="font-bold text-xs mb-2 block">Target Games for this Webhook:</label>
          <div class="checkbox-group p-2 rounded-lg bg-black/20 border border-border-color gap-8">
            <label class="checkbox-label flex items-center gap-2 cursor-pointer select-none text-xs">
              <input type="checkbox" class="hook-all-games accent-indigo w-4 h-4" ${allGamesChecked ? 'checked' : ''} onchange="handleAllGamesChange(this)">
              <span>All Games</span>
            </label>

            <label class="checkbox-label flex items-center gap-2 cursor-pointer select-none text-xs" style="${allGamesChecked ? 'opacity:0.5;' : ''}">
              <input type="checkbox" class="hook-game-hsr accent-indigo w-4 h-4" ${hookGames.includes('hsr') ? 'checked' : ''} ${allGamesChecked ? 'disabled' : ''} onchange="handleGameChange(this)">
              <span>HSR</span>
            </label>

            <label class="checkbox-label flex items-center gap-2 cursor-pointer select-none text-xs" style="${allGamesChecked ? 'opacity:0.5;' : ''}">
              <input type="checkbox" class="hook-game-genshin accent-indigo w-4 h-4" ${hookGames.includes('genshin') ? 'checked' : ''} ${allGamesChecked ? 'disabled' : ''} onchange="handleGameChange(this)">
              <span>Genshin</span>
            </label>

            <label class="checkbox-label flex items-center gap-2 cursor-pointer select-none text-xs" style="${allGamesChecked ? 'opacity:0.5;' : ''}">
              <input type="checkbox" class="hook-game-wuwa accent-indigo w-4 h-4" ${hookGames.includes('wuwa') ? 'checked' : ''} ${allGamesChecked ? 'disabled' : ''} onchange="handleGameChange(this)">
              <span>WuWa</span>
            </label>

            <label class="checkbox-label flex items-center gap-2 cursor-pointer select-none text-xs" style="${allGamesChecked ? 'opacity:0.5;' : ''}">
              <input type="checkbox" class="hook-game-endfield accent-indigo w-4 h-4" ${hookGames.includes('endfield') ? 'checked' : ''} ${allGamesChecked ? 'disabled' : ''} onchange="handleGameChange(this)">
              <span>Endfield</span>
            </label>

            <label class="checkbox-label flex items-center gap-2 cursor-pointer select-none text-xs" style="${allGamesChecked ? 'opacity:0.5;' : ''}">
              <input type="checkbox" class="hook-game-nte accent-indigo w-4 h-4" ${hookGames.includes('nte') ? 'checked' : ''} ${allGamesChecked ? 'disabled' : ''} onchange="handleGameChange(this)">
              <span>NTE</span>
            </label>

            <label class="checkbox-label flex items-center gap-2 cursor-pointer select-none text-xs" style="${allGamesChecked ? 'opacity:0.5;' : ''}">
              <input type="checkbox" class="hook-game-zzz accent-indigo w-4 h-4" ${hookGames.includes('zzz') ? 'checked' : ''} ${allGamesChecked ? 'disabled' : ''} onchange="handleGameChange(this)">
              <span>ZZZ</span>
            </label>
            <label class="checkbox-label flex items-center gap-2 cursor-pointer select-none text-xs" style="${allGamesChecked ? 'opacity:0.5;' : ''}">
              <input type="checkbox" class="hook-game-silverpalace accent-indigo w-4 h-4" ${hookGames.includes('silverpalace') ? 'checked' : ''} ${allGamesChecked ? 'disabled' : ''} onchange="handleGameChange(this)">
              <span>Silver Palace</span>
            </label>
          </div>
        </div>

        <!-- Avatar, Username & Auto-Publish Settings -->
        <div class="form-row gap-8 mt-6">
          <div class="form-group flex-1">
            <label>Custom Webhook Username</label>
            <input type="text" class="input-styled hook-username text-xs" value="${hook.username || ''}" placeholder="e.g. Honkai Code Relay">
          </div>
          <div class="form-group flex-1">
            <label>Custom Webhook Avatar URL</label>
            <input type="url" class="input-styled hook-avatar text-xs" value="${hook.avatarUrl || ''}" placeholder="https://example.com/avatar.png">
          </div>
        </div>

        <div class="form-row gap-8 mt-6">
          <div class="form-group flex-1">
            <label class="flex items-center gap-2 text-xs">
              <input type="checkbox" class="hook-autopublish" ${hook.autoPublish ? 'checked' : ''}> Enable Discord Auto-Publish (Announcement Crosspost)
            </label>
            <input type="text" class="input-styled hook-channelid text-xs mt-2" value="${hook.channelId || ''}" placeholder="Discord Announcement Channel ID (Required for Auto-Publish)">
            <span class="text-xs text-muted mt-1 block">Klik kanan channel di Discord &rarr; Copy Channel ID. Harus 17-20 digit angka.</span>
          </div>
        </div>

        <div class="form-row gap-8 mt-6">
          <div class="form-group flex-1">
            <label>Role IDs to Tag (Comma separated)</label>
            <input type="text" class="input-styled hook-roles text-xs font-mono" value="${(hook.rolesToTag || []).join(', ')}" placeholder="123456789">
          </div>
          <div class="form-group flex-1">
            <label>User IDs to Tag (Comma separated)</label>
            <input type="text" class="input-styled hook-users text-xs font-mono" value="${(hook.usersToTag || []).join(', ')}" placeholder="987654321">
          </div>
        </div>

        <div class="form-group mt-6">
          <label>Custom Message Template (Leave blank to use Discord Embed)</label>
          <textarea rows="2" class="textarea-styled font-mono hook-msg text-xs" placeholder="Default Discord Embed used if empty...">${hook.customMessage || ''}</textarea>
        </div>

        <!-- Footer Action Buttons (Right-aligned, tight) -->
        <div class="flex-row justify-end gap-8 mt-8 pt-8 border-t">
          <button type="button" class="btn btn-secondary btn-sm" onclick="testSingleWebhook(${index})">
            <span>Test Payload</span>
          </button>
          <button type="button" class="btn btn-danger-sm btn-sm" onclick="deleteSingleWebhook(${index})">
            <span>Delete</span>
          </button>
          <button type="button" class="btn btn-primary btn-sm" onclick="saveSingleWebhook(${index})">
            <span>Save Webhook</span>
          </button>
        </div>
      </div>
    </div>
  `;
  }).join("");

  document.getElementById("statWebhooksCount").innerText = cachedWebhooks.filter(w => w.enabled && w.url).length;
}

// Toggle webhook enabled directly from header switch
async function toggleWebhookEnabledDirect(index, isEnabled, event) {
  if (event) event.stopPropagation();
  if (!cachedWebhooks[index]) return;
  cachedWebhooks[index].enabled = isEnabled;

  renderWebhooksList();

  try {
    const res = await fetch("/api/config", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        pollSeconds: Number(document.getElementById("pollSeconds")?.value || 60),
        discordBotToken: document.getElementById("discordBotToken")?.value || "",
        defaultMessageTemplate: document.getElementById("defaultMessageTemplate")?.value || "",
        webhooks: cachedWebhooks
      })
    });
    if (res.ok) {
      showToast("success", "Webhook Status", `Webhook #${index + 1} is now ${isEnabled ? "ENABLED" : "DISABLED"}.`, 2000);
    }
  } catch (err) {
    showToast("error", "Save Failed", err.message);
  }
}
window.toggleWebhookEnabledDirect = toggleWebhookEnabledDirect;

// All Games Checkbox Logic
function handleAllGamesChange(checkbox) {
  const card = checkbox.closest('.webhook-card-item');
  if (!card) return;

  const gameCheckboxes = card.querySelectorAll('.hook-game-hsr, .hook-game-genshin, .hook-game-wuwa, .hook-game-endfield, .hook-game-nte, .hook-game-zzz, .hook-game-silverpalace');
  const isChecked = checkbox.checked;

  gameCheckboxes.forEach(cb => {
    cb.disabled = isChecked;
    if (isChecked) {
      cb.checked = false;
      cb.parentElement.style.opacity = '0.5';
    } else {
      cb.parentElement.style.opacity = '1';
    }
  });

  if (isChecked) {
    showToast("info", "All Games Selected", "This webhook will trigger for all games. Individual game selection disabled.", 2000);
  } else {
    showToast("info", "Custom Games", "Select specific games for this webhook.", 2000);
  }
}

function handleGameChange(checkbox) {
  const card = checkbox.closest('.webhook-card-item');
  if (!card) return;

  const allGamesCheckbox = card.querySelector('.hook-all-games');
  const gameCheckboxes = card.querySelectorAll('.hook-game-hsr, .hook-game-genshin, .hook-game-wuwa, .hook-game-endfield, .hook-game-nte, .hook-game-zzz, .hook-game-silverpalace');
  const checkedGames = card.querySelectorAll('.hook-game-hsr:checked, .hook-game-genshin:checked, .hook-game-wuwa:checked, .hook-game-endfield:checked, .hook-game-nte:checked, .hook-game-zzz:checked, .hook-game-silverpalace:checked');

  // If any game is checked, uncheck All Games
  if (checkbox.checked && allGamesCheckbox) {
    allGamesCheckbox.checked = false;
  }

  // Update opacity based on selection
  gameCheckboxes.forEach(cb => {
    cb.parentElement.style.opacity = cb.disabled ? '0.5' : '1';
  });

  const gameNames = {
    'hsr': 'HSR',
    'genshin': 'Genshin',
    'wuwa': 'WuWa',
    'endfield': 'Endfield',
    'nte': 'NTE',
    'zzz': 'ZZZ',
    'silverpalace': 'Silver Palace'
  };

  const selectedGames = Array.from(checkedGames).map(cb => {
    const className = Array.from(cb.classList).find(c => c.startsWith('hook-game-'));
    return gameNames[className?.replace('hook-game-', '')] || 'Unknown';
  });

  if (selectedGames.length > 0) {
    showToast("info", "Games Selected", `Selected: ${selectedGames.join(', ')}`, 2000);
  }
}

// Make functions globally accessible
window.handleAllGamesChange = handleAllGamesChange;
window.handleGameChange = handleGameChange;

function toggleWebhookCard(index, event) {
  if (event && (
    event.target.closest('button') ||
    event.target.closest('input') ||
    event.target.closest('select') ||
    event.target.closest('textarea') ||
    event.target.closest('label') ||
    event.target.closest('a')
  )) {
    return;
  }
  expandedWebhookIndex = expandedWebhookIndex === index ? null : index;
  renderWebhooksList();
}

async function addWebhookCard() {
  const newHook = {
    id: "hook-" + Date.now(),
    name: `Webhook #${cachedWebhooks.length + 1}`,
    url: "",
    username: "RedeemRelay Bot",
    avatarUrl: "",
    autoPublish: false,
    channelId: "",
    enabled: true,
    allGames: true,
    games: ["hsr", "genshin", "wuwa", "endfield", "nte", "zzz", "silverpalace"],
    rolesToTag: [],
    usersToTag: [],
    customMessage: ""
  };

  try {
    const res = await fetch("/api/config/webhooks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(newHook)
    });
    if (res.ok) {
      const data = await res.json();
      cachedWebhooks.push(data.webhook || newHook);
      expandedWebhookIndex = cachedWebhooks.length - 1;
      renderWebhooksList();
      showToast("success", "Created", "New Webhook card created. Configure details and save!");
    } else {
      showToast("error", "Error", "Failed to create webhook card.");
    }
  } catch (err) {
    showToast("error", "Error", err.message);
  }
}

async function saveSingleWebhook(index) {
  const card = document.querySelector(`.webhook-card-item[data-index="${index}"]`);
  if (!card) return;

  const hookId = cachedWebhooks[index]?.id;
  if (!hookId) return;

  const roles = card.querySelector(".hook-roles").value.split(",").map(s => s.trim()).filter(Boolean);
  const users = card.querySelector(".hook-users").value.split(",").map(s => s.trim()).filter(Boolean);
  const allGames = card.querySelector(".hook-all-games")?.checked !== false;

  const selectedGames = [];
  if (card.querySelector(".hook-game-hsr")?.checked) selectedGames.push("hsr");
  if (card.querySelector(".hook-game-genshin")?.checked) selectedGames.push("genshin");
  if (card.querySelector(".hook-game-wuwa")?.checked) selectedGames.push("wuwa");
  if (card.querySelector(".hook-game-endfield")?.checked) selectedGames.push("endfield");
  if (card.querySelector(".hook-game-nte")?.checked) selectedGames.push("nte");
  if (card.querySelector(".hook-game-zzz")?.checked) selectedGames.push("zzz");
  if (card.querySelector(".hook-game-silverpalace")?.checked) selectedGames.push("silverpalace");

  const channelId = card.querySelector(".hook-channelid").value.trim();
  if (channelId && !/^\d{17,20}$/.test(channelId)) {
    showToast("error", "Validation Error", "Channel ID format tidak valid. Channel ID harus berupa 17-20 digit angka.");
    return;
  }

  const payload = {
    id: hookId,
    name: card.querySelector(".hook-name").value.trim() || `Webhook #${index + 1}`,
    url: card.querySelector(".hook-url").value.trim(),
    username: card.querySelector(".hook-username").value.trim(),
    avatarUrl: card.querySelector(".hook-avatar").value.trim(),
    autoPublish: card.querySelector(".hook-autopublish").checked,
    channelId,
    enabled: card.querySelector(".hook-enabled") ? card.querySelector(".hook-enabled").checked : cachedWebhooks[index]?.enabled !== false,
    allGames,
    games: selectedGames,
    rolesToTag: roles,
    usersToTag: users,
    customMessage: card.querySelector(".hook-msg").value
  };

  try {
    const res = await fetch(`/api/config/webhooks/${hookId}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    if (res.ok) {
      cachedWebhooks[index] = payload;
      showToast("success", "Saved", `Webhook "${payload.name}" updated successfully!`);
      renderWebhooksList();
    } else {
      showToast("error", "Save Failed", "Failed to update webhook settings.");
    }
  } catch (err) {
    showToast("error", "Error", err.message);
  }
}

async function deleteSingleWebhook(index) {
  const hookId = cachedWebhooks[index]?.id;
  if (!hookId) return;

  if (!confirm(`Are you sure you want to delete Webhook #${index + 1}?`)) return;

  try {
    const res = await fetch(`/api/config/webhooks/${hookId}`, {
      method: "DELETE"
    });
    if (res.ok) {
      cachedWebhooks.splice(index, 1);
      if (expandedWebhookIndex === index) expandedWebhookIndex = null;
      showToast("info", "Deleted", "Webhook deleted successfully.");
      renderWebhooksList();
    } else {
      showToast("error", "Delete Failed", "Failed to delete webhook.");
    }
  } catch (err) {
    showToast("error", "Error", err.message);
  }
}

async function testSingleWebhook(index) {
  const card = document.querySelector(`.webhook-card-item[data-index="${index}"]`);
  const url = card ? card.querySelector(".hook-url")?.value.trim() : cachedWebhooks[index]?.url;
  const username = card ? card.querySelector(".hook-username")?.value.trim() : cachedWebhooks[index]?.username;
  const avatarUrl = card ? card.querySelector(".hook-avatar")?.value.trim() : cachedWebhooks[index]?.avatarUrl;

  if (!url) return showToast("warning", "Missing URL", "Please enter a Discord Webhook URL first.");

  try {
    const res = await fetch("/api/test-webhook", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url, username, avatarUrl })
    });
    const data = await res.json();
    if (data.ok) {
      showToast("success", "Webhook Sent", `Test payload delivered successfully!`);
    } else {
      showToast("error", "Webhook Failed", data.error || "Failed to deliver message.");
    }
  } catch (err) {
    showToast("error", "Error", err.message);
  }
}

window.toggleWebhookCard = toggleWebhookCard;
window.saveSingleWebhook = saveSingleWebhook;
window.deleteSingleWebhook = deleteSingleWebhook;
window.testSingleWebhook = testSingleWebhook;


document.getElementById("btnAddWebhookCard")?.addEventListener("click", addWebhookCard);
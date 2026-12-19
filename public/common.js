// Toast System
function showToast(type, title, message, duration = 4000) {
  const container = document.getElementById("toastContainer");
  if (!container) return;
  const toast = document.createElement("div");
  toast.className = `toast toast-${type}`;

  const icons = { success: "✅", error: "❌", warning: "⚠️", info: "ℹ️" };
  toast.innerHTML = `
    <div class="toast-icon">${icons[type] || "🔔"}</div>
    <div class="toast-content">
      <div class="toast-title">${title}</div>
      <div class="toast-msg">${message}</div>
    </div>
  `;

  container.appendChild(toast);
  setTimeout(() => {
    toast.classList.add("toast-out");
    setTimeout(() => toast.remove(), 300);
  }, duration);
}

function showPersistentToast(id, type, title, message) {
  const container = document.getElementById("toastContainer");
  if (!container) return;
  let toast = document.getElementById(id);
  if (!toast) {
    toast = document.createElement("div");
    toast.id = id;
    container.appendChild(toast);
  }
  toast.className = `toast toast-${type}`;
  const icons = { success: "✅", error: "❌", warning: "⚠️", info: "⏳", loading: "🌀" };
  toast.innerHTML = `
    <div class="toast-icon ${type === 'info' || type === 'loading' ? 'animate-spin' : ''}">${icons[type] || "🔔"}</div>
    <div class="toast-content">
      <div class="toast-title">${title}</div>
      <div class="toast-msg">${message}</div>
    </div>
  `;
}

function removeToast(id) {
  const toast = document.getElementById(id);
  if (toast) {
    toast.classList.add("toast-out");
    setTimeout(() => toast.remove(), 300);
  }
}

// Progress Bar Helper
let progressBarTimer = null;
function setProgressBar(state) {
  const bar = document.getElementById("globalProgressBar");
  if (!bar) return;

  if (progressBarTimer) clearTimeout(progressBarTimer);

  if (state === "start") {
    bar.className = "progress-bar-top active";
    progressBarTimer = setTimeout(() => setProgressBar("stop"), 6000);
  } else if (state === "stop") {
    bar.className = "progress-bar-top complete";
    setTimeout(() => { bar.className = "progress-bar-top"; }, 400);
  }
}

// Clipboard Helper
function copyToClipboard(text) {
  navigator.clipboard.writeText(text).then(() => {
    showToast("info", "Copied!", `Code <strong>${text}</strong> copied to clipboard.`);
  }).catch(err => {
    showToast("error", "Copy Failed", err.message);
  });
}
window.copyToClipboard = copyToClipboard;

// Game Badge Component with official icon images
function getGameBadge(game) {
  const meta = {
    hsr: { icon: "/assets/icons/hsr.png", emoji: "✨", name: "Star Rail" },
    genshin: { icon: "/assets/icons/genshin.png", emoji: "⚔️", name: "Genshin" },
    wuwa: { icon: "/assets/icons/wuwa.png", emoji: "🌀", name: "WuWa" },
    endfield: { icon: "/assets/icons/endfield.png", emoji: "🛡️", name: "Endfield" },
    nte: { icon: "/assets/icons/nte.png", emoji: "🌆", name: "NTE" },
    silverpalace: { icon: "/assets/icons/silverpalace.svg", emoji: "♔", name: "Silver Palace" },
    zzz: { icon: "/assets/icons/zzz.png", emoji: "⚡", name: "ZZZ" }
  };
  const g = meta[game] || { icon: "", emoji: "🎮", name: game };
  const iconHtml = g.icon
    ? `<img src="${g.icon}" alt="${g.name}" class="game-icon-img" onerror="this.outerHTML='<span>${g.emoji}</span>'">`
    : `<span>${g.emoji}</span>`;
  return `<span class="game-badge game-badge-${game}">${iconHtml} <span>${g.name}</span></span>`;
}

// Redeem URL Mapper
function getRedeemUrl(game, code) {
  if (game === "hsr") return `https://hsr.hoyoverse.com/gift?code=${code}`;
  if (game === "genshin") return `https://genshin.hoyoverse.com/gift?code=${code}`;
  if (game === "wuwa") return `https://wutheringwaves.kurogames.com/`;
  if (game === "endfield") return `https://endfield.gryphline.com/`;
  if (game === "nte") return `https://nte.hotta.hk/`;
  if (game === "silverpalace") return "";
  if (game === "zzz") return `https://zenless.hoyoverse.com/redemption?code=${encodeURIComponent(code)}`;
  return "#";
}

// Button Spinner Helper
function setButtonLoading(btn, isLoading, defaultText) {
  if (!btn) return;
  const spinner = btn.querySelector(".btn-spinner");
  const label = btn.querySelector("span");
  if (isLoading) {
    if (spinner) spinner.classList.remove("hidden");
    if (label) label.innerText = "Processing...";
    btn.disabled = true;
  } else {
    if (spinner) spinner.classList.add("hidden");
    if (label) label.innerText = defaultText;
    btn.disabled = false;
  }
}


export { copyToClipboard, getGameBadge, getRedeemUrl, removeToast, setProgressBar, showPersistentToast, showToast, setButtonLoading };

/** 墨川 inkstream — 设置页「清理」 */

import {
  DATA_FAMILIES,
  familyById,
  scanData,
  clearFamily,
  clearAllData,
  formatBytes
} from "./data.js";
import { stampWipe } from "../shared/wipe.js";

const totalEl = document.getElementById("cleanup-total");
const modal = document.getElementById("cleanup-modal");
const modalTitle = document.getElementById("cleanup-title");
const modalDesc = document.getElementById("cleanup-desc");
const modalConfirm = document.getElementById("cleanup-confirm");
const modalCancel = document.getElementById("cleanup-cancel");
const modalClose = document.getElementById("cleanup-close");
const clearAllBtn = document.getElementById("btn-clear-all");
const toastEl = document.getElementById("toast");

const state = {
  stats: null,
  scanning: false,
  target: null,
  busy: false,
  lastScanAt: 0
};

const buttons = new Map();
DATA_FAMILIES.forEach((f) => {
  buttons.set(f.id, {
    row: document.querySelector(`[data-family="${f.id}"]`),
    count: document.getElementById(`cleanup-count-${f.id}`),
    size: document.getElementById(`cleanup-size-${f.id}`),
    btn: document.getElementById(`cleanup-btn-${f.id}`)
  });
});

let syncChannel = null;
try {
  syncChannel = new BroadcastChannel("inkstream:sync");
} catch (e) {
  syncChannel = null;
}

/* ------------------------------------------------------------------ */
/* 盘点                                                                */
/* ------------------------------------------------------------------ */

async function refresh() {
  if (state.scanning) return;
  state.scanning = true;
  DATA_FAMILIES.forEach((f) => {
    const ui = buttons.get(f.id);
    if (ui && ui.count) ui.count.textContent = "统计中…";
    if (ui && ui.btn) ui.btn.disabled = true;
  });
  if (clearAllBtn) clearAllBtn.disabled = true;

  try {
    state.stats = await scanData();
    state.lastScanAt = Date.now();
    renderStats();
  } catch (e) {
    if (totalEl) totalEl.textContent = "读取本地数据失败，稍后再试";
    DATA_FAMILIES.forEach((f) => {
      const ui = buttons.get(f.id);
      if (ui && ui.count) ui.count.textContent = "—";
      if (ui && ui.size) ui.size.textContent = "—";
    });
  } finally {
    state.scanning = false;
  }
}

function renderStats() {
  const stats = state.stats;
  if (!stats) return;

  DATA_FAMILIES.forEach((f) => {
    const ui = buttons.get(f.id);
    const item = stats[f.id] || { count: 0, bytes: 0 };
    if (ui && ui.count) ui.count.textContent = `${item.count} ${f.unit}`;
    if (ui && ui.size) ui.size.textContent = formatBytes(item.bytes);
    if (ui && ui.btn) ui.btn.disabled = state.busy || item.count === 0;
  });

  if (totalEl) {
    const total = stats.total || { count: 0, bytes: 0 };
    totalEl.textContent = total.count
      ? `共 ${total.count} 项 · 约 ${formatBytes(total.bytes)}`
      : "本地没有可清理的数据";
  }
  if (clearAllBtn) {
    clearAllBtn.disabled = state.busy || !stats.total || stats.total.count === 0;
  }
}

/* ------------------------------------------------------------------ */
/* 确认弹窗                                                            */
/* ------------------------------------------------------------------ */

function describe(target) {
  const stats = state.stats || {};
  if (target === "all") {
    const bits = DATA_FAMILIES.map((f) => {
      const item = stats[f.id] || { count: 0 };
      return `${f.label} ${item.count} ${f.unit}`;
    });
    return `将删除 ${bits.join("、")}，共约 ${formatBytes((stats.total || {}).bytes || 0)}。`;
  }
  const fam = familyById(target);
  const item = stats[target] || { count: 0, bytes: 0 };
  return `将删除 ${item.count} ${fam ? fam.unit : "项"}${fam ? fam.label : ""}，共约 ${formatBytes(item.bytes)}。`;
}

function openConfirm(target) {
  if (state.busy || !state.stats) return;
  const item = target === "all" ? state.stats.total : state.stats[target];
  if (!item || item.count === 0) return;

  state.target = target;
  const fam = familyById(target);
  modalTitle.textContent = target === "all" ? "清理全部本地数据？" : `清理全部${fam ? fam.label : "数据"}？`;
  modalDesc.textContent = describe(target);
  modalConfirm.textContent = target === "all" ? "全部清理" : `清理${fam ? fam.label : ""}`;
  modal.classList.remove("hidden");
  document.body.classList.add("modal-open");
  requestAnimationFrame(() => modalConfirm.focus({ preventScroll: true }));
}

function closeConfirm() {
  if (modal.classList.contains("hidden")) return;
  state.target = null;
  modal.classList.add("hidden");
  document.body.classList.remove("modal-open");
}

/* ------------------------------------------------------------------ */
/* 执行清理                                                            */
/* ------------------------------------------------------------------ */

async function runClear() {
  if (state.busy || !state.target) return;
  const target = state.target;
  state.busy = true;
  modalConfirm.disabled = true;
  modalConfirm.textContent = "清理中…";
  renderStats();

  try {
    // 先记时间戳：正在保存的编辑器看到它就会放弃这次写入，避免清完又写回来
    stampWipe(target === "all" ? "all" : target);
    if (target === "all") await clearAllData();
    else await clearFamily(target);

    if (syncChannel) {
      try {
        syncChannel.postMessage({ type: "wiped", scope: target });
      } catch (e) {
        /* ignore */
      }
    }

    closeConfirm();
    await refresh();
    const fam = familyById(target);
    toast(target === "all" ? "已清理全部本地数据" : `已清理全部${fam ? fam.label : "数据"}`);
  } catch (e) {
    closeConfirm();
    toast(`清理失败：${(e && e.message) || e}`);
  } finally {
    state.busy = false;
    modalConfirm.disabled = false;
    modalConfirm.textContent = "确认清理";
    state.target = null;
    renderStats();
  }
}

/* ------------------------------------------------------------------ */
/* 对外                                                                */
/* ------------------------------------------------------------------ */

function paneVisible() {
  const pane = document.getElementById("cleanup");
  return !!pane && !pane.classList.contains("hidden");
}

export function mountCleanup() {
  DATA_FAMILIES.forEach((f) => {
    const ui = buttons.get(f.id);
    if (ui && ui.btn) ui.btn.addEventListener("click", () => openConfirm(f.id));
  });
  if (clearAllBtn) clearAllBtn.addEventListener("click", () => openConfirm("all"));

  modalClose.addEventListener("click", closeConfirm);
  modalCancel.addEventListener("click", closeConfirm);
  modalConfirm.addEventListener("click", runClear);
  modal.addEventListener("mousedown", (e) => {
    if (e.target === modal) closeConfirm();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !modal.classList.contains("hidden")) {
      e.preventDefault();
      closeConfirm();
    }
  });

  if (syncChannel) {
    let timer = null;
    syncChannel.addEventListener("message", (e) => {
      const msg = e.data;
      if (!msg || msg.type !== "wiped") return;
      if (!paneVisible()) return;
      clearTimeout(timer);
      timer = setTimeout(refresh, 400);
    });
  }

  window.addEventListener("focus", () => {
    if (!paneVisible()) return;
    if (Date.now() - state.lastScanAt < 3000) return;
    refresh();
  });
}

export function onCleanupShown() {
  if (!paneVisible()) return;
  if (!state.lastScanAt || Date.now() - state.lastScanAt > 1500) refresh();
}

let toastTimer = null;
function toast(text) {
  if (!toastEl) return;
  toastEl.textContent = text;
  toastEl.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.add("hidden"), 2400);
}

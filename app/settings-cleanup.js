/** 墨川 — 设置页「清理」 */

import {
  DATA_FAMILIES,
  familyById,
  scanData,
  clearFamily,
  clearAllData,
  formatBytes
} from "./data.js";
import { stampWipe } from "../shared/wipe.js";
import { lastBackupInfo } from "./backup.js";
import { RESIDUE_NOTES } from "./local-residue.js";
// UI-19：提示统一走 delete-undo.js；UI-18：点遮罩的判定统一；UI-51：时间统一 formatWhen
import { toast } from "./delete-undo.js";
import { bindBackdropClose, modalOpen } from "./push-dialog.js";
import { formatWhen } from "../shared/text.js";
import { scrollSettingsTop } from "./settings-scroll.js";

const totalEl = document.getElementById("cleanup-total");
const modal = document.getElementById("cleanup-modal");
const modalTitle = document.getElementById("cleanup-title");
const modalDesc = document.getElementById("cleanup-desc");
const modalConfirm = document.getElementById("cleanup-confirm");
const modalCancel = document.getElementById("cleanup-cancel");
const modalClose = document.getElementById("cleanup-close");
const clearAllBtn = document.getElementById("btn-clear-all");

const state = {
  stats: null,
  scanning: false,
  target: null,
  busy: false,
  finishing: false,
  lastScanAt: 0
};

const buttons = new Map();
DATA_FAMILIES.forEach((f) => {
  const row = document.querySelector(`[data-family="${f.id}"]`);
  buttons.set(f.id, {
    row,
    note: row ? row.querySelector(".cleanup-note") : null,
    count: document.getElementById(`cleanup-count-${f.id}`),
    size: document.getElementById(`cleanup-size-${f.id}`),
    btn: document.getElementById(`cleanup-btn-${f.id}`)
  });
});

/** UI-50：数量和备份页同一个口径——列表里的篇数为主，「最近删除」单独说 */
function trashNote(item, fam) {
  const n = (item && item.trashed) || 0;
  return n ? `最近删除 ${n} ${fam ? fam.unit : "篇"}` : "";
}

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
    const item = stats[f.id] || { count: 0, bytes: 0, trashed: 0 };
    const live = item.count - (item.trashed || 0);
    const trash = trashNote(item, f);
    if (ui && ui.count) ui.count.textContent = `${live} ${f.unit}` + (trash ? ` · ${trash}` : "");
    if (ui && ui.size) ui.size.textContent = formatBytes(item.bytes);
    if (ui && ui.btn) ui.btn.disabled = state.busy || item.count === 0;
  });

  if (totalEl) {
    const total = stats.total || { count: 0, bytes: 0, trashed: 0 };
    const trashed = total.trashed || 0;
    totalEl.textContent = total.count
      ? `共 ${total.count - trashed} 项${trashed ? `，另有最近删除 ${trashed} 篇` : ""} · 约 ${formatBytes(total.bytes)}`
      : "本地没有可清理的数据";
  }
  if (clearAllBtn) {
    clearAllBtn.disabled = state.busy || !stats.total || stats.total.count === 0;
  }
}

/* ------------------------------------------------------------------ */
/* 确认弹窗                                                            */
/* ------------------------------------------------------------------ */

/** UI-50：写明连「最近删除」和历史版本一起删，例如「将删除 20 篇长文（含最近删除 1 篇），连同图片和历史版本」 */
function describe(target) {
  const stats = state.stats || {};
  const withTrash = (item, f) => {
    const trash = trashNote(item, f);
    return trash ? `（含${trash}）` : "";
  };
  if (target === "all") {
    const bits = DATA_FAMILIES.map((f) => {
      const item = stats[f.id] || { count: 0 };
      return `${f.label} ${item.count} ${f.unit}${withTrash(item, f)}`;
    });
    return `将删除 ${bits.join("、")}，连同其中的图片、视频和历史版本，共约 ${formatBytes((stats.total || {}).bytes || 0)}。`;
  }
  const fam = familyById(target);
  const item = stats[target] || { count: 0, bytes: 0 };
  const along = fam && fam.along ? `，连同${fam.along}` : "";
  return `将删除 ${item.count} ${fam ? fam.unit : "项"}${fam ? fam.label : ""}${withTrash(item, fam)}${along}，共约 ${formatBytes(item.bytes)}。`;
}

/* U10：弹窗里补「上次备份」和「先导出备份」，全部清理要先勾确认；S4：写明还会顺带清掉 / 保留什么。
   这些节点由 JS 建在 .cleanup-body 里，不改 settings.html。 */
let extras = null;
function ensureExtras() {
  if (extras) return extras;
  const body = modal.querySelector(".cleanup-body") || modalDesc.parentElement;
  const residue = document.createElement("p");
  residue.className = "cleanup-residue";
  const backup = document.createElement("div");
  backup.className = "cleanup-backup";
  const backupText = document.createElement("span");
  const backupBtn = document.createElement("button");
  backupBtn.type = "button";
  backupBtn.className = "btn tiny";
  backupBtn.textContent = "先导出备份";
  backup.append(backupText, backupBtn);
  const ack = document.createElement("label");
  ack.className = "backup-check cleanup-ack";
  const ackInput = document.createElement("input");
  ackInput.type = "checkbox";
  const ackText = document.createElement("span");
  ackText.textContent = "我已经备份过，或者确认不需要备份";
  ack.append(ackInput, ackText);
  body.append(residue, backup, ack);

  backupBtn.addEventListener("click", () => {
    closeConfirm();
    // settings.js 监听 hashchange 切到「备份与恢复」
    location.hash = "backup";
    scrollSettingsTop();
    setTimeout(() => {
      const btn = document.getElementById("btn-backup-export");
      if (btn) btn.focus({ preventScroll: true });
    }, 80);
  });
  ackInput.addEventListener("change", syncConfirmState);
  extras = { residue, backup, backupText, ack, ackInput };
  return extras;
}

function syncConfirmState() {
  const needAck = state.target === "all";
  modalConfirm.disabled = state.busy || (needAck && !(extras && extras.ackInput.checked));
}

function backupLine() {
  const last = lastBackupInfo();
  if (!last || !last.at) return { text: "这台电脑上还没有导出过备份。数据只存在本机，清理前建议先导出一份。", stale: true };
  const days = Math.max(0, Math.floor((Date.now() - last.at) / 86400000));
  const text = `上次导出备份：${formatWhen(last.at, { time: "always" })}` + (days >= 1 ? "，之后的改动不在备份里。" : "。");
  return { text, stale: days >= 7 };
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

  const ex = ensureExtras();
  const note = RESIDUE_NOTES[target] || {};
  ex.residue.textContent =
    (note.also ? `还会顺带清掉：${note.also}。` : "") + (note.keep ? `保留：${note.keep}。` : "");
  ex.residue.hidden = !ex.residue.textContent;
  const line = backupLine();
  ex.backupText.textContent = line.text;
  ex.backup.dataset.stale = line.stale ? "1" : "0";
  ex.ackInput.checked = false;
  ex.ack.hidden = target !== "all";
  syncConfirmState();

  modal.classList.remove("hidden");
  document.body.classList.add("modal-open");
  // 默认聚焦「取消」：误按 Enter / 空格不会直接删（U10）
  requestAnimationFrame(() => modalCancel.focus({ preventScroll: true }));
}

function closeConfirm() {
  if (modal.classList.contains("hidden")) return;
  // 清理进行中别让 Esc / 遮罩把弹窗收掉（runClear 结束时自己关）
  if (state.busy && !state.finishing) return;
  state.target = null;
  modal.classList.add("hidden");
  document.body.classList.remove("modal-open");
}

/** 清理跑完（成功或失败）后收起弹窗：这时还在 busy，要绕过 closeConfirm 的拦截 */
function finishConfirm() {
  state.finishing = true;
  try {
    closeConfirm();
  } finally {
    state.finishing = false;
  }
}

/* ------------------------------------------------------------------ */
/* 执行清理                                                            */
/* ------------------------------------------------------------------ */

async function runClear() {
  if (state.busy || !state.target) return;
  if (state.target === "all" && !(extras && extras.ackInput.checked)) return;
  const target = state.target;
  state.busy = true;
  modalConfirm.disabled = true;
  // 进行中保持实心红的样子（app.css：disabled + aria-busy 不走灰色禁用态）
  modalConfirm.setAttribute("aria-busy", "true");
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

    finishConfirm();
    await refresh();
    const fam = familyById(target);
    toast(target === "all" ? "已清理全部本地数据" : `已清理全部${fam ? fam.label : "数据"}`, { tone: "success" });
  } catch (e) {
    finishConfirm();
    toast(`清理失败：${(e && e.message) || e}`, { tone: "error" });
  } finally {
    state.busy = false;
    modalConfirm.disabled = false;
    modalConfirm.removeAttribute("aria-busy");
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
    // UI-50：行内说明直接用 data.js 的 desc（写明含历史版本、最近删除），和真正会删的范围一致
    if (ui && ui.note && f.desc) ui.note.textContent = f.desc;
  });
  if (clearAllBtn) clearAllBtn.addEventListener("click", () => openConfirm("all"));

  modalClose.addEventListener("click", closeConfirm);
  modalCancel.addEventListener("click", closeConfirm);
  modalConfirm.addEventListener("click", runClear);
  bindBackdropClose(modal, closeConfirm);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !modal.classList.contains("hidden") && !modalOpen(modal)) {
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

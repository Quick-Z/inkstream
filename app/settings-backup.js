/** 墨川 — 设置页「备份与恢复」 */

import {
  backupEstimate,
  createBackup,
  lastBackupInfo,
  readBackup,
  planRestore,
  applyRestore,
  describeResult,
  ZIP_LIMIT,
  VIDEO_WARN_BYTES
} from "./backup.js";
import { formatBytes } from "./data.js";
// UI-19：提示统一走 delete-undo.js（报错 tone:"error"，停够 8 秒、带 ×）；UI-18：点遮罩判定统一；UI-51：时间统一 formatWhen
import { toast } from "./delete-undo.js";
import { bindBackdropClose, modalOpen } from "./push-dialog.js";
import { formatWhen } from "../shared/text.js";

const $ = (id) => document.getElementById(id);

const els = {};
const state = {
  estimate: null,
  lastScanAt: 0,
  scanning: false,
  busy: false,
  plan: null
};

function paneVisible() {
  const pane = $("backup");
  return !!pane && !pane.classList.contains("hidden");
}

/* ------------------------------------------------------------------ */
/* 盘点                                                                */
/* ------------------------------------------------------------------ */

async function refresh() {
  if (state.scanning) return;
  state.scanning = true;
  if (els.total) els.total.textContent = "统计中…";
  try {
    state.estimate = await backupEstimate();
    state.lastScanAt = Date.now();
    render();
  } catch (e) {
    if (els.total) els.total.textContent = "读取本地数据失败，稍后再试";
  } finally {
    state.scanning = false;
  }
}

function render() {
  const est = state.estimate && { ...state.estimate };
  if (est && els.includeHistory?.checked) {
    est.bytes += est.trashBytes + est.versionBytes;
    est.videos += est.trashVideos.videos;
    est.videoBytes += est.trashVideos.videoBytes;
    est.largestVideo = Math.max(est.largestVideo, est.trashVideos.largestVideo);
  }
  if (est && els.total) {
    const bits = [`长文 ${est.articles} 篇`, `图文 ${est.photos} 篇`, `素材 ${est.collect} 条`];
    // UI-50：和清理页同一个口径，文稿和素材的「最近删除」都默认不导出。
    const trash = est.trashed ? `，另有最近删除 ${est.trashed} 项（${els.includeHistory?.checked ? "已包含" : "未包含"}）` : "";
    els.total.textContent = `${bits.join(" · ")}${trash} · 不含视频约 ${formatBytes(est.bytes)}`;
  }
  if (est && els.videoSize) {
    els.videoSize.textContent = est.videos
      ? `（${est.videos} 个，约 ${formatBytes(est.videoBytes)}${
          est.videos > 1 && est.largestVideo ? `，最大的一个 ${formatBytes(est.largestVideo)}` : ""
        }）`
      : "（当前备份范围内没有已保存的视频）";
  }
  renderVideoHint(est);
  if (est && els.historySize) {
    const bits = [];
    if (est.versionDocs) bits.push(`${est.versionDocs} 篇有历史版本，约 ${formatBytes(est.versionBytes)}`);
    if (est.trashed) bits.push(`最近删除 ${est.trashed} 项`);
    els.historySize.textContent = bits.length ? `（${bits.join("，")}）` : "（现在还没有）";
  }
  if (els.includeVideos) {
    els.includeVideos.disabled = state.busy || !est?.videos;
    if (!est?.videos) els.includeVideos.checked = false;
  }
  if (els.includeHistory) els.includeHistory.disabled = state.busy;
  if (els.exportBtn) els.exportBtn.disabled = state.busy;
  if (els.importBtn) els.importBtn.disabled = state.busy;

  const last = lastBackupInfo();
  if (els.last) {
    if (last && last.at) {
      els.last.textContent = `上次导出备份：${formatWhen(last.at, { time: "always" })}${last.bytes ? `，${formatBytes(last.bytes)}` : ""}`;
    } else {
      els.last.textContent = "这台电脑上还没有导出过备份。";
    }
  }
}

/**
 * 视频很大时的提示（R7）：勾上会超过单个备份上限的，直接说清楚；接近上限的，提醒备份会很大。
 * 提示行由 JS 建在复选框下面，不改 settings.html。
 */
function renderVideoHint(est) {
  if (!els.includeVideos) return;
  const label = els.includeVideos.closest("label");
  if (!label) return;
  let hint = document.getElementById("backup-video-hint");
  if (!hint) {
    hint = document.createElement("p");
    hint.id = "backup-video-hint";
    hint.className = "backup-video-hint hidden";
    label.insertAdjacentElement("afterend", hint);
  }
  const total = est ? (est.bytes || 0) + (est.videoBytes || 0) : 0;
  let text = "";
  let level = "";
  if (est && est.videos && total > ZIP_LIMIT) {
    text = `带上视频后约 ${formatBytes(total)}，超过单个备份 ${formatBytes(ZIP_LIMIT)} 的上限，勾上会导不出来。`;
    /* @dev-only */ text += "视频可以在素材库里单独下载。"; /* @end-dev-only */
    level = "over";
  } else if (est && est.videos && est.videoBytes > VIDEO_WARN_BYTES) {
    text = `视频约 ${formatBytes(est.videoBytes)}，带上后备份会很大，导出要多等一会儿，也更占网盘空间。`;
    level = "warn";
  }
  hint.textContent = text;
  hint.dataset.level = level;
  hint.classList.toggle("hidden", !text);
  if (level === "over" && els.includeVideos.checked && !state.busy) els.includeVideos.checked = false;
}

/* ------------------------------------------------------------------ */
/* 导出                                                                */
/* ------------------------------------------------------------------ */

async function onExport() {
  if (state.busy) return;
  // render() 会锁住复选框，先取出用户的选择。
  const includeVideos = !!(els.includeVideos?.checked && !els.includeVideos.disabled);
  state.busy = true;
  render();
  const original = els.exportBtn.textContent;
  try {
    const { blob, filename, meta } = await createBackup({
      includeVideos,
      // P1-14 / P2-5：长文的历史版本和最近删除默认不带
      includeVersions: !!(els.includeHistory && els.includeHistory.checked),
      includeTrash: !!(els.includeHistory && els.includeHistory.checked),
      onProgress: (text) => {
        els.exportBtn.textContent = text;
      }
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    const c = meta.counts;
    toast(
      `已导出备份（${formatBytes(blob.size)}）：长文 ${c.articles} 篇、图文 ${c.photos} 篇、素材 ${c.collect} 条` +
        (c.videosSkipped ? `，${c.videosSkipped} 个视频没带` : ""),
      { tone: "success" }
    );
  } catch (e) {
    toast(`备份失败：${(e && e.message) || e}`, { tone: "error" });
  } finally {
    els.exportBtn.textContent = original;
    state.busy = false;
    render();
  }
}

/* ------------------------------------------------------------------ */
/* 恢复                                                                */
/* ------------------------------------------------------------------ */

async function onPickFile() {
  const file = els.file.files && els.file.files[0];
  els.file.value = "";
  if (!file || state.busy) return;
  state.busy = true;
  render();
  const original = els.importBtn.textContent;
  els.importBtn.textContent = "读取备份…";
  try {
    const backup = await readBackup(file);
    state.plan = await planRestore(backup);
    await openModal(file);
  } catch (e) {
    state.plan = null;
    toast(`没能读取备份：${(e && e.message) || e}`, { tone: "error" });
  } finally {
    els.importBtn.textContent = original;
    state.busy = false;
    render();
  }
}

function li(label, item, unit) {
  const row = document.createElement("li");
  const name = document.createElement("b");
  name.textContent = label;
  const text = document.createElement("span");
  if (!item.total && item.add == null) {
    text.textContent = "—";
  } else if (item.total != null) {
    const bits = [];
    if (item.add) bits.push(`新增 ${item.add}`);
    if (item.update) bits.push(`用备份更新 ${item.update}`);
    if (item.keep) bits.push(`本机较新、保留 ${item.keep}`);
    // S2：「新增」里会顶掉本机同链接旧采集的，单独说出来
    if (item.replace) bits.push(`其中 ${item.replace} ${unit}会替换素材库里同链接的旧记录`);
    text.textContent = item.total ? `${item.total} ${unit}：${bits.join("，") || "无变化"}` : `0 ${unit}`;
  } else {
    const bits = [];
    if (item.add) {
      const names = Array.isArray(item.labels) && item.labels.length ? `（${item.labels.join("、")}）` : "";
      bits.push(`补上 ${item.add} 项${names}`);
    }
    if (item.keep) bits.push(`本机已有、保留 ${item.keep} 项`);
    if (item.skipped) bits.push(`${item.skipped} 项不认识或格式不对，跳过`);
    text.textContent = bits.join("，") || "无";
  }
  row.append(name, text);
  return row;
}

async function otherAppTabs() {
  try {
    const self = await chrome.tabs.getCurrent();
    const tabs = await chrome.tabs.query({ url: chrome.runtime.getURL("app/") + "*" });
    return tabs.filter((t) => !self || t.id !== self.id).filter((t) => !/\/app\/settings\.html/.test(t.url || ""));
  } catch (e) {
    return [];
  }
}

async function openModal(file) {
  const plan = state.plan;
  if (!plan) return;
  const meta = plan.meta;
  const when = (meta.createdAt && formatWhen(meta.createdAt, { time: "always" })) || "未知时间";
  els.modalMeta.textContent =
    `${file.name}（${formatBytes(file.size)}）· 备份于 ${when}` +
    (meta.version ? ` · 墨川 v${meta.version}` : "") +
    (meta.includeVideos ? " · 含视频" : " · 不含视频") +
    (meta.includeTrash ? " · 含最近删除" : "");

  els.modalList.textContent = "";
  const s = plan.summary;
  els.modalList.append(li("长文", s.articles, "篇"), li("图文", s.photos, "篇"));
  els.modalList.append(li("素材", s.collect, "条"));
  els.modalList.append(li("设置", s.settings));
  if (s.skipped) {
    const row = document.createElement("li");
    const name = document.createElement("b");
    name.textContent = "跳过";
    const text = document.createElement("span");
    text.textContent = `${s.skipped} 项不是墨川认识的数据，或格式不对，不会写进本机`;
    row.append(name, text);
    els.modalList.append(row);
  }

  const others = await otherAppTabs();
  if (others.length) {
    els.modalWarn.textContent = `还开着 ${others.length} 个墨川页面。建议先关掉素材库和编辑器再导入，免得它们用旧的列表把导入的内容覆盖掉。`;
    els.modalWarn.classList.remove("hidden");
  } else {
    els.modalWarn.classList.add("hidden");
  }

  const nothing =
    !s.articles.add && !s.articles.update && !s.photos.add && !s.photos.update &&
    !s.collect.add && !s.collect.update && !s.settings.add;
  els.modalConfirm.disabled = nothing;
  els.modalConfirm.textContent = nothing ? "没有可导入的新内容" : "开始导入";
  els.modalStatus.textContent = "";

  els.modal.classList.remove("hidden");
  document.body.classList.add("modal-open");
  requestAnimationFrame(() => (nothing ? els.modalCancel : els.modalConfirm).focus({ preventScroll: true }));
}

function closeModal() {
  if (els.modal.classList.contains("hidden")) return;
  if (state.busy) return;
  els.modal.classList.add("hidden");
  document.body.classList.remove("modal-open");
  state.plan = null;
}

async function onConfirm() {
  if (!state.plan || state.busy) return;
  state.busy = true;
  els.modalConfirm.disabled = true;
  els.modalCancel.disabled = true;
  render();
  try {
    const result = await applyRestore(state.plan, {
      onProgress: (text) => {
        els.modalStatus.textContent = text;
      }
    });
    if (result.settings.add) document.dispatchEvent(new window.Event("inkstream:settings-restored"));
    state.busy = false;
    els.modalCancel.disabled = false;
    closeModal();
    const failed = !!(result.quota || result.tooLarge || result.errors);
    toast(describeResult(result), failed ? { tone: "error", ms: 9000 } : { tone: "success", ms: 5200 });
    refresh();
  } catch (e) {
    state.busy = false;
    els.modalCancel.disabled = false;
    els.modalConfirm.disabled = false;
    els.modalStatus.textContent = `导入失败：${(e && e.message) || e}`;
  } finally {
    render();
  }
}

/* ------------------------------------------------------------------ */
/* 对外                                                                */
/* ------------------------------------------------------------------ */

/**
 * P1-14 / P2-5：「包含历史版本和最近删除」复选框，建在视频那一行下面（不改 settings.html），默认不勾
 */
function mountHistoryCheck() {
  if (document.getElementById("backup-include-history")) return;
  const anchor = els.includeVideos && els.includeVideos.closest("label");
  if (!anchor) return;
  const label = document.createElement("label");
  label.className = "backup-check";
  const input = document.createElement("input");
  input.type = "checkbox";
  input.id = "backup-include-history";
  const span = document.createElement("span");
  span.textContent = "包含长文历史版本和最近删除的文稿、素材";
  const em = document.createElement("em");
  em.id = "backup-history-size";
  span.appendChild(em);
  label.append(input, span);
  // 视频提示行（backup-video-hint）也挂在视频那一行后面，这里放到它后面
  const hint = document.getElementById("backup-video-hint");
  (hint && hint.previousElementSibling === anchor ? hint : anchor).insertAdjacentElement("afterend", label);
  els.includeHistory = input;
  els.historySize = em;
  input.addEventListener("change", render);
}

/* ------------------------------------------------------------------ */
/* ------------------------------------------------------------------ */

export function mountBackup() {
  els.total = $("backup-total");
  els.includeVideos = $("backup-include-videos");
  els.videoSize = $("backup-video-size");
  els.exportBtn = $("btn-backup-export");
  els.importBtn = $("btn-backup-import");
  els.file = $("backup-file");
  els.last = $("backup-last");
  els.modal = $("backup-modal");
  els.modalMeta = $("backup-modal-meta");
  els.modalList = $("backup-modal-list");
  els.modalWarn = $("backup-modal-warn");
  els.modalStatus = $("backup-modal-status");
  els.modalConfirm = $("backup-modal-confirm");
  els.modalCancel = $("backup-modal-cancel");
  els.modalClose = $("backup-modal-close");
  if (!els.exportBtn || !els.modal) return;
  mountHistoryCheck();

  els.exportBtn.addEventListener("click", onExport);
  els.importBtn.addEventListener("click", () => els.file.click());
  els.file.addEventListener("change", onPickFile);

  els.modalClose.addEventListener("click", closeModal);
  els.modalCancel.addEventListener("click", closeModal);
  els.modalConfirm.addEventListener("click", onConfirm);
  bindBackdropClose(els.modal, closeModal);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !els.modal.classList.contains("hidden") && !modalOpen(els.modal)) {
      e.preventDefault();
      closeModal();
    }
  });

  // 别的页面清理 / 保存过，回到这页时重新数一遍
  try {
    const channel = new BroadcastChannel("inkstream:sync");
    let timer = null;
    // R12：编辑器每存一次都会发 saved，每次都全库扫一遍太重。
    // 清理 / 恢复 / 采集这类会大改体积的消息照常重数；保存类消息最多一分钟数一次；页面不可见时不数（回来靠 focus）
    let lastSavedScan = 0;
    channel.addEventListener("message", (e) => {
      const type = e && e.data && e.data.type;
      const heavy = type === "wiped" || type === "restored" || type === "collect";
      if (heavy) state.lastScanAt = 0;
      if (!paneVisible() || document.visibilityState !== "visible") return;
      if (!heavy) {
        if (Date.now() - lastSavedScan < 60000) return;
        lastSavedScan = Date.now();
      }
      clearTimeout(timer);
      timer = setTimeout(refresh, 600);
    });
  } catch (e) {
    /* ignore */
  }
  window.addEventListener("focus", () => {
    if (!paneVisible() || state.busy) return;
    if (Date.now() - state.lastScanAt < 3000) return;
    refresh();
  });
  render();
}

export function onBackupShown() {
  if (!paneVisible()) return;
  if (!state.lastScanAt || Date.now() - state.lastScanAt > 1500) refresh();
}

/** 墨川 inkstream — 设置页「备份与恢复」 */

import {
  backupEstimate,
  createBackup,
  lastBackupInfo,
  readBackup,
  planRestore,
  applyRestore,
  describeResult
} from "./backup.js";
import { formatBytes } from "./data.js";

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
  const est = state.estimate;
  if (est && els.total) {
    const bits = [`文章 ${est.articles} 篇`, `图文 ${est.photos} 篇`, `采集 ${est.collect} 条`];
    els.total.textContent = `${bits.join(" · ")} · 不含视频约 ${formatBytes(est.bytes)}`;
  }
  if (est && els.videoSize) {
    els.videoSize.textContent = est.videos
      ? `（${est.videos} 个，约 ${formatBytes(est.videoBytes)}）`
      : "（本机没有存下来的视频）";
  }
  if (els.includeVideos) els.includeVideos.disabled = state.busy || (est && !est.videos);
  if (els.exportBtn) els.exportBtn.disabled = state.busy;
  if (els.importBtn) els.importBtn.disabled = state.busy;

  const last = lastBackupInfo();
  if (els.last) {
    if (last && last.at) {
      const d = new Date(last.at);
      const days = Math.floor((Date.now() - last.at) / 86400000);
      const when = days <= 0 ? "今天" : `${days} 天前`;
      els.last.textContent = `上次导出备份：${d.toLocaleString()}（${when}）${last.bytes ? `，${formatBytes(last.bytes)}` : ""}`;
    } else {
      els.last.textContent = "这台电脑上还没有导出过备份。";
    }
  }
}

/* ------------------------------------------------------------------ */
/* 导出                                                                */
/* ------------------------------------------------------------------ */

async function onExport() {
  if (state.busy) return;
  state.busy = true;
  render();
  const original = els.exportBtn.textContent;
  try {
    const { blob, filename, meta } = await createBackup({
      includeVideos: !!(els.includeVideos && els.includeVideos.checked && !els.includeVideos.disabled),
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
      `已导出备份（${formatBytes(blob.size)}）：文章 ${c.articles}、图文 ${c.photos}、采集 ${c.collect}` +
        (c.videosSkipped ? `，${c.videosSkipped} 个视频没带` : "")
    );
  } catch (e) {
    toast(`备份失败：${(e && e.message) || e}`);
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
    toast(`没能读取备份：${(e && e.message) || e}`);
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
    text.textContent = item.total ? `${item.total} ${unit}：${bits.join("，") || "无变化"}` : `0 ${unit}`;
  } else {
    const bits = [];
    if (item.add) bits.push(`补上 ${item.add} 项`);
    if (item.keep) bits.push(`本机已有、保留 ${item.keep} 项`);
    text.textContent = bits.join("，") || "无";
  }
  row.append(name, text);
  return row;
}

async function otherAppTabs() {
  try {
    const self = await chrome.tabs.getCurrent();
    const tabs = await chrome.tabs.query({ url: chrome.runtime.getURL("app/") + "*" });
    return tabs.filter((t) => !self || t.id !== self.id).filter((t) => !/\/app\/(settings|welcome)\.html/.test(t.url || ""));
  } catch (e) {
    return [];
  }
}

async function openModal(file) {
  const plan = state.plan;
  if (!plan) return;
  const meta = plan.meta;
  const when = meta.createdAt ? new Date(meta.createdAt).toLocaleString() : "未知时间";
  els.modalMeta.textContent =
    `${file.name}（${formatBytes(file.size)}）· 备份于 ${when}` +
    (meta.version ? ` · 墨川 v${meta.version}` : "") +
    (meta.includeVideos ? " · 含视频" : " · 不含视频");

  els.modalList.textContent = "";
  const s = plan.summary;
  els.modalList.append(
    li("文章", s.articles, "篇"),
    li("图文", s.photos, "篇"),
    li("采集", s.collect, "条"),
    li("设置", s.settings)
  );

  const others = await otherAppTabs();
  if (others.length) {
    els.modalWarn.textContent = `还开着 ${others.length} 个墨川页面（长文 / 图文 / 素材库）。建议先关掉它们再导入，免得它们用旧的列表把导入的内容覆盖掉。`;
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
    state.busy = false;
    els.modalCancel.disabled = false;
    closeModal();
    toast(describeResult(result), 5200);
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
  els.toast = $("toast");
  if (!els.exportBtn || !els.modal) return;

  els.exportBtn.addEventListener("click", onExport);
  els.importBtn.addEventListener("click", () => els.file.click());
  els.file.addEventListener("change", onPickFile);

  els.modalClose.addEventListener("click", closeModal);
  els.modalCancel.addEventListener("click", closeModal);
  els.modalConfirm.addEventListener("click", onConfirm);
  els.modal.addEventListener("mousedown", (e) => {
    if (e.target === els.modal) closeModal();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !els.modal.classList.contains("hidden")) {
      e.preventDefault();
      closeModal();
    }
  });

  // 别的页面清理 / 保存过，回到这页时重新数一遍
  try {
    const channel = new BroadcastChannel("inkstream:sync");
    let timer = null;
    channel.addEventListener("message", () => {
      if (!paneVisible()) return;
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

let toastTimer = null;
function toast(text, ms = 2800) {
  if (!els.toast) return;
  els.toast.textContent = text;
  els.toast.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.add("hidden"), ms);
}

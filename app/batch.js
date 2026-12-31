/** 墨川 — 批量采集页（开发者版）。运行逻辑和持久化在 batch-run.js。 */
import { FEEDS } from "../shared/feed-scan.js";
import { AUTO_PUBLISH_KEY, autoPublishOn, isAutoPublishPlatform, loadAutoPublishMap } from "../shared/auto-publish.js";
import { getDoc, recordKey, videosKey, readCollectIndex } from "../shared/collect-db.js";
import { platformIcon } from "../shared/brand-icons.js";
import { loggedDestinations, receiptDetail } from "../shared/batch-sync.js";
import { formatWhen, titleOr } from "../shared/text.js";
import { ICON, mountIcons } from "./icons.js";
import { openAppPage } from "./nav.js";
import { bindViews } from "./task-views.js";
import { openModal } from "./push-dialog.js";
import { attachMenuKeys } from "./menu-keys.js";
import { confirmDialog, toast } from "./delete-undo.js";
import { AI_CONFIG_KEY, isAIConfigured, loadAIConfig, validateAIConfig } from "./ai-config.js";
import {
  BATCH_PLATFORMS,
  ARTICLE_TARGET_LIST,
  PHOTO_TARGET_LIST,
  TARGET_NAMES,
  CONFIG_KEY,
  DAY_KEY,
  LIVE_KEY,
  LOG_KEY,
  defaultPlatformConfig,
  loadConfig,
  normalizeConfig,
  saveConfig,
  today,
  loadDay,
  hasEnabledPlatforms,
  lastRunProgress,
  loadLog,
  loadLastBatchId,
  clearLog
} from "./batch-run.js";

const STATUS = {
  saved: { text: "已入库", group: "success" },
  pushed: { text: "已存草稿", group: "success" },
  pending: { text: "待同步", group: "pending" },
  published: { text: "已发布", group: "success" },
  waiting: { text: "待确认", group: "attention" },
  uncertain: { text: "结果待核实", group: "attention" },
  needsInfo: { text: "需补信息", group: "attention" },
  synced: { text: "已同步", group: "success" },
  "sync-partial": { text: "部分失败", group: "failed" },
  skipped: { text: "跳过", group: "skipped" },
  partial: { text: "未采满", group: "partial" },
  failed: { text: "失败", group: "failed" },
  "push-failed": { text: "推送失败", group: "failed" }
};

const $ = (id) => document.getElementById(id);
const showView = bindViews($("task-views"));
const els = {
  start: $("batch-start"),
  startLabel: $("batch-start-label"),
  enabled: $("batch-enabled"),
  schedule: $("batch-schedule"),
  time: $("batch-time"),
  scheduleNote: $("batch-schedule-note"),
  quiet: $("batch-quiet"),
  modeNote: $("batch-mode-note"),
  summary: $("batch-summary"),
  state: $("batch-state"),
  hint: $("batch-hint"),
  stats: $("batch-stats"),
  progress: $("batch-progress"),
  live: $("batch-live"),
  activity: $("batch-activity"),
  issues: $("batch-issues"),
  rows: $("batch-rows"),
  warn: $("batch-warn"),
  range: $("batch-range"),
  logTotal: $("batch-log-total"),
  rounds: $("batch-rounds"),
  filters: $("batch-filters"),
  destinations: $("batch-destinations"),
  log: $("batch-log"),
  logEmpty: $("batch-log-empty"),
  resetFilters: $("batch-reset-filters"),
  logClear: $("batch-log-clear")
};

const idleHint = els.live.textContent;
let cfg;
let publishMap = {};
let refreshTargets;
let configRevision = 0;
let displayedDay;
let run = null;
let live = null;
let starting = false;
let filter = "all";
let destinationFilter = "";
let roundFilter = "";
let lastRunBatchId = "";

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}

/* ---------------- 平台和进度 ---------------- */

// 连续切换平台或在另一标签页改设置时，较早的读取结果不能覆盖新选择。
async function reloadConfig() {
  const revision = ++configRevision;
  const saved = await loadConfig();
  if (revision !== configRevision) return;
  cfg = saved;
  renderSummary(true);
}

function update(id, patch) {
  const { platforms } = cfg;
  return updateConfig({ platforms: { ...platforms, [id]: { ...platforms[id], ...patch } } });
}

async function updateConfig(patch) {
  const revision = ++configRevision;
  cfg = normalizeConfig({ ...cfg, ...patch });
  renderSummary(true);
  try {
    await saveConfig(cfg);
  } catch {
    if (revision === configRevision) await reloadConfig();
    toast("设置没有保存成功，请重试", { tone: "error" });
  }
}

// 输入时只更新数字和说明，不重建列表，避免失焦时刚要点的下一个控件被替换。
function initRows() {
  for (const id of BATCH_PLATFORMS) {
    const label = FEEDS[id].label;
    const row = $("batch-row").content.firstElementChild.cloneNode(true);
    row.dataset.id = id;
    const link = row.querySelector(".batch-platform-link");
    link.href = FEEDS[id].homeUrl();
    link.title = `在新标签页打开${label}首页`;
    link.setAttribute("aria-label", link.title);
    row.querySelector(".inline-plat-icon").innerHTML = platformIcon(id, 32);
    row.querySelector(".inline-plat-title").prepend(label);
    row.querySelector('[role="progressbar"]').setAttribute("aria-label", `${label}单次采集进度`);
    const input = row.querySelector(".batch-limit input");
    input.setAttribute("aria-label", `${label}每次采几条`);
    input.addEventListener("change", () => {
      const perRun = Math.floor(Number(input.value));
      input.value = String(Number.isFinite(perRun) && perRun >= 0 ? perRun : defaultPlatformConfig().perRun);
      update(id, { perRun: Number(input.value) });
    });
    const toggle = row.querySelector('[role="switch"]');
    toggle.setAttribute("aria-label", `${label}自动采集`);
    toggle.addEventListener("change", () => {
      const patch = { enabled: toggle.checked };
      if (toggle.checked && !cfg.platforms[id].perRun) patch.perRun = defaultPlatformConfig().perRun;
      update(id, patch);
    });
    const gear = row.querySelector(".batch-gear");
    gear.title = `${label}的采集设置`;
    gear.setAttribute("aria-label", gear.title);
    gear.addEventListener("click", () => openOptions(id));
    els.rows.appendChild(row);
  }
}

function setRowControls(row, enabled, running) {
  row.querySelector(".batch-limit input").disabled = running || !enabled;
  const toggle = row.querySelector('[role="switch"]');
  toggle.checked = enabled;
  toggle.disabled = running;
  toggle.parentElement.classList.toggle("is-disabled", running);
}

function setActivePlatform(id) {
  for (const row of els.rows.children) {
    const active = row.dataset.id === id;
    row.classList.toggle("is-collecting", active);
    row.querySelector(".ink-bar > span").classList.toggle("is-live", active);
    // 只在换平台时滚动左侧列表，不移动窄屏下的整个页面。
    if (active && els.rows.scrollHeight > els.rows.clientHeight) {
      const box = els.rows.getBoundingClientRect();
      const rect = row.getBoundingClientRect();
      if (rect.bottom > box.bottom) els.rows.scrollTop += rect.bottom - box.bottom;
      else if (rect.top < box.top) els.rows.scrollTop -= box.top - rect.top;
    }
  }
}

function setProgress(bar, count, target) {
  const done = Math.min(count, target);
  bar.setAttribute("aria-valuemax", String(target || 1));
  bar.setAttribute("aria-valuenow", String(done));
  bar.setAttribute("aria-valuetext", `已采 ${count} 条，每次目标 ${target} 条`);
  bar.firstElementChild.style.width = `${target ? done / target * 100 : 0}%`;
}

async function renderSummary(configChanged = false) {
  const day = await loadDay();
  displayedDay = day.date;
  if (configChanged) refreshTargets?.();
  // 定时设置只影响下一轮，采集中仍可调整或关闭。
  els.schedule.disabled = false;
  els.schedule.checked = cfg.schedule.enabled;
  els.time.disabled = !cfg.schedule.enabled;
  els.scheduleNote.hidden = !cfg.schedule.enabled;
  els.scheduleNote.textContent = cfg.quiet
    ? "按本地时间运行。没有打开的普通浏览器窗口时，跳过本次采集。"
    : "浏览器运行时按本地时间自动开始，无需提前打开本页。";
  if (els.time !== document.activeElement) els.time.value = cfg.schedule.time;
  // 其他标签页改动开关时，本轮仍按点击开始时的平台和额度显示。
  const { platforms, quiet } = run?.config ?? cfg;
  const current = run?.progress ?? lastRunProgress(platforms, day);
  els.quiet.checked = quiet;
  els.quiet.disabled = !!run;
  els.modeNote.textContent = quiet
    ? "在折叠标签组内静音采集，不另开窗口，不切换当前标签页。"
    : "单独打开采集窗口。需要登录或验证时，窗口会切到前台。";
  let done = 0, target = 0;
  for (const row of els.rows.children) {
    const id = row.dataset.id;
    const { enabled, perRun, keywords, aiKeywords, after, syncWhen, publishPhoto, publishArticle } = platforms[id];
    const count = current.counts[id] || 0;
    if (enabled) {
      done += Math.min(perRun, count);
      target += perRun;
    }
    setRowControls(row, enabled, !!run);
    const input = row.querySelector(".batch-limit input");
    if (input !== document.activeElement) input.value = String(perRun);
    row.classList.toggle("is-paused", !enabled);
    const progress = row.querySelector(".batch-platform-progress");
    progress.hidden = !enabled || (!run && !count);
    progress.classList.toggle("is-complete", enabled && count >= perRun);
    progress.querySelector(".batch-amount").textContent = `${count} / ${perRun}`;
    setProgress(progress.querySelector(".ink-bar"), count, perRun);
    let source = "首页推荐";
    if (keywords.length) source = `关键词：${keywords.join("、")}`;
    else if (aiKeywords.length) source += ` · AI 筛选 ${aiKeywords.join("、")}`;
    if (platforms[id].aiExclude.length) source += ` · AI 排除 ${platforms[id].aiExclude.length} 类`;
    const desc = row.querySelector(".inline-plat-desc");
    desc.textContent = enabled ? source : "已关闭";
    const tag = row.querySelector(".tag");
    const direct = [...new Set([...publishPhoto, ...publishArticle])].filter((target) => autoPublishOn(publishMap, target));
    const timing = syncWhen === "end" ? "整轮采完后" : "每采一条";
    tag.hidden = !enabled || after !== "push";
    tag.classList.toggle("is-public", !!direct.length);
    const hasTargets = platforms[id].pushPhoto.length || platforms[id].pushArticle.length;
    tag.textContent = !hasTargets ? "未选目标" : direct.length ? "直接发布" : syncWhen === "end" ? "采完同步" : "逐条同步";
    const destinations = direct.length ? `，直接发布到${direct.map((target) => TARGET_NAMES[target]).join("、")}` : "";
    desc.dataset.tip = `${source} · ${after === "push" && hasTargets ? timing + "同步" + destinations : "只存素材库"}`;
  }

  const enabled = Object.values(platforms).filter((rule) => rule.enabled);
  els.warn.hidden = !enabled.some((rule) => rule.perRun > 50);
  const complete = target > 0 && done === target;
  els.enabled.textContent = `已开启 ${enabled.length} / ${els.rows.childElementCount}`;
  const parts = [];
  if (current.pushed) parts.push(`已存草稿 ${current.pushed} 条`);
  if (current.published) parts.push(`已发布 ${current.published} 条`);
  if (current.waiting) parts.push(`待处理 ${current.waiting} 条`);
  if (current.skipped) parts.push(`跳过 ${current.skipped} 条`);
  if (current.failed) parts.push(`失败 ${current.failed} 条`);
  if (current.pushFailed) parts.push(`同步未完成 ${current.pushFailed} 条`);
  const total = Object.values(day.counts).reduce((sum, n) => sum + n, 0);
  if (total) parts.push(`今日累计 ${total} 条`);
  els.stats.textContent = parts.join(" · ");
  els.stats.hidden = !parts.length;
  els.summary.replaceChildren(el("strong", "", String(done)), ` / ${target} 条`);
  const scope = !run && current.targets ? "上次" : "本次";
  $("batch-title").textContent = `${scope}采集`;
  els.progress.setAttribute("aria-label", `${scope}采集进度`);
  $("batch-meta").textContent = `${enabled.length} 个平台 · ${scope} ${done} / ${target} 条`;
  $("batch-result-count").textContent = `${scope} ${done} / ${target} 条`;
  els.progress.hidden = !target;
  setProgress(els.progress, done, target);
  if (!run) {
    els.state.textContent = complete ? "已完成" : !target ? "待配置" : current.targets ? "未采满" : "未运行";
    els.hint.hidden = cfg.schedule.enabled && !!target;
    els.hint.textContent = target ? "采集在浏览器后台运行，关闭本页不会停止；只要浏览器还开着就会继续。" : "请先开启至少一个采集平台。";
    els.start.disabled = !target;
    els.startLabel.textContent = complete ? "再采一次" : "开始采集";
    // 可用时按钮本身说明当前操作，避免阶段切换后仍悬着上一个阶段的提示。
    if (els.start.disabled) els.start.dataset.tip = "请先开启采集平台";
    else delete els.start.dataset.tip;
    if (!target) els.live.textContent = els.hint.textContent;
    else if (configChanged && !live?.endedAt) els.live.textContent = idleHint;
    els.live.classList.toggle("is-hint", els.live.textContent === idleHint);
    renderEmptyHint();
  }
}

/* ---------------- 采集结果 ---------------- */

const RECEIPT_STATUS = {
  draft: STATUS.pushed, published: STATUS.published, waiting: STATUS.waiting,
  needsInfo: STATUS.needsInfo, uncertain: STATUS.uncertain, error: STATUS.failed,
  stopped: { text: "已停止", group: "skipped" }, pending: { text: "未开始", group: "skipped" }
};

function resultRow(item) {
  const destinations = loggedDestinations(item).filter(d => Object.hasOwn(RECEIPT_STATUS, d.outcome));
  // 早期「已推到」也包含只填好编辑页的情况。保留原说明，只标明确认过的入库结果。
  const status = item.status === "pushed" && !destinations.length ? "saved" : item.status;
  const state = run && item.pending === run.batchId ? STATUS.pending : STATUS[status] || { text: status, group: "skipped" };
  // 已入库和后续同步是两件事。旧记录里只有到达同步步骤或明确入库才能算作保存成功。
  const inLibrary = item.inLibrary === true || destinations.length > 0 ||
    ["saved", "pushed", "published", "synced", "waiting", "needsInfo", "uncertain", "sync-partial", "push-failed"].includes(item.status);
  const keys = new Set(inLibrary ? ["library"] : []);
  for (const { id, outcome } of destinations) if (outcome === "draft") keys.add(id);
  return { item, state, inLibrary, destinations, keys };
}

function destinationIcon(id, label, tag = "span") {
  const node = el(tag, "batch-place-icon");
  if (id === "library") {
    const folder = el("img", "batch-folder");
    folder.src = "home-art/collect.svg";
    folder.alt = "";
    node.append(folder);
  } else {
    node.innerHTML = platformIcon(id, 16);
    // 同一品牌的图文、长文使用相同的官方图标，用小角标区分入口。
    if (id === "wechat_photo" || id === "juejin_pin" || id === "xhs_article") {
      const kind = el("span", "batch-place-kind");
      kind.innerHTML = id === "xhs_article" ? ICON.article : ICON.photo;
      node.append(kind);
    }
  }
  if (label) {
    node.setAttribute("role", "img");
    node.setAttribute("aria-label", label);
    node.dataset.tip = label;
  }
  return node;
}

function statusTag(state) {
  return el("span", `tag is-${state.group}`, state.text);
}

// 回执的说明顺序与目标顺序可能不同。按已知平台匹配，避免把 A 的失败原因写到 B 旁边。
function receiptNotes(text, destinations) {
  const byName = new Map(destinations.map(({ id }) => [TARGET_NAMES[id], id]));
  const notes = new Map(), other = [];
  for (const part of text.split("；")) {
    if (!part) continue;
    const prefix = /^(.+?)(?=已填好，|需补|失败（|没登录|已停止|未开始|结果待核实|：)/.exec(part)?.[1];
    const ids = prefix?.split("、").map(name => byName.get(name));
    if (!ids || ids.some(id => !id)) {
      other.push(part);
      continue;
    }
    const note = part.slice(prefix.length).replace(/^：/, "").replace(/^(?:失败|需补信息)（(.+)）$/, "$1")
      .replace(/^(结果待核实，|已填好，)/, "").replace(/^(已停止|未开始|需补信息|结果待核实)$/, "");
    for (const id of ids) notes.set(id, note);
  }
  return { notes, extra: other.join("；") };
}

function renderDestinations({ item, state, destinations }) {
  const { notes, extra } = receiptNotes(receiptDetail(item.reason, destinations), destinations);
  const places = el("div", "batch-places");
  if (Number.isInteger(item.imageCount)) {
    places.append(el("span", "batch-detail-text", item.imageCount ? `采集 ${item.imageCount} 张图` : "采集无图"));
  }
  const groups = new Map();
  for (const { id, outcome } of destinations) {
    const note = notes.get(id) || "";
    const key = `${outcome}:${note}`;
    if (!groups.has(key)) groups.set(key, { outcome, note, ids: new Set() });
    groups.get(key).ids.add(id);
  }
  for (const { outcome, note, ids } of groups.values()) {
    const group = el("span", "batch-place-group");
    group.dataset.outcome = outcome;
    const icons = el("span", "batch-place-icons");
    const result = RECEIPT_STATUS[outcome];
    for (const id of ids) icons.append(destinationIcon(id, `${TARGET_NAMES[id]} · ${result.text}`));
    const label = statusTag(result);
    group.append(icons, label);
    if (note && (outcome === "waiting" || (outcome === "needsInfo" && note.startsWith("需补封面")))) label.textContent = note;
    else if (note) group.append(el("span", "batch-detail-text", note));
    places.append(group);
  }
  // 旧的混合回执只恢复确定的成功去向，仍要展示其余失败或待办状态。
  if (!groups.size || (!Array.isArray(item.destinations) && state.group !== "success")) places.append(statusTag(state));
  if (extra && extra !== "视频仅存入素材库") places.append(el("span", "batch-detail-text", extra));
  return places;
}

// 普通回执直接读完。只有实际超出可用宽度的行才提供查看全文的操作。
const receiptObserver = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(entries => {
  for (const { target } of entries) {
    if (target.scrollWidth > target.clientWidth) {
      target.setAttribute("role", "button");
      target.tabIndex = 0;
      target.dataset.tip = "查看完整结果";
    } else {
      target.removeAttribute("role");
      target.removeAttribute("tabindex");
      delete target.dataset.tip;
    }
  }
});

function showFullReceipt(event) {
  const line = event.target.closest('.batch-places[role="button"]');
  if (!line || (event.type === "keydown" && !["Enter", " "].includes(event.key))) return;
  event.preventDefault();
  const title = line.closest("li").querySelector(".batch-log-title").textContent;
  openModal({ title, body: renderDestinations(line.receipt), size: "s", buttons: [{ id: "ok", label: "关闭" }] });
}

// 记录数包括跳过、失败等结果，和顶部的入库进度分开。只按确切编号筛选，不用日期、条数或 pending 推断旧记录。
function filterRounds(log) {
  const ids = { all: "", current: run?.batchId || "", last: lastRunBatchId };
  if (roundFilter !== ids.current && roundFilter !== ids.last) roundFilter = "";
  els.range.hidden = !log.length;
  els.rounds.hidden = !ids.current && !ids.last;
  els.logTotal.hidden = !els.rounds.hidden;
  els.logTotal.textContent = `全部记录 ${log.length} 条`;
  const focused = document.activeElement;
  for (const button of els.rounds.children) {
    const id = ids[button.dataset.round];
    button.hidden = button.dataset.round !== "all" && !id;
    button.dataset.batchId = id;
    button.setAttribute("aria-pressed", String(!button.hidden && id === roundFilter));
    button.querySelector("span").textContent = id ? log.filter(item => item.batchId === id).length : log.length;
  }
  if (els.rounds.contains(focused) && focused.hidden) {
    els.rounds.querySelector('[aria-pressed="true"]').focus({ preventScroll: true });
  }
  return roundFilter ? log.filter(item => item.batchId === roundFilter) : log;
}

// 按轮次与状态的交集统计各去向。去向本身只约束下方的结果，不影响切换到其他去向。
function filterDestinations(rows) {
  const counts = new Map();
  for (const { keys } of rows) {
    for (const key of keys) counts.set(key, (counts.get(key) || 0) + 1);
  }
  // 当前交集为 0 时仍保留已选去向，用户可以单独再次点击它撤销条件。
  if (destinationFilter && !counts.has(destinationFilter)) counts.set(destinationFilter, 0);
  const bar = els.destinations;
  bar.hidden = !counts.size;
  const focus = bar.contains(document.activeElement) && document.activeElement.dataset.destination;
  const buttons = [];
  for (const [key, count] of counts) {
    const button = el("button", "batch-place-filter");
    button.type = "button";
    button.dataset.destination = key;
    button.setAttribute("aria-pressed", String(destinationFilter === key));
    const label = key === "library" ? "素材库" : `${TARGET_NAMES[key]}草稿`;
    button.setAttribute("aria-label", `${label}，${count} 条`);
    button.dataset.tip = destinationFilter === key ? `取消筛选 · ${label}` : `只看${label}`;
    button.append(destinationIcon(key), el("b", "", String(count)));
    buttons.push(button);
  }
  bar.replaceChildren(...buttons);
  if (focus) {
    const active = buttons.find(btn => btn.dataset.destination === focus) || els.filters.querySelector('[aria-pressed="true"]');
    active.focus({ preventScroll: true });
  }
  return destinationFilter ? rows.filter(row => row.keys.has(destinationFilter)) : rows;
}

function renderEmptyHint() {
  els.resetFilters.hidden = els.logEmpty.hidden || els.filters.hidden;
  if (els.logEmpty.hidden) return;
  const title = els.logEmpty.querySelector("p");
  const hint = els.logEmpty.querySelector("span");
  if (els.filters.hidden) {
    title.textContent = run ? "正在采集" : "还没有采集结果";
    if (run) hint.textContent = "每条素材处理完成后，结果会显示在这里。";
    else if (cfg.schedule.enabled && hasEnabledPlatforms(cfg)) {
      hint.textContent = `已设置每天 ${cfg.schedule.time} 自动采集，结果会显示在这里。`;
    } else hint.textContent = "开启要采集的平台，点击「开始采集」。";
    return;
  }
  if (roundFilter && !log.some(item => item.batchId === roundFilter)) {
    const current = roundFilter === run?.batchId;
    title.textContent = current ? "本次还没有记录" : "没有保留上次采集的记录";
    hint.textContent = current ? "每条素材处理完成后，结果会显示在这里。" : "可以切换到「全部记录」查看其他结果。";
  } else {
    title.textContent = "没有符合条件的结果";
    hint.textContent = "只显示同时符合所选条件的记录。";
  }
  els.resetFilters.querySelector('[data-reset-filter="destination"]').hidden = !destinationFilter;
  els.resetFilters.querySelector('[data-reset-filter="status"]').hidden = filter === "all";
  els.resetFilters.querySelector('[data-reset-filter="round"]').hidden = !roundFilter;
}

// 缩略图只读本地素材。旧日志没有素材编号，同平台按作品编号匹配，兼容链接参数变化。
const previews = new Map();
let previewKeys = new Set();
let legacyIndex;
let logRevision = 0;
let log = [];

function postKey(item) {
  return `${item.platform}:${FEEDS[item.platform]?.idOf?.(item.url) || item.url}`;
}

async function loadPreview(item) {
  let record;
  if (item.recordId) record = await getDoc(recordKey(item.recordId));
  if (!record && item.url) {
    legacyIndex ??= readCollectIndex().then((list) => {
      const matching = new Map();
      for (const row of list) {
        const key = postKey(row);
        if (previewKeys.has(key) && !matching.has(key)) matching.set(key, row);
      }
      return matching;
    });
    record = (await legacyIndex).get(postKey(item));
  }
  if (!record) {
    // 跳过的视频 / 帖子还没入库：列表扫描时记下的缩略图地址也能在结果里当封面预览。
    let remote = "";
    try {
      const u = new URL(String(item.cover || ""));
      if (u.protocol === "https:") remote = u.href;
    } catch { /* 没有可用的远程封面 */ }
    return remote ? { id: "", src: remote, video: item.video === true, remote: true } : null;
  }
  const video = record.videoCount > 0 || record.kind === "video";
  let src = record.cover;
  if (!src && video) {
    // 旧版的视频封面只存在视频附件上，读取时不播放视频。
    const videos = await getDoc(videosKey(record.id));
    src = videos?.find((v) => v.poster)?.poster;
  }
  if (!/^data:image\/(?:jpeg|png|webp|gif|avif);base64,/i.test(src)) src = "";
  return { id: record.id, src, video };
}

function linkMaterial(row, id) {
  if (!id) return;
  const link = row.querySelector(".batch-in-library");
  if (!link.hasAttribute("href")) {
    link.classList.add("batch-material");
    link.removeAttribute("role");
    link.setAttribute("aria-label", `在素材库查看${row.querySelector(".batch-log-title").textContent}`);
    link.dataset.tip = "在素材库查看";
    link.target = "_blank";
    link.rel = "noopener";
    link.addEventListener("click", (event) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      openAppPage("collect.html", { query: { id: link.dataset.id } });
    });
  }
  link.dataset.id = id;
  link.href = `collect.html?id=${encodeURIComponent(id)}`;
}

function showPreview(node) {
  const item = node.item;
  const key = item.recordId || postKey(item);
  if (!previews.has(key)) previews.set(key, loadPreview(item).catch(() => null));
  previews.get(key).then((preview) => {
    if (!node.isConnected || !preview) return;
    // 旧日志和同链接重采共用封面匹配出的编号，无图素材也能定位。
    if (preview.id !== item.recordId) linkMaterial(node.parentElement, preview.id);
    if (!preview.src) return;
    const img = el("img");
    img.alt = preview.video ? "视频封面" : "首图";
    img.decoding = "async";
    if (preview.remote) img.referrerPolicy = "no-referrer";
    img.onerror = () => {
      img.remove();
      node.classList.remove("has-cover", "is-video");
    };
    img.src = preview.src;
    node.prepend(img);
    node.classList.add("has-cover");
    node.classList.toggle("is-video", preview.video);
  });
}

// 长列表只读取接近可视范围的封面。筛选与新增结果时复用已读的小图。
const previewObserver = typeof IntersectionObserver === "undefined" ? null : new IntersectionObserver((entries) => {
  for (const { target, isIntersecting } of entries) {
    if (!isIntersecting) continue;
    previewObserver.unobserve(target);
    showPreview(target);
  }
}, { rootMargin: "180px" });

// 只在记录变化时读取存储。采集中快照已被本次进度覆盖，保留启动前读到的上一轮编号。
async function reloadLog() {
  const revision = ++logRevision;
  const [records, lastId] = await Promise.all([loadLog(), run ? lastRunBatchId : loadLastBatchId()]);
  if (revision !== logRevision) return;
  log = records;
  lastRunBatchId = lastId;
  previewKeys = new Set(log.flatMap((it) => it.recordId ? [it.recordId, postKey(it)] : [postKey(it)]));
  for (const key of previews.keys()) if (!previewKeys.has(key)) previews.delete(key);
  if (!log.length) {
    legacyIndex = null;
    filter = "all";
    destinationFilter = "";
    roundFilter = "";
  }
  renderLog();
}

function renderLog() {
  previewObserver?.disconnect();
  receiptObserver?.disconnect();
  els.filters.hidden = els.logClear.hidden = !log.length;
  for (const btn of els.filters.children) btn.setAttribute("aria-pressed", String(btn.dataset.filter === filter));
  const roundLog = filterRounds(log);
  const items = filterDestinations(roundLog.map(resultRow).filter(({ item, state }) =>
    filter === "all" || state.group === filter || (filter === "attention" && item.attention)));
  els.log.hidden = !items.length;
  els.logEmpty.hidden = !!items.length;
  renderEmptyHint();
  const list = document.createDocumentFragment();
  for (const row of items) {
    const { item: it, inLibrary } = row;
    const li = el("li");
    const platform = Object.hasOwn(FEEDS, it.platform) ? FEEDS[it.platform] : null;
    const thumb = el("span", "batch-thumb");
    const badge = el("span", "batch-badge");
    badge.innerHTML = platform ? platformIcon(it.platform, 24) : ICON.collect;
    badge.setAttribute("role", "img");
    badge.dataset.tip = platform ? `来自${platform.label}` : "批量采集";
    badge.setAttribute("aria-label", badge.dataset.tip);
    thumb.appendChild(badge);
    if ((it.recordId || it.url) && (inLibrary || it.cover)) {
      thumb.item = it;
      if (previewObserver && !previews.has(it.recordId || postKey(it))) previewObserver.observe(thumb);
      else showPreview(thumb);
    }
    const main = el("div", "batch-log-main");
    const link = /^https:\/\//.test(it.url || "");
    const title = el(link ? "a" : "span", "batch-log-title", titleOr(it.title, "collect"));
    if (link) {
      title.href = it.url;
      title.target = "_blank";
      title.rel = "noopener";
    }
    const places = renderDestinations(row);
    places.receipt = row;
    receiptObserver?.observe(places);
    main.append(title, places);
    li.append(thumb, main, el("time", "batch-note", formatWhen(it.at, { time: "always" })));
    if (inLibrary) {
      const folder = destinationIcon("library", "已存入素材库", "a");
      folder.classList.add("batch-in-library");
      li.append(folder);
      linkMaterial(li, it.recordId);
    }
    list.appendChild(li);
  }
  els.log.replaceChildren(list);
}

/* ---------------- 平台设置 ---------------- */

const SOURCE_NOTES = {
  xhs: "采集使用小红书网页版的登录状态。若创作服务平台已登录，仍请确认网页版首页可以正常浏览。",
  instagram: "请先在当前浏览器登录 Instagram。支持图文、轮播和 Reels。首页或搜索暂时没有新帖时，会在原标签页等待、翻页和刷新，未采满会保留进度。",
  facebook: "从首页动态或帖子搜索结果中采集。请先在当前浏览器登录 Facebook。",
  pinterest: "从首页推荐或搜索结果中采集 Pin。请先在当前浏览器登录 Pinterest。",
  threads: "从首页或搜索结果中采集串文。未登录时，只能读取公开可见的内容。",
  douyin: "首页推荐来自抖音精选。按关键词搜索视频前，请先在当前浏览器登录抖音。",
  kuaishou: "首页推荐来自快手发现。未登录时，搜索结果可能只显示部分作品。"
};

// 一张设置表只保留一个菜单。将它放在当前卡片内，滚动时始终跟随卡片。
function syncModeMenu(menu) {
  const choices = [...menu.querySelectorAll('[role="menuitemradio"]')];
  for (const option of choices) {
    const check = el("span", "menu-check");
    check.innerHTML = ICON.check;
    option.append(check);
  }
  let current, detachKeys;
  function outside(event) {
    if (!menu.contains(event.target) && !current.trigger.contains(event.target)) close();
  }
  function close() {
    if (!current) return;
    current.trigger.setAttribute("aria-expanded", "false");
    current = null;
    menu.hidden = true;
    detachKeys?.();
    document.removeEventListener("pointerdown", outside, true);
    document.removeEventListener("focusin", outside, true);
  }
  function open(control) {
    const repeated = current === control;
    close();
    const { card, trigger, t } = control;
    if (repeated || trigger.hidden || trigger.disabled) return;
    current = control;
    for (const option of choices) {
      option.setAttribute("aria-checked", String(option.value === trigger.value));
      option.disabled = option.value === "publish" && !autoPublishOn(publishMap, t.id);
    }
    card.append(menu);
    menu.setAttribute("aria-labelledby", trigger.id);
    trigger.setAttribute("aria-expanded", "true");
    menu.hidden = false;
    const bounds = card.closest(".modal-body").getBoundingClientRect();
    const rect = card.getBoundingClientRect();
    const below = bounds.bottom - rect.bottom;
    menu.classList.toggle("is-up", below < menu.offsetHeight + 8 && rect.top - bounds.top > below);
    detachKeys = attachMenuKeys(menu, { onClose: close, returnFocus: trigger });
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
  }
  menu.addEventListener("click", (event) => {
    const choice = event.target.closest("button");
    if (!current || !choice || choice.disabled) return;
    const { trigger, setDirect } = current;
    close();
    trigger.focus({ preventScroll: true });
    setDirect(choice.value === "publish");
  });
  return { open, close };
}

function openOptions(id) {
  const c = cfg.platforms[id];
  const form = $("batch-options").content.firstElementChild.cloneNode(true);
  const field = (name) => form.querySelector("#" + name);
  const keywords = field("f-keywords");
  const aiFilter = field("f-ai-filter");
  const aiKeywords = field("f-ai-keywords");
  const aiSetup = field("f-ai-setup");
  const push = field("f-push");
  const secSource = field("sec-source");
  const secAi = field("sec-ai");
  const secSync = field("sec-sync");
  const minLikesInput = field("f-min-likes");
  const minLikesError = field("f-min-likes-error");
  field("source-note").textContent = SOURCE_NOTES[id] || "";
  field("source-note").hidden = !SOURCE_NOTES[id];
  keywords.value = c.keywords.join("\n");
  aiKeywords.value = c.aiKeywords.join("、");
  const exclude = field("f-block");
  exclude.value = c.aiExclude.join("、");
  field("f-legacy-block").hidden = !c.blockWords.length;
  field("f-legacy-words").value = c.blockWords.join("\n");
  field("f-skip-ads").checked = c.skipAds;
  field("f-skip-collected").checked = c.skipCollected;
  minLikesInput.value = String(c.minLikes);
  field("f-media").value = c.media;
  form.addEventListener("submit", (e) => e.preventDefault());

  function aiConfigReady() {
    const config = loadAIConfig();
    return isAIConfigured(config) && !validateAIConfig(config);
  }

  function refreshSummaries() {
    const rule = cfg.platforms[id];
    const sourceParts = [
      keywords.hidden
        ? "首页推荐"
        : rule.keywords.length
          ? `关键词 ${rule.keywords.length} 个`
          : "按关键词搜索"
    ];
    if (rule.media === "image") sourceParts.push("只要图文");
    else if (rule.media === "video") sourceParts.push("只要视频");
    if (rule.minLikes > 0) sourceParts.push(`≥ ${rule.minLikes} 赞`);
    field("sum-source").textContent = sourceParts.join(" · ");

    const ready = aiConfigReady();
    const aiParts = [];
    if (rule.aiExclude.length) aiParts.push(`已设 ${rule.aiExclude.length} 项排除`);
    if (keywords.hidden && rule.aiKeywords.length) aiParts.push(`${rule.aiKeywords.length} 个关键词`);
    field("sum-ai").textContent = !aiParts.length
      ? (ready ? "未开启" : "未开启 · 需先配置 AI")
      : `${ready ? "" : "需配置 AI · "}${aiParts.join(" · ")}`;

    if (rule.after !== "push") {
      field("sum-sync").textContent = "未开启（只存素材库）";
    } else {
      const targetParts = [];
      if (rule.pushPhoto.length) targetParts.push(`${rule.pushPhoto.length} 个图文`);
      if (rule.pushArticle.length) targetParts.push(`${rule.pushArticle.length} 个长文`);
      const base = targetParts.length ? `同步到 ${targetParts.join("、")}平台` : "已开启 · 未选目标";
      const hasDirect =
        rule.publishPhoto.some((t) => rule.pushPhoto.includes(t) && autoPublishOn(publishMap, t)) ||
        rule.publishArticle.some((t) => rule.pushArticle.includes(t) && autoPublishOn(publishMap, t));
      field("sum-sync").textContent = hasDirect ? `${base} · 含直接发布` : base;
    }
  }

  function segment(name, selected, toggle) {
    const buttons = form.querySelectorAll(`button[name="${name}"]`);
    const select = (value) => {
      for (const btn of buttons) btn.setAttribute("aria-pressed", String(btn.value === value));
    };
    select(selected);
    for (const btn of buttons) btn.addEventListener("click", () => {
      select(btn.value);
      toggle(btn.value);
    });
  }
  keywords.hidden = !c.keywords.length;
  aiFilter.hidden = !keywords.hidden;
  segment("source", keywords.hidden ? "home" : "search", (value) => {
    keywords.hidden = value === "home";
    aiFilter.hidden = !keywords.hidden;
    if (keywords.hidden) {
      keywords.value = "";
      update(id, { keywords: [] });
    } else keywords.focus();
    refreshSummaries();
  });
  function refreshAI(event) {
    if (event?.key && event.key !== AI_CONFIG_KEY) return;
    const ready = aiConfigReady();
    aiSetup.hidden = ready;
    aiKeywords.disabled = !ready && !aiKeywords.value.trim();
    exclude.disabled = !ready && !exclude.value.trim();
    const hasAiRules = !!(exclude.value.trim() || (keywords.hidden && aiKeywords.value.trim()));
    if (!ready && hasAiRules) {
      secAi.open = true;
      if (event) field("f-ai-settings").focus();
    }
    refreshSummaries();
  }
  field("f-ai-settings").onclick = () => openAppPage("settings.html", { hash: "ai" });
  aiKeywords.onchange = () => {
    update(id, { aiKeywords: aiKeywords.value });
    refreshAI();
  };
  refreshAI();
  window.addEventListener("storage", refreshAI);
  push.hidden = c.after !== "push";
  segment("after", c.after, (after) => {
    push.hidden = after !== "push";
    if (after === "push") secSync.open = true;
    update(id, { after });
    refreshSummaries();
  });
  segment("syncWhen", c.syncWhen, (syncWhen) => {
    update(id, { syncWhen });
    refreshSummaries();
  });
  field("f-publish-settings").onclick = () => openAppPage("settings.html", { hash: "publish" });

  // 每个目标单独选同步方式。即使平台已允许自动发布，这里新勾选的目标仍然默认存草稿。
  const menu = syncModeMenu(field("f-sync-menu"));
  const controls = [];
  for (const [key, publishKey, type, box, targets] of [
    ["pushPhoto", "publishPhoto", "图文", field("f-push-photo"), PHOTO_TARGET_LIST],
    ["pushArticle", "publishArticle", "长文", field("f-push-article"), ARTICLE_TARGET_LIST]
  ]) {
    for (const t of targets) {
      const card = el("div", "batch-target");
      const label = el("label");
      const cb = el("input");
      cb.type = "checkbox";
      cb.value = t.id;
      label.innerHTML = platformIcon(t.id, 22);
      label.append(el("span", "batch-target-name", t.name), cb);
      const trigger = el("button", "batch-sync-mode");
      trigger.type = "button";
      trigger.id = `sync-${key}-${t.id}`;
      const targetName = t.name.endsWith(type) ? t.name : t.name + type;
      trigger.setAttribute("aria-label", `${targetName}同步方式`);
      trigger.disabled = !isAutoPublishPlatform(t.id);
      if (!trigger.disabled) {
        trigger.setAttribute("aria-haspopup", "menu");
        trigger.setAttribute("aria-controls", "f-sync-menu");
        trigger.setAttribute("aria-expanded", "false");
      }
      card.append(label, trigger);
      box.appendChild(card);
      const setDirect = async (direct) => {
        if (!cb.checked || direct === cfg.platforms[id][publishKey].includes(t.id)) return;
        if (direct) {
          if (!autoPublishOn(publishMap, t.id) || !await confirmDialog({
            title: `直接发布到${t.name}？`,
            text: `从${FEEDS[id].label}采集的${type}会通过当前登录账号公开发布，手动和定时采集都会生效。请确认已取得发布授权。`,
            confirmLabel: "开启直接发布"
          })) return;
          if (!form.isConnected || !cb.checked || !autoPublishOn(publishMap, t.id)) return;
        }
        const selected = cfg.platforms[id][publishKey].filter((target) => target !== t.id);
        if (direct) selected.push(t.id);
        update(id, { [publishKey]: selected });
      };
      const control = { card, cb, trigger, key, publishKey, type, t, setDirect };
      controls.push(control);
      trigger.onclick = () => menu.open(control);
      trigger.onkeydown = (event) => {
        if (!["ArrowDown", "ArrowUp"].includes(event.key) || event.defaultPrevented) return;
        event.preventDefault();
        menu.open(control);
      };
    }
    box.addEventListener("change", (e) => {
      if (e.target.matches("input")) {
        update(id, { [key]: [...box.querySelectorAll("input:checked")].map((x) => x.value) });
        refreshSummaries();
      }
    });
  }
  refreshTargets = () => {
    menu.close();
    const rule = cfg.platforms[id];
    field("sync-photo-count").textContent = `已选 ${rule.pushPhoto.length} / ${PHOTO_TARGET_LIST.length}`;
    field("sync-article-count").textContent = `已选 ${rule.pushArticle.length} / ${ARTICLE_TARGET_LIST.length}`;
    field("sync-when-note").textContent = rule.syncWhen === "end"
      ? "所有平台采集结束或采集异常中断后，按入库顺序同步。手动停止会取消剩余同步。"
      : "每条入库后立即同步。后台标签组暂不可用时，未开始的同步会留到本轮结束时处理。";
    const direct = [];
    for (const { card, cb, trigger, key, publishKey, type, t } of controls) {
      cb.checked = rule[key].includes(t.id);
      trigger.hidden = !cb.checked;
      const active = rule[publishKey].includes(t.id);
      const enabled = active && autoPublishOn(publishMap, t.id);
      trigger.value = active ? "publish" : "draft";
      trigger.textContent = enabled ? "直接发布" : active ? "发布已暂停" : "存草稿";
      trigger.setAttribute("aria-description", trigger.textContent);
      card.classList.toggle("is-public", enabled);
      if (enabled) direct.push(`${t.name}（${type}）`);
    }
    const warning = field("f-publish-warning");
    warning.hidden = !direct.length;
    warning.textContent = `手动和定时采集都会直接发布到${direct.join("、")}，内容可能立即公开。`;
    if (direct.length && rule.after === "push") secSync.open = true;
    refreshSummaries();
  };
  refreshTargets();
  keywords.onchange = () => {
    update(id, { keywords: keywords.value });
    refreshSummaries();
  };
  exclude.onchange = () => {
    update(id, { aiExclude: exclude.value });
    refreshAI();
  };
  field("f-legacy-words").onchange = (e) => update(id, { blockWords: e.target.value });
  field("f-skip-ads").onchange = (e) => update(id, { skipAds: e.target.checked });
  field("f-skip-collected").onchange = (e) => update(id, { skipCollected: e.target.checked });
  minLikesInput.onchange = (e) => {
    const raw = String(e.target.value ?? "").trim();
    if (raw !== "" && !/^\d+$/.test(raw)) {
      minLikesInput.setAttribute("aria-invalid", "true");
      minLikesError.textContent = "最少点赞数需为不小于 0 的整数";
      minLikesError.hidden = false;
      secSource.open = true;
      minLikesInput.focus();
      return;
    }
    minLikesInput.removeAttribute("aria-invalid");
    minLikesError.textContent = "";
    minLikesError.hidden = true;
    update(id, { minLikes: Math.max(0, Math.floor(Number(raw || 0))) });
    refreshSummaries();
  };
  field("f-media").onchange = (e) => {
    update(id, { media: e.target.value });
    refreshSummaries();
  };
  const hasPublishWarning = c.after === "push" && !field("f-publish-warning").hidden;
  const hasMissingAi = !aiSetup.hidden && !!(c.aiExclude.length || (keywords.hidden && c.aiKeywords.length));
  const initialFocus = hasPublishWarning
    ? field("f-publish-settings")
    : hasMissingAi
      ? field("f-ai-settings")
      : undefined;
  openModal({
    title: `${FEEDS[id].label} 采集设置`,
    size: "m",
    className: "batch-options",
    initialFocus,
    onClose: () => {
      menu.close();
      window.removeEventListener("storage", refreshAI);
      refreshTargets = null;
    },
    body: form,
    footNote: run ? "修改自动保存，下次采集时生效" : "修改自动保存",
    buttons: [{ id: "done", label: "完成", kind: "primary" }]
  });
}

/* ---------------- 开始 / 停止 ---------------- */

// 本轮异常独立于结果筛选和滚动位置。切到后续平台后仍能看到跳过原因。
function showIssue(id, reason, kind) {
  const platform = FEEDS[id];
  if (!platform) return;
  const row = el("div");
  const ai = kind === "ai";
  const link = el("a", "", ai ? "AI 配置" : "打开平台");
  link.href = ai ? "settings.html#ai" : platform.homeUrl();
  link.target = "_blank";
  link.rel = "noreferrer";
  row.append(el("strong", "", `${platform.label} 已跳过`), el("span", "", reason), link);
  els.issues.append(row);
}

function setRunning(on) {
  els.state.textContent = on ? "运行中" : "未运行";
  els.state.classList.toggle("is-live", on);
  els.startLabel.textContent = on ? "停止采集" : "开始采集";
  delete els.start.dataset.tip;
  els.start.classList.toggle("danger", on);
  els.start.classList.toggle("primary", !on);
  els.start.disabled = false;
  els.quiet.disabled = on;
  els.quiet.parentElement.classList.toggle("is-disabled", on);
  els.progress.firstElementChild.classList.toggle("is-live", on);
  els.live.classList.toggle("is-live", on);
  els.activity.hidden = !on;
  if (!on) els.activity.textContent = "";
  for (const row of els.rows.children) setRowControls(row, cfg.platforms[row.dataset.id].enabled, on);
}

function liveText(state) {
  const prefix = state?.scheduled ? "定时采集 · " : "";
  return prefix + (state?.status || "");
}

function renderLiveIssues(state) {
  els.issues.replaceChildren();
  for (const issue of state?.issues || []) showIssue(issue.id, issue.reason, issue.kind);
}

function applyLiveState(state) {
  live = state || null;
  if (!state) return;
  const text = liveText(state);
  renderLiveIssues(state);
  if (state.running) {
    const attached = run && run.batchId === state.batchId;
    if (!attached) {
      run = { batchId: state.batchId, config: state.config || cfg, progress: state.progress || null };
    } else if (state.config) {
      run.config = state.config;
    }
    setRunning(true);
    els.state.textContent = state.phase === "sync" ? "同步中" : "运行中";
    els.startLabel.textContent = state.phase === "sync" ? "停止同步" : "停止采集";
    setActivePlatform(state.platform || null);
    els.live.classList.remove("is-hint");
    els.live.textContent = text;
    els.activity.textContent = text;
    if (!attached) renderSummary();
    return;
  }
  const hadRun = !!run;
  if (run) {
    run = null;
    setActivePlatform(null);
    setRunning(false);
  }
  els.live.classList.toggle("is-hint", !text);
  els.live.textContent = text;
  els.activity.textContent = "";
  renderSummary().then(() => { if (!run && text) els.live.textContent = text; });
  if (hadRun || state.endedAt) reloadLog();
}

async function startOrStop() {
  if (starting) return;
  if (run) {
    els.start.disabled = true;
    els.startLabel.textContent = "正在停止…";
    els.live.textContent = "正在停下…";
    els.activity.textContent = "正在停下…";
    try {
      const res = await chrome.runtime.sendMessage({ type: "inkstream:batch-stop" });
      if (!res?.ok) {
        els.start.disabled = false;
        renderSummary();
        els.live.textContent = res?.error || "后台采集没有响应";
      }
    } catch (e) {
      els.start.disabled = false;
      renderSummary();
      els.live.textContent = String((e && e.message) || e);
    }
    return;
  }
  startBatch(cfg);
}

async function startBatch(config, scheduled = false) {
  if (run || starting) return;
  starting = true;
  // 同一时间只允许一个后台采集任务；由后台运行器统一加锁，两个页面同时点也只会启动一次。
  els.issues.replaceChildren();
  setRunning(true);
  els.live.classList.remove("is-hint");
  els.live.textContent = (scheduled ? "定时采集 · " : "") + "准备采集…";
  els.activity.textContent = (scheduled ? "定时采集 · " : "") + "准备采集…";
  els.start.disabled = true;
  els.startLabel.textContent = "正在开始…";
  if (!scheduled) {
    filter = "all";
    destinationFilter = "";
    roundFilter = "";
    $("task-results").scrollTop = els.log.scrollTop = 0;
    showView("task-results");
  }
  let res;
  try {
    const tab = await chrome.tabs.getCurrent?.();
    res = await chrome.runtime.sendMessage({
      type: "inkstream:batch-start",
      config: normalizeConfig(config),
      scheduled,
      windowId: tab?.windowId
    });
  } catch (e) {
    res = { ok: false, error: String((e && e.message) || e) };
  }
  starting = false;
  if (!res?.ok) {
    const got = await chrome.storage.local.get(LIVE_KEY).catch(() => ({}));
    if (res?.running && got?.[LIVE_KEY]?.running) {
      applyLiveState(got[LIVE_KEY]);
      return;
    }
    setRunning(false);
    renderSummary();
    els.live.textContent = res?.running ? "已有采集任务在运行，请先等它结束或停止它" : (res?.error || "后台采集没有启动");
    els.activity.textContent = "";
    return;
  }
  const got = await chrome.storage.local.get(LIVE_KEY).catch(() => ({}));
  const state = got?.[LIVE_KEY];
  if (state && (!res.batchId || state.batchId === res.batchId)) applyLiveState(state);
  else {
    applyLiveState({
      batchId: res.batchId || "", running: true, phase: "collect", platform: "",
      status: "准备采集…", issues: [], scheduled, config: normalizeConfig(config), startedAt: Date.now()
    });
  }
}

/* ---------------- 启动 ---------------- */

async function init() {
  mountIcons();
  $("btn-library").insertAdjacentHTML("afterbegin", ICON.collect);
  $("btn-library").addEventListener("click", () => openAppPage("collect.html"));
  $("btn-settings").addEventListener("click", () => openAppPage("settings.html", { hash: "accounts" }));
  els.logClear.innerHTML = ICON.cleanup;
  [cfg, publishMap] = await Promise.all([loadConfig(), loadAutoPublishMap()]);
  initRows();
  await Promise.all([renderSummary(), reloadLog()]);
  // 留在后台的页面跨天后刷新累计统计，本轮的条数继续由运行器维护。
  window.addEventListener("focus", () => {
    if (displayedDay !== today()) {
      renderSummary(true);
      reloadLog();
    }
  });
  els.schedule.addEventListener("change", () => {
    updateConfig({ schedule: { ...cfg.schedule, enabled: els.schedule.checked } });
  });
  els.time.addEventListener("change", () => {
    if (!els.time.validity.valid) {
      els.time.value = cfg.schedule.time;
      return;
    }
    updateConfig({ schedule: { ...cfg.schedule, time: els.time.value } });
  });
  els.quiet.addEventListener("change", () => updateConfig({ quiet: els.quiet.checked }));
  els.start.addEventListener("click", startOrStop);
  els.log.addEventListener("click", showFullReceipt);
  els.log.addEventListener("keydown", showFullReceipt);
  els.rounds.addEventListener("click", (e) => {
    const next = e.target.closest("[data-round]");
    if (!next) return;
    roundFilter = next.dataset.batchId;
    els.log.scrollTop = 0;
    renderLog();
  });
  els.filters.addEventListener("click", (e) => {
    const next = e.target.closest("[data-filter]");
    if (!next) return;
    filter = next.dataset.filter;
    els.log.scrollTop = 0;
    renderLog();
  });
  els.destinations.addEventListener("click", e => {
    const button = e.target.closest("button[data-destination]");
    if (!button) return;
    const key = button.dataset.destination;
    destinationFilter = destinationFilter === key ? "" : key;
    els.log.scrollTop = 0;
    renderLog();
  });
  els.resetFilters.addEventListener("click", (e) => {
    const next = e.target.closest("[data-reset-filter]");
    if (!next) return;
    const key = next.dataset.resetFilter;
    const destination = destinationFilter;
    if (key === "destination") destinationFilter = "";
    if (key === "status") filter = "all";
    if (key === "round") roundFilter = "";
    els.log.scrollTop = 0;
    renderLog();
    const control = key === "round" ? els.rounds.querySelector('[data-round="all"]')
      : key === "destination" ? els.destinations.querySelector(`[data-destination="${destination}"]`) : null;
    (control || els.filters.querySelector('[aria-pressed="true"]')).focus();
  });
  els.logClear.addEventListener("click", async () => {
    if (await confirmDialog({
      title: "清空全部采集结果？",
      text: "只清空结果列表。素材库中的内容、单次进度和今日累计都会保留。",
      confirmLabel: "清空"
    })) {
      await clearLog();
      els.issues.replaceChildren();
      reloadLog();
    }
  });
  // 运行中以存储变更为准，跳过已采过的帖子只更新数量，不重复重绘整个结果列表。
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes[AUTO_PUBLISH_KEY]) {
      publishMap = changes[AUTO_PUBLISH_KEY].newValue || {};
      refreshTargets?.();
      renderSummary();
    }
    if (changes[CONFIG_KEY]) reloadConfig();
    if (changes[LIVE_KEY]) applyLiveState(changes[LIVE_KEY].newValue);
    const day = changes[DAY_KEY];
    if (day) {
      if (run && day.newValue?.lastRun?.batchId === run.batchId) run.progress = day.newValue.lastRun;
      renderSummary();
    }
    if (changes[LOG_KEY] || (!run && day?.newValue?.lastRun?.batchId !== day?.oldValue?.lastRun?.batchId)) reloadLog();
  });
  const savedLive = (await chrome.storage.local.get(LIVE_KEY).catch(() => ({})))?.[LIVE_KEY];
  if (savedLive) applyLiveState(savedLive);
}

init();

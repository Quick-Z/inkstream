/** 墨川 — 批量采集页（开发者版）。运行逻辑和持久化在 batch-run.js。 */
import { FEEDS } from "../shared/feed-scan.js";
import { AUTO_PUBLISH_KEY, autoPublishOn, isAutoPublishPlatform, loadAutoPublishMap } from "../shared/auto-publish.js";
import { getDoc, recordKey, videosKey, readCollectIndex } from "../shared/collect-db.js";
import { platformIcon } from "../shared/brand-icons.js";
import { formatWhen, titleOr } from "../shared/text.js";
import { ICON, mountIcons } from "./icons.js";
import { openAppPage } from "./nav.js";
import { bindViews } from "./task-views.js";
import { openModal } from "./push-dialog.js";
import { attachMenuKeys } from "./menu-keys.js";
import { confirmDialog, toast } from "./delete-undo.js";
import {
  BATCH_PLATFORMS,
  ARTICLE_TARGET_LIST,
  PHOTO_TARGET_LIST,
  TARGET_NAMES,
  CONFIG_KEY,
  DAY_KEY,
  TRIGGER_KEY,
  LOG_KEY,
  defaultPlatformConfig,
  loadConfig,
  normalizeConfig,
  saveConfig,
  today,
  loadDay,
  hasRemaining,
  loadLog,
  clearLog,
  startRun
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
  issues: $("batch-issues"),
  rows: $("batch-rows"),
  warn: $("batch-warn"),
  filters: $("batch-filters"),
  log: $("batch-log"),
  logEmpty: $("batch-log-empty"),
  logClear: $("batch-log-clear")
};

const idleHint = els.live.textContent;
let cfg;
let publishMap = {};
let refreshTargets;
let configRevision = 0;
let displayedDay;
let run = null;
let releaseLock = null;
let filter = "all";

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
    row.querySelector('[role="progressbar"]').setAttribute("aria-label", `${label}今日采集进度`);
    const input = row.querySelector(".batch-daily input");
    input.setAttribute("aria-label", `${label}每天采几条`);
    input.addEventListener("change", () => {
      const daily = Math.floor(Number(input.value));
      input.value = String(Number.isFinite(daily) && daily >= 0 ? daily : defaultPlatformConfig().daily);
      update(id, { daily: Number(input.value) });
    });
    const toggle = row.querySelector('[role="switch"]');
    toggle.setAttribute("aria-label", `${label}自动采集`);
    toggle.addEventListener("change", () => {
      const patch = { enabled: toggle.checked };
      if (toggle.checked && !cfg.platforms[id].daily) patch.daily = defaultPlatformConfig().daily;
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
  row.querySelector(".batch-daily input").disabled = running || !enabled;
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
  bar.setAttribute("aria-valuetext", `今日已采 ${count} 条，目标 ${target} 条`);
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
  if (els.time !== document.activeElement) els.time.value = cfg.schedule.time;
  // 其他标签页改动开关时，本轮仍按点击开始时的平台和额度显示。
  const { platforms, quiet } = run?.config ?? cfg;
  els.quiet.checked = quiet;
  els.quiet.disabled = !!run;
  const assist = (run?.config ?? cfg).instagramAssist && platforms.instagram.enabled && !platforms.instagram.keywords.length;
  els.modeNote.textContent = quiet
    ? "静音运行，浏览器冻结折叠页时可能展开标签组。" +
      (assist ? "Instagram 推荐不足时会短暂打开静音小窗，可在平台设置中关闭。" : "不另开窗口，请勿切换组内页面。")
    : "单独打开采集窗口。需要登录或验证时，窗口会切到前台。";
  let total = 0, done = 0, target = 0;
  for (const row of els.rows.children) {
    const id = row.dataset.id;
    const { enabled, daily, keywords, after, syncWhen, publishPhoto, publishArticle } = platforms[id];
    const count = day.counts[id] || 0;
    // 暂停或调低额度后，多采的条数只计入今日总数，不能抵掉其他平台的额度。
    total += count;
    if (enabled) {
      done += Math.min(daily, count);
      target += daily;
    }
    setRowControls(row, enabled, !!run);
    const input = row.querySelector(".batch-daily input");
    if (input !== document.activeElement) input.value = String(daily);
    row.classList.toggle("is-paused", !enabled);
    const progress = row.querySelector(".batch-platform-progress");
    progress.hidden = !enabled || (!run && !count);
    progress.classList.toggle("is-complete", enabled && count >= daily);
    progress.querySelector(".batch-amount").textContent = `${count} / ${daily}`;
    setProgress(progress.querySelector(".ink-bar"), count, daily);
    const source = keywords.length ? `关键词：${keywords.join("、")}` : "首页推荐";
    const desc = row.querySelector(".inline-plat-desc");
    desc.textContent = enabled ? source : count ? `已采 ${count} 条 · 已关闭` : "已关闭";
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
  els.warn.hidden = !enabled.some((rule) => rule.daily > 50);
  const complete = target > 0 && done === target;
  els.enabled.textContent = `已开启 ${enabled.length} / ${els.rows.childElementCount}`;
  const parts = [];
  if (total > done) parts.push(`今天共采 ${total} 条`);
  if (day.pushed) parts.push(`已推草稿 ${day.pushed} 条`);
  if (day.published) parts.push(`已发布 ${day.published} 条`);
  if (day.waiting) parts.push(`待处理 ${day.waiting} 条`);
  if (day.skipped) parts.push(`跳过 ${day.skipped} 条`);
  if (day.failed) parts.push(`失败 ${day.failed} 条`);
  if (day.pushFailed) parts.push(`同步未完成 ${day.pushFailed} 条`);
  els.stats.textContent = parts.join(" · ");
  els.stats.hidden = !parts.length;
  els.summary.replaceChildren(el("strong", "", String(done)), ` / ${target} 条`);
  $("batch-meta").textContent = `${enabled.length} 个平台 · 今日 ${done} / ${target} 条`;
  $("batch-result-count").textContent = `今日 ${done} / ${target} 条`;
  els.progress.hidden = !target;
  setProgress(els.progress, done, target);
  if (!run) {
    els.state.textContent = complete ? "已完成" : !target ? "待配置" : "未运行";
    els.hint.hidden = cfg.schedule.enabled && !!target;
    els.hint.textContent = target ? "采集时请保持本页打开，可以切换到其他标签页。" : "请先开启至少一个采集平台。";
    els.start.disabled = !target || complete;
    els.startLabel.textContent = complete ? "今日已完成" : "开始采集";
    els.start.classList.toggle("is-complete", complete);
    els.start.dataset.tip = complete ? "今天已采够，可以调高每天的条数" : !target ? "请先开启采集平台" : "开始采集";
    if (!target) els.live.textContent = els.hint.textContent;
    else if (configChanged) els.live.textContent = idleHint;
    renderEmptyHint();
  }
}

/* ---------------- 采集结果 ---------------- */

function renderEmptyHint() {
  if (els.logEmpty.hidden) return;
  const hint = els.logEmpty.querySelector("span");
  if (!els.filters.hidden) hint.textContent = "换个筛选条件试试。";
  else if (run) hint.textContent = "每条素材处理完成后，结果会显示在这里。";
  else if (cfg.schedule.enabled && Object.values(cfg.platforms).some((rule) => rule.enabled)) {
    hint.textContent = `已设置每天 ${cfg.schedule.time} 自动采集，结果会显示在这里。`;
  } else hint.textContent = "开启要采集的平台，点击「开始采集」。";
}

// 缩略图只读本地素材。旧日志没有素材编号，同平台按作品编号匹配，兼容链接参数变化。
const previews = new Map();
let previewKeys = new Set();
let legacyIndex;
let logRevision = 0;

function postKey(item) {
  return `${item.platform}:${FEEDS[item.platform]?.idOf(item.url) || item.url}`;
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
  if (!record) return null;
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
  let link = row.querySelector(".batch-material");
  if (!link) {
    link = el("a", "btn batch-material", "查看素材");
    link.target = "_blank";
    link.rel = "noopener";
    link.addEventListener("click", (event) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      openAppPage("collect.html", { query: { id: link.dataset.id } });
    });
    row.append(link);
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

async function renderLog() {
  const revision = ++logRevision;
  const log = await loadLog();
  if (revision !== logRevision) return;
  previewObserver?.disconnect();
  previewKeys = new Set(log.flatMap((it) => it.recordId ? [it.recordId, postKey(it)] : [postKey(it)]));
  for (const key of previews.keys()) if (!previewKeys.has(key)) previews.delete(key);
  if (!log.length) legacyIndex = null;
  if (!log.length) filter = "all";
  els.filters.hidden = els.logClear.hidden = !log.length;
  for (const btn of els.filters.children) btn.setAttribute("aria-pressed", String(btn.dataset.filter === filter));
  const resultOf = it => run && it.pending === run.batchId ? STATUS.pending : STATUS[it.status] || { text: it.status, group: "skipped" };
  const items = log.filter(it => filter === "all" || resultOf(it).group === filter || (filter === "attention" && it.attention));
  els.log.hidden = !items.length;
  els.logEmpty.hidden = !!items.length;
  els.logEmpty.querySelector("p").textContent = log.length ? "没有符合条件的结果" : run ? "正在采集" : "还没有采集结果";
  renderEmptyHint();
  const list = document.createDocumentFragment();
  for (const it of items) {
    const li = el("li");
    const platform = FEEDS[it.platform];
    const thumb = el("span", "batch-thumb");
    const badge = el("span", "batch-badge");
    badge.innerHTML = platform ? platformIcon(it.platform, 24) : ICON.collect;
    thumb.appendChild(badge);
    if ((it.recordId || it.url) && (["success", "attention"].includes(STATUS[it.status]?.group) || it.status === "push-failed" || it.status === "sync-partial")) {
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
    main.appendChild(title);
    const meta = el("span", "batch-note", `${platform?.label || "批量采集"} · `);
    meta.append(el("time", "", formatWhen(it.at, { time: "always" })));
    if (it.reason) meta.append(` · ${it.reason}`);
    main.appendChild(meta);
    const st = resultOf(it);
    li.append(thumb, main, el("span", `tag is-${st.group}`, st.text));
    if (thumb.item) linkMaterial(li, it.recordId);
    list.appendChild(li);
  }
  els.log.replaceChildren(list);
}

/* ---------------- 平台设置 ---------------- */

const SOURCE_NOTES = {
  xhs: "采集使用小红书网页版的登录状态。若创作服务平台已登录，仍请确认网页版首页可以正常浏览。",
  instagram: "请先在当前浏览器登录 Instagram。支持图文、轮播和 Reels，搜索结果按平台顺序采集。",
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
  const push = field("f-push");
  field("source-note").textContent = SOURCE_NOTES[id] || "";
  field("source-note").hidden = !SOURCE_NOTES[id];
  const assist = field("f-ig-assist");
  assist.checked = cfg.instagramAssist;
  assist.onchange = () => updateConfig({ instagramAssist: assist.checked });
  keywords.value = c.keywords.join("\n");
  field("f-block").value = c.blockWords.join("\n");
  field("f-skip-ads").checked = c.skipAds;
  field("f-skip-collected").checked = c.skipCollected;
  field("f-min-likes").value = String(c.minLikes);
  field("f-media").value = c.media;
  form.addEventListener("submit", (e) => e.preventDefault());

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
  field("instagram-assist").hidden = id !== "instagram" || !keywords.hidden;
  segment("source", keywords.hidden ? "home" : "search", (value) => {
    keywords.hidden = value === "home";
    field("instagram-assist").hidden = id !== "instagram" || !keywords.hidden;
    if (keywords.hidden) {
      keywords.value = "";
      update(id, { keywords: [] });
    } else keywords.focus();
  });
  push.hidden = c.after !== "push";
  segment("after", c.after, (after) => {
    push.hidden = after !== "push";
    update(id, { after });
  });
  segment("syncWhen", c.syncWhen, (syncWhen) => update(id, { syncWhen }));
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
      if (e.target.matches("input")) update(id, { [key]: [...box.querySelectorAll("input:checked")].map((x) => x.value) });
    });
  }
  refreshTargets = () => {
    menu.close();
    const rule = cfg.platforms[id];
    field("sync-photo-count").textContent = `已选 ${rule.pushPhoto.length} / ${PHOTO_TARGET_LIST.length}`;
    field("sync-article-count").textContent = `已选 ${rule.pushArticle.length} / ${ARTICLE_TARGET_LIST.length}`;
    field("sync-when-note").textContent = rule.syncWhen === "end"
      ? "所有平台采集结束后，按入库顺序逐篇同步。中途停止会取消尚未开始的同步。"
      : "每条入库后立即同步，完成后继续采集下一条。";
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
  };
  refreshTargets();
  keywords.onchange = () => update(id, { keywords: keywords.value });
  field("f-block").onchange = (e) => update(id, { blockWords: e.target.value });
  field("f-skip-ads").onchange = (e) => update(id, { skipAds: e.target.checked });
  field("f-skip-collected").onchange = (e) => update(id, { skipCollected: e.target.checked });
  field("f-min-likes").onchange = (e) => update(id, { minLikes: Math.max(0, Math.floor(Number(e.target.value))) });
  field("f-media").onchange = (e) => update(id, { media: e.target.value });
  openModal({
    title: `${FEEDS[id].label} 采集设置`,
    size: "m",
    className: "batch-options",
    onClose: () => { menu.close(); refreshTargets = null; },
    body: form,
    footNote: run ? "修改自动保存，下次采集时生效" : "修改自动保存",
    buttons: [{ id: "done", label: "完成", kind: "primary" }]
  });
}

/* ---------------- 开始 / 停止 ---------------- */

// 本轮异常独立于结果筛选和滚动位置。切到后续平台后仍能看到跳过原因。
function showIssue(id, reason) {
  const platform = FEEDS[id];
  const row = el("div");
  const link = el("a", "", "打开平台");
  link.href = platform.homeUrl();
  link.target = "_blank";
  link.rel = "noreferrer";
  row.append(el("strong", "", `${platform.label} 已跳过`), el("span", "", reason), link);
  els.issues.append(row);
}

function setRunning(on) {
  els.start.classList.remove("is-complete");
  els.state.textContent = on ? "运行中" : "未运行";
  els.state.classList.toggle("is-live", on);
  els.startLabel.textContent = on ? "停止采集" : "开始采集";
  els.start.dataset.tip = on ? "停止采集" : "开始采集";
  els.start.classList.toggle("danger", on);
  els.start.classList.toggle("primary", !on);
  els.start.disabled = false;
  els.quiet.disabled = on;
  els.quiet.parentElement.classList.toggle("is-disabled", on);
  els.progress.firstElementChild.classList.toggle("is-live", on);
  els.live.classList.toggle("is-live", on);
  for (const row of els.rows.children) setRowControls(row, cfg.platforms[row.dataset.id].enabled, on);
}

function startOrStop() {
  if (run) {
    els.start.disabled = true;
    els.startLabel.textContent = "正在停止…";
    els.live.textContent = "正在停下…";
    run.stop();
    return;
  }
  startBatch(cfg);
}

function startBatch(config, scheduled = false) {
  if (run) return;
  // 同一时间只许一个批量采集页在跑（开了两个标签页时另一个点不动）
  navigator.locks.request("inkstream-batch", { ifAvailable: true }, (lock) => {
    if (!lock) {
      if (!scheduled) showView("task-results");
      els.live.textContent = scheduled ? "其他页面正在采集，已跳过本次定时采集。" : "另一个批量采集页正在跑，先到那边停下";
      return undefined;
    }
    return new Promise((resolve) => {
      releaseLock = resolve;
      els.issues.replaceChildren();
      setRunning(true);
      if (!scheduled) {
        filter = "all";
        $("task-results").scrollTop = els.log.scrollTop = 0;
        showView("task-results");
      }
      const prefix = scheduled ? "定时采集 · " : "";
      els.live.textContent = prefix + "准备中…请保持本页打开。";
      const task = startRun({
        config,
        onPlatform: setActivePlatform,
        onIssue: showIssue,
        onStatus: (t) => (els.live.textContent = `${prefix}${t}（请保持本页打开）`),
        onEnd: (t) => {
          run = null;
          setActivePlatform(null);
          setRunning(false);
          els.live.textContent = prefix + t;
          renderSummary();
          renderLog();
          if (releaseLock) releaseLock();
          releaseLock = null;
        }
      });
      run = { config, ...task };
      renderSummary();
      renderLog();
    });
  });
}

// 已打开的控制页通过存储事件接单，新打开的页面在初始化后补读。两者可能同时发生。
let lastTrigger;
async function checkScheduledRun() {
  const { session } = chrome.storage;
  const trigger = (await session.get(TRIGGER_KEY))[TRIGGER_KEY];
  if (!trigger || (await chrome.tabs.getCurrent())?.id !== trigger.tabId || lastTrigger === trigger.sentAt) return;
  lastTrigger = trigger.sentAt;
  await session.remove(TRIGGER_KEY);
  const age = Date.now() - trigger.sentAt;
  if (run || age < 0 || age > 60000) return;
  const [config, day] = await Promise.all([loadConfig(), loadDay()]);
  if (!config.schedule.enabled || config.schedule.time !== trigger.time || !hasRemaining(config, day)) return;
  startBatch(config, true);
}

window.addEventListener("beforeunload", (e) => {
  if (!run) return;
  e.preventDefault();
  e.returnValue = "";
});
window.addEventListener("pagehide", () => {
  if (run?.config.quiet) run.close();
  else run?.stop();
});

/* ---------------- 启动 ---------------- */

async function init() {
  mountIcons();
  $("btn-library").insertAdjacentHTML("afterbegin", ICON.collect);
  $("btn-library").addEventListener("click", () => openAppPage("collect.html"));
  $("btn-settings").addEventListener("click", () => openAppPage("settings.html", { hash: "accounts" }));
  els.logClear.innerHTML = ICON.cleanup;
  [cfg, publishMap] = await Promise.all([loadConfig(), loadAutoPublishMap()]);
  initRows();
  await Promise.all([renderSummary(), renderLog()]);
  // 定时任务留下的页面可能隔天才会切回来，不能让昨天的「今日已完成」锁住手动按钮。
  window.addEventListener("focus", () => {
    if (displayedDay !== today()) {
      renderSummary(true);
      renderLog();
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
  els.filters.addEventListener("click", (e) => {
    const next = e.target.closest("[data-filter]");
    if (!next) return;
    filter = next.dataset.filter;
    els.log.scrollTop = 0;
    renderLog();
  });
  els.logClear.addEventListener("click", async () => {
    if (await confirmDialog({
      title: "清空全部采集结果？",
      text: "只清空结果列表。素材库中的内容和今天的采集进度都会保留。",
      confirmLabel: "清空"
    })) {
      await clearLog();
        els.issues.replaceChildren();
      renderLog();
    }
  });
  // 运行中以存储变更为准，跳过已采过的帖子只更新数量，不重复重绘整个结果列表。
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "session" && changes[TRIGGER_KEY]?.newValue) checkScheduledRun();
    if (area !== "local") return;
    if (changes[AUTO_PUBLISH_KEY]) {
      publishMap = changes[AUTO_PUBLISH_KEY].newValue || {};
      refreshTargets?.();
      renderSummary();
    }
    if (changes[CONFIG_KEY]) reloadConfig();
    else if (changes[DAY_KEY]) renderSummary();
    if (changes[LOG_KEY]) renderLog();
  });
  if (chrome.storage.session) await checkScheduledRun();
}

init();

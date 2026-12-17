/**
 * 墨川 — 批量采集页（开发者版）
 *
 * 一个开始按钮、每个平台一行（名字 / 每天几条 / 从哪采 / ⚙），⚙ 打开右侧抽屉改这个平台的细节；
 * 下面是结果记录。真正干活的在 batch-run.js。
 */
import { FEEDS } from "../shared/feed-scan.js";
import {
  BATCH_PLATFORMS,
  ARTICLE_TARGET_LIST,
  PHOTO_TARGET_LIST,
  CONFIG_KEY,
  DAY_KEY,
  LOG_KEY,
  loadConfig,
  saveConfig,
  loadDay,
  loadLog,
  clearLog,
  startRun
} from "./batch-run.js";

const GEAR =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>';

const STATUS = {
  saved: { text: "已存", tone: "is-ok" },
  pushed: { text: "已推草稿", tone: "is-ok" },
  skipped: { text: "跳过", tone: "" },
  failed: { text: "失败", tone: "is-bad" },
  "push-failed": { text: "推送失败", tone: "is-bad" }
};

const $ = (id) => document.getElementById(id);
const els = {
  start: $("batch-start"),
  summary: $("batch-summary"),
  live: $("batch-live"),
  rows: $("batch-rows"),
  warn: $("batch-warn"),
  log: $("batch-log"),
  logEmpty: $("batch-log-empty"),
  logClear: $("batch-log-clear"),
  mask: $("batch-drawer-mask"),
  drawer: $("batch-drawer"),
  drawerTitle: $("drawer-title"),
  drawerClose: $("drawer-close"),
  keywords: $("f-keywords"),
  skipAds: $("f-skip-ads"),
  skipCollected: $("f-skip-collected"),
  minLikes: $("f-min-likes"),
  media: $("f-media"),
  block: $("f-block"),
  push: $("f-push"),
  pushPhoto: $("f-push-photo"),
  pushArticle: $("f-push-article")
};

let cfg = null;
let editing = null; // 抽屉里正在改的平台
let run = null; // 正在跑的这一轮
let releaseLock = null;

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}

function sourceText(c) {
  if (c.daily === 0) return "已暂停";
  return c.keywords.length ? `关键词：${c.keywords.join("、")}` : "首页推荐";
}

/* ---------------- 平台行 ---------------- */

function renderRows() {
  els.rows.textContent = "";
  for (const id of BATCH_PLATFORMS) {
    const c = cfg.platforms[id];
    const li = el("li", "batch-row" + (c.daily === 0 ? " is-paused" : ""));
    li.dataset.id = id;
    li.appendChild(el("span", "batch-row-name", FEEDS[id].label));

    const daily = el("label", "batch-row-daily");
    daily.append("每天");
    const input = document.createElement("input");
    input.type = "number";
    input.min = "0";
    input.step = "1";
    input.value = String(c.daily);
    input.setAttribute("aria-label", `${FEEDS[id].label}每天采几条`);
    input.addEventListener("change", async () => {
      const n = Math.floor(Number(input.value));
      c.daily = Number.isFinite(n) && n >= 0 ? n : 10;
      cfg = await saveConfig(cfg);
      renderRows();
      renderSummary();
    });
    daily.append(input, "条");
    li.appendChild(daily);

    li.appendChild(el("span", "batch-row-src", sourceText(c)));

    const gear = el("button", "batch-gear");
    gear.type = "button";
    gear.title = `${FEEDS[id].label}的采集设置`;
    gear.setAttribute("aria-label", gear.title);
    gear.innerHTML = GEAR;
    gear.addEventListener("click", () => openDrawer(id));
    li.appendChild(gear);
    els.rows.appendChild(li);
  }
  els.warn.hidden = !BATCH_PLATFORMS.some((id) => cfg.platforms[id].daily > 50);
}

async function renderSummary() {
  const day = await loadDay();
  const done = BATCH_PLATFORMS.reduce((n, id) => n + (day.counts[id] || 0), 0);
  const target = BATCH_PLATFORMS.reduce((n, id) => n + cfg.platforms[id].daily, 0);
  const parts = [`今天已采 ${done} / ${target} 条`];
  if (day.pushed) parts.push(`推草稿 ${day.pushed}`);
  if (day.skipped) parts.push(`跳过 ${day.skipped}`);
  if (day.failed) parts.push(`失败 ${day.failed}`);
  if (day.pushFailed) parts.push(`推送失败 ${day.pushFailed}`);
  els.summary.textContent = parts.join(" · ");
  if (!run) {
    els.start.disabled = target > 0 && done >= target;
    els.start.title = els.start.disabled ? "今天的都采够了，明天再来；也可以调大每天的条数" : "";
  }
}

/* ---------------- 结果 ---------------- */

async function renderLog() {
  const log = await loadLog();
  els.log.textContent = "";
  els.logEmpty.hidden = log.length > 0;
  els.logClear.hidden = !log.length;
  for (const it of log.slice(0, 200)) {
    const li = el("li");
    const d = new Date(it.at);
    li.appendChild(el("span", "batch-log-time", `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`));
    const st = STATUS[it.status] || { text: it.status, tone: "" };
    li.appendChild(el("span", `batch-log-tag ${st.tone}`, st.text));
    const main = el("span", "batch-log-main");
    const label = [FEEDS[it.platform] ? FEEDS[it.platform].label : "", it.title || "（没有标题）"].filter(Boolean).join(" · ");
    let title;
    if (/^https:\/\//.test(it.url || "")) {
      title = el("a", "batch-log-title", label);
      title.href = it.url;
      title.target = "_blank";
      title.rel = "noopener";
    } else {
      title = el("span", "batch-log-title", label);
    }
    main.appendChild(title);
    if (it.reason) main.appendChild(el("span", "batch-log-reason", it.reason));
    li.appendChild(main);
    els.log.appendChild(li);
  }
}

/* ---------------- 抽屉 ---------------- */

function chips(box, list, selected, onChange) {
  box.textContent = "";
  for (const t of list) {
    const label = el("label");
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.value = t.id;
    cb.checked = selected.includes(t.id);
    cb.addEventListener("change", () => onChange([...box.querySelectorAll("input:checked")].map((x) => x.value)));
    label.append(cb, t.name);
    box.appendChild(label);
  }
}

function fillDrawer() {
  const c = cfg.platforms[editing];
  els.drawerTitle.textContent = FEEDS[editing].label;
  const search = c.keywords.length > 0 || els.drawer.dataset.search === "1";
  document.querySelector(`input[name="source"][value="${search ? "search" : "home"}"]`).checked = true;
  els.keywords.hidden = !search;
  els.keywords.value = c.keywords.join("\n");
  els.skipAds.checked = c.skipAds;
  els.skipCollected.checked = c.skipCollected;
  els.minLikes.value = String(c.minLikes);
  els.media.value = c.media;
  els.block.value = c.blockWords.join("\n");
  document.querySelector(`input[name="after"][value="${c.after}"]`).checked = true;
  els.push.hidden = c.after !== "push";
  chips(els.pushPhoto, PHOTO_TARGET_LIST, c.pushPhoto, (v) => update({ pushPhoto: v }));
  chips(els.pushArticle, ARTICLE_TARGET_LIST, c.pushArticle, (v) => update({ pushArticle: v }));
}

async function update(patch) {
  Object.assign(cfg.platforms[editing], patch);
  cfg = await saveConfig(cfg);
  renderRows();
  renderSummary();
}

function openDrawer(id) {
  editing = id;
  els.drawer.dataset.search = "";
  fillDrawer();
  els.mask.hidden = false;
  els.drawer.hidden = false;
  els.drawerClose.focus();
}

function closeDrawer() {
  if (els.drawer.hidden) return;
  // 选了「按关键词搜索」却一个词都没填，就还是首页推荐
  els.mask.hidden = true;
  els.drawer.hidden = true;
  const row = els.rows.querySelector(`[data-id="${editing}"] .batch-gear`);
  editing = null;
  if (row) row.focus();
}

function bindDrawer() {
  els.drawerClose.addEventListener("click", closeDrawer);
  els.mask.addEventListener("click", closeDrawer);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeDrawer();
  });
  document.querySelectorAll('input[name="source"]').forEach((r) =>
    r.addEventListener("change", () => {
      const search = r.value === "search" && r.checked;
      els.drawer.dataset.search = search ? "1" : "";
      els.keywords.hidden = !search;
      if (search) els.keywords.focus();
      else update({ keywords: [] });
    })
  );
  els.keywords.addEventListener("change", () => update({ keywords: els.keywords.value }));
  els.skipAds.addEventListener("change", () => update({ skipAds: els.skipAds.checked }));
  els.skipCollected.addEventListener("change", () => update({ skipCollected: els.skipCollected.checked }));
  els.minLikes.addEventListener("change", () => update({ minLikes: Math.max(0, Math.floor(Number(els.minLikes.value) || 0)) }));
  els.media.addEventListener("change", () => update({ media: els.media.value }));
  els.block.addEventListener("change", () => update({ blockWords: els.block.value }));
  document.querySelectorAll('input[name="after"]').forEach((r) =>
    r.addEventListener("change", () => {
      if (!r.checked) return;
      els.push.hidden = r.value !== "push";
      update({ after: r.value });
    })
  );
}

/* ---------------- 开始 / 停止 ---------------- */

function setRunning(on) {
  els.start.textContent = on ? "停止" : "开始采集";
  els.start.classList.toggle("primary", !on);
  els.start.disabled = false;
  els.live.hidden = !on;
  document.querySelectorAll(".batch-row-daily input").forEach((i) => (i.disabled = on));
}

function startOrStop() {
  if (run) {
    els.start.disabled = true;
    els.live.textContent = "正在停下…";
    run.stop();
    return;
  }
  // 同一时间只许一个批量采集页在跑（开了两个标签页时另一个点不动）
  navigator.locks.request("inkstream-batch", { ifAvailable: true }, (lock) => {
    if (!lock) {
      els.live.hidden = false;
      els.live.textContent = "另一个批量采集页正在跑，先到那边停下";
      return undefined;
    }
    return new Promise((resolve) => {
      releaseLock = resolve;
      setRunning(true);
      els.live.textContent = "准备中…（跑的时候请保持这个页面开着）";
      run = startRun({
        onStatus: (t) => (els.live.textContent = `${t}（请保持这个页面开着）`),
        onChange: () => {
          renderSummary();
          renderLog();
        },
        onEnd: (t) => {
          run = null;
          setRunning(false);
          els.live.hidden = false;
          els.live.textContent = t;
          renderSummary();
          renderLog();
          if (releaseLock) releaseLock();
          releaseLock = null;
        }
      });
    });
  });
}

window.addEventListener("beforeunload", (e) => {
  if (!run) return;
  e.preventDefault();
  e.returnValue = "";
});

/* ---------------- 启动 ---------------- */

async function init() {
  cfg = await loadConfig();
  renderRows();
  await renderSummary();
  await renderLog();
  bindDrawer();
  els.start.addEventListener("click", startOrStop);
  els.logClear.addEventListener("click", async () => {
    await clearLog();
    renderLog();
  });
  // 别的页面（或另一个标签页）改了设置 / 计数 / 记录时跟着刷新
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes[CONFIG_KEY] && !editing) {
      loadConfig().then((c) => {
        cfg = c;
        renderRows();
        renderSummary();
      });
    }
    if (changes[DAY_KEY]) renderSummary();
    if (changes[LOG_KEY]) renderLog();
  });
}

init();

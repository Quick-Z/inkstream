/** 首页进入的只读选题工作区。正常推荐和对照实验共用一次请求的证据和取消边界。 */
import { loadAIConfig, isAIConfigured, originPatternFor } from "./ai-config.js";

import { loadContentPlan, REVIEW_METRICS, REVIEW_PERIODS, compareReviews } from "../shared/content-plan.js";

import { generate, peers } from "./topics-recommend.js";
import { mountFields } from "./form-fields.js";
import { createLab } from "./topics-lab.js";
import { searchNews, HN, NEWS } from "./topics-search.js";
import { openAppPage } from "./nav.js";
import { toast } from "./delete-undo.js";
import {
  createArticleFromTopic,
  createPhotoFromTopic,
  addTopicToPlan,
  copyTopicOutline
} from "./topics-derive.js";

export const TOPICS_LAST_KEY = "inkstream:topics-last:v1";
const NORMAL_MODES = new Set(["C", "B", "D"]);
const MODE_LABELS = { C: "根据发布记录", B: "搜索近期热点", D: "热点 + 发布记录" };

function link(root, title, url) {
  const node = add(root, url ? "a" : "span", title);
  if (url) Object.assign(node, { href: url, target: "_blank", rel: "noopener noreferrer" });
}

function add(root, tag, text) {
  const element = document.createElement(tag);
  if (text) element.textContent = text;
  root.append(element);
  return element;
}

function workKey(row) {
  return row.source && row.source.kind !== "collect" ? row.source.kind + ":" + row.source.id : "review:" + row.id;
}
function influence(group, keys, period, metric) {
  const rows = group.filter((r) => r.metrics[period][metric] != null);
  const picked = rows.filter((r) => keys.includes(r.key));
  if (!picked.length) return "";
  if (picked.length === 1) return "仅单篇观察";
  const rest = rows.filter((r) => !keys.includes(r.key));
  if (!rest.length) return "无其他可比作品";
  const mean = (items) => items.reduce((sum, r) => sum + r.metrics[period][metric], 0) / items.length;
  const peak = picked.reduce((a, b) => (a.metrics[period][metric] > b.metrics[period][metric] ? a : b));
  const higher = mean(picked) > mean(rest);
  if (higher && mean(picked.filter((r) => r !== peak)) <= mean(rest))
    return "受单篇影响 · 去掉《" + peak.title + "》后不再高于其余作品";
  return "关联作品均值 " + Number(mean(picked).toFixed(1)) + " · 其余作品 " + Number(mean(rest).toFixed(1));
}

function showComparisons(parent, history, row, keys) {
  const group = peers(history, row);
  const box = add(parent, "details");
  add(box, "summary", row.platform + " · 同类型表现（仅本机）");
  for (const [period, label] of Object.entries(REVIEW_PERIODS)) {
    const [{ stats }] = compareReviews(group, period);
    add(box, "strong", label);
    for (const [metric, name] of Object.entries(REVIEW_METRICS)) {
      const { count, average } = stats[metric];
      if (!count) {
        add(box, "p", name + " · 无数据");
        continue;
      }
      const note = influence(group, keys, period, metric);
      if (note) add(box, "p", note);
      const line = add(box, "details");
      add(line, "summary", name + " · 均值 " + Number(average.toFixed(1)) + " · " + count + " 篇");
      for (const item of group) add(line, "p", item.title + " · " + (item.metrics[period][metric] ?? "未填"));
    }
  }
}

function render(output, ideas, history, sources) {
  for (const idea of ideas) {
    const card = add(output, "article");
    add(card, "small", idea.format);
    add(card, "h2", idea.title);
    add(card, "p", "写给 " + idea.reader);
    add(card, "p", idea.angle);
    add(card, "p", "待验证 · " + idea.verify);
    if (idea.history?.length) {
      const matches = history.filter((h) => idea.history.includes(h.key));
      add(card, "p", "从《" + matches[0].title + "》延伸 · " + idea.delta);
      const evidence = add(card, "details");
      const works = new Set(matches.map(workKey));
      add(evidence, "summary", "关联 " + works.size + " 篇作品 · 仅依据发布标题及复盘");
      for (const row of matches) {
        const line = add(evidence, "p", row.platform + " · ");
        link(line, row.title, row.url);
        if (peers(matches, row)[0] === row) showComparisons(evidence, history, row, idea.history);
      }
    } else
      add(
        card,
        "small",
        history.length ? "与历史作品无直接关联" : sources.length ? "未使用发布记录" : "未使用发布记录和近期动态"
      );
    for (const source of sources.filter((s) => idea.sources?.includes(s.key))) {
      add(
        card,
        "p",
        "为什么现在写 · " +
          (source.story
            ? "时间窗内有新讨论，原文可能更早。"
            : "报道中出现新进展，事件日期 " + source.date.slice(0, 10) + "。")
      );
      const line = add(card, "details");
      const trend = source.trend;
      const label = trend && trend.after > trend.before ? "热度上升（HN 评论）" : "近期动态";
      add(line, "summary", label + " · " + source.title);
      if (trend) {
        add(
          line,
          "p",
          "相邻两段各 " + trend.hours + " 小时，评论 " + trend.before + " → " + trend.after + " 条 · " + trend.range
        );
      }
      for (const item of source.links) {
        link(line, item.site + " · 原始来源", item.url);
        if (item.story) link(add(line, "p"), "核对讨论", "https://news.ycombinator.com/item?id=" + item.story);
        if (item.excerpt !== source.title) add(line, "p", item.excerpt);
        add(line, "small", item.dateLabel + " " + item.date + " · 检索 " + item.retrieved);
      }
    }
    const actions = add(card, "div");
    actions.className = "topic-actions";
    const items = [
      ["article", "转成长文", async () => {
        await createArticleFromTopic(idea, history, sources);
        toast("已转成长文并打开编辑页", { tone: "success" });
      }],
      ["photo", "转成图文", async () => {
        await createPhotoFromTopic(idea, history, sources);
        toast("已转成图文并打开编辑页", { tone: "success" });
      }],
      ["plan", "加入内容计划", async () => {
        const saved = await addTopicToPlan(idea, history);
        if (saved) toast("已加入内容计划", { tone: "success" });
      }],
      ["copy", "复制", async () => {
        await copyTopicOutline(idea, history, sources);
        toast("已复制选题提纲", { tone: "success" });
      }]
    ];
    for (const [action, label, handler] of items) {
      const btn = add(actions, "button", label);
      btn.type = "button";
      btn.className = "btn tiny";
      btn.dataset.action = action;
      btn.onclick = async () => {
        if (btn.disabled) return;
        btn.disabled = true;
        try {
          await handler();
        } catch (err) {
          toast((err && err.message) || "操作失败，请重试", { tone: "error" });
        } finally {
          btn.disabled = false;
        }
      };
    }
  }
}

const wantsHistory = (mode) => ["C", "D", "experiment"].includes(mode);
const wantsSearch = (mode) => ["B", "D", "experiment"].includes(mode);

function formatSavedTime(ts) {
  return new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23"
  }).format(ts);
}

function loadSnapshot() {
  try {
    const raw = localStorage.getItem(TOPICS_LAST_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.ideas) || !parsed.ideas.length) return null;
    return {
      savedAt: Number(parsed.savedAt) || Date.now(),
      mode: NORMAL_MODES.has(parsed.mode) ? parsed.mode : "C",
      direction: String(parsed.direction || ""),
      note: String(parsed.note || ""),
      ideas: parsed.ideas,
      history: Array.isArray(parsed.history) ? parsed.history : [],
      sources: Array.isArray(parsed.sources) ? parsed.sources : []
    };
  } catch {
    return null;
  }
}

function saveSnapshot(snap) {
  try {
    localStorage.setItem(TOPICS_LAST_KEY, JSON.stringify({ version: 1, ...snap }));
  } catch {
    /* ignore storage quota */
  }
}

function clearSnapshot() {
  try {
    localStorage.removeItem(TOPICS_LAST_KEY);
  } catch {
    /* ignore */
  }
}

export function mountTopics({ now = Date.now } = {}) {
  const form = document.querySelector("form");
  mountFields(form);
  const output = document.querySelector("output");
  const bar = document.querySelector("#topics-bar");
  const metaEl = document.querySelector("#topics-meta");
  const staleEl = document.querySelector("#topics-stale");
  const clearBtn = document.querySelector("#topics-clear");
  const settingsBtn = document.querySelector("#btn-settings");
  let config = loadAIConfig();
  let windowEnd;
  let viewKind = "";

  const activeMode = () => (form.elements.labEnabled?.checked ? form.elements.labMode.value : form.elements.mode.value);

  function showResultBar({ savedAt, direction, mode }) {
    if (!bar) return;
    const bits = ["上次生成 " + formatSavedTime(savedAt)];
    if (MODE_LABELS[mode]) bits.push(MODE_LABELS[mode]);
    if (direction) bits.push(direction);
    if (metaEl) metaEl.textContent = bits.join(" · ");
    if (staleEl) staleEl.hidden = true;
    bar.hidden = false;
  }

  function hideResultBar() {
    if (bar) bar.hidden = true;
    if (staleEl) staleEl.hidden = true;
  }

  function scope() {
    const labOn = !!form.elements.labEnabled?.checked;
    const mode = activeMode();
    const search = wantsSearch(mode);
    const useHistory = wantsHistory(mode);
    const controls = document.querySelector("#experiment-controls");
    if (controls) controls.hidden = !labOn;
    document.querySelector("#experiment-plan").hidden = !labOn || mode !== "experiment";
    windowEnd = now();
    document.querySelector("#use-performance").hidden = !useHistory;
    document.querySelector("#search").hidden = !search;
    document.querySelector("#time-window").hidden = !search;
    const target = originPatternFor(config.baseUrl) ? new URL(config.baseUrl) : null;

    const news = form.elements.provider.value === "news";
    document.querySelector("#trend-control").hidden = news;
    document.querySelector("#news-key").hidden = !news;
    form.elements.direction.placeholder =
      mode === "C" ? "可留空，也可指定想继续写的方向" : "例如，SQLite、摄影";
    const intro = document.querySelector("#intro");
    intro.querySelector("a").hidden = !useHistory;
    intro.querySelector("h2").textContent = search
      ? "先看发生了什么，再选写作角度"
      : useHistory
        ? "从写过的作品，找到下一个问题"
        : "试试只给一个方向";
    intro.querySelector("p").textContent = search
      ? "推荐会附上原始来源。只有找到可比时段的增长证据，才会标注热度上升。"
      : useHistory
        ? "用「内容计划」里的发布复盘寻找续篇角度。没有复盘时，也可以选择「搜索近期热点」。"
        : "这组结果用于对照。仅根据本次输入生成建议，不读复盘，也不检索近期事件。";
    const time = new Intl.DateTimeFormat("zh-CN", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23"
    });
    const range = time.format(windowEnd - form.elements.hours.value * 3600000) + " – " + time.format(windowEnd);
    const data = ["方向"];
    if (search) data.push("检索摘要");
    if (useHistory)
      data.push("最近 40 条复盘的标题、平台、类型" + (form.elements.performance.checked ? "和相对表现" : ""));
    const address = target && isAIConfigured(config) ? target.origin + target.pathname : "尚未配置";
    const scopeBox = document.querySelector("#scope");
    scopeBox.replaceChildren();
    if (search) {
      add(scopeBox, "span", range + " · " + time.resolvedOptions().timeZone);
      add(scopeBox, "span", "方向和时间 → " + (news ? NEWS : HN));
    }
    add(scopeBox, "span", data.join("、") + " → " + address);
    if (mode === "experiment") add(scopeBox, "strong", "最多调用 4 次写作 AI，共用检索结果");
  }
  scope();
  function changed() {
    const next = loadAIConfig();
    if (JSON.stringify(next) === JSON.stringify(config)) return false;
    config = next;
    scope();
    status.textContent = "写作 AI 配置已更改，请重新确认发送范围";
    return true;
  }
  const status = document.querySelector("[role=status]");
  const lab = createLab({ output, status, render });
  const stop = document.querySelector("#stop");
  const start = form.querySelector("[type=submit]");

  // 恢复最近一轮正常推荐结果（不含临时检索密钥和实验数据）
  const restored = loadSnapshot();
  if (restored) {
    render(output, restored.ideas, restored.history, restored.sources);
    viewKind = "normal";
    showResultBar(restored);
    if (restored.note) status.textContent = restored.note;
  }

  let job;
  function busy(controller) {
    job = controller;
    stop.hidden = !job;
    start.disabled = !!job;
    document.querySelector("#recall").disabled = !!job;
    form.setAttribute("aria-busy", String(!!job));
  }
  function cancel() {
    if (!job) return;
    job.abort();
    busy(null);
    status.textContent = "已停止";
  }
  async function submit(event) {
    event.preventDefault();
    if (job) return;
    const mode = activeMode();
    const direction = form.elements.direction.value.trim();
    const limit = Number(form.elements.limit.value);
    const useHistory = wantsHistory(mode);
    if (!direction && mode !== "C") {
      status.textContent = "请填写创作方向";
      return;
    }
    if (changed()) return;
    scope();
    const search = wantsSearch(mode);
    const origin = originPatternFor(config.baseUrl);
    if (!origin || !isAIConfigured(config)) {
      status.textContent = "请先到 AI 配置设置写作 AI";
      return;
    }
    const experiment = mode === "experiment";
    const controller = new AbortController();
    busy(controller);
    output.replaceChildren();
    viewKind = "";
    hideResultBar();
    status.textContent = "正在生成选题…";
    try {
      const news = form.elements.provider.value === "news";
      const searchKey = search && news ? form.elements.searchKey.value.trim() : "";
      const missingKey = search && news && !searchKey;
      const grant =
        search &&
        !missingKey &&
        globalThis.chrome.permissions.request({ origins: [(news ? NEWS : HN) + "/*"] }).catch(() => false);
      const allowed = await globalThis.chrome?.permissions?.contains({ origins: [origin] }).catch(() => false);
      if (job !== controller || changed()) return;
      if (!allowed) {
        status.textContent = "写作 AI 接口未授权，请在 AI 配置中重新保存";
        return;
      }
      let sources = [];
      let searchCalls = 0;
      const searchStart = performance.now();
      const missing = [];
      if (search) {
        const granted = await grant;
        if (job !== controller || changed()) return;
        if (!granted) missing.push(missingKey ? "请填写检索 API Key" : "检索未授权，请重试");
        else {
          status.textContent = "正在核对近期动态…";
          const hits = await searchNews({
            searchKey,
            onRequest: () => searchCalls++,
            trend: form.elements.trend.checked,
            direction,
            end: windowEnd,
            hours: Number(form.elements.hours.value),
            signal: controller.signal
          }).catch(() => null);
          if (job !== controller || changed()) return;
          if (hits?.length) sources = hits;
          else missing.push(hits ? "暂无合适选题，窗口内没有可核实的动态" : "检索失败，请检查服务后重试");
        }
      }
      const searchTime = Math.round(performance.now() - searchStart);
      const records = useHistory ? await loadContentPlan().catch(() => null) : null;
      if (job !== controller || changed()) return;
      const history = (records?.reviews || [])
        .filter((row) => row.publishedAt <= windowEnd)
        .sort((a, b) => b.publishedAt - a.publishedAt)
        .slice(0, 40)
        .map((row, i) => {
          const age = windowEnd - row.publishedAt;
          const metrics = {
            h24: age >= 86400000 ? row.metrics.h24 : {},
            d7: age >= 7 * 86400000 ? row.metrics.d7 : {}
          };
          return { ...row, metrics, key: "H" + (i + 1) };
        });
      if (job !== controller || changed()) return;
      if (useHistory && !history.length)
        missing.push(records ? "暂无发布记录，去内容计划补记复盘或换个推荐依据" : "无法读取复盘，请重试");
      if (!experiment && missing.length && !sources.length && !history.length) {
        clearSnapshot();
        status.textContent = missing.join(" · ");
        return;
      }
      const rows = [];
      for (const group of experiment ? ["A", "B", "C", "D"] : [mode]) {
        if (job !== controller || changed()) return;
        const stillAllowed = await globalThis.chrome.permissions.contains({ origins: [origin] }).catch(() => false);
        if (job !== controller || changed()) return;
        if (!stillAllowed) {
          status.textContent = "写作 AI 接口已失去授权，请重新确认";
          return;
        }
        const groupHistory = wantsHistory(group) ? history : [];
        const groupSources = wantsSearch(group) ? sources : [];
        const unavailable =
          experiment && ((wantsHistory(group) && !history.length) || (wantsSearch(group) && !sources.length));
        const before = performance.now();
        status.textContent = experiment ? "对照实验 · 正在生成 " + group + " 组" : "正在生成选题…";
        const result = unavailable
          ? { ideas: [], note: missing.join(" · ") }
          : await generate({
              history: groupHistory,
              sources: groupSources,
              compare: form.elements.performance.checked,
              config,
              controller,
              direction,
              limit
            });
        if (job !== controller || changed()) return;
        rows.push({
          ...result,
          group,
          history: groupHistory,
          sources: groupSources,
          calls: unavailable ? 0 : 1,
          ms: Math.round(performance.now() - before)
        });
      }
      if (experiment) {
        const { sample, stopRule, minimum } = form.elements;
        document.querySelector("#recall").hidden = false;
        viewKind = "experiment";
        lab.addRound({
          rows,
          plan: [sample.value, stopRule.value, minimum.value],
          model: config.model,
          cutoff: windowEnd,
          direction,
          limit,
          searchTime,
          searchCalls
        });
      } else {
        const row = rows[0];
        const note = row.ideas.length && missing.length ? "部分完成 · " + missing.join(" · ") : row.note;
        render(output, row.ideas, history, sources);
        status.textContent = note;
        if (row.ideas.length) {
          viewKind = "normal";
          if (NORMAL_MODES.has(mode)) {
            const snap = { savedAt: windowEnd, mode, direction, note, ideas: row.ideas, history, sources };
            saveSnapshot(snap);
            showResultBar(snap);
          }
        } else {
          clearSnapshot();
        }
      }
    } catch {
      if (job === controller) status.textContent = "请求失败或回复格式无效，请检查接口后重试";
    } finally {
      if (job === controller) {
        busy(null);
        const focus = window.matchMedia?.("(max-width: 820px)").matches
          ? status.parentElement
          : document.querySelector("main");
        focus.scrollIntoView?.({ block: "start", behavior: "instant" });
      }
    }
  }
  const recallBtn = document.querySelector("#recall");
  recallBtn.onclick = () => {
    viewKind = "experiment";
    hideResultBar();
    lab.recall();
  };
  if (clearBtn) {
    clearBtn.onclick = () => {
      cancel();
      output.replaceChildren();
      viewKind = "";
      status.textContent = "";
      hideResultBar();
      clearSnapshot();
    };
  }
  if (settingsBtn) {
    settingsBtn.onclick = () => openAppPage("settings.html", { hash: "ai" });
  }
  stop.onclick = cancel;
  form.oninput = (event) => {
    if (event?.target === form.elements.mode && form.elements.labEnabled?.checked) {
      form.elements.labEnabled.checked = false;
    }
    cancel();
    scope();
    if (viewKind === "normal" && output.childElementCount > 0) {
      status.textContent = "";
      if (staleEl) staleEl.hidden = false;
    } else {
      status.textContent = "";
      output.replaceChildren();
      viewKind = "";
      hideResultBar();
    }
  };
  form.onsubmit = submit;
  return () => {
    cancel();
    recallBtn.onclick = null;
    if (clearBtn) clearBtn.onclick = null;
    if (settingsBtn) settingsBtn.onclick = null;
    stop.onclick = form.oninput = form.onsubmit = null;
  };
}

/** 首页进入的只读选题工作区。正常推荐和对照实验共用一次请求的证据和取消边界。 */
import { loadAIConfig, isAIConfigured, originPatternFor } from "./ai-config.js";

import { loadContentPlan, REVIEW_METRICS, REVIEW_PERIODS, compareReviews } from "../shared/content-plan.js";

import { generate, peers } from "./topics-recommend.js";
import { mountFields } from "./form-fields.js";
import { createLab } from "./topics-lab.js";
import { searchNews, HN, NEWS } from "./topics-search.js";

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
  }
}

const wantsHistory = (mode) => ["C", "D", "experiment"].includes(mode);
const wantsSearch = (mode) => ["B", "D", "experiment"].includes(mode);

export function mountTopics({ now = Date.now } = {}) {
  const form = document.querySelector("form");
  mountFields(form);
  const output = document.querySelector("output");
  let config = loadAIConfig();
  let windowEnd;
  function scope() {
    const search = wantsSearch(form.elements.mode.value);
    const useHistory = wantsHistory(form.elements.mode.value);
    document.querySelector("#experiment-plan").hidden = form.elements.mode.value !== "experiment";
    windowEnd = now();
    document.querySelector("#use-performance").hidden = !useHistory;
    document.querySelector("#search").hidden = !search;
    document.querySelector("#time-window").hidden = !search;
    const target = originPatternFor(config.baseUrl) ? new URL(config.baseUrl) : null;

    const news = form.elements.provider.value === "news";
    document.querySelector("#trend-control").hidden = news;
    document.querySelector("#news-key").hidden = !news;
    form.elements.direction.placeholder =
      form.elements.mode.value === "C" ? "可留空，也可指定想继续写的方向" : "例如，SQLite、摄影";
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
    if (form.elements.mode.value === "experiment") add(scopeBox, "strong", "最多调用 4 次写作 AI，共用检索结果");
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
    const direction = form.elements.direction.value.trim();
    const limit = Number(form.elements.limit.value);
    const useHistory = wantsHistory(form.elements.mode.value);
    if (!direction && form.elements.mode.value !== "C") {
      status.textContent = "请填写创作方向";
      return;
    }
    if (changed()) return;
    scope();
    const search = wantsSearch(form.elements.mode.value);
    const origin = originPatternFor(config.baseUrl);
    if (!origin || !isAIConfigured(config)) {
      status.textContent = "请先到 AI 配置设置写作 AI";
      return;
    }
    const mode = form.elements.mode.value;
    const experiment = mode === "experiment";
    const controller = new AbortController();
    busy(controller);
    output.replaceChildren();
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
        render(output, row.ideas, history, sources);
        status.textContent = row.ideas.length && missing.length ? "部分完成 · " + missing.join(" · ") : row.note;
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
  document.querySelector("#recall").onclick = lab.recall;
  stop.onclick = cancel;
  form.oninput = () => {
    cancel();
    status.textContent = "";
    scope();
    output.replaceChildren();
  };
  form.onsubmit = submit;
  return () => {
    cancel();
    document.querySelector("#recall").onclick = null;
    stop.onclick = form.oninput = form.onsubmit = null;
  };
}

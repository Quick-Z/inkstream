/** 墨川 — 首页摘要和独立的周日历、复盘页共用一份计划。仅编辑单条时打开表单。 */
import {
  CONTENT_PLAN_KEY, REVIEW_METRICS, REVIEW_PERIODS, compareReviews, loadContentPlan,
  planReminders, reminderStatus, saveContentItem
} from "../shared/content-plan.js";
import { KIND_LABEL } from "../shared/kinds.js";
import { escapeHtml as esc, formatCount, formatWhen } from "../shared/text.js";
import { loadPushHistory } from "../shared/push-history.js";
import { loadVideoDraft } from "../shared/video-draft.js";
import { dateLabel, localDay, planRoute, reviewCalendar, weekDays } from "./content-plan-calendar.js";
import { editContentItem, planSources, sourceKey } from "./content-plan-form.js";
import { addIcon, bindHeatmap, heatmap, mountSummary, replaceView, weekStrip } from "./plan-summary.js";
import { modalOpen } from "./push-dialog.js";
import { openAppPage } from "./nav.js";
import { toast } from "./delete-undo.js";

const STATUS = { upcoming: "未到期", due: "已到期", missed: "已错过", done: "已处理" };
const PAGES = { article: "editor.html", photo: "photo.html", collect: "collect.html" };
const ART = { article: "long", gallery: "photo", video: "video", post: "collect" };

function segments(name, options, active, label) {
  return `<div class="seg" role="group" aria-label="${label}">${Object.entries(options).map(([key, text]) =>
    `<button type="button" data-act="${name}" data-key="${key}" aria-pressed="${active === key}">${text}</button>`
  ).join("")}</div>`;
}

function empty(text, hint) {
  return `<div class="pane-empty"><img src="home-art/empty.svg" width="104" height="90" alt="">
    <b>${text}</b><span>${hint}</span></div>`;
}

/** 内部路径完全由来源类型和 id 决定，不接受备份里带入的路径。 */
function itemTitle(item, sources, when = "") {
  const { source } = item;
  const linked = source && sources.has(sourceKey(source));
  const query = source?.kind === "collect" ? "id" : "doc";
  let title = esc(item.title);
  if (linked && source.kind === "video") {
    // 视频页没有可定位文件的地址，不能让中键或「在新标签打开」绕过草稿核对。
    title = `<button type="button" data-act="open" data-key="${item.id}" title="打开视频草稿">${title}</button>`;
  } else if (linked) {
    title = `<a data-act="open" data-key="${item.id}" href="${PAGES[source.kind]}?${query}=${encodeURIComponent(source.id)}"
      title="${source.kind === "collect" ? "查看素材" : "打开文稿"}">${title}</a>`;
  }
  return `<div class="plan-item-title"><b>${title}</b>
    <span class="plan-note">${when}${esc(item.platform)} · ${KIND_LABEL[item.kind]}${source && !linked ? " · 关联内容不在列表中" : ""}</span></div>`;
}

function calendar(state, plan, sources, now, due) {
  const today = localDay(now);
  const day = state.day ?? today;
  const scope = state.scope === "auto" ? (due.some((s) => s.remindAt < today) ? "due" : "day") : state.scope;
  const days = weekDays(day);
  const end = localDay(days[6], 1);
  const week = plan.schedules.filter((s) => s.remindAt >= days[0] && s.remindAt < end);
  const rows = scope === "due" ? due : scope === "day" ? week.filter((s) => localDay(s.remindAt) === day) : week;
  const heading = scope === "due" ? "所有到期日程" : scope === "day" ? dateLabel(day) : "整周日程";
  const summaries = new Map(plan.reviews.filter((r) => r.scheduleId).map((r) => [r.scheduleId, r]));
  const list = rows.sort((a, b) => a.remindAt - b.remindAt).map((s) => {
    const status = reminderStatus(s, now);
    return `<li class="plan-item">
      <i class="plan-art" data-entry="${ART[s.kind]}" aria-hidden="true"></i>
      ${itemTitle(s, sources, `<time>${formatWhen(s.remindAt, { time: "always", now })}</time> · `)}
      <span class="tag" data-status="${status}">${STATUS[status]}</span>
      <div class="plan-actions">
        <button class="btn tiny" data-act="toggle" data-key="${s.id}">${s.done ? "恢复提醒" : "标为已处理"}</button>
        <button class="btn tiny" data-act="log" data-key="${s.id}">${summaries.has(s.id) ? "编辑复盘" : "记复盘"}</button>
        <button class="btn tiny" data-act="edit" data-key="${s.id}">编辑日程</button>
      </div></li>`;
  }).join("");
  const crossYear = new Date(days[0]).getFullYear() !== new Date(days[6]).getFullYear();
  const showYear = crossYear || new Date(days[0]).getFullYear() !== new Date(now).getFullYear();
  return `
    <div class="plan-toolbar plan-range">
      <h2>${dateLabel(days[0], showYear)} 至 ${dateLabel(days[6], crossYear)}</h2>
      <div class="plan-actions"><button class="plan-nav" aria-label="上周" title="上周" data-act="prev"></button>
        <button class="btn" data-act="today">今天</button><button class="plan-nav" aria-label="下周" title="下周" data-act="next"></button></div>
    </div>
    ${weekStrip(days, week, today, scope === "day" ? day : null)}
    <div class="plan-toolbar">
      <h3 aria-live="polite">${heading} · ${rows.length} 项</h3>
      <div class="plan-actions">
        ${scope === "week" ? '<button class="plan-link" data-act="single">查看当天</button>' : '<button class="plan-link" data-act="week">查看整周</button>'}
        ${due.length && scope !== "due" ? `<button class="btn tiny plan-due" data-act="due">查看全部到期 · ${due.length} 项</button>` : ""}
      </div>
    </div>
    ${list ? `<ul class="plan-list">${list}</ul>` : scope === "due" ? empty("到期日程已全部处理", "查看整周可继续安排日程") :
      empty(scope === "week" ? "这一周还没有日程" : "这一天还没有日程", "添加日程后，墨川会在你选的时间提醒你")}`;
}

function reviewView(state, plan, sources, data, now) {
  const { period, by, reviewDay } = state;
  const filtered = reviewDay != null;
  // 日期筛选与热力格口径一致。导入数据若误填了未来的时间，仍可在全部复盘中改正。
  const reviews = filtered ? plan.reviews.filter((r) => r.publishedAt <= now && localDay(r.publishedAt) === reviewDay) : [...plan.reviews];
  const head = `${heatmap(data, false, reviewDay)}<div class="plan-toolbar">
      <h2 aria-live="polite">${filtered ? dateLabel(reviewDay, true) : "最近发布"} · ${reviews.length} 项复盘</h2>
      ${filtered ? '<button class="btn tiny" data-act="reviews">查看全部复盘</button>' : ""}</div>`;
  if (!reviews.length) return head + empty(filtered ? "当天还没有复盘记录" : "还没有复盘记录", "发布后可手工记录链接、发布时间和两个时点的数据");
  const groups = compareReviews(reviews, period, by);
  const metricLabels = Object.entries(REVIEW_METRICS);
  const summary = groups.map((g) => `<tr>
    <th scope="row">${by === "kind" ? KIND_LABEL[g.label] : esc(g.label)}<small>${g.count} 项作品</small></th>
    ${metricLabels.map(([key]) => {
      const { average, count } = g.stats[key];
      return `<td>${count ? `${formatCount(Math.round(average * 10) / 10)}<small>${count} 项</small>` : "无数据"}</td>`;
    }).join("")}</tr>`).join("");
  const list = reviews.sort((a, b) => b.publishedAt - a.publishedAt).map((r) => `
    <li class="plan-item plan-review-row">
      ${itemTitle(r, sources)}
      <div class="plan-note plan-published">${formatWhen(r.publishedAt, { time: "always" })} 发布
        ${r.url ? `<a href="${esc(r.url)}" target="_blank" rel="noopener noreferrer" title="${esc(r.url)}">公开链接</a>` : ""}</div>
      <dl class="plan-values">${metricLabels.map(([key, label]) => {
        const value = r.metrics[period][key];
        return `<div><dt>${label}</dt><dd>${value == null ? "无数据" : formatCount(value)}</dd></div>`;
      }).join("")}</dl>
      <button class="btn tiny" data-act="edit" data-key="${r.id}">编辑复盘</button>
    </li>`).join("");
  return `${head}<div class="plan-toolbar">
      ${segments("by", { platform: "按平台", kind: "按内容类型" }, by, "比较方式")}
      ${segments("period", REVIEW_PERIODS, period, "发布后的统计时点")}
    </div>
    <p class="plan-note">每项作品的平均值，下方标出参与计算的作品数。留空不计，0 计入。</p>
    <table class="plan-comparison" aria-label="发布后 ${REVIEW_PERIODS[period]} 的平均值">
      <thead><tr><th scope="col">${by === "kind" ? "内容类型" : "平台"}</th>
      ${metricLabels.map(([, text]) => `<th scope="col">${text}</th>`).join("")}</tr></thead>
      <tbody>${summary}</tbody>
    </table>
    <h3 aria-live="polite">发布后 ${REVIEW_PERIODS[period]} · ${reviews.length} 项作品</h3>
    <ul class="plan-list">${list}</ul>`;
}

function pageView(state, plan, sources, now, due, data) {
  const review = state.group === "reviews";
  return `<div class="plan-toolbar">
    ${segments("group", { schedules: "周日历", reviews: "复盘" }, state.group, "内容计划视图")}
    <div class="plan-actions"><a class="plan-link plan-arrow" href="#history">推送记录</a>
      <button class="btn primary" data-act="add" data-id="add" aria-haspopup="dialog">${addIcon}${review ? "记录复盘" : "添加日程"}</button></div></div>
    ${review ? reviewView(state, plan, sources, data, now) : calendar(state, plan, sources, now, due)}
    <p class="plan-note">${review ? "数据由你手工填写，仅保存在本机。" : "按本地时间提醒。浏览器关闭期间错过的日程会保留，提醒不会触发发布。"}</p>`;
}

async function openSource({ id, kind }) {
  if (kind === "video") {
    const draft = await loadVideoDraft();
    if (draft?.file?.editId !== id) throw new Error("当前视频草稿已更换或删除，无法打开原视频。");
    return openAppPage("video.html");
  }
  const param = kind === "collect" ? "id" : "doc";
  return openAppPage(PAGES[kind], { query: { [param]: id }, match: (u) => u.searchParams.get(param) === id });
}

const routeFor = (name, day) => `#${name}${day == null ? "" : `?day=${day}`}`;

/** 返回索引更新函数，首页在初次载入及每次 hashchange 时调用它的 show(hash)。 */
export function mountContentPlan(button, readRows) {
  if (!button) return Object.assign(() => {}, { show() {} });
  const badge = button.querySelector('[role="status"]');
  const home = document.getElementById("home-plan-summary");
  const heat = document.getElementById("home-heatmap");
  const page = document.getElementById("plan-page");
  const renderSummary = mountSummary(button);
  const state = { group: "schedules", scope: "auto", day: null, reviewDay: null, period: "h24", by: "platform" };
  let selected = null;
  let route = "";
  let plan;
  let sources;
  let timer;
  let revision = 0;
  let editing = false;
  let entering = false;

  function refresh(notify = false) {
    window.clearTimeout(timer);
    if (!plan || !button.isConnected) return;
    const now = Date.now();
    const { due, next } = planReminders(plan.schedules, now);
    const text = due.length ? `${due.length} 项到期` : "";
    if (notify && due.length && text !== badge.textContent && !document.hidden && !modalOpen()) {
      toast(`内容计划有 ${text}`, { action: { label: "查看", onClick: () => navigate("#plan", "due") } });
    }
    if (text !== badge.textContent) badge.textContent = text;
    if (!editing) {
      const today = localDay(now);
      if (selected !== null && !weekDays(today).includes(selected)) selected = null;
      const data = reviewCalendar(plan.reviews, now);
      renderSummary(plan.schedules, selected ?? today, now, due, next);
      if (heat) {
        heat.hidden = !data.total;
        replaceView(heat, heatmap(data, true));
      }
      if (route) {
        // 系统时区可能在标签页休眠期间改变。每次按原始深链重新取当前时区的日界线。
        const target = planRoute(route);
        if (target.group === "reviews") state.reviewDay = target.day;
        else state.day = target.day;
        replaceView(page, pageView(state, plan, sources || new Map(), now, due, data));
        if (entering) {
          entering = false;
          const focus = page.querySelector('.plan-grid [aria-pressed="true"], .plan-week [aria-pressed="true"]') ||
            page.querySelector('[data-act="group"][aria-pressed="true"]');
          focus?.focus({ preventScroll: true });
        }
      }
    }
    // 无日程时也在本地午夜换周、更新热力图。错过状态在提醒后一分钟生效。
    let wake = Math.min(next || Infinity, localDay(now, 1));
    for (const s of due) if (s.remindAt + 60000 > now) wake = Math.min(wake, s.remindAt + 60000);
    timer = window.setTimeout(() => refresh(true), wake - now);
  }

  function update(next) {
    revision++;
    plan = next;
    refresh();
  }
  async function sync() {
    const start = ++revision;
    try {
      const data = await loadContentPlan();
      if (revision === start) update(data);
    } catch (err) {
      if (revision !== start) return;
      if (route) replaceView(page, `<p role="alert">无法读取内容计划，${esc(err.message)}</p><button class="btn" data-act="retry">重试</button>`);
      if (!plan) badge.textContent = "读取失败";
    }
  }

  function updateSources(rows) {
    sources = planSources(rows);
    if (route) refresh();
  }
  async function ensureSources() {
    if (sources) return;
    const rows = await readRows();
    if (!sources) updateSources(rows);
  }

  function show(hash, scope) {
    const target = planRoute(hash);
    if (!page) return;
    page.hidden = !target;
    if (!target) {
      if (route) {
        page.replaceChildren();
        if (!hash || hash === "#home") {
          button.focus({ preventScroll: true });
          if (document.activeElement !== button) home?.querySelector(".plan-compact")?.focus({ preventScroll: true });
        }
      }
      route = "";
      return;
    }
    if (route === hash && !scope) return;
    entering = !route && (home?.contains(document.activeElement) || heat?.contains(document.activeElement));
    route = hash;
    state.group = target.group;
    state.scope = scope || (target.day == null ? "auto" : "day");
    if (plan) refresh();
    else sync();
    ensureSources().catch(() => toast("无法读取关联内容，请稍后重试", { tone: "error" }));
  }
  updateSources.show = show;
  function navigate(hash, scope) {
    window.location.hash = hash;
    show(hash, scope);
  }

  async function edit(group, previous, schedule, day) {
    editing = true;
    const origin = route;
    try {
      const [history] = await Promise.all([loadPushHistory(), ensureSources()]);
      const saved = await editContentItem({ group, previous, schedule, day, sources, history });
      if (!saved) return;
      update(saved.plan);
      if (!saved.fields || origin !== route) return;
      if (group === "schedules") {
        const at = localDay(saved.fields.remindAt);
        if (route) navigate(routeFor("plan", at), "day");
        else selected = at;
      } else if (schedule) navigate("#reviews");
      else if (state.reviewDay != null) navigate(routeFor("reviews", localDay(saved.fields.publishedAt)));
    } finally {
      editing = false;
      refresh();
    }
  }

  async function act(e) {
    const el = e.target.closest("[data-act]");
    if (!el || editing || e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const { act, key } = el.dataset;
    if (act === "retry") return sync();
    if (!plan) return;
    const row = plan[state.group].find((s) => s.id === key);
    const today = localDay(Date.now());
    const day = state.day ?? today;
    try {
      switch (act) {
        case "select": selected = weekDays(today)[Number(key)]; break;
        case "slot": case "show-day": return navigate(routeFor("plan", act === "slot" ? selected ?? today : Number(key)), "day");
        case "quick-add": return await edit("schedules", null, null,
          window.matchMedia?.("(max-width: 820px)").matches ? today : selected ?? today);
        case "heat": return navigate(routeFor("reviews", Number(key)));
        case "reviews": return navigate("#reviews");
        case "open": e.preventDefault(); return await openSource(row.source);
        case "add": return await edit(state.group, null, null, day);
        case "edit": return await edit(state.group, row, null, day);
        case "log": return await edit("reviews", plan.reviews.find((r) => r.scheduleId === key), row, day);
        case "toggle": return update(await saveContentItem("schedules", row, { ...row, done: !row.done }));
        case "group": return navigate(key === "reviews" ? "#reviews" : routeFor("plan", state.day));
        case "by": case "period": state[act] = key; break;
        case "day": return navigate(routeFor("plan", weekDays(day)[Number(key)]), "day");
        case "week": case "due": state.scope = act; break;
        case "single": state.scope = "day"; break;
        case "today": return navigate("#plan", "day");
        case "prev": case "next": return navigate(routeFor("plan", localDay(day, act === "prev" ? -7 : 7)), "week");
      }
      refresh();
    } catch (err) {
      toast(err.message || "未能更新内容计划", { tone: "error" });
    }
  }
  button.addEventListener("click", () => navigate(routeFor("plan", selected)));
  for (const host of [home, heat, page]) host?.addEventListener("click", act);
  for (const host of [heat, page]) if (host) bindHeatmap(host);
  globalThis.chrome?.storage?.onChanged?.addListener((changes, area) => {
    if (area === "local" && changes[CONTENT_PLAN_KEY]) return sync();
  });
  document.addEventListener("visibilitychange", () => { if (!document.hidden) sync(); });
  window.addEventListener("focus", () => refresh(true));
  sync();
  return updateSources;
}

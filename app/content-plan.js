/** 墨川 — 首页内容计划。点击入口才渲染周日历、复盘和编辑表单。 */
import {
  CONTENT_PLAN_KEY, REVIEW_METRICS, REVIEW_PERIODS, compareReviews, loadContentPlan,
  planReminders, reminderStatus, saveContentItem
} from "../shared/content-plan.js";
import { KIND_LABEL } from "../shared/kinds.js";
import { escapeHtml as esc, formatCount, formatWhen } from "../shared/text.js";
import { loadPushHistory } from "../shared/push-history.js";
import { localDay, weekDays } from "./content-plan-calendar.js";
import { editContentItem, planSources, sourceKey } from "./content-plan-form.js";
import { openModal, modalOpen } from "./push-dialog.js";
import { openAppPage } from "./nav.js";
import { toast } from "./delete-undo.js";

const STATUS = { upcoming: "未到期", due: "已到期", missed: "已错过", done: "已处理" };
const PAGES = { article: "editor.html", photo: "photo.html", collect: "collect.html" };
const dateLabel = (time, year = false) => {
  const d = new Date(time);
  return `${year ? `${d.getFullYear()} 年 ` : ""}${d.getMonth() + 1} 月 ${d.getDate()} 日`;
};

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
function itemTitle(item, sources) {
  const { source } = item;
  const linked = source && sources.has(sourceKey(source));
  const query = source?.kind === "collect" ? "id" : "doc";
  const title = linked ? `<a data-act="open" data-key="${item.id}" href="${PAGES[source.kind]}?${query}=${encodeURIComponent(source.id)}"
    title="${source.kind === "collect" ? "查看素材" : "打开文稿"}">${esc(item.title)}</a>` : esc(item.title);
  return `<div class="plan-item-title"><b>${title}</b>
    <span class="plan-note">${esc(item.platform)} · ${KIND_LABEL[item.kind]}${source && !linked ? " · 关联内容不在列表中" : ""}</span></div>`;
}

function calendar(state, plan, sources, now) {
  const { day, scope } = state;
  const days = weekDays(day);
  const today = localDay(now);
  const end = localDay(days[6], 1);
  const week = plan.schedules.filter((s) => s.remindAt >= days[0] && s.remindAt < end);
  const { due } = planReminders(plan.schedules, now);
  const rows = scope === "due" ? due : scope === "day" ? week.filter((s) => localDay(s.remindAt) === day) : week;
  const heading = scope === "due" ? "所有到期日程" : scope === "day" ? dateLabel(day) : "整周日程";
  const summaries = new Map(plan.reviews.filter((r) => r.scheduleId).map((r) => [r.scheduleId, r]));
  const slots = days.map((date, i) => {
    const scheduled = week.filter((s) => localDay(s.remindAt) === date);
    const count = scheduled.length;
    const pending = scheduled.filter((s) => !s.done).length;
    const weekday = `周${"一二三四五六日"[i]}`;
    return `<button type="button" data-act="day" data-key="${i}" aria-pressed="${scope === "day" && date === day}"
      ${today === date ? 'aria-current="date"' : ""} aria-label="${dateLabel(date)}${weekday}，${count} 项，${pending} 项未处理">
      <span>${today === date ? "今天" : weekday}</span><b>${new Date(date).getDate()}</b>
      <small class="${pending ? "has-items" : ""}">${count ? `${count} 项` : "—"}</small></button>`;
  });
  const list = rows.sort((a, b) => a.remindAt - b.remindAt).map((s) => {
    const status = reminderStatus(s, now);
    return `<li class="plan-item">
      <div class="plan-time"><time>${formatWhen(s.remindAt, { time: "always", now })}</time>
        <span class="tag" data-status="${status}">${STATUS[status]}</span></div>
      ${itemTitle(s, sources)}
      <div class="plan-actions">
        <button class="btn tiny" data-act="toggle" data-key="${s.id}">${s.done ? "恢复提醒" : "标为已处理"}</button>
        <button class="btn tiny" data-act="log" data-key="${s.id}">${summaries.has(s.id) ? "编辑复盘" : "记复盘"}</button>
        <button class="btn tiny" data-act="edit" data-key="${s.id}">编辑日程</button>
      </div></li>`;
  }).join("");
  const showYear = new Date(days[0]).getFullYear() !== new Date(days[6]).getFullYear();
  return `
    <div class="plan-toolbar">
      <h3>${dateLabel(days[0], true)} 至 ${dateLabel(days[6], showYear)}</h3>
      <div class="plan-actions"><button class="btn tiny" data-act="prev">上周</button>
        <button class="btn tiny" data-act="today">今天</button><button class="btn tiny" data-act="next">下周</button></div>
    </div>
    <div class="plan-week" role="group" aria-label="选择日期">${slots.join("")}</div>
    <div class="plan-toolbar">
      <h3 aria-live="polite">${heading} · ${rows.length} 项</h3>
      <div class="plan-actions">
        ${scope === "week" ? "" : '<button class="btn tiny" data-act="week">查看整周</button>'}
        ${due.length && scope !== "due" ? `<button class="btn tiny plan-due" data-act="due">查看全部到期 · ${due.length} 项</button>` : ""}
      </div>
    </div>
    ${list ? `<ul class="plan-list">${list}</ul>` : scope === "due" ? empty("到期日程已全部处理", "查看整周可继续安排日程") :
      empty(scope === "week" ? "这一周还没有日程" : "这一天还没有日程", "添加日程后，墨川会在你选的时间提醒你")}`;
}

function reviewView(state, plan, sources) {
  if (!plan.reviews.length) return empty("还没有复盘记录", "发布后可手工记录链接、发布时间和两个时点的数据");
  const { period, by } = state;
  const groups = compareReviews(plan.reviews, period, by);
  const metricLabels = Object.entries(REVIEW_METRICS);
  const summary = groups.map((g) => `<tr>
    <th scope="row">${by === "kind" ? KIND_LABEL[g.label] : esc(g.label)}<small>${g.count} 项作品</small></th>
    ${metricLabels.map(([key]) => {
      const { average, count } = g.stats[key];
      return `<td>${count ? `${formatCount(Math.round(average * 10) / 10)}<small>${count} 项</small>` : "无数据"}</td>`;
    }).join("")}</tr>`).join("");
  const list = [...plan.reviews].sort((a, b) => b.publishedAt - a.publishedAt).map((r) => `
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
  return `<div class="plan-toolbar">
      ${segments("by", { platform: "按平台", kind: "按内容类型" }, by, "比较方式")}
      ${segments("period", REVIEW_PERIODS, period, "发布后的统计时点")}
    </div>
    <p class="plan-note">每项作品的平均值，下方标出参与计算的作品数。留空不计，0 计入。</p>
    <table class="plan-comparison" aria-label="发布后 ${REVIEW_PERIODS[period]} 的平均值">
      <thead><tr><th scope="col">${by === "kind" ? "内容类型" : "平台"}</th>
      ${metricLabels.map(([, text]) => `<th scope="col">${text}</th>`).join("")}</tr></thead>
      <tbody>${summary}</tbody>
    </table>
    <h3 aria-live="polite">发布后 ${REVIEW_PERIODS[period]} · ${plan.reviews.length} 项作品</h3>
    <ul class="plan-list">${list}</ul>`;
}

function openPlanner({ read, update, history, closed }) {
  const now = Date.now();
  const state = { group: "schedules", scope: "week", day: localDay(now), period: "h24", by: "platform" };
  const monday = weekDays(now)[0];
  if (read().plan.schedules.some((s) => !s.done && s.remindAt < monday)) state.scope = "due";
  const body = document.createElement("div");
  const note = document.createElement("span");
  let editing = false;
  let addButton;

  function render() {
    if (editing) return;
    const focus = body.contains(document.activeElement) && document.activeElement.dataset;
    const { plan, sources } = read();
    const review = state.group === "reviews";
    note.textContent = review ? "数据由你手工填写，仅保存在本机。" : "使用本地时间。浏览器关闭时不提醒，重开后可查看错过的日程。";
    if (addButton) addButton.textContent = review ? "记录复盘" : "添加日程";
    body.innerHTML = segments("group", { schedules: "周日历", reviews: "复盘" }, state.group, "内容计划视图") +
      (review ? reviewView(state, plan, sources) : calendar(state, plan, sources, Date.now()));
    if (focus) {
      const target = [...body.querySelectorAll("[data-act]")].find((el) => el.dataset.act === focus.act && el.dataset.key === focus.key);
      (target || body.querySelector('[aria-pressed="true"]')).focus({ preventScroll: true });
    }
  }

  async function edit(group, previous, schedule) {
    if (editing) return false;
    editing = true;
    try {
      const saved = await editContentItem({ group, previous, schedule, day: state.day, sources: read().sources, history });
      if (saved) {
        if (saved.fields?.remindAt) {
          state.day = localDay(saved.fields.remindAt);
          if (state.scope === "due") state.scope = "day";
        }
        if (schedule && saved.fields) state.group = "reviews";
        update(saved.plan);
      }
    } finally {
      editing = false;
      render();
    }
    return false;
  }

  body.addEventListener("click", async (e) => {
    const el = e.target.closest("[data-act]");
    if (!el || editing || e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const { act, key } = el.dataset;
    const { plan } = read();
    const row = plan[state.group].find((s) => s.id === key);
    try {
      switch (act) {
        case "open": {
          e.preventDefault();
          const { id, kind } = row.source;
          const param = kind === "collect" ? "id" : "doc";
          return await openAppPage(PAGES[kind], { query: { [param]: id }, match: (u) => u.searchParams.get(param) === id });
        }
        case "edit": return await edit(state.group, row);
        case "log": return await edit("reviews", plan.reviews.find((r) => r.scheduleId === key), row);
        case "toggle": return update(await saveContentItem("schedules", row, { ...row, done: !row.done }));
        case "group": case "by": case "period": state[act] = key; break;
        case "day": state.day = weekDays(state.day)[Number(key)]; state.scope = "day"; break;
        case "week": case "due": state.scope = act; break;
        case "today": state.day = localDay(Date.now()); state.scope = "day"; break;
        case "prev": case "next": state.day = localDay(state.day, act === "prev" ? -7 : 7); state.scope = "week"; break;
      }
      render();
    } catch (err) {
      toast(err.message || "未能更新内容计划", { tone: "error" });
    }
  });
  openModal({ title: "内容计划", size: "l", className: "plan-modal", body, footNote: note,
    buttons: [{ id: "close", label: "关闭" }, { id: "add", label: "添加日程", kind: "primary", onClick: () => edit(state.group) }],
    onOpen: ({ box }) => { addButton = box.querySelector('[data-id="add"]'); }, onClose: closed });
  return render;
}

/** 首页只读一次计划，之后在存储变化、到点或页面重新可见时更新。返回索引更新函数。 */
export function mountContentPlan(button, readRows) {
  if (!button) return () => {};
  const badge = button.querySelector('[role="status"]');
  const homeTitle = document.title;
  let plan;
  let sources = new Map();
  let render;
  let timer;
  let revision = 0;
  let opening = false;

  function refresh(notify = false) {
    window.clearTimeout(timer);
    if (!plan || !button.isConnected) return;
    const now = Date.now();
    const { due, next } = planReminders(plan.schedules, now);
    const count = due.length;
    const text = count ? `${count} 项到期` : "";
    if (notify && count && text !== badge.textContent && !document.hidden && !modalOpen()) {
      toast(`内容计划有 ${count} 项到期`, { action: { label: "查看", onClick: () => button.click() } });
    }
    if (text !== badge.textContent) {
      badge.textContent = text;
      document.title = count ? `（${text}）${homeTitle}` : homeTitle;
    }
    render?.();
    // 首页留在前台时也要跨分钟、跨日更新，后台休眠后则在重新可见时核对。
    let wake = next;
    if (render) {
      wake = Math.min(wake || Infinity, localDay(now, 1));
      for (const s of due) if (s.remindAt + 60000 > now) wake = Math.min(wake, s.remindAt + 60000);
    }
    if (wake) timer = window.setTimeout(() => refresh(true), Math.min(wake - now, 2147483647));
  }

  function update(next) {
    revision++;
    plan = next;
    refresh();
  }
  async function reload() {
    const start = ++revision;
    const data = await loadContentPlan();
    if (revision === start) update(data);
  }
  const sync = () => reload().catch(() => {}); // 读取失败时保留现有提示，点击入口后展示错误
  button.addEventListener("click", async () => {
    if (render || opening) return;
    opening = true;
    try {
      const [, history, rows] = await Promise.all([reload(), loadPushHistory(), readRows()]);
      sources = planSources(rows);
      render = openPlanner({ read: () => ({ plan, sources }), update, history,
        closed() { render = null; sources.clear(); refresh(); } });
      refresh();
    } catch (err) {
      toast(`无法打开内容计划，${err.message || "请稍后再试"}`, { tone: "error" });
    } finally {
      opening = false;
    }
  });
  globalThis.chrome?.storage?.onChanged?.addListener((changes, area) => {
    if (area === "local" && changes[CONTENT_PLAN_KEY]) sync();
  });
  document.addEventListener("visibilitychange", () => { if (!document.hidden) sync(); });
  window.addEventListener("focus", () => refresh(true));
  sync();
  return (rows) => {
    if (!render) return;
    sources = planSources(rows);
    render();
  };
}

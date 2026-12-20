/** 首页摘要和独立计划页共用本地周历、发布记录和键盘操作。 */
import { KIND_LABEL } from "../shared/kinds.js";
import { escapeHtml as esc, formatClock, formatWhen } from "../shared/text.js";
import { dateLabel, localDay, weekDays, weekday } from "./content-plan-calendar.js";

export const addIcon = '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-linecap="round" aria-hidden="true"><path d="M8 2.5v11M2.5 8h11"/></svg>';

/** 同步其他窗口或切换日期时，还原当前控件的键盘焦点。 */
export function replaceView(host, html) {
  const focus = host.contains(document.activeElement) && document.activeElement.dataset;
  host.innerHTML = html;
  if (!focus) return;
  const same = [...host.querySelectorAll("[data-act]")].find((el) => el.dataset.act === focus.act && el.dataset.key === focus.key);
  (same || host.querySelector('[aria-pressed="true"], [tabindex="0"], button'))?.focus({ preventScroll: true });
}

export function weekStrip(days, schedules, today, selected, mini = false) {
  const slots = days.map((date, i) => {
    const scheduled = schedules.filter((s) => localDay(s.remindAt) === date);
    const count = scheduled.length;
    const pending = scheduled.filter((s) => !s.done).length;
    const label = `${dateLabel(date)}${weekday(date)}，${count} 项日程，${pending} 项未处理`;
    return `<button type="button" data-act="${mini ? "select" : "day"}" data-key="${i}" aria-pressed="${date === selected}"
      ${today === date ? 'aria-current="date"' : ""} aria-label="${label}" title="${label}">
      <span>${today === date ? "今天" : weekday(date)}</span><b>${new Date(date).getDate()}</b>
      ${mini ? `<i class="${count ? "has-items" : ""}"></i>` : `<small>${count ? `${count} 项` : "—"}</small>`}</button>`;
  });
  return `<div class="${mini ? "plan-mini-week" : "plan-week"}" role="group" aria-label="选择日期">${slots.join("")}</div>`;
}

function agenda(rows, day, now) {
  const slots = rows.slice(0, 2).map((s) => {
    const status = s.done ? " · 已处理" : s.remindAt <= now ? " · 已到期" : "";
    return `<button class="plan-slot" type="button" data-act="slot" data-key="${s.id}">
      <time>${formatClock(s.remindAt)}</time><span><b>${esc(s.title)}</b>
      <small>${esc(s.platform)} · ${KIND_LABEL[s.kind]}${status}</small></span></button>`;
  });
  return `<div class="plan-agenda" aria-live="polite">${slots.join("") || '<p>当天没有日程</p>'}
    ${rows.length > 2 ? `<button class="plan-link" type="button" data-act="show-day" data-key="${day}">另有 ${rows.length - 2} 项</button>` : ""}</div>`;
}

/** 保留入口按钮和它的实时提醒，更新时不替换由首页管理的其他控件。 */
export function mountSummary(button) {
  const date = document.createElement("div");
  date.className = "plan-date";
  const body = document.createElement("div");
  body.className = "plan-summary-body";
  button.before(date);
  button.after(body);
  return (schedules, day, now, due, next) => {
    const today = localDay(now);
    const days = weekDays(today);
    const week = schedules.filter((s) => s.remindAt >= days[0] && s.remindAt < localDay(days[6], 1));
    const rows = week.filter((s) => localDay(s.remindAt) === day).sort((a, b) => a.remindAt - b.remindAt);
    const first = due.reduce((earliest, s) => !earliest || s.remindAt < earliest.remindAt ? s : earliest, null) ||
      schedules.find((s) => !s.done && s.remindAt === next);
    const compact = first ? `${formatWhen(first.remindAt, { now, time: "always" }).replace(/^今天 /, "")} · ${esc(first.title)}` : "暂无待办日程";
    date.innerHTML = `<b>${dateLabel(day)}</b> ${weekday(day)}`;
    replaceView(body, `${weekStrip(days, week, today, day, true)}${agenda(rows, day, now)}
      <button type="button" class="plan-compact" data-act="show-day" data-key="${first ? localDay(first.remindAt) : today}">
        <b>${compact}</b><small>${due.length ? `${due.length} 项到期` : "内容计划"} · ${dateLabel(today)} ${weekday(today)}</small></button>
      <button type="button" class="btn plan-quick-add" data-act="quick-add" aria-label="添加日程" aria-haspopup="dialog">${addIcon}<span>添加日程</span></button>`);
  };
}

const HEAT_HINT = "近 16 周 · 仅含手填复盘";

export function heatmap({ days, today, counts, total }, home, selected) {
  if (!total) return "";
  const reviewLink = '<button type="button" class="plan-link plan-arrow" data-act="reviews">复盘</button>';
  if (home && counts.size < 7) {
    return `<div class="plan-toolbar plan-sparse"><span>近 16 周已记录 ${total} 次发布</span>${reviewLink}</div>`;
  }
  const months = [...new Set(days.filter((day) => day <= today).map((day) => new Date(day).getMonth() + 1))];
  const focus = days.includes(selected) && selected <= today ? selected : Math.max(...counts.keys());
  const cells = days.map((day) => {
    if (day > today) return '<i aria-hidden="true"></i>';
    const n = counts.get(day) || 0;
    const label = `${dateLabel(day)} · ${n ? `${n} 条记录` : "暂无记录"}`;
    return `<button type="button" class="plan-cell" data-act="heat" data-key="${day}" data-level="${Math.min(n, 4)}"
      aria-label="${label}" ${home ? "" : `aria-pressed="${day === selected}"`} tabindex="${day === focus ? 0 : -1}"></button>`;
  });
  return `<div class="plan-heat">
    ${home ? `<div class="plan-toolbar"><h2>发布记录</h2>${reviewLink}</div>` : ""}
    <div class="plan-months" aria-hidden="true">${months.map((m) => `<span>${m} 月</span>`).join("")}</div>
    <div class="plan-heat-line"><div class="plan-axis" aria-hidden="true">${["一", "", "三", "", "五", "", "日"].map((d) => `<span>${d}</span>`).join("")}</div>
      <div role="group" class="plan-grid" aria-label="近 16 周的手填发布记录，使用方向键选择日期">${cells.join("")}</div></div>
    <div class="plan-toolbar"><span class="plan-heat-hint">${HEAT_HINT}</span>
      <span class="plan-legend" aria-label="每天发布 0、1、2、3、4 条及以上">少${[0, 1, 2, 3, 4].map((n) => `<i class="plan-cell" data-level="${n}"></i>`).join("")}多</span></div>
  </div>`;
}

/** 两个视图各只有一个可 Tab 到达的格子。方向键按纵向一天、横向一周移动。 */
export function bindHeatmap(host) {
  function describe(event) {
    const cell = event.target;
    if (cell.dataset.act !== "heat") return;
    const grid = cell.parentElement;
    const hint = grid.closest(".plan-heat").querySelector(".plan-heat-hint");
    if (event.type === "focusin") {
      grid.querySelector('[tabindex="0"]').tabIndex = -1;
      cell.tabIndex = 0;
    }
    const reset = event.type === "mouseout" || event.type === "focusout";
    const target = reset ? grid.querySelector(":focus") : cell;
    hint.textContent = target?.getAttribute("aria-label") || HEAT_HINT;
  }
  for (const type of ["focusin", "focusout", "mouseover", "mouseout"]) host.addEventListener(type, describe);
  host.addEventListener("keydown", (e) => {
    if (e.target.dataset.act !== "heat") return;
    const delta = { ArrowUp: -1, ArrowDown: 1, ArrowRight: 7, ArrowLeft: -7 }[e.key];
    if (!delta) return;
    e.preventDefault();
    const grid = e.target.parentElement;
    const day = localDay(Number(e.target.dataset.key), delta);
    grid.querySelector(`[data-key="${day}"]`)?.focus();
  });
}

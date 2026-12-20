/** 墨川 — 日历和 datetime-local 控件共用本地时间，跨夏令时按日历日加减。 */
import { formatClock } from "../shared/text.js";

export function localDay(time, offset = 0) {
  const d = new Date(time);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + offset).getTime();
}

/** 周一至周日各自的起点。 */
export function weekDays(time) {
  const index = (new Date(time).getDay() + 6) % 7;
  return Array.from({ length: 7 }, (_, i) => localDay(time, i - index));
}

export function dateLabel(time, year = false) {
  const d = new Date(time);
  return `${year ? `${d.getFullYear()} 年 ` : ""}${d.getMonth() + 1} 月 ${d.getDate()} 日`;
}

export const weekday = (time) => `周${"日一二三四五六"[new Date(time).getDay()]}`;

/** 当前周在最右列。每格都从本地日期推算，避免夏令时切换后把两个周日算作同一天。 */
export function reviewCalendar(reviews, now) {
  const today = localDay(now);
  const start = localDay(weekDays(today)[0], -15 * 7);
  const days = Array.from({ length: 16 * 7 }, (_, i) => localDay(start, i));
  const counts = new Map();
  let total = 0;
  // 读入时 cleanContentPlan 已按 id 去重，同一作品在不同平台的两条记录分别计数。
  for (const { publishedAt } of reviews) {
    if (publishedAt < start || publishedAt > now) continue;
    const day = localDay(publishedAt);
    counts.set(day, (counts.get(day) || 0) + 1);
    total++;
  }
  return { days, counts, total, today };
}

export function planRoute(route) {
  const match = /^#(plan|reviews)(?:\?day=(-?\d+))?$/.exec(route);
  if (!match) return null;
  const at = Number(match[2]);
  if (match[2] && (!Number.isSafeInteger(at) || at < -86400000 || at >= Date.UTC(10000, 0, 1))) return null;
  return { group: match[1] === "plan" ? "schedules" : "reviews", day: match[2] ? localDay(at) : null };
}

export function localInput(time) {
  const d = new Date(time);
  const pad = (value) => String(value).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${formatClock(d)}`;
}

/** 回读核对，避免把夏令时跳过的钟点悄悄推迟一小时。回拨时保留未改动的原时间。 */
export function readLocalInput(text, original) {
  if (original && text === localInput(original)) return original;
  const time = new Date(text).getTime();
  return Number.isFinite(time) && time > 0 && text === localInput(time) ? time : null;
}

export function defaultReminder(day, now = Date.now()) {
  if (localDay(day) === localDay(now)) return now - now % 60000 + 30 * 60000;
  const date = new Date(day);
  date.setHours(9, 0, 0, 0);
  return date.getTime();
}

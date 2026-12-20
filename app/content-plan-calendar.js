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
  if (day === localDay(now)) return now - now % 60000 + 30 * 60000;
  const date = new Date(day);
  date.setHours(9, 0, 0, 0);
  return date.getTime();
}

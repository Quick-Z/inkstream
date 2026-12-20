/**
 * 墨川 — 在后台模块顶层调用一次 initContentPlanAlarms()。
 * 只排下一次提醒，错过的按原时间计算。退出浏览器后不执行任何操作，重开时重新计数。
 * 不依赖首页常驻，不申请系统通知权限，不开标签页，不在工具栏显示稿件内容。
 */
import { CONTENT_PLAN_KEY, loadContentPlan, planReminders } from "./content-plan.js";
import { paintActionBadge } from "./update-check.js";

const ALARM = "inkstream-content-plan";
const TITLE_PREFIX = "墨川 · 内容计划";

async function showReminder(count) {
  const action = chrome.action;
  if (action?.setTitle && action.getTitle) {
    const old = await action.getTitle({});
    if (!count && !old.startsWith(TITLE_PREFIX)) return;
    const title = count ? `${TITLE_PREFIX}有 ${count} 项到期，请在首页查看` : chrome.runtime.getManifest().action.default_title;
    if (title !== old) await action.setTitle({ title });
  }
  // 推送回执、到期数字和更新红点的优先级由同一处决定。
  await paintActionBadge();
}

async function syncReminders() {
  const [plan, alarm] = await Promise.all([loadContentPlan(), chrome.alarms.get(ALARM)]);
  const { due, next } = planReminders(plan.schedules);
  if (next && next !== alarm?.scheduledTime) await chrome.alarms.create(ALARM, { when: next });
  if (!next && alarm) await chrome.alarms.clear(ALARM);
  await showReminder(due.length);
}

export function initContentPlanAlarms() {
  let pending = Promise.resolve();
  const sync = () => {
    pending = pending.then(syncReminders).catch((err) => console.warn("内容计划提醒更新失败", err));
    return pending;
  };
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes[CONTENT_PLAN_KEY]) return sync();
  });
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === ALARM) return sync();
  });
  chrome.runtime.onStartup.addListener(sync);
  chrome.runtime.onInstalled.addListener(sync);
  return sync();
}

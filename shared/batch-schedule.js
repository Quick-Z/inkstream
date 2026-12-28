/** 开发者版：后台按本地时间启动批量采集；运行器在隐藏后台页面里，不需要打开墨川界面。 */
import { CONFIG_KEY, addLog, hasEnabledPlatforms, normalizeConfig, normalizeSchedule } from "./batch-config.js";

const ALARM = "inkstream-batch-daily";
// session 在后台休眠时保留，退出浏览器后清空。重开浏览器只排下次，不补跑关机期间的任务。
const NEXT_KEY = "inkstream:batch-next";

function atLocalTime(now, time, daysAhead) {
  const [hour, minute] = time.split(":").map(Number);
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + daysAhead, hour, minute).getTime();
}

async function hasRegularWindow() {
  try {
    const windows = await chrome.windows.getAll({ windowTypes: ["normal"] });
    return (windows || []).some((win) => !win.incognito && Number.isInteger(win.id) && win.id >= 0);
  } catch {
    return false;
  }
}

export function initBatchSchedule(startBatch) {
  let pending = Promise.resolve();
  async function syncSchedule() {
    const [local, session, alarm] = await Promise.all([
      chrome.storage.local.get(CONFIG_KEY),
      chrome.storage.session.get(NEXT_KEY),
      chrome.alarms.get(ALARM)
    ]);
    const { enabled, time } = normalizeSchedule(local[CONFIG_KEY]?.schedule);
    const planned = session[NEXT_KEY];
    if (!enabled) {
      if (alarm) await chrome.alarms.clear(ALARM);
      if (planned) await chrome.storage.session.remove([NEXT_KEY]);
      return;
    }

    // 一次只排一个闹钟。跨夏令时也按次日的钟点计算，不能直接加 24 小时。
    const now = new Date();
    const todayAt = atLocalTime(now, time, 0);
    const next = todayAt > now.getTime() ? todayAt : atLocalTime(now, time, 1);
    if (alarm?.scheduledTime !== next) await chrome.alarms.create(ALARM, { when: next });
    if (planned === next) return;
    // 先记下次再启动。闹钟唤醒后台时，启动检查和 onAlarm 可能紧挨着发生。
    await chrome.storage.session.set({ [NEXT_KEY]: next });
    if (planned !== todayAt || todayAt > now.getTime()) return;
    const config = normalizeConfig(local[CONFIG_KEY]);
    if (!hasEnabledPlatforms(config)) return;
    // 后台模式要在普通浏览器窗口里建折叠标签组；一个窗口都没有时不能为了定时任务另弹窗口。
    if (config.quiet && !(await hasRegularWindow())) {
      await addLog({ platform: "", status: "skipped", title: "定时采集", reason: "没有打开的普通浏览器窗口，已跳过本次后台采集" });
      return;
    }
    try {
      const res = typeof startBatch === "function" ? await startBatch(config, { scheduled: true }) : { ok: false, error: "后台采集未接入" };
      if (!res?.ok) {
        const reason = res?.running ? "上一次采集还在运行，本次定时采集已跳过" : `定时采集没有启动：${res?.error || "后台没有响应"}`;
        await addLog({ platform: "", status: "skipped", title: "定时采集", reason });
      }
    } catch (error) {
      await addLog({ platform: "", status: "skipped", title: "定时采集", reason: `定时采集没有启动：${String(error?.message || error)}` });
    }
  }
  const sync = () => {
    pending = pending.then(syncSchedule).catch((error) => console.warn("定时采集调度失败", error));
    return pending;
  };
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes[CONFIG_KEY]) sync();
  });
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === ALARM) sync();
  });
  chrome.runtime.onStartup.addListener(sync);
  chrome.runtime.onInstalled.addListener(sync);
  return sync();
}

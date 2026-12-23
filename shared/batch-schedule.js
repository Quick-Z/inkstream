/** 开发者版：后台负责按本地时间唤起批量页，实际采集仍由批量页持锁执行。 */
import { CONFIG_KEY, TRIGGER_KEY, addLog, hasRemaining, loadDay, normalizeConfig, normalizeSchedule } from "./batch-config.js";

const ALARM = "inkstream-batch-daily";
// session 在后台休眠时保留，退出浏览器后清空。重开浏览器只排下次，不补跑关机期间的任务。
const NEXT_KEY = "inkstream:batch-next";

function atLocalTime(now, time, daysAhead) {
  const [hour, minute] = time.split(":").map(Number);
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + daysAhead, hour, minute).getTime();
}

async function openController(quiet) {
  const url = chrome.runtime.getURL("app/batch.html");
  const tabs = await chrome.tabs.query({ windowType: "normal", url: url + "*" });
  const ready = tabs.filter((tab) => !tab.incognito && !tab.discarded && !tab.frozen &&
    !tab.pendingUrl && tab.url?.split(/[?#]/)[0] === url);
  if (ready.length) return ready.find((tab) => tab.active) || ready[0];

  const windows = await chrome.windows.getAll({ windowTypes: ["normal"] });
  const regular = windows.filter((win) => !win.incognito && Number.isInteger(win.id) && win.id >= 0);
  const win = regular.find((win) => win.focused) || regular[0];
  if (win) return chrome.tabs.create({ windowId: win.id, url, active: false });
  // macOS 关掉最后一个窗口后闹钟仍可能触发。后台模式不得为控制页另开窗口。
  if (quiet) return null;
  const created = await chrome.windows.create({ type: "normal", url, focused: false });
  return created.tabs[0];
}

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
    if (planned) await chrome.storage.session.remove([NEXT_KEY, TRIGGER_KEY]);
    return;
  }

  // 一次只排一个闹钟。跨夏令时也按次日的钟点计算，不能直接加 24 小时。
  const now = new Date();
  const todayAt = atLocalTime(now, time, 0);
  const next = todayAt > now.getTime() ? todayAt : atLocalTime(now, time, 1);
  if (alarm?.scheduledTime !== next) await chrome.alarms.create(ALARM, { when: next });
  if (planned === next) return;
  // 先记下次再开页。闹钟唤醒后台时，启动检查和 onAlarm 可能紧挨着发生。
  await chrome.storage.session.set({ [NEXT_KEY]: next });
  if (planned !== todayAt || todayAt > now.getTime()) return;
  const config = normalizeConfig(local[CONFIG_KEY]);
  if (!hasRemaining(config, await loadDay())) return;

  const tab = await openController(config.quiet);
  if (!tab) {
    await addLog({ platform: "", status: "skipped", title: "定时采集", reason: "没有打开的普通浏览器窗口，已跳过本次后台采集" });
    return;
  }
  // 只交给选中的那个标签页。先开页还是先完成页面初始化，都能接到这次请求。
  await chrome.storage.session.set({ [TRIGGER_KEY]: { tabId: tab.id, time, sentAt: Date.now() } });
}

export function initBatchSchedule() {
  let pending = Promise.resolve();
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

/** 首页内容入口共用文稿索引。任务摘要只读本机配置和最近一次进度，打开入口不执行任务。 */
import { entryGroups, arrowIcon } from "./entries.js";
import { escapeAttr } from "../shared/text.js";
import { accountById } from "../shared/accounts.js";
import { PLATFORMS } from "../shared/platforms.js";
import { platformName } from "../shared/job.js";
/* @dev-only */
import { CONFIG_KEY, DAY_KEY, LIVE_KEY, lastRunProgress, loadConfig, loadDay } from "../shared/batch-config.js";
import { effectiveRule, operationConfig, words, fold } from "./operations-rules.js";
import { OPERATIONS_JOB, operationsActive } from "../shared/operations-schedule.js";
import { platformIcon } from "../shared/brand-icons.js";
/* @end-dev-only */

function platforms(entry) {
  return escapeAttr(entry.plats.map(id => accountById(id)?.short || PLATFORMS[id]?.label || platformName(id)).join("、"));
}

/* @dev-only */
export function taskTotals(config, counts) {
  let done = 0, target = 0;
  for (const [id, rule] of Object.entries(config.platforms)) {
    if (!rule.enabled) continue;
    target += rule.perRun;
    done += Math.min(rule.perRun, Math.max(0, Number(counts[id]) || 0));
  }
  return { done, target };
}

// 后台隐藏页面把当前是否在运行写进 LIVE_KEY；批量页关掉以后这里的「采集中」仍会保留。
async function batchRunning() {
  try {
    const got = await globalThis.chrome?.storage?.local?.get?.(LIVE_KEY);
    return !!(got && got[LIVE_KEY] && got[LIVE_KEY].running);
  } catch { return false; }
}

function mountTasks(host, tasks) {
  host.innerHTML = tasks.map(entry => `
    <a class="entry" data-entry="${entry.key}" href="${entry.href}" title="${entry.label} · ${platforms(entry)}">
      <span class="entry-title">${entry.label}${arrowIcon()}</span>
      <span class="entry-note">${entry.note}</span>
      <span class="task-detail"></span>
    </a>`).join("");
  const batch = host.querySelector('[data-entry="batch"] .task-detail');
  const operations = host.querySelector('[data-entry="operations"] .task-detail');
  const settingsKey = "inkstream:operations";
  let revision = 0;
  let batchRefreshTimer;
  async function refreshBatch() {
    const seq = ++revision;
    try {
      const [config, day, running] = await Promise.all([loadConfig(), loadDay(), batchRunning()]);
      if (seq !== revision || !batch.isConnected) return;
      const last = lastRunProgress(config.platforms, day);
      const { done, target } = taskTotals(config, last.counts);
      // 运行器在隐藏后台页面里；只在运行时复查，浏览器被关掉或扩展重载后恢复「上次采集」。
      window.clearTimeout(batchRefreshTimer);
      if (running && !document.hidden) batchRefreshTimer = window.setTimeout(refreshBatch, 2000);
      if (target) {
        const text = last.targets ? `${running ? "采集中" : "上次采集"} <b>${done} / ${target}</b> 条`
          : `每次采集 <b>${target}</b> 条`;
        batch.innerHTML = `<span>${text}</span><span class="task-track"><i></i></span>`;
        batch.querySelector("i").style.width = `${done / target * 100}%`;
      } else batch.textContent = "选择采集平台";
    } catch { batch.textContent = "查看采集进度"; }
  }
  async function refreshOperations() {
    try {
      const data = await globalThis.chrome?.storage?.local?.get(OPERATIONS_JOB);
      const job = data?.[OPERATIONS_JOB];
      if (operationsActive(job)) {
        operations.textContent = job.status === "running" ? "后台执行中 · 请保持浏览器开启" : "等待执行 · 请保持浏览器开启";
        return;
      }
      if (job?.status === "error") {
        operations.textContent = "任务已停止 · 查看原因";
        return;
      }
      const cfg = operationConfig(JSON.parse(localStorage.getItem(settingsKey) || "null"));
      const ids = Object.keys(cfg.platforms).filter(id => cfg.platforms[id].enabled);
      const keywords = new Set(ids.flatMap(id => words(effectiveRule(cfg, id).keywords).map(fold)));
      const icons = ids.map(id => platformIcon(id, 18)).join("");
      const note = !ids.length ? "选择运营平台" : !keywords.size ? "设置关键词" : `${ids.length} 个平台 · ${keywords.size} 个关键词`;
      operations.innerHTML = `<span class="entry-plat">${icons}</span><span>${note}</span>`;
    } catch { operations.textContent = "查看运营规则"; }
  }
  function refresh() {
    refreshBatch();
    refreshOperations();
  }
  globalThis.chrome?.storage?.onChanged?.addListener((changes, area) => {
    if (area === "local" && (changes[CONFIG_KEY] || changes[DAY_KEY] || changes[LIVE_KEY])) refreshBatch();
    if (area === "local" && changes[OPERATIONS_JOB]) refreshOperations();
  });
  window.addEventListener("storage", e => {
    if (e.key === settingsKey || e.key === null) refreshOperations();
  });
  function midnight() {
    const next = new Date();
    next.setHours(24, 0, 0, 0);
    window.setTimeout(() => { refreshBatch(); midnight(); }, next.getTime() - Date.now() + 50);
  }
  midnight();
  document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
  refresh();
}
/* @end-dev-only */

export function mountHomeDashboard() {
  const { content, tasks } = entryGroups();
  const box = document.getElementById("entries");
  box.classList.toggle("is-primary", tasks.length === 0);
  box.innerHTML = content.map(entry => `
    <a class="home-tool" data-entry="${entry.key}" href="${entry.href}" title="${entry.label} · ${platforms(entry)}">
      <span class="tool-icon" aria-hidden="true"></span>
      <span class="tool-text"><b>${entry.label}</b><span>${entry.note}</span></span>
    </a>`).join("");
  /* @dev-only */
  mountTasks(document.getElementById("home-tasks"), tasks);
  /* @end-dev-only */
  return counts => {
    const labels = {
      collect: counts.posts ? `${counts.posts} 条素材` : "采集与整理",
      long: counts.articles ? "继续写作" : "新建长文",
      photo: counts.photos ? "继续编辑" : "新建图文",
      video: counts.videos ? "1 份草稿" : "选择视频"
    };
    for (const item of box.children) {
      const key = item.dataset.entry;
      const entry = content.find(entry => entry.key === key);
      const label = labels[key];
      item.querySelector(".tool-text span").textContent = label;
      item.setAttribute("aria-label", `${entry.label} · ${label}`);
    }
  };
}

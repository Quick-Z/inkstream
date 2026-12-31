/** 开发者版运营调度。闹钟只负责唤醒，窗口、额度和停止状态每次从本机重新读取。 */
import { operationConfig, operationPlan } from "../app/operations-rules.js";
import { runOperations } from "../app/operations-run.js";
import { COMMENT_DAY, commentDay, commentConfig, generateComment } from "./operations-comment.js";

export const OPERATIONS_JOB = "inkstream:operations:job";
export const OPERATIONS_LOG = "inkstream:operations:log";
export const OPERATIONS_LOG_MAX = 200;
export const OPERATIONS_ALARM = "inkstream-operations-next";
const DAY = 86400000;

function safeAuditUrl(raw) {
  try {
    const u = new URL(String(raw || ""));
    if ((u.protocol !== "https:" && u.protocol !== "http:") || u.username || u.password) return "";
    return u.href;
  } catch {
    return "";
  }
}

function auditEntry(jobId, item, now = Date.now()) {
  if (!item || !item.platform || !item.key) return null;
  return {
    jobId: String(jobId || ""),
    platform: String(item.platform),
    key: String(item.key),
    title: String(item.title || "").slice(0, 300),
    url: safeAuditUrl(item.url),
    author: String(item.author || "").slice(0, 120),
    keyword: String(item.keyword || "").slice(0, 80),
    status: String(item.status || ""),
    browsed: !!item.browsed,
    commented: !!item.commented,
    commentText: String(item.commentText || "").slice(0, 500),
    commentReason: String(item.commentReason || "").slice(0, 200),
    reason: String(item.reason || "").slice(0, 200),
    at: Number(item.at) || now
  };
}

function at(time, now, days) {
  const date = new Date(now);
  const [h, m] = time.split(":").map(Number);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days, h, m).getTime();
}

// 采用本机日历而非固定的 UTC 偏移。夜班在凌晨开始任务时仍属于前一天的窗口。
export function operationWindow(rule, now) {
  if (!rule.workStart) return { from: now, until: now + DAY };
  const night = rule.workEnd < rule.workStart;
  const beforeEnd = now < at(rule.workEnd, now, 0);
  const offset = night ? (beforeEnd ? -1 : 0) : (beforeEnd ? 0 : 1);
  return {
    from: at(rule.workStart, now, offset),
    until: at(rule.workEnd, now, offset + Number(night))
  };
}

function period(rule, now) {
  const { from, until } = operationWindow(rule, now);
  return { rule, from, until, next: Math.max(from, now), browsed: 0, liked: 0, commented: 0, seen: [], empty: 0 };
}

function left(task) {
  return Math.max(task.rule.browseLimit - task.browsed, task.rule.likeLimit - task.liked,
    (task.commentGoal ?? task.rule.commentLimit ?? 0) - (task.commented || 0));
}

// 剩余操作分布在剩余时间中，最后留出一份余量。休眠错过的时段不集中追赶。
export function nextOperation(task, now, random = Math.random) {
  const gap = (task.until - now) / (left(task) + 1);
  return Math.min(task.until, now + Math.max(30000, Math.round(gap * (0.75 + 0.5 * random()))));
}

export function operationsActive(job) {
  return job?.status === "waiting" || job?.status === "running";
}

export function initOperationsSchedule(run = runOperations, loadAI) {
  let queue = Promise.resolve();
  let logQueue = Promise.resolve();
  let current = null;
  let stopping = false;
  const load = async () => (await chrome.storage.local.get(OPERATIONS_JOB))[OPERATIONS_JOB];
  const save = job => chrome.storage.local.set({ [OPERATIONS_JOB]: job });
  const alarm = when => chrome.alarms.create(OPERATIONS_ALARM, { when });
  function appendLog(entry) {
    if (!entry) return;
    logQueue = logQueue.then(async () => {
      const stored = await chrome.storage.local.get(OPERATIONS_LOG);
      const list = Array.isArray(stored?.[OPERATIONS_LOG]) ? stored[OPERATIONS_LOG].slice() : [];
      const idx = list.findIndex(row => row && row.jobId === entry.jobId && row.platform === entry.platform && row.key === entry.key);
      if (idx >= 0) list[idx] = entry;
      else list.push(entry);
      const trimmed = list.length > OPERATIONS_LOG_MAX ? list.slice(-OPERATIONS_LOG_MAX) : list;
      await chrome.storage.local.set({ [OPERATIONS_LOG]: trimmed });
    }).catch(() => {});
  }
  function serial(fn) {
    const result = queue.then(fn);
    queue = result.catch(() => {});
    return result;
  }

  async function finish(job, status, message = "") {
    // 结束后只留统计，不保留关键词、帖子编号、链接或正文。
    const tasks = job.tasks.map(({ rule, browsed, liked, commented, from }) => ({
      rule: { platform: rule.platform, browseLimit: rule.browseLimit, likeLimit: rule.likeLimit, commentLimit: rule.commentLimit || 0 },
      browsed, liked, commented: commented || 0, from
    }));
    await save({ id: job.id, status, tasks, message: message.replace(/https?:\/\/\S+/gi, "平台页面") });
    await chrome.alarms.clear(OPERATIONS_ALARM);
  }

  // 按本机自然日和平台共用额度。只有这个串行调度器会写入当天记录。
  async function commentService(job, rule, signal) {
    const config = await commentConfig(loadAI);
    const { platform, commentLimit } = rule;
    const daily = await commentDay();
    const previous = new Set(daily.posts[platform] || []);
    return {
      eligible: key => !previous.has(key),
      async generate(content) {
        return generateComment({ config, rule, content, signal });
      },
      async reserve(key) {
        // 生成期间可能切换了模型、清空了密钥或跨过午夜。
        const latest = await commentConfig(loadAI);
        if (JSON.stringify(latest) !== JSON.stringify(config)) throw new Error("AI 配置已变化，未发送评论");
        const day = await commentDay();
        const posts = day.posts[platform] ||= [];
        if (posts.length >= commentLimit || posts.includes(key)) return false;
        signal.throwIfAborted();
        job.pendingComment = key;
        posts.push(key);
        await chrome.storage.local.set({ [OPERATIONS_JOB]: job, [COMMENT_DAY]: day });
        return true;
      },
      async settle(key, status) {
        // 无法确认提交结果时保留占用，防止浏览器重开或用户重启任务后重复评论。
        if (status !== "commented" && status !== "skipped") return;
        delete job.pendingComment;
        if (status === "skipped") {
          const day = await commentDay();
          day.posts[platform] = (day.posts[platform] || []).filter(id => id !== key);
          await chrome.storage.local.set({ [COMMENT_DAY]: day, [OPERATIONS_JOB]: job });
        } else previous.add(key);
      }
    };
  }

  async function execute(job, task) {
    const { rule, until } = task;
    const controller = new AbortController();
    current = controller;
    const { signal } = controller;
    const remaining = left(task);
    // 很短的窗口可能容不下每帖一次闹钟，按可用时间合并为小批。
    const slots = Math.max(1, Math.floor((until - Date.now()) / 30000));
    const size = Math.ceil(remaining / slots);
    // 各项按各自进度分配，避免少量互动在一整天的前几次浏览中用完。
    const total = Math.max(rule.browseLimit, rule.likeLimit, task.commentGoal || 0);
    const fraction = (total - remaining + size) / total;
    const quota = (target, done) => Math.min(size, Math.max(0, Math.ceil(fraction * target) - done));
    const slice = {
      ...rule,
      browseLimit: quota(rule.browseLimit, task.browsed),
      likeLimit: quota(rule.likeLimit, task.liked),
      commentLimit: quota(task.commentGoal || 0, task.commented || 0)
    };
    const endTimer = setTimeout(() => controller.abort(), Math.max(0, until - Date.now()));
    // 停留期间也检查外部清理和任务状态。后台异常终止时由兜底闹钟恢复。
    const monitor = setInterval(async () => {
      const saved = await load().catch(() => null);
      if (saved?.id !== job.id || Date.now() >= until) controller.abort();
    }, 15000);
    try {
      job.status = "running";
      job.platform = rule.platform;
      await save(job);
      await alarm(Math.min(until, Date.now() + 90000));
      if (stopping || Date.now() >= until) return;
      if (slice.browseLimit && Date.now() + rule.browseMin * 1000 >= until) {
        task.next = until;
        return;
      }
      const comments = slice.commentLimit ? await commentService(job, rule, signal) : null;
      signal.throwIfAborted();
      const hits = await run({
        rules: [slice], signal, seenKeys: task.seen, maxPosts: size, until, loginWaitMs: 0, comments,
        onStatus() {},
        async beforeLike(key) {
          // 点击前写检查点。若后台在收到回执前消失，下次唤醒不自动重试。
          job.unconfirmed = key;
          await save(job);
        },
        onResult(item) {
          if (item.browsed) task.browsed++;
          if (item.status === "liked") task.liked++;
          if (item.commented) task.commented++;
          if (item.browsed || item.status === "liked" || item.commentAttempted) task.seen.push(item.key);
          if (job.unconfirmed === item.key && item.status !== "failed") delete job.unconfirmed;
          const record = auditEntry(job.id, item);
          appendLog(record);
          chrome.runtime.sendMessage({ type: "inkstream:operations-result", id: job.id, item: record || item }).catch(() => {});
        }
      });
      task.empty = hits ? 0 : task.empty + 1;
      task.next = nextOperation(task, Date.now());
    } finally {
      clearInterval(monitor);
      clearTimeout(endTimer);
      current = null;
      await logQueue;
    }
  }

  async function tick() {
    const job = await load();
    if (!operationsActive(job) || stopping) return;
    if (job.pendingComment) return finish(job, "error", "上次评论结果未确认，请先核对原帖");
    if (job.unconfirmed) return finish(job, "error", "上次点赞结果未确认，请先核对原帖");
    for (let i = 0; i < job.tasks.length; i++) {
      if (stopping) return;
      let task = job.tasks[i];
      const now = Date.now();
      if (now >= task.until && task.rule.repeat) {
        task = job.tasks[i] = period(task.rule, now);
      }
      if (task.rule.commentLimit) {
        const day = await commentDay();
        const used = day.posts[task.rule.platform]?.length || 0;
        task.commentGoal = Math.min(task.rule.commentLimit, task.commented + Math.max(0, task.rule.commentLimit - used));
      }
      if (now < task.from || now < task.next || now >= task.until || !left(task) || task.empty >= 3) continue;
      try {
        await execute(job, task);
      } catch (error) {
        if (stopping) break;
        if (job.pendingComment) return finish(job, "error", "评论结果未确认，请先核对原帖");
        if (error.message?.endsWith("本轮工作时间不足") && !job.unconfirmed) task.next = task.until;
        else if (Date.now() < task.until || job.unconfirmed) return finish(job, "error", error.message);
      }
      if (stopping) break;
      job.status = "waiting";
      delete job.platform;
      await save(job);
    }
    if (stopping) return finish(job, "stopped");
    const now = Date.now();
    const next = [];
    for (const task of job.tasks) {
      const due = Math.max(task.from, task.next);
      if (left(task) && task.empty < 3 && Math.max(now, due) < task.until) next.push(due);
      else if (task.rule.repeat) next.push(operationWindow(task.rule, task.until).from);
    }
    if (!next.length) {
      const capped = job.tasks.some(task => task.commentGoal < task.rule.commentLimit);
      return finish(job, "done", job.tasks.some(left) ? "本轮结束，部分目标未完成" : capped ? "今日评论已达上限" : "");
    }
    job.status = "waiting";
    job.next = Math.min(...next);
    await save(job);
    await alarm(job.next);
  }

  function wake() {
    return serial(async () => {
      try { await tick(); }
      catch (error) {
        const job = await load();
        if (operationsActive(job)) await finish(job, "error", "后台调度失败，请检查浏览器后重新开始");
        console.warn("运营调度失败", error);
      }
    }).catch(error => console.warn("无法保存运营任务进度", error));
  }

  function start(config) {
    return serial(async () => {
      if (operationsActive(await load())) throw new Error("已有运营任务在执行");
      const now = Date.now();
      const tasks = operationPlan(operationConfig(config)).map(rule => period(rule, now));
      if (tasks.some(task => task.rule.commentLimit)) await commentConfig(loadAI);
      const job = { id: crypto.randomUUID(), tasks, status: "waiting", next: Math.min(...tasks.map(task => task.next)) };
      await save(job);
      wake();
      return job.id;
    });
  }

  function stop(clear = false) {
    stopping = true;
    current?.abort();
    return serial(async () => {
      try {
        const job = await load();
        if (operationsActive(job)) await finish(job, "stopped");
        await chrome.alarms.clear(OPERATIONS_ALARM);
        if (clear) {
          await logQueue;
          await chrome.storage.local.remove(OPERATIONS_JOB);
          await chrome.storage.local.remove(COMMENT_DAY);
          await chrome.storage.local.remove(OPERATIONS_LOG);
        }
      } finally { stopping = false; }
    });
  }

  function dismiss(id) {
    return serial(async () => {
      await logQueue;
      const job = await load();
      if (operationsActive(job)) return;
      if (job && (!id || job.id === id)) await chrome.storage.local.remove(OPERATIONS_JOB);
      await chrome.storage.local.remove(OPERATIONS_LOG);
    });
  }

  chrome.alarms.onAlarm.addListener(event => {
    if (event.name === OPERATIONS_ALARM) return wake();
  });
  chrome.runtime.onStartup.addListener(wake);
  chrome.runtime.onInstalled.addListener(wake);
  wake();
  return { start, stop, dismiss, wake };
}

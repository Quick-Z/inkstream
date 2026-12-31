/** 运营（开发者版）。后台保存任务进度，帖子明细只留在本页。 */
import { OPERATIONS, actionSummary, effectiveRule, matchText, operationConfig, operationPlan, words } from "./operations-rules.js";
import { commentAIReady, editPlatform, openOperationPresets, ruleEditor } from "./operations-form.js";
import { OPERATIONS_JOB, OPERATIONS_LOG, operationsActive } from "../shared/operations-schedule.js";
import { platformIcon } from "../shared/brand-icons.js";
import { formatWhen } from "../shared/text.js";
import { mountIcons } from "./icons.js";
import { openAppPage } from "./nav.js";
import { bindViews } from "./task-views.js";
import { openModal } from "./push-dialog.js";
import { confirmDialog } from "./delete-undo.js";

const $ = (id) => document.getElementById(id);
const showView = bindViews($("task-views"));
const settingsKey = "inkstream:operations";
const labels = { browsed: "已浏览", liked: "已点赞", commented: "已评论", skipped: "跳过", failed: "未确认" };
const ids = Object.keys(OPERATIONS);
let config = readConfig();
let jobId;
let periodKey;
let stopping = false;
let pending = false;
let saving = 0;
let resync = false;
let filter = "all";
let counts = {};
const resultRows = new Map();

const editor = ruleEditor($("defaults"), config.defaults, (name, value) => {
  saveConfig(next => { next.defaults[name] = value; });
});

function status(text = "", tone = "") {
  $("live").textContent = text;
  $("live").dataset.tone = tone;
  $("op-welcome").hidden = !!text || !!$("results").childElementCount;
}

function controls() {
  $("defaults").disabled = pending;
  for (const field of document.querySelectorAll("#platforms input, #platforms button, #toggle-all, #use-defaults, #presets")) {
    field.disabled = pending;
  }
  $("start").hidden = pending;
  $("start").disabled = pending;
  $("stop").hidden = !pending;
  $("stop").disabled = stopping;
  $("clear").hidden = pending || !($("results").childElementCount || $("live").textContent);
}

function renderPlan() {
  const enabled = ids.filter(id => config.platforms[id].enabled);
  const shared = enabled.filter(id => config.platforms[id].useDefault);
  $("rules-title").textContent = enabled.length && !shared.length ? "总配置 · 未使用" : "总配置";
  $("scope").textContent = !enabled.length ? "请至少选择一个平台" : !shared.length ? "当前平台均已单独设置" :
    shared.length === enabled.length ? `${enabled.length} 个平台使用总配置` :
    `${shared.map(id => OPERATIONS[id].label).join("、")}使用总配置`;
  $("use-defaults").hidden = enabled.length - shared.length < 2;
  $("toggle-all").hidden = ids.length < 2 || enabled.length === ids.length;
  $("config-error").textContent = "";
  for (const row of $("platforms").children) {
    const id = row.dataset.id;
    const entry = config.platforms[id];
    const rule = effectiveRule(config, id);
    row.querySelector("input").checked = entry.enabled;
    const edit = row.querySelector(".op-edit");
    edit.hidden = !entry.enabled;
    edit.textContent = entry.useDefault ? "单独设置" : "编辑规则";
    edit.setAttribute("aria-label", `${OPERATIONS[id].label} · ${edit.textContent}`);
    const info = row.querySelector(".op-custom-info");
    info.hidden = !entry.enabled || entry.useDefault;
    info.classList.toggle("has-all-actions", rule.browse && rule.like && rule.comment);
    const summary = row.querySelector(".op-summary");
    const exclude = words(rule.exclude).join("、");
    const terms = words(rule.keywords);
    const mode = rule.matchAll && terms.length > 1 ? "全部包含 " : "";
    summary.textContent = mode + (terms.join("、") || "待填写关键词") + (exclude ? ` · 排除「${exclude}」` : "");
    const timing = rule.workHours ? `${rule.workStart}–${rule.workEnd}` : "24 小时内";
    summary.title = `${summary.textContent} · ${timing}${rule.repeat ? " · 每天重复" : ""}`;
    if (!entry.useDefault && (rule.workHours || rule.repeat)) {
      summary.textContent = [terms.join("、"), timing, rule.repeat ? "每天重复" : ""].filter(Boolean).join(" · ");
    }
    row.querySelector(".op-amount").textContent = actionSummary({
      browseLimit: rule.browse && rule.browseLimit, likeLimit: rule.like && rule.likeLimit,
      commentLimit: rule.comment && rule.commentLimit
    });
  }
  let rules;
  try { rules = operationPlan(config); }
  catch (error) {
    if (error.platform) $("config-error").textContent = error.message;
  }
  $("trial").hidden = !rules;
  $("total").textContent = "";
  $("welcome-note").textContent = "选择操作并填写关键词后，点击「开始」。";
  if (rules) {
    const browseLimit = rules.reduce((sum, rule) => sum + rule.browseLimit, 0);
    const likeLimit = rules.reduce((sum, rule) => sum + rule.likeLimit, 0);
    const commentLimit = rules.reduce((sum, rule) => sum + (rule.commentLimit || 0), 0);
    $("total").textContent = actionSummary({ browseLimit, likeLimit, commentLimit });
    $("welcome-note").textContent = commentLimit ? "点击「开始」后，将使用当前登录账号自动公开评论。" :
      likeLimit ? "点击「开始」后，将使用当前登录账号点赞。" : "本次只浏览，不会点赞。";
    trial(rules);
  }
  controls();
}

function trial(rules) {
  const title = $("sample").value.trim();
  $("verdict").replaceChildren();
  if (!title) return;
  for (const rule of rules) {
    const match = matchText(rule, title);
    const line = document.createElement("span");
    const message = !match ? "不匹配" : match.excluded ? `排除「${match.excluded}」` : `匹配「${match.keyword}」`;
    line.textContent = `${OPERATIONS[rule.platform].label} · ${message}`;
    if (match && !match.excluded) line.className = "op-hit";
    $("verdict").append(line);
  }
}

function readConfig() {
  try { return operationConfig(JSON.parse(localStorage.getItem(settingsKey))); }
  catch { return operationConfig(); }
}

function syncConfig() {
  resync = saving > 0;
  if (resync) return;
  const next = readConfig();
  if (JSON.stringify(next) === JSON.stringify(config)) return;
  config = next;
  editor.set(config.defaults);
  renderPlan();
}

async function saveConfig(change) {
  change(config);
  renderPlan();
  saving++;
  try {
    // 两个运营页可以分别编辑默认规则和平台规则，只合并本次修改的字段。
    await navigator.locks.request(`${settingsKey}:settings`, { mode: "exclusive" }, () => {
      const latest = readConfig();
      change(latest);
      localStorage.setItem(settingsKey, JSON.stringify(latest));
    });
    resync = true;
    $("save-state").textContent = "已保存";
    $("save-state").title = "设置已保存在本机";
    $("save-state").dataset.state = "ok";
  } catch {
    $("save-state").textContent = "仅本页生效，保存失败";
    $("save-state").dataset.state = "error";
    $("save-state").title = $("save-state").textContent;
  } finally {
    saving--;
    if (resync) syncConfig();
  }
}

function updatePlatforms(list, patch) {
  return saveConfig(next => {
    for (const id of list) Object.assign(next.platforms[id], patch);
  });
}

function initRules() {
  window.addEventListener("storage", (event) => {
    if (event.key === settingsKey || event.key === null) syncConfig();
  });
  for (const id of ids) {
    const adapter = OPERATIONS[id];
    const row = $("platform-row").content.firstElementChild.cloneNode(true);
    row.dataset.id = id;
    row.querySelector(".inline-plat-icon").innerHTML = platformIcon(id, 28);
    row.querySelector("b").textContent = adapter.label;
    row.querySelector("a").href = adapter.homeUrl();
    row.querySelector("a").title = `前往${adapter.label}登录`;
    const toggle = row.querySelector("input");
    toggle.setAttribute("aria-label", `开启${adapter.label}`);
    toggle.onchange = () => updatePlatforms([id], { enabled: toggle.checked });
    row.querySelector(".op-edit").onclick = () => editPlatform(id, config, patch => updatePlatforms([id], patch));
    row.querySelector(".op-inherit").onclick = () => updatePlatforms([id], { useDefault: true });
    $("platforms").append(row);
  }
  $("use-defaults").onclick = () => updatePlatforms(ids, { useDefault: true });
  $("toggle-all").onclick = () => updatePlatforms(ids, { enabled: true });
  $("sample").oninput = () => trial(operationPlan(config));
  $("help").onclick = () => openModal({
    title: "筛选说明", size: "s", body: $("help-content").content.cloneNode(true),
    buttons: [{ id: "close", label: "知道了" }]
  });
  $("presets").onclick = () => openOperationPresets(config, preset => {
    editor.set(preset.defaults);
    saveConfig(next => Object.assign(next, operationConfig(preset)));
  });
  renderPlan();
}

let jobPlatforms = [];

function syncSiteFilter() {
  const select = $("site-filter");
  const current = select.value;
  const seen = new Set(jobPlatforms);
  for (const row of resultRows.values()) {
    if (row.dataset.platform && OPERATIONS[row.dataset.platform]) seen.add(row.dataset.platform);
  }
  const platforms = [...seen].filter(id => OPERATIONS[id]);
  const existing = [...select.options].map(o => o.value).filter(Boolean);
  if (platforms.length > 1) {
    if (existing.join(",") !== platforms.join(",")) {
      select.replaceChildren(new Option("全部平台", ""));
      for (const id of platforms) select.append(new Option(OPERATIONS[id].label, id));
      select.value = platforms.includes(current) ? current : "";
    }
    select.hidden = !resultRows.size;
  } else {
    select.replaceChildren();
    select.hidden = true;
  }
}

function resetResults() {
  filter = "all";
  counts = {};
  jobPlatforms = [];
  resultRows.clear();
  $("results").replaceChildren();
  $("site-filter").replaceChildren();
  $("site-filter").hidden = $("empty").hidden = $("results").hidden = $("filters").hidden = true;
  status();
  controls();
}

// 一篇帖子可计入多项操作，「全部」按帖子去重。
function showResults(added) {
  const rows = $("results").children;
  const site = $("site-filter").value;
  if (!added) counts = {};
  for (const row of added ? [added] : rows) {
    const included = !site || site === row.dataset.platform;
    const groups = row.dataset.groups.split(" ");
    if (included) {
      for (const group of groups) counts[group] = (counts[group] || 0) + 1;
    }
    row.hidden = !included || !groups.includes(filter);
  }
  $("filters").hidden = !rows.length;
  for (const btn of $("filters").children) {
    const key = btn.dataset.filter;
    const label = key === "all" ? "全部" : labels[key];
    btn.hidden = key !== "all" && !counts[key] && key !== filter;
    btn.textContent = `${label} ${counts[key] || 0}`;
    btn.setAttribute("aria-pressed", String(key === filter));
  }
  $("results").hidden = !counts[filter];
  $("empty").hidden = !rows.length || !!counts[filter];
}

function addResult(item) {
  if (!item || !OPERATIONS[item.platform] || !item.key) return;
  const row = $("result-row").content.firstElementChild.cloneNode(true);
  const groups = new Set(["all"]);
  if (item.browsed) groups.add("browsed");
  if (item.commented) groups.add("commented");
  if (item.status) groups.add(item.status);
  row.dataset.groups = [...groups].join(" ");
  row.dataset.platform = item.platform;
  row.dataset.state = item.status || "";
  const badge = row.querySelector(".op-badge");
  badge.innerHTML = platformIcon(item.platform, 28);
  badge.setAttribute("aria-label", OPERATIONS[item.platform].label);
  badge.title = `${OPERATIONS[item.platform].label} · ${formatWhen(item.at || Date.now())}`;
  const title = row.querySelector(".op-post");
  if (item.url && /^https?:\/\//i.test(item.url)) title.href = item.url;
  else title.removeAttribute("href");
  title.textContent = item.title || item.key;
  title.title = item.title || item.key;
  row.querySelector(".op-note").textContent = [item.author, item.commentReason, item.reason,
    !item.reason && !item.commentReason && item.keyword && `命中「${item.keyword}」`].filter(Boolean).join(" · ");
  if (item.commentText) {
    const text = document.createElement("p");
    text.className = "op-comment-text";
    text.textContent = item.commentText;
    row.querySelector(".op-copy").append(text);
  }
  row.querySelector(".tag").textContent = [...groups].slice(1).map(key => labels[key]).filter(Boolean).join(" · ");
  const key = `${item.platform}:${item.key}`;
  const previous = resultRows.get(key);
  if (previous) previous.replaceWith(row);
  else $("results").append(row);
  resultRows.set(key, row);
  syncSiteFilter();
  showResults(previous ? null : row);
  $("op-welcome").hidden = true;
  controls();
}

function renderAuditLog(entries) {
  if (!Array.isArray(entries) || !entries.length) return;
  for (const item of entries) addResult(item);
}

// 浏览器后台持有任务与持久化审计日志。关掉运营页不取消，回来时可完整回查进度与互动明细。
function paintJob(job) {
  if (!job) {
    jobId = null;
    periodKey = null;
    jobPlatforms = [];
    pending = stopping = false;
    if (!resultRows.size) resetResults();
    else {
      status();
      syncSiteFilter();
      controls();
    }
    return;
  }
  const periods = job.tasks.map(task => task.from).join(",");
  if (job.id !== jobId || periodKey !== periods) {
    jobId = job.id;
    periodKey = periods;
    jobPlatforms = job.tasks.map(({ rule }) => rule.platform);
    syncSiteFilter();
  }
  pending = operationsActive(job);
  if (!pending) stopping = false;
  const summary = [];
  for (const [counter, key, label] of [["browsed", "browseLimit", "浏览"], ["liked", "likeLimit", "点赞"], ["commented", "commentLimit", "评论"]]) {
    const total = job.tasks.reduce((sum, task) => sum + (task.rule[key] || 0), 0);
    const count = job.tasks.reduce((sum, task) => sum + (task[counter] || 0), 0);
    if (total) summary.push(pending ? `${label} ${count} / ${total}` : `已${label} ${count} 条`);
  }
  const note = stopping ? "正在停止…" : job.status === "running" ? `${OPERATIONS[job.platform].label}执行中` :
    job.status === "waiting" ? `下次执行 ${formatWhen(job.next, { time: "always" })}` :
    job.status === "stopped" ? "已停止" : job.message;
  status([...summary, note].filter(Boolean).join(" · "), pending ? "busy" : job.status === "done" ? "done" : job.status === "error" ? "error" : "");
  controls();
}

async function readJob() {
  const stored = await chrome.storage.local.get([OPERATIONS_JOB, OPERATIONS_LOG]);
  paintJob(stored[OPERATIONS_JOB]);
  renderAuditLog(stored[OPERATIONS_LOG]);
}

function initSchedule() {
  if (!globalThis.chrome?.storage?.local || !chrome.runtime?.onMessage) return;
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes[OPERATIONS_JOB]) paintJob(changes[OPERATIONS_JOB].newValue);
    if (changes[OPERATIONS_LOG]) {
      const next = changes[OPERATIONS_LOG].newValue;
      if (!Array.isArray(next) || !next.length) {
        if (!pending && !jobId) resetResults();
      } else {
        renderAuditLog(next);
      }
    }
  });
  chrome.runtime.onMessage.addListener((msg, sender) => {
    if (sender.id !== chrome.runtime.id || sender.tab || msg?.type !== "inkstream:operations-result" || msg.id !== jobId) return;
    addResult(msg.item);
  });
  readJob().catch(() => status("未能读取后台任务，请刷新本页", "error"));
}

async function sendTask(action) {
  const starting = action === "start";
  if (starting === pending || stopping) return;
  if (starting) {
    try {
      if (operationPlan(config).some(rule => rule.commentLimit) && !commentAIReady()) {
        showView("task-controls");
        $("config-error").textContent = "请先到设置中配置 AI，或关闭评论";
        return;
      }
    }
    catch (error) {
      showView("task-controls");
      if (error.platform) {
        $("config-error").textContent = error.message;
        $("platforms").querySelector(`[data-id="${error.platform}"] .op-edit`).focus();
      } else if (error.field) editor.validate(true);
      else $("platforms").querySelector("input").focus();
      return;
    }
  }
  try {
    if (!globalThis.chrome?.runtime?.sendMessage) throw new Error("请在墨川开发者版扩展中使用运营功能");
    pending = true;
    stopping = !starting;
    controls();
    if (starting) {
      showView("task-results");
      $("stop").focus();
    }
    status(starting ? "正在安排后台任务…" : "正在停止…", "busy");
    const result = await chrome.runtime.sendMessage({ type: `inkstream:operations-${action}`, config: starting ? config : undefined });
    if (!result?.ok) throw new Error(result?.error || "后台未响应");
    await readJob();
  } catch (error) {
    stopping = false;
    pending = !starting;
    if (globalThis.chrome?.storage?.local) await readJob().catch(() => {});
    status(error.message, "error");
    controls();
  }
}

initRules();
mountIcons();
initSchedule();
$("btn-settings").onclick = () => openAppPage("settings.html");
$("start").onclick = () => sendTask("start");
$("stop").onclick = () => sendTask("stop");
$("clear").onclick = async () => {
  if (pending) return;
  const ok = await confirmDialog({
    title: "清空本机运营记录？",
    text: "仅清空本机保存的审计日志和运行结果，不影响平台上已有的点赞与评论。",
    confirmLabel: "清空",
    danger: true
  });
  if (!ok || pending) return;
  const id = jobId || "";
  try {
    const result = await chrome.runtime.sendMessage({ type: "inkstream:operations-dismiss", id });
    if (!result?.ok) throw new Error();
  } catch { return status("未能清空任务记录，请刷新后重试", "error"); }
  if (!pending && (jobId || "") === id) resetResults();
};
$("site-filter").onchange = () => showResults();
$("filters").onclick = event => {
  const button = event.target.closest("button");
  if (!button) return;
  filter = button.dataset.filter;
  showResults();
};

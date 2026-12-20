/** 运营（开发者版）。仅保存规则，预览范围和帖子链接只留在本次页面中。 */
import { OPERATIONS, MAX_LIKES, effectiveRule, operationConfig, operationPlan, operationRule, words } from "./operations-rules.js";
import { runOperations } from "./operations-run.js";
import { platformIcon } from "../shared/brand-icons.js";
import { formatWhen } from "../shared/text.js";
import { mountIcons } from "./icons.js";
import { openAppPage } from "./nav.js";
import { bindViews } from "./task-views.js";
import { openModal } from "./push-dialog.js";

const $ = (id) => document.getElementById(id);
const showView = bindViews($("task-views"));
const settingsKey = "inkstream:operations";
const labels = { preview: "可点赞", liked: "已点赞", skipped: "跳过", failed: "未确认" };
const ids = Object.keys(OPERATIONS);
let config;
let controller = null;
let pending = false;
let saving = 0;
let resync = false;
let candidates = null;
let filter = "all";

function status(text = "", tone = "") {
  $("live").textContent = text;
  $("live").dataset.tone = tone;
  $("op-welcome").hidden = !!text || !!$("results").childElementCount;
}

function controls() {
  const busy = !!controller;
  $("defaults").disabled = pending;
  for (const field of document.querySelectorAll("#platforms input, #platforms button, #toggle-all, #use-defaults")) {
    field.disabled = pending;
  }
  $("preview").hidden = $("start").hidden = busy;
  $("stop").hidden = !busy;
  $("stop").disabled = !!controller?.signal.aborted;
  $("clear").hidden = busy || (!candidates && !$("results").childElementCount);
  const count = previewCount(candidates);
  if (count) {
    const scope = document.createElement("span");
    scope.className = "long-label";
    scope.textContent = "预览中的";
    $("start-label").replaceChildren("点赞", scope, ` ${count} 条`);
  } else $("start-label").textContent = "开始点赞";
  $("start").title = $("start-label").textContent;
  $("start").setAttribute("aria-label", $("start").title);
  $("start").disabled = pending || (!!candidates && !count);
  $("preview").disabled = pending;
}

function fillFields(box, rule) {
  box.append($("rule-fields").content.cloneNode(true));
  box.querySelector('[name="limit"]').max = String(MAX_LIKES);
  for (const el of box.querySelectorAll("[name]")) el.value = rule[el.name];
}

function renderPlan() {
  const enabled = ids.filter((id) => config.platforms[id].enabled);
  const shared = ids.filter((id) => config.platforms[id].useDefault);
  $("enabled-count").textContent = `已开启 ${enabled.length} / ${ids.length}`;
  $("default-usage").textContent = shared.length ? `${shared.length} 个平台使用默认规则` : "当前平台均使用独立规则";
  $("use-defaults").hidden = ids.length < 2 || shared.length === ids.length;
  $("toggle-all").hidden = ids.length < 2;
  $("toggle-all").textContent = enabled.length === ids.length ? "全部关闭" : "全部开启";
  for (const row of $("platforms").children) {
    const id = row.dataset.id;
    const { useDefault, enabled } = config.platforms[id];
    const rule = effectiveRule(config, id);
    const keywords = words(rule.keywords).join("、");
    const exclude = words(rule.exclude).join("、");
    row.querySelector("input").checked = enabled;
    const source = row.querySelector(".op-source");
    source.textContent = useDefault ? "默认规则" : "独立规则";
    source.classList.toggle("is-custom", !useDefault);
    const summary = row.querySelector(".op-summary");
    summary.textContent = [keywords || "待填写关键词", exclude ? `排除「${exclude}」` : ""].filter(Boolean).join(" · ");
    summary.title = summary.textContent;
    row.querySelector(".op-amount").textContent = rule.limit ? `最多 ${rule.limit} 条` : "待填写上限";
    row.querySelector(".op-inherit").hidden = useDefault;
    row.querySelector(".op-edit").textContent = useDefault ? "单独设置" : "编辑规则";
  }
  try {
    const rules = operationPlan(config);
    const total = rules.reduce((sum, rule) => sum + rule.limit, 0);
    $("total").textContent = `${enabled.length} 个平台 · 本次最多 ${total} 条`;
  } catch {
    $("total").textContent = enabled.length ? "请完善运行规则" : "尚未开启平台";
  }
}

function readConfig() {
  try { return operationConfig(JSON.parse(localStorage.getItem(settingsKey))); }
  catch { return operationConfig(); }
}

function syncConfig() {
  resync = pending || saving > 0;
  if (resync) return;
  const next = readConfig();
  if (JSON.stringify(next) === JSON.stringify(config)) return;
  config = next;
  for (const el of $("defaults").querySelectorAll("[name]")) {
    if (el.value !== config.defaults[el.name]) el.value = config.defaults[el.name];
  }
  if (candidates) resetResults();
  renderPlan();
}

async function saveConfig(change) {
  change(config);
  if (candidates) resetResults();
  status();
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
    $("save-state").textContent = "已保存在本机";
    $("save-state").dataset.state = "ok";
  } catch {
    $("save-state").textContent = "仅本页生效，保存失败";
    $("save-state").dataset.state = "error";
  } finally {
    saving--;
    if (resync) syncConfig();
  }
}

function updatePlatforms(list, patch) {
  return saveConfig((next) => {
    for (const id of list) Object.assign(next.platforms[id], patch);
  });
}

async function editPlatform(id) {
  const entry = config.platforms[id];
  const box = document.createElement("div");
  box.className = "op-fields";
  fillFields(box, entry.custom || config.defaults);
  const error = document.createElement("p");
  error.className = "op-note";
  error.setAttribute("role", "alert");
  box.append(error);
  const save = () => {
    const draft = Object.fromEntries([...box.querySelectorAll("[name]")].map((el) => [el.name, el.value]));
    try {
      operationRule(draft);
    } catch (e) {
      error.textContent = e.message;
      return false;
    }
    return updatePlatforms([id], { custom: draft, useDefault: false });
  };
  await openModal({
    title: `${OPERATIONS[id].label}独立规则`, size: "m", className: "op-custom", body: box,
    text: (entry.useDefault && entry.custom ? "已载入上次的独立规则。" : "") + "保存后仅对这个平台生效，后续修改默认规则不会影响它。",
    initialFocus: '[name="keywords"]',
    buttons: [{ id: "cancel", label: "取消" }, { id: "save", label: "保存并使用", kind: "primary", onClick: save }]
  });
}

function initRules() {
  config = readConfig();
  fillFields($("defaults"), config.defaults);
  $("defaults").addEventListener("input", ({ target: { name, value } }) => {
    saveConfig((next) => { next.defaults[name] = value; });
  });
  window.addEventListener("storage", (event) => {
    if (event.key === settingsKey || event.key === null) syncConfig();
  });
  for (const id of ids) {
    const adapter = OPERATIONS[id];
    const row = $("platform-row").content.firstElementChild.cloneNode(true);
    row.dataset.id = id;
    row.querySelector(".inline-plat-icon").innerHTML = platformIcon(id, 32);
    row.querySelector("b").textContent = adapter.label;
    row.querySelector("a").href = adapter.homeUrl();
    row.querySelector("a").title = `打开${adapter.label}`;
    const toggle = row.querySelector("input");
    toggle.setAttribute("aria-label", `开启${adapter.label}`);
    toggle.onchange = () => updatePlatforms([id], { enabled: toggle.checked });
    row.querySelector(".op-edit").onclick = () => editPlatform(id);
    row.querySelector(".op-inherit").onclick = () => updatePlatforms([id], { useDefault: true });
    $("platforms").append(row);
  }
  $("use-defaults").onclick = () => updatePlatforms(ids, { useDefault: true });
  $("toggle-all").onclick = () => updatePlatforms(ids, { enabled: ids.some((id) => !config.platforms[id].enabled) });
  renderPlan();
}

function previewCount(map) {
  return map ? [...map.values()].reduce((sum, items) => sum + items.size, 0) : 0;
}

function resetResults() {
  candidates = null;
  filter = "all";
  $("results").replaceChildren();
  $("empty").hidden = $("results").hidden = $("filters").hidden = true;
  $("results-title").textContent = "运行结果";
  status();
  controls();
}

function showResults() {
  const rows = [...$("results").children];
  $("op-welcome").hidden = true;
  $("filters").hidden = !rows.length;
  for (const btn of $("filters").children) {
    const key = btn.dataset.filter;
    const count = key === "all" ? rows.length : rows.filter((row) => row.dataset.group === key).length;
    const label = key === "all" ? "全部" : key === "skipped" ? "跳过" : candidates ? "可点赞" : "已点赞";
    btn.textContent = `${label} ${count}`;
    btn.setAttribute("aria-pressed", String(key === filter));
  }
  for (const row of rows) row.hidden = filter !== "all" && row.dataset.group !== filter;
  $("results").hidden = !rows.some((row) => !row.hidden);
  $("empty").hidden = !rows.length || !$("results").hidden;
}

function addResult(item) {
  if (item.status === "preview") {
    if (!candidates.has(item.platform)) candidates.set(item.platform, new Map());
    candidates.get(item.platform).set(item.key, item.title);
  }
  const row = $("result-row").content.firstElementChild.cloneNode(true);
  row.dataset.group = item.status === "liked" || item.status === "preview" ? "matched" : item.status;
  row.dataset.state = item.status;
  row.querySelector(".op-badge").innerHTML = platformIcon(item.platform, 26);
  const title = row.querySelector(".op-post");
  title.href = item.url;
  title.textContent = item.title;
  title.title = item.title;
  row.querySelector(".op-note").textContent = [OPERATIONS[item.platform].label, item.author, `命中「${item.keyword}」`, item.reason].filter(Boolean).join(" · ");
  row.querySelector(".tag").textContent = labels[item.status];
  row.querySelector("time").textContent = formatWhen(Date.now());
  $("results").append(row);
  showResults();
}

async function confirmLikes(rules, approved) {
  const body = document.createElement("div");
  for (const rule of rules) {
    const limit = approved ? approved.get(rule.platform)?.size : rule.limit;
    if (!limit) continue;
    const line = document.createElement("p");
    line.textContent = `${OPERATIONS[rule.platform].label} · ${rule.keywords.join("、")} · 最多 ${limit} 条`;
    body.append(line);
  }
  const total = approved ? previewCount(approved) : rules.reduce((sum, rule) => sum + rule.limit, 0);
  return await openModal({
    title: "确认用当前登录账号点赞？", body, size: "s", initialFocus: "cancel",
    text: `${approved ? "仅处理预览中的帖子。" : ""}本次最多点赞 ${total} 条。停止任务会保留已点的赞。`,
    buttons: [{ id: "cancel", label: "取消" }, { id: "like", label: "确认点赞", kind: "primary" }]
  }) === "like";
}

async function start(preview) {
  if (pending) return;
  const approved = preview ? null : candidates;
  try {
    const rules = operationPlan(config);
    pending = true;
    controls();
    if (!preview && !(await confirmLikes(rules, approved))) return;
    if (!globalThis.chrome?.scripting?.executeScript) throw new Error("请在墨川开发者版扩展中使用运营功能");
    await navigator.locks.request(settingsKey, { ifAvailable: true }, async (lock) => {
      if (!lock) throw new Error("另一个运营页正在运行，请先在那个页面停止任务");
      controller = new AbortController();
      resetResults();
      if (preview) candidates = new Map();
      $("results-title").textContent = preview ? "预览结果" : "点赞结果";
      $("task-results").scrollTop = 0;
      $("stop").focus();
      showView("task-results");
      const count = await runOperations({
        rules, preview, approved, signal: controller.signal, onStatus: (text) => status(text, "busy"), onResult: addResult
      });
      const summary = preview ? `预览完成，${count} 条可点赞。` : `本次已点赞 ${count} 条。`;
      status(summary + (approved && count < previewCount(approved) ? "部分预览帖子已变化或不再可用。" : ""), "done");
    });
  } catch (error) {
    status(controller?.signal.aborted ? "已停止，已点的赞会保留。" : error.message, controller?.signal.aborted ? "" : "error");
    showView("task-results");
  } finally {
    const returnFocus = document.activeElement === $("stop");
    controller = null;
    pending = false;
    if (resync) syncConfig();
    controls();
    if (returnFocus) $(preview || $("start").disabled ? "preview" : "start").focus({ preventScroll: true });
  }
}

initRules();
mountIcons();
$("btn-settings").onclick = () => openAppPage("settings.html");
$("preview").onclick = () => start(true);
$("start").onclick = () => start(false);
$("stop").onclick = () => {
  controller?.abort();
  controls();
  status("正在停止，等待当前操作结束…");
};
$("clear").onclick = resetResults;
$("filters").onclick = (event) => {
  const button = event.target.closest("button");
  if (!button) return;
  filter = button.dataset.filter;
  showResults();
};
window.addEventListener("pagehide", () => controller?.abort());

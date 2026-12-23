/** 运营页和单个平台共用一套表单。方案只保存配置快照，不包含帖子或任务状态。 */
import { MAX_KEYWORDS, MAX_LIKES, MAX_BROWSES, MAX_BROWSE_SECONDS, MAX_COMMENTS, COMMENT_LANGUAGES, OPERATIONS, actionSummary, operationConfig, operationPlan, operationRule, timeSummary, wordEntries, words } from "./operations-rules.js";
import { AI_CONFIG_KEY, isAIConfigured, loadAIConfig, validateAIConfig } from "./ai-config.js";
import { openAppPage } from "./nav.js";
import { openModal } from "./push-dialog.js";
import { ICON, icon } from "./icons.js";
import { mountFields } from "./form-fields.js";
import { fieldTrigger } from "./field-popover.js";

export function commentAIReady() {
  const config = loadAIConfig();
  return isAIConfigured(config) && !validateAIConfig(config);
}

// 编辑时保留原文和输入法组合状态。失焦后显示去重的词，点击词可选中原文修改。
function wordBox(input, changed) {
  const box = document.createElement("div");
  box.className = "op-wordbox";
  const tags = document.createElement("div");
  tags.className = "op-tags";
  input.replaceWith(box);
  box.append(input, tags);
  tags.onclick = event => {
    const tag = event.target.closest(".op-word");
    if (event.target.closest("button")) {
      const remaining = words(input.value).filter(term => term !== tag.dataset.term);
      input.value = remaining.join("、");
      changed(input.name, input.value);
      (tags.querySelector("button") || input).focus();
      return;
    }
    input.focus();
    const term = tag?.dataset.term || "";
    const start = tag ? Number(tag.dataset.offset) : input.value.length;
    input.setSelectionRange(start, start + term.length);
  };
  return () => {
    tags.replaceChildren();
    for (const { word: term, offset } of wordEntries(input.value)) {
      const tag = document.createElement("span");
      tag.className = "op-word";
      tag.dataset.term = term;
      tag.dataset.offset = String(offset);
      const label = document.createElement("span");
      label.textContent = term;
      label.title = term;
      const remove = document.createElement("button");
      remove.type = "button";
      remove.setAttribute("aria-label", `删除${input.name === "keywords" ? "关键词" : "排除词"}「${term}」`);
      remove.innerHTML = icon("close", 13);
      tag.append(label, remove);
      tags.append(tag);
    }
  };
}

export function ruleEditor(box, rule, onChange) {
  box.append(document.getElementById("rule-fields").content.cloneNode(true));
  const inputs = Object.fromEntries([...box.querySelectorAll("[name]")].map(el => [el.name, el]));
  const { keywords } = inputs;
  const valueOf = el => el.type === "checkbox" ? el.checked : el.value;
  const prefix = onChange ? "shared-" : "custom-";
  const match = box.querySelector(".op-match");
  let matchAll;
  let attempted = false;
  for (const [name, el] of Object.entries(inputs)) {
    const group = el.closest(".op-field");
    el.id = prefix + name;
    if (el.tagName === "TEXTAREA" && !el.closest("label")) group.querySelector("label").htmlFor = el.id;
    const error = group.querySelector(".op-error");
    error.id = prefix + (group.dataset.action || group.dataset.group || name) + "-error";
    el.setAttribute("aria-describedby", error.id);
    el.oninput = () => changed(name, valueOf(el));
  }
  const renderTags = { keywords: wordBox(keywords, changed), exclude: wordBox(inputs.exclude, changed) };
  inputs.likeLimit.max = String(MAX_LIKES);
  inputs.commentLimit.max = String(MAX_COMMENTS);
  for (const [id, label] of Object.entries(COMMENT_LANGUAGES)) inputs.commentLanguage.append(new Option(label, id));
  const setup = box.querySelector(".op-ai-settings");
  const options = box.querySelector(".op-comment-options");
  setup.onclick = () => openAppPage("settings.html", { hash: "ai" });
  function syncAI() {
    const ready = commentAIReady();
    setup.hidden = ready;
    // 用户清除 AI 配置后仍能关掉已有方案里的评论。
    inputs.comment.disabled = !ready && !inputs.comment.checked;
  }
  function configChanged(event) {
    if (!event.key || event.key === AI_CONFIG_KEY) {
      syncAI();
      validate();
    }
  }
  window.addEventListener("storage", configChanged);
  inputs.browseLimit.max = String(MAX_BROWSES);
  inputs.browseMin.max = inputs.browseMax.max = String(MAX_BROWSE_SECONDS);
  for (const button of match.children) {
    button.onclick = () => changed("matchAll", button.dataset.match === "all");
  }
  for (const button of box.querySelectorAll("[data-step]")) {
    const limit = button.closest(".op-stepper").querySelector("input");
    button.onclick = () => {
      const next = Math.trunc(Number(limit.value)) + Number(button.dataset.step);
      limit.value = String(Math.max(1, Math.min(Number(limit.max), next)));
      changed(limit.name, limit.value);
    };
  }

  function read() {
    const draft = { matchAll };
    for (const [name, el] of Object.entries(inputs)) draft[name] = valueOf(el);
    return draft;
  }

  function validate(focus = false) {
    attempted ||= focus;
    let problem;
    try { operationRule(read()); }
    catch (error) { problem = error; }
    if (inputs.comment.checked && !commentAIReady()) problem = { field: "comment", message: "请先到设置中配置 AI，或关闭评论" };
    for (const el of box.querySelectorAll(".op-error")) el.textContent = "";
    for (const [name, el] of Object.entries(inputs)) {
      const invalid = name === problem?.field && (attempted || name !== "keywords" || words(el.value).length > 0);
      el.setAttribute("aria-invalid", String(invalid));
      if (invalid) el.closest(".op-field").querySelector(".op-error").textContent = problem.message;
    }
    if (focus && problem) {
      if (options.contains(inputs[problem.field])) options.open = true;
      fieldTrigger(inputs[problem.field]).focus();
    }
    return !problem;
  }

  function refresh() {
    syncAI();
    options.hidden = !inputs.comment.checked;
    options.querySelector(".op-language-summary").textContent = COMMENT_LANGUAGES[inputs.commentLanguage.value] || "选择语言";
    const count = words(keywords.value).length;
    box.querySelector(".op-count").textContent = `${count} / ${MAX_KEYWORDS}`;
    match.hidden = count < 2;
    const timed = inputs.workHours.checked;
    box.querySelector(".op-window").hidden = !timed;
    box.querySelector(".op-period").hidden = timed;
    box.querySelector(".op-next-day").hidden = inputs.workStart.value <= inputs.workEnd.value;
    inputs.workStart.disabled = inputs.workEnd.disabled = !timed;
    for (const button of match.children) button.setAttribute("aria-pressed", String(matchAll === (button.dataset.match === "all")));
    for (const group of box.querySelectorAll("[data-action]")) {
      const enabled = inputs[group.dataset.action].checked;
      const quota = group.querySelector(".op-quota");
      quota.hidden = !enabled;
      for (const input of quota.querySelectorAll("input")) input.disabled = !enabled;
      const limit = quota.querySelector(".op-stepper input");
      for (const button of quota.querySelectorAll("[data-step]")) {
        button.disabled = !enabled || (limit.validity.valid && limit.value === (button.dataset.step === "1" ? limit.max : limit.min));
      }
    }
    validate();
  }

  function changed(name, value) {
    if (name === "matchAll") matchAll = value;
    if (name === "comment") options.open = value;
    renderTags[name]?.();
    refresh();
    onChange?.(name, value);
  }

  function set(next) {
    for (const [name, el] of Object.entries(inputs)) {
      if (el.type === "checkbox") el.checked = next[name];
      else if (el.value !== next[name]) el.value = next[name];
    }
    matchAll = next.matchAll;
    options.open = !!next.comment && !onChange;
    attempted = false;
    Object.values(renderTags).forEach(render => render());
    refresh();
  }
  set(rule);
  mountFields(box);
  return { set, read, validate, dispose: () => window.removeEventListener("storage", configChanged) };
}

export async function editPlatform(id, config, update) {
  const entry = config.platforms[id];
  const box = document.createElement("div");
  box.className = "op-fields";
  const editor = ruleEditor(box, entry.custom || config.defaults);
  const buttons = [{ id: "cancel", label: "取消" }];
  if (entry.custom) {
    buttons.push({ id: "copy", label: "填入总配置", onClick() {
      editor.set(config.defaults);
      return false;
    } });
  }
  buttons.push({ id: "save", label: "保存并使用", kind: "primary", onClick() {
    if (!editor.validate(true)) return false;
    return update({ custom: editor.read(), useDefault: false });
  } });
  await openModal({
    title: `${OPERATIONS[id].label} · 单独设置`, size: "s", body: box, buttons,
    text: (entry.useDefault && entry.custom ? "已载入上次的设置。" : "") + "保存后此平台不再跟随总配置。",
    initialFocus: '[name="browse"]', onClose: editor.dispose
  });
}

const presetsKey = "inkstream:operations:presets";
function readPresets() {
  const saved = JSON.parse(localStorage.getItem(presetsKey) || "[]");
  return saved.map(item => ({ name: String(item.name), config: operationConfig(item.config) }));
}

export function openOperationPresets(config, apply) {
  const box = document.getElementById("preset-content").content.firstElementChild.cloneNode(true);
  const name = box.querySelector("input");
  const list = box.querySelector("ul");
  const error = box.querySelector(".op-error");
  const save = box.querySelector(".op-new button");
  let close;

  function display() {
    list.replaceChildren();
    for (const item of readPresets()) {
      const row = document.createElement("li");
      const load = document.createElement("button");
      load.type = "button";
      load.className = "op-load";
      const title = document.createElement("b");
      title.textContent = item.name;
      const detail = document.createElement("span");
      try {
        detail.textContent = operationPlan(item.config).map(rule =>
          `${OPERATIONS[rule.platform].label} · ${rule.keywords.join("、")} · ${actionSummary(rule)} · ${timeSummary(rule)}`).join("  /  ");
      } catch (e) {
        detail.textContent = e.message;
      }
      load.append(title, detail);
      load.setAttribute("aria-label", `载入方案「${item.name}」`);
      load.onclick = () => {
        apply(item.config);
        close();
      };
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "icon-btn";
      remove.setAttribute("aria-label", `删除方案「${item.name}」`);
      remove.innerHTML = ICON.cleanup;
      remove.onclick = async () => {
        const answer = await openModal({
          title: `删除方案「${item.name}」？`, text: "当前设置会保留。", size: "s", initialFocus: "cancel",
          buttons: [{ id: "cancel", label: "取消" }, { id: "delete", label: "删除", kind: "danger solid" }]
        });
        if (answer === "delete") await change(items => items.filter(p => p.name !== item.name));
      };
      row.append(load, remove);
      list.append(row);
    }
  }

  async function change(update) {
    error.textContent = "";
    try {
      await navigator.locks.request(presetsKey, { mode: "exclusive" }, () => {
        const next = update(readPresets());
        if (next) localStorage.setItem(presetsKey, JSON.stringify(next));
      });
      display();
      name.focus();
    } catch { error.textContent = "无法保存方案，请检查本机存储空间"; }
  }

  save.onclick = () => {
    const label = name.value.trim();
    if (!label) {
      error.textContent = "请先填写方案名称";
      name.focus();
      return;
    }
    try { operationPlan(config); }
    catch (e) { error.textContent = e.message; return; }
    change(items => {
      if (items.some(item => item.name === label)) {
        error.textContent = "已有同名方案，请换个名称";
        return;
      }
      name.value = "";
      return [{ name: label, config: operationConfig(config) }, ...items];
    });
  };
  name.onkeydown = event => {
    if (event.key === "Enter" && !event.isComposing) save.click();
  };
  try { display(); }
  catch { error.textContent = "无法读取本机方案"; }
  return openModal({
    title: "我的方案", text: "方案保存在本机。点击方案替换当前设置，不会启动任务。", size: "s",
    body: box, initialFocus: name, onOpen: ctx => { close = ctx.close; },
    buttons: [{ id: "close", label: "完成" }]
  });
}

/** 墨川 — 日程、复盘共用的关联内容和平台选择。只读本机索引和推送记录。 */
import { accountById } from "../shared/accounts.js";
import { PLATFORMS } from "../shared/platforms.js";
import { KIND_LABEL } from "../shared/kinds.js";
import { escapeHtml as esc, formatWhen } from "../shared/text.js";
import { PLAN_LIMITS, REVIEW_METRICS, REVIEW_PERIODS, publicUrl, saveContentItem } from "../shared/content-plan.js";
import { ENTRIES } from "./entries.js";
import { defaultReminder, localInput, readLocalInput } from "./content-plan-calendar.js";
import { confirmDialog } from "./delete-undo.js";
import { openModal } from "./push-dialog.js";
import { suggestValues } from "./select-menu.js";
import { fieldTrigger } from "./field-popover.js";

const SOURCE_NAMES = { article: "长文", photo: "图文", video: "视频", collect: "素材" };
export const sourceKey = (source) => source ? `${source.kind}:${source.id}` : "";

/** 复用首页的全部索引，不复制正文、图片或平台登录信息。 */
export function planSources(rows) {
  const sources = new Map();
  for (const row of rows) {
    const origin = row.source === "collect" ? "collect" : ["photo", "video"].includes(row.entry) ? row.entry : "article";
    const id = origin === "video" ? row.editId || row.videoId || row.id : row.id;
    if (origin === "video" && (!id || row.legacy || id === "video-draft" || id === "legacy")) continue;
    const source = { kind: origin, id };
    const kind = Object.hasOwn(KIND_LABEL, row.contentKind) ? row.contentKind :
      row.entry === "video" ? "video" : row.entry === "photo" ? "gallery" : "article";
    sources.set(sourceKey(source), { source, kind, title: row.title, updatedAt: row.updatedAt });
  }
  return sources;
}

function platformName(id) {
  const site = String(id).replace(/_(article|photo|pin|video)$/, "");
  return accountById(site)?.short || PLATFORMS[site]?.label || "";
}

const platformNames = [...new Set(ENTRIES.filter((entry) => entry.fresh || entry.key === "video").flatMap((entry) => entry.plats).map(platformName))];

/** 推送时间和回执不能证明公开发布。只从有文稿的推送里带入内容和平台。 */
function sourceChoices(sources, history, initial) {
  const choices = new Map();
  if (initial.source && !sources.has(sourceKey(initial.source))) {
    choices.set(sourceKey(initial.source), { ...initial, group: "原内容不在列表中", label: initial.title });
  }
  for (const event of history) {
    const key = event.doc?.kind === "video" ? sourceKey({ kind: "video", id: event.doc.videoId }) : sourceKey(event.doc);
    const row = sources.get(key);
    if (!row || !Array.isArray(event.platforms)) continue;
    for (const p of event.platforms) {
      const platform = platformName(p?.id);
      const value = `history:${key}:${platform}`;
      if (!platform || choices.has(value)) continue;
      choices.set(value, { ...row, platform, group: "最近推送 · 仅带入内容与平台",
        label: `${platform} · ${row.title} · ${formatWhen(event.finishedAt)}` });
    }
  }
  for (const [key, row] of sources) {
    const label = row.updatedAt ? `${row.title} · ${formatWhen(row.updatedAt)}` : row.title;
    choices.set(key, { ...row, group: SOURCE_NAMES[row.source.kind], label });
  }
  return choices;
}

function bindSource(form, choices, initial) {
  const { source, search, title, kind, platform } = form.elements;
  function render(selected) {
    const query = search.value.trim().toLowerCase();
    const groups = new Map();
    for (const [key, row] of choices) {
      if (key !== selected && query && !`${row.group} ${row.label}`.toLowerCase().includes(query)) continue;
      if (!groups.has(row.group)) groups.set(row.group, []);
      groups.get(row.group).push(`<option value="${esc(key)}">${esc(row.label)}</option>`);
    }
    source.innerHTML = '<option value="">手动填写标题</option>' + [...groups].map(([label, options]) =>
      `<optgroup label="${label}">${options.join("")}</optgroup>`).join("");
    source.value = selected;
  }
  render(sourceKey(initial.source));
  search.hidden = choices.size <= 24;
  search.addEventListener("input", () => render(source.value));
  source.addEventListener("change", () => {
    const row = choices.get(source.value);
    if (!row) return;
    title.value = row.title.slice(0, PLAN_LIMITS.title);
    kind.value = row.kind;
    if (row.platform) platform.value = row.platform;
  });
}

function reviewFields(row) {
  const fields = Object.entries(REVIEW_PERIODS).map(([period, name]) => `
    <fieldset class="plan-metrics"><legend>发布后 ${name}</legend>
      ${Object.entries(REVIEW_METRICS).map(([key, label]) => `
        <label>${label}<input class="input" name="${period}-${key}" aria-label="${name} ${label}"
          inputmode="numeric" placeholder="未填" value="${row.metrics?.[period]?.[key] ?? ""}"></label>`).join("")}
    </fieldset>`).join("");
  return `
    <label class="plan-wide">公开链接（选填）<input class="input" name="url" type="url" placeholder="https://"
      maxlength="${PLAN_LIMITS.url}" value="${esc(row.url)}"></label>
    ${fields}<p class="plan-wide plan-note">按各时点的累计数据填写。留空表示无数据，填 0 会计入平均值。</p>`;
}

function readFields(form, choices, review, initial, originalTime) {
  const { source, title, platform, kind, when, url } = form.elements;
  function invalid(input, text) {
    input.setAttribute("aria-invalid", "true");
    input.setAttribute("aria-describedby", "plan-validation");
    fieldTrigger(input).focus();
    throw new Error(text);
  }
  if (!title.value.trim()) invalid(title, "请选择已有内容或填写标题");
  if (!platform.value.trim()) invalid(platform, "请填写平台名称");
  const at = readLocalInput(when.value, originalTime);
  if (!at) invalid(when, "请填写有效的本地日期和时间");
  const base = { source: choices.get(source.value)?.source || null, title: title.value.trim(),
    kind: kind.value, platform: platform.value.trim() };
  if (!review) return { ...base, remindAt: at, done: !!form.elements.done?.checked };
  if (at > Date.now()) invalid(when, "发布时间不能晚于现在");
  if (url.value.trim() && !publicUrl(url.value)) invalid(url, "请填写以 https:// 或 http:// 开头且不含账号密码的公开链接");
  const metrics = {};
  for (const [period, periodName] of Object.entries(REVIEW_PERIODS)) {
    metrics[period] = {};
    for (const [key, label] of Object.entries(REVIEW_METRICS)) {
      const input = form.elements[`${period}-${key}`];
      const value = input.value.trim();
      if (value && (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)))) {
        invalid(input, `请为发布后 ${periodName}的「${label}」填写非负整数，或留空`);
      }
      metrics[period][key] = value ? Number(value) : null;
    }
  }
  return { ...base, publishedAt: at, url: url.value, scheduleId: initial.scheduleId, metrics };
}

/** 编辑器可用 initial 预填当前稿。由日程开始复盘时，用户自行填写实际发布时间。 */
export async function editContentItem({ group, previous, schedule, day = Date.now(), sources = new Map(), history = [], initial: draft }) {
  const review = group === "reviews";
  const name = review ? "复盘" : "日程";
  const initial = previous || (schedule ? { ...schedule, scheduleId: schedule.id } : draft || {});
  if (draft?.source && !sources.has(sourceKey(draft.source))) {
    sources = new Map(sources).set(sourceKey(draft.source), draft);
  }
  const choices = sourceChoices(sources, history, initial);
  const time = review ? initial.publishedAt : initial.remindAt || defaultReminder(day);
  const form = document.createElement("form");
  form.className = "plan-form";
  form.autocomplete = "off";
  form.noValidate = true;
  form.innerHTML = `
    <div class="plan-wide plan-origin">
      <label for="plan-source">关联内容</label>
      <input class="input" name="search" type="search" aria-label="筛选关联内容" placeholder="按标题筛选">
      <select class="input" id="plan-source" name="source"></select>
    </div>
    <label>标题<input class="input" name="title" required maxlength="${PLAN_LIMITS.title}" value="${esc(initial.title?.slice(0, PLAN_LIMITS.title))}"></label>
    <label>内容类型<select class="input" name="kind">${Object.entries(KIND_LABEL).map(([key, label]) =>
      `<option value="${key}">${label}</option>`).join("")}</select></label>
    <label>${review ? "发布平台" : "目标平台"}<input class="input" name="platform" required
      placeholder="选择或输入平台" maxlength="${PLAN_LIMITS.platform}" value="${esc(initial.platform)}"></label>
    <label>${review ? "发布时间" : "提醒时间"}（本地）<input class="input" name="when" type="datetime-local" required
      min="1970-01-01T00:01" max="9999-12-31T23:59" value="${time ? localInput(time) : ""}"></label>
    ${review ? reviewFields(initial) : previous ? `<label class="plan-wide plan-check"><input type="checkbox" name="done"
      ${initial.done ? "checked" : ""}>已处理，不再提醒</label>` : ""}
    <button type="submit" hidden>保存</button>`;
  form.elements.kind.value = initial.kind || "article";
  bindSource(form, choices, initial);
  suggestValues(form.elements.platform, platformNames.filter(Boolean));
  const error = document.createElement("div");
  error.id = "plan-validation";
  error.className = "plan-error";
  error.setAttribute("role", "alert");
  let dirty = false;
  for (const type of ["input", "change"]) form.addEventListener(type, (e) => {
    if (e.target.name !== "search") dirty = true;
    if (error.textContent) {
      const invalid = form.querySelector('[aria-invalid="true"]');
      invalid?.removeAttribute("aria-invalid");
      invalid?.removeAttribute("aria-describedby");
      error.textContent = "";
    }
  });
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    form.closest(".modal").querySelector('[data-id="save"]').click();
  });

  let saved;
  async function submit(remove) {
    try {
      if (remove && !(await confirmDialog({ title: `删除这项${name}？`,
        text: `「${previous.title}」的${name}将永久删除。${review ? "关联内容不受影响。" : "文稿、素材和已记录的复盘会保留。"}` }))) return false;
      const fields = remove ? null : readFields(form, choices, review, initial, time);
      const plan = await saveContentItem(group, previous, fields);
      saved = { plan, fields };
    } catch (err) {
      error.textContent = err.message || "未能保存，请重试";
      return false;
    }
  }
  await openModal({
    title: previous ? `编辑${name}` : review ? "记录复盘" : "添加日程",
    text: review ? "按实际发布情况手工记录。墨川不会访问链接或读取平台数据。" :
      "到点在首页和浏览器工具栏提醒，不会自动发布。浏览器关闭时不提醒，重开后可查看错过的日程。",
    size: "m", className: "plan-editor", body: form, footNote: error, dirty: () => dirty,
    initialFocus: previous ? form.elements.title : schedule ? form.elements.when : draft?.title ? form.elements.platform : form.elements.source,
    buttons: [
      ...(previous ? [{ id: "delete", label: `删除${name}`, kind: "danger", onClick: () => submit(true) }] : []),
      { id: "cancel", label: "取消" },
      { id: "save", label: "保存", kind: "primary", onClick: () => submit(false) }
    ]
  });
  return saved;
}

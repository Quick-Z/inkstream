/** 素材整理的对话框。打开时固定选中编号，确认前不写库，处理错误时保留输入和选择。 */
import { openModal } from "./push-dialog.js";
import { confirmDialog, toast } from "./delete-undo.js";
import { escapeAttr, escapeHtml, titleOr } from "../shared/text.js";
import { GROUP_NAME_LIMIT } from "./collect-library.js";

export const STAR = `<svg viewBox="0 0 24 24" aria-hidden="true" width="16" height="16" stroke="currentColor" fill="none" stroke-width="1.7" stroke-linejoin="round"><path d="m12 3 2.8 5.8 6.3.9-4.6 4.5 1.1 6.3-5.6-3-5.6 3 1.1-6.3-4.6-4.5 6.3-.9z"/></svg>`;

const nameField = `<label>合集名称<input class="input" maxlength="${GROUP_NAME_LIMIT}" placeholder="例如，冬季选题" autocomplete="off" /></label>`;
const groupOption = (g, suffix = "") => `<option value="${escapeAttr(g.id)}">${escapeHtml(g.name + suffix)}</option>`;

function formBody(html) {
  const form = document.createElement("div");
  form.className = "collect-form";
  form.innerHTML = `${html}<p role="alert" class="collect-error" hidden></p>`;
  return form;
}

function saveDialog({ title, text, body, label, initialFocus, dirty, save }) {
  const error = body.querySelector(".collect-error");
  body.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || e.isComposing || e.target.tagName !== "INPUT") return;
    e.preventDefault();
    body.closest(".modal").querySelector('[data-id="save"]').click();
  });
  return openModal({
    title, text, body, initialFocus, dirty, size: "s", className: "collect-dialog",
    buttons: [
      { id: "cancel", label: "取消" },
      { id: "save", kind: "primary", label, async onClick() {
        try {
          await save();
        } catch (e) {
          error.hidden = false;
          error.textContent = e.message || "保存失败，请重试";
          body.querySelector("input:not([disabled])")?.focus();
          return false;
        }
      } }
    ]
  });
}

export function nameGroup(group, commit) {
  const body = formBody(nameField);
  const input = body.querySelector("input");
  const before = group?.name || "";
  input.value = before;
  return saveDialog({
    title: group ? "重命名合集" : "新建合集", body, label: group ? "保存" : "新建", initialFocus: input,
    dirty: () => input.value.trim() !== before,
    save: () => commit({ action: group ? "rename" : "create", name: input.value, groupId: group?.id })
  });
}

/** 新建、重命名和删除在同一个弹窗里完成。删除前明确不影响素材本身。 */
export function manageGroups(state, commit) {
  const body = document.createElement("div");
  body.className = "group-list";
  function render(focusId) {
    const live = new Set(state.items.map((r) => r.id));
    body.replaceChildren();
    for (const group of state.library.groups) {
      const row = document.createElement("div");
      const size = [...group.ids].filter((id) => live.has(id)).length;
      row.innerHTML = `<b>${escapeHtml(group.name)}</b><span>${size} 条</span>
        <button type="button" class="btn tiny" data-rename>重命名</button>
        <button type="button" class="btn tiny danger" data-remove>删除</button>`;
      const rename = row.querySelector("[data-rename]");
      rename.setAttribute("aria-label", `重命名合集「${group.name}」`);
      rename.addEventListener("click", async () => {
        if (await nameGroup(group, commit) === "save") render(group.id);
      });
      const remove = row.querySelector("[data-remove]");
      remove.setAttribute("aria-label", `删除合集「${group.name}」`);
      remove.addEventListener("click", async () => {
        if (!await confirmDialog({ title: "删除这个合集？", text: `「${group.name}」将被删除，里面的素材、收藏和文稿都会保留。` })) return;
        try {
          commit({ action: "delete", groupId: group.id });
          render();
          (body.querySelector("[data-rename]") || body.closest(".modal").querySelector('[data-id="create"]')).focus();
        } catch (e) { toast(e.message, { tone: "error" }); }
      });
      body.append(row);
      if (focusId === group.id) rename.focus({ preventScroll: true });
    }
    if (!body.children.length) body.textContent = "还没有合集，可以按选题新建一个。";
  }
  render();
  return openModal({ title: "管理合集", body, size: "s", className: "collect-dialog", buttons: [
    { id: "close", label: "完成" },
    { id: "create", label: "新建合集", kind: "primary", async onClick() {
      if (await nameGroup(null, commit) === "save") render(state.library.groups.at(-1)?.id);
      return false;
    } }
  ] });
}

/** 在来源合集中移动选中条目，保留其他合集的成员关系。未勾选条目不受影响。 */
export function organizeItems({ library, filters }, ids, commit) {
  const groups = library.groups;
  const counts = new Map(groups.map((g) => [g.id, ids.filter((id) => g.ids.has(id)).length]));
  const origins = groups.filter((g) => counts.get(g.id));
  const body = formBody(`<div class="seg" role="group" aria-label="整理方式">
      <button type="button" data-mode="add">加入合集</button>
      <button type="button" data-mode="move">移动</button>
      <button type="button" data-mode="remove">移出合集</button>
    </div>
    <label>从合集<select class="input" data-origin>${origins.map((g) => groupOption(g, `（已选 ${counts.get(g.id)} 条）`)).join("")}</select></label>
    <label>目标合集<select class="input" data-target></select></label>
    ${nameField}<p class="collect-tip"></p>`);
  const modes = [...body.querySelectorAll("[data-mode]")];
  const origin = body.querySelector("[data-origin]");
  const target = body.querySelector("[data-target]");
  const name = body.querySelector("input");
  if (origins.some((g) => g.id === filters.group)) origin.value = filters.group;
  let mode = "add";
  function describe() {
    const creating = mode !== "remove" && !target.value;
    name.disabled = name.parentElement.hidden = !creating;
    const n = counts.get(origin.value);
    const inGroup = counts.get(target.value) || 0;
    body.querySelector(".collect-tip").textContent = mode === "move"
      ? `移动其中 ${n} 条，保留它们在其他合集中的位置。`
      : mode === "remove" ? `移出其中 ${n} 条，素材仍保留在素材库。`
      : inGroup ? `其中 ${inGroup} 条已在这个合集中，加入时会自动跳过。` : "同一条素材可以加入多个合集。";
  }
  function render() {
    body.querySelector(".collect-error").hidden = true;
    for (const button of modes) {
      button.setAttribute("aria-pressed", String(button.dataset.mode === mode));
      button.disabled = !origins.length && button.dataset.mode !== "add";
      button.title = button.disabled ? "所选素材还没有加入合集" : "";
    }
    origin.parentElement.hidden = mode === "add";
    target.parentElement.hidden = mode === "remove";
    const available = groups.filter((g) => mode !== "move" || g.id !== origin.value);
    target.innerHTML = available.map((g) => groupOption(g, counts.get(g.id) ? `（已有 ${counts.get(g.id)} 条）` : "")).join("") +
      '<option value="">新建合集…</option>';
    const first = available.find((g) => counts.get(g.id) !== ids.length);
    if (first) target.value = first.id;
    describe();
  }
  modes.forEach((button) => button.addEventListener("click", () => {
    if (mode === button.dataset.mode) return;
    mode = button.dataset.mode;
    render();
  }));
  origin.addEventListener("change", render);
  target.addEventListener("change", () => { describe(); if (!name.disabled) name.focus(); });
  render();
  return saveDialog({ title: "整理合集", text: `已选 ${ids.length} 条素材`, body, label: "确定",
    initialFocus: name.disabled ? target : name, dirty: () => !name.disabled && !!name.value.trim(),
    save() {
      const from = mode === "move" ? origin.value : undefined;
      const groupId = mode === "remove" ? origin.value : target.value;
      commit(groupId ? { action: mode, ids, groupId, from } : { action: "create", ids, name: name.value, from });
      toast(mode === "remove" ? "已移出合集" : mode === "move" ? "已移动到目标合集" : "已加入合集", { tone: "success" });
    }
  });
}

/** 合成前让用户核对顺序、修改标题；真正的读取和写入只在确认后发生。 */
export function composeDialog(rows, groupName, save) {
  const body = formBody(`<label>长文标题<input class="input" autocomplete="off" maxlength="160" /></label>
    <ol class="compose-list">${rows.map((r) => `<li>${escapeHtml(titleOr(r.title, "collect"))}</li>`).join("")}</ol>`);
  const input = body.querySelector("input");
  const before = groupName || "素材提纲";
  input.value = before;
  input.select();
  return saveDialog({ title: "合成长文", text: `按以下顺序将 ${rows.length} 条素材的文字和原帖链接存为本地长文，图片和视频留在素材库。`,
    body, label: "创建并打开", initialFocus: input, dirty: () => input.value.trim() !== before,
    save: () => save(input.value.trim() || before)
  });
}

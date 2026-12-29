import { loadPushHistory } from "../shared/push-history.js";
import { openPushDialog, announce } from "./push-dialog.js";

// 记录从新到旧；次数相同时，最近使用的排在前面。未开始的目标不参与排名。
export function frequentPlatforms(history, kind, ids) {
  const counts = new Map();
  for (const job of history) {
    if (job.doc?.kind !== kind || !Array.isArray(job.platforms)) continue;
    for (const p of job.platforms) {
      if (ids.includes(p?.id) && p.status !== "queued") counts.set(p.id, (counts.get(p.id) || 0) + 1);
    }
  }
  return [...counts.keys()].sort((a, b) => counts.get(b) - counts.get(a)).slice(0, 4);
}

export function readPreferences(key, ids) {
  let raw;
  try { raw = JSON.parse(localStorage.getItem(key)); } catch { /* 本地存储不可用 */ }
  const valid = values => Array.isArray(values) ? [...new Set(values.filter(id => ids.includes(id)))] : [];
  const groups = [];
  for (const group of Array.isArray(raw?.groups) ? raw.groups : []) {
    const name = typeof group?.name === "string" && group.name.trim().slice(0, 24);
    const members = valid(group?.ids);
    if (name && members.length && !groups.some(g => g.name === name)) groups.push({ name, ids: members });
  }
  return { pins: valid(raw?.pins), groups };
}

function node(tag, cls, text = "") {
  const item = document.createElement(tag);
  item.className = cls;
  item.textContent = text;
  return item;
}

function button(cls, text, click) {
  const btn = node("button", `link-btn ${cls}`, text);
  btn.type = "button";
  btn.addEventListener("click", e => { e.stopPropagation(); click(); });
  return btn;
}

export function createPlatformPicker(cfg, kind, selectableIds, applySelection, receipts) {
  const list = cfg.els.platformList;
  const names = new Map(cfg.platforms.map(p => [p.id, p.name]));
  const ids = [...names.keys()];
  const key = `inkstream:push-platforms:${kind}`;
  let prefs = readPreferences(key, ids);
  let frequent = [], expanded = false, revision = 0, expandedTop = [];
  const bar = node("div", "pp-groups");
  bar.setAttribute("role", "group");
  bar.setAttribute("aria-label", "平台组合");
  list.before(bar);
  const save = button("pp-save", "+ 保存组合", saveGroup);
  const more = node("li", "pp-more");
  const toggle = button("pp-toggle", "", () => {
    expanded = !expanded;
    expandedTop = expanded ? cfg.getSelected() : [];
    layout();
    if (more.hidden) list.querySelector("input:not(:disabled)")?.focus();
    else toggle.focus();
  });
  toggle.setAttribute("aria-controls", list.id);
  more.append(toggle);

  function commit(next) {
    try { localStorage.setItem(key, JSON.stringify(next)); }
    catch { cfg.toast("无法保存平台偏好，请检查本地存储", { tone: "error" }); return false; }
    prefs = next;
    return true;
  }

  async function saveGroup() {
    const selected = cfg.getSelected().filter(id => ids.includes(id));
    if (!selected.length || cfg.state.running) return;
    const input = node("input", "pp-input");
    input.maxLength = 24;
    input.placeholder = "组合名称";
    input.setAttribute("aria-label", "组合名称");
    const choice = await openPushDialog({
      title: "保存平台组合", text: `${selected.map(id => names.get(id)).join("、")}。仅保存平台，推送方式沿用当前设置。`,
      body: input, initialFocus: input,
      buttons: [
        { id: "cancel", label: "取消" },
        { id: "save", label: "保存", kind: "primary", onClick() {
          const name = input.value.trim();
          const fresh = readPreferences(key, ids);
          if (!name || fresh.groups.some(g => g.name === name)) {
            input.setCustomValidity(!name ? "请输入组合名称" : "已有同名组合，请换个名称");
            input.focus();
            input.reportValidity();
            return false;
          }
          return commit({ ...fresh, groups: [...fresh.groups, { name, ids: selected }] });
        } }
      ],
      onOpen({ box }) {
        input.addEventListener("input", () => input.setCustomValidity(""));
        input.addEventListener("keydown", e => {
          if (e.key === "Enter" && !e.isComposing) box.querySelector('[data-id="save"]').click();
        });
      }
    });
    if (choice === "save") {
      renderGroups();
      save.focus();
    }
  }

  async function removeGroup(group) {
    const choice = await openPushDialog({ title: `删除组合「${group.name}」？`, text: "当前勾选的平台会保留。",
      buttons: [{ id: "cancel", label: "取消", focus: true }, { id: "delete", label: "删除", kind: "danger" }] });
    if (choice !== "delete") return;
    const fresh = readPreferences(key, ids);
    if (commit({ ...fresh, groups: fresh.groups.filter(g => g.name !== group.name) })) {
      renderGroups();
      (bar.querySelector("button:not(:disabled)") || list.querySelector("input:not(:disabled)"))?.focus();
    }
  }

  function renderGroups() {
    bar.replaceChildren();
    for (const group of prefs.groups) {
      const chip = node("span", "pp-chip");
      const apply = button("pp-apply", group.name, () => {
        if (cfg.state.running) return;
        const available = selectableIds();
        const selected = group.ids.filter(id => available.includes(id));
        if (!selected.length) return cfg.toast("组合内的平台当前均不可用");
        expanded = false;
        applySelection(selected);
        const skipped = group.ids.filter(id => !selected.includes(id));
        if (skipped.length) cfg.toast(`已跳过不可用的平台：${skipped.map(id => names.get(id)).join("、")}`);
        announce(`已应用${group.name}，选中 ${selected.length} 个平台`);
      });
      apply.title = group.ids.map(id => names.get(id)).join("、");
      apply.setAttribute("aria-label", `应用组合${group.name}：${apply.title}`);
      const remove = button("pp-delete", "×", () => removeGroup(group));
      remove.setAttribute("aria-label", `删除组合${group.name}`);
      chip.append(apply, remove);
      bar.append(chip);
    }
    bar.append(save);
    save.disabled = !cfg.getSelected().length;
  }

  function decorate(row, id) {
    const info = row.querySelector(".platform-info");
    const name = info?.querySelector(".platform-name");
    if (!name || info.querySelector(".pp-pin")) return;
    const pin = button("pp-pin", "", () => {
      const fresh = readPreferences(key, ids);
      const pins = fresh.pins.includes(id) ? fresh.pins.filter(x => x !== id) : [...fresh.pins, id];
      if (!commit({ ...fresh, pins })) return;
      if (!pins.includes(id)) {
        expanded = true;
        expandedTop = cfg.getSelected();
      }
      layout();
      pin.focus();
    });
    pin.setAttribute("aria-label", `固定${names.get(id)}`);
    const line = node("div", "pp-line");
    name.before(line);
    line.append(name);
    const tag = info.querySelector(".pp-mode");
    if (tag) line.append(tag);
    line.append(pin);
    const desc = info.querySelector(".platform-desc");
    if (desc) {
      desc.id = `pp-desc-${id}`;
      desc.hidden = true;
      const detail = button("pp-detail", "详情", () => {
        desc.hidden = !desc.hidden;
        detail.setAttribute("aria-expanded", String(!desc.hidden));
      });
      detail.setAttribute("aria-label", `${names.get(id)}推送详情`);
      detail.setAttribute("aria-expanded", "false");
      detail.setAttribute("aria-controls", desc.id);
      line.append(detail);
    }
  }

  function layout() {
    const rows = new Map([...list.querySelectorAll(".platform-item[data-id]")].map(row => [row.dataset.id, row]));
    const selected = cfg.getSelected();
    const top = new Set([...prefs.pins, ...frequent, ...receipts()]);
    (expanded ? expandedTop : selected).forEach(id => top.add(id));
    if (!expanded) {
      const activeId = document.activeElement?.closest(".platform-item")?.dataset.id;
      if (ids.includes(activeId)) top.add(activeId);
    }
    for (const id of ids) {
      if (top.size >= 4) break;
      top.add(id);
    }
    const rest = ids.filter(id => !top.has(id));
    const running = !!cfg.state.running;
    bar.hidden = running;
    save.disabled = !selected.length;
    const heading = list.parentElement.querySelector(".platform-head > span:first-child");
    if (heading) heading.textContent = running ? "推送平台" : prefs.pins.length || frequent.length ? "常用平台优先" : "选择平台";
    more.hidden = running || !rest.length;
    toggle.textContent = expanded ? "收起其他平台 ▴" : `展开其他 ${rest.length} 个平台 ▾`;
    toggle.setAttribute("aria-expanded", String(expanded));
    for (const [id, row] of rows) {
      decorate(row, id);
      row.hidden = !running && !expanded && !top.has(id);
      const pin = row.querySelector(".pp-pin");
      if (!pin) continue;
      const pinned = prefs.pins.includes(id);
      pin.disabled = running;
      pin.textContent = pinned ? "★" : "☆";
      pin.title = pinned ? "取消固定" : "固定到顶部";
      pin.setAttribute("aria-pressed", String(pinned));
    }
    // 只移动顺序有变化的节点，避免重置正在输入的短标题、社区名等控件。
    const order = [...top].map(id => rows.get(id)).filter(Boolean);
    order.push(more, ...rest.map(id => rows.get(id)).filter(Boolean));
    const active = list.contains(document.activeElement) && document.activeElement;
    order.forEach((row, i) => {
      if (list.children[i] !== row) list.insertBefore(row, list.children[i] || null);
    });
    if (active && active !== document.activeElement) active.focus({ preventScroll: true });
  }

  function open() {
    const token = ++revision;
    expanded = false;
    prefs = readPreferences(key, ids);
    renderGroups();
    layout();
    loadPushHistory().then(history => {
      if (revision !== token) return;
      frequent = frequentPlatforms(history, kind, ids);
      layout();
    });
  }
  return { open, layout };
}

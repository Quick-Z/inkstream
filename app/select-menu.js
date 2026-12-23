/** 自绘选择器。保留 select 的表单语义，列表只在打开时按当前选项生成。 */
import { attachMenuKeys } from "./menu-keys.js";
import { icon } from "./icons.js";
import { bindField, commitField, createPopover, fieldLabel } from "./field-popover.js";

const CARET = '<svg class="sel-caret" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9.5 6 6 6-6"/></svg>';

function option(label, selected) {
  const item = document.createElement("button");
  item.type = "button";
  item.className = "menu-item sel-item";
  item.setAttribute("role", "option");
  item.setAttribute("aria-selected", String(selected));
  item.classList.toggle("is-current", selected);
  item.innerHTML = `<span class="menu-text"></span><span class="menu-check" aria-hidden="true">${icon("check", 14)}</span>`;
  item.firstChild.textContent = label;
  return item;
}

export function upgradeSelect(select) {
  if (!select || select.tagName !== "SELECT" || select.hasAttribute("data-custom-field")) return;
  const root = document.createElement("span");
  root.className = "sel";
  const trigger = document.createElement("button");
  trigger.type = "button";
  trigger.className = "input sel-trigger";
  trigger.innerHTML = `<span class="sel-value"></span>${CARET}`;
  root.append(trigger);
  const popup = bindField(select, root, trigger, label => {
    const opt = select.selectedOptions[0];
    const text = opt?.label.trim() || "";
    trigger.firstChild.textContent = text;
    trigger.title = opt?.title || select.title || (text.length > 18 ? text : "");
    trigger.setAttribute("aria-label", [label, text].filter(Boolean).join("，"));
  });
  const { panel, close } = popup;
  panel.classList.add("menu", "sel-menu");
  panel.setAttribute("role", "listbox");
  trigger.setAttribute("aria-haspopup", "listbox");

  function open() {
    if (popup.isOpen() || select.matches(":disabled")) return;
    panel.replaceChildren();
    const selected = select.selectedIndex;
    let parent = panel, group;
    for (const opt of select.options) {
      const next = opt.closest("optgroup");
      if (opt.hidden || next?.hidden) continue;
      if (group !== next) {
        parent = panel;
        group = next;
        if (group) {
          parent = document.createElement("div");
          parent.setAttribute("role", "group");
          parent.setAttribute("aria-label", group.label);
          const title = document.createElement("div");
          title.className = "menu-label";
          title.textContent = group.label;
          parent.append(title);
          panel.append(parent);
        }
      }
      const index = opt.index;
      const item = option(opt.label, index === selected);
      if (opt.title) item.title = opt.title;
      item.disabled = opt.disabled || !!group?.disabled;
      item.addEventListener("click", () => {
        close(true);
        if (!select.disabled) commitField(select, index, "selectedIndex");
      });
      parent.append(item);
    }
    if (!panel.querySelector("button:enabled")) return;
    popup.open(() => attachMenuKeys(panel, { onClose: () => close(true), returnFocus: trigger }));
  }
  trigger.addEventListener("click", () => popup.isOpen() ? close(true) : open());
  trigger.addEventListener("keydown", e => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      open();
    }
  });
  return { sync: popup.sync, open, close };
}

/** 可自由填写的下拉框。输入和方向键筛选时保持输入焦点，允许提交列表之外的名称。 */
export function suggestValues(input, values) {
  const root = document.createElement("span");
  root.className = "sel sel-combo";
  input.replaceWith(root);
  root.innerHTML = CARET;
  root.prepend(input);
  const popup = createPopover(input, fieldLabel(input), root);
  const { panel } = popup;
  panel.classList.add("menu", "sel-menu");
  panel.setAttribute("role", "listbox");
  input.setAttribute("role", "combobox");
  input.setAttribute("aria-autocomplete", "list");
  input.setAttribute("aria-haspopup", "listbox");
  let active = -1;
  function choose(value) {
    popup.close();
    commitField(input, value);
    input.focus();
  }
  function highlight(index) {
    active = index;
    const item = panel.children[index];
    for (const child of panel.children) child.classList.toggle("is-active", child === item);
    if (!item) return input.removeAttribute("aria-activedescendant");
    input.setAttribute("aria-activedescendant", item.id);
    item.scrollIntoView?.({ block: "nearest" });
  }
  function show(filter) {
    const query = filter ? input.value.toLowerCase().trim() : "";
    const list = values.filter(value => value.toLowerCase().includes(query));
    if (!list.length) return popup.close();
    panel.replaceChildren();
    list.forEach((value, index) => {
      const item = option(value, input.value === value);
      item.id = `${panel.id}-${index}`;
      item.tabIndex = -1;
      item.addEventListener("mousedown", e => e.preventDefault());
      item.addEventListener("click", () => choose(value));
      panel.append(item);
    });
    popup.open(() => {
      root.dataset.menuKeys = "1";
      return () => { delete root.dataset.menuKeys; input.removeAttribute("aria-activedescendant"); };
    });
    popup.place();
    highlight(-1);
  }
  input.addEventListener("click", () => popup.isOpen() ? popup.close() : show(false));
  input.addEventListener("input", e => { if (e.isTrusted && !e.isComposing) show(true); });
  input.addEventListener("compositionend", () => show(true));
  input.addEventListener("keydown", e => {
    if (e.isComposing) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!popup.isOpen()) show(false);
      const n = panel.children.length;
      highlight(e.key === "ArrowDown" ? (active + 1) % n : active <= 0 ? n - 1 : active - 1);
    } else if (popup.isOpen()) {
      if (e.key === "Escape" || (e.key === "Enter" && active >= 0)) {
        e.preventDefault();
        e.stopPropagation();
        if (e.key === "Enter") panel.children[active].click();
        else popup.close();
      } else if (e.key === "Tab" || e.key === "Enter") popup.close();
    }
  });
}

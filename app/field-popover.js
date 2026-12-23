/** 表单弹层。显示在浏览器顶层，DOM 仍归属当前对话框，避免滚动容器裁切和焦点越界。 */
let serial = 0;
const widgets = new WeakMap();

export function fieldLabel(field) {
  const label = field.labels?.[0] || field.closest(".te-field, label");
  const text = label && [...label.childNodes].find(node => node !== field && !node.contains(field) && node.textContent.trim());
  return field.getAttribute("aria-label") || label?.querySelector(".te-label, .tr-label")?.textContent.trim() ||
    text?.textContent.trim() || field.name;
}

export function fieldTrigger(field) {
  return widgets.get(field) || field;
}

/** 原控件保留表单值、约束校验和事件。同步业务代码直接赋值以及异步更新的选项。 */
export function bindField(field, root, trigger, render) {
  const win = field.ownerDocument.defaultView;
  const labels = Array.from(field.labels || []);
  const label = fieldLabel(field);
  const popup = createPopover(trigger, label, root);
  widgets.set(field, trigger);
  field.dataset.customField = "";
  field.after(root);
  trigger.id = `${popup.panel.id}-trigger`;
  for (const el of labels) el.htmlFor = trigger.id;
  function sync() {
    trigger.disabled = field.disabled;
    root.hidden = field.hidden;
    if (field.disabled || field.hidden) popup.close();
    for (const attr of ["aria-invalid", "aria-describedby"]) {
      if (field.hasAttribute(attr)) trigger.setAttribute(attr, field.getAttribute(attr));
      else trigger.removeAttribute(attr);
    }
    render(label);
  }
  const proto = field.tagName === "SELECT" ? win.HTMLSelectElement.prototype : win.HTMLInputElement.prototype;
  for (const key of field.tagName === "SELECT" ? ["value", "selectedIndex"] : ["value"]) {
    const { get, set } = Object.getOwnPropertyDescriptor(proto, key);
    Object.defineProperty(field, key, {
      configurable: true, get,
      set(value) { set.call(this, value); sync(); }
    });
  }
  new win.MutationObserver((changes) => {
    if (changes.some(change => change.target !== field || change.type !== "attributes")) popup.close();
    sync();
  }).observe(field, {
    attributes: true, childList: true, subtree: true, characterData: true,
    attributeFilter: ["value", "label", "title", "disabled", "selected", "hidden", "aria-invalid", "aria-describedby"]
  });
  field.addEventListener("input", sync);
  field.addEventListener("change", sync);
  field.form?.addEventListener("reset", () => queueMicrotask(sync));
  sync();
  return { ...popup, sync };
}

export function commitField(field, value, key = "value") {
  if (field[key] === value) return;
  field[key] = value;
  const { Event } = field.ownerDocument.defaultView;
  for (const type of ["input", "change"]) field.dispatchEvent(new Event(type, { bubbles: true }));
}

export function createPopover(trigger, label, root = trigger) {
  const doc = trigger.ownerDocument;
  const win = doc.defaultView;
  const panel = doc.createElement("div");
  panel.className = "field-popover";
  panel.id = `field-popup-${++serial}`;
  panel.setAttribute("popover", "manual");
  panel.setAttribute("role", "dialog");
  if (label) panel.setAttribute("aria-label", label);
  trigger.setAttribute("aria-haspopup", "dialog");
  trigger.setAttribute("aria-expanded", "false");
  let cleanup;
  function place(event) {
    if (!cleanup || (event?.target?.nodeType && panel.contains(event.target))) return;
    if (!trigger.isConnected || trigger.closest("[hidden], .hidden") || trigger.matches(":disabled")) return close();
    const r = root.getBoundingClientRect();
    const pad = 8, gap = 6;
    const above = r.top - pad - gap;
    const below = win.innerHeight - r.bottom - pad - gap;
    if (r.bottom < 0 || r.top > win.innerHeight) return close();
    panel.style.setProperty("--anchor-width", `${Math.ceil(r.width)}px`);
    panel.style.setProperty("--available-height", `${Math.max(above, below)}px`);
    const up = panel.offsetHeight > below && above > below;
    panel.style.left = `${Math.max(pad, Math.min(r.left, win.innerWidth - panel.offsetWidth - pad))}px`;
    panel.style.top = `${up ? r.top - gap - panel.offsetHeight : r.bottom + gap}px`;
  }
  function close(restore = false) {
    if (!cleanup) return;
    cleanup();
    cleanup = null;
    panel.remove();
    trigger.setAttribute("aria-expanded", "false");
    trigger.removeAttribute("aria-controls");
    if (restore && trigger.isConnected) trigger.focus({ preventScroll: true });
  }
  function outside(e) {
    if (!panel.contains(e.target) && !root.contains(e.target)) close();
  }
  function open(onShow) {
    if (cleanup || trigger.disabled || !trigger.isConnected) return;
    (trigger.closest('[role="dialog"], .modal') || doc.body).append(panel);
    trigger.setAttribute("aria-controls", panel.id);
    trigger.setAttribute("aria-expanded", "true");
    const controller = new win.AbortController();
    const opts = { capture: true, signal: controller.signal };
    doc.addEventListener("pointerdown", outside, opts);
    doc.addEventListener("focusin", outside, opts);
    win.addEventListener("resize", place, opts);
    win.addEventListener("scroll", place, opts);
    win.addEventListener("blur", () => close(), { signal: controller.signal });
    const observer = new win.MutationObserver(() => {
      if (!panel.isConnected || !trigger.isConnected || trigger.closest(".hidden, [hidden]") || trigger.matches(":disabled")) close();
    });
    for (let parent = trigger.parentElement; parent; parent = parent.parentElement) {
      observer.observe(parent, { childList: true, attributes: true, attributeFilter: ["hidden", "class", "disabled"] });
    }
    let detach;
    cleanup = () => { controller.abort(); observer.disconnect(); detach?.(); };
    panel.showPopover?.();
    place();
    detach = onShow?.();
  }
  return { panel, trigger, open, close, place, isOpen: () => !!cleanup };
}

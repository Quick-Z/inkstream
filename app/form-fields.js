/** 页内表单和弹窗共用的选择控件。仅替换可见交互，原表单仍负责提交和约束。 */
import { upgradeSelect } from "./select-menu.js";
import { bindField, commitField } from "./field-popover.js";
import { localInput, readLocalInput } from "./content-plan-calendar.js";
import { icon } from "./icons.js";

const pad = n => String(n).padStart(2, "0");
const weekdays = "一二三四五六日";

function picker(field) {
  if (field.hasAttribute("data-custom-field")) return;
  const color = field.type === "color";
  const date = field.type === "datetime-local";
  const root = document.createElement("span");
  root.className = `sel ${color ? "color-field" : date ? "date-field" : "time-field"}`;
  const trigger = document.createElement("button");
  trigger.type = "button";
  trigger.className = color ? "color-trigger" : "input sel-trigger";
  if (!color) trigger.innerHTML = `<span class="sel-value"></span>${icon(date ? "calendar" : "clock")}`;
  root.append(trigger);
  const popup = bindField(field, root, trigger, label => {
    const value = field.value.replace("T", " ");
    if (color) trigger.style.setProperty("--swatch", value);
    else trigger.firstChild.textContent = value || (date ? "选择日期和时间" : "选择时间");
    trigger.classList.toggle("is-empty", !value);
    trigger.setAttribute("aria-label", [label, value].filter(Boolean).join("，"));
  });
  const { panel, close } = popup;
  panel.classList.add("picker-panel");
  panel.dataset.menuKeys = "1";
  function open() {
    if (popup.isOpen()) return close(true);
    if (field.matches(":disabled")) return;
    panel.innerHTML = `<div class="picker-body"></div><p class="picker-error" role="alert"></p>
      <div class="picker-actions"><button type="button" class="btn tiny" data-cancel>取消</button>
      <button type="button" class="btn tiny primary" data-apply>确定</button></div>`;
    const body = panel.firstElementChild;
    const error = panel.querySelector(".picker-error");
    const read = color ? colorEditor(body, field.value) : calendarEditor(body, field, date);
    const apply = () => {
      const value = read();
      if (!value) {
        error.textContent = color ? "请填写六位十六进制色值" : "请选择有效的本地时间";
        popup.place();
        return;
      }
      close(true);
      if (!field.matches(":disabled")) commitField(field, value);
    };
    panel.querySelector("[data-apply]").onclick = apply;
    panel.querySelector("[data-cancel]").onclick = () => close(true);
    panel.oninput = () => { error.textContent = ""; };
    panel.onkeydown = e => {
      if (e.isComposing) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        close(true);
      } else if (e.key === "Enter" && e.target.tagName === "INPUT") {
        e.preventDefault();
        apply();
      } else if (e.key === "Tab") {
        const controls = [...panel.querySelectorAll("button:enabled, input:enabled")].filter(el => el.tabIndex >= 0);
        if (e.target === (e.shiftKey ? controls[0] : controls.at(-1))) {
          e.preventDefault();
          (e.shiftKey ? controls.at(-1) : controls[0]).focus();
        }
      }
    };
    popup.open(() => { body.querySelector("[data-initial]")?.focus({ preventScroll: true }); });
  }
  trigger.addEventListener("click", open);
  trigger.addEventListener("keydown", e => {
    if (e.key === "ArrowDown" && !popup.isOpen()) { e.preventDefault(); open(); }
  });
}

/** 日历只做年月日运算。确定时再按系统时区校验，可识别夏令时跳过的时间。 */
function calendarEditor(body, field, withDate) {
  const now = () => localInput(Date.now());
  const original = field.value || now();
  const [h, m] = original.slice(-5).split(":");
  body.innerHTML = `${withDate ? '<div class="picker-calendar"></div>' : ""}
    <div class="picker-time"><span>时间</span>
      <input class="input" aria-label="小时" type="number" min="0" max="23" value="${h}" ${withDate ? "" : "data-initial"}>
      <span>:</span><input class="input" aria-label="分钟" type="number" min="0" max="59" value="${m}">
      <button type="button" class="link-btn">现在</button></div>`;
  const [hour, minute] = body.querySelectorAll("input");
  for (const part of [hour, minute]) {
    part.required = true;
    part.onfocus = () => part.select();
    part.onblur = () => { if (part.validity.valid) part.value = pad(part.valueAsNumber); };
  }
  const calendar = withDate ? monthGrid(body.firstChild, original.slice(0, 10), field.min, field.max) : null;
  body.querySelector(".picker-time button").onclick = () => {
    const time = now();
    hour.value = time.slice(11, 13);
    minute.value = time.slice(14);
    calendar?.set(time.slice(0, 10));
  };
  return () => {
    for (const input of [hour, minute]) {
      if (!input.validity.valid) { input.focus(); return null; }
    }
    const clock = `${pad(hour.valueAsNumber)}:${pad(minute.valueAsNumber)}`;
    if (!calendar) return clock;
    const value = `${calendar.value()}T${clock}`;
    if ((field.min && value < field.min) || (field.max && value > field.max) || !readLocalInput(value)) return null;
    return value;
  };
}

function monthGrid(root, initial, min, max) {
  const lower = min.slice(0, 10) || "1970-01-01";
  const upper = max.slice(0, 10) || "9999-12-31";
  const today = localInput(Date.now()).slice(0, 10);
  const dateOf = (year, month, day) => new Date(Date.UTC(year, month, day));
  const iso = d => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  let selected = initial;
  let cursor = new Date(initial);
  root.innerHTML = `<div class="picker-month"><button type="button" class="icon-btn" aria-label="上月">‹</button>
    <strong aria-live="polite"></strong><button type="button" class="icon-btn" aria-label="下月">›</button></div>
    <div class="picker-week" aria-hidden="true">${[...weekdays].map(d => `<span>${d}</span>`).join("")}</div>
    <div class="picker-days" role="group" aria-label="选择日期"></div>`;
  const [prev, next] = root.querySelectorAll("button");
  const grid = root.lastElementChild;
  function paint(focus = false) {
    const year = cursor.getUTCFullYear(), month = cursor.getUTCMonth();
    root.querySelector("strong").textContent = `${year} 年 ${month + 1} 月`;
    prev.disabled = iso(dateOf(year, month, 1)) <= lower;
    next.disabled = iso(dateOf(year, month + 1, 0)) >= upper;
    const offset = (dateOf(year, month, 1).getUTCDay() + 6) % 7;
    grid.replaceChildren();
    for (let i = 1 - offset; i <= 42 - offset; i++) {
      const d = dateOf(year, month, i);
      const date = iso(d);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = d.getUTCDate();
      btn.disabled = d.getUTCFullYear() > 9999 || date < lower || date > upper;
      btn.classList.toggle("is-adjacent", d.getUTCMonth() !== month);
      btn.setAttribute("aria-label", date);
      btn.setAttribute("aria-pressed", String(date === selected));
      if (date === today) btn.setAttribute("aria-current", "date");
      btn.tabIndex = date === iso(cursor) ? 0 : -1;
      if (!btn.tabIndex) btn.dataset.initial = "";
      btn.onclick = () => { selected = date; cursor = d; paint(true); };
      grid.append(btn);
    }
    if (focus) grid.querySelector("[data-initial]").focus({ preventScroll: true });
  }
  function move(months, days = 0, focus = false) {
    const y = cursor.getUTCFullYear(), m = cursor.getUTCMonth() + months;
    const d = dateOf(y, m, Math.min(cursor.getUTCDate(), dateOf(y, m + 1, 0).getUTCDate()) + days);
    cursor = new Date(d.getUTCFullYear() > 9999 || iso(d) > upper ? upper : iso(d) < lower ? lower : d);
    paint(focus);
  }
  prev.onclick = () => move(-1);
  next.onclick = () => move(1);
  grid.onkeydown = e => {
    const delta = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
    const step = { PageUp: -1, PageDown: 1 }[e.key];
    if (!step && !delta) return;
    e.preventDefault();
    move((step || 0) * (e.shiftKey ? 12 : 1), delta, true);
  };
  paint();
  return { value: () => selected, set(date) { cursor = new Date(date); selected = date; paint(); } };
}

/** RGB 滑块与十六进制值双向同步。取消或点外部时保留原来的颜色。 */
function colorEditor(body, value) {
  body.innerHTML = `<div class="picker-color"><i></i><input class="input" aria-label="十六进制颜色" spellcheck="false" maxlength="7" data-initial></div>
    ${["红", "绿", "蓝"].map(label => `<label class="picker-channel">${label}<input type="range" min="0" max="255"><output></output></label>`).join("")}`;
  const hex = body.querySelector("input");
  const channels = [...body.querySelectorAll("[type=range]")];
  const parse = () => /^#?[\da-f]{6}$/i.test(hex.value) ? `#${hex.value.slice(-6).toLowerCase()}` : null;
  function refresh() {
    const color = parse();
    hex.setAttribute("aria-invalid", String(!color));
    if (!color) return;
    body.querySelector("i").style.background = color;
    channels.forEach((input, i) => {
      const channel = parseInt(color.slice(i * 2 + 1, i * 2 + 3), 16);
      input.value = channel;
      input.nextElementSibling.value = channel;
    });
  }
  hex.value = value;
  hex.oninput = refresh;
  hex.onfocus = () => hex.select();
  for (const input of channels) input.oninput = () => {
    hex.value = "#" + channels.map(el => pad(el.valueAsNumber.toString(16))).join("");
    refresh();
  };
  refresh();
  return parse;
}

export function mountFields(root) {
  root.querySelectorAll("select").forEach(upgradeSelect);
  root.querySelectorAll('input:is([type="time"], [type="datetime-local"], [type="color"])').forEach(picker);
}

/** 设置页共享的平台开关卡片。数据读写由各分栏负责。 */
import { platformIcon } from "../shared/brand-icons.js";

function el(tag, cls, text) {
  const node = document.createElement(tag);
  node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}

export function makePlatformCard(def, { checked, action, enabledNote, onChange }) {
  const card = el("li", "auto-pub-card");
  const top = el("div", "auto-pub-top");
  const icon = el("span", "auto-pub-icon");
  icon.setAttribute("aria-hidden", "true");
  icon.innerHTML = platformIcon(def.id, 32);

  const main = el("div", "auto-pub-main");
  const title = el("div", "auto-pub-title", def.name);
  const disabled = def.ready === false;
  const badge = el("span", "option-badge", disabled ? "即将支持" : "已开启");
  title.appendChild(badge);
  main.append(title, el("div", "auto-pub-desc", def.desc));

  const label = el("label", "inline-switch auto-pub-switch");
  const input = document.createElement("input");
  input.type = "checkbox";
  input.disabled = disabled;
  input.setAttribute("role", "switch");
  input.setAttribute("aria-label", `${def.name} ${action}`);
  label.classList.toggle("is-disabled", disabled);
  const track = el("span", "inline-switch-track");
  track.setAttribute("aria-hidden", "true");
  label.append(input, track);
  top.append(icon, main, label);
  card.appendChild(top);

  const note = enabledNote ? el("div", "auto-pub-note", enabledNote) : null;
  if (note) card.appendChild(note);

  function sync(on) {
    input.checked = on && !disabled;
    input.setAttribute("aria-checked", String(input.checked));
    card.classList.toggle("is-on", input.checked);
    badge.hidden = !disabled && !input.checked;
    if (note) note.hidden = !input.checked;
  }

  sync(checked);
  input.addEventListener("change", () => {
    sync(input.checked);
    onChange(def, input, sync);
  });
  return { card, sync };
}

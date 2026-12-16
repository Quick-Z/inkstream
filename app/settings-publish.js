/** 墨川 — 设置页「自动发布」
 *
 * 默认全部关闭。每个平台单独一张卡片、一个开关，打开后推送时才会在内容填好后
 * 继续点这个平台的发布按钮；关着就仍然只存草稿或停在发布前。
 */

import {
  AUTO_PUBLISH_PLATFORMS,
  loadAutoPublishMap,
  saveAutoPublishMap,
  autoPublishOn
} from "../shared/auto-publish.js";
import { platformIcon } from "../shared/brand-icons.js";
import { confirmDialog, toast } from "./delete-undo.js";

const listEl = document.getElementById("auto-publish-list");

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}

function makeSwitch(checked, onChange) {
  const label = el("label", "inline-switch");
  const input = document.createElement("input");
  input.type = "checkbox";
  input.checked = !!checked;
  input.setAttribute("role", "switch");
  input.setAttribute("aria-checked", checked ? "true" : "false");
  const track = el("span", "inline-switch-track");
  track.setAttribute("aria-hidden", "true");
  label.append(input, track);
  input.addEventListener("change", () => {
    input.setAttribute("aria-checked", input.checked ? "true" : "false");
    onChange(input);
  });
  return { label, input };
}

function makeCard(def, map, onChange) {
  const li = el("li", "auto-pub-card");

  const top = el("div", "auto-pub-top");

  const icon = el("span", "auto-pub-icon");
  icon.innerHTML = platformIcon(def.id, 32);

  const main = el("div", "auto-pub-main");
  const title = el("div", "auto-pub-title");
  const badge = el("span", "option-badge");
  const desc = el("div", "auto-pub-desc", def.desc);

  const note = el("div", "auto-pub-note");

  const sync = (on) => {
    li.classList.toggle("is-on", on);
    badge.textContent = on ? "已开启" : "默认关闭";
    badge.classList.toggle("is-danger", on);
    note.textContent = on ? "已开启：推送时会在内容填好后自动发布" : "";
    note.hidden = !on;
  };
  sync(autoPublishOn(map, def.id));

  title.append(document.createTextNode(def.name), badge);
  main.append(title, desc);

  const { label, input } = makeSwitch(autoPublishOn(map, def.id), (box) => onChange(def, box, sync));
  input.setAttribute("aria-label", `${def.name} 自动发布`);
  label.classList.add("auto-pub-switch");
  top.append(icon, main, label);
  li.append(top, note);
  return li;
}

/** 读回存储并重画；切换失败时以存储里的值为准 */
async function render(map = null) {
  if (!listEl) return;
  const current = map || (await loadAutoPublishMap());
  listEl.innerHTML = "";
  AUTO_PUBLISH_PLATFORMS.forEach((def) => {
    listEl.appendChild(makeCard(def, current, onToggle));
  });
}

async function onToggle(def, input, sync) {
  const on = input.checked;
  if (on) {
    const ok = await confirmDialog({
      title: `开启「${def.name}」自动发布？`,
      text: `开启后，推送到 ${def.name} 时会在标题、正文和图片都填好后自动点发布，内容会直接公开可见。平台要求补充分类、标签、封面或声明时，墨川会停在发布弹窗里，不会强行点击。`,
      confirmLabel: "开启自动发布",
      cancelLabel: "取消"
    });
    if (!ok) {
      input.checked = false;
      input.setAttribute("aria-checked", "false");
      return;
    }
  }

  const map = await loadAutoPublishMap();
  const prev = autoPublishOn(map, def.id);
  map[def.id] = on;
  try {
    await saveAutoPublishMap(map);
    sync(on);
    toast(on ? `已开启 ${def.name} 自动发布` : `已关闭 ${def.name} 自动发布`);
  } catch (e) {
    input.checked = !on;
    input.setAttribute("aria-checked", input.checked ? "true" : "false");
    sync(prev);
    toast("这个开关没保存上，再试一次", { tone: "error" });
  }
}

export async function mountAutoPublish() {
  if (!listEl) return;
  await render();
}

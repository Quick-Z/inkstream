/** 墨川 — 设置页「自动发布」
 *
 * 默认全部关闭。每个平台单独一张卡片、一个开关，打开后推送时才会在内容填好后
 * 继续点这个平台的发布按钮；关着就仍然只存草稿或停在发布前。
 * 右上角的「全部平台」是总开关：一键开启或关闭全部平台。
 */

import {
  AUTO_PUBLISH_PLATFORMS,
  loadAutoPublishMap,
  saveAutoPublishMap,
  autoPublishOn
} from "../shared/auto-publish.js";
import { platformIcon } from "../shared/brand-icons.js";
import { toast } from "./delete-undo.js";

const listEl = document.getElementById("auto-publish-list");
const allInput = document.getElementById("auto-publish-all");
const allWrap = document.getElementById("auto-publish-all-wrap");

let busyAll = false;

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

function updateMaster(map) {
  if (!allInput) return;
  const allOn =
    AUTO_PUBLISH_PLATFORMS.length > 0 && AUTO_PUBLISH_PLATFORMS.every((p) => autoPublishOn(map, p.id));
  const anyOn = AUTO_PUBLISH_PLATFORMS.some((p) => autoPublishOn(map, p.id));
  allInput.checked = allOn;
  allInput.setAttribute("aria-checked", allOn ? "true" : anyOn ? "mixed" : "false");
  if (allWrap) allWrap.classList.toggle("is-partial", anyOn && !allOn);
}

function makeCard(def, map, onChange) {
  const li = el("li", "auto-pub-card");

  const top = el("div", "auto-pub-top");

  const icon = el("span", "auto-pub-icon");
  icon.innerHTML = platformIcon(def.id, 32);

  const main = el("div", "auto-pub-main");
  const title = el("div", "auto-pub-title");
  const badge = el("span", "option-badge", "已开启");
  badge.hidden = true;
  const desc = el("div", "auto-pub-desc", def.desc);

  const note = el("div", "auto-pub-note");

  const sync = (on) => {
    li.classList.toggle("is-on", on);
    badge.hidden = !on;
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
  updateMaster(current);
  listEl.innerHTML = "";
  AUTO_PUBLISH_PLATFORMS.forEach((def) => {
    listEl.appendChild(makeCard(def, current, onToggle));
  });
}

async function onToggle(def, input, sync) {
  const on = input.checked;

  const map = await loadAutoPublishMap();
  const before = { ...map };
  map[def.id] = on;
  try {
    const saved = await saveAutoPublishMap(map);
    sync(on);
    updateMaster(saved || map);
    toast(on ? `已开启 ${def.name} 自动发布` : `已关闭 ${def.name} 自动发布`);
  } catch (e) {
    input.checked = !on;
    input.setAttribute("aria-checked", input.checked ? "true" : "false");
    sync(autoPublishOn(before, def.id));
    updateMaster(before);
    toast("这个开关没保存上，再试一次", { tone: "error" });
  }
}

/** 总开关：全部已开时点一下全部关闭；否则（全关或部分开启）点一下全部开启 */
async function onToggleAll() {
  if (!allInput || busyAll) return;
  const map = await loadAutoPublishMap();
  const allOn =
    AUTO_PUBLISH_PLATFORMS.length > 0 && AUTO_PUBLISH_PLATFORMS.every((p) => autoPublishOn(map, p.id));
  const turnOn = !allOn;
  busyAll = true;
  allInput.disabled = true;
  const next = {};
  if (turnOn) {
    AUTO_PUBLISH_PLATFORMS.forEach((p) => {
      next[p.id] = true;
    });
  }
  try {
    const saved = await saveAutoPublishMap(next);
    await render(saved || next);
    toast(turnOn ? `已开启全部 ${AUTO_PUBLISH_PLATFORMS.length} 个平台自动发布` : "已关闭全部平台自动发布");
  } catch (e) {
    updateMaster(map);
    toast("总开关没保存上，再试一次", { tone: "error" });
  } finally {
    busyAll = false;
    allInput.disabled = false;
  }
}

export async function mountAutoPublish() {
  if (!listEl) return;
  if (allInput) {
    allInput.addEventListener("change", () => {
      onToggleAll();
    });
  }
  await render();
}

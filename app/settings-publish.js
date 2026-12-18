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
import { makePlatformCard } from "./settings-platform-card.js";
import { toast } from "./delete-undo.js";

const listEl = document.getElementById("auto-publish-list");
const allInput = document.getElementById("auto-publish-all");
const allWrap = document.getElementById("auto-publish-all-wrap");

let busyAll = false;

function updateMaster(map) {
  if (!allInput) return;
  const allOn =
    AUTO_PUBLISH_PLATFORMS.length > 0 && AUTO_PUBLISH_PLATFORMS.every((p) => autoPublishOn(map, p.id));
  const anyOn = AUTO_PUBLISH_PLATFORMS.some((p) => autoPublishOn(map, p.id));
  allInput.checked = allOn;
  allInput.setAttribute("aria-checked", allOn ? "true" : anyOn ? "mixed" : "false");
  if (allWrap) allWrap.classList.toggle("is-partial", anyOn && !allOn);
}

/** 读回存储并重画；切换失败时以存储里的值为准 */
async function render(map = null) {
  if (!listEl) return;
  const current = map || (await loadAutoPublishMap());
  updateMaster(current);
  listEl.innerHTML = "";
  AUTO_PUBLISH_PLATFORMS.forEach((def) => {
    const { card } = makePlatformCard(def, {
      checked: autoPublishOn(current, def.id),
      action: "自动发布",
      enabledNote: "已开启：推送时会在内容填好后自动发布",
      onChange: onToggle
    });
    listEl.appendChild(card);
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

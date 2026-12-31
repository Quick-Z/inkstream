/** 设置页「自动发布」。总开关和单项共用一份设置，按点击顺序保存。 */
import {
  AUTO_PUBLISH_KEY,
  AUTO_PUBLISH_PLATFORMS,
  autoPublishOn,
  saveAutoPublishMap
} from "../shared/auto-publish.js";
import { makePlatformCard } from "./settings-platform-card.js";
import { confirmDialog, toast } from "./delete-undo.js";

// 通用的发布行为在页首说明，卡片只补充分开设置的范围和平台差异。
const NOTES = {
  juejin: "仅长文",
  juejin_pin: "与掘金长文分开设置",
  cnblogs: "关闭时停在编辑页",
  toutiao: "预览后自动确认发布",
  xhs: "仅图文笔记",
  instagram: "网页版没有草稿箱",
  reddit: "草稿不保留图片",
  watcha: "没有草稿箱"
};

export async function mountAutoPublish() {
  const list = document.getElementById("auto-publish-list");
  const all = document.getElementById("auto-publish-all");
  if (!list || !all) return;
  const master = all.closest("label");
  const cards = new Map();
  const pending = [];
  let saved;
  let confirmingAll = false;

  // 运行时的 loadAutoPublishMap 会把读取失败当成全关。设置页不能据此覆盖原值。
  async function readSettings() {
    const before = saved;
    const stored = await chrome.storage.local.get(AUTO_PUBLISH_KEY);
    const value = stored[AUTO_PUBLISH_KEY];
    if (value !== undefined && (!value || typeof value !== "object" || Array.isArray(value))) {
      throw new Error("自动发布设置格式异常");
    }
    // 等待读取时，导入备份或其他标签页可能已经通知了更新的值。
    if (saved === before) saved = value ?? {};
  }

  // 每次只移除已完成的操作。后续选择继续覆盖在已保存值上，失败也无需重建卡片。
  function sync() {
    const changes = Object.assign({}, ...pending.map((item) => item.changes));
    const current = { ...saved, ...changes };
    let count = 0;
    for (const [id, card] of cards) {
      const on = autoPublishOn(current, id);
      card.sync(on, Object.hasOwn(changes, id));
      if (on) count++;
    }
    all.checked = count > 0 && count === cards.size;
    all.indeterminate = count > 0 && !all.checked;
    all.setAttribute("aria-checked", all.indeterminate ? "mixed" : String(all.checked));
    master.classList.toggle("is-partial", all.indeterminate);
    list.setAttribute("aria-busy", String(pending.length > 0));
  }

  async function savePending() {
    // 连续操作只在队首读一次，之后以每次成功写入的结果为准。
    try {
      await readSettings();
    } catch {
      pending.length = 0;
      sync();
      toast("自动发布设置读取失败，本次更改未保存，请重试", { tone: "error" });
      return;
    }
    while (pending.length) {
      const { changes, subject, on } = pending[0];
      const before = saved;
      try {
        const result = await saveAutoPublishMap({ ...saved, ...changes });
        if (saved === before) saved = result;
        if (pending.length === 1) toast(`已${on ? "开启" : "关闭"}${subject}自动发布`);
      } catch {
        toast(`${subject}自动发布没保存上，请重试`, { tone: "error" });
      }
      pending.shift();
      sync();
    }
  }

  function toggle(def, on) {
    const targets = def ? [def] : AUTO_PUBLISH_PLATFORMS;
    const changes = Object.fromEntries(targets.map(({ id }) => [id, on]));
    pending.push({ changes, subject: def ? ` ${def.name} ` : "全部平台", on });
    sync();
    if (pending.length === 1) void savePending();
  }

  all.disabled = true;
  list.setAttribute("aria-busy", "true");
  try {
    await readSettings();
  } catch {
    list.setAttribute("aria-busy", "false");
    toast("自动发布设置读取失败", { tone: "error", action: { label: "重试", onClick: mountAutoPublish } });
    return;
  }
  for (const def of AUTO_PUBLISH_PLATFORMS) {
    const card = makePlatformCard(def, {
      checked: autoPublishOn(saved, def.id),
      action: "自动发布",
      description: NOTES[def.id] || "",
      onChange: (platform, input) => toggle(platform, input.checked)
    });
    cards.set(def.id, card);
    list.appendChild(card.card);
  }
  sync();
  all.disabled = false;
  all.addEventListener("change", async () => {
    if (!all.checked) {
      toggle(null, false);
      return;
    }
    sync();
    if (confirmingAll) return;
    confirmingAll = true;
    try {
      const ok = await confirmDialog({
        title: "开启全部平台的自动发布？",
        text: "开启后，推送时会为所有支持自动发布的平台直接公开发布，内容可能立即公开可见。",
        confirmLabel: "开启全部",
        cancelLabel: "取消",
        danger: true
      });
      if (ok) toggle(null, true);
      else {
        sync();
        all.focus({ preventScroll: true });
      }
    } finally {
      confirmingAll = false;
    }
  });
  chrome.storage.onChanged?.addListener((changes, area) => {
    if (area !== "local" || !changes[AUTO_PUBLISH_KEY]) return;
    saved = changes[AUTO_PUBLISH_KEY].newValue ?? {};
    sync();
  });
}

/**
 * 墨川 — 设置页「页面采集按钮」
 *
 * 按平台开启悬浮按钮，默认全部关闭。
 *
 * 设置存在 chrome.storage.local（内容脚本和后台都要读），打开开关后
 * 会让后台把脚本补注入已经开着的对应平台标签页，不用手动刷新。
 */

import { makePlatformCard } from "./settings-platform-card.js";
import { toast } from "./delete-undo.js";

const KEY = "inkstream:inline-platforms";

// 总开关提示中列出页面上实际显示的操作。
let BUTTONS_TEXT = "「转存」按钮";
/* @dev-only */ BUTTONS_TEXT = "「转存」和「下载」按钮"; /* @end-dev-only */

const PLATFORMS = [
  { id: "instagram", name: "Instagram", desc: "首页、探索和帖子详情", ready: true },
  { id: "xhs", name: "小红书", desc: "首页、搜索和笔记详情", ready: true },
  { id: "x", name: "X (Twitter)", desc: "时间线和单条帖子", ready: true },
  { id: "facebook", name: "Facebook", desc: "动态流和单条帖子", ready: true },
  { id: "reddit", name: "Reddit", desc: "首页、社区和时间线", ready: true },
  /* @dev-only */
  { id: "feishu", name: "飞书", desc: "知识库和云文档", ready: true }
  /* @end-dev-only */
];

function refreshTabs() {
  chrome.runtime.sendMessage({ type: "inkstream:inline-refresh" }).catch(() => {});
}

export async function mountInlineButtons() {
  const list = document.getElementById("inline-platform-list");
  const all = document.getElementById("btn-inline-toggle-all");
  if (!list || !all) return;

  const master = all.closest("label");
  master.title = "一键开启或关闭全部平台的" + BUTTONS_TEXT;
  const ready = PLATFORMS.filter((def) => def.ready);
  const stored = await chrome.storage.local.get(KEY).catch(() => ({}));
  // 从其他版本导入或切换设置时，只保留本版支持的平台开关。
  function knownSettings(value) {
    return Object.fromEntries(ready.filter(({ id }) => typeof value?.[id] === "boolean").map(({ id }) => [id, value[id]]));
  }
  let saved = knownSettings(stored[KEY]);
  const cards = new Map();

  function sync(map) {
    for (const [id, update] of cards) update(map[id] === true);
    const count = ready.filter((def) => map[def.id] === true).length;
    all.checked = count > 0 && count === ready.length;
    all.indeterminate = count > 0 && !all.checked;
    master.classList.toggle("is-partial", all.indeterminate);
  }

  // 串行保存。快速点多个开关时，每次都基于上一次成功保存的设置。
  let pending = Promise.resolve();
  function toggle(def, on) {
    const targets = def ? [def] : ready;
    pending = pending.then(async () => {
      const next = { ...saved };
      for (const target of targets) next[target.id] = on;
      try {
        await chrome.storage.local.set({ [KEY]: next });
        saved = next;
      } catch {
        sync(saved);
        toast("设置没存上，再试一次", { tone: "error" });
        return;
      }
      sync(saved);
      const subject = def ? ` ${def.name} ` : "全部平台";
      toast(`已${on ? "开启" : "关闭"}${subject}的页面采集按钮`, { tone: on ? "success" : "info" });
      if (on) refreshTabs();
    });
  }

  for (const def of PLATFORMS) {
    const { card, sync: update } = makePlatformCard(def, {
      checked: saved[def.id] === true,
      action: "页面采集按钮",
      onChange: (platform, input) => toggle(platform, input.checked)
    });
    list.appendChild(card);
    cards.set(def.id, update);
  }
  sync(saved);
  all.addEventListener("change", () => toggle(null, all.checked));
  // 本页导入备份或在另一标签页修改后，同步卡片和后续切换所依据的设置。
  chrome.storage.onChanged?.addListener((changes, area) => {
    if (area !== "local" || !changes[KEY]) return;
    saved = knownSettings(changes[KEY].newValue);
    sync(saved);
  });
  // 插件重载后，给已经打开的页面补上按钮。
  if (ready.some((def) => saved[def.id] === true)) refreshTabs();
}

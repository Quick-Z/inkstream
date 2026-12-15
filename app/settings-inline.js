/**
 * 墨川 — 设置页「页面采集按钮」
 *
 * 控制哪些平台的页面里直接出现「转存 / 下载」。没准备好的平台先列出来标明「即将支持」，
 * 开关结构不用再改。
 *
 * 设置存在 chrome.storage.local（内容脚本和后台都要读），打开开关后
 * 会让后台把脚本补注入已经开着的对应平台标签页，不用手动刷新。
 */

import { platformIcon } from "../shared/brand-icons.js";
import { toast } from "./delete-undo.js";

const KEY = "inkstream:inline-platforms";

// 商店版只有「转存」（docs/打包规范.md）
let BUTTONS_TEXT = "「转存」按钮";
/* @dev-only */ BUTTONS_TEXT = "「转存」「下载」"; /* @end-dev-only */

const PLATFORMS = [
  {
    id: "instagram",
    name: "Instagram",
    desc: "首页、探索和帖子详情里，每条帖子右上角都出现" + BUTTONS_TEXT + "。",
    ready: true
  },
  {
    id: "xhs",
    name: "小红书",
    desc: "首页、搜索和笔记详情里的卡片，右上角出现" + BUTTONS_TEXT + "。",
    ready: true
  },
  {
    id: "x",
    name: "X（Twitter）",
    desc: "时间线和单条帖子里的按钮。",
    ready: true
  },
  {
    id: "facebook",
    name: "Facebook",
    desc: "动态流和单条帖子里的按钮。",
    ready: true
  },
  {
    id: "reddit",
    name: "Reddit",
    desc: "首页、社区和时间线里的每条帖子，右上角出现" + BUTTONS_TEXT + "。",
    ready: true
  },
  {
    id: "feishu",
    name: "飞书",
    desc: "知识库和云文档页面右上角直接出现" + BUTTONS_TEXT + "。",
    ready: true
  }
];

function makeSwitch(checked, disabled) {
  const label = document.createElement("label");
  label.className = "inline-switch";
  if (disabled) label.classList.add("is-disabled");

  const input = document.createElement("input");
  input.type = "checkbox";
  input.checked = !!checked;
  input.disabled = !!disabled;
  input.setAttribute("role", "switch");
  input.setAttribute("aria-checked", checked ? "true" : "false");

  const track = document.createElement("span");
  track.className = "inline-switch-track";
  track.setAttribute("aria-hidden", "true");

  label.append(input, track);
  return { label, input };
}

function makeRow(def, checked, onChange) {
  const li = document.createElement("li");
  li.className = "inline-plat";
  if (!def.ready) li.classList.add("is-soon");

  const icon = document.createElement("span");
  icon.className = "inline-plat-icon";
  icon.innerHTML = platformIcon(def.id, 32);

  const main = document.createElement("div");
  main.className = "inline-plat-main";

  const title = document.createElement("div");
  title.className = "inline-plat-title";
  title.append(document.createTextNode(def.name));
  if (!def.ready) {
    const badge = document.createElement("span");
    badge.className = "option-badge";
    badge.textContent = "即将支持";
    title.appendChild(badge);
  }

  const desc = document.createElement("div");
  desc.className = "inline-plat-desc";
  desc.textContent = def.desc;

  main.append(title, desc);

  const { label, input } = makeSwitch(checked, !def.ready);
  input.addEventListener("change", () => {
    input.setAttribute("aria-checked", input.checked ? "true" : "false");
    onChange(input.checked);
  });

  li.append(icon, main, label);
  return li;
}

export async function mountInlineButtons() {
  const list = document.getElementById("inline-platform-list");
  if (!list) return;

  const toggleAllBtn = document.getElementById("btn-inline-toggle-all");

  let stored = {};
  try {
    const got = await chrome.storage.local.get(KEY);
    stored = got && got[KEY] && typeof got[KEY] === "object" ? got[KEY] : {};
  } catch (e) {
    stored = {};
  }

  const allOn = () => PLATFORMS.every((def) => !def.ready || stored[def.id] === true);

  const syncToggleAll = () => {
    if (!toggleAllBtn) return;
    const on = allOn();
    toggleAllBtn.textContent = on ? "全部关闭" : "全部开启";
    toggleAllBtn.title = on ? "关闭所有平台的页面采集按钮" : "打开所有平台的页面采集按钮";
  };

  const saveAll = async (on) => {
    const prev = stored;
    const next = { ...stored };
    PLATFORMS.forEach((def) => {
      if (def.ready) next[def.id] = on;
    });
    stored = next;
    try {
      await chrome.storage.local.set({ [KEY]: stored });
    } catch (e) {
      stored = prev;
      toast("设置没存上，再试一次");
      return;
    }
    paint();
    if (on) {
      toast("已打开所有平台的页面采集按钮", { tone: "success" });
      chrome.runtime.sendMessage({ type: "inkstream:inline-refresh" }).catch(() => {});
    } else {
      toast("已关闭所有平台的页面采集按钮");
    }
  };

  if (toggleAllBtn) {
    toggleAllBtn.addEventListener("click", () => {
      // 没全开时一键开全，已经全开时一键关掉
      saveAll(!allOn());
    });
  }

  const paint = () => {
    list.innerHTML = "";
    PLATFORMS.forEach((def) => {
      list.appendChild(
        makeRow(def, stored[def.id] === true, async (on) => {
          stored = { ...stored, [def.id]: on };
          try {
            await chrome.storage.local.set({ [KEY]: stored });
          } catch (e) {
            toast("设置没存上，再试一次");
            return;
          }
          syncToggleAll();
          if (on) {
            toast(`已打开 ${def.name} 页面采集按钮`, { tone: "success" });
            // 已经开着的 Instagram 标签页马上补上按钮，不用手动刷新
            chrome.runtime.sendMessage({ type: "inkstream:inline-refresh" }).catch(() => {});
          } else {
            toast(`已关闭 ${def.name} 页面采集按钮`);
          }
        })
      );
    });
    syncToggleAll();
  };

  paint();
  // 插件更新 / 重载后，已经开着的平台标签页里可能还是旧脚本；打开这页时顺手补一次
  if (PLATFORMS.some((def) => stored[def.id] === true)) {
    chrome.runtime.sendMessage({ type: "inkstream:inline-refresh" }).catch(() => {});
  }
}

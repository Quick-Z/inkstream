import { loadDoc } from "./store.js";
import { openAppPage } from "./nav.js";
import { isModKey, platformKey } from "./keys.js";
import { ICON } from "./icons.js";
import { ENTRY_ICONS } from "./entries.js";
import { untitledLabel, formatWhen } from "../shared/text.js";
import { VIDEO_DRAFT_KEY } from "../shared/video-draft.js";

let activeQuickOpen = null;

/** 页面注册原地切稿回调：同类型页面内用 ⌘K 选中另一篇时，不新开标签页，先保存再原地切换。 */
export function registerQuickOpen(handler) {
  activeQuickOpen = typeof handler === "function" ? handler : null;
  return () => {
    if (activeQuickOpen === handler) activeQuickOpen = null;
  };
}

function parseItemTarget(href) {
  const raw = String(href || "");
  const [file, qs = ""] = raw.split("?");
  const params = new URLSearchParams(qs);
  if (params.get("new") === "1") return { file, param: null, id: null, isNew: true };
  if ((file === "editor.html" || file === "photo.html") && params.get("doc")) {
    return { file, param: "doc", id: params.get("doc"), isNew: false };
  }
  if (file === "collect.html" && params.get("id")) {
    return { file, param: "id", id: params.get("id"), isNew: false };
  }
  return { file, param: null, id: null, isNew: false };
}

// 只在打开搜索时读索引，不取原帖、文稿正文、图片库或视频文件。
export async function searchIndex(read = loadDoc) {
  const rows = [];
  const sources = [
    ["article-index", "长文", "article", "editor.html?doc="],
    ["photo-index", "图文", "photo", "photo.html?doc="],
    ["collect-index", "素材", "collect", "collect.html?id="]
  ];
  const results = await Promise.allSettled([...sources.map(([key]) => read(key)), read(VIDEO_DRAFT_KEY)]);
  sources.forEach(([, type, kind, path], i) => {
    const items = results[i].value;
    if (!Array.isArray(items)) return;
    for (const item of items) {
      if (!item?.id) continue;
      const author = kind === "collect" && item.author;
      rows.push({ icon: kind, label: String(item.title || "").trim() || untitledLabel(kind),
        type: author ? `${type} · ${author}` : type, time: item.collectedAt || item.updatedAt || 0,
        href: path + encodeURIComponent(item.id) });
    }
  });
  const video = results.at(-1).value;
  if (video?.file || video?.title || video?.body) {
    rows.push({ icon: "video", label: video.title || video.file?.name || "未命名视频", type: "视频", time: video.updatedAt || 0, href: "video.html" });
  }
  return { rows: rows.sort((a, b) => b.time - a.time), partial: results.some(r => r.status === "rejected") };
}

export function mountQuickSearch({ pages, here, navigate }) {
  const shortcut = platformKey(here === "editor.html" ? "⌘⇧K" : "⌘K");
  const launch = document.createElement("button");
  launch.type = "button";
  launch.className = "quick-launch";
  launch.title = `全局搜索（${shortcut}）`;
  launch.setAttribute("aria-label", "全局搜索");
  launch.setAttribute("aria-haspopup", "dialog");
  launch.innerHTML = `${ICON.search}<span>搜索</span><kbd>${shortcut}</kbd>`;
  document.querySelector(".topbar .top-actions")?.prepend(launch);
  const actions = [
    /* @dev-only */
    ...pages.filter(page => page.group === "task").map(page => ({ ...page, type: "自动化" })),
    /* @end-dev-only */
    ...pages.filter(page => page.fresh).map(page => ({ icon: page.key, label: `新建${page.label}`, type: "新建", href: `${page.href}?new=1` })),
    ...pages.filter(page => page.group !== "task").map(page => ({ ...page, type: "页面" })),
    { key: "settings", label: "设置", type: "页面", href: "settings.html" }
  ];
  const panel = document.createElement("dialog");
  panel.className = "quick-search";
  panel.setAttribute("aria-label", "全局搜索");
  panel.innerHTML = `<div class="quick-bar">${ICON.search}
    <input autofocus autocomplete="off" role="combobox" aria-expanded="true" aria-autocomplete="list" aria-controls="quick-results"
      aria-label="搜索文稿、素材或功能" placeholder="搜索文稿、素材或功能…">
    <button type="button" aria-label="关闭搜索">Esc</button></div>
    <div id="quick-results" role="listbox" aria-label="搜索结果"></div><div role="status"></div>`;
  const input = panel.querySelector("input");
  const list = panel.querySelector('[role="listbox"]');
  const status = panel.querySelector('[role="status"]');
  let generation = 0, index, shown, active, moved, options = [];

  function select(i, scroll = true) {
    options[active]?.setAttribute("aria-selected", "false");
    active = i;
    const option = options[i];
    if (!option) return input.removeAttribute("aria-activedescendant");
    option.setAttribute("aria-selected", "true");
    input.setAttribute("aria-activedescendant", option.id);
    if (scroll) {
      if (!i) list.scrollTop = 0;
      else option.scrollIntoView?.({ block: "nearest" });
    }
  }

  function paint(keep) {
    const query = input.value.trim().toLowerCase();
    const matches = item => `${item.label} ${item.type} ${item.note || ""}`.toLowerCase().includes(query);
    const prev = keep && shown?.[active];
    const rows = index?.rows || [];
    const results = query ? [...rows.filter(matches), ...actions.filter(matches)] : [...rows.slice(0, 5), ...actions];
    shown = results.slice(0, 60);
    list.replaceChildren();
    let group;
    options = shown.map((item, i) => {
      const section = item.time != null ? (query ? "相关内容" : "最近使用")
        : item.type === "页面" ? "页面" : "快捷操作";
      if (group?.getAttribute("aria-label") !== section) {
        group = document.createElement("div");
        group.setAttribute("role", "group");
        group.setAttribute("aria-label", section);
        list.append(group);
      }
      const option = document.createElement("div");
      option.id = `quick-hit-${i}`;
      option.setAttribute("role", "option");
      const icon = document.createElement("i");
      icon.setAttribute("aria-hidden", "true");
      const key = item.icon || item.key;
      icon.innerHTML = ENTRY_ICONS[key] || ICON[key] || (key === "plan" ? ICON.calendar : key === "history" ? ICON.clock : ICON.home);
      const title = document.createElement("span");
      title.textContent = item.label;
      const meta = document.createElement("small");
      meta.textContent = item.time != null ? item.type : "";
      const time = document.createElement("small");
      time.className = "quick-time";
      time.textContent = item.time ? formatWhen(item.time) : "";
      const mark = document.createElement("i");
      mark.setAttribute("aria-hidden", "true");
      mark.className = "quick-return";
      mark.innerHTML = ICON.enter;
      option.append(icon, title, meta, time, mark);
      option.addEventListener("click", () => choose(item));
      option.addEventListener("pointermove", e => {
        if (active !== i && (e.movementX || e.movementY)) { moved = true; select(i, false); }
      });
      group.append(option);
      return option;
    });
    select(Math.max(0, shown.indexOf(prev)));
    const tip = !shown.length ? "没有匹配项，试试其他关键词" : results.length > shown.length
      ? "显示前 60 项，输入更多关键词缩小范围" : "";
    status.textContent = !index ? "" : index.partial ? "部分本地索引读取失败" : tip;
  }

  function choose(item) {
    if (!item) return;
    panel.close();
    if (item.href.includes("?")) {
      const target = parseItemTarget(item.href);
      if (target.isNew) {
        openAppPage(item.href, { reuse: false });
        return;
      }
      if (target.id && target.file === here && typeof activeQuickOpen === "function") {
        Promise.resolve(activeQuickOpen({ file: target.file, param: target.param, id: target.id, item })).catch(() => {});
        return;
      }
      if (target.id && target.param) {
        openAppPage(item.href, {
          reuse: true,
          match: (url) => url.searchParams.get(target.param) === target.id
        });
        return;
      }
      openAppPage(item.href, { reuse: false });
    } else if (item.href !== here || here === "index.html") navigate(item);
  }

  async function open() {
    if (panel.open) return;
    if (!panel.isConnected) document.body.append(panel);
    const token = ++generation;
    input.value = "";
    index = null;
    panel.showModal();
    input.focus();
    moved = false;
    paint(false);
    const result = await searchIndex();
    if (token !== generation || !panel.open) return;
    index = result;
    paint(moved);
  }
  panel.addEventListener("close", () => {
    if (panel.open) return;
    index = shown = null;
    options = [];
    list.replaceChildren();
  });
  panel.querySelector("button").onclick = () => panel.close();
  panel.addEventListener("click", event => { if (event.target === panel) panel.close(); });
  input.addEventListener("input", () => { moved = false; paint(false); });
  panel.addEventListener("keydown", e => {
    e.stopPropagation();
    if (e.isComposing || e.keyCode === 229 || e.target !== input) return;
    if (e.key === "Enter") choose(shown[active]);
    else if (shown.length && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      moved = true;
      select((active + (e.key === "ArrowDown" ? 1 : -1) + shown.length) % shown.length);
    } else return;
    e.preventDefault();
  });
  launch.addEventListener("click", open);
  window.addEventListener("keydown", e => {
    if (!isModKey(e) || e.altKey || e.key.toLowerCase() !== "k" || e.isComposing || e.keyCode === 229 || e.defaultPrevented) return;
    if (!e.shiftKey && here === "editor.html" && e.target.closest?.('[contenteditable],textarea')) return;
    if (document.querySelector('dialog[open],.modal-mask:not(.hidden,[hidden]),.ink-keys-mask:not(.hidden,[hidden]),.lightbox:not(.hidden,[hidden])')) return;
    e.preventDefault();
    e.stopPropagation();
    if (!e.repeat) open();
  }, true);
}

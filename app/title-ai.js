/**
 * 墨川 — 标题右边的 AI 按钮（长文 / 图文共用）
 *
 * 点开是一个小菜单：
 *   · 标题空着：只有「根据文章内容生成标题」；
 *   · 已经写了标题：再多一项「优化标题」，在原稿基础上改。
 *
 * 生成 3 条候选，选一条填回标题输入框（触发 input，页面照常自动保存）。
 * 只发正文节选（最多约 1800 字）和优化时的原标题，不带其它文稿。
 */

import {
  AI_CONFIG_KEY,
  buildTitleMessages,
  chatCompletion,
  hasOriginPermission,
  isAIConfigured,
  loadAIConfig
} from "./ai-config.js";
import { attachMenuKeys } from "./menu-keys.js";
import { parseTitles, pickTitleSuggestion } from "./title-suggest.js";

const SPARK_ICON =
  '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M10 2.9 11.6 7.4 16.1 9l-4.5 1.6L10 15.1 8.4 10.6 3.9 9l4.5-1.6Z"/><path d="M15.3 2.9v2.2M14.2 4h2.2"/></svg>';
const PEN_ICON =
  '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="m12.8 3.4 3.8 3.8"/><path d="M4.2 15.8l.9-3.6 7.3-7.3a1.4 1.4 0 0 1 2 0l.7.7a1.4 1.4 0 0 1 0 2l-7.3 7.3-3.6.9Z"/></svg>';

const MAX_CONTENT = 1800;
const MIN_CONTENT = 10;

function excerpt(text) {
  const s = String(text || "").trim();
  return s.length > MAX_CONTENT ? `${s.slice(0, MAX_CONTENT)}…` : s;
}

function originOf(baseUrl) {
  try {
    return new URL(baseUrl).host;
  } catch (e) {
    return baseUrl || "这个接口";
  }
}

/**
 * @param {object} opts
 * @param {HTMLElement} opts.button   标题右边的 AI 图标
 * @param {HTMLInputElement} opts.input  标题输入框
 * @param {() => string} opts.getContent  正文（长文：Markdown；图文：正文）
 * @param {(title:string) => void} opts.setTitle  填回标题（页面负责触发 input / 保存）
 * @param {(text:string, opts?:object) => void} opts.toast
 * @param {number|null} [opts.limit]  标题字数上限（图文默认 20；长文不限）
 */
export function initTitleAI({ button, input, getContent, setTitle, toast, limit = null }) {
  if (!button || !input) return null;

  let menu = null;
  let detachKeys = null;
  let busy = false;

  function setBusy(value) {
    busy = value;
    button.disabled = value;
    button.classList.toggle("is-busy", value);
    if (value) button.setAttribute("aria-busy", "true");
    else button.removeAttribute("aria-busy");
  }

  function closeMenu() {
    if (!menu) return;
    menu.classList.add("hidden");
    button.setAttribute("aria-expanded", "false");
    if (detachKeys) {
      detachKeys();
      detachKeys = null;
    }
  }

  function menuItem(mode, label, icon) {
    const item = document.createElement("button");
    item.type = "button";
    item.className = "menu-item";
    item.setAttribute("role", "menuitem");
    item.dataset.mode = mode;
    item.innerHTML = icon + `<span>${label}</span>`;
    item.addEventListener("click", () => {
      closeMenu();
      run(mode);
    });
    return item;
  }

  function ensureMenu() {
    if (menu) return menu;
    menu = document.createElement("div");
    menu.className = "menu title-ai-menu hidden";
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", "AI 优化标题");
    document.body.appendChild(menu);
    return menu;
  }

  function buildMenu() {
    const box = ensureMenu();
    box.innerHTML = "";
    box.appendChild(menuItem("generate", "根据文章内容生成标题", SPARK_ICON));
    if (input.value.trim()) box.appendChild(menuItem("optimize", "优化标题", PEN_ICON));
    return box;
  }

  function openMenu() {
    const box = buildMenu();
    box.classList.remove("hidden");
    const rect = button.getBoundingClientRect();
    const width = box.offsetWidth;
    const height = box.offsetHeight;
    let left = rect.right - width;
    left = Math.max(10, Math.min(left, window.innerWidth - width - 10));
    let top = rect.bottom + 6;
    if (top + height > window.innerHeight - 10) top = Math.max(10, rect.top - height - 6);
    box.style.left = `${Math.round(left)}px`;
    box.style.top = `${Math.round(top)}px`;
    button.setAttribute("aria-expanded", "true");
    if (detachKeys) detachKeys();
    detachKeys = attachMenuKeys(box, {
      onClose: closeMenu,
      returnFocus: button,
      focusFirst: "first"
    });
  }

  async function run(mode) {
    if (busy) return;
    const config = loadAIConfig();
    if (!isAIConfigured(config)) {
      toast("先到「设置 → AI 配置」填一个 API Key，再用 AI 起标题", { tone: "error" });
      return;
    }
    const title = input.value.trim();
    const content = String(getContent() || "").trim();
    if (content.length < MIN_CONTENT) {
      toast("先写几句正文，AI 才有内容可以参考", { tone: "error" });
      return;
    }

    setBusy(true);
    try {
      if (!(await hasOriginPermission(config.baseUrl))) {
        toast(`还没允许墨川访问 ${originOf(config.baseUrl)}，去设置 → AI 配置 再保存一次`, {
          tone: "error"
        });
        return;
      }
      const raw = await chatCompletion({
        config,
        messages: buildTitleMessages({ mode, title, content: excerpt(content), limit }),
        maxTokens: 240,
        temperature: 0.7
      });
      const list = parseTitles(raw, { limit: 80 });
      if (!list.length) {
        toast("AI 没有给出可用的标题，再试一次", { tone: "error" });
        return;
      }
      const picked = await pickTitleSuggestion({
        candidates: list,
        heading: mode === "optimize" ? "优化后的标题" : "AI 拟的标题",
        note: "AI 读了正文的节选。选一条会填进标题框，之后还能继续改。"
      });
      if (!picked) return;
      setTitle(picked);
      toast("已填入标题", { tone: "success" });
    } catch (e) {
      toast(String((e && e.message) || e), { tone: "error" });
    } finally {
      setBusy(false);
    }
  }

  function syncAvailability() {
    button.hidden = !isAIConfigured();
    if (button.hidden) closeMenu();
  }
  syncAvailability();
  window.addEventListener("storage", e => {
    if (e.key === AI_CONFIG_KEY || e.key === null) syncAvailability();
  });

  button.addEventListener("click", (e) => {
    e.preventDefault();
    if (busy) return;
    if (menu && !menu.classList.contains("hidden")) closeMenu();
    else openMenu();
  });

  // 点外面 / 滚动 / 缩放收起；点按钮本身交给上面的 toggle，别先关再开
  document.addEventListener(
    "mousedown",
    (e) => {
      if (!menu || menu.classList.contains("hidden")) return;
      if (menu.contains(e.target) || button.contains(e.target)) return;
      closeMenu();
    },
    true
  );
  window.addEventListener("resize", closeMenu);
  window.addEventListener("scroll", closeMenu, true);

  return { closeMenu };
}

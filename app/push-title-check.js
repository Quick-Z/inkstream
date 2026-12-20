/**
 * 墨川 — 推送前的标题检查
 *
 * 标题超过平台上限时，适配器会按上限 slice，用户要等推完才发现后半截没了。
 * 这里在点「开始推送」之后、探测登录态之前拦一道：把哪些平台超了、超几个字列清楚，然后给三条路：
 *
 *   1. 让 AI 拟一个够短的标题 → 选一条存成这些平台的短标题（主标题不动）；
 *   2. 仍然推送 —— 和以前一样，按上限截断；
 *   3. 取消，回面板自己改。
 *
 * 短标题沿用 push-options.js 的 "inkstream:title-overrides:<docId>"，推送载荷里由
 * titleVariants() 合并，适配器不用改。AI 只收到原标题，正文不会发出去。
 */

import { titleLength, titleLimit } from "../shared/title-limits.js";
import { readPlatformEdits } from "../shared/platform-edits.js";
import { platformName } from "../shared/job.js";
import { loadTitleOverrides, saveTitleOverride } from "./push-options.js";
import { openPushDialog } from "./push-dialog.js";
import { parseTitles, pickTitleSuggestion } from "./title-suggest.js";
import {
  buildShortTitleMessages,
  chatCompletion,
  hasOriginPermission,
  isAIConfigured,
  loadAIConfig
} from "./ai-config.js";

const MAX_CANDIDATES = 3;

/** 标题右边的 AI 图标：和「提升写作」浮条同一枚 ✨ */
const SPARK_ICON =
  '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M10 2.9 11.6 7.4 16.1 9l-4.5 1.6L10 15.1 8.4 10.6 3.9 9l4.5-1.6Z"/><path d="M15.3 2.9v2.2M14.2 4h2.2"/></svg>';

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}

function originOf(baseUrl) {
  try {
    return new URL(baseUrl).host;
  } catch (e) {
    return baseUrl || "这个接口";
  }
}

/** 超出上限的平台；已经有够短的短标题时不算 */
export function titleOverLimit(ids, title, docId) {
  return overLimit(ids, title, docId);
}

function overLimit(ids, title, docId, moduleKey) {
  const overrides = loadTitleOverrides(docId);
  const edits = moduleKey ? readPlatformEdits(moduleKey, docId) : {};
  const out = [];
  for (const id of ids || []) {
    // 单独调整过的标题在最终平台稿中核对，避免再次弹出原稿的短标题建议。
    if (edits[id]?.title != null) continue;
    const limit = titleLimit(id);
    if (limit == null) continue;
    if (titleLength(title) <= limit) continue;
    const short = String(overrides[id] || "").trim();
    const text = short || title;
    const len = titleLength(text);
    if (len <= limit) continue;
    out.push({ id, limit, len, over: len - limit, short: !!short });
  }
  return out;
}

/** 弹窗正文：标题（右边留给 AI 图标）+ 超限平台列表 */
function warningBody(over, titleText) {
  const body = el("div", "po-title-check");

  const head = el("div", "po-title-check-head");
  const text = el("span", "po-title-check-title", titleText);
  text.title = titleText;
  head.append(text, el("span", "po-title-check-len", `${titleLength(titleText)} 字`));
  body.appendChild(head);

  const list = el("div", "po-title-check-list");
  over.forEach((o) => {
    const row = el("div", "po-title-check-row");
    row.append(
      el("span", "po-title-check-name", platformName(o.id)),
      el("span", "po-title-check-count", `${o.len} / ${o.limit} 字`),
      el("span", "po-title-check-note", o.short ? `短标题还超出 ${o.over} 字` : `超出 ${o.over} 字`)
    );
    list.appendChild(row);
  });
  body.appendChild(list);

  body.appendChild(
    el("p", "po-title-check-tip", "不处理的话，超出的部分会被平台截掉。短标题只影响推送，不改正文里的主标题。")
  );
  return { body, head };
}

/**
 * 推送前的标题检查。
 * @param {{ids:string[], title:string, docId:string, toast:Function, refresh:Function}} opts
 * @returns {Promise<boolean>} true = 继续推送；false = 用户取消 / 停留
 */
export async function checkTitlesBeforePush({ ids, title, docId, moduleKey, toast, refresh }) {
  const over = overLimit(ids, title, docId, moduleKey);
  if (!over.length) return true;

  // 一次生成能覆盖所有超出平台：按最小上限写，短的标题在宽的平台也用得上
  const tightest = Math.min(...over.map((o) => o.limit));
  const config = loadAIConfig();
  const canAI = isAIConfigured(config);
  const { body: warning, head } = warningBody(over, title);
  const note = "返回后，可在对应平台填写短标题或点「单独调整」。";

  let aiBtn = null;
  let closeDialog = null;
  let busy = false;

  async function runAI() {
    if (busy || !aiBtn) return;
    busy = true;
    aiBtn.disabled = true;
    aiBtn.classList.add("is-busy");
    aiBtn.setAttribute("aria-busy", "true");
    try {
      if (!(await hasOriginPermission(config.baseUrl))) {
        toast(`还没允许墨川访问 ${originOf(config.baseUrl)}，去设置 → AI 配置 再保存一次`, {
          tone: "error"
        });
        return;
      }
      const raw = await chatCompletion({
        config,
        messages: buildShortTitleMessages(title, tightest, MAX_CANDIDATES),
        maxTokens: 300,
        temperature: 0.7
      });
      const list = parseTitles(raw, { limit: tightest });
      if (!list.length) {
        toast(`AI 拟的标题还是超过 ${tightest} 字，再点一次试试，或者自己改`, { tone: "error" });
        return;
      }
      if (closeDialog) closeDialog({ ai: list });
    } catch (e) {
      toast(String((e && e.message) || e), { tone: "error" });
    } finally {
      busy = false;
      aiBtn.disabled = false;
      aiBtn.classList.remove("is-busy");
      aiBtn.removeAttribute("aria-busy");
    }
  }

  if (canAI) {
    aiBtn = document.createElement("button");
    aiBtn.type = "button";
    aiBtn.className = "po-title-ai-btn";
    aiBtn.title = `让 AI 拟一个 ${tightest} 字以内的标题`;
    aiBtn.setAttribute("aria-label", "让 AI 拟短标题");
    aiBtn.innerHTML = SPARK_ICON;
    aiBtn.addEventListener("click", runAI);
    head.appendChild(aiBtn);
  }

  const choice = await openPushDialog({
    title: "标题有点长",
    text: `${over.map((o) => platformName(o.id)).join("、")}的标题栏放不下现在这个标题。`,
    body: warning,
    footNote: note,
    initialFocus: aiBtn,
    onOpen: ({ close }) => {
      closeDialog = close;
    },
    buttons: [
      { id: "cancel", label: "返回调整", focus: !canAI },
      { id: "push", label: "仍然推送" }
    ]
  });

  if (!choice || choice === "cancel") return false;
  if (choice === "push") return true;
  if (!choice.ai || !choice.ai.length) return false;

  const picked = await pickTitleSuggestion({
    candidates: choice.ai,
    heading: "用 AI 拟的短标题",
    note: "AI 只看到了原标题，正文没有发出去。选中的这条会填成这些平台的短标题。",
    limit: tightest
  });
  if (!picked) return false;

  over.forEach((o) => saveTitleOverride(docId, o.id, picked));
  if (typeof refresh === "function") refresh();
  toast(`已填好短标题：${picked}`, { tone: "success" });
  // 让用户看一眼面板里填好的短标题，再自己点「开始推送」
  return false;
}

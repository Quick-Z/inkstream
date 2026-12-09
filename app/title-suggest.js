/**
 * 墨川 — AI 拟标题的候选列表（推送前的短标题、编辑器里的起标题共用）
 *
 * parseTitles：把模型输出拆成干净的标题，去掉编号 / 引号 / 「标题：」，丢掉超长的；
 * pickTitleSuggestion：单选弹窗，选中一条返回文字（取消返回 null）。
 */

import { openPushDialog } from "./push-dialog.js";

const MAX_CANDIDATES = 3;

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}

/**
 * 模型输出 → 标题列表
 * @param {string} raw
 * @param {{limit?: number|null, max?: number}} [opts]  limit：字数上限（超出丢弃）；max：最多保留几条
 */
export function parseTitles(raw, { limit = null, max = MAX_CANDIDATES } = {}) {
  const out = [];
  for (const line of String(raw || "").split(/\r?\n/)) {
    let text = line.trim();
    if (!text) continue;
    text = text.replace(/^[-*•·]\s*/, "").replace(/^\d+[.、)）]\s*/, "");
    text = text.replace(/^(标题|题目|版本\s*\d*|title|option\s*\d*|version\s*\d*)\s*[:：]\s*/i, "");
    text = text.replace(/^[“”"'‘’《》「」]+/, "").replace(/[“”"'‘’《》「」]+$/, "").trim();
    if (!text) continue;
    if (limit != null && [...text].length > limit) continue;
    if (out.includes(text)) continue;
    out.push(text);
    if (out.length >= max) break;
  }
  return out;
}

/**
 * 候选标题的单选弹窗
 * @param {{candidates: string[], heading?: string, note?: string, limit?: number|null}} opts
 * @returns {Promise<string|null>}
 */
export async function pickTitleSuggestion({ candidates, heading = "AI 拟的标题", note = "", limit = null }) {
  const body = el("div", "po-title-check");
  const group = el("div", "po-title-cands");
  group.setAttribute("role", "radiogroup");
  group.setAttribute("aria-label", heading);

  (candidates || []).forEach((text, i) => {
    const row = el("label", "po-title-cand");
    const radio = document.createElement("input");
    radio.type = "radio";
    radio.name = "po-title-cand";
    radio.value = String(i);
    radio.checked = i === 0;
    row.append(
      radio,
      el("span", "po-title-cand-text", text),
      el("span", "po-title-cand-count", limit == null ? `${[...text].length} 字` : `${[...text].length} / ${limit}`)
    );
    group.appendChild(row);
  });
  body.appendChild(group);

  const choice = await openPushDialog({
    title: heading,
    text: note,
    body,
    buttons: [
      { id: "cancel", label: "取消", focus: true },
      {
        id: "use",
        label: "用这个标题",
        kind: "primary",
        onClick: ({ close }) => {
          const picked = group.querySelector('input[name="po-title-cand"]:checked');
          if (!picked) return false;
          close(candidates[Number(picked.value)] || null);
        }
      }
    ]
  });
  // 取消 / Esc / 点遮罩会拿到按钮 id 或 null，不是标题
  if (!choice || choice === "cancel" || choice === "use") return null;
  return choice;
}

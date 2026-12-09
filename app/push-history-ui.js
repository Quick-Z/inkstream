/**
 * 墨川 — 推送记录弹窗（U6）
 *
 * 数据在 chrome.storage.local "inkstream:push-history"（shared/push-history.js，后台在任务结束时写）。
 * 推送面板里：
 *   - renderLastPush(box, docId)：一行「上次推送：3 个平台 · 11-30 14:02 · 成功 2 · 查看回执」
 *   - openPushHistory({ docId })：时间、文稿、平台、结果、点击回执，可只看这篇
 * 只在本机，不上传。
 */

import { loadPushHistory, lastPushForDoc, entryCounts, clearPushHistory, MAX_ENTRIES } from "../shared/push-history.js";
import { platformName, receiptText, isUserStopped, isEditorFilled } from "../shared/job.js";
import { formatWhen } from "../shared/text.js";
import { openPushDialog, openModal } from "./push-dialog.js";
import { toast } from "./delete-undo.js";

const KIND_LABEL = { article: "长文", photo: "图文" };

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}

export function fmtShortTime(ts) {
  // UI-51 / P1-16：和全站同一个时间写法；记录里保留时刻，方便对上当时的草稿
  return formatWhen(ts || Date.now(), { time: "always" });
}

function countsText(entry) {
  const c = entryCounts(entry);
  const parts = [`成功 ${c.ok}`];
  if (c.failed) parts.push(`失败 ${c.failed}`);
  if (c.cancelled) parts.push(`停止 ${c.cancelled}`);
  if (c.notStarted) parts.push(`未开始 ${c.notStarted}`);
  return parts.join("，");
}

function statusWord(p) {
  if (p.status === "done") {
    if (isEditorFilled(p)) return "已填好内容";
    return p.waiting ? p.label || "已填好待确认" : p.label || "已填入草稿";
  }
  if (p.status === "queued") return p.label || "未开始";
  if (isUserStopped(p)) return "已停止";
  return p.label && p.label !== "失败" ? p.label : "失败";
}

function entryNode(entry, { open = false } = {}) {
  const box = el("details", "push-history-item");
  if (open) box.open = true;
  const c = entryCounts(entry);
  box.classList.toggle("has-error", c.failed > 0);
  const sum = el("summary", "push-history-sum");
  const title = entry.doc && entry.doc.title ? `《${entry.doc.title}》` : "（没记下是哪篇）";
  const kind = entry.doc && KIND_LABEL[entry.doc.kind] ? KIND_LABEL[entry.doc.kind] : "";
  sum.append(
    el("span", "push-history-time", fmtShortTime(entry.finishedAt || entry.startedAt)),
    el("span", "push-history-doc", kind ? `${kind} · ${title}` : title),
    el("span", "push-history-count", `${c.total} 个平台 · ${countsText(entry)}`)
  );
  box.appendChild(sum);

  const ul = el("ul", "push-history-plats");
  (entry.platforms || []).forEach((p) => {
    // 停在编辑页（博客园）内容已经填好了，和「已填入草稿」一样算成功；只有停在发布按钮前才是待确认
    const filled = p.waiting && !isEditorFilled(p);
    const li = el("li", `push-history-plat is-${p.status === "done" ? (filled ? "waiting" : "ok") : p.status === "queued" ? "idle" : "error"}`);
    li.append(el("span", "push-history-name", platformName(p.id)), el("span", "push-history-state", statusWord(p)));
    const receipt = p.status === "done" || p.status === "error" ? receiptText(p) : "";
    const lines = [];
    if (receipt) lines.push(receipt);
    if (p.message) lines.push(p.message);
    if (p.carried) lines.push("（这一项是重试前那次的结果）");
    if (lines.length) li.appendChild(el("div", "push-history-receipt", lines.join("；")));
    ul.appendChild(li);
  });
  box.appendChild(ul);
  return box;
}

/**
 * 打开推送记录。docId 给了时默认只看这篇，并展开最近一条。
 */
export async function openPushHistory({ docId = "" } = {}) {
  const all = await loadPushHistory();
  const body = el("div", "push-history");
  const bar = el("div", "push-history-bar");
  const note = el("span", "push-history-note", `只存在这台电脑上，最多留最近 ${MAX_ENTRIES} 次`);
  bar.appendChild(note);
  let onlyDoc = !!docId && all.some((e) => e.doc && e.doc.id === String(docId));
  let filter = null;
  if (docId) {
    const label = el("label", "push-history-filter");
    filter = el("input");
    filter.type = "checkbox";
    filter.checked = onlyDoc;
    label.append(filter, document.createTextNode(" 只看这篇"));
    bar.appendChild(label);
  }
  const list = el("div", "push-history-list");
  body.append(bar, list);

  function draw() {
    list.textContent = "";
    const rows = onlyDoc ? all.filter((e) => e.doc && e.doc.id === String(docId)) : all;
    if (!rows.length) {
      list.appendChild(el("p", "push-history-empty", onlyDoc ? "这篇还没有推送记录" : "还没有推送记录"));
      return;
    }
    rows.forEach((entry, i) => list.appendChild(entryNode(entry, { open: i === 0 })));
  }

  // UI-22 / P1-13：清空先叠一层确认，清完原地刷新、提示，不先关掉记录弹窗
  let clearBtn = null;
  if (all.length) {
    clearBtn = el("button", "btn tiny danger push-history-clear", "清空记录");
    clearBtn.type = "button";
    clearBtn.addEventListener("click", async () => {
      if (clearBtn.disabled) return;
      const sure = await openModal({
        title: "清空推送记录？",
        text: "只删这台电脑上的推送记录，不影响文稿和各平台的草稿。",
        size: "s",
        buttons: [
          { id: "cancel", label: "取消", focus: true },
          { id: "ok", label: "清空", kind: "danger solid" }
        ]
      });
      if (sure !== "ok") return;
      clearBtn.disabled = true;
      await clearPushHistory();
      all.length = 0;
      onlyDoc = false;
      if (filter) {
        filter.checked = false;
        filter.closest("label")?.remove();
        filter = null;
      }
      draw();
      clearBtn.remove();
      clearBtn = null;
      toast("已清空推送记录", { tone: "success" });
    });
    bar.appendChild(clearBtn);
  }
  if (filter) {
    filter.addEventListener("change", () => {
      onlyDoc = filter.checked;
      draw();
    });
  }
  draw();

  await openPushDialog({
    title: "推送记录",
    text: "每次推送的结果和点击回执。默认只存草稿；只有你单独打开自动发布的平台才会直接发布。",
    body,
    className: "push-history-dialog",
    buttons: [{ id: "close", label: "关闭", focus: true }]
  });
}

/**
 * 推送面板顶部那一行「上次推送」。没有记录就隐藏。
 * @param {HTMLElement} box
 * @param {string} docId
 */
export async function renderLastPush(box, docId) {
  if (!box) return;
  const entry = docId ? await lastPushForDoc(docId).catch(() => null) : null;
  box.textContent = "";
  if (!entry) {
    box.hidden = true;
    return;
  }
  const c = entryCounts(entry);
  box.append(
    el(
      "span",
      "",
      `上次推送：${c.total} 个平台 · ${fmtShortTime(entry.finishedAt || entry.startedAt)} · ${countsText(entry)}`
    )
  );
  const btn = el("button", "link-btn", "查看回执");
  btn.type = "button";
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    openPushHistory({ docId });
  });
  box.appendChild(btn);
  box.hidden = false;
}

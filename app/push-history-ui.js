/**
 * 墨川 — 推送记录页与编辑器弹窗共用的回执、平台入口和清空确认
 *
 * 数据在 chrome.storage.local "inkstream:push-history"（shared/push-history.js，后台在任务结束时写）。
 * 推送面板里：
 *   - renderLastPush(box, docId)：上次推送的时间、去向和查看回执入口
 *   - openPushHistory({ docId })：时间、文稿、平台、结果、点击回执，可只看这篇
 * 只在本机，不上传。
 */

import { loadPushHistory, lastPushForDoc, clearPushHistory, MAX_ENTRIES } from "../shared/push-history.js";
import { jobIsForDoc, platformName, receiptText, platformOutcome, platformResultLabel, summarizeJob } from "../shared/job.js";
import { platformReviewLink } from "./push-result.js";
import { formatWhen, titleOr } from "../shared/text.js";
import { openPushDialog, openModal } from "./push-dialog.js";
import { toast } from "./delete-undo.js";

const KIND_LABEL = { article: "长文", photo: "图文", video: "视频" };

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

export function historyTitle(doc) {
  if (doc?.kind === "video") return String(doc.title || "").trim() || "未命名视频";
  return titleOr(doc?.title, doc?.kind);
}

// 历史回执里的网址和标签页编号都不可信。只交给共享入口一个平台编号，由它校验域名。
export function historyReviewLink(id, doc) {
  const link = platformReviewLink({ id });
  if (link) link.setAttribute("aria-label", `${link.textContent}，${platformName(id)}《${historyTitle(doc)}》`);
  return link;
}

function entryNode(entry, { open, documentButton, reviewAll }) {
  const box = el("details", "push-history-item");
  box.dataset.key = entry.id;
  if (open) box.open = true;
  const { counts, short, tone } = summarizeJob(entry);
  box.classList.toggle("has-error", counts.error > 0);
  box.classList.toggle("has-waiting", tone === "waiting");
  const sum = el("summary", "push-history-sum");
  const title = entry.doc?.title || entry.doc?.kind ? `《${historyTitle(entry.doc)}》` : "（没记下是哪篇）";
  const kind = Object.hasOwn(KIND_LABEL, entry.doc?.kind) ? KIND_LABEL[entry.doc.kind] : "";
  sum.append(
    el("span", "push-history-time", fmtShortTime(entry.finishedAt || entry.startedAt)),
    el("span", "push-history-doc", kind ? `${kind} · ${title}` : title),
    el("span", "push-history-count", `${counts.total} 个平台 · ${short}`)
  );
  box.appendChild(sum);

  const ul = el("ul", "push-history-plats");
  for (const p of Array.isArray(entry.platforms) ? entry.platforms : []) {
    if (!p?.id || typeof p.id !== "string") continue;
    const outcome = platformOutcome(p);
    const tone = { done: "ok", pending: "idle", stopped: "idle", error: "error" }[outcome] || "waiting";
    const li = el("li", `push-history-plat is-${tone}`);
    const state = el("span", "push-history-state", platformResultLabel(p));
    if (outcome === "uncertain" || (reviewAll && !["pending", "running", "stopped"].includes(outcome))) {
      const link = historyReviewLink(p.id, entry.doc);
      if (link) state.append(" ", link);
    }
    li.append(el("span", "push-history-name", platformName(p.id)), state);
    const receipt = p.status === "done" || p.status === "error" ? receiptText(p) : "";
    const lines = [];
    if (receipt) lines.push(receipt);
    if (p.message) lines.push(p.message);
    if (p.warning && !String(p.message || "").includes(p.warning)) lines.push(p.warning);
    if (p.autoPublishError && !String(p.message || "").includes(p.autoPublishError)) lines.push(p.autoPublishError);
    if (p.carried) lines.push("（这一项是重试前那次的结果）");
    if (lines.length) li.appendChild(el("div", "push-history-receipt", lines.join("；")));
    ul.appendChild(li);
  }
  box.appendChild(ul);
  const action = documentButton?.(entry.doc);
  if (action) box.append(action);
  return box;
}

/** 独立页切回前台或收到其他窗口的通知时，保留用户展开和收起的回执。 */
export function renderPushHistoryList(list, rows, { onlyDoc = false, documentButton, reviewAll = false } = {}) {
  const expanded = new Map([...list.querySelectorAll(".push-history-item")].map((box) => [box.dataset.key, box.open]));
  if (!rows.length) {
    list.replaceChildren(el("p", "push-history-empty", onlyDoc ? "这篇还没有推送记录" : "还没有推送记录"));
    return;
  }
  list.replaceChildren(...rows.map((entry, i) => entryNode(entry, {
    open: expanded.get(String(entry.id)) ?? (i === 0), documentButton, reviewAll
  })));
}

export function historyClearButton(onCleared) {
  const clear = el("button", "btn tiny danger push-history-clear", "清空记录");
  clear.type = "button";
  clear.setAttribute("aria-haspopup", "dialog");
  clear.addEventListener("click", async () => {
    if (clear.disabled) return;
    const sure = await openModal({
      title: "清空推送记录？",
      text: "本机的回执和处理标记将被删除，文稿和平台草稿会保留。请先核对结果不明的推送，清空后将失去这些核实提醒。",
      size: "s",
      buttons: [
        { id: "cancel", label: "取消", focus: true },
        { id: "ok", label: "清空", kind: "danger solid" }
      ]
    });
    if (sure !== "ok") return;
    clear.disabled = true;
    try {
      await clearPushHistory();
    } catch (err) {
      toast(err.message || "未能清空推送记录，请稍后再试。", { tone: "error" });
      return;
    } finally {
      clear.disabled = false;
    }
    onCleared();
    toast("已清空推送记录", { tone: "success" });
  });
  return clear;
}

/**
 * 打开推送记录。docId 给了时默认只看这篇，并展开最近一条。
 */
export async function openPushHistory({ docId = "", videoId = "" } = {}) {
  const all = await loadPushHistory();
  const body = el("div", "push-history");
  const bar = el("div", "push-history-bar");
  const note = el("span", "push-history-note", `只存在这台电脑上，最多留最近 ${MAX_ENTRIES} 次`);
  bar.appendChild(note);
  const forDoc = (entry) => jobIsForDoc(entry, docId, videoId);
  let onlyDoc = !!docId && all.some(forDoc);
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
    renderPushHistoryList(list, onlyDoc ? all.filter(forDoc) : all, { onlyDoc });
  }

  // UI-22 / P1-13：清空先叠一层确认，清完原地刷新、提示，不先关掉记录弹窗
  if (all.length) {
    const clearBtn = historyClearButton(() => {
      filter?.closest("label")?.remove();
      renderPushHistoryList(list, []);
      clearBtn.remove();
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
export async function renderLastPush(box, docId, videoId = "") {
  if (!box) return;
  const entry = docId ? await lastPushForDoc(docId, videoId).catch(() => null) : null;
  box.textContent = "";
  if (!entry) {
    box.hidden = true;
    return;
  }
  const { counts, short } = summarizeJob(entry);
  box.append(
    el(
      "span",
      "",
      `上次推送 · ${counts.total} 个平台 · ${fmtShortTime(entry.finishedAt || entry.startedAt)} · ${short}`
    )
  );
  const btn = el("button", "link-btn", "查看回执");
  btn.type = "button";
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    openPushHistory({ docId, videoId });
  });
  box.appendChild(btn);
  box.hidden = false;
}

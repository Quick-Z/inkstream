/**
 * 墨川 — 推送面板的任务控制（长文 editor.html 与图文 photo.html 共用）
 *
 *   U2  推送中「停止」：面板底部 + 右下角悬浮进度旁各一个，点了先确认，再发 inkstream:cancel-job
 *   U3  平台状态按回执归类，待确认、需补信息、待核实都用黄色
 *   U4  开始推送前探测登录态：没登录的平台先问「跳过 / 仍然推 / 先去登录」
 *   U5  任务绑定文稿：别的文稿的任务只在顶部说明「正在推送《A》」，不当成本篇进度；adopted 时 toast
 *   U6  「推送记录」入口 + 「上次推送」一行；任务结束时页面在后台就改标题「✓ 推送完成」
 *   U7  结束后主按钮改「重试失败的 n 个」，「按勾选全部再推」降为次级且先确认重复草稿；⌘Enter 不重推
 *   U11 推送面板 role=dialog、打开聚焦第一个复选框、Tab 不出面板、关闭后焦点还回去、读屏播报进度
 *
 * 页面只需要：
 *   const panel = createPushPanel({...});
 *   renderJob 交给 pushPanel().render(job)；面板打开 / 关闭 / 全选 / 悬浮按钮也在 pushPanel() 里
 */

import { cancelPushJob } from "../shared/push-client.js";
import {
  jobIsForDoc,
  platformName,
  platformOutcome,
  canRetryPlatform,
  jobFraction,
  summarizeJob,
  isJobFresh,
  createFractionTracker
} from "../shared/job.js";
import { probePushLogins, loginUrlForPush, loginNameForPush } from "../shared/account-probe.js";
import { openPushDialog, trapTab, overlayOpen, announce, bindBackdropClose } from "./push-dialog.js";
import { openPushHistory, renderLastPush } from "./push-history-ui.js";
import { loadPushHistory, unverifiedTargets } from "../shared/push-history.js";
import { renderPushResult, platformStatusView, platformReviewLink } from "./push-result.js";
import { checkTitlesBeforePush } from "./push-title-check.js";
import { redditSubreddit, videoDelivery, paintDeliveryTag } from "./push-options.js";
import { createPlatformPicker } from "./push-platforms.js";
import { LOGIN_EVENT, pushSummaryText } from "./push-login.js";
import { platformIcon } from "../shared/brand-icons.js";
import { paintActionBadge } from "../shared/update-check.js";
import { titleOr } from "../shared/text.js";
import { NO_TITLE_FIELD } from "../shared/title-limits.js";
import { readPlatformEdits } from "../shared/platform-edits.js";
import { renderPushCoverPreview } from "./article-cover-bar.js";

const KIND_LABEL = { article: "长文", photo: "图文", video: "视频" };
// 以前写死的标题前缀（兼容旧会话里可能残留的写法）
const LEGACY_TITLE_FLAG_RE = /^(✓ 推送完成|! 推送有失败) · /;

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}

function names(ids) {
  return ids.map((id) => platformName(id)).join("、");
}

/** 站点名（公众号 / 小红书 / X）：写进「没有 … 的登录记录」「去登录 …」更顺 */
function stationNames(ids) {
  return ids.map((id) => loginNameForPush(id) || platformName(id)).join("、");
}

function withTimeout(promise, ms) {
  return Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), ms))]);
}

/**
 * @param {object} cfg
 * @param {"editor"|"photo"} cfg.page
 * @param {object} cfg.els            页面的 els（pushModal / platformList / btnStartPush / pushSummary / pushProgress / jobFab / jobFabText / toast / statusbarNote?）
 * @param {object} cfg.state          页面状态（running / job / jobSeenAt）
 * @param {Array<{id:string,name:string}>} cfg.platforms   本页面的平台
 * @param {()=>{id:any,title:string}} cfg.getDoc
 * @param {()=>string} [cfg.getRawTitle]  标题框里的原文（空标题提示用）
 * @param {()=>string[]} cfg.getSelected
 * @param {(id:string)=>string|null} [cfg.getDelivery] 推送方式，未读完开关时为 null
 * @param {(id:string,on:boolean)=>void} [cfg.setSelected]
 * @param {()=>void} [cfg.persistSelection]
 * @param {()=>void} [cfg.renderPlatformList]
 * @param {()=>string} [cfg.validateOpen]  打开前的检查，返回原因（空串 = 可以打开）
 * @param {(job:object)=>boolean} cfg.isFresh
 * @param {(opts:{only?:string[], retryOf?:string})=>any} cfg.runPush
 * @param {(text:string)=>void} cfg.toast
 */
export function createPushPanel(cfg) {
  const { els } = cfg;
  const kind = cfg.page === "photo" ? "photo" : cfg.page === "video" ? "video" : "article";
  const pageIds = () => cfg.platforms.map((p) => p.id);
  const delivery = cfg.getDelivery || (kind === "video" ? videoDelivery : null);

  let mode = "start"; // start | running | foreign | retry | again
  let current = null; // 本篇的任务（最近一次 update 的）
  let foreign = null; // 别的文稿的任务（最近一次 renderForeign 的）
  let retryIds = [];
  let dialogBusy = false;
  let checking = false;
  let verified = null;
  const seenStatus = new Map(); // `${jobId}:${platformId}` -> status（读屏播报用）
  const seenJob = new Map(); // jobId -> status
  const state = cfg.state || {}; // 页面状态（running / job / jobSeenAt；两个编辑器结构一样）
  const trackFraction = createFractionTracker();
  let titleFlag = ""; // 我们加到 document.title 前面的那一段，关闭 / 切回前台时只删它
  let fabHideTimer = null;
  let seenFinish = ""; // 用户已经在面板里看过结果的 `${jobId}:${finishedAt}`
  let showUnselected = false;
  let jobTicker = null;

  /* ---------------- 额外的节点 ---------------- */

  const modal = els.pushModal;
  const dialog = modal ? modal.querySelector(".modal") : null;
  const body = modal ? modal.querySelector(".modal-body") : null;
  const actions = modal ? modal.querySelector(".modal-actions") : null;

  const banner = el("div", "push-foreign");
  banner.hidden = true;
  banner.setAttribute("role", "note");
  const lastLine = el("div", "push-last");
  lastLine.hidden = true;
  const titleHint = el("div", "push-title-empty");
  titleHint.hidden = true;
  const coverLine = el("div", "push-cover-preview");
  coverLine.hidden = true;
  if (body) body.prepend(banner, lastLine, titleHint, coverLine);

  const historyBtn = el("button", "link-btn push-history-btn", "推送记录");
  historyBtn.type = "button";
  historyBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    openPushHistory({ docId: docId(), videoId: videoId() });
  });
  const head = modal ? modal.querySelector(".platform-head") : null;
  const picker = head && els.platformList && cfg.setSelected && createPlatformPicker(
    cfg, kind, selectableIds, applySelection, () => current ? mineOf(current).map(p => p.id) : []
  );
  if (head) {
    const toggle = head.querySelector("#btn-toggle-all");
    const group = el("div", "push-head-actions");
    head.appendChild(group);
    group.appendChild(historyBtn);
    if (toggle) group.appendChild(toggle);
  }

  const stopBtn = el("button", "btn push-stop-btn", "停止");
  stopBtn.type = "button";
  stopBtn.hidden = true;
  stopBtn.title = "停止这次推送（已推好的草稿会保留）";
  stopBtn.addEventListener("click", () => stop());

  const againBtn = el("button", "btn push-again-btn", "按勾选全部再推");
  againBtn.type = "button";
  againBtn.hidden = true;
  againBtn.addEventListener("click", () => pushAgain());

  if (actions && els.btnStartPush) {
    actions.insertBefore(stopBtn, els.btnStartPush);
    actions.insertBefore(againBtn, els.btnStartPush);
  }

  // 与平台行、单独调整的预览共用同一份开关。登录探测完成时只更新摘要，不改按钮状态。
  function publishScope(ids) {
    return ids.filter(id => cfg.getDelivery?.(id) === "直接发布");
  }

  function paintDelivery() {
    const summary = els.pushSummary;
    if (!delivery || !summary || state.running || mode === "running" || mode === "foreign") return;
    const ids = mode === "retry" ? retryIds : cfg.getSelected();
    const publicIds = publishScope(ids);
    if (mode === "start") {
      const { text, warn } = pushSummaryText(ids);
      const counts = new Map();
      for (const id of ids) {
        const action = delivery(id);
        if (action && action !== "直接发布") counts.set(action, (counts.get(action) || 0) + 1);
      }
      summary.classList.toggle("is-warn", warn);
      summary.textContent = ids.some(id => !delivery(id)) ? "正在读取推送方式…" : !ids.length ? text
        : [...counts].map(([action, n]) => `${n} 个${action}`).join(" · ");
      if (warn) summary.append(el("div", "push-login-summary", text));
    } else {
      // 再推、重试保留刚才的回执，只补上下一次会公开的平台。
      summary.querySelector(".push-public")?.remove();
    }
    if (!publicIds.length) return;
    const line = el("div", "push-public");
    const prefix = mode === "retry" ? "重试时" : mode === "again" ? "再推时" : "";
    line.append(el("span", "", `${prefix}${publicIds.length} 个直接发布`));
    for (const id of publicIds) {
      const name = cfg.platforms.find(p => p.id === id)?.name || platformName(id);
      const icon = el("span", "push-public-icon");
      icon.setAttribute("role", "img");
      icon.setAttribute("aria-label", name);
      icon.title = name;
      icon.innerHTML = platformIcon(id, 16);
      if (!icon.firstChild) icon.textContent = name;
      line.append(icon);
    }
    summary.append(line);
  }
  if (delivery && els.pushSummary) {
    els.pushSummary.setAttribute("role", "status");
    document.addEventListener(LOGIN_EVENT, paintDelivery);
  }

  // UI-79 / P1-9：停止并进悬浮按钮本体；结束后没看过的悬浮按钮 9 秒后自动淡出，带 × 可手动收起
  const fabOpen = els.jobFab ? els.jobFab.querySelector("#job-fab-open") : null;
  const fabStop = els.jobFab ? els.jobFab.querySelector("#job-fab-stop") : null;
  const fabClose = els.jobFab ? els.jobFab.querySelector("#job-fab-close") : null;
  if (fabStop) {
    fabStop.addEventListener("click", (e) => {
      e.stopPropagation();
      stop();
    });
  }
  if (fabClose) {
    fabClose.addEventListener("click", (e) => {
      e.stopPropagation();
      hideFab();
    });
  }
  if (fabOpen) {
    fabOpen.addEventListener("click", () => open());
  }

  /* ---------------- 文稿 ---------------- */

  function docId() {
    const d = cfg.getDoc() || {};
    return d.id != null && d.id !== "" ? String(d.id) : "";
  }

  // 视频编辑器只有一个草稿槽，换文件时要把两次的回执分开。
  const videoId = () => kind === "video" ? state.file?.editId || "" : "";

  function docMeta() {
    const d = cfg.getDoc() || {};
    // startPushJob 重发同一条启动消息时沿用 requestId。核实结果只随这次手动操作交给后台。
    return {
      id: docId(), kind, title: String(d.title || "").slice(0, 120), requestId: crypto.randomUUID(),
      ...(videoId() ? { videoId: videoId() } : {}),
      ...(verified && verified.docId === docId() && verified.videoId === videoId() ? { verified: verified.targets } : {})
    };
  }

  function isMine(job) {
    if (!job) return false;
    if (!jobIsForDoc(job, docId(), videoId())) return false;
    return !job.doc.kind || job.doc.kind === kind;
  }

  /* ---------------- 别的文稿的任务（U5） ---------------- */

  function foreignText(job) {
    const d = job.doc || {};
    const title = d.title ? `《${d.title}》` : "另一篇";
    const k = KIND_LABEL[d.kind] ? `（${KIND_LABEL[d.kind]}）` : "";
    const total = (job.platforms || []).length;
    const done = (job.platforms || []).filter((p) => p.status === "done" || p.status === "error").length;
    return `正在推送${title}${k} · ${done}/${total}。同一时间只能推一篇，等它推完再推这篇`;
  }

  function setBanner(text) {
    banner.textContent = text || "";
    banner.hidden = !text;
  }

  function clearRows() {
    if (!els.platformList) return;
    els.platformList.querySelectorAll(".platform-item[data-id]").forEach((li) => {
      const st = li.querySelector('[data-role="status"]');
      if (st) {
        st.className = "platform-status";
        st.textContent = "";
        st.title = "";
      }
      li.querySelectorAll(".platform-receipt, .platform-note").forEach((n) => n.remove());
    });
  }

  function resetStart() {
    mode = "start";
    current = null;
    retryIds = [];
    stopBtn.hidden = true;
    againBtn.hidden = true;
    if (dialog) {
      dialog.classList.remove("is-running");
      dialog.classList.remove("show-unselected");
    }
    showUnselected = false;
    refreshSelection();
    // 过期的结果别留在面板里冒充这次的
    if (els.pushProgress) {
      els.pushProgress.classList.add("hidden");
      els.pushProgress.classList.remove("is-error", "is-stopped");
    }
    if (els.pushBarFill) els.pushBarFill.classList.remove("is-live");
    const result = document.getElementById("push-result");
    if (result) {
      result.hidden = true;
      result.textContent = "";
    }
  }

  function renderForeign(job) {
    foreign = job;
    const running = !!job && job.status === "running";
    clearRows();
    if (els.pushProgress) els.pushProgress.classList.add("hidden");
    const result = document.getElementById("push-result");
    if (result) {
      result.hidden = true;
      result.textContent = "";
    }
    resetStart();
    setBanner(running ? foreignText(job) : "");
    if (running) {
      mode = "foreign";
      if (els.btnStartPush) {
        els.btnStartPush.disabled = true;
        els.btnStartPush.textContent = "等另一篇推完";
      }
    }
    if (els.statusbarNote) {
      els.statusbarNote.textContent = running ? `另一篇正在推送 · ${Math.round(jobFraction(job) * 100)}%` : "";
    }
    refreshLastPush();
    syncFab();
  }

  /* ---------------- 本篇的任务 ---------------- */

  function mineOf(job) {
    const ids = pageIds();
    return (job.platforms || []).filter((p) => ids.includes(p.id));
  }

  /** 本篇平台的任务摘要（UI-70）：面板底栏、读屏、标题、角标、悬浮按钮只认这一份 */
  function summaryOf(job) {
    const mine = mineOf(job);
    return summarizeJob(job, { ids: mine.map((p) => p.id) });
  }

  function finishedSummary(job) {
    return summaryOf(job).long;
  }

  function setStatus(id, cls, text, detail) {
    const li = els.platformList && els.platformList.querySelector(`.platform-item[data-id="${id}"]`);
    if (!li) return;
    const node = li.querySelector('[data-role="status"]');
    if (!node) return;
    node.className = "platform-status " + (cls || "");
    node.textContent = "";
    if (cls === "running") {
      const spinner = el("span", "spinner");
      node.appendChild(spinner);
    }
    node.appendChild(document.createTextNode(text || ""));
    node.title = detail || text || "";
  }

  function setBarWidth(frac) {
    if (!els.pushBarFill) return;
    const pct = Math.max(0, Math.min(100, frac * 100));
    els.pushBarFill.style.width = `${pct.toFixed(1)}%`;
    if (els.pushProgressLabel) els.pushProgressLabel.textContent = `${Math.round(pct)}%`;
  }

  /** 只显示本次勾选的平台；其余收进「其他 n 个平台 ▸」（UI-73 / P1-4） */
  function paintRunningFilter(job, running) {
    if (!els.platformList || !dialog) return;
    let row = els.platformList.querySelector(".platform-more-row");
    dialog.classList.toggle("is-running", running);
    if (!running) {
      dialog.classList.remove("show-unselected");
      showUnselected = false;
      if (row) row.remove();
      return;
    }
    const selected = cfg.getSelected();
    const hidden = (job.platforms || []).filter((p) => !selected.includes(p.id)).length + (pageIds().length - selected.length);
    // 用页面的全部平台算更直观：没勾的都收起来
    const rest = pageIds().filter((id) => !selected.includes(id)).length;
    const count = Math.max(rest, hidden);
    if (!count) {
      if (row) row.remove();
      return;
    }
    if (!row) {
      row = el("li", "platform-more-row");
      const btn = el("button", "link-btn platform-more-btn");
      btn.type = "button";
      btn.setAttribute("aria-controls", els.platformList.id || "platform-list");
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        showUnselected = !showUnselected;
        dialog.classList.toggle("show-unselected", showUnselected);
        btn.setAttribute("aria-expanded", String(showUnselected));
        paintRunningFilter(job, true);
      });
      row.appendChild(btn);
      els.platformList.appendChild(row);
    }
    const btn = row.querySelector(".platform-more-btn");
    btn.textContent = showUnselected ? "收起其他平台 ▴" : `其他 ${count} 个平台 ▸`;
    btn.setAttribute("aria-expanded", String(showUnselected));
  }

  function selectableIds() {
    const off = typeof cfg.isDisabled === "function" ? cfg.isDisabled : () => false;
    return pageIds().filter((id) => !off(id));
  }

  function toggleAllLabel() {
    if (!els.btnToggleAll) return;
    const ids = selectableIds();
    const allOn = ids.length > 0 && ids.every((id) => cfg.getSelected().includes(id));
    els.btnToggleAll.textContent = allOn ? "全不选" : "全选";
    els.btnToggleAll.disabled = !!state.running || ids.length === 0;
  }

  /** 打开面板前检查（空稿等情况由页面给原因） */
  function validateOpen() {
    const problem = typeof cfg.validateOpen === "function" ? cfg.validateOpen() : "";
    if (problem) {
      cfg.toast(problem);
      return false;
    }
    return true;
  }

  function open() {
    if (!validateOpen()) return false;
    if (typeof cfg.renderPlatformList === "function") cfg.renderPlatformList();
    showUnselected = false;
    if (dialog) dialog.classList.remove("show-unselected");
    picker?.open();
    els.pushModal.classList.remove("hidden");
    paintTitleHint();
    renderPushCoverPreview(coverLine, typeof cfg.getCover === "function" ? cfg.getCover() : "");
    if (state.job && isJobFresh(state.job)) {
      if (els.pushProgress) els.pushProgress.classList.remove("hidden");
      render(state.job);
    } else {
      updateFab(state.job);
    }
    restore().catch(() => {});
    return true;
  }

  function close() {
    els.pushModal.classList.add("hidden");
    if (dialog) {
      dialog.classList.remove("is-running");
      dialog.classList.remove("show-unselected");
    }
    showUnselected = false;
    updateFab(state.job);
  }

  function toggleAll() {
    if (state.running) return;
    const ids = selectableIds();
    if (!ids.length) return;
    const allOn = ids.every((id) => cfg.getSelected().includes(id));
    applySelection(allOn ? [] : ids);
  }

  function applySelection(selected) {
    if (state.running) return;
    selectableIds().forEach(id => cfg.setSelected?.(id, selected.includes(id)));
    if (typeof cfg.persistSelection === "function") cfg.persistSelection();
    if (typeof cfg.renderPlatformList === "function") cfg.renderPlatformList();
    if (current) render(current);
    else refreshSelection();
  }

  function paintTitleHint() {
    if (!titleHint) return;
    const raw = typeof cfg.getRawTitle === "function" ? String(cfg.getRawTitle() || "").trim() : "";
    if (raw) {
      titleHint.hidden = true;
      return;
    }
    const edits = readPlatformEdits(kind, docId());
    const ids = cfg.getSelected().filter(id => edits[id]?.title == null && !NO_TITLE_FIELD.has(id));
    titleHint.hidden = kind === "video" || !ids.length;
    titleHint.textContent = titleHint.hidden ? "" : `原稿标题为空，沿用原稿的独立标题栏将填入《${titleOr("", kind)}》`;
  }

  /** 任务的完整渲染：平台状态、进度、结果区、底栏、主按钮、悬浮按钮（UI-73 / UI-76 / UI-78） */
  function render(job) {
    if (!job) return;
    trackRunning(job);
    state.job = job;
    state.jobSeenAt = Date.now();
    if (!isMine(job)) {
      state.running = false;
      updateFab(job);
      renderForeign(job);
      return;
    }
    current = job;
    foreign = null;
    setBanner("");
    lastLine.hidden = true;
    announceChanges(job);
    paintTitleHint();

    const wasRunning = !!state.running;
    const running = job.status === "running";
    state.running = running;
    // 进行中禁用复选框 / 全选：重画一次列表（并即时反映这次勾选的平台）
    if (wasRunning !== running && typeof cfg.renderPlatformList === "function") cfg.renderPlatformList();

    const mine = mineOf(job);
    const sum = summaryOf(job);
    const total = job.platforms.length || 1;
    const done = job.platforms.filter((p) => p.status === "done" || p.status === "error").length;
    const frac = trackFraction(job);
    if (els.pushProgress) els.pushProgress.classList.remove("hidden");
    setBarWidth(frac);
    const prog = els.pushProgress;
    if (prog) {
      prog.classList.toggle("is-error", !running && (sum.tone === "error" || sum.tone === "partial"));
      prog.classList.toggle("is-stopped", !running && sum.tone === "stopped");
    }
    if (els.pushBarFill) els.pushBarFill.classList.toggle("is-live", running);

    const jobIds = new Set(job.platforms.map((p) => p.id));
    pageIds().forEach((id) => {
      if (!jobIds.has(id)) setStatus(id, "idle", "");
    });
    job.platforms.forEach((p) => {
      const view = platformStatusView(p, !running);
      setStatus(p.id, view.cls, view.text, view.detail);
    });
    paintRunningFilter(job, running);
    picker?.layout();

    // 结果区：点击回执 / 失败诊断 / 没登录的一组 / 成功平台的待办
    renderPushResult(job, {
      list: els.platformList,
      box: document.getElementById("push-result"),
      platformIds: pageIds(),
      page: cfg.page,
      onRetry: (ids) => retryCurrent(ids, job.id),
      onVerify: (id) => current?.id === job.id && startChecked([id])
    });

    if (els.statusbarNote) {
      els.statusbarNote.textContent = running
        ? `推送中 ${done}/${total} · ${Math.round(frac * 100)}%`
        : sum.short || "";
    }

    if (running) {
      mode = "running";
      stopBtn.hidden = false;
      stopBtn.disabled = false;
      againBtn.hidden = true;
      if (els.btnStartPush) {
        els.btnStartPush.textContent = "推送中…";
        els.btnStartPush.disabled = true;
      }
      if (els.pushSummary) {
        els.pushSummary.classList.remove("is-warn");
        els.pushSummary.textContent = `第 ${Math.min(done + 1, total)} / ${total} 个`;
      }
      if (!jobTicker) {
        jobTicker = setInterval(() => {
          if (current && current.status === "running") render(current);
          else {
            clearInterval(jobTicker);
            jobTicker = null;
          }
        }, 1000);
      }
    } else {
      stopBtn.hidden = true;
      clearInterval(jobTicker);
      jobTicker = null;
      retryIds = mine.filter(canRetryPlatform).map((p) => p.id);
      if (els.btnStartPush) {
        if (retryIds.length) {
          mode = "retry";
          const { error, pending, stopped } = sum.counts;
          els.btnStartPush.textContent = error === retryIds.length
            ? `重试失败的 ${retryIds.length} 个`
            : pending === retryIds.length ? `接着推未开始的 ${pending} 个`
            : stopped === retryIds.length ? `重推已停止的 ${stopped} 个`
            : `接着推 ${retryIds.length} 个`;
          els.btnStartPush.disabled = false;
          againBtn.hidden = false;
        } else {
          mode = "again";
          els.btnStartPush.textContent = sum.ids.uncertain.some((id) => cfg.getSelected().includes(id)) ? "核实后再推" : "再推一次";
          els.btnStartPush.disabled = !cfg.getSelected().length;
          againBtn.hidden = true;
        }
      }
      if (els.pushSummary) {
        els.pushSummary.classList.toggle("is-warn", sum.tone === "waiting");
        els.pushSummary.textContent = finishedSummary(job);
        paintDelivery();
      }
      flagFinished(job, sum);
      clearBadgeIfSeen();
      // 结束后把结果区滚进视野（UI-73）：只在这次从进行中变成结束时滚，重画旧结果不抢滚动
      const result = document.getElementById("push-result");
      if (wasRunning && result && !result.hidden) {
        const reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        requestAnimationFrame(() => {
          try {
            result.scrollIntoView({ block: "nearest", behavior: reduce ? "auto" : "smooth" });
          } catch (e) {
            result.scrollIntoView(false);
          }
        });
      }
    }
    toggleAllLabel();
    updateFab(job);
    syncFab();
  }

  /** 平台状态的显示（U3），页面的 setStatus 直接用 */
  function statusView(p) {
    return platformStatusView(p);
  }

  /* ---------------- 主按钮 / 重试 / 再推（U7） ---------------- */

  function retryCurrent(ids, jobId) {
    if (checking || dialogBusy || current?.id !== jobId || state.running || !isMine(current)) return;
    const only = mineOf(current).filter((p) => ids.includes(p.id) && canRetryPlatform(p)).map((p) => p.id);
    if (only.length) return cfg.runPush({ only, retryOf: jobId, publishScope: publishScope(only) });
  }

  // 即使面板的 30 分钟展示期已过，也要按文稿和平台核对历史。确认只对本轮和此次选中的平台有效。
  async function startChecked(ids, scope = publishScope(ids)) {
    if (checking || dialogBusy || state.running) return;
    const doc = { id: docId(), kind, videoId: videoId() };
    checking = true;
    try {
      const [history, stored] = await Promise.all([
        loadPushHistory(), globalThis.chrome?.storage?.local?.get("inkstream:job").catch(() => null)
      ]);
      const targets = unverifiedTargets(doc, ids, [current || state.job, ...history], stored?.["inkstream:job"]);
      if (current && summaryOf(current).ids.uncertain.some((id) => ids.includes(id) && !targets.some((t) => t.id === id))) {
        cfg.toast("平台回执已变化，请重新打开推送面板核对记录");
        return;
      }
      if (targets.length) {
        const body = el("div");
        const links = el("div", "push-login-links");
        for (const target of targets) {
          const p = current?.id === target.jobId && current.platforms.find((p) => p.id === target.id);
          const link = platformReviewLink(p || target, `核对${platformName(target.id)}`);
          if (link) links.append(link);
        }
        const label = el("label", "push-verify-check");
        const check = el("input");
        check.type = "checkbox";
        label.append(check, "我已核对以上平台，确认没有这次投稿或草稿");
        body.append(links, label);
        const choice = await openPushDialog({
          title: "核实后再推送",
          text: `${names(targets.map((t) => t.id))} 上次的结果待核实。请先查看已发布、审核中和草稿记录，避免重复投稿。`,
          body,
          buttons: [
            { id: "cancel", label: "取消", focus: true },
            { id: "repush", label: `确认重推 ${ids.length} 个平台`, kind: "primary", disabled: true }
          ],
          onOpen: ({ box }) => {
            const button = box.querySelector('[data-id="repush"]');
            check.addEventListener("change", () => { button.disabled = !check.checked; });
          }
        });
        if (choice !== "repush" || !check.checked) return;
        verified = { docId: doc.id, videoId: doc.videoId, targets: Object.fromEntries(targets.map((t) => [t.id, t.jobId])) };
      }
      if (doc.id !== docId() || doc.videoId !== videoId() || state.running || mode === "foreign") return;
      return await cfg.runPush({ only: ids, publishScope: scope });
    } finally {
      checking = false;
      verified = null;
    }
  }

  async function primary({ keyboard = false } = {}) {
    if (dialogBusy || checking) return;
    if (cfg.getDelivery && cfg.getSelected().some(id => !cfg.getDelivery(id))) return;
    if (mode === "running") return;
    if (mode === "foreign") {
      cfg.toast(foreign ? foreignText(foreign) : "另一篇正在推送，等它推完再推这篇");
      return;
    }
    if (keyboard && (mode === "retry" || mode === "again")) {
      cfg.toast(`这次推送已经结束。要${mode === "retry" ? "重试" : "再推一次"}请点「${els.btnStartPush.textContent}」，免得重复存草稿`);
      return;
    }
    if (mode === "retry" && current) return retryCurrent(retryIds, current.id);
    if (mode === "again" && current) return pushAgain();
    return startChecked(cfg.getSelected());
  }

  async function pushAgain() {
    if (dialogBusy || checking || state.running) return;
    const selected = cfg.getSelected();
    const scope = publishScope(selected);
    if (!selected.length) {
      cfg.toast("先选一个平台");
      return;
    }
    const done = current ? mineOf(current).filter((p) => ["done", "waiting", "needsInfo"].includes(platformOutcome(p)) && selected.includes(p.id)) : [];
    const dup = done.map((p) => p.id);
    if (dup.length || (mode === "retry" && scope.length)) {
      const fb = dup.includes("facebook") ? "Facebook 只能留一条草稿，已有草稿时会报错。" : "";
      dialogBusy = true;
      const choice = await openPushDialog({
        title: "确认再次推送？",
        text: (scope.length ? `${names(scope)} 将直接发布，内容会公开。` : "") +
          (dup.length ? `${names(dup)} 上一次已填入内容。` : "") +
          (done.some((p) => p.published) ? "已发布的内容可能会重复发布。" : "") +
          (done.some((p) => platformOutcome(p) !== "done") ? "仍需处理的内容会重新填入新标签页。" : "") +
          (done.some((p) => platformOutcome(p) === "done" && !p.published) ? "已保存的平台可能会多一份草稿。" : "") + fb,
        buttons: [
          { id: "cancel", label: "取消", focus: true },
          ...(retryIds.length && current ? [{ id: "retry", label: `只重试 ${retryIds.length} 个` }] : []),
          { id: "all", label: `仍然推这 ${selected.length} 个`, kind: "primary" }
        ]
      });
      dialogBusy = false;
      if (choice === "retry" && current) return retryCurrent(retryIds, current.id);
      if (choice !== "all") return;
    }
    return startChecked(selected, scope);
  }

  /* ---------------- 开始前：标题检查 + 登录检查（U4） ---------------- */

  async function beforeStart(ids) {
    if (dialogBusy) return null;
    // 等待重试时用户也可能改过原稿或平台稿。视频标题在最终预览里统一核对。
    if (kind !== "video") {
      dialogBusy = true;
      let ok = false;
      try {
        const doc = typeof cfg.getDoc === "function" ? cfg.getDoc() : null;
        ok = await checkTitlesBeforePush({
          ids,
          moduleKey: kind,
          title: (doc && doc.title) || "",
          docId: (doc && doc.id) || "",
          toast: cfg.toast,
          refresh: () => {
            if (typeof cfg.renderPlatformList === "function") cfg.renderPlatformList();
          }
        });
      } finally {
        dialogBusy = false;
      }
      if (!ok) return null;
    }
    // Reddit 没有社区就存不了草稿：在开标签页之前拦住，别让用户白等
    if (ids.includes("reddit") && !redditSubreddit()) {
      cfg.toast("请先填写 Reddit 社区名（例如 test），再开始推送", { tone: "error" });
      const input = document.querySelector('#platform-list li[data-id="reddit"] .po-subreddit-input');
      if (input) {
        input.focus();
        try {
          input.scrollIntoView({ block: "nearest" });
        } catch (e) {
          /* ignore */
        }
      }
      return null;
    }
    let statuses;
    try {
      statuses = await withTimeout(probePushLogins(ids), 2500);
    } catch (e) {
      return ids; // 探测不出来就别拦
    }
    const out = ids.filter((id) => statuses.get(id) === "out");
    if (!out.length) return ids;
    const rest = ids.filter((id) => !out.includes(id));
    const links = el("div", "push-login-links");
    out.forEach((id) => {
      const url = loginUrlForPush(id);
      if (!url) return;
      const a = el("a", "btn tiny", `去登录${loginNameForPush(id) || platformName(id)}`);
      a.href = url;
      a.target = "_blank";
      a.rel = "noopener";
      links.appendChild(a);
    });
    dialogBusy = true;
    const choice = await openPushDialog({
      title: "没检测到登录",
      text: `这个浏览器里没有 ${stationNames(out)} 的登录记录。没登录时要白等二三十秒才会失败；可以先去登录，回来再推。`,
      body: links.childNodes.length ? links : null,
      buttons: [
        { id: "cancel", label: "取消", focus: true },
        { id: "all", label: "仍然全部推" },
        ...(rest.length ? [{ id: "skip", label: `跳过它们，推其余 ${rest.length} 个`, kind: "primary" }] : [])
      ]
    });
    dialogBusy = false;
    if (choice === "skip") return rest;
    if (choice === "all") return ids;
    return null;
  }

  function onStarted(res) {
    if (!res || !res.ok || !res.adopted) return;
    const job = res.job;
    if (job && !isMine(job)) {
      cfg.toast(`${foreignText(job)}`);
    } else {
      cfg.toast("这篇已经在推送中，接着显示它的进度");
    }
  }

  /* ---------------- 停止（U2） ---------------- */

  async function stop() {
    if (dialogBusy) return;
    if (!current || current.status !== "running") return;
    dialogBusy = true;
    const choice = await openPushDialog({
      title: "停止这次推送？",
      text:
        "墨川会通知正在推送的页面停手，未开始的平台不会再推。已提交的操作无法撤回，请到平台核对作品和草稿。",
      buttons: [
        { id: "cancel", label: "继续推送", focus: true },
        { id: "stop", label: "停止", kind: "danger" }
      ]
    });
    dialogBusy = false;
    if (choice !== "stop") return;
    stopBtn.disabled = true;
    fabStop.disabled = true;
    const res = await cancelPushJob("手动停止");
    stopBtn.disabled = false;
    fabStop.disabled = false;
    if (!res || !res.ok) {
      cfg.toast("没能停止：" + ((res && res.error) || "后台没有响应"), { tone: "error" });
      return;
    }
    if (res.job) render(res.job);
    cfg.toast("已停止推送；已推好的草稿会保留", { tone: "info" });
  }

  /* ---------------- 悬浮进度按钮（UI-79 / P1-9） ---------------- */

  function fabKey(job) {
    return job ? `${job.id}:${job.finishedAt || 0}` : "";
  }

  function hideFab() {
    if (fabHideTimer) {
      clearTimeout(fabHideTimer);
      fabHideTimer = null;
    }
    if (els.jobFab) els.jobFab.classList.add("hidden");
  }

  /** 结束且用户已经在面板里看过：悬浮按钮不再打扰 */
  function seenCurrent() {
    return !!current && current.status !== "running" && seenFinish === fabKey(current);
  }

  function updateFab(job) {
    const fab = els.jobFab;
    if (!fab) return;
    if (!job || !isJobFresh(job) || modalOpen() || seenCurrent()) {
      hideFab();
      return;
    }
    const sum = summaryOf(job);
    const running = job.status === "running";
    if (!running && seenCurrent()) {
      hideFab();
      return;
    }
    if (fabHideTimer) {
      clearTimeout(fabHideTimer);
      fabHideTimer = null;
    }
    fab.classList.remove("hidden", "done", "waiting", "stopped", "error", "running");
    fab.classList.add(sum.tone === "partial" ? "error" : sum.tone === "ok" ? "done" : sum.tone);
    if (els.jobFabText) els.jobFabText.textContent = sum.short || (running ? "推送中…" : "推送结束");
    if (fabStop) {
      fabStop.classList.toggle("hidden", !running);
      fabStop.disabled = false;
    }
    if (fabClose) fabClose.classList.toggle("hidden", running);
    fab.title = sum.long || "查看推送进度";
    // 没看过的结果：8–10 秒后淡出，别一直挂在页面上
    if (!running) {
      fabHideTimer = setTimeout(() => {
        fabHideTimer = null;
        if (!modalOpen()) hideFab();
      }, 9000);
    }
  }

  function syncFab() {
    const fab = els.jobFab;
    if (!fab) return;
    const fabVisible = !fab.classList.contains("hidden");
    // 别的文稿的任务：进行中写明是哪篇，结束了不在这篇里显示它的结果
    if (foreign && fabVisible) {
      if (foreign.status !== "running") {
        hideFab();
        return;
      }
      if (els.jobFabText) {
        const d = foreign.doc || {};
        els.jobFabText.textContent = `正在推送${d.title ? `《${d.title.slice(0, 12)}》` : "另一篇"} ${Math.round(jobFraction(foreign) * 100)}%`;
      }
    }
    const running = !!current && current.status === "running" && !foreign;
    if (fabStop) fabStop.classList.toggle("hidden", !running || !fabVisible);
    if (fabClose) fabClose.classList.toggle("hidden", running || !fabVisible);
  }

  /** 用户看到了结果：记下，工具栏角标让位给更新红点，悬浮按钮收起（UI-71 / UI-79） */
  let badgeMarked = "";
  async function markBadgeSeen(job) {
    if (!job || job.status === "running") return;
    const key = fabKey(job);
    if (!key || badgeMarked === key) return;
    badgeMarked = key;
    try {
      const sent =
        typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.sendMessage
          ? await chrome.runtime.sendMessage({ type: "inkstream:job-seen", jobId: job.id }).catch(() => null)
          : null;
      // 后台不在（或测试环境）：直接写存储，下一次检查更新时也不会把角标抢回来
      if (!sent || !sent.ok) {
        if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
          const got = await chrome.storage.local.get("inkstream:job");
          const stored = got && got["inkstream:job"];
          if (stored && stored.id === job.id) {
            stored.badgeSeen = true;
            await chrome.storage.local.set({ "inkstream:job": stored });
          }
        }
      }
    } catch (e) {
      /* 存储失败也不影响继续看结果 */
    }
    paintActionBadge().catch(() => {});
  }

  if (els.jobFab) {
    new MutationObserver(() => syncFab()).observe(els.jobFab, { attributes: true, attributeFilter: ["class"] });
  }

  // U5：切到别的文稿时，面板 / 悬浮按钮立刻按新文稿重画（上一篇的结果不能留着冒充这一篇的）
  let lastDocId = null;
  setInterval(() => {
    const id = videoId() || docId();
    if (lastDocId === null) {
      lastDocId = id;
      return;
    }
    if (id === lastDocId) return;
    lastDocId = id;
    const rendered = typeof cfg.rerender === "function" ? cfg.rerender() : false;
    if (!rendered) {
      foreign = null;
      resetStart();
      clearRows();
      if (els.jobFab) els.jobFab.classList.add("hidden");
      if (els.statusbarNote) els.statusbarNote.textContent = "";
      syncFab();
    }
    refreshLastPush();
  }, 1000);

  /* ---------------- 结束提示：读屏 / 标题 / 角标（U6、U11） ---------------- */

  function announceChanges(job) {
    const first = !seenJob.has(job.id);
    const prevJob = seenJob.get(job.id);
    seenJob.set(job.id, job.status);
    const lines = [];
    mineOf(job).forEach((p) => {
      const key = `${job.id}:${p.id}`;
      const prev = seenStatus.get(key);
      seenStatus.set(key, p.status);
      if (first || prev === p.status) return;
      if (p.status === "done" || p.status === "error") {
        lines.push(`${platformName(p.id)}：${statusView(p).text}`);
      }
    });
    if (!first && prevJob === "running" && job.status !== "running") {
      lines.push(summaryOf(job).long);
    }
    if (lines.length) announce(lines.join("。"));
  }

  let wasRunningSeen = new Set();
  function stripTitleFlag() {
    let title = document.title;
    if (titleFlag && title.startsWith(titleFlag)) title = title.slice(titleFlag.length);
    title = title.replace(LEGACY_TITLE_FLAG_RE, "");
    document.title = title;
    titleFlag = "";
  }

  function flagFinished(job, sum) {
    // 只在「看着它从进行中变成结束」时改标题；打开页面时读到的旧结果不算
    if (!wasRunningSeen.has(job.id)) return;
    wasRunningSeen.delete(job.id);
    if (document.visibilityState === "visible") return;
    if (!sum || !sum.short) return;
    stripTitleFlag();
    const base = document.title;
    titleFlag = `${sum.short} · `;
    document.title = titleFlag + base;
  }
  const trackRunning = (job) => {
    if (job && job.status === "running") wasRunningSeen.add(job.id);
  };

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    stripTitleFlag();
    clearBadgeIfSeen();
  });

  function modalOpen() {
    return !!modal && !modal.classList.contains("hidden");
  }

  /** 用户在推送面板里看到了这次的结果：角标让位给更新红点，悬浮按钮收起 */
  function clearBadgeIfSeen() {
    if (!current || current.status === "running" || !modalOpen() || document.visibilityState !== "visible") return;
    seenFinish = fabKey(current);
    markBadgeSeen(current);
    hideFab();
  }

  /* ---------------- 上次推送（U6） ---------------- */

  function refreshLastPush() {
    // 面板里正显示着本篇的结果时不需要这一行
    if (current) {
      lastLine.hidden = true;
      return;
    }
    renderLastPush(lastLine, docId(), videoId())
      .then(() => {
        if (current) lastLine.hidden = true; // 读记录期间本篇的任务已经显示出来了
      })
      .catch(() => {});
  }

  /* ---------------- 无障碍：面板的键盘与读屏（U11） ---------------- */

  let lastFocus = null;
  let wasOpen = modalOpen();

  function labelRows() {
    if (!els.platformList) return;
    els.platformList.querySelectorAll(".platform-item[data-id]").forEach((li) => {
      if (kind === "video") paintDeliveryTag(li, videoDelivery(li.dataset.id));
      const cb = li.querySelector('input[type="checkbox"]');
      if (!cb || cb.hasAttribute("aria-label")) return;
      const name = (li.querySelector(".platform-name") || {}).textContent || platformName(li.dataset.id);
      cb.setAttribute("aria-label", name);
      const st = li.querySelector('[data-role="status"]');
      if (st) {
        if (!st.id) st.id = `push-status-${li.dataset.id}`;
        cb.setAttribute("aria-describedby", [li.querySelector(".pp-mode")?.id, st.id].filter(Boolean).join(" "));
      }
    });
  }

  function focusFirst() {
    if (!modalOpen() || !dialog) return;
    if (dialog.contains(document.activeElement) && document.activeElement !== dialog) return;
    const first = els.platformList && els.platformList.querySelector('.platform-item:not([hidden]) input[type="checkbox"]:not([disabled])');
    const target = first || els.btnStartPush;
    if (target) {
      try {
        target.focus({ preventScroll: true });
      } catch (e) {
        /* ignore */
      }
    }
  }

  function onOpen() {
    const active = document.activeElement;
    lastFocus = active && active !== document.body && !(dialog && dialog.contains(active)) ? active : null;
    if (current && !cfg.isFresh(current)) resetStart();
    labelRows();
    paintTitleHint();
    refreshLastPush();
    clearBadgeIfSeen();
    updateFab(state.job);
    requestAnimationFrame(focusFirst);
  }

  function onClose() {
    const target = lastFocus;
    lastFocus = null;
    if (overlayOpen()) return;
    if (target && target.isConnected && typeof target.focus === "function") {
      try {
        target.focus({ preventScroll: true });
      } catch (e) {
        /* ignore */
      }
    }
    updateFab(state.job);
  }

  if (dialog) {
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    const h2 = dialog.querySelector(".modal-head h2");
    if (h2) {
      if (!h2.id) h2.id = "push-modal-title";
      dialog.setAttribute("aria-labelledby", h2.id);
    }
    const desc = dialog.querySelector(".modal-head p");
    if (desc) {
      if (!desc.id) desc.id = "push-modal-desc";
      dialog.setAttribute("aria-describedby", desc.id);
    }
  }
  if (els.toast && !els.toast.hasAttribute("aria-live")) {
    els.toast.setAttribute("role", "status");
    els.toast.setAttribute("aria-live", "polite");
  }
  if (els.platformList) {
    labelRows();
    new MutationObserver(() => {
      labelRows();
      // 平台列表重画时焦点会掉到 body：面板开着就把它接回来
      if (modalOpen() && (document.activeElement === document.body || !document.activeElement)) focusFirst();
    }).observe(els.platformList, { childList: true });
  }
  if (modal) {
    new MutationObserver(() => {
      const open = modalOpen();
      if (open === wasOpen) return;
      wasOpen = open;
      if (open) onOpen();
      else onClose();
    }).observe(modal, { attributes: true, attributeFilter: ["class"] });
  }
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Tab" || !modalOpen() || overlayOpen()) return;
    trapTab(e, dialog);
  });

  /* ---------------- 跟后台对账 / 返回 ---------------- */

  /** 面板打开时跟后台对一次账：后台被回收留下的「推送中」别把按钮锁死（UI-80 / P1-10） */
  async function restore() {
    if (typeof chrome === "undefined" || !chrome.runtime || !chrome.runtime.sendMessage) return;
    const res = await chrome.runtime.sendMessage({ type: "inkstream:get-job" }).catch(() => null);
    const fresh = !!(res && res.ok && cfg.isFresh(res.job));
    const alive = fresh && res.job.status === "running";
    if (!alive && state.running) {
      state.running = false;
      if (typeof cfg.renderPlatformList === "function") cfg.renderPlatformList();
      resetStart();
    }
    if (!fresh) return;
    state.job = res.job;
    state.jobSeenAt = Date.now();
    if (typeof cfg.renderPlatformList === "function") cfg.renderPlatformList();
    render(res.job);
  }

  /** 勾选变化：开始态更新主按钮；结束后只动按钮可用性，不覆盖结束文案（UI-74 / P1-5） */
  function refreshSelection() {
    const selected = cfg.getSelected();
    const count = selected.length;
    if (modalOpen()) picker?.layout();
    paintTitleHint();
    toggleAllLabel();
    if (state.running || mode === "running") {
      if (els.btnStartPush) els.btnStartPush.disabled = true;
      return;
    }
    paintDelivery();
    if (mode === "start") {
      if (els.btnStartPush) {
        const publishing = publishScope(selected).length;
        els.btnStartPush.textContent = publishing ? (publishing === count ? "确认发布" : "推送并发布") : "开始推送";
        if (picker && count && delivery) {
          const actions = selected.map(delivery);
          if (actions.includes(null)) els.btnStartPush.textContent = "读取推送方式…";
          else if (publishing) els.btnStartPush.textContent += ` · ${publishing} 个公开`;
          else if (actions.every(action => action === "存草稿")) els.btnStartPush.textContent = `保存 ${count} 份草稿`;
          else if (actions.every(action => action === "手动确认")) els.btnStartPush.textContent = `填入 ${count} 个平台待确认`;
          else els.btnStartPush.textContent = `推送 ${count} 个 · 可能需确认`;
        }
        els.btnStartPush.disabled = count === 0 || !!cfg.getDelivery && selected.some(id => !cfg.getDelivery(id));
      }
      return;
    }
    if (mode === "again" && els.btnStartPush) {
      els.btnStartPush.disabled = count === 0;
      els.btnStartPush.textContent = current && summaryOf(current).ids.uncertain.some((id) => cfg.getSelected().includes(id)) ? "核实后再推" : "再推一次";
      return;
    }
    // retry：重试的是失败的那些，和当前勾选无关，保持可点
  }

  if (modal) {
    // UI-18：mousedown 和 click 都落在遮罩上才关；刚打开 300ms 内不算（防双击误关）
    bindBackdropClose(modal, () => close());
  }

  return {
    docMeta,
    isMine,
    statusView,
    renderForeign,
    render,
    update: render,
    open,
    close,
    toggleAll,
    refreshSelection,
    restore,
    updateFab,
    primary,
    pushAgain,
    beforeStart,
    onStarted,
    stop,
    reset: resetStart,
    get mode() {
      return mode;
    }
  };
}

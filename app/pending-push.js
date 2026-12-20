/**
 * 墨川首页的推送待办。模块加载后挂到「最近使用」，只在打开弹窗时创建列表。
 * 回执只读。chrome.storage.local 的处理标记只存任务编号、平台编号和结果类别，
 * 不存标题、平台提示或网址，也不参与编辑器的重推判断。
 */
import { loadPushHistory, MAX_ENTRIES, PUSH_HISTORY_KEY, PENDING_PUSH_HANDLED_KEY } from "../shared/push-history.js";
import { platformName, platformOutcome, platformResultLabel, PUSH_PLATFORM_NAMES } from "../shared/job.js";
import { safeNavigateUrl } from "../shared/msg-guard.js";
import { formatWhen, titleOr } from "../shared/text.js";
import { loadVideoDraft, VIDEO_DRAFT_KEY } from "../shared/video-draft.js";
import { openModal } from "./push-dialog.js";
import { openAppPage } from "./nav.js";
import { loadDoc } from "./store.js";
import { toast } from "./delete-undo.js";
import { runBusy } from "./busy.js";

export { PENDING_PUSH_HANDLED_KEY };
const KINDS = { article: "长文", photo: "图文", video: "视频" };
const ACTIONS = new Set(["waiting", "needsInfo", "uncertain", "error"]);
const timeOf = (entry) => Number(entry.finishedAt || entry.startedAt) || 0;
const markKey = (job, platform, outcome) => JSON.stringify([job, platform, outcome]);

/** 同一篇文稿在每个平台只看最近一次实际推送。返回的 handled 项可在弹窗中取消标记。 */
export function pendingPushItems(history, handled = []) {
  const entries = (Array.isArray(history) ? history : [])
    .filter((e) => e?.id && e.status !== "running" && Array.isArray(e.platforms))
    .sort((a, b) => timeOf(b) - timeOf(a)).slice(0, MAX_ENTRIES);
  // 重试通常会替换旧任务。若两条都在，只读新任务，其中 carried 可能是唯一留下的回执。
  const replaced = new Set(entries.map((e) => e.retryOf).filter(Boolean));
  // 旧回执可能缺类型。仅在文稿编号对应唯一类型时跨版本去重，不据此猜测编辑器地址。
  const kinds = new Map();
  for (const { doc } of entries) {
    if (!doc?.id || !doc.kind) continue;
    kinds.set(doc.id, kinds.has(doc.id) && kinds.get(doc.id) !== doc.kind ? null : doc.kind);
  }
  const marks = new Set(Array.isArray(handled) ? handled : []);
  const seen = new Set();
  const items = [];
  for (const entry of entries) {
    if (replaced.has(entry.id)) continue;
    replaced.add(entry.id);
    const doc = entry.doc || {};
    // 视频页换文件后文稿编号不变，只用文件编号合并。缺编号的旧回执各自保留。
    const kind = doc.kind || kinds.get(doc.id) || "";
    const sourceId = kind === "video" || doc.id === VIDEO_DRAFT_KEY ? doc.videoId : doc.id;
    for (const p of entry.platforms) {
      if (typeof p?.id !== "string" || !p.id.trim()) continue;
      const outcome = platformOutcome(p);
      if (outcome === "pending" || outcome === "running") continue;
      const target = JSON.stringify([sourceId ? kind : null, sourceId || entry.id, p.id]);
      if (seen.has(target)) continue;
      seen.add(target);
      // 提交后才停止、超时和后台中断仍要核对，不能按 aborted 一概忽略。
      if (!ACTIONS.has(outcome) || (p.aborted && outcome !== "uncertain")) continue;
      // 多轮只重试别的平台时，原回执仍沿用第一次产生它的任务编号。
      const key = markKey(p.carried && p.carriedFrom || entry.id, p.id, outcome);
      const marked = marks.has(key);
      const inherited = !marked && !!(p.carried && entry.retryOf && marks.has(markKey(entry.retryOf, p.id, outcome)));
      items.push({ key, doc, p, outcome, at: timeOf(entry), handled: marked || inherited, inherited });
    }
  }
  return items;
}

async function readItems() {
  const [history, stored] = await Promise.all([loadPushHistory(), chrome.storage.local.get(PENDING_PUSH_HANDLED_KEY)]);
  return pendingPushItems(history, stored?.[PENDING_PUSH_HANDLED_KEY]);
}

// 在锁内重读，避免两个首页同时处理不同平台时互相覆盖。顺带丢掉保留期外的标记。
let writing = Promise.resolve();
function saveMarks(key, value) {
  const save = async () => {
    const items = await readItems();
    if (key) {
      const item = items.find((row) => row.key === key);
      if (!item) throw new Error("推送记录已变化，请重新核对");
      if (item.handled === value && !item.inherited) return;
      item.handled = value;
    } else if (!items.some((item) => item.inherited)) return;
    const next = items.filter((row) => row.handled).map((row) => row.key);
    if (next.length) await chrome.storage.local.set({ [PENDING_PUSH_HANDLED_KEY]: next });
    else await chrome.storage.local.remove(PENDING_PUSH_HANDLED_KEY);
  };
  if (globalThis.navigator?.locks?.request) return navigator.locks.request(PENDING_PUSH_HANDLED_KEY, save);
  const result = writing.then(save);
  writing = result.catch(() => {});
  return result;
}

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}

function button(cls, text, click) {
  const btn = el("button", cls, text);
  btn.type = "button";
  btn.addEventListener("click", click);
  return btn;
}

async function openDocument({ kind, id, videoId }) {
  if (kind === "video") {
    const draft = await loadVideoDraft();
    if (!videoId || draft?.file?.editId !== videoId) {
      toast("当前视频草稿已更换或删除，请到平台核对原视频。", { tone: "error" });
      return;
    }
    return openAppPage("video.html");
  }
  // 编辑器遇到已删除的编号会退回另一篇文稿。点开前先核对本机索引。
  const index = await loadDoc(`${kind}-index`);
  if (!Array.isArray(index) || !index.some((doc) => doc?.id === id)) {
    toast("本机文稿列表中找不到这篇文稿，可以到「最近删除」查看。", { tone: "error" });
    return;
  }
  return openAppPage(kind === "photo" ? "photo.html" : "editor.html", {
    query: { doc: id }, match: (url) => url.searchParams.size === 1 && url.searchParams.get("doc") === id
  });
}

function guidance({ outcome, p }) {
  if (outcome === "uncertain") return "平台可能已收到内容，请先核对作品、审核进度和草稿，避免重复投稿。";
  if (outcome === "waiting") return p.saved || p.id === "youtube_video"
    ? "请到平台草稿箱核对内容和发布设置。" : "内容可能只在原标签页中，请保留该页，回到平台手动确认。";
  if (outcome === "needsInfo") return "请在平台页面补齐信息，核对后手动保存。";
  if (p.loginRequired) return "请先在浏览器中登录该平台，再核对内容。";
  return p.message || p.warning || "请查看平台提示，并核对文稿内容。";
}

function itemNode(item, reviewLink, update) {
  const { key, doc, p, at, outcome, handled } = item;
  const row = el("li", "pending-push-item");
  row.dataset.key = key;
  const meta = el("div", "pending-push-meta");
  const known = Object.hasOwn(PUSH_PLATFORM_NAMES, p.id);
  const name = known ? platformName(p.id) : p.id;
  const kind = Object.hasOwn(KINDS, doc.kind) ? KINDS[doc.kind] : "";
  const title = doc.kind === "video" ? String(doc.title || "").trim() || "未命名视频" : titleOr(doc.title, doc.kind);
  const label = el("span", "tag", platformResultLabel(p));
  label.dataset.outcome = outcome;
  meta.append(el("b", "", name), label);
  if (kind) meta.append(el("span", "", kind));
  if (at) meta.append(el("time", "", formatWhen(at, { time: "always" })));
  if (p.carried) meta.append(el("span", "", "沿用上次回执"));
  row.append(meta, el("h3", "", title), el("p", "", guidance(item)));

  const actions = el("div", "pending-push-actions");
  // 历史里的网址、标签页编号都不可信。只向共享入口传平台编号，并核对目标域名。
  const link = known && reviewLink?.({ id: p.id });
  if (link && safeNavigateUrl(p.id, link.href)) {
    link.rel = "noopener noreferrer";
    link.setAttribute("aria-label", `${link.textContent}，${name}《${title}》`);
    actions.append(link);
  }
  const canOpen = doc.kind === "video" ? doc.id === VIDEO_DRAFT_KEY && doc.videoId : kind && typeof doc.id === "string" && doc.id;
  if (canOpen) {
    const open = button("btn tiny", doc.kind === "video" ? "打开视频草稿" : "打开文稿", () =>
      runBusy(open, "正在打开…", () => openDocument(doc), { toast }));
    open.setAttribute("aria-label", `${open.textContent}《${title}》`);
    actions.append(open);
  }
  const mark = button("btn tiny pending-push-mark", handled ? "取消标记" : "标为已处理", () => update(item));
  mark.setAttribute("aria-label", `${mark.textContent}，${name}《${title}》`);
  actions.append(mark);
  row.append(actions);
  return row;
}

function mountPendingPush() {
  const more = document.querySelector(".recent-head #recent-more");
  if (!more || document.getElementById("pending-push") || !globalThis.chrome?.storage?.local) return;
  let items = [];
  let revision = 0;
  let render;
  let opening = false;

  const entry = button("pending-push-entry", "待处理", () => show(false));
  entry.id = "pending-push";
  entry.hidden = true;
  entry.insertAdjacentHTML("afterbegin", '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>');
  entry.setAttribute("aria-haspopup", "dialog");
  entry.dataset.tip = "查看最近推送中需要核对的项目";
  const count = el("span");
  count.setAttribute("role", "status");
  entry.append(count);
  more.after(entry);

  // 最后一项收起后隐藏主入口，页脚仍可进入「已处理」取消标记。
  const archive = button("ver-foot-link pending-push-archive", "已处理的推送", () => show(true));
  archive.setAttribute("aria-haspopup", "dialog");
  const dot = el("span", "ver-foot-dot", "·");
  dot.setAttribute("aria-hidden", "true");
  function paint() {
    const n = items.filter((item) => !item.handled).length;
    entry.hidden = !n;
    const text = n ? `${n} 项` : "";
    if (count.textContent !== text) count.textContent = text;
    if (!n && items.length) {
      if (!archive.isConnected) document.getElementById("ver-foot")?.append(dot, archive);
    } else {
      archive.remove();
      dot.remove();
    }
    render?.();
  }

  async function refresh() {
    const seq = ++revision;
    const latest = await readItems();
    if (seq !== revision) return;
    items = latest;
    paint();
    // 兼容旧记录，把沿用的标记迁到本次识别出的回执编号。
    if (items.some((item) => item.inherited)) saveMarks().catch(() => {});
  }

  async function update(item) {
    try {
      await saveMarks(item.key, !item.handled);
    } catch (err) {
      toast(err.message || "未能保存处理标记，请稍后再试。", { tone: "error" });
    }
    sync();
  }

  async function show(handled) {
    if (opening || render) return;
    opening = true;
    try {
      const [{ platformReviewLink }] = await Promise.all([import("./push-result.js"), refresh()]);
      const body = el("div");
      const filters = el("div", "seg is-wrap");
      filters.setAttribute("role", "group");
      filters.setAttribute("aria-label", "按处理标记查看");
      const list = el("ul", "pending-push-list");
      const empty = el("div", "pane-empty");
      empty.innerHTML = '<img src="home-art/empty.svg" width="104" height="90" alt=""><b></b><span></span>';
      const tabs = [false, true].map((done) => button("", "", () => { handled = done; render(); }));
      filters.append(...tabs);
      body.append(filters, list, empty);
      render = () => {
        const active = document.activeElement;
        const focused = list.contains(active) && active.closest("li");
        const rows = items.filter((item) => item.handled === handled);
        const n = items.filter((item) => !item.handled).length;
        tabs[0].textContent = `待处理 ${n} 项`;
        tabs[1].textContent = `已处理 ${items.length - n} 项`;
        tabs.forEach((tab, i) => tab.setAttribute("aria-pressed", String(!!i === handled)));
        list.replaceChildren(...rows.map((item) => itemNode(item, platformReviewLink, update)));
        empty.hidden = !!rows.length;
        empty.querySelector("b").textContent = handled ? "还没有已处理的推送" : "暂无待处理的推送";
        empty.querySelector("span").textContent = handled ? "手动标记的项目会显示在这里" :
          items.length ? "可切换到「已处理」取消标记，也可从首页底部查看" : "有需要核对的推送时会显示在这里";
        if (focused) {
          const row = [...list.children].find((node) => node.dataset.key === focused.dataset.key);
          const index = [...focused.querySelectorAll("a, button")].indexOf(active);
          (row?.querySelectorAll("a, button")[index] || tabs[Number(handled)]).focus();
        }
      };
      render();
      await openModal({
        title: "推送待办", text: `查看本机最近 ${MAX_ENTRIES} 次推送中需要处理的项目。请到目标平台核对实际结果。`,
        size: "m", className: "pending-push-modal", body, initialFocus: tabs[Number(handled)],
        footNote: "「已处理」只收起本机提醒，不会修改回执或在平台上执行操作。",
        buttons: [{ id: "close", label: "关闭" }],
        onClose() {
          render = null;
          if (document.activeElement === document.body) {
            (entry.hidden ? document.getElementById("content-plan") : entry)?.focus();
          }
        }
      });
    } catch (err) {
      render = null;
      toast("暂时无法打开推送待办，请稍后再试。", { tone: "error" });
    } finally {
      opening = false;
    }
  }

  const sync = () => refresh().catch(() => {});
  chrome.storage.onChanged?.addListener((changes, area) => {
    if (area === "local" && (changes[PUSH_HISTORY_KEY] || changes[PENDING_PUSH_HANDLED_KEY])) sync();
  });
  // home.js 在 DOMContentLoaded 中重建页脚。本模块先完成读取时，等页脚就位再补上入口。
  window.addEventListener("DOMContentLoaded", paint, { once: true });
  document.addEventListener("visibilitychange", () => { if (!document.hidden) sync(); });
  window.addEventListener("focus", sync);
  sync();
}

if (typeof document !== "undefined") {
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mountPendingPush, { once: true });
  else mountPendingPush();
}

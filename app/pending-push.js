/**
 * 首页推送待办与 #history 独立页。只在进入记录页后创建完整列表。
 * 回执只读。chrome.storage.local 的处理标记只存任务编号、平台编号和结果类别，
 * 不存标题、平台提示或网址，也不参与编辑器的重推判断。
 */
import { loadPushHistory, MAX_ENTRIES, PUSH_HISTORY_KEY, PENDING_PUSH_HANDLED_KEY } from "../shared/push-history.js";
import { platformName, platformOutcome, platformResultLabel, PUSH_PLATFORM_NAMES } from "../shared/job.js";
import { platformIcon } from "../shared/brand-icons.js";
import { formatWhen } from "../shared/text.js";
import { loadVideoDraft, VIDEO_DRAFT_KEY } from "../shared/video-draft.js";
import { historyClearButton, historyReviewLink, historyTitle, renderPushHistoryList } from "./push-history-ui.js";
import { openAppPage } from "./nav.js";
import { loadDoc } from "./store.js";
import { toast } from "./delete-undo.js";
import { runBusy } from "./busy.js";

export { PENDING_PUSH_HANDLED_KEY };
const KINDS = { article: "长文", photo: "图文", video: "视频" };
const PRIORITY = ["uncertain", "needsInfo", "waiting", "error"];
const timeOf = (entry) => Number(entry.finishedAt || entry.startedAt) || 0;
const markKey = (job, platform, outcome) => JSON.stringify([job, platform, outcome]);

/** 同一篇文稿在每个平台只看最近一次实际推送。返回的 handled 项可在「已处理」撤销。 */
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
      if (!PRIORITY.includes(outcome) || (p.aborted && outcome !== "uncertain")) continue;
      // 多轮只重试别的平台时，原回执仍沿用第一次产生它的任务编号。
      const key = markKey(p.carried && p.carriedFrom || entry.id, p.id, outcome);
      const marked = marks.has(key);
      const inherited = !marked && !!(p.carried && entry.retryOf && marks.has(markKey(entry.retryOf, p.id, outcome)));
      items.push({ key, doc, p, outcome, at: timeOf(entry), handled: marked || inherited, inherited });
    }
  }
  return items;
}

async function readHistory() {
  const [history, stored] = await Promise.all([loadPushHistory(), globalThis.chrome?.storage?.local?.get(PENDING_PUSH_HANDLED_KEY)]);
  return { history, items: pendingPushItems(history, stored?.[PENDING_PUSH_HANDLED_KEY]) };
}

// 在锁内重读，避免两个首页同时处理不同平台时互相覆盖。顺带丢掉保留期外的标记。
let writing = Promise.resolve();
function saveMarks(key, value) {
  const save = async () => {
    const { items } = await readHistory();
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

function historyLink(cls, text, query = "") {
  const link = el("a", cls, text);
  link.href = `#history${query}`;
  return link;
}

function platformMark(id, size) {
  const icon = el("span", "pending-push-icon");
  icon.setAttribute("aria-hidden", "true");
  if (Object.hasOwn(PUSH_PLATFORM_NAMES, id)) icon.innerHTML = platformIcon(id, size);
  if (!icon.firstChild) icon.textContent = "?";
  return icon;
}

function statusTag({ p, outcome }, compact = false) {
  const text = platformResultLabel(p);
  const tag = el("span", "tag pending-push-status", compact ? text.replace(/^(已填入，|结果)/, "") : text);
  tag.dataset.outcome = outcome;
  return tag;
}

function mountSummary(host) {
  host.setAttribute("aria-label", "推送待办");
  const head = el("div", "home-pending-head");
  const title = el("h2", "pane-title", "推送待办");
  const count = el("span", "tag home-pending-count");
  count.setAttribute("role", "status");
  title.append(count);
  head.append(title, historyLink("home-pending-more", "查看记录"));
  const list = el("div", "home-pending-list");
  const compact = historyLink("home-pending-compact");
  host.replaceChildren(head, list, compact);

  return (pending) => {
    host.hidden = !pending.length;
    if (count.textContent !== String(pending.length)) {
      count.textContent = pending.length;
      count.setAttribute("aria-label", `${pending.length} 项待处理`);
      compact.textContent = `待处理 ${pending.length}`;
    }
    const focused = document.activeElement?.closest(".home-pending-row")?.dataset.key;
    list.replaceChildren(...pending.slice(0, 2).map((item) => {
      const { key, doc, p } = item;
      const row = historyLink("home-pending-row", "", `?tab=pending&item=${encodeURIComponent(key)}`);
      row.dataset.key = key;
      const text = el("span", "home-pending-text");
      const name = platformName(p.id);
      const title = historyTitle(doc);
      text.append(el("b", "", title), el("small", "", name));
      row.title = `${name}《${title}》 · ${platformResultLabel(p)}`;
      row.append(platformMark(p.id, 24), text, statusTag(item, true));
      return row;
    }));
    if (focused && pending.length) {
      ([...list.children].find((row) => row.dataset.key === focused) || head.querySelector("a")).focus({ preventScroll: true });
    }
  };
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

function documentButton(doc) {
  if (!doc?.id || typeof doc.id !== "string" || !Object.hasOwn(KINDS, doc.kind)) return null;
  if (doc.kind === "video" && (doc.id !== VIDEO_DRAFT_KEY || !doc.videoId)) return null;
  const open = button("btn tiny pending-push-doc", doc.kind === "video" ? "打开视频草稿" : "打开文稿", () =>
    runBusy(open, "正在打开…", () => openDocument(doc), { toast }));
  open.setAttribute("aria-label", `${open.textContent}《${historyTitle(doc)}》`);
  return open;
}

function itemNode(item, update) {
  const { key, doc, p, at, handled } = item;
  const row = el("li", "pending-push-item");
  row.dataset.key = key;
  const meta = el("div", "pending-push-meta");
  const name = platformName(p.id);
  const kind = Object.hasOwn(KINDS, doc.kind) ? KINDS[doc.kind] : "";
  const title = historyTitle(doc);
  row.tabIndex = -1;
  row.setAttribute("aria-label", `${name}《${title}》，${platformResultLabel(p)}`);
  meta.append(el("b", "", name), statusTag(item));
  if (kind) meta.append(el("span", "", kind));
  if (at) meta.append(el("time", "", formatWhen(at, { time: "always" })));
  if (p.carried) meta.append(el("span", "", "沿用上次回执"));
  const text = el("div", "pending-push-text");
  text.append(el("h2", "", title), meta, el("p", "", guidance(item)));
  row.append(platformMark(p.id, 32), text);

  const actions = el("div", "pending-push-actions");
  const link = historyReviewLink(p.id, doc);
  const open = documentButton(doc);
  if (link) actions.append(link);
  if (open) actions.append(open);
  const mark = button("btn tiny pending-push-mark", handled ? "撤销处理" : "标为已处理", () => update(item));
  mark.setAttribute("aria-label", `${mark.textContent}，${name}《${title}》`);
  actions.append(mark);
  row.append(actions);
  return row;
}

const TABS = { pending: "待处理", handled: "已处理", all: "全部" };

function mountHistoryPage(page, update, sync) {
  const heading = el("h1", "onboard-sr", "推送记录");
  heading.id = "history-title";
  page.setAttribute("aria-labelledby", heading.id);
  const bar = el("div", "history-toolbar");
  const tablist = el("div", "seg history-tabs");
  tablist.setAttribute("role", "tablist");
  tablist.setAttribute("aria-label", "推送记录");
  const panel = el("div", "history-panel");
  panel.id = "history-results";
  panel.setAttribute("role", "tabpanel");
  panel.tabIndex = 0;
  const tabs = Object.entries(TABS).map(([id, label]) => {
    const tab = button("", label, () => { window.location.hash = `history?tab=${id}`; });
    tab.id = `history-tab-${id}`;
    tab.dataset.tab = id;
    tab.setAttribute("role", "tab");
    tab.setAttribute("aria-controls", panel.id);
    tablist.append(tab);
    return tab;
  });
  tablist.addEventListener("keydown", (event) => {
    const index = tabs.indexOf(event.target);
    const next = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: tabs.length - 1 }[event.key];
    if (!Number.isInteger(next) || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    const target = tabs[(next + tabs.length) % tabs.length];
    target.focus();
    target.click();
  });
  const status = el("span", "history-status");
  status.setAttribute("role", "status");
  const clear = historyClearButton(() => {
    sync();
    if (!page.hidden) tablist.querySelector('[aria-selected="true"]')?.focus();
  });
  bar.append(tablist, status, clear);
  const list = el("ul", "pending-push-list");
  const historyList = el("div", "push-history-list");
  const empty = el("div", "pane-empty");
  empty.innerHTML = '<img src="home-art/empty.svg" width="104" height="90" alt=""><b></b>';
  empty.append(historyLink("btn tiny", "查看全部记录", "?tab=all"));
  const note = el("p", "history-note", "「已处理」只收起本机提醒，回执和平台内容不变。结果待核实时，请先检查平台作品和草稿，避免重复投稿。");
  page.replaceChildren(heading, bar, panel, note);

  return ({ pending, handled, history }, tab, target) => {
    const active = document.activeElement;
    const focused = panel.contains(active) && active.closest("[data-key]");
    const selected = tabs.find((node) => node.dataset.tab === tab);
    for (const node of tabs) {
      node.setAttribute("aria-selected", String(node === selected));
      node.tabIndex = node === selected ? 0 : -1;
    }
    panel.setAttribute("aria-labelledby", selected.id);
    const rows = tab === "all" ? history : tab === "handled" ? handled : pending;
    const summary = `${TABS[tab]} ${rows.length} ${tab === "all" ? "次" : "项"} · 本机保留最近 ${MAX_ENTRIES} 次推送`;
    if (status.textContent !== summary) status.textContent = summary;
    clear.hidden = tab !== "all" || !history.length;
    let content;
    if (tab === "all") {
      renderPushHistoryList(historyList, history, { documentButton, reviewAll: true });
      content = historyList;
    } else if (rows.length) {
      list.replaceChildren(...rows.map((item) => itemNode(item, update)));
      content = list;
    } else {
      empty.querySelector("b").textContent = tab === "handled" ? "还没有已处理的推送" : "暂无待处理的推送";
      content = empty;
    }
    if (panel.firstChild !== content) panel.replaceChildren(content);

    // 只在进入页面时定位首页点击的那一项。后台同步时保持键盘焦点，收起一项后回到标签。
    const findRow = (key) => [...panel.querySelectorAll("[data-key]")].find((row) => row.dataset.key === key);
    if (target) {
      const row = target.item && findRow(target.item);
      if (target.item && !row) toast("该推送待办已变化，请查看全部记录。");
      (row || selected).focus();
    } else if (focused) {
      const row = findRow(focused.dataset.key);
      const controls = "summary, a, button";
      const index = [...focused.querySelectorAll(controls)].indexOf(active);
      const control = row && (index < 0 ? row : row.querySelectorAll(controls)[index]);
      (control || selected).focus({ preventScroll: !!control });
    } else if ((active === clear && clear.hidden) || (content !== empty && empty.contains(active))) {
      selected.focus();
    }
  };
}

function mountPendingPush() {
  const host = document.getElementById("home-pending-summary");
  const page = document.getElementById("history-page");
  if (!host && !page) return;
  const paintSummary = host && mountSummary(host);
  let paintPage, target, tab;
  let revision = 0;

  async function sync() {
    const seq = ++revision;
    let data;
    try {
      data = await readHistory();
    } catch {
      if (seq === revision && page && !page.hidden) {
        const error = el("p", "pane-empty", "暂时无法读取推送记录");
        error.setAttribute("role", "alert");
        error.append(button("btn tiny", "重新读取", sync));
        page.replaceChildren(error);
        paintPage = null;
      }
      return;
    }
    if (seq !== revision) return;
    const { history, items } = data;
    const pending = items.filter((item) => !item.handled)
      .sort((a, b) => PRIORITY.indexOf(a.outcome) - PRIORITY.indexOf(b.outcome));
    paintSummary?.(pending);
    if (page && !page.hidden) {
      // 只在进入 #history 时选默认标签，处理最后一项或收到新回执时不强行切页。
      tab ||= pending.length ? "pending" : "all";
      paintPage ||= mountHistoryPage(page, update, sync);
      paintPage({ pending, handled: items.filter((item) => item.handled), history }, tab, target);
      target = null;
    }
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

  function route() {
    const [path, query] = window.location.hash.split("?");
    if (page) page.hidden = path !== "#history";
    if (page && !page.hidden) {
      const params = new URLSearchParams(query);
      const requested = params.get("tab");
      tab = Object.hasOwn(TABS, requested) ? requested : "";
      target = { item: params.get("item") };
    }
    sync();
  }

  globalThis.chrome?.storage?.onChanged?.addListener((changes, area) => {
    if (area === "local" && (changes[PUSH_HISTORY_KEY] || changes[PENDING_PUSH_HANDLED_KEY])) sync();
  });
  window.addEventListener("hashchange", route);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) sync(); });
  window.addEventListener("focus", sync);
  route();
}

if (typeof document !== "undefined") {
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mountPendingPush, { once: true });
  else mountPendingPush();
}

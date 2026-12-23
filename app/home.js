/**
 * 墨川 — 首页
 *
 * 首页、内容计划和推送记录共用页头，按地址栏片段切换。最近文稿和素材单独排序。
 * 文稿索引仍然由两个编辑器各自维护（article-index / photo-index），采集库的是 collect-index。
 */

import { loadDoc } from "./store.js";
import { platformById } from "../shared/platforms.js";
import { platformIcon } from "../shared/brand-icons.js";
import { collectionMeta, KIND_LABEL } from "../shared/kinds.js";
import { formatWhen, untitledLabel } from "../shared/text.js";
import { loadPushHistory } from "../shared/push-history.js";
import { platformOutcome } from "../shared/job.js";
import { HOME_VIEWS, homeView } from "./entries.js";
import { VIDEO_DRAFT_KEY } from "../shared/video-draft.js";
import { renderVersionFooter } from "./version.js";
import { mountUpdateDot } from "../shared/update-check.js";
import { recoverPhotoIndex } from "./photo-index.js";
import { openAppPage } from "./nav.js";
import { CLOSE_ICON_SVG } from "./push-dialog.js";
import { mountContentPlan } from "./content-plan.js";
import { mountHomeDashboard } from "./home-dashboard.js";
// P2-5 / UI-38：「最近删除」入口，长文和图文合在一起（删除的稿子不在索引里，这里的「最近」天然不显示它们）
import { mountTrashEntry } from "./trash.js";

const RECENT_LIMIT = 5;

const els = {};
/** UI-28：点了「查看全部」就把全部列出来，刷新时保持 */
let showAll = false;
let recentKind = "documents";
let recentRevision = 0;

document.addEventListener("DOMContentLoaded", init);

async function init() {
  els.recentList = document.getElementById("recent-list");
  els.recentNote = document.getElementById("recent-note");
  els.recentMore = document.getElementById("recent-more");
  els.recentKind = document.getElementById("recent-kind");
  els.onboard = document.getElementById("onboard");
  els.updateCounts = mountHomeDashboard();
  const updateTitle = () => {
    const view = homeView(window.location.hash);
    const title = HOME_VIEWS.find(entry => entry.key === view)?.label || "首页";
    const due = document.querySelector('#content-plan [role="status"]').textContent;
    document.title = `${due && /项到期$/.test(due) ? `（${due}）` : ""}${title} · 墨川`;
  };
  const planButton = document.getElementById("content-plan");
  new window.MutationObserver(updateTitle).observe(planButton.querySelector('[role="status"]'), { childList: true });
  els.updatePlanSources = mountContentPlan(planButton, () => collect({ posts: false }));
  const back = document.getElementById("view-back");
  let lastRoute = "";
  const showView = () => {
    const hash = window.location.hash;
    const view = homeView(hash);
    // 记录页内切换筛选时保留来路。直接打开深链时始终有回首页的入口。
    if (homeView(lastRoute) !== view) {
      const fromPlan = view === "history" && homeView(lastRoute) === "plan";
      back.href = fromPlan ? lastRoute : "#home";
      back.textContent = fromPlan ? "返回内容计划" : "返回首页";
    }
    back.hidden = view === "home";
    lastRoute = hash;
    document.getElementById("home-dashboard").hidden = view !== "home";
    updateTitle();
    els.updatePlanSources.show(hash);
    document.documentElement.scrollTop = 0;
  };
  window.addEventListener("hashchange", showView);
  showView();
  els.recentKind?.addEventListener("click", (event) => {
    const button = event.target.closest("[data-kind]");
    if (!button) return;
    recentKind = button.dataset.kind || "documents";
    showAll = false;
    els.recentKind.querySelectorAll("[data-kind]").forEach((item) => item.setAttribute("aria-pressed", String(item === button)));
    renderRecent({ posts: false });
  });

  // 有新版时设置齿轮右上角挂个小红点，点进去直接落在「关于与支持」
  let settingsHash = "";
  const btnSettings = document.getElementById("btn-settings");
  mountUpdateDot(btnSettings)
    .then((r) => {
      settingsHash = r && r.hasUpdate ? "about" : "";
    })
    .catch(() => {});
  // UI-26 / C4：复用已开的设置页；从首页进去不带分区（有新版时除外），设置页自己决定落在哪
  btnSettings.addEventListener("click", () => {
    openAppPage("settings.html", { hash: settingsHash });
  });

  if (els.recentMore) {
    els.recentMore.addEventListener("click", () => {
      showAll = !showAll;
      renderRecent({ posts: false });
    });
  }

  renderVersionFooter(document.getElementById("ver-foot"));
  mountTrashEntry(document.querySelector(".recent-head"), {
    kind: "all",
    onRestored: () => renderRecent({ posts: false })
  });

  await renderRecent();

  // R2 兜底：库里有、photo-index 里丢了的图文补回来（只扫键名），补到了就再刷一次
  recoverPhotoIndex()
    .then((r) => {
      if (r && r.recovered) renderRecent();
    })
    .catch(() => {});

  // 别的窗口改了文稿（长文 / 图文）就刷一下「最近」，回到这个窗口时也对一次。
  // R12：编辑器每存一次都会发 saved / created / deleted，这几种只重读两份文稿索引；
  // 采集库的 collect-index 可能有几十 MB，只在采集库变了（collect / wiped / restored）或回到窗口时才重读
  let refreshTimer = null;
  let needPosts = false;
  const scheduleRefresh = (e) => {
    const msg = e && e.data;
    const docOnly =
      msg && (msg.type === "saved" || msg.type === "created" || msg.type === "deleted" || msg.type === "trash");
    if (!docOnly) needPosts = true;
    if (document.hidden) return;
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      const posts = needPosts;
      needPosts = false;
      renderRecent({ posts });
    }, 240);
  };
  try {
    const channel = new BroadcastChannel("inkstream:sync");
    channel.addEventListener("message", scheduleRefresh);
  } catch (err) {
    // 没有 BroadcastChannel 就只靠 focus 刷新
  }
  window.addEventListener("focus", scheduleRefresh);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) scheduleRefresh();
  });
}

function docTitle(item, fallback) {
  return (item && item.title && String(item.title).trim()) || fallback;
}

async function readIndex(key) {
  const list = await loadDoc(key).catch(() => null);
  return Array.isArray(list) ? list : [];
}

// 采集库索引缓存：只有采集库变了才重读（R12）
let postsCache = null;
async function readPosts(fresh) {
  if (fresh || !postsCache) postsCache = await readIndex("collect-index");
  return postsCache;
}

/**
 * 一行 = 一项内容。source 只有两种：
 *   collect —— 采集库里的素材，头图左上角带平台图标
 *   local   —— 长文 / 图文编辑器里的文稿和当前视频草稿，只读取视频元信息
 * 采集转成图文/长文后可能标题和头图都一样，类型插画和来源标签可以帮助区分。
 */
async function collect({ posts: freshPosts = true } = {}) {
  const [articles, photos, posts, video] = await Promise.all([
    readIndex("article-index"),
    readIndex("photo-index"),
    readPosts(freshPosts),
    loadDoc(VIDEO_DRAFT_KEY).catch(() => null)
  ]);
  const hasVideo = !!(video?.file || String(video?.title || "").trim() || String(video?.body || "").trim());
  const rows = [
    ...(hasVideo ? [{
      entry: "video", kindLabel: KIND_LABEL.video, source: "local", contentKind: "video",
      id: video.file?.editId || "", title: docTitle(video, video.file?.name || "未命名视频"),
      updatedAt: video.updatedAt || 0, bits: video.file?.duration ? [`${Math.round(video.file.duration)} 秒`] : [],
      href: "video.html"
    }] : []),
    ...articles.map((a) => ({
      entry: "long",
      kindLabel: KIND_LABEL.article,
      source: "local",
      id: a.id,
      title: docTitle(a, untitledLabel("article")),
      updatedAt: a.updatedAt || 0,
      bits: [],
      cover: null,
      plat: null,
      href: `editor.html?doc=${encodeURIComponent(a.id)}`
    })),
    ...photos.map((p) => ({
      entry: "photo",
      kindLabel: KIND_LABEL.gallery,
      source: "local",
      id: p.id,
      title: docTitle(p, untitledLabel("photo")),
      updatedAt: p.updatedAt || 0,
      // UI-54：视频统一用「个」
      bits: [p.count ? `${p.count} 张图` : "", p.videoCount ? `${p.videoCount} 个视频` : ""].filter(Boolean),
      cover: p.cover || null,
      plat: null,
      href: `photo.html?doc=${encodeURIComponent(p.id)}`
    })),
    ...posts.map((c) => ({
      ...collectionMeta(c),
      contentKind: c.kind,
      source: "collect",
      id: c.id,
      title: docTitle(c, untitledLabel("collect")),
      updatedAt: c.collectedAt || 0,
      cover: c.cover || null,
      plat: platformById(c.platform) ? c.platform : null,
      href: `collect.html?id=${encodeURIComponent(c.id)}`
    }))
  ];
  rows.sort((a, b) => b.updatedAt - a.updatedAt);
  rows.counts = { articles: articles.length, photos: photos.length, posts: posts.length, videos: Number(hasVideo) };
  return rows;
}

async function renderRecent(opts = {}) {
  const seq = ++recentRevision;
  const rows = await collect(opts);
  if (seq !== recentRevision) return;
  els.updateCounts(rows.counts);
  els.updatePlanSources(rows);
  const shownRows = rows.filter((row) => recentKind === "materials" ? row.source === "collect" : row.source === "local");
  els.recentList.innerHTML = "";
  els.recentNote.textContent = "";
  els.recentNote.removeAttribute("title");
  if (els.recentMore) els.recentMore.hidden = true;

  document.querySelector(".home-work").classList.toggle("is-empty", !rows.length);
  paintOnboarding(rows, seq).catch(() => {});

  if (!shownRows.length) {
    const li = document.createElement("li");
    li.className = "recent-empty pane-empty";
    li.innerHTML = `
      <img src="home-art/empty.svg" width="104" height="90" alt="" />
      <b>${recentKind === "materials" ? "还没有素材" : "还没有文稿"}</b>
      <span>${recentKind === "materials" ? "采集到的素材会显示在这里" : "写过的长文、图文和视频草稿会显示在这里"}</span>`;
    els.recentList.appendChild(li);
    return;
  }

  // 每个分类单独计数，避免素材入库后挤掉正在编辑的文稿。
  const total = shownRows.length;
  const truncated = total > RECENT_LIMIT;
  els.recentNote.textContent = `共 ${total} 项`;
  els.recentNote.title = recentKind === "materials" ? `素材 ${total}` : `长文 ${rows.counts.articles} · 图文 ${rows.counts.photos} · 视频 ${rows.counts.videos}`;
  if (els.recentMore) {
    els.recentMore.hidden = !truncated;
    els.recentMore.textContent = showAll ? "收起" : `查看全部${recentKind === "materials" ? "素材" : "文稿"}`;
    els.recentMore.setAttribute("aria-expanded", String(showAll));
  }

  const shown = showAll ? shownRows : shownRows.slice(0, RECENT_LIMIT);
  shown.forEach((row, i) => {
    const li = document.createElement("li");
    const a = document.createElement("a");
    a.className = "recent-item";
    a.href = row.href;
    a.title = row.title;

    // 头图左上角的平台角标要压出图片边界，所以裁剪只发生在 .recent-thumb 上
    const wrap = document.createElement("span");
    wrap.className = "recent-thumb-wrap";
    const thumb = document.createElement("span");
    thumb.className = "recent-thumb";
    const kindIcon = document.createElement("span");
    kindIcon.className = "recent-kind";
    kindIcon.dataset.entry = row.entry;
    kindIcon.setAttribute("role", "img");
    kindIcon.setAttribute("aria-label", row.kindLabel);
    kindIcon.dataset.tip = row.kindLabel;
    if (row.cover) {
      const img = document.createElement("img");
      img.addEventListener("error", () => thumb.replaceChildren(kindIcon), { once: true });
      img.src = row.cover;
      img.alt = "";
      // 「查看全部」后可能有几百条：屏幕外的头图等滚到了再解码
      if (i >= RECENT_LIMIT) img.loading = "lazy";
      img.decoding = "async";
      thumb.appendChild(img);
    } else {
      // 无封面时用同一张插画占位，标题下不重复放图标。
      thumb.appendChild(kindIcon);
    }
    wrap.appendChild(thumb);
    if (row.plat) {
      const badge = document.createElement("span");
      badge.className = "recent-badge";
      badge.setAttribute("aria-hidden", "true");
      badge.innerHTML = platformIcon(row.plat, 13);
      wrap.appendChild(badge);
    }

    const text = document.createElement("span");
    text.className = "recent-text";
    const title = document.createElement("span");
    title.className = "recent-title";
    title.textContent = row.title;

    // 第二行：形态（长文/图文/视频）+ 出处（采集库/本地）+ 数量与时间
    const meta = document.createElement("span");
    meta.className = "recent-meta";
    if (row.cover) meta.appendChild(kindIcon);
    const srcChip = document.createElement("span");
    srcChip.className = "recent-src";
    srcChip.dataset.src = row.source;
    // 视觉上由分类切换器说明来源，每一行仍保留读屏可读的来源。
    srcChip.textContent = "本地";
    srcChip.title = "文稿只保存在这台电脑上";
    if (row.source === "collect") {
      srcChip.textContent = "素材库";
      srcChip.title = "在素材库查看这条素材";
    }
    const rest = document.createElement("span");
    rest.className = "recent-meta-text";
    // UI-51：时间统一写法
    rest.textContent = [row.kindLabel, ...row.bits].filter(Boolean).join(" · ");
    meta.append(srcChip, rest);

    text.append(title, meta);
    const time = document.createElement("time");
    time.textContent = formatWhen(row.updatedAt);
    a.append(wrap, text, time);
    li.appendChild(a);
    els.recentList.appendChild(li);
  });
}

/* ------------------------------------------------------------------ */
/* 四步上手（UI-90）                                                    */
/* ------------------------------------------------------------------ */

/**
 * localStorage "inkstream:onboarding" = { started, dismissed, marks: { pin?, login? } }
 *   started：第一次在「什么都还没有」的首页上出现的时间。老用户一打开就有内容，不会出现这张卡；
 *            新用户写了第一篇以后卡片还在（第 3 步打上勾），直到四步都完成或手动关掉。
 *   marks：识别不到的步骤，点过就算完成（固定到工具栏、检测平台登录）。
 */
const ONBOARD_KEY = "inkstream:onboarding";
/** settings-accounts.js 的账号名缓存：读到过任何一个平台的账号名，就算检测过登录 */
const ACCOUNT_NAMES_KEY = "inkstream:account-names:v1";

const CHECK_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>`;

function readOnboard() {
  try {
    const raw = JSON.parse(localStorage.getItem(ONBOARD_KEY) || "null");
    // 第一个 marks 是默认值，第二个故意覆盖它（拷一份 raw.marks），不是重复键
    // eslint-disable-next-line no-dupe-keys
    return raw && typeof raw === "object" ? { marks: {}, ...raw, marks: { ...(raw.marks || {}) } } : { marks: {} };
  } catch (e) {
    return { marks: {} };
  }
}

function writeOnboard(st) {
  try {
    localStorage.setItem(ONBOARD_KEY, JSON.stringify(st));
  } catch (e) {
    /* 存不下就只在这一次显示 */
  }
}

function markStep(key) {
  const st = readOnboard();
  st.marks[key] = Date.now();
  writeOnboard(st);
}

/** 墨川是不是已经固定在工具栏上（Chrome 91+ 才有这个接口；拿不到返回 null） */
async function pinnedToToolbar() {
  try {
    if (typeof chrome === "undefined" || !chrome.action || typeof chrome.action.getUserSettings !== "function") return null;
    const s = await chrome.action.getUserSettings();
    return s && typeof s.isOnToolbar === "boolean" ? s.isOnToolbar : null;
  } catch (e) {
    return null;
  }
}

function checkedLogin() {
  try {
    const cache = JSON.parse(localStorage.getItem(ACCOUNT_NAMES_KEY) || "{}");
    return !!cache && Object.values(cache).some((e) => e && e.name);
  } catch (e) {
    return false;
  }
}

// undefined 跟随首个未完成步骤。手动折叠或展开后，窗口重新获得焦点时保留当前选择。
let openStep;

async function paintOnboarding(rows, seq) {
  const box = els.onboard;
  if (!box) return;
  const st = readOnboard();
  if (st.dismissed) {
    box.hidden = true;
    return;
  }
  if (!st.started) {
    // 只在「什么都还没有」时开始：已经在用的人不打扰
    if (rows.length) {
      box.hidden = true;
      return;
    }
    st.started = Date.now();
    writeOnboard(st);
  }

  const [pinned, pushes] = await Promise.all([pinnedToToolbar(), loadPushHistory().catch(() => [])]);
  if (seq !== recentRevision || readOnboard().dismissed) return;
  const done = {
    pin: pinned === true || !!st.marks.pin,
    login: !!st.marks.login || checkedLogin(),
    first: rows.length > 0,
    push: pushes.some(job => job.platforms?.some(p => platformOutcome(p) === "done"))
  };
  const count = Object.values(done).filter(Boolean).length;
  if (count === 4) {
    // 四步都走完了：以后不再出现
    st.dismissed = true;
    writeOnboard(st);
    box.hidden = true;
    return;
  }

  let pinDesc = "点击浏览器右上角的扩展图标，再点「墨川」旁的图钉。";
  /* @dev-only */ pinDesc = "在浏览器的扩展菜单中固定「墨川」，方便在帖子页一键采集。"; /* @end-dev-only */
  let firstDesc = "可以直接写作，也可以把帖子链接贴进素材库，再转成文稿。";
  /* @dev-only */
  firstDesc = "可以写一篇长文、编排图文，或先采集一条素材。";
  /* @end-dev-only */
  const firstStep = {
    key: "first",
    title: "创作或采集第一篇",
    desc: firstDesc,
    actions: [
      { label: "写长文", href: "editor.html?new=1" },
      { label: "发图文", href: "photo.html?new=1" },
      { label: "采一条", href: "collect.html" }
    ]
  };
  const steps = [
    {
      key: "pin",
      title: "把墨川固定到工具栏",
      desc: pinDesc,
      // 浏览器能告诉我们固定了没有时自动打勾；读不到（老版本 Chrome）或还没生效时，让用户自己点一下
      actions: [{ label: "固定好了", mark: "pin" }]
    },
    {
      key: "login",
      title: "检测平台登录",
      desc: "看看哪些平台已在浏览器登录，推送草稿时会用到这些账号。",
      actions: [{ label: "去检测", settings: "accounts", mark: "login" }]
    },
    firstStep,
    {
      key: "push",
      title: "推到草稿箱",
      desc: "在编辑器中点「推送」并选择平台，默认只存草稿或停在发布前。",
      actions: [
        rows.some((r) => r.source === "local")
          ? { label: "打开最近一篇", href: rows.find((r) => r.source === "local").href }
          : { label: "打开长文", href: "editor.html" }
      ]
    }
  ];

  const focused = box.contains(document.activeElement) && document.activeElement.dataset.focus;
  const active = openStep ?? steps.find((step) => !done[step.key]).key;
  box.textContent = "";
  const head = document.createElement("div");
  head.className = "onboard-head";
  const h2 = document.createElement("h2");
  h2.id = "onboard-title";
  h2.textContent = "上手指南";
  const note = document.createElement("span");
  note.className = "onboard-note";
  note.textContent = `${count} / 4`;
  note.setAttribute("aria-label", `已完成 ${count} 步，共 4 步`);
  const close = document.createElement("button");
  close.type = "button";
  close.dataset.focus = "close";
  close.className = "icon-btn onboard-close";
  close.innerHTML = CLOSE_ICON_SVG;
  close.title = "不再显示";
  close.setAttribute("aria-label", "关闭上手引导，不再显示");
  close.addEventListener("click", () => {
    const cur = readOnboard();
    cur.dismissed = true;
    writeOnboard(cur);
    box.hidden = true;
  });
  head.append(h2, note, close);

  const list = document.createElement("ol");
  list.className = "onboard-steps";
  function selectStep(key) {
    openStep = key;
    for (const button of list.querySelectorAll(".onboard-toggle")) {
      const show = key === button.dataset.focus;
      button.setAttribute("aria-expanded", String(show));
      button.nextElementSibling.hidden = !show;
    }
  }

  steps.forEach((step, i) => {
    const li = document.createElement("li");
    li.className = "onboard-step" + (done[step.key] ? " is-done" : "");
    const mark = document.createElement("span");
    mark.className = "onboard-mark";
    mark.setAttribute("aria-hidden", "true");
    if (done[step.key]) mark.innerHTML = CHECK_SVG;
    else mark.textContent = String(i + 1);
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "onboard-toggle";
    toggle.dataset.focus = step.key;
    toggle.setAttribute("aria-controls", "step-" + step.key);
    toggle.setAttribute("aria-expanded", String(active === step.key));
    toggle.addEventListener("click", () => selectStep(toggle.getAttribute("aria-expanded") === "true" ? "" : step.key));
    const text = document.createElement("div");
    text.id = "step-" + step.key;
    text.className = "onboard-text";
    text.hidden = active !== step.key;
    const t = document.createElement("b");
    t.textContent = step.title;
    const sr = document.createElement("span");
    sr.className = "onboard-sr";
    sr.textContent = done[step.key] ? "（已完成）" : "";
    t.appendChild(sr);
    const d = document.createElement("span");
    d.className = "onboard-desc";
    d.textContent = step.desc;
    toggle.append(mark, t);
    text.append(d);
    const acts = document.createElement("span");
    acts.className = "onboard-acts";
    if (!done[step.key]) {
      step.actions.forEach((act) => {
        let node;
        if (act.href) {
          // 和首页卡片一样在本标签里跳转
          node = document.createElement("a");
          node.href = act.href;
        } else {
          node = document.createElement("button");
          node.type = "button";
        }
        node.className = "btn tiny";
        node.dataset.focus = step.key + "-" + acts.childElementCount;
        node.textContent = act.label;
        node.addEventListener("click", () => {
          if (act.mark) {
            markStep(act.mark);
            openStep = undefined;
          }
          if (act.settings) openAppPage("settings.html", { hash: act.settings });
          if (act.mark) renderRecent({ posts: false });
        });
        acts.appendChild(node);
      });
    }
    text.append(acts);
    li.append(toggle, text);
    list.appendChild(li);
  });

  box.append(head, list);
  box.hidden = false;
  if (focused) {
    const target = box.querySelector(`[data-focus="${focused}"]`) || list.querySelector('[aria-expanded="true"]');
    target?.focus({ preventScroll: true });
  }
}

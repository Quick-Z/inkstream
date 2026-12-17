/**
 * 墨川 — 首页
 *
 * 只做三件事：分流到长文 / 图文 / 视频（开发者版还有采集库），列出最近的内容，第一次用时给一张四步上手卡（UI-90）。
 * 文稿索引仍然由两个编辑器各自维护（article-index / photo-index），采集库的是 collect-index。
 */

import { loadDoc } from "./store.js";
import { platformById, PLATFORMS as COLLECT_PLATFORMS } from "../shared/platforms.js";
import { accountById } from "../shared/accounts.js";
import { platformIcon } from "../shared/brand-icons.js";
import { kindOf } from "../shared/kinds.js";
import { formatWhen, untitledLabel, escapeHtmlText as escapeAttr } from "../shared/text.js";
import { loadPushHistory } from "../shared/push-history.js";
import { ENTRIES, ENTRY_ICONS, arrowIcon } from "./entries.js";
import { renderVersionFooter } from "./version.js";
import { mountUpdateDot } from "../shared/update-check.js";
import { recoverPhotoIndex } from "./photo-index.js";
import { openAppPage } from "./nav.js";
import { CLOSE_ICON_SVG } from "./push-dialog.js";
// P2-5 / UI-38：「最近删除」入口，长文和图文合在一起（删除的稿子不在索引里，这里的「最近」天然不显示它们）
import { mountTrashEntry } from "./trash.js";

/** 「最近」先列多少条：宽屏两列，12 条正好 6 行 */
const RECENT_LIMIT = 12;

const els = {};
/** UI-28：点了「查看全部」就把全部列出来，刷新时保持 */
let showAll = false;

document.addEventListener("DOMContentLoaded", init);

async function init() {
  els.recentList = document.getElementById("recent-list");
  els.recentNote = document.getElementById("recent-note");
  els.recentMore = document.getElementById("recent-more");
  els.onboard = document.getElementById("onboard");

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

  renderEntries();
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

/**
 * 入口卡片：图标和名称同行，说明两行（动作 / 平台），三张卡高度和文字位置才对得齐。
 * 平台那一行只放平台图标，不写名字——名字太多会折行，也读不过来；
 * 读屏器和鼠标悬停靠 aria-label / title 补回来。
 * 首页卡片打开的是上次那篇（不带 ?new=1，UI-35）；新开一篇在工具栏弹窗里。
 */
function renderEntries() {
  const box = document.getElementById("entries");
  if (!box) return;
  box.innerHTML = ENTRIES.map((e) => {
    // 名字取自发布平台清单（accounts.js），图标取自 brand-icons.js，
    // 这里只负责排；缺名字的平台退化成 id，别让整块空掉
    const plats = (e.plats || []).map((id) => ({
      id,
      name: accountById(id)?.short || (COLLECT_PLATFORMS[id] && COLLECT_PLATFORMS[id].label) || id
    }));
    const names = plats.map((p) => p.name).join("、");
    // 没有官方图标的平台（抖音 / TikTok / YouTube）画成文字小方块
    const icons = plats
      .map((p) => {
        const ico = platformIcon(p.id, 17);
        if (ico) return ico;
        const tone = (COLLECT_PLATFORMS[p.id] && COLLECT_PLATFORMS[p.id].tone) || {};
        return `<span class="plat-ico plat-txt" style="background:${tone.bg || "rgba(55,53,47,.08)"};color:${tone.ink || "inherit"}">${escapeAttr(tone.text || p.name.slice(0, 1))}</span>`;
      })
      .join("");
    // 卡片整块是一个链接，里面不能再套链接：附加入口放在卡片外面一层，叠到右上角
    const extra = e.extra
      ? `<a class="entry-extra" href="${e.extra.href}">${e.extra.label}${arrowIcon()}</a>`
      : "";
    return `
      <div class="entry-wrap">
      <a class="entry" href="${e.href}" title="${e.label} · ${names}">
        <span class="entry-head">
          <span class="entry-icon" aria-hidden="true">${ENTRY_ICONS[e.key] || ""}</span>
          <span class="entry-title">${e.label}</span>
          <span class="entry-go" aria-hidden="true">${arrowIcon()}</span>
        </span>
        <span class="entry-note">${e.note}</span>
        <span class="entry-plat" role="img" aria-label="${names}">${icons}</span>
      </a>${extra}
      </div>`;
  }).join("");
}

function docTitle(item, fallback) {
  return (item && item.title && String(item.title).trim()) || fallback;
}

async function readIndex(key) {
  return (await loadDoc(key).catch(() => null)) || [];
}

// 采集库索引缓存：只有采集库变了才重读（R12）
let postsCache = null;
async function readPosts(fresh) {
  let posts = [];
  /* @dev-only：商店版没有素材库 */
  if (fresh || !postsCache) postsCache = await readIndex("collect-index");
  posts = postsCache;
  /* @end-dev-only */
  return posts;
}

/**
 * 一行 = 一项内容。source 只有两种：
 *   collect —— 采集库里的素材，头图左上角带平台图标
 *   local   —— 长文 / 图文编辑器里的那份（本地文稿）
 * 采集转成图文/长文后会多出一条标题和头图完全一样的记录，区分只能靠 kind + source 两个标识。
 */
async function collect({ posts: freshPosts = true } = {}) {
  const [articles, photos, posts] = await Promise.all([
    readIndex("article-index"),
    readIndex("photo-index"),
    readPosts(freshPosts)
  ]);
  const rows = [
    ...articles.map((a) => ({
      kind: "long",
      kindLabel: "长文",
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
      kind: "photo",
      kindLabel: "图文",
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
    /* @dev-only */
    ...posts.map((c) => {
      const kind = kindOf(c);
      const bits = [];
      if (c.imageCount) bits.push(`${c.imageCount} 张图`);
      // 单个视频不用再报数量，形态标签已经说明是视频了；多视频才值得占宽度
      if (c.videoCount > 1) bits.push(`${c.videoCount} 个视频`);
      return {
        kind: kind.kind,
        kindLabel: kind.label,
        source: "collect",
        id: c.id,
        title: docTitle(c, untitledLabel("collect")),
        updatedAt: c.collectedAt || 0,
        bits,
        cover: c.cover || null,
        // 平台名不再写进文字行（角标已经说明），但图标得留一个 id
        plat: platformById(c.platform) ? c.platform : null,
        href: `collect.html?id=${encodeURIComponent(c.id)}`
      };
    })
    /* @end-dev-only */
  ];
  rows.sort((a, b) => b.updatedAt - a.updatedAt);
  rows.counts = { articles: articles.length, photos: photos.length, posts: posts.length };
  return rows;
}

/** 没有头图时的占位图形：形态一眼能看出来，别再一律画成文稿 */
const PLAY_GLYPH = `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8.6 5.9v12.2a1 1 0 0 0 1.53.85l9.5-6.1a1 1 0 0 0 0-1.7l-9.5-6.1a1 1 0 0 0-1.53.85Z"/></svg>`;

function thumbGlyph(kind) {
  if (kind === "long") return ENTRY_ICONS.long;
  if (kind === "video") return PLAY_GLYPH;
  return ENTRY_ICONS.photo;
}

/** UI-28：「长文 8 · 图文 3 · 素材 13」（为 0 的不写），和下面列表同一个口径 */
function breakdownText(counts) {
  const c = counts || {};
  return [
    c.articles ? `长文 ${c.articles}` : "",
    c.photos ? `图文 ${c.photos}` : "",
    c.posts ? `素材 ${c.posts}` : ""
  ]
    .filter(Boolean)
    .join(" · ");
}

async function renderRecent(opts = {}) {
  const rows = await collect(opts);
  els.recentList.innerHTML = "";
  els.recentNote.textContent = "";
  els.recentNote.removeAttribute("title");
  if (els.recentMore) els.recentMore.hidden = true;

  paintOnboarding(rows).catch(() => {});

  if (!rows.length) {
    const li = document.createElement("li");
    li.className = "recent-empty";
    let empty = "还没有长文或图文。";
    /* @dev-only */ empty = "还没有长文、图文或素材。"; /* @end-dev-only */
    li.textContent = empty;
    els.recentList.appendChild(li);
    return;
  }

  // UI-28：计数和列表同一个口径——混在一起叫「项」；只列了一部分时写清楚，并给「查看全部」
  const total = rows.length;
  const truncated = total > RECENT_LIMIT;
  els.recentNote.textContent = truncated && !showAll ? `最近 ${RECENT_LIMIT} 项 · 共 ${total} 项` : `共 ${total} 项`;
  els.recentNote.title = breakdownText(rows.counts);
  if (els.recentMore) {
    els.recentMore.hidden = !truncated;
    els.recentMore.textContent = showAll ? "收起" : "查看全部";
    els.recentMore.setAttribute("aria-expanded", String(showAll));
  }

  const shown = showAll ? rows : rows.slice(0, RECENT_LIMIT);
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
    if (row.cover) {
      const img = document.createElement("img");
      img.src = row.cover;
      img.alt = "";
      // 「查看全部」后可能有几百条：屏幕外的头图等滚到了再解码
      if (i >= RECENT_LIMIT) img.loading = "lazy";
      img.decoding = "async";
      thumb.appendChild(img);
    } else {
      thumb.innerHTML = thumbGlyph(row.kind);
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
    const kindChip = document.createElement("span");
    kindChip.className = "recent-kind";
    kindChip.textContent = row.kindLabel;
    const srcChip = document.createElement("span");
    srcChip.className = "recent-src";
    srcChip.dataset.src = row.source;
    // UI-48：本地文稿叫「本地」（以前写「编辑中」，像是每篇都没写完）；琥珀色照旧，用来和采集库区分
    srcChip.textContent = "本地";
    srcChip.title = "在长文 / 图文编辑器里写的，只存在这台电脑上";
    /* @dev-only */
    if (row.source === "collect") {
      srcChip.textContent = "素材库";
      srcChip.title = "素材库里采集来的";
    }
    /* @end-dev-only */
    const rest = document.createElement("span");
    rest.className = "recent-meta-text";
    // UI-51：时间统一写法
    rest.textContent = [...row.bits, formatWhen(row.updatedAt)].filter(Boolean).join(" · ");
    meta.append(kindChip, srcChip, rest);

    text.append(title, meta);
    a.append(wrap, text);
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

async function paintOnboarding(rows) {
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
  const done = {
    pin: pinned === true || !!st.marks.pin,
    login: !!st.marks.login || checkedLogin(),
    first: rows.length > 0,
    push: pushes.length > 0
  };
  const count = Object.values(done).filter(Boolean).length;
  if (count === 4) {
    // 四步都走完了：以后不再出现
    st.dismissed = true;
    writeOnboard(st);
    box.hidden = true;
    return;
  }

  let pinDesc = "点浏览器右上角的拼图图标，找到「墨川」点图钉。以后点它就能新建长文、图文、视频，也能看到上一次推送的结果。";
  /* @dev-only */ pinDesc = "点浏览器右上角的拼图图标，找到「墨川」点图钉。以后在帖子页点它就能一键采集。"; /* @end-dev-only */
  let firstStep = {
    key: "first",
    title: "写第一篇",
    desc: "长文用 Markdown 排版，图文是图配文，视频选好文件填上标题就行。",
    actions: [
      { label: "写长文", href: "editor.html?new=1" },
      { label: "发图文", href: "photo.html?new=1" },
      { label: "发视频", href: "video.html" }
    ]
  };
  /* @dev-only */
  firstStep = {
    key: "first",
    title: "写第一篇，或者采一条",
    desc: "长文用 Markdown 排版，图文是图配文；也可以把帖子链接贴进素材库，再转成长文或图文。",
    actions: [
      { label: "写长文", href: "editor.html?new=1" },
      { label: "发图文", href: "photo.html?new=1" },
      { label: "采一条", href: "collect.html" }
    ]
  };
  /* @end-dev-only */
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
      desc: "墨川用你浏览器里已经登录的账号推草稿。先看看哪些平台登录了，没登录的点一下去登录。",
      actions: [{ label: "去检测", settings: "accounts", mark: "login" }]
    },
    firstStep,
    {
      key: "push",
      title: "推到草稿箱",
      desc: "在编辑器里点「推送到草稿箱」，选平台就行。墨川只填草稿，不会替你点发布。",
      actions: [
        rows.some((r) => r.source === "local")
          ? { label: "打开最近一篇", href: rows.find((r) => r.source === "local").href }
          : { label: "打开长文", href: "editor.html" }
      ]
    }
  ];

  box.textContent = "";
  const head = document.createElement("div");
  head.className = "onboard-head";
  const h2 = document.createElement("h2");
  h2.id = "onboard-title";
  h2.textContent = "四步上手";
  const note = document.createElement("span");
  note.className = "onboard-note";
  note.textContent = `已完成 ${count} / 4`;
  const close = document.createElement("button");
  close.type = "button";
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
  steps.forEach((step, i) => {
    const li = document.createElement("li");
    li.className = "onboard-step" + (done[step.key] ? " is-done" : "");
    const mark = document.createElement("span");
    mark.className = "onboard-mark";
    mark.setAttribute("aria-hidden", "true");
    if (done[step.key]) mark.innerHTML = CHECK_SVG;
    else mark.textContent = String(i + 1);
    const text = document.createElement("span");
    text.className = "onboard-text";
    const t = document.createElement("b");
    t.textContent = step.title;
    const sr = document.createElement("span");
    sr.className = "onboard-sr";
    sr.textContent = done[step.key] ? "（已完成）" : "";
    t.appendChild(sr);
    const d = document.createElement("span");
    d.className = "onboard-desc";
    d.textContent = step.desc;
    text.append(t, d);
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
        node.textContent = act.label;
        node.addEventListener("click", () => {
          if (act.mark) markStep(act.mark);
          if (act.settings) openAppPage("settings.html", { hash: act.settings });
          if (act.mark) renderRecent({ posts: false });
        });
        acts.appendChild(node);
      });
    }
    li.append(mark, text, acts);
    list.appendChild(li);
  });

  box.append(head, list);
  box.hidden = false;
}

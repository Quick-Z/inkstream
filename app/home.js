/**
 * 墨川 inkstream — 主页
 *
 * 只做两件事：分流到长文 / 图文，列出最近的文稿。
 * 文稿索引仍然由两个编辑器各自维护（article-index / photo-index）。
 */

import { loadDoc } from "./store.js";
import { platformById } from "../shared/platforms.js";
import { accountById } from "../shared/accounts.js";
import { platformIcon } from "../shared/brand-icons.js";
import { kindOf } from "../shared/kinds.js";
import { ENTRIES, ENTRY_ICONS, arrowIcon } from "./entries.js";
import { renderVersionFooter } from "./version.js";

const els = {};

document.addEventListener("DOMContentLoaded", init);

async function init() {
  els.recentList = document.getElementById("recent-list");
  els.recentNote = document.getElementById("recent-note");
  els.toast = document.getElementById("toast");

  document.getElementById("btn-settings").addEventListener("click", () => {
    window.open(chrome.runtime.getURL("app/settings.html"), "_blank");
  });

  renderEntries();
  renderVersionFooter(document.getElementById("ver-foot"));

  await renderRecent();

  // 别的窗口改了文稿（长文 / 图文）就刷一下「最近」，回到这个窗口时也对一次
  let refreshTimer = null;
  const scheduleRefresh = () => {
    if (document.hidden) return;
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(renderRecent, 240);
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
 */
function renderEntries() {
  const box = document.getElementById("entries");
  if (!box) return;
  box.innerHTML = ENTRIES.map((e) => {
    // 名字取自发布平台清单（accounts.js），图标取自 brand-icons.js，
    // 这里只负责排；缺名字的平台退化成 id，别让整块空掉
    const plats = (e.plats || []).map((id) => ({
      id,
      name: accountById(id)?.short || id
    }));
    const names = plats.map((p) => p.name).join("、");
    const icons = plats.map((p) => platformIcon(p.id, 17)).join("");
    return `
      <a class="entry" href="${e.href}" title="${e.label} · ${names}">
        <span class="entry-head">
          <span class="entry-icon" aria-hidden="true">${ENTRY_ICONS[e.key] || ""}</span>
          <span class="entry-title">${e.label}</span>
          <span class="entry-go" aria-hidden="true">${arrowIcon()}</span>
        </span>
        <span class="entry-note">${e.note}</span>
        <span class="entry-plat" role="img" aria-label="${names}">${icons}</span>
      </a>`;
  }).join("");
}

function formatTime(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  const now = new Date();
  const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  if (d.toDateString() === now.toDateString()) return `今天 ${hm}`;
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return `昨天 ${hm}`;
  const sameYear = d.getFullYear() === now.getFullYear();
  return sameYear ? `${d.getMonth() + 1} 月 ${d.getDate()} 日` : `${d.getFullYear()} 年 ${d.getMonth() + 1} 月`;
}

function docTitle(item, fallback) {
  return (item && item.title && String(item.title).trim()) || fallback;
}

async function readIndex(key) {
  return (await loadDoc(key).catch(() => null)) || [];
}

/**
 * 一行 = 一篇内容。source 只有两种：
 *   collect —— 素材库里的采集记录，头图左上角带平台图标
 *   local   —— 长文 / 图文编辑器里正在写的那份
 * 采集转成图文/长文后会多出一条标题和头图完全一样的记录，区分只能靠 kind + source 两个标识。
 */
async function collect() {
  const [articles, photos, posts] = await Promise.all([
    readIndex("article-index"),
    readIndex("photo-index"),
    readIndex("collect-index")
  ]);
  const rows = [
    ...articles.map((a) => ({
      kind: "long",
      kindLabel: "长文",
      source: "local",
      id: a.id,
      title: docTitle(a, "未命名文稿"),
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
      title: docTitle(p, "未命名图文"),
      updatedAt: p.updatedAt || 0,
      bits: [p.count ? `${p.count} 张图` : "", p.videoCount ? `${p.videoCount} 段视频` : ""].filter(Boolean),
      cover: p.cover || null,
      plat: null,
      href: `photo.html?doc=${encodeURIComponent(p.id)}`
    })),
    ...posts.map((c) => {
      const kind = kindOf(c);
      const bits = [];
      if (c.imageCount) bits.push(`${c.imageCount} 张图`);
      // 单个视频不用再报数量，形态标签已经说明是视频了；多视频才值得占宽度
      if (c.videoCount > 1) bits.push(`${c.videoCount} 段视频`);
      return {
        kind: kind.kind,
        kindLabel: kind.label,
        source: "collect",
        id: c.id,
        title: docTitle(c, "未命名采集"),
        updatedAt: c.collectedAt || 0,
        bits,
        cover: c.cover || null,
        // 平台名不再写进文字行（角标已经说明），但图标得留一个 id
        plat: platformById(c.platform) ? c.platform : null,
        href: `collect.html?id=${encodeURIComponent(c.id)}`
      };
    })
  ];
  rows.sort((a, b) => b.updatedAt - a.updatedAt);
  return rows;
}

/** 没有头图时的占位图形：形态一眼能看出来，别再一律画成文稿 */
const PLAY_GLYPH = `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8.6 5.9v12.2a1 1 0 0 0 1.53.85l9.5-6.1a1 1 0 0 0 0-1.7l-9.5-6.1a1 1 0 0 0-1.53.85Z"/></svg>`;

function thumbGlyph(kind) {
  if (kind === "long") return ENTRY_ICONS.long;
  if (kind === "video") return PLAY_GLYPH;
  return ENTRY_ICONS.photo;
}

async function renderRecent() {
  const rows = await collect();
  els.recentList.innerHTML = "";
  els.recentNote.textContent = "";

  if (!rows.length) {
    const li = document.createElement("li");
    li.className = "recent-empty";
    li.textContent = "还没有文稿。";
    els.recentList.appendChild(li);
    els.recentNote.textContent = "";
    return;
  }

  els.recentNote.textContent = `${rows.length} 篇`;
  // 宽屏是两列，12 条正好 6 行；窄屏单列也能一屏看到最近的几篇
  rows.slice(0, 12).forEach((row) => {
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

    // 第二行：形态（长文/图文/视频）+ 出处（素材库/在编辑）+ 数量与时间
    const meta = document.createElement("span");
    meta.className = "recent-meta";
    const kindChip = document.createElement("span");
    kindChip.className = "recent-kind";
    kindChip.textContent = row.kindLabel;
    const srcChip = document.createElement("span");
    srcChip.className = "recent-src";
    srcChip.dataset.src = row.source;
    srcChip.textContent = row.source === "collect" ? "素材库" : "编辑中";
    const rest = document.createElement("span");
    rest.className = "recent-meta-text";
    rest.textContent = [...row.bits, formatTime(row.updatedAt)].filter(Boolean).join(" · ");
    meta.append(kindChip, srcChip, rest);

    text.append(title, meta);
    a.append(wrap, text);
    li.appendChild(a);
    els.recentList.appendChild(li);
  });
}

/**
 * 墨川 — 推送面板里的分平台选项
 *
 * 1. 每个勾选的平台显示「标题 n/上限」，超长时展开短标题输入框（不填就沿用主标题，适配器的 slice 兜底）。
 *    短标题按文稿存：localStorage "inkstream:title-overrides:<docId>" = { [platformId]: "短标题" }
 * 2. 勾选公众号时：外链「保留 / 转文末引用 / 只留文字」三选一（记在 "inkstream:wechat-link-mode"），
 *    一行导流自查提示（只提示不拦截），以及「预览公众号版」。
 *
 * 推送时由 buildPushVariants() 产出 payload.variants = { [platformId]: { title?, segments? } }，
 * background.js 的 runJob 在推每个平台前合并进 payload，适配器一行不用改。
 */

// 注意：不在这里静态 import pipeline.js —— 它顶层要用 window.markdownit，图文页没加载 markdown-it。
// 长文页把 pipeline 的函数从 ctx.pipeline / article.buildSegments 传进来。
import { themeStyles } from "./themes.js";
import { titleLimit, titleLimitSource, titleLength, NO_TITLE_FIELD } from "../shared/title-limits.js";
import { MARKDOWN_PLATFORM_IDS } from "../shared/md-syntax.js";
import { AUTO_PUBLISH_KEY, loadAutoPublishMap, autoPublishOn } from "../shared/auto-publish.js";
import { BODY_WRAP_KEY, loadBodyWrap, wrapFor, wrapNote } from "../shared/body-wrap.js";
import { decorateLoginLine } from "./push-login.js";
import { openModal } from "./push-dialog.js";
import { savedPlan } from "./platform-content.js";
import { editKey, readPlatformEdits } from "../shared/platform-edits.js";
import { loadTextOverrides } from "./photo-clip.js";
import { platformControl, renderIssueCount } from "./platform-editor.js";
import { toast } from "./delete-undo.js";
import {
  buildShortTitleMessages,
  chatCompletion,
  hasOriginPermission,
  isAIConfigured,
  loadAIConfig
} from "./ai-config.js";
import { parseTitles, pickTitleSuggestion } from "./title-suggest.js";

/** 短标题框右边的 AI 图标，和「AI 起标题」用同一枚 ✨ */
const SPARK_ICON =
  '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M10 2.9 11.6 7.4 16.1 9l-4.5 1.6L10 15.1 8.4 10.6 3.9 9l4.5-1.6Z"/><path d="M15.3 2.9v2.2M14.2 4h2.2"/></svg>';

const LINK_MODE_KEY = "inkstream:wechat-link-mode";
const OVERRIDE_PREFIX = "inkstream:title-overrides:";
const REDDIT_SUB_KEY = "inkstream:reddit-subreddit";
const SF_TAGS_KEY = "inkstream:segmentfault-tags";

/** 平台站内链接：这些域名原样保留，其他外链转成文末引用 */
export const PLATFORM_LINK_HOSTS = {
  wechat: ["mp.weixin.qq.com", "weixin.qq.com"],
  toutiao: ["toutiao.com"]
};

/** 长文推送时自动处理外链的平台（编辑器里保持原样，只改推送变体） */
export const EXTERNAL_LINK_PLATFORMS = ["wechat", "toutiao"];

export const WECHAT_LINK_MODES = [
  { id: "keep", label: "保留" },
  { id: "footnote", label: "转文末引用" },
  { id: "text", label: "只留文字" }
];

/* ------------------------------------------------------------------ */
/* 存储                                                                */
/* ------------------------------------------------------------------ */

export function getWechatLinkMode() {
  try {
    const v = localStorage.getItem(LINK_MODE_KEY);
    return WECHAT_LINK_MODES.some((m) => m.id === v) ? v : "keep";
  } catch (e) {
    return "keep";
  }
}

export function setWechatLinkMode(mode) {
  if (!WECHAT_LINK_MODES.some((m) => m.id === mode)) return;
  try {
    localStorage.setItem(LINK_MODE_KEY, mode);
  } catch (e) {
    /* ignore */
  }
}

// 还没保存过的新文稿没有 id：短标题先记在内存里
const memoryOverrides = {};

/* ------------------------------------------------------------------ */
/* Reddit：发到哪个社区                                                */
/* ------------------------------------------------------------------ */

/** 「test」「r/test」「https://www.reddit.com/r/test/」→ test；认不出返回空串 */
export function normalizeRedditSubreddit(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  const hit =
    s.match(/\/r\/([A-Za-z0-9_]{2,21})/i) ||
    s.match(/^r\/([A-Za-z0-9_]{2,21})$/i) ||
    s.match(/^([A-Za-z0-9_]{2,21})$/);
  return hit ? hit[1] : "";
}

/** 输入框里保存的原文（可能是 r/test 这种写法） */
export function redditSubredditRaw() {
  try {
    return String(localStorage.getItem(REDDIT_SUB_KEY) || "");
  } catch (e) {
    return "";
  }
}

/** 真正要发到的社区名；没填 / 认不出时返回空串（推送前会拦一道） */
export function redditSubreddit() {
  return normalizeRedditSubreddit(redditSubredditRaw());
}

export function setRedditSubreddit(value) {
  try {
    const raw = String(value || "").trim();
    if (raw) localStorage.setItem(REDDIT_SUB_KEY, raw);
    else localStorage.removeItem(REDDIT_SUB_KEY);
  } catch (e) {
    /* ignore */
  }
}

/* ------------------------------------------------------------------ */
/* 思否：标签（提交前必须至少一个）                                    */
/* ------------------------------------------------------------------ */

/** 「javascript, 前端、vue」→ ["javascript", "前端", "vue"]：去重、去掉开头的 #，最多 5 个（思否上限） */
export function parseSegmentfaultTags(raw) {
  const out = [];
  for (const t of String(raw || "").split(/[,，、;；\s]+/)) {
    const name = t.trim().replace(/^#/, "").slice(0, 30);
    if (name && !out.some((o) => o.toLowerCase() === name.toLowerCase())) out.push(name);
  }
  return out.slice(0, 5);
}

export function segmentfaultTagsRaw() {
  try {
    return String(localStorage.getItem(SF_TAGS_KEY) || "");
  } catch (e) {
    return "";
  }
}

export function setSegmentfaultTags(value) {
  try {
    const raw = String(value || "").trim();
    if (raw) localStorage.setItem(SF_TAGS_KEY, raw);
    else localStorage.removeItem(SF_TAGS_KEY);
  } catch (e) {
    /* ignore */
  }
}

export function loadTitleOverrides(docId) {
  if (!docId) return { ...memoryOverrides };
  try {
    const raw = JSON.parse(localStorage.getItem(OVERRIDE_PREFIX + docId) || "{}");
    return raw && typeof raw === "object" ? raw : {};
  } catch (e) {
    return {};
  }
}

export function saveTitleOverride(docId, platformId, value) {
  const text = String(value || "");
  if (!docId) {
    if (text.trim()) memoryOverrides[platformId] = text;
    else delete memoryOverrides[platformId];
    return;
  }
  const all = loadTitleOverrides(docId);
  if (text.trim()) all[platformId] = text;
  else delete all[platformId];
  try {
    if (Object.keys(all).length) localStorage.setItem(OVERRIDE_PREFIX + docId, JSON.stringify(all));
    else localStorage.removeItem(OVERRIDE_PREFIX + docId);
  } catch (e) {
    /* ignore */
  }
}

/* ------------------------------------------------------------------ */
/* 推送载荷里的 variants                                               */
/* ------------------------------------------------------------------ */

/** 图片段只带 id 和文件名，二进制统一在 payload.images 里（和 buildPayload 同一口径） */
export function slimSegments(segments) {
  return (segments || []).map((seg) =>
    seg.type === "image"
      ? { type: "image", image: { id: seg.image.id, filename: seg.image.filename }, alt: seg.alt }
      : seg
  );
}

/** 只有主标题在该平台超长、并且用户填了短标题时才覆盖 */
export function titleVariants(selected, title, docId) {
  const overrides = loadTitleOverrides(docId);
  const out = {};
  for (const id of selected || []) {
    const limit = titleLimit(id);
    if (limit == null) continue;
    const short = String(overrides[id] || "").trim();
    if (!short) continue;
    if (titleLength(title) <= limit) continue;
    out[id] = { title: short };
  }
  return out;
}

/**
 * 公众号 / 头条号版正文：外链转成上标 [n] + 文末参考链接。
 * 编辑器里的原稿不动，只作用于推送时这一份。
 * @param {{markdown:string, images:Array, theme:string, buildSegments:Function}} article
 * @param {"wechat"|"toutiao"} platformId
 */
export function externalLinkVariant(article, platformId) {
  const hosts = PLATFORM_LINK_HOSTS[platformId];
  if (!article || typeof article.buildSegments !== "function" || !hosts) return null;
  const built = article.buildSegments(article.markdown, article.images, article.theme, {
    linkMode: "footnote",
    internalHosts: hosts,
    // 头条号同时要把高亮降成加粗（P1-5），和外链改写出在同一份变体里
    degrade: syntaxDegradeFor(platformId, article.markdown) || undefined
  });
  return { segments: slimSegments(built.segments) };
}

/**
 * P1-4 / P1-5：HTML 平台里会清掉底色的，先降级再推（实测某家能保留后再从这里放开）：
 *   高亮 → 加粗（头条号、知乎、值得买、51CTO）；提示框 → 普通引用 + 加粗首行（知乎，Draft.js 清样式）
 * 公众号原样（底色 span / 带底色的提示框）；小红书长文只取文字，标签和 ☐/☑ 本来就是真实字符。
 */
export const PLATFORM_SYNTAX_DEGRADE = {
  toutiao: { mark: "strong" },
  zhihu: { mark: "strong", callout: "quote" },
  smzdm: { mark: "strong" },
  cto51: { mark: "strong" }
};

/** 稿子里确实用到了高亮 / 提示框才出降级变体（没用到就不多带一份正文） */
function syntaxDegradeFor(platformId, markdown) {
  const rule = PLATFORM_SYNTAX_DEGRADE[platformId];
  if (!rule) return null;
  const text = String(markdown || "");
  const uses = (rule.mark && /==/.test(text)) || (rule.callout && /\[!/.test(text));
  return uses ? rule : null;
}

export function syntaxDegradeVariant(article, platformId) {
  if (!article || typeof article.buildSegments !== "function") return null;
  const degrade = syntaxDegradeFor(platformId, article.markdown);
  if (!degrade) return null;
  const built = article.buildSegments(article.markdown, article.images, article.theme, { degrade });
  return { segments: slimSegments(built.segments) };
}

/**
 * @param {{selected: string[], title: string, docId: string|null,
 *          article?: {markdown: string, images: Array, theme: string, buildSegments: Function}}} opts
 *   article 只在长文页传（buildSegments 取自 pipeline.js）；公众号和头条号会自动生成外链变体
 * @returns {object|null} payload.variants
 */
export function buildPushVariants({ selected, title, docId, article }) {
  const variants = titleVariants(selected, title, docId);
  // Reddit：目标社区跟着这次勾选走；填了才带，适配器没收到会直接报「先选社区」
  const redditSub = redditSubreddit();
  if (redditSub && (selected || []).includes("reddit")) {
    variants.reddit = { ...(variants.reddit || {}), subreddit: redditSub };
  }
  // 思否：填了标签就带上；没填时适配器只在自动发布时自己挑一个推荐标签
  const sfTags = parseSegmentfaultTags(segmentfaultTagsRaw());
  if (sfTags.length && (selected || []).includes("segmentfault")) {
    variants.segmentfault = { ...(variants.segmentfault || {}), tags: sfTags };
  }
  if (article) {
    for (const platformId of EXTERNAL_LINK_PLATFORMS) {
      if (!(selected || []).includes(platformId)) continue;
      const ext = externalLinkVariant(article, platformId);
      if (ext) variants[platformId] = { ...(variants[platformId] || {}), ...ext };
    }
    for (const platformId of Object.keys(PLATFORM_SYNTAX_DEGRADE)) {
      if (!(selected || []).includes(platformId)) continue;
      if (variants[platformId] && variants[platformId].segments) continue; // 外链变体里已经降过了
      const deg = syntaxDegradeVariant(article, platformId);
      if (deg) variants[platformId] = { ...(variants[platformId] || {}), ...deg };
    }
  }
  return Object.keys(variants).length ? variants : null;
}

/* ------------------------------------------------------------------ */
/* 导流自查（shared/drainage.js 由卡片组提供，动态加载，缺了也不影响推送） */
/* ------------------------------------------------------------------ */

let drainagePromise = null;
function loadDrainage() {
  if (!drainagePromise) {
    drainagePromise = import("../shared/drainage.js").catch((e) => {
      console.warn("[inkstream] 导流扫描模块没加载上", e);
      return null;
    });
  }
  return drainagePromise;
}

const ID_KINDS = new Set(["wechat-id", "qrcode"]);

/* ------------------------------------------------------------------ */
/* 面板 UI                                                              */
/* ------------------------------------------------------------------ */

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}

export function videoDelivery(id) {
  if (id === "instagram_video") return "手动确认";
  return ["douyin_video", "bilibili_video"].includes(id) ? "暂存或手动确认" : "存草稿";
}

export function paintDeliveryTag(row, mode) {
  const name = row.querySelector(".platform-name");
  if (!name) return;
  let tag = row.querySelector(".pp-mode");
  if (!tag) {
    tag = el("span", "pp-mode");
    tag.id = `pp-mode-${row.dataset.id}`;
    name.after(tag);
  }
  tag.textContent = mode === "直接发布" ? "直接发布 · 公开" : mode || "读取中…";
  tag.classList.toggle("po-auto-publish", mode === "直接发布");
  tag.classList.toggle("pp-manual", !!mode?.includes("手动确认"));
}

/**
 * @param {object} ctx
 * @param {HTMLElement} ctx.listEl         推送面板的 #platform-list
 * @param {(id:string)=>boolean} ctx.isSelected
 * @param {()=>string} ctx.getTitle        主标题（已兜底「未命名」）
 * @param {()=>string|null} ctx.getDocId
 * @param {Object<string, string>} [ctx.names]   平台 id → 中文名
 * @param {()=>{markdown:string, images:Array, theme:string}} [ctx.getArticle]  长文页才有：公众号外链选项 + 预览
 * @param {{buildSegments:Function, previewHtml:Function, inspectLinks:Function}} [ctx.pipeline]  长文页传 pipeline.js 的导出
 * @param {Object<string, ()=>{text:string, links?:number}>} [ctx.scan]  需要导流自查的平台
 * @param {(extra:HTMLElement, id:string, wrap:object)=>void} [ctx.decorate]  每次 sync 时给勾选平台的 .po-extra 补自己的行
 * @param {"article"|"photo"} [ctx.wrapModule]  设置 →「开头结尾」里对应的模块，勾选的平台会加上时提示一句
 */
export function createPushOptions(ctx) {
  const names = ctx.names || {};
  const pipe = ctx.pipeline || null;
  const isArticle = !!(ctx.getArticle && pipe && typeof pipe.buildSegments === "function");
  const scans = new WeakMap();
  const moduleKey = ctx.wrapModule;
  function contentSource(strict = false) {
    const docId = ctx.getDocId();
    const article = isArticle ? ctx.getArticle() : null;
    const raw = {
      moduleKey, docId, title: ctx.getRawTitle?.() ?? ctx.getTitle(), fallbackTitle: ctx.getTitle(),
      body: article?.markdown ?? ctx.getBody?.() ?? "", images: article?.images ?? ctx.getImages?.() ?? [],
      buildArticle: article ? text => pipe.buildSegments(text, article.images, article.theme) : null,
      checkArticle: ctx.checkArticle, edits: readPlatformEdits(moduleKey, docId, { strict })
    };
    const titles = loadTitleOverrides(docId);
    const texts = isArticle ? {} : loadTextOverrides(docId);
    return id => ({ ...raw, shortTitle: titles[id] || "", shortText: texts[id] || "" });
  }
  function plans(ids, cfg) {
    const source = contentSource(true);
    return ids.map(id => savedPlan(source(id), id, wrapFor(cfg, moduleKey, id)));
  }
  function renderArticle(result, plan) {
    const article = ctx.getArticle();
    const hosts = PLATFORM_LINK_HOSTS[plan.id];
    const portable = MARKDOWN_PLATFORM_IDS.includes(plan.id) && pipe.portableMarkdown;
    const markdown = portable ? pipe.portableMarkdown(plan.finalBody) : plan.finalBody;
    const built = plan.article || pipe.buildSegments(markdown, article.images, article.theme, {
      ...(hosts ? { linkMode: "footnote", internalHosts: hosts } : {}),
      degrade: syntaxDegradeFor(plan.id, markdown) || undefined
    });
    const paper = el("div", "pv-article");
    paper.setAttribute("style", themeStyles(article.theme).body);
    // 在惰性模板中移除远程图片，预览过程中不向第三方发起请求。
    const template = document.createElement("template");
    template.innerHTML = pipe.previewHtml(built.segments, article.theme);
    template.content.querySelectorAll("a").forEach(a => a.removeAttribute("href"));
    for (const img of template.content.querySelectorAll("img")) {
      if (plan.id === "reddit") img.remove();
      else if (!/^data:image\//i.test(img.getAttribute("src"))) img.replaceWith("[外部图片]");
    }
    paper.append(template.content);
    result.appendChild(paper);
  }
  // 自动发布开关：异步读，读到后重画一次；设置页里改了开关，这里也跟着更新
  let autoPublishMap = null;
  function applyDelivery(map) {
    autoPublishMap = map || {};
    sync();
    ctx.onDeliveryChange?.();
  }
  loadAutoPublishMap().then(map => {
    // 设置页推来的变更比首次异步读取更新。
    if (autoPublishMap === null) applyDelivery(map);
  });
  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "local" || !changes[AUTO_PUBLISH_KEY]) return;
      applyDelivery(changes[AUTO_PUBLISH_KEY].newValue);
    });
  } catch (e) {
    /* 非扩展环境忽略 */
  }
  // 开头结尾：同样异步读，设置页改了跟着刷新
  let wrapCfg = null;
  const refreshWrap = () =>
    loadBodyWrap()
      .then((cfg) => {
        wrapCfg = cfg;
        sync();
      })
      .catch(() => {});
  if (ctx.wrapModule) {
    refreshWrap();
    window.addEventListener("storage", e => {
      const docId = ctx.getDocId();
      if (docId && [editKey(moduleKey, docId), OVERRIDE_PREFIX + docId, "inkstream:text-overrides:" + docId].includes(e.key)) sync();
    });
    try {
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area === "local" && changes[BODY_WRAP_KEY]) refreshWrap();
      });
    } catch (e) {
      /* 非扩展环境忽略 */
    }
  }
  // 长文页：公众号 / 头条号的导流自查默认扫正文（外链按可点击链接计数，不含各自站内链接）
  const scan = { ...(ctx.scan || {}) };
  if (isArticle && typeof pipe.inspectLinks === "function") {
    for (const platformId of EXTERNAL_LINK_PLATFORMS) {
      if (scan[platformId]) continue;
      const hosts = PLATFORM_LINK_HOSTS[platformId];
      scan[platformId] = (plan) => {
        const r = pipe.inspectLinks(plan.text, { internalHosts: hosts });
        return { text: r.text, links: r.links.length };
      };
    }
  }

  function delivery(id) {
    if (autoPublishMap === null) return null;
    if (autoPublishOn(autoPublishMap, id)) return "直接发布";
    if (["instagram", "cnblogs", "watcha", "juejin_pin"].includes(id)) return "手动确认";
    return id === "facebook" ? "草稿或手动确认" : "存草稿";
  }

  function sync() {
    const list = ctx.listEl;
    if (!list) return;
    const source = contentSource();
    // 稿子里用到的墨川私有语法：一次 sync 只算一遍，只有勾了 Markdown 平台时才会去算
    let usage = null;
    const syntaxUsed = plan => {
      if (usage && usage.text === plan.text) return usage.items;
      try {
        usage = { text: plan.text, items: pipe.portableSyntaxUsage?.(plan.text) || [] };
      } catch (e) {
        return [];
      }
      return usage.items;
    };
    list.querySelectorAll(".platform-item[data-id]").forEach((li) => {
      const id = li.dataset.id;
      const mode = delivery(id);
      paintDeliveryTag(li, mode);
      const desc = li.querySelector(".platform-desc");
      if (desc) {
        desc.dataset.defaultDesc ??= desc.textContent;
        desc.classList.toggle("po-auto-publish", mode === "直接发布");
        desc.textContent = !mode ? "正在读取推送方式…" : mode === "直接发布"
          ? `直接发布，内容会公开${id === "reddit" ? "（仅文字）" : ""}` : desc.dataset.defaultDesc;
      }
      let extra = li.querySelector(".po-extra");
      if (!ctx.isSelected(id)) {
        if (extra) extra.remove();
        li.classList.remove("po-has-extra");
        return;
      }
      if (!extra) {
        extra = buildExtra(id);
        const host = li.querySelector(".platform-info") || li;
        host.appendChild(extra);
        li.classList.add("po-has-extra");
      }
      const wrap = wrapFor(wrapCfg, ctx.wrapModule, id);
      const plan = savedPlan(source(id), id, wrap);
      updateTitleLine(extra, id, plan);
      updateLinkNotice(extra, id, plan.text);
      updateWrapLine(extra, wrap);
      // U4：没登录的平台在勾选时就提示，并给「去登录」（app/push-login.js）
      decorateLoginLine(extra, id);
      if (isArticle) updateSyntaxNote(extra, id, () => syntaxUsed(plan));
      // 页面自己的附加行（图文页：各平台会截掉多少图 / 字，见 photo-clip.js）
      if (typeof ctx.decorate === "function") ctx.decorate(extra, id, wrap, plan, sync);
      if (extra.querySelector(".po-drain")) refreshScan(extra, id, plan);
      const getPeers = () =>
        [...list.querySelectorAll(".platform-item[data-id]")]
          .map((item) => item.dataset.id)
          .filter((pid) => ctx.isSelected(pid))
          .map((pid) => ({
            id: pid,
            name: names[pid] || pid,
            mode: delivery(pid) || "正在读取推送方式…",
            getSource: () => contentSource()(pid)
          }));
      platformControl(extra, {
        id, name: names[id], getSource: () => contentSource()(id), plan, onChange: sync,
        mode: mode || "正在读取推送方式…",
        ensureSaved: ctx.ensureSaved, renderArticle, getPeers
      });
    });
    renderIssueCount(list);
    ctx.onSync?.();
  }

  /** P0-3：Markdown 平台拿到的是降级后的 Markdown，稿子里用了墨川私有语法时灰字提示一句 */
  function updateSyntaxNote(extra, id, syntaxUsed) {
    if (!MARKDOWN_PLATFORM_IDS.includes(id)) return;
    const used = syntaxUsed();
    let line = extra.querySelector(".po-syntax-note");
    if (!used.length) {
      if (line) line.remove();
      return;
    }
    if (!line) {
      line = el("div", "po-link-note po-syntax-note");
      extra.insertBefore(line, extra.querySelector(".po-drain"));
    }
    line.textContent = `${used.map((u) => u.label).join("、")}会转成标准写法`;
    line.title =
      used.map((u) => `${u.label}：${u.note || "转成标准 Markdown"}`).join("\n") +
      "\n这个平台不认墨川自己的写法；下载 .md、导出 zip 保留原写法";
  }

  function buildExtra(id) {
    const extra = el("div", "po-extra");
    // 面板里整行点一下就是勾选/取消；在这块里操作别连带切换平台
    extra.addEventListener("click", (e) => e.stopPropagation());

    extra.appendChild(el("div", "po-title-line"));

    if (titleLimit(id) != null) {
      const wrap = el("div", "po-short hidden");
      const input = el("input", "po-short-input");
      input.type = "text";
      input.spellcheck = false;
      input.value = loadTitleOverrides(ctx.getDocId())[id] || "";
      const count = el("span", "po-short-count");
      input.addEventListener("input", () => {
        saveTitleOverride(ctx.getDocId(), id, input.value);
        sync();
      });
      wrap.append(input);
      if (isAIConfigured(loadAIConfig())) wrap.append(buildShortTitleAI(id, input, extra));
      wrap.append(count);
      // 这一行是一个控件（输入框 + AI 按钮 + 计数），光标统一成手型：
      // 只要行内出现两种光标（文本 / 箭头 / 手型），指针在图标或输入框边缘一抖就会来回跳。
      // 写在 style 上而不是只靠 CSS：扩展页会缓存样式表，改 CSS 后不重载就还是旧样子。
      const asPointer = (node) => {
        node.style.cursor = "pointer";
        return node;
      };
      [wrap, count, ...wrap.querySelectorAll(".po-title-ai-btn, .po-title-ai-btn svg")].forEach(asPointer);
      asPointer(input);
      // 点进去真在打字时才换文本光标（这是个稳定状态，不会闪）
      input.addEventListener("focus", () => {
        input.style.cursor = "text";
      });
      input.addEventListener("blur", () => {
        input.style.cursor = "pointer";
      });
      // 点这一行的空白处就落到输入框上，别白点
      wrap.addEventListener("click", (e) => {
        if (e.target !== wrap) return;
        e.stopPropagation();
        input.focus();
      });
      extra.appendChild(wrap);
    }

    if (id === "reddit") extra.appendChild(buildRedditExtra());
    if (id === "segmentfault") extra.appendChild(buildSegmentfaultExtra());

    if (isArticle && EXTERNAL_LINK_PLATFORMS.includes(id)) extra.appendChild(buildLinkNotice(id));
    if (scan[id]) extra.appendChild(el("div", "po-drain"));
    return extra;
  }

  /**
   * Reddit 必须先选社区才能存草稿；这里让用户填一次，记在 localStorage，
   * 下次推别的文稿不用再填。草稿不保存图片，也在同一行说明白。
   */
  function buildRedditExtra() {
    const box = el("div", "po-reddit");
    const row = el("div", "po-subreddit");
    const label = el("span", "po-subreddit-label", "社区");
    const input = el("input", "po-short-input po-subreddit-input");
    input.type = "text";
    input.spellcheck = false;
    input.autocomplete = "off";
    input.placeholder = "社区名，例如 test";
    input.value = redditSubredditRaw();
    input.setAttribute("aria-label", "Reddit 社区名（r/ 后面的那一段）");
    const note = el("div", "po-reddit-note");

    const refresh = () => {
      const name = normalizeRedditSubreddit(input.value);
      const typed = !!input.value.trim();
      input.classList.toggle("is-invalid", typed && !name);
      note.textContent = name ? `目标社区 r/${name}，仅推送文字` : "请填写目标社区，Reddit 仅推送文字。";
    };
    input.addEventListener("input", () => {
      setRedditSubreddit(input.value);
      refresh();
    });
    input.addEventListener("blur", () => {
      const name = normalizeRedditSubreddit(input.value);
      if (name) {
        input.value = name;
        setRedditSubreddit(name);
      }
      refresh();
    });
    input.addEventListener("click", (e) => e.stopPropagation());
    row.append(label, input);
    box.append(row, note);
    refresh();
    return box;
  }

  /**
   * 思否提交前必须至少有一个标签。这里填一次记在 localStorage，下次推别的文稿沿用；
   * 不填也能推草稿，开了自动发布时墨川会选思否推荐的第一个标签。
   */
  function buildSegmentfaultExtra() {
    const box = el("div", "po-reddit");
    const row = el("div", "po-subreddit");
    const label = el("span", "po-subreddit-label", "标签");
    const input = el("input", "po-short-input po-subreddit-input");
    input.type = "text";
    input.spellcheck = false;
    input.autocomplete = "off";
    input.placeholder = "例如 javascript, 前端（最多 5 个）";
    input.value = segmentfaultTagsRaw();
    input.setAttribute("aria-label", "思否标签，多个用逗号隔开");
    const note = el("div", "po-reddit-note");

    const refresh = () => {
      const tags = parseSegmentfaultTags(input.value);
      note.textContent = tags.length
        ? `会在思否里选上：${tags.join("、")}；思否里搜不到的会跳过`
        : "思否提交前必须有标签；不填的话，自动发布时墨川会选思否推荐的第一个";
    };
    input.addEventListener("input", () => {
      setSegmentfaultTags(input.value);
      refresh();
    });
    input.addEventListener("click", (e) => e.stopPropagation());
    row.append(label, input);
    box.append(row, note);
    refresh();
    return box;
  }

  /** 稿件里实际的外链数（平台站内链接不算）；没有外链时整行说明不显示（P1-3） */
  function externalLinkCount(id, markdown) {
    if (!isArticle) return 0;
    const hosts = PLATFORM_LINK_HOSTS[id];
    if (!hosts || !pipe || typeof pipe.inspectLinks !== "function") return 0;
    try {
      const r = pipe.inspectLinks(markdown, { internalHosts: hosts });
      return (r.links || []).length;
    } catch (e) {
      return 0;
    }
  }

  function updateLinkNotice(extra, id, markdown) {
    if (!isArticle || !EXTERNAL_LINK_PLATFORMS.includes(id)) return;
    const row = extra.querySelector(".po-linkmode.is-note");
    if (!row) return;
    const count = externalLinkCount(id, markdown);
    row.hidden = count === 0;
    const note = row.querySelector(".po-link-note");
    if (note) note.textContent = `外链 ${count} 个，推送时会在链接后加 [n] 并整理到文末参考链接`;
  }

  /** 设置里给这个平台配了开头 / 结尾：灰字提示一句，免得推出去才发现多了一段 */
  function updateWrapLine(extra, wrap) {
    let line = extra.querySelector(".po-wrap-note");
    const note = wrapNote(wrap);
    if (!note) {
      if (line) line.remove();
      return;
    }
    if (!line) {
      line = el("div", "po-link-note po-wrap-note");
      extra.insertBefore(line, extra.querySelector(".po-drain"));
    }
    line.textContent = note;
  }

  /**
   * 短标题框右边的 ✨：按这个平台的标题栏上限让 AI 拟几条，选一条填进短标题框。
   * 和推送前「标题有点长」那道检查共用一套提示词——只发主标题，正文不出去。
   */
  function buildShortTitleAI(id, input, extra) {
    const limit = titleLimit(id);
    const name = names[id] || "这个平台";
    const btn = el("button", "po-title-ai-btn");
    btn.type = "button";
    btn.innerHTML = SPARK_ICON;
    btn.setAttribute("aria-label", "让 AI 拟短标题");
    btn.title = `让 AI 按${name}的上限（${limit} 字）拟一个短标题，只发主标题，不发正文`;
    let busy = false;

    btn.addEventListener("click", async (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (busy) return;
      const title = String(ctx.getTitle() || "").trim();
      const config = loadAIConfig();
      if (!isAIConfigured(config)) {
        toast("先到「设置 → AI 配置」填一个 API Key，再用 AI 拟短标题", { tone: "error" });
        return;
      }
      if (!title) {
        toast("这篇还没有标题，AI 没有可改的", { tone: "error" });
        return;
      }

      busy = true;
      btn.disabled = true;
      btn.classList.add("is-busy");
      btn.setAttribute("aria-busy", "true");
      const idleTitle = btn.title;
      btn.title = "正在让 AI 拟…";
      try {
        if (!(await hasOriginPermission(config.baseUrl))) {
          toast(`还没允许墨川访问 ${originOf(config.baseUrl)}，去设置 → AI 配置 再保存一次`, { tone: "error" });
          return;
        }
        const raw = await chatCompletion({
          config,
          messages: buildShortTitleMessages(
            title,
            limit,
            3,
            `${name}的标题栏最多 ${limit} 个字，超出的部分会被平台截掉`
          ),
          maxTokens: 300,
          temperature: 0.7
        });
        const list = parseTitles(raw, { limit });
        if (!list.length) {
          toast(`AI 给的还超过 ${limit} 字，再点一次试试，或者自己改`, { tone: "error" });
          return;
        }
        const picked = await pickTitleSuggestion({
          candidates: list,
          heading: `${name}短标题`,
          note: `AI 只看了主标题（没发正文），按${name} ${limit} 字的上限拟的。选一条会填进上面的短标题框，主标题不动。`,
          limit
        });
        if (!picked) return;
        input.value = picked;
        saveTitleOverride(ctx.getDocId(), id, picked);
        sync();
        toast("已填好短标题", { tone: "success" });
      } catch (err) {
        toast(String((err && err.message) || err), { tone: "error" });
      } finally {
        busy = false;
        btn.disabled = false;
        btn.classList.remove("is-busy");
        btn.removeAttribute("aria-busy");
        btn.title = idleTitle;
      }
    });
    return btn;
  }

  function originOf(baseUrl) {
    try {
      return new URL(baseUrl).host;
    } catch (e) {
      return baseUrl || "这个接口";
    }
  }

  function updateTitleLine(extra, id, plan) {
    const line = extra.querySelector(".po-title-line");
    const title = (plan.edit.title ?? ctx.getTitle()).trim();
    const len = titleLength(title);
    const limit = titleLimit(id);
    if (limit == null) {
      line.className = "po-title-line";
      line.textContent = NO_TITLE_FIELD.has(id) ? (plan.title ? "标题并入正文" : "仅发送正文") : `标题 ${len} 字 · 不限`;
      return;
    }
    const over = len > limit;
    line.className = "po-title-line" + (plan.titleCut ? " is-over" : "");
    line.textContent = "";
    const count = el("span", "po-title-count", `${plan.usingShortTitle ? "短标题" : "标题"} ${titleLength(plan.title)} / ${limit}`);
    count.title = `上限 ${limit} 字（${titleLimitSource(id)}）`;
    line.appendChild(count);

    const wrap = extra.querySelector(".po-short");
    if (!wrap) return;
    const input = wrap.querySelector("input");
    if (document.activeElement !== input) input.value = loadTitleOverrides(ctx.getDocId())[id] || "";
    const short = input.value.trim();
    wrap.classList.toggle("hidden", !over || plan.edit.title != null);
    if (over && plan.edit.title == null) {
      const name = names[id] || "这个平台";
      line.appendChild(
        el(
          "span",
          "po-title-hint",
          short ? `推到${name}用下面的短标题` : `超出 ${len - limit} 字，不填短标题会截成前 ${limit} 字`
        )
      );
      input.placeholder = `${name}短标题（${limit} 字以内，不填就沿用主标题）`;
      const shortLen = titleLength(short);
      const counter = wrap.querySelector(".po-short-count");
      counter.textContent = `${shortLen} / ${limit}`;
      counter.classList.toggle("is-over", shortLen > limit);
    }
  }

  function buildLinkNotice(id) {
    const row = el("div", "po-linkmode is-note");
    row.hidden = true;
    row.appendChild(el("span", "po-label", id === "wechat" ? "公众号外链" : "头条号外链"));
    row.appendChild(el("span", "po-link-note", ""));
    if (id === "wechat") {
      const preview = el("button", "link-btn po-preview-btn", "预览");
      preview.type = "button";
      preview.title = "按公众号的排版预览这一篇";
      preview.addEventListener("click", (e) => {
        e.stopPropagation();
        openWechatPreview();
      });
      row.appendChild(preview);
    }
    return row;
  }

  async function refreshScan(extra, id, plan) {
    const box = extra.querySelector(".po-drain");
    if (!box) return;
    const seq = (scans.get(box) || 0) + 1;
    scans.set(box, seq);
    let info;
    try {
      info = scan[id](plan) || { text: "" };
    } catch (e) {
      return;
    }
    const mod = await loadDrainage();
    if (seq !== scans.get(box) || !box.isConnected) return;

    const hits = mod && typeof mod.scanDrainage === "function" ? mod.scanDrainage(info.text || "") || [] : [];
    const label = (mod && mod.DRAINAGE_LABEL) || {};
    const idHits = hits.filter((h) => ID_KINDS.has(h.kind));
    const urlCount =
      typeof info.links === "number" ? info.links : hits.filter((h) => h.kind === "url" || h.kind === "domain").length;

    // P1-3 / P1-15：公众号 / 头条号的外链已经有一行专门说明，这里不再重复；
    // 0 计数不摆出来，有命中才展开
    const showUrl = !(isArticle && EXTERNAL_LINK_PLATFORMS.includes(id));
    const urlShown = showUrl ? urlCount : 0;
    const totalHits = urlShown + idHits.length;
    if (!totalHits) {
      box.hidden = true;
      box.textContent = "";
      return;
    }
    box.hidden = false;
    box.classList.toggle("has-hits", !!(urlShown || idHits.length));
    box.textContent = "";
    const parts = [];
    if (urlShown) parts.push(`外链 ${urlShown} 个`);
    if (idHits.length) parts.push(`疑似微信号/二维码字样 ${idHits.length} 处`);
    const summary = el("div", "po-drain-sum", `导流自查：${parts.join(" · ")}`);
    box.appendChild(summary);
    if (hits.length) {
      const details = el("details", "po-drain-hits");
      const sum = el("summary", "", "查看命中的词");
      const ul = el("ul");
      hits.slice(0, 20).forEach((h) => ul.appendChild(el("li", "", `${label[h.kind] || h.kind}：${h.match}`)));
      details.append(sum, ul);
      box.appendChild(details);
    }
  }

  function openWechatPreview() {
    if (!isArticle) return;
    const article = ctx.getArticle();
    const [plan] = plans(["wechat"], wrapCfg);
    const mode = "footnote";
    const built = pipe.buildSegments(plan.finalBody, article.images, article.theme, { linkMode: mode, internalHosts: PLATFORM_LINK_HOSTS.wechat });
    const theme = themeStyles(article.theme);
    const label = (WECHAT_LINK_MODES.find((m) => m.id === mode) || {}).label || "保留";
    showPreviewModal({
      title: plan.finalTitle,
      note: `外链：${label}。其他平台照常保留可点的链接。`,
      html: pipe.previewHtml(built.segments, article.theme),
      bodyStyle: theme.body
    });
  }

  return { sync, plans, delivery };
}

/* ------------------------------------------------------------------ */
/* 预览弹窗（UI-17 / P1-14：走 openModal，和全站弹窗同一套遮罩 / Esc / 焦点） */
/* ------------------------------------------------------------------ */

function showPreviewModal({ title, note, html, bodyStyle }) {
  const body = el("div", "po-preview-scroll");
  const article = el("div", "po-preview-article");
  if (bodyStyle) article.setAttribute("style", bodyStyle);
  if (title) article.appendChild(el("h1", "po-preview-title", title));
  const content = el("div");
  content.innerHTML = html;
  article.appendChild(content);
  body.appendChild(article);

  openModal({
    title: "公众号版预览",
    text: note,
    body,
    size: "l",
    className: "po-preview",
    maskClassName: "po-preview-mask",
    buttons: [{ id: "close", label: "关闭", focus: true }]
  }).catch(() => {});
}

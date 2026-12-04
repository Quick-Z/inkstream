/**
 * 墨川 — 推送结果页（长文 editor.html 与图文 photo.html 共用）
 *
 * renderJob 每次刷新时调用 renderPushResult(job, opts)：
 *   1. 平台行：显示点击回执（只点了「保存为草稿」/ 未点击任何按钮（平台自动存草稿））；
 *   2. 成功的平台：「还要你手动做的事」清单（U8：有平台失败时也照样列出）；
 *      全部成功时才有一生一次的作者小字（受隐藏开关控制）；
 *   3. 有失败：没登录的单独一组（去登录 / 登录后重试，不引导提 Issue，U4）；
 *      其余失败：复制诊断（先预览）/ 去 GitHub 反馈（提示 Issue 公开）/ 已知问题，
 *      外加「你用的版本发布于 N 天前」——失败分支不出现任何关注引导。
 *
 * 诊断信息不联网、不自动上传：只在用户点「复制」或「去 GitHub 填写」时才离开这个页面。
 */

import { receiptText, platformName, isUserStopped, isEditorFilled } from "../shared/job.js";
import { cachedLoginStatus, loginUrlForPush, loginNameForPush } from "../shared/account-probe.js";
import { trapTab, CLOSE_ICON_SVG } from "./push-dialog.js";

const REPO = "https://github.com/Quick-Z/inkstream";
const RELEASES_URL = `${REPO}/releases`;
const ISSUE_URL = `${REPO}/issues/new`;
const STATUS_URL = `${REPO}/blob/main/STATUS.md`;

const FIRST_SUCCESS_KEY = "inkstream:first-success-shown";
const HIDE_AUTHOR_KEY = "inkstream:hide-author";

/* ------------------------------------------------------------------ */
/* 小工具                                                              */
/* ------------------------------------------------------------------ */

function h(tag, attrs = {}, children = []) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "text") el.textContent = v;
    else if (k === "html") el.innerHTML = v;
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  (Array.isArray(children) ? children : [children]).forEach((c) => {
    if (c == null || c === false) return;
    el.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
  });
  return el;
}

function readLS(key) {
  try {
    return localStorage.getItem(key);
  } catch (e) {
    return null;
  }
}

function writeLS(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch (e) {
    /* ignore */
  }
}

function authorHidden() {
  return readLS(HIDE_AUTHOR_KEY) === "1";
}

function extVersion() {
  try {
    return (chrome && chrome.runtime && chrome.runtime.getManifest && chrome.runtime.getManifest().version) || "";
  } catch (e) {
    return "";
  }
}

function pad(n) {
  return String(n).padStart(2, "0");
}

function fmtTime(ts) {
  const d = new Date(ts || Date.now());
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * 诊断脱敏：适配器错误里「第 n 段「正文前 12 字」」是用户正文，替换成 [正文已隐去]；
 * 图片文件名也一并隐去。界面上照常显示原文，只有复制 / 反馈时用这份。
 */
export function redactText(text) {
  return (
    String(text || "")
      .replace(/(第\s*\d+\s*段)「[^」]*」/g, "$1「[正文已隐去]」")
      // S11：文件名可能带空格（macOS 截图默认名），整段隐去到行尾，别只隐去第一个词
      .replace(/(图片上传超时[：:]\s*)(?!只传上去)[^\n]*/g, "$1[文件名已隐去]")
      .replace(/(图片没能插进正文[：:]\s*)[^\n]*/g, "$1[文件名已隐去]")
      .replace(/（[^（）]*\.(png|jpe?g|gif|webp|bmp|heic)[^（）]*没传上去）/gi, "（[文件名已隐去] 没传上去）")
      // 平台弹窗原文可能带账号名、标题或正文片段：只留分类
      .replace(/保存时出现提示[：:][^\n]*/g, "保存时出现提示（已隐去原文）")
      .replace(/(没有点保存[：:]\s*)([^\n]*)/g, (m, head, rest) => head + safeWarning(rest))
  );
}

/**
 * 平台提示（p.warning）：墨川自己写的那几句原样保留，其余都是从平台弹窗里读来的原文，只留分类。
 */
function safeWarning(text) {
  const t = String(text || "").trim();
  if (!t) return t;
  if (/^(没有?找到[^\n]{0,24}|按钮没有可见文案[^\n]*|按钮文案“[^”]{0,24}”(不在保存类白名单里|含发布类字样)[^\n]{0,12}|已停止[^\n]{0,40}|保存时出现提示（已隐去原文）)$/.test(t)) {
    return t;
  }
  return "平台弹出了提示（已隐去原文）";
}

/* ------------------------------------------------------------------ */
/* CHANGELOG：当前版本发布于 N 天前                                     */
/* ------------------------------------------------------------------ */

let releaseInfoPromise = null;

/** 读打包进扩展的 CHANGELOG.md，找当前版本那一行的日期；读不到返回 null（不联网） */
export function currentReleaseInfo() {
  if (releaseInfoPromise) return releaseInfoPromise;
  releaseInfoPromise = (async () => {
    const version = extVersion();
    if (!version || typeof chrome === "undefined" || !chrome.runtime || !chrome.runtime.getURL) return null;
    const res = await fetch(chrome.runtime.getURL("CHANGELOG.md"), { cache: "no-store" });
    if (!res.ok) return null;
    const text = await res.text();
    const esc = version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const m = text.match(new RegExp(`^##\\s+v?${esc}\\s*·\\s*(\\d{4})-(\\d{2})-(\\d{2})`, "m"));
    if (!m) return null;
    const released = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const days = Math.round((today - released) / 86400000);
    if (!Number.isFinite(days) || days < 0) return null;
    return { version, date: `${m[1]}-${m[2]}-${m[3]}`, days };
  })().catch(() => null);
  return releaseInfoPromise;
}

/* ------------------------------------------------------------------ */
/* 1. 平台行里的点击回执                                                */
/* ------------------------------------------------------------------ */

function renderReceipts(listEl, job) {
  if (!listEl) return;
  const byId = new Map((job.platforms || []).map((p) => [p.id, p]));
  listEl.querySelectorAll(".platform-item[data-id]").forEach((li) => {
    const p = byId.get(li.dataset.id);
    const text = p && (p.status === "done" || p.status === "error") ? receiptText(p) : "";
    let el = li.querySelector(".platform-receipt");
    if (!text) {
      if (el) el.remove();
      renderPlatformNote(li, p);
      return;
    }
    if (!el) {
      el = h("div", { class: "platform-receipt" });
      (li.querySelector(".platform-info") || li).appendChild(el);
    }
    el.textContent = text;
    // S1：回执是页面里的适配器自己报的，以平台草稿箱为准
    el.title = `${text}（由页面脚本 ${p.adapterVersion ? `v${p.adapterVersion} ` : ""}自报，以平台草稿箱为准）`;
    el.classList.toggle("is-auto", !(p.clicked && p.clicked.length));
    renderPlatformNote(li, p);
  });
}

/**
 * U3：成功平台的附加说明（截掉的字、没放进去的图、平台提示）以前只在悬停 title 里，
 * 现在直接写在回执下面；停在最终提交前的平台（Instagram / Facebook / 博客园）多一句「别关标签页」。
 */
const NOTE_WORTHY_RE = /没放|截掉|截成|没传上去|没匹配到|超\s*\d|超过|失败|请确认|停在|旧版|中断/;

function renderPlatformNote(li, p) {
  let note = li.querySelector(".platform-note");
  const lines = [];
  if (p && p.status === "done") {
    if (p.waiting) {
      // 先说我这一项填了什么，再说你要做什么；停在编辑页的那条不用催「别关」两次
      if (p.message) lines.push(String(p.message));
      lines.push(
        p.id === "cnblogs"
          ? "内容只在这个标签页里，别关它；确认后自己点「存为草稿」或「发布」"
          : "内容只在那个标签页里，别关它；确认后在平台上手动点分享 / 发布"
      );
    }
    // 只把「有事要你知道」的说明摆出来（截掉、没放、没传上去、停在最终提交前…），普通的「已填入 n 段」留在悬停里
    if (!p.waiting && p.message && NOTE_WORTHY_RE.test(String(p.message))) lines.push(String(p.message));
    if (p.warning && !String(p.message || "").includes(p.warning)) lines.push(`平台提示：${p.warning}`);
  }
  // UI-77：失败原文放到名字下面，状态列只留「失败」两个字
  if (p && p.status === "error" && !isUserStopped(p)) {
    lines.push(String(p.message || p.label || "写入失败"));
    if (p.carried) lines.push("上一次的结果，这次没有重推");
  }
  if (!lines.length) {
    if (note) note.remove();
    return;
  }
  if (!note) {
    note = h("div", { class: "platform-note" });
    (li.querySelector(".platform-info") || li).appendChild(note);
  }
  note.classList.toggle("is-waiting", !!p.waiting && !isEditorFilled(p));
  note.classList.toggle("is-error", p.status === "error" && !isUserStopped(p));
  note.textContent = lines.join("；");
}

/**
 * 推送平台的显示状态（U3）：文案用后台算好的 p.label。
 * 停在编辑页（博客园）算填好了，用绿色，和「已填入草稿」同一档；
 * 只有停在最终发布按钮前（Instagram / Facebook）才用黄色，那是真没写完。
 */
export function platformStatusView(p) {
  if (!p) return { cls: "idle", text: "" };
  if (p.status === "running") {
    const secs = Math.max(0, Math.round((Date.now() - (p.startedAt || Date.now())) / 1000));
    return { cls: "running", text: `${p.label || "处理中"} · ${secs}s` };
  }
  if (p.status === "done") {
    if (p.waiting) {
      const atEditor = isEditorFilled(p);
      // 状态列只有 44% 宽：编辑页那条固定写 5 个字（「已填好，停在编辑页」会折成两行，很难看），
      // 措辞要说清「内容已经填进去了」，不能只是「在编辑页」，否则看着像只把页面打开了；
      // 旧脚本带回来的长 label 也在这里统一收短
      const text = atEditor ? "已填好内容" : p.label && p.label !== "已填入草稿" ? p.label : "已填好待分享";
      return {
        cls: atEditor ? "done" : "waiting",
        text,
        detail:
          (p.message ? p.message + "\n" : "") +
          (atEditor
            ? "停在编辑页：内容只在那个标签页里，别关它；确认后自己点「存为草稿」或「发布」"
            : "停在发布前一步：这个平台没有草稿箱，别关那个标签页")
      };
    }
    return { cls: "done", text: p.label || "已填入草稿", detail: p.message || "" };
  }
  if (p.status === "error") {
    if (isUserStopped(p)) return { cls: "cancelled", text: "已停止", detail: p.message || "" };
    // UI-77：状态列只放短标签，错误原文由 renderPlatformNote 放到名字下方
    return { cls: "error", text: "失败", detail: p.message || p.label || "" };
  }
  if (p.status === "queued") return { cls: "idle", text: p.label || "排队中" };
  return { cls: "idle", text: p.label || "" };
}

/* ------------------------------------------------------------------ */
/* 2. 全部成功：还要你手动做的事                                         */
/* ------------------------------------------------------------------ */

function todoFor(p) {
  switch (p.id) {
    case "wechat":
      return ["设置封面", "原创声明", "检查摘要", "含 AI 生成内容时勾选内容声明", "需要时加入合集"];
    case "wechat_photo":
      return ["检查图片顺序和描述", "原创声明", "需要时勾选 AI 声明"];
    case "xhs":
    case "xhs_article":
      return ["检查封面", "添加或检查话题", "需要时勾选 AI 声明", "设置可见范围"];
    case "cnblogs":
      return ["确认内容后手动点「存为草稿」或「发布」", "选择分类和标签", "设置封面和摘要"];
    case "juejin":
    case "segmentfault":
    case "csdn":
    case "cto51":
      return ["选择分类和标签", "设置封面和摘要"];
    case "zhihu":
      return ["添加话题", "设置封面"];
    case "toutiao":
      return ["设置封面（单图或三图）", "勾选声明"];
    case "smzdm":
      return ["选择分类", "需要时关联商品"];
    case "x":
    case "facebook":
      return ["检查图片和文字"];
    case "instagram":
      return ["停在分享前，确认后手动点分享"];
    default:
      return ["检查封面和标签"];
  }
}

/** 结果区的一段：可折叠（U8：失败和待办两段各自能收起来） */
function resultBlock(cls, title) {
  const wrap = h("details", { class: `push-result-block ${cls}`, open: true });
  wrap.appendChild(h("summary", { class: "push-result-title", text: title }));
  return wrap;
}

function renderChecklist(box, job, platforms, { allOk = true } = {}) {
  const wrap = resultBlock("is-ok", allOk ? "还要你手动做的事" : `已推成功的 ${platforms.length} 个，还要你手动做的事`);
  const ul = h("ul", { class: "push-todo" });
  platforms.forEach((p) => {
    const items = todoFor(p);
    ul.appendChild(
      h("li", {}, [
        h("span", { class: "push-todo-plat", text: platformName(p.id) }),
        h("span", { class: "push-todo-items", text: items.join(" · ") })
      ])
    );
  });
  wrap.appendChild(ul);
  wrap.appendChild(
    h("p", {
      class: "push-result-note",
      text: "墨川只把内容填进平台编辑器、存成草稿，最后的「发布 / 分享」永远由你自己在平台上按。"
    })
  );

  // 一生一次的作者小字：只在第一次全部成功的那一轮显示（同一轮任务重绘时保持），受「隐藏作者信息」控制
  const shown = readLS(FIRST_SUCCESS_KEY);
  if (allOk && !authorHidden() && (!shown || shown === `job:${job.id}`)) {
    if (!shown) writeLS(FIRST_SUCCESS_KEY, `job:${job.id}`);
    const thanks = h("p", { class: "push-thanks" }, [
      h("a", {
        href: "settings.html#about",
        target: "_blank",
        rel: "noopener",
        text: "觉得省事，可以看看作者的账号 →"
      }),
      h("button", {
        class: "push-thanks-close",
        type: "button",
        title: "不再显示",
        "aria-label": "不再显示",
        html: CLOSE_ICON_SVG,
        onclick: () => {
          writeLS(FIRST_SUCCESS_KEY, "dismissed");
          thanks.remove();
        }
      })
    ]);
    wrap.appendChild(thanks);
  }
  box.appendChild(wrap);
}

/* ------------------------------------------------------------------ */
/* 3. 有失败：诊断 / 反馈 / 已知问题                                     */
/* ------------------------------------------------------------------ */

function buildDiagnostics(job, failed, page) {
  const lines = [
    "墨川推送诊断",
    `扩展版本：${extVersion() || "未知"}`,
    `时间：${fmtTime(job.finishedAt || Date.now())}`,
    `浏览器：${navigator.userAgent}`,
    `入口：${page === "photo" ? "图文" : "长文"}`,
    ""
  ];
  failed.forEach((p) => {
    lines.push(`[${platformName(p.id)}] ${p.id}`);
    lines.push(`适配器版本：${p.adapterVersion ? "v" + p.adapterVersion : "未知（页面脚本可能是旧版）"}`);
    lines.push(`错误：${redactText(p.message || "写入失败")}`);
    if (Array.isArray(p.clicked)) {
      lines.push(`点过的按钮：${p.clicked.length ? p.clicked.map((t) => `「${t}」`).join("") : "无"}`);
    }
    if (p.warning) lines.push(`平台提示：${safeWarning(redactText(p.warning))}`);
    if (p.seconds) lines.push(`耗时：${p.seconds}s`);
    lines.push("");
  });
  return lines.join("\n").trim();
}

function issueUrl(job, failed, page, diag) {
  const names = failed.map((p) => platformName(p.id)).join("、");
  const title = `[推送失败] ${names} · v${extVersion() || "?"}`;
  const body = [
    "<!-- Issue 是公开的，提交前请确认下面没有你不想公开的内容 -->",
    "",
    "**发生了什么**",
    "（可以简单描述一下：推的是什么类型的稿子、卡在哪一步）",
    "",
    "**诊断信息**（墨川自动生成，已尽量隐去正文片段和文件名，提交前请再检查一遍）",
    "```",
    diag,
    "```"
  ].join("\n");
  return `${ISSUE_URL}?title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`;
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (e) {
    const ta = h("textarea", { style: "position:fixed;left:-9999px;top:0" });
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch (err) {
      ok = false;
    }
    ta.remove();
    return ok;
  }
}

/** 预览弹窗：先给用户看清楚要复制 / 要预填的到底是什么。挂在 body 下（.card 有 backdrop-filter） */
function openDiagPreview({ mode, text, url }) {
  document.querySelectorAll(".push-diag-mask").forEach((n) => n.remove());
  const isIssue = mode === "issue";
  // U11：关掉后焦点还给打开它的按钮；Tab 不跑出预览
  const lastFocus = document.activeElement;
  const close = () => {
    mask.remove();
    document.removeEventListener("keydown", onKey, true);
    if (lastFocus && lastFocus.isConnected && typeof lastFocus.focus === "function") lastFocus.focus();
  };
  const onKey = (e) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      close();
      return;
    }
    if (e.key === "Tab" && trapTab(e, mask.querySelector(".push-diag"))) e.stopPropagation();
  };

  const area = h("textarea", { class: "push-diag-text", readonly: true, spellcheck: "false" });
  area.value = text;

  const primary = h("button", {
    class: "btn primary",
    type: "button",
    text: isIssue ? "去 GitHub 填写" : "复制",
    onclick: async () => {
      if (isIssue) {
        window.open(url, "_blank", "noopener");
        close();
        return;
      }
      const ok = await copyText(text);
      primary.textContent = ok ? "已复制" : "复制失败，请手动全选复制";
      if (ok) setTimeout(close, 900);
    }
  });

  const mask = h("div", { class: "modal-mask push-diag-mask" }, [
    h("div", { class: "modal push-diag", role: "dialog", "aria-modal": "true" }, [
      h("div", { class: "modal-head" }, [
        h("div", {}, [
          h("h2", { text: isIssue ? "去 GitHub 反馈" : "复制诊断信息" }),
          h("p", {
            text: isIssue
              ? "GitHub Issue 是公开的，任何人都能看到。下面是将要预填的内容，已尽量隐去正文片段、文件名和平台弹窗原文，请检查后再提交；到 GitHub 页面后还能再改。"
              : "下面就是要复制的全部内容：版本、平台、错误信息、浏览器和时间。已尽量隐去正文片段、文件名和平台弹窗原文，请检查后再发给别人。"
          })
        ]),
        h("button", { class: "icon-btn", type: "button", "aria-label": "关闭", html: CLOSE_ICON_SVG, onclick: close })
      ]),
      h("div", { class: "modal-body push-diag-body" }, [area]),
      h("div", { class: "modal-foot" }, [
        h("div", { class: "push-summary", text: isIssue ? "需要登录 GitHub 才能提交" : "" }),
        h("div", { class: "modal-actions" }, [
          h("button", { class: "btn", type: "button", text: "取消", onclick: close }),
          primary
        ])
      ])
    ])
  ]);
  mask.addEventListener("mousedown", (e) => {
    if (e.target === mask) close();
  });
  document.addEventListener("keydown", onKey, true);
  document.body.appendChild(mask);
  area.focus();
  area.setSelectionRange(0, 0);
}

/* U4：没登录导致的失败单独一组，给「去登录」和「登录后重试」，不引导去 GitHub 提 Issue */
const LOGIN_ERROR_RE = /没登录|未登录|还没有?登录|请先.{0,12}登录|确认.{0,16}已经?登录|登录(已)?(过期|失效)|重新登录|token|未授权/i;

export function isLoginFailure(p) {
  if (!p || p.status !== "error" || isUserStopped(p)) return false;
  // 适配器自己认出来的（被踢到登录页 / 卡在安全验证）优先，
  // 它比「猜 message」和 cookie 探测都准：探测会把游客 Cookie 当成已登录
  if (p.loginRequired) return true;
  if (LOGIN_ERROR_RE.test(String(p.message || ""))) return true;
  return cachedLoginStatus(p.id) === "out";
}

function renderLoginFailure(box, failed, onRetry) {
  const names = failed.map((p) => platformName(p.id)).join("、");
  // 适配器明确说了「还没登录」时才敢断言；只靠 cookie 探测判出来的仍写「没检测到登录」
  const certain = failed.some((p) => p.loginRequired);
  const wrap = resultBlock("is-error is-login", `${names} ${certain ? "需要先登录" : "没检测到登录"}`);
  wrap.appendChild(
    h("p", {
      class: "push-result-note",
      text: "这多半不是墨川的问题：在这个浏览器里登录这几个平台后，回到这里重试即可，不用反馈。"
    })
  );
  const actions = h("div", { class: "push-result-actions" });
  failed.forEach((p) => {
    const url = loginUrlForPush(p.id);
    if (!url) return;
    actions.appendChild(
      h("a", { class: "btn tiny", href: url, target: "_blank", rel: "noopener", text: `去登录${loginNameForPush(p.id)}` })
    );
  });
  if (typeof onRetry === "function") {
    actions.appendChild(
      h("button", {
        class: "btn tiny primary",
        type: "button",
        text: failed.length > 1 ? `登录后重试这 ${failed.length} 个` : "登录后重试",
        onclick: () => onRetry(failed.map((p) => p.id))
      })
    );
  }
  wrap.appendChild(actions);
  box.appendChild(wrap);
}

function renderFailure(box, job, failed, page) {
  const wrap = resultBlock("is-error", `${failed.map((p) => platformName(p.id)).join("、")} 没推成功`);
  const interrupted = failed.filter((p) => p.interrupted);
  if (interrupted.length) {
    wrap.appendChild(
      h("p", {
        class: "push-result-note is-warn",
        text: `${interrupted.map((p) => platformName(p.id)).join("、")} 推到一半中断了，可能已经写进去一部分：重试前先去草稿箱看一眼，免得重复。`
      })
    );
  }
  wrap.appendChild(
    h("p", {
      class: "push-result-note",
      text: "可以先复制一份诊断信息（会先给你看内容），或者去 GitHub 看看是不是已知问题。"
    })
  );

  const diag = () => buildDiagnostics(job, failed, page);
  const actions = h("div", { class: "push-result-actions" }, [
    h("button", {
      class: "btn tiny",
      type: "button",
      text: "复制诊断",
      onclick: () => openDiagPreview({ mode: "copy", text: diag() })
    }),
    h("button", {
      class: "btn tiny",
      type: "button",
      text: "去 GitHub 反馈",
      onclick: () => {
        const text = diag();
        openDiagPreview({ mode: "issue", text, url: issueUrl(job, failed, page, text) });
      }
    }),
    h("a", { class: "btn tiny", href: STATUS_URL, target: "_blank", rel: "noopener", text: "已知问题" })
  ]);
  wrap.appendChild(actions);

  const age = h("p", { class: "push-result-age", hidden: true });
  wrap.appendChild(age);
  // 日期来自打包进扩展的 CHANGELOG.md，不联网；读不到（或今天刚发布）就不显示
  currentReleaseInfo().then((info) => {
    if (!info || !info.days || !age.isConnected) return;
    age.append(
      `你用的版本发布于 ${info.days} 天前，这个问题可能已经修复 → `,
      h("a", { href: RELEASES_URL, target: "_blank", rel: "noopener", text: "Releases" })
    );
    age.hidden = false;
  });

  box.appendChild(wrap);
}

/* ------------------------------------------------------------------ */
/* 对外                                                                */
/* ------------------------------------------------------------------ */

let lastKey = "";

/**
 * @param {object} job  后台的推送任务
 * @param {{list: HTMLElement, box?: HTMLElement|null, platformIds?: string[], page?: "editor"|"photo"}} opts
 *   list：平台列表 <ul>；box：结果区容器（缺省时在 list 后面补一个）；
 *   platformIds：本页面有的平台（另一页面发起的任务不在这里出清单）
 */
export function renderPushResult(job, { list, box, platformIds, page = "editor", onRetry = null } = {}) {
  if (!job || !list) return;
  renderReceipts(list, job);

  let el = box || document.getElementById("push-result");
  if (!el) {
    el = h("div", { id: "push-result", class: "push-result", hidden: true });
    list.after(el);
  }

  const mine = (job.platforms || []).filter((p) => !platformIds || platformIds.includes(p.id));
  if (job.status === "running" || !mine.length) {
    el.hidden = true;
    el.textContent = "";
    lastKey = "";
    return;
  }

  // 结果不变就不重画（renderJob 会被反复调用，别让按钮闪、别重复 fetch）
  const key = JSON.stringify([job.id, job.status, mine.map((p) => [p.id, p.status, p.message, p.clicked])]);
  if (key === lastKey && el.childNodes.length) {
    el.hidden = false;
    return;
  }
  lastKey = key;
  el.textContent = "";

  // 用户自己点了停止的不算失败，不给诊断
  const failed = mine.filter((p) => p.status === "error" && !isUserStopped(p));
  const done = mine.filter((p) => p.status === "done");
  const loginFailed = failed.filter(isLoginFailure);
  const otherFailed = failed.filter((p) => !loginFailed.includes(p));
  if (!failed.length && !done.length) {
    el.hidden = true;
    return;
  }
  // U8：上面是没推成功的（没登录的单独一组），下面始终列出已成功平台的待办
  if (loginFailed.length) renderLoginFailure(el, loginFailed, onRetry);
  if (otherFailed.length) renderFailure(el, job, otherFailed, page);
  if (done.length) {
    const allOk = !failed.length && job.status === "done" && done.length === mine.length;
    renderChecklist(el, job, done, { allOk });
  }
  el.hidden = false;
}

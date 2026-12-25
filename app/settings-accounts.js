/** 墨川 — 设置页「平台账号」
 *
 * 账号检测只由用户点「检测账号 / 重新检测」触发：打开页面、切回窗口、Cookie 变化都不自动跑，
 * 避免设置页一打开就读取各平台 Cookie、请求平台页面。
 */

import { ACCOUNT_PLATFORMS, ACCOUNT_USE_HINTS, PUSH_USES } from "../shared/accounts.js";
import { formatWhen } from "../shared/text.js";
import { platformIcon } from "../shared/brand-icons.js";
import { hasIdentity, resolveAccountNameOnce } from "../shared/account-identities.js";
import { probeAccount } from "../shared/account-probe.js";
import { icon } from "./icons.js";

const listEl = document.getElementById("account-list");
const summaryEl = document.getElementById("accounts-summary-text");
const timeEl = document.getElementById("accounts-summary-time");
const refreshBtn = document.getElementById("btn-check-accounts");

const state = {
  results: new Map(),
  identities: new Map(),   // 平台 id -> 登录账号名
  checking: false,         // 全量检测中
  checkingIds: new Set(),  // 正在单独重测的平台 id
  lastCheckedAt: 0,
  error: ""
};

/* ------------------------------------------------------------------ */
/* 账号名缓存                                                          */
/* ------------------------------------------------------------------ */

const NAMES_KEY = "inkstream:account-names:v1";
const NAMES_TTL = 6 * 60 * 60 * 1000;     // 读到名字：6 小时
const NAMES_MISS_TTL = 15 * 60 * 1000;    // 没读到：15 分钟后再试

function readNameCache() {
  try {
    const raw = localStorage.getItem(NAMES_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch (e) {
    return {};
  }
}

function writeNameCache(cache) {
  try {
    localStorage.setItem(NAMES_KEY, JSON.stringify(cache));
  } catch (e) {
    /* 存不下就算了，下次重新问一遍 */
  }
}

function cacheFresh(entry) {
  if (!entry || !entry.at) return false;
  // S2：未来的时间戳（时钟回拨或被人改过）不能让缓存「永远新鲜」
  if (entry.at > Date.now() + 60000) return false;
  return Date.now() - entry.at < (entry.name ? NAMES_TTL : NAMES_MISS_TTL);
}

/* ------------------------------------------------------------------ */
/* 检测结果的本地缓存                                                  */
/*                                                                     */
/* 结果只放内存的话，刷新设置页就全变回「未检测」，明明刚测过。           */
/* 这里把「哪个平台登录了」和检测时间存下来，打开页面时先照上次的样子显示； */
/* 超过一周的快照不再认（登录态可能早过期了），回到「未检测」。           */
/* ------------------------------------------------------------------ */

const STATUS_KEY = "inkstream:account-status:v1";
const STATUS_TTL = 7 * 24 * 60 * 60 * 1000;   // 一周
const PERSISTED_STATUSES = new Set(["in", "out", "unknown"]);

function readStatusCache() {
  try {
    const raw = localStorage.getItem(STATUS_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    if (!parsed || typeof parsed !== "object") return null;
    const at = Number(parsed.at) || 0;
    // S2：未来的时间戳不认；太旧的快照也不认，不能让「已登录」一直挂着
    if (!at || at > Date.now() + 60000 || Date.now() - at > STATUS_TTL) return null;
    const results = parsed.results && typeof parsed.results === "object" ? parsed.results : {};
    return { at, results };
  } catch (e) {
    return null;
  }
}

/** 把上次检测的结果灌进 state（刷新不丢），只留能确定的状态 */
function hydrateStatuses() {
  const cache = readStatusCache();
  if (!cache) return;
  ACCOUNT_PLATFORMS.forEach((p) => {
    const result = cache.results[p.id];
    if (!result || !PERSISTED_STATUSES.has(result.status)) return;
    state.results.set(p.id, {
      status: result.status,
      matched: typeof result.matched === "string" ? result.matched : ""
    });
  });
  state.lastCheckedAt = cache.at;
}

/** 把当前结果写回本地；一次都没测过就把键删掉 */
function writeStatusCache() {
  const results = {};
  state.results.forEach((result, id) => {
    if (!result || !PERSISTED_STATUSES.has(result.status)) return;
    results[id] = { status: result.status, matched: result.matched || "" };
  });
  try {
    if (!state.lastCheckedAt || !Object.keys(results).length) localStorage.removeItem(STATUS_KEY);
    else localStorage.setItem(STATUS_KEY, JSON.stringify({ at: state.lastCheckedAt, results }));
  } catch (e) {
    /* 存不下就只在这次打开期间有效 */
  }
}

/** 把缓存里的名字灌进 state（渲染时先用旧值，不闪） */
function hydrateIdentities() {
  const cache = readNameCache();
  ACCOUNT_PLATFORMS.forEach((p) => {
    const entry = cache[p.id];
    // 先显示旧名字免得闪；但时间戳在未来的条目不认（S2）
    if (entry && entry.name && typeof entry.name === "string" && !(entry.at > Date.now() + 60000)) {
      state.identities.set(p.id, entry.name.slice(0, 60));
    }
  });
}

/** 已登录且有解析器的平台，逐个问「登的是哪个号」 */
async function loadIdentities({ force = false, only = null, alive = () => true } = {}) {
  const cache = readNameCache();
  const targets = ACCOUNT_PLATFORMS.filter(
    (p) =>
      (!only || only.has(p.id)) &&
      (state.results.get(p.id) || {}).status === "in" &&
      hasIdentity(p.id) &&
      (force || !cacheFresh(cache[p.id]))
  );
  if (!targets.length) return;

  await Promise.all(
    targets.map(async (p) => {
      const name = state.results.get(p.id)?.name ?? await resolveAccountNameOnce(p.id);
      if (!alive()) return;
      cache[p.id] = { name, at: Date.now() };
      if (name) state.identities.set(p.id, name);
      else state.identities.delete(p.id);
      render();
    })
  );
  if (alive()) writeNameCache(cache);
}

/* ------------------------------------------------------------------ */
/* 读 Cookie：探测逻辑在 shared/account-probe.js，推送弹窗也用同一份（U4） */
/* ------------------------------------------------------------------ */

const probe = probeAccount;

// Cookie 回调可能一帧内就全回来了：让「检测中」至少停留一会儿，别让页面看起来像直接跳答案
const MIN_CHECK_MS = 700;
// 平台登录时 Cookie 可能先于「登录成功」写入：已登录的结果隔一会儿再确认一次
const CONFIRM_MS = 700;

// 每次「全量检测」+1：单平台重测记下当时的代数，跨代的结果直接丢掉，不覆盖新一轮
let gen = 0;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 探测一个平台（含「检测到登录再确认一次」），这一轮被作废时返回 null */
async function probeSettled(platform, alive) {
  const startedAt = Date.now();
  let result = await probe(platform);
  const wait = MIN_CHECK_MS - (Date.now() - startedAt);
  if (wait > 0) await sleep(wait);
  if (!alive()) return null;

  // 只复核「检测到登录」的平台：退出登录不会留下登录 Cookie，但登录中的平台可能提前写入
  // 已从同一次页面会话拿到身份，无需再次打开后台标签页。
  if (result.status === "in" && result.name === undefined) {
    await sleep(CONFIRM_MS);
    if (!alive()) return null;
    const again = await probe(platform);
    if (again.status !== "in") result = again;
  }
  return alive() ? result : null;
}

/** 把一轮探测结果写回 state（没登录就把上次读到的账号名清掉） */
function applyResult(platform, result) {
  state.results.set(platform.id, result);
  if (result.status !== "in") state.identities.delete(platform.id);
}

/** 全量检测：所有平台一起测 */
async function checkAll({ force = false } = {}) {
  if (state.checking) return;
  const run = ++gen;
  const alive = () => run === gen;
  state.checking = true;
  state.error = "";
  // 单卡检测还在跑的，这一轮会把它作废（gen +1），这里一并清掉忙碌标记
  state.checkingIds.clear();
  ACCOUNT_PLATFORMS.forEach((p) => state.results.set(p.id, { status: "checking", matched: "" }));
  syncRefreshBtn();
  render();

  try {
    const results = await Promise.all(ACCOUNT_PLATFORMS.map((p) => probeSettled(p, alive)));
    if (!alive()) return;

    ACCOUNT_PLATFORMS.forEach((p, i) => applyResult(p, results[i] || { status: "unknown", matched: "" }));
    state.lastCheckedAt = Date.now();
    if (ACCOUNT_PLATFORMS.every((p) => (state.results.get(p.id) || {}).status === "unknown")) {
      state.error = "这个环境读不到浏览器 Cookie，点击平台名字可以直接打开确认。";
    }
  } catch (e) {
    if (alive()) state.error = `检测失败：${(e && e.message) || e}`;
  } finally {
    if (alive()) {
      state.checking = false;
      syncRefreshBtn();
      writeStatusCache();
      render();
    }
  }

  // 登录态确认后再去认人，慢一点也没关系，读到一张刷新一张
  if (alive()) loadIdentities({ force, alive });
}

/** 单平台重测：只动这一张卡，其他平台的状态不受影响 */
async function checkOne(platform, { force = true } = {}) {
  if (state.checking || state.checkingIds.has(platform.id)) return;
  const run = gen;
  const alive = () => run === gen;
  const prev = state.results.get(platform.id) || { status: "idle", matched: "" };
  state.checkingIds.add(platform.id);
  state.error = "";
  state.results.set(platform.id, { status: "checking", matched: "" });
  render();

  try {
    const result = await probeSettled(platform, alive);
    if (!result || !alive()) return;
    applyResult(platform, result);
    state.lastCheckedAt = Date.now();
  } catch (e) {
    if (alive()) {
      // 单卡失败就退回上一次的结果，不把整页的汇总换成报错
      state.results.set(platform.id, prev);
    }
  } finally {
    if (alive()) {
      state.checkingIds.delete(platform.id);
      writeStatusCache();
      render();
    }
  }

  if (alive()) loadIdentities({ force, only: new Set([platform.id]), alive });
}

/* ------------------------------------------------------------------ */
/* 渲染                                                                */
/* ------------------------------------------------------------------ */

function platformLink(platform) {
  const link = document.createElement("a");
  link.href = platform.openUrl;
  link.target = "_blank";
  link.rel = "noreferrer";
  return link;
}

function pillText(status) {
  if (status === "in") return "已登录";
  if (status === "out") return "去登录";
  if (status === "checking") return "检测中";
  if (status === "unknown") return "无法确认";
  return "未检测";
}

function noteFor(platform, status) {
  if (status === "in") {
    // UI-49：用途标签不再写「发布」（墨川只推到草稿 / 停在发布前）
    return platform.uses.some((u) => PUSH_USES.includes(u)) ? "登录态正常，可以推送" : "登录态正常";
  }
  if (status === "out") return "没检测到登录";
  if (status === "checking") return "正在读取登录态…";
  if (status === "unknown") return "无法确认，点开看看";
  return "还没检测，点右侧检测";
}

/** 右上角那颗按钮的文字：没检测过叫「检测账号」，检测过叫「重新检测」 */
function syncRefreshBtn() {
  if (!refreshBtn) return;
  refreshBtn.disabled = state.checking;
  refreshBtn.textContent = state.checking ? "检测中…" : state.lastCheckedAt ? "重新检测" : "检测账号";
}

const RECHECK_ICON_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M20 12a8 8 0 1 1-2.34-5.66"/><path d="M20 4v4.5h-4.5"/></svg>';

function render() {
  if (!listEl) return;
  listEl.innerHTML = "";

  ACCOUNT_PLATFORMS.forEach((p) => {
    const result = state.results.get(p.id) || { status: "idle" };
    const status = result.status || "idle";

    const li = document.createElement("li");
    li.className = `account-card is-${status}`;
    li.dataset.id = p.id;

    /* 上排：图标 + 名字/用途 + 登录状态 */
    const head = document.createElement("div");
    head.className = "account-head";

    const avatar = platformLink(p);
    avatar.className = "account-avatar";
    avatar.title = `${p.label} · 点击打开`;
    const logo = platformIcon(p.id, 32);
    if (logo) {
      // 一律用平台自己的官方图标
      avatar.innerHTML = logo;
      avatar.classList.add("has-ico");
    } else {
      avatar.textContent = p.tone.text;
      avatar.style.setProperty("--avatar-bg", p.tone.bg);
      avatar.style.setProperty("--avatar-ink", p.tone.ink);
      if (p.tone.text.length > 1) avatar.classList.add("wide");
    }

    const main = document.createElement("div");
    main.className = "account-main";

    const title = document.createElement("div");
    title.className = "account-name";
    const nameLink = platformLink(p);
    nameLink.className = "account-name-link";
    nameLink.textContent = p.label;
    nameLink.title = `打开 ${p.label}`;
    title.appendChild(nameLink);

    const tags = document.createElement("div");
    tags.className = "account-tags";
    // 只在已有的推送账号卡片上说明用途，单篇采集不扩展登录检测范围。
    p.uses.forEach((use) => {
      const badge = document.createElement("span");
      badge.className = "account-tag";
      badge.textContent = use;
      let hint = use === "采集"
        ? "单篇采集默认保存可见正文、作者和来源，可勾选已获授权的图片和直连视频"
        : ACCOUNT_USE_HINTS[use];
      /* @dev-only */ hint = ACCOUNT_USE_HINTS[use]; /* @end-dev-only */
      if (hint) badge.title = hint;
      tags.appendChild(badge);
    });

    main.append(title, tags);

    const pill = status === "out" ? platformLink(p) : document.createElement("span");
    pill.className = `account-state is-${status}`;
    if (status === "checking") {
      const dot = document.createElement("span");
      dot.className = "spinner";
      pill.appendChild(dot);
    }
    pill.appendChild(document.createTextNode(pillText(status)));
    if (status === "out") {
      pill.title = `去登录（${p.label}）`;
      pill.setAttribute("aria-label", pill.title);
      pill.insertAdjacentHTML("beforeend", icon("external", 13));
    } else if (result.matched) {
      pill.title = `检测到登录 Cookie：${result.matched}`;
    }

    head.append(avatar, main, pill);

    /* 下排：登录的是哪个号 / 说明 + 打开入口 */
    const foot = document.createElement("div");
    foot.className = "account-foot";

    // checking 时也保留上一次读到的名字，重测不至于闪一下
    const account = status === "in" || status === "checking" ? state.identities.get(p.id) : "";
    const note = document.createElement("div");
    note.className = "account-note";
    if (account) {
      note.classList.add("is-account");
      note.title = `已登录账号：${account} · ${noteFor(p, status)}`;
      const label = document.createElement("span");
      label.className = "account-note-label";
      label.textContent = "账号";
      const value = document.createElement("span");
      value.className = "account-note-name";
      value.textContent = account;
      note.append(label, value);
      pill.title = `${pill.title ? pill.title + " · " : ""}账号：${account}`;
    } else {
      note.textContent = noteFor(p, status);
    }

    const open = platformLink(p);
    open.className = "account-open";
    open.title = `打开 ${p.label}`;
    open.setAttribute("aria-label", open.title);
    open.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M7 17 17 7"/><path d="M9 7h8v8"/></svg>`;

    // 单个平台重测：只重读这一张卡的登录态，不用等全部平台
    const recheck = document.createElement("button");
    recheck.type = "button";
    recheck.className = "account-recheck";
    recheck.disabled = status === "checking";
    recheck.title = status === "idle" ? `检测 ${p.label} 的登录态` : `重新检测 ${p.label}`;
    recheck.setAttribute("aria-label", recheck.title);
    recheck.innerHTML = RECHECK_ICON_SVG;
    recheck.addEventListener("click", () => checkOne(p, { force: true }));

    foot.append(note, recheck, open);

    li.append(head, foot);
    listEl.appendChild(li);
  });

  renderSummary();
}

function renderSummary() {
  if (!summaryEl) return;
  const total = ACCOUNT_PLATFORMS.length;
  const statuses = ACCOUNT_PLATFORMS.map((p) => (state.results.get(p.id) || {}).status || "idle");
  const inCount = statuses.filter((s) => s === "in").length;
  const outCount = statuses.filter((s) => s === "out").length;
  const unknown = statuses.filter((s) => s === "unknown").length;
  // 只检测了部分平台时，没点过的那些不能算「无法确认」
  const idle = statuses.filter((s) => s === "idle").length;
  const checked = total - idle;

  if (state.checking) {
    summaryEl.textContent = `正在检测 ${total} 个平台…`;
  } else if (state.checkingIds.size) {
    const names = ACCOUNT_PLATFORMS.filter((p) => state.checkingIds.has(p.id)).map((p) => p.label);
    summaryEl.textContent = `正在检测 ${names.join("、")}…`;
  } else if (state.error) {
    summaryEl.textContent = state.error;
  } else if (!checked) {
    summaryEl.textContent = "还没检测";
  } else {
    const bits = [`${inCount} / ${checked} 个平台已登录`];
    if (outCount) bits.push(`${outCount} 个没检测到登录`);
    if (unknown) bits.push(`${unknown} 个无法确认`);
    if (idle) bits.push(`还有 ${idle} 个没检测`);
    summaryEl.textContent = bits.join(" · ");
  }

  if (timeEl) {
    if (!state.lastCheckedAt) {
      timeEl.textContent = "";
    } else {
      // UI-51：时间统一写法（今天 13:35）
      timeEl.textContent = `${formatWhen(state.lastCheckedAt)} 检测`;
    }
  }
}

/* ------------------------------------------------------------------ */
/* 对外                                                                */
/* ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ */
/* 如实说明：读了什么、存在哪                                           */
/* ------------------------------------------------------------------ */

const PRIVACY_NOTE =
  "点击检测后，墨川只检查上面列出的推送平台。检测时会按名称读取指定的登录 Cookie，判断有没有登录。" +
  "观猹只检查站点本地存储中是否存在登录令牌，只返回检查结果。" +
  "部分平台的账号昵称可直接从 Cookie 读取，其他平台可能需要用已有的登录态访问平台自己的接口或页面。" +
  "个别平台会临时打开后台标签页，检测后关闭。昵称和登录状态只保存在本机，墨川不保存 Cookie 或令牌值，也不读取密码。";

// 旧版页面上的说法（「只判断有无、不读内容」），与实际行为不符
const STALE_NOTE = /只读取该平台是否存在登录\s*Cookie|只判断有无|不读内容/;

/**
 * 账号列表下方那行说明：页面上已经是如实的说法就不动；
 * 还是旧的「只判断有无」写法就换掉；没有说明就补一行。
 */
function renderPrivacyNote() {
  if (!listEl) return;
  const next = listEl.nextElementSibling;
  const existing = next && next.classList.contains("settings-note") ? next : null;
  if (existing && !STALE_NOTE.test(existing.textContent || "")) return;
  const note = existing || document.createElement("p");
  note.classList.add("settings-note", "accounts-privacy-note");
  note.textContent = PRIVACY_NOTE;
  if (!note.isConnected) listEl.after(note);
}

export function mountAccounts() {
  if (!listEl) return;
  renderPrivacyNote();
  hydrateStatuses();
  hydrateIdentities();
  render();
  // 只有用户点按钮时才检测：打开页面、切回窗口、Cookie 变化都不自动触发
  if (refreshBtn) {
    syncRefreshBtn();
    refreshBtn.addEventListener("click", () => checkAll({ force: true }));
  }
}

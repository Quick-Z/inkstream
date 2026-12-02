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

const listEl = document.getElementById("account-list");
const summaryEl = document.getElementById("accounts-summary-text");
const timeEl = document.getElementById("accounts-summary-time");
const refreshBtn = document.getElementById("btn-check-accounts");

const state = {
  results: new Map(),
  identities: new Map(),   // 平台 id -> 登录账号名
  checking: false,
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
async function loadIdentities({ force = false, run = runSeq } = {}) {
  const cache = readNameCache();
  const targets = ACCOUNT_PLATFORMS.filter(
    (p) => (state.results.get(p.id) || {}).status === "in" && hasIdentity(p.id) && (force || !cacheFresh(cache[p.id]))
  );
  if (!targets.length) return;

  await Promise.all(
    targets.map(async (p) => {
      const name = await resolveAccountNameOnce(p.id);
      if (run !== runSeq) return;
      cache[p.id] = { name, at: Date.now() };
      if (name) state.identities.set(p.id, name);
      else state.identities.delete(p.id);
      render();
    })
  );
  if (run === runSeq) writeNameCache(cache);
}

/* ------------------------------------------------------------------ */
/* 读 Cookie：探测逻辑在 shared/account-probe.js，推送弹窗也用同一份（U4） */
/* ------------------------------------------------------------------ */

const probe = probeAccount;

// Cookie 回调可能一帧内就全回来了：让「检测中」至少停留一会儿，别让页面看起来像直接跳答案
const MIN_CHECK_MS = 700;
// 平台登录时 Cookie 可能先于「登录成功」写入：已登录的结果隔一会儿再确认一次
const CONFIRM_MS = 700;
let runSeq = 0;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function checkAll({ force = false } = {}) {
  if (state.checking) return;
  const run = ++runSeq;
  state.checking = true;
  state.error = "";
  refreshBtn.disabled = true;
  refreshBtn.textContent = "检测中…";
  ACCOUNT_PLATFORMS.forEach((p) => state.results.set(p.id, { status: "checking", matched: "" }));
  render();

  const startedAt = Date.now();
  try {
    const results = await Promise.all(ACCOUNT_PLATFORMS.map((p) => probe(p)));
    const wait = MIN_CHECK_MS - (Date.now() - startedAt);
    if (wait > 0) await sleep(wait);
    if (run !== runSeq) return;

    // 只复核「检测到登录」的平台：退出登录不会留下登录 Cookie，但登录中的平台可能提前写入
    const inIndexes = results.map((r, i) => (r.status === "in" ? i : -1)).filter((i) => i >= 0);
    if (inIndexes.length) {
      await sleep(CONFIRM_MS);
      if (run !== runSeq) return;
      const again = await Promise.all(inIndexes.map((i) => probe(ACCOUNT_PLATFORMS[i])));
      again.forEach((r, j) => {
        if (r.status !== "in") results[inIndexes[j]] = r;
      });
    }
    if (run !== runSeq) return;

    ACCOUNT_PLATFORMS.forEach((p, i) => {
      state.results.set(p.id, results[i]);
      if (results[i].status !== "in") state.identities.delete(p.id);
    });
    state.lastCheckedAt = Date.now();
    if (results.every((r) => r.status === "unknown")) {
      state.error = "这个环境读不到浏览器 Cookie，点击平台名字可以直接打开确认。";
    }
  } catch (e) {
    if (run === runSeq) state.error = `检测失败：${(e && e.message) || e}`;
  } finally {
    if (run === runSeq) {
      state.checking = false;
      refreshBtn.disabled = false;
      refreshBtn.textContent = "重新检测";
      render();
    }
  }

  // 登录态确认后再去认人，慢一点也没关系，读到一张刷新一张
  if (run === runSeq) loadIdentities({ force, run });
}

/* ------------------------------------------------------------------ */
/* 渲染                                                                */
/* ------------------------------------------------------------------ */

function statusText(status) {
  if (status === "in") return "已登录";
  if (status === "out") return "没检测到登录";
  if (status === "checking") return "检测中";
  if (status === "unknown") return "无法确认";
  return "未检测";
}

function noteFor(platform, status) {
  if (status === "in") {
    // UI-49：用途标签不再写「发布」（墨川只推到草稿 / 停在发布前）
    return platform.uses.some((u) => PUSH_USES.includes(u)) ? "登录态正常，可以推送" : "登录态正常，可以采集";
  }
  if (status === "out") return "没检测到登录，点开去登录";
  if (status === "checking") return "正在读取登录态…";
  if (status === "unknown") return "无法确认，点开看看";
  return "还没检测，点右上角「检测账号」";
}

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

    const avatar = document.createElement("a");
    avatar.className = "account-avatar";
    avatar.href = p.openUrl;
    avatar.target = "_blank";
    avatar.rel = "noreferrer";
    avatar.title = `${p.label} · 点击打开`;
    const icon = platformIcon(p.id, 34);
    if (icon) {
      // 一律用平台自己的官方图标
      avatar.innerHTML = icon;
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
    const nameLink = document.createElement("a");
    nameLink.className = "account-name-link";
    nameLink.href = p.openUrl;
    nameLink.target = "_blank";
    nameLink.rel = "noreferrer";
    nameLink.textContent = p.label;
    nameLink.title = `打开 ${p.label}`;
    title.appendChild(nameLink);

    const tags = document.createElement("div");
    tags.className = "account-tags";
    p.uses.forEach((use) => {
      const badge = document.createElement("span");
      badge.className = "account-tag";
      badge.textContent = use;
      if (ACCOUNT_USE_HINTS[use]) badge.title = ACCOUNT_USE_HINTS[use];
      tags.appendChild(badge);
    });

    main.append(title, tags);

    const pill = document.createElement("span");
    pill.className = `account-state is-${status}`;
    if (status === "checking") {
      const dot = document.createElement("span");
      dot.className = "spinner";
      pill.appendChild(dot);
    }
    pill.appendChild(document.createTextNode(statusText(status)));
    if (result.matched) pill.title = `检测到登录 Cookie：${result.matched}`;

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

    const open = document.createElement("a");
    open.className = "account-open";
    open.href = p.openUrl;
    open.target = "_blank";
    open.rel = "noreferrer";
    open.title = status === "out" ? `去 ${p.label} 登录` : `打开 ${p.label}`;
    open.setAttribute("aria-label", open.title);
    open.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M7 17 17 7"/><path d="M9 7h8v8"/></svg>`;

    foot.append(note, open);

    li.append(head, foot);
    listEl.appendChild(li);
  });

  renderSummary();
}

function renderSummary() {
  if (!summaryEl) return;
  const total = ACCOUNT_PLATFORMS.length;
  const inCount = ACCOUNT_PLATFORMS.filter((p) => (state.results.get(p.id) || {}).status === "in").length;
  const outCount = ACCOUNT_PLATFORMS.filter((p) => (state.results.get(p.id) || {}).status === "out").length;
  const unknown = total - inCount - outCount;

  if (state.checking) {
    summaryEl.textContent = `正在检测 ${total} 个平台…`;
  } else if (state.error) {
    summaryEl.textContent = state.error;
  } else if (!state.lastCheckedAt) {
    summaryEl.textContent = "还没检测";
  } else {
    const bits = [`${inCount} / ${total} 个平台已登录`];
    if (outCount) bits.push(`${outCount} 个没检测到登录`);
    if (unknown) bits.push(`${unknown} 个无法确认`);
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
  "检测会读取各平台的登录 Cookie 来判断是否已登录（个别平台直接从 Cookie 里取账号名）；" +
  "已登录的平台，还会带着你的登录态请求平台自己的页面或接口，读取账号昵称用于在这里显示" +
  "（个别平台会在后台临时打开一个标签页，读到昵称就关掉）。" +
  "昵称只存在本机，Cookie 不保存、不上传，也不碰账号密码。" +
  "浏览器清过 Cookie 或平台登录过期时，这里会显示没检测到登录，重新登录即可。";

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
  hydrateIdentities();
  render();
  // 只有用户点按钮时才检测：打开页面、切回窗口、Cookie 变化都不自动触发
  if (refreshBtn) {
    refreshBtn.textContent = "检测账号";
    refreshBtn.addEventListener("click", () => checkAll({ force: true }));
  }
}

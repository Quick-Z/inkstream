/** 墨川 inkstream — 设置页「平台账号」 */

import { ACCOUNT_PLATFORMS } from "../shared/accounts.js";
import { platformIcon } from "../shared/brand-icons.js";
import { hasIdentity, resolveAccountNameOnce } from "../shared/account-identities.js";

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

const CHECK_TTL = 20000;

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
  return Date.now() - entry.at < (entry.name ? NAMES_TTL : NAMES_MISS_TTL);
}

/** 把缓存里的名字灌进 state（渲染时先用旧值，不闪） */
function hydrateIdentities() {
  const cache = readNameCache();
  ACCOUNT_PLATFORMS.forEach((p) => {
    const entry = cache[p.id];
    if (entry && entry.name) state.identities.set(p.id, entry.name);
  });
}

/** 已登录且有解析器的平台，逐个问「登的是哪个号」 */
async function loadIdentities({ force = false } = {}) {
  const cache = readNameCache();
  const targets = ACCOUNT_PLATFORMS.filter(
    (p) => (state.results.get(p.id) || {}).status === "in" && hasIdentity(p.id) && (force || !cacheFresh(cache[p.id]))
  );
  if (!targets.length) return;

  await Promise.all(
    targets.map(async (p) => {
      const name = await resolveAccountNameOnce(p.id);
      cache[p.id] = { name, at: Date.now() };
      if (name) state.identities.set(p.id, name);
      else state.identities.delete(p.id);
      render();
    })
  );
  writeNameCache(cache);
}

/* ------------------------------------------------------------------ */
/* 读 Cookie                                                           */
/* ------------------------------------------------------------------ */

function getCookies(url) {
  return new Promise((resolve) => {
    if (typeof chrome === "undefined" || !chrome.cookies || !chrome.cookies.getAll) {
      resolve(null);
      return;
    }
    try {
      chrome.cookies.getAll({ url }, (cookies) => {
        const err = chrome.runtime.lastError;
        resolve(err ? null : cookies || []);
      });
    } catch (e) {
      resolve(null);
    }
  });
}

async function probe(platform) {
  const cookies = await getCookies(platform.probeUrl);
  if (!cookies) return { status: "unknown", matched: "" };
  const hit = cookies.find((c) => platform.cookies.includes(c.name) && c.value);
  return { status: hit ? "in" : "out", matched: hit ? hit.name : "" };
}

async function checkAll({ force = false } = {}) {
  if (state.checking) return;
  state.checking = true;
  state.error = "";
  refreshBtn.disabled = true;
  refreshBtn.textContent = "检测中…";
  ACCOUNT_PLATFORMS.forEach((p) => state.results.set(p.id, { status: "checking", matched: "" }));
  render();

  try {
    const results = await Promise.all(ACCOUNT_PLATFORMS.map((p) => probe(p)));
    ACCOUNT_PLATFORMS.forEach((p, i) => {
      state.results.set(p.id, results[i]);
      if (results[i].status !== "in") state.identities.delete(p.id);
    });
    state.lastCheckedAt = Date.now();
    if (results.every((r) => r.status === "unknown")) {
      state.error = "这个环境读不到浏览器 Cookie，点击平台名字可以直接打开确认。";
    }
  } catch (e) {
    state.error = `检测失败：${(e && e.message) || e}`;
  } finally {
    state.checking = false;
    refreshBtn.disabled = false;
    refreshBtn.textContent = "重新检测";
    render();
  }

  // 登录态确认后再去认人，慢一点也没关系，读到一张刷新一张
  loadIdentities({ force });
}

/* ------------------------------------------------------------------ */
/* 渲染                                                                */
/* ------------------------------------------------------------------ */

function statusText(status) {
  if (status === "in") return "已登录";
  if (status === "out") return "未登录";
  if (status === "checking") return "检测中";
  return "未检测";
}

function noteFor(platform, status) {
  if (status === "in") {
    return platform.uses.includes("发布") ? "登录态正常，可以推送草稿" : "登录态正常，可以采集";
  }
  if (status === "out") return "未登录，点开去登录";
  if (status === "checking") return "正在读取登录态…";
  return "无法确认，点开看看";
}

function render() {
  if (!listEl) return;
  listEl.innerHTML = "";

  ACCOUNT_PLATFORMS.forEach((p) => {
    const result = state.results.get(p.id) || { status: "idle" };
    const status = result.status === "idle" ? "unknown" : result.status;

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
    if (outCount) bits.push(`${outCount} 个未登录`);
    if (unknown) bits.push(`${unknown} 个无法确认`);
    summaryEl.textContent = bits.join(" · ");
  }

  if (timeEl) {
    if (!state.lastCheckedAt) {
      timeEl.textContent = "";
    } else {
      const d = new Date(state.lastCheckedAt);
      timeEl.textContent = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")} 检测`;
    }
  }
}

function paneVisible() {
  const pane = document.getElementById("accounts");
  return !!pane && !pane.classList.contains("hidden");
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
  "浏览器清过 Cookie 或平台登录过期时，这里会显示未登录，重新登录即可。";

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
  // 手动点「重新检测」时连账号名一起重问
  refreshBtn.addEventListener("click", () => checkAll({ force: true }));

  // 从平台标签页登录完切回来，状态跟着变
  window.addEventListener("focus", () => {
    if (!paneVisible()) return;
    if (Date.now() - state.lastCheckedAt < 8000) return;
    checkAll();
  });

  if (typeof chrome !== "undefined" && chrome.cookies && chrome.cookies.onChanged) {
    let timer = null;
    chrome.cookies.onChanged.addListener(() => {
      if (!paneVisible()) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (Date.now() - state.lastCheckedAt > 3000) checkAll();
      }, 900);
    });
  }
}

export function onAccountsShown() {
  if (!paneVisible()) return;
  if (!state.lastCheckedAt || Date.now() - state.lastCheckedAt > CHECK_TTL) checkAll();
}

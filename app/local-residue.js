/**
 * 墨川 — 清理时顺带清掉的「残留」（S4）
 *
 * IndexedDB 之外，跟内容有关的东西还散在两处：
 *   localStorage
 *     inkstream:title-overrides:<文稿 id>  各平台短标题（按文稿存）
 *     inkstream:text-overrides:<图文 id>   各平台短文案（按图文存）
 *     inkstream:collect-converted:v1       采集库「已转成长文 / 图文」的对照表
 *     inkstream:last-article / last-photo   上次打开的是哪篇
 *     inkstream:account-names:v1            各平台账号昵称的缓存（只在「全部清理」时删，下次会重新读）
 *     inkstream:account-status:v1           上次检测到的各平台登录状态（只在「全部清理」时删，下次重新检测）
 *   chrome.storage.local（由后台持有，走 inkstream:forget-jobs 让后台连内存一起忘掉）
 *     inkstream:job          上一次推送各平台的结果，message 里可能带正文片段
 *     inkstream:job-payload  推送中断时留下的整篇正文和图片
 *     inkstream:collect-job  最近一次采集的链接和标题
 *     inkstream:push-history 推送记录（只在「全部清理」时删）
 *
 * 主题、默认主题、掘金主题、平台勾选、外链处理方式、系列封面模板、卡片偏好、编辑器偏好这些设置不动。
 */

export const TITLE_OVERRIDE_PREFIX = "inkstream:title-overrides:";
export const TEXT_OVERRIDE_PREFIX = "inkstream:text-overrides:";
const DOC_SCOPED_PREFIXES = [TITLE_OVERRIDE_PREFIX, TEXT_OVERRIDE_PREFIX];
const COLLECT_CONVERTED_KEY = "inkstream:collect-converted:v1";
const LAST_ARTICLE_KEY = "inkstream:last-article";
const LAST_PHOTO_KEY = "inkstream:last-photo";
const ACCOUNT_NAMES_KEY = "inkstream:account-names:v1";
const ACCOUNT_STATUS_KEY = "inkstream:account-status:v1";

const JOB_KEY = "inkstream:job";
const PAYLOAD_KEY = "inkstream:job-payload";
const COLLECT_KEY = "inkstream:collect-job";
const PUSH_HISTORY_KEY = "inkstream:push-history";

/** 清理弹窗里「还会顺带清掉 / 保留」的说明文字 */
let ALL_ALSO = "各平台短标题和短文案、推送记录、上一次推送的记录（含推送中断时留下的整篇内容）、各平台账号昵称和登录状态的缓存";
/* @dev-only */
ALL_ALSO = "各平台短标题和短文案、推送记录、上次推送和采集的记录（含推送中断时留下的整篇内容）、各平台账号昵称和登录状态的缓存";
/* @end-dev-only */
export const RESIDUE_NOTES = {
  all: {
    also: ALL_ALSO,
    keep: "主题、默认主题、掘金主题、平台勾选、外链处理方式、系列封面和卡片偏好等设置"
  },
  articles: { also: "这些长文的各平台短标题、长文的推送记录、上一次推送的结果（正在推送时不动）", keep: "" },
  photos: { also: "这些图文的各平台短标题和短文案、图文的推送记录、上一次推送的结果（正在推送时不动）", keep: "" },
  collect: { also: "最近一次采集的链接和标题记录、「已转成长文 / 图文」的标记", keep: "" }
};

function removeLs(key) {
  try {
    localStorage.removeItem(key);
    return true;
  } catch (e) {
    return false;
  }
}

function lsKeys() {
  const out = [];
  try {
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (key) out.push(key);
    }
  } catch (e) {
    /* 读不到就算了 */
  }
  return out;
}

/** 删掉一篇文稿的各平台短标题 / 短文案（删除单篇文章 / 图文时调用） */
export function clearTitleOverrides(docId) {
  if (!docId) return;
  DOC_SCOPED_PREFIXES.forEach((prefix) => removeLs(prefix + docId));
}

/**
 * 清 localStorage 里的残留。
 * @param {"all"|"articles"|"photos"|"collect"} scope
 * @param {Set<string>} [docIds] 按族清理时，这次删掉的文稿 id（只删它们的短标题）
 * @returns {number} 删掉的键数
 */
export function clearLocalResidue(scope, docIds) {
  let n = 0;
  lsKeys().forEach((key) => {
    const prefix = DOC_SCOPED_PREFIXES.find((p) => key.startsWith(p));
    if (!prefix) return;
    const id = key.slice(prefix.length);
    if (scope === "all" || (docIds && docIds.has(id))) n += removeLs(key) ? 1 : 0;
  });
  if (scope === "all" || scope === "articles") n += removeLs(LAST_ARTICLE_KEY) ? 1 : 0;
  if (scope === "all" || scope === "photos") n += removeLs(LAST_PHOTO_KEY) ? 1 : 0;
  if (scope === "all" || scope === "collect") n += removeLs(COLLECT_CONVERTED_KEY) ? 1 : 0;
  if (scope === "all") n += removeLs(ACCOUNT_NAMES_KEY) ? 1 : 0;
  if (scope === "all") n += removeLs(ACCOUNT_STATUS_KEY) ? 1 : 0;
  return n;
}

/** 「全部清理」时删掉推送记录（shared/push-history.js 存在 chrome.storage.local） */
export async function clearPushRecords() {
  try {
    await chrome.storage.local.remove(PUSH_HISTORY_KEY);
    return true;
  } catch (e) {
    return false;
  }
}

/**
 * 按类清理长文 / 图文时，删掉这一类文稿的推送记录（记录里有文稿标题和各平台的提示文字）。
 * 读-合并-写；没记文稿类型的旧记录不动。
 * @param {"article"|"photo"} kind
 */
export async function clearPushRecordsOfKind(kind) {
  if (!kind || typeof chrome === "undefined" || !chrome.storage || !chrome.storage.local) return false;
  try {
    const got = await chrome.storage.local.get(PUSH_HISTORY_KEY);
    const list = Array.isArray(got && got[PUSH_HISTORY_KEY]) ? got[PUSH_HISTORY_KEY] : [];
    const next = list.filter((e) => !(e && e.doc && e.doc.kind === kind));
    if (next.length === list.length) return true;
    if (next.length) await chrome.storage.local.set({ [PUSH_HISTORY_KEY]: next });
    else await chrome.storage.local.remove(PUSH_HISTORY_KEY);
    return true;
  } catch (e) {
    return false;
  }
}

async function send(msg) {
  try {
    return await chrome.runtime.sendMessage(msg);
  } catch (e) {
    return null;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 清 chrome.storage 里上一次推送 / 采集的记录。
 * cancelRunning=true 时先停掉正在跑的任务（「全部清理」）；否则正在跑的那一份跳过不动。
 * @returns {Promise<{ push: boolean, collect: boolean, pushRunning: boolean, collectRunning: boolean }>}
 */
export async function clearTaskResidue({ push = true, collect = true, cancelRunning = false } = {}) {
  const out = { push: false, collect: false, pushRunning: false, collectRunning: false };
  if (typeof chrome === "undefined" || !chrome.runtime || !chrome.storage) return out;

  if (push) {
    const r = await send({ type: "inkstream:get-job" });
    const running = !!(r && r.job && r.job.status === "running");
    if (running && cancelRunning) await send({ type: "inkstream:cancel-job", reason: "本地数据已清理" });
    out.pushRunning = running && !cancelRunning;
  }
  // 商店版没有采集：后台不认采集的消息，这里也不去问
  let hasCollect = false;
  /* @dev-only */
  hasCollect = collect;
  if (collect) {
    const r = await send({ type: "inkstream:collect-status" });
    const running = !!(r && r.job && r.job.status === "running");
    if (running && cancelRunning) await send({ type: "inkstream:collect-cancel" });
    out.collectRunning = running && !cancelRunning;
  }
  /* @end-dev-only */

  const wantPush = push && !out.pushRunning;
  const wantCollect = hasCollect && !out.collectRunning;
  if (!wantPush && !wantCollect) return out;

  // 刚取消的任务要等循环收尾才能清：最多等 4 秒
  let res = null;
  for (let i = 0; i < 9; i += 1) {
    res = await send({ type: "inkstream:forget-jobs", push: wantPush, collect: wantCollect });
    if (!res || !res.ok) break;
    if ((!wantPush || res.push) && (!wantCollect || res.collect)) break;
    await sleep(500);
  }
  if (res && res.ok) {
    out.push = !!res.push;
    out.collect = !!res.collect;
    return out;
  }

  // 后台不认这条消息（还没重载的旧后台）：任务不在跑时直接删存储
  const keys = [];
  if (wantPush) keys.push(JOB_KEY, PAYLOAD_KEY);
  if (wantCollect) keys.push(COLLECT_KEY);
  try {
    await chrome.storage.local.remove(keys);
    out.push = wantPush;
    out.collect = wantCollect;
  } catch (e) {
    /* ignore */
  }
  return out;
}

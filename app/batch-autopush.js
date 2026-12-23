/**
 * 墨川 — 批量采集的同步任务在编辑器这一侧（开发者版）
 *
 * 批量采集页把素材转成文稿后，在 chrome.storage.session 里写一张一次性的「委托单」
 *   { token, docId, platforms, createdAt, group, quiet }
 * 再打开 editor.html / photo.html?doc=<id>&autopush=<token>。编辑器打开这一篇后：
 *   1. 核对 token 和文稿 id，对不上或超过 10 分钟就不理（普通打开编辑器不会触发）；
 *   2. 把不弹窗就推不了的平台先挑出来跳过：没登录、标题超长、Reddit 没填社区；
 *   3. 照常走编辑器的排版、开头结尾和平台变体，是否直接发布由后台核对；
 *   4. 结果写回 session，批量采集页据此记一笔，再关掉这个标签页。
 */
import { probePushLogins } from "../shared/account-probe.js";
import { openQuietTab } from "../shared/quiet-tabs.js";
import { titleOverLimit } from "./push-title-check.js";
import { redditSubreddit } from "./push-options.js";

export const AUTOPUSH_KEY = "inkstream:batch-autopush";
export const AUTOPUSH_RESULT_KEY = "inkstream:batch-autopush-result";
const MAX_AGE_MS = 10 * 60 * 1000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function writeResult(result) {
  await chrome.storage.session.set({ [AUTOPUSH_RESULT_KEY]: { ...result, at: Date.now() } }).catch(() => {});
}

/** 读出并作废委托单；不是批量采集打开的返回 null */
async function takeTicket(docId) {
  const token = new URLSearchParams(location.search).get("autopush");
  if (!token || typeof chrome === "undefined" || !chrome.storage || !chrome.storage.session) return null;
  const got = await chrome.storage.session.get(AUTOPUSH_KEY).catch(() => ({}));
  const ticket = got[AUTOPUSH_KEY];
  if (!ticket || ticket.token !== token) return null;
  await chrome.storage.session.remove(AUTOPUSH_KEY).catch(() => {});
  // 地址栏里去掉 autopush，刷新不会再推一次
  const url = new URL(location.href);
  url.searchParams.delete("autopush");
  history.replaceState(history.state, "", url.pathname + url.search + url.hash);
  if (ticket.docId !== docId || Date.now() - (ticket.createdAt || 0) > MAX_AGE_MS) return null;
  return ticket;
}

/**
 * @param {{kind: "article"|"photo", docId: string, title: string, platforms: {id: string, name: string}[], blocked?: (id: string) => string, run: (ids: string[], batchToken: string) => Promise<object>}} opts
 *   platforms：这个编辑器能推的平台；blocked：这篇此刻不能推到某平台的原因（比如观猹长文门槛），能推返回空串；
 *   run：编辑器自己的 runPush({ only, auto })
 */
export async function maybeAutoPush({ kind, docId, title, platforms, blocked = () => "", run }) {
  const ticket = await takeTicket(docId).catch(() => null);
  if (!ticket) return;
  if (ticket.quiet !== false && !ticket.group?.runId) {
    await writeResult({ token: ticket.token, docId, started: false, platforms: [], skipped: [], error: "后台标签组已失效，未同步" });
    return;
  }
  const supported = platforms.map((p) => p.id);
  const names = Object.fromEntries(platforms.map((p) => [p.id, p.name]));
  const nameOf = (id) => names[id] || id;
  const skipped = [];
  let ids = [];
  for (const id of ticket.platforms || []) {
    if (supported.includes(id)) ids.push(id);
    else skipped.push({ id, reason: `${kind === "photo" ? "图文" : "长文"}不能推到${nameOf(id)}` });
  }
  for (const id of [...ids]) {
    const why = blocked(id);
    if (!why) continue;
    ids = ids.filter((x) => x !== id);
    skipped.push({ id, reason: `${nameOf(id)}：${why}` });
  }
  if (ids.includes("reddit") && !redditSubreddit()) {
    ids = ids.filter((id) => id !== "reddit");
    skipped.push({ id: "reddit", reason: "Reddit 还没填社区名" });
  }
  for (const o of titleOverLimit(ids, title, docId)) {
    ids = ids.filter((id) => id !== o.id);
    skipped.push({ id: o.id, reason: `标题超过 ${o.limit} 字` });
  }
  try {
    const openTab = ticket.group ? (url) => openQuietTab(ticket.group, url) : undefined;
    const statuses = await Promise.race([probePushLogins(ids, openTab), sleep(4000).then(() => null)]);
    if (statuses) {
      for (const id of [...ids]) {
        if (statuses.get(id) !== "out") continue;
        ids = ids.filter((x) => x !== id);
        skipped.push({ id, reason: `${nameOf(id)}没登录` });
      }
    }
  } catch (e) {
    /* 探测不出来就照常推 */
  }
  if (!ids.length) {
    await writeResult({ token: ticket.token, docId, started: false, platforms: [], skipped });
    return;
  }
  // 等编辑器把这一篇渲染完（预览、主题），再整理推送内容
  await sleep(1500);
  try {
    const job = await run(ids, ticket.token);
    if (!job || job.batchToken !== ticket.token || job.doc?.id !== docId) {
      throw new Error("未能启动本篇同步，请检查编辑器内容或已有推送任务");
    }
    await writeResult({ token: ticket.token, docId, started: true, jobId: job.id, platforms: ids, skipped });
  } catch (e) {
    await writeResult({ token: ticket.token, docId, started: false, platforms: ids, skipped,
      uncertain: !!e?.uncertain, error: String((e && e.message) || e) });
  }
}

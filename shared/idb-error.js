/**
 * 墨川 — IndexedDB 出错时的统一说法（R11）
 *
 * 磁盘快满时，配额错误是在事务提交阶段以 abort 的形式出现的，只触发 onabort；
 * 各个封装都要挂 onabort，并把浏览器的英文错误换成用户看得懂的一句话。
 * app/store.js 和 shared/collect-db.js 共用。
 */

export function isQuotaError(err) {
  if (!err) return false;
  const name = String(err.name || "");
  if (name === "QuotaExceededError") return true;
  return /quota|disk.*full|no space/i.test(String(err.message || ""));
}

/** 事务失败 → 一个带中文说明的 Error（name 保留，调用方可以继续用 isQuotaError 判断） */
export function idbError(err, fallback = "写入本地库失败") {
  if (isQuotaError(err)) {
    const out = new Error("磁盘空间不足，写不进本地库。清理一些不用的文稿、视频或图片后再试");
    out.name = "QuotaExceededError";
    out.cause = err;
    return out;
  }
  if (err && typeof err === "object" && err.message) return err;
  return new Error(fallback);
}

/** 保存状态栏用的短句 */
export function saveErrorText(err) {
  return isQuotaError(err) ? "磁盘空间不足，保存失败" : "保存失败";
}

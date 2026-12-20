/** 墨川 — 编辑器侧发起推送的公共客户端 */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 让后台起一个推送任务。
 *
 * service worker 休眠后再被唤醒时，第一条 sendMessage 偶尔拿不到回执
 * （用户看到的就是「第一次点推送没反应，要点两次」），所以这里：
 *   1. 没回执就重发；
 *   2. 后台说「已有任务在进行中」时，把那个任务接过来显示，而不是报错；
 *   3. 全都失败时如实说「后台没有响应」。
 *
 * 选项：
 *   doc      { id, kind: "article" | "photo", title }：记进 job.doc，界面据此只显示本文稿的任务（U5）
 *   retryOf  上一个任务的 id：只重试 platformIds 这几个平台，其余平台的回执原样带进新任务（U7）
 *
 * @returns {Promise<{ok: boolean, job?: object, error?: string, adopted?: boolean}>}
 */
export async function startPushJob(platformIds, payload, { attempts = 3, doc = null, retryOf = null } = {}) {
  let lastErr = null;
  for (let i = 0; i < attempts; i++) {
    let res = null;
    try {
      res = await chrome.runtime.sendMessage({ type: "inkstream:start-job", platformIds, payload, doc, retryOf });
    } catch (e) {
      lastErr = e;
    }
    if (res && res.ok) return res;

    if (res && res.error && !/已有推送任务/.test(res.error)) return res;

    // 没回执 / 说已有任务：问一下后台现在到底在跑什么
    const cur = await chrome.runtime.sendMessage({ type: "inkstream:get-job" }).catch(() => null);
    if (cur?.ok && cur.job && (cur.job.status === "running" || (doc?.requestId && doc.requestId === cur.job.requestId))) {
      return { ok: true, job: cur.job, adopted: cur.job.status === "running" };
    }
    if (res) return res;
    await sleep(400 * (i + 1));
  }
  return {
    ok: false,
    uncertain: true,
    error: "未收到后台回执，请先核对推送记录和平台结果" + (lastErr && lastErr.message ? `（${lastErr.message}）` : "")
  };
}

/**
 * 停止当前推送任务（U2 的「停止」按钮用）。
 * 后台会把正在推的平台标成「已停止」、没开始的标成「未开始」，并通知那个标签页停在保存前、不点任何按钮。
 * @returns {Promise<{ok: boolean, job?: object, error?: string}>}
 */
export async function cancelPushJob(reason = "手动停止") {
  try {
    const res = await chrome.runtime.sendMessage({ type: "inkstream:cancel-job", reason });
    return res || { ok: false, error: "后台没有响应" };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

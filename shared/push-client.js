/** 墨川 inkstream — 编辑器侧发起推送的公共客户端 */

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
 * @returns {Promise<{ok: boolean, job?: object, error?: string}>}
 */
export async function startPushJob(platformIds, payload, { attempts = 3 } = {}) {
  let lastErr = null;
  for (let i = 0; i < attempts; i++) {
    let res = null;
    try {
      res = await chrome.runtime.sendMessage({ type: "inkstream:start-job", platformIds, payload });
    } catch (e) {
      lastErr = e;
    }
    if (res && res.ok) return res;

    if (res && res.error && !/已有推送任务/.test(res.error)) return res;

    // 没回执 / 说已有任务：问一下后台现在到底在跑什么
    const cur = await chrome.runtime.sendMessage({ type: "inkstream:get-job" }).catch(() => null);
    if (cur && cur.ok && cur.job && cur.job.status === "running") {
      return { ok: true, job: cur.job, adopted: true };
    }
    if (res) return res;
    await sleep(400 * (i + 1));
  }
  return {
    ok: false,
    error: "后台没有响应，请再点一次推送" + (lastErr && lastErr.message ? `（${lastErr.message}）` : "")
  };
}

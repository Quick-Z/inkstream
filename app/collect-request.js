/** 弹窗和素材库共用。权限请求需要在按钮操作时发起，后台不会自行加权限。 */
import { IS_STORE, revealStoreOnly } from "../shared/edition.js";
import { collectOrigins } from "../shared/single-sites.js";

export function mountCollectOption() {
  revealStoreOnly();
  const checkbox = document.getElementById("collect-media");
  if (checkbox) checkbox.checked = false;
}

export async function requestCollect(url, tabId = null) {
  const box = document.getElementById("collect-media");
  const includeMedia = IS_STORE && box?.checked === true;
  // 只影响本次操作，包括用户拒绝授权或任务失败的情况。
  if (box) box.checked = false;
  if (IS_STORE) {
    const patterns = collectOrigins(url, includeMedia);
    if (!patterns.length) return { ok: false, error: "请打开支持的 HTTPS 帖子详情页" };
    const required = chrome.runtime.getManifest().host_permissions;
    const origins = patterns.filter((pattern) => {
      const host = new URL(pattern).hostname;
      return !required.some((rule) => {
        if (rule === pattern) return true;
        // Chrome 中 URL 会把主机通配符编码为 %2A，直接解析清单匹配模式。
        const domain = rule.match(/^https:\/\/\*\.([^/]+)\/\*$/)?.[1];
        return !!domain && (host === domain || host.endsWith(`.${domain}`));
      });
    });
    if (origins.length && !await chrome.permissions.request({ origins })) {
      const hint = includeMedia ? "可取消勾选媒体后重试。" : "请允许访问帖子所在的网站。";
      return { ok: false, error: `没有获得所需的网站权限，已停止采集。${hint}` };
    }
  }
  return chrome.runtime.sendMessage({ type: "inkstream:collect-start", url, tabId, includeMedia });
}

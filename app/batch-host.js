/**
 * 开发者版：给隐藏后台页面（offscreen document）使用的批量采集宿主代理。
 * offscreen 只拿得到 chrome.runtime，存储、标签页和折叠标签组都转给 service worker。
 */
import { QuietTabSetupError } from "../shared/quiet-tabs.js";

const RPC = "inkstream:batch-host-rpc";

async function call(method, payload = {}) {
  const res = await chrome.runtime.sendMessage({ type: RPC, method, ...payload });
  if (!res || res.ok !== true) throw new Error((res && res.error) || "后台没有响应");
  return res.value;
}

function storageArea(area) {
  return {
    get: (keys) => call("storageGet", { area, keys }),
    set: (values) => call("storageSet", { area, values }),
    remove: (keys) => call("storageRemove", { area, keys })
  };
}

export function installOffscreenBatchHost() {
  const realRuntime = chrome.runtime;
  const host = {
    storage: { local: storageArea("local"), session: storageArea("session") },
    runtime: {
      sendMessage: (msg) => realRuntime.sendMessage(msg),
      getURL: (path) => realRuntime.getURL(path)
    },
    tabs: {
      create: (props) => call("tabsCreate", { props }),
      remove: (id) => call("tabsRemove", { id })
    },
    openQuietTab: async (group, url) => {
      const res = await chrome.runtime.sendMessage({ type: RPC, method: "tabsOpenQuiet", group, url });
      if (!res?.ok) {
        const error = new Error((res && res.error) || "后台标签组已失效");
        if (res?.setup) throw new QuietTabSetupError(error.message);
        throw error;
      }
      return res.value;
    }
  };
  globalThis.__inkstreamBatchHost = host;
  return host;
}

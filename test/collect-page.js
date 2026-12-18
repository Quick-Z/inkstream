import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";

// 用模拟的帖子页走实际内容脚本，验证采集结果（不访问外网）。
const collector = readFileSync(new URL("../content/collector.js", import.meta.url), "utf8");
export async function collectPage(url, html, requested = url, setup) {
  const { window } = new JSDOM(html, { url, runScripts: "outside-only" });
  try {
    setup?.(window);
    window.eval(collector);
    const result = new Promise((resolve) => {
      window.addEventListener("message", ({ data }) => {
        if (data?.source === "inkstream-collect-result") resolve(data.result);
      });
    });
    const key = "test-request-1234";
    window.dispatchEvent(new window.CustomEvent("inkstream:collector-arm", { detail: { req: key, reply: "test-reply-12345" } }));
    window.dispatchEvent(new window.MessageEvent("message", {
      origin: window.location.origin, source: window,
      data: { id: "fixture", type: "collect", source: "inkstream-collect-req", key, url: requested }
    }));
    return await result;
  } finally {
    window.close();
  }
}

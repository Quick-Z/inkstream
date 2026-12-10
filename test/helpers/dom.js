/**
 * 给需要 DOM 的模块（pipeline.js、richtext.js）准备一个 jsdom 环境：
 * window / document / localStorage 挂到全局，再把 vendor 里的 markdown-it 装到 window.markdownit，
 * 和扩展页面里 <script src="vendor/markdown-it.min.js"> 的效果一样。
 * 必须在 import 这些模块之前调用（它们在模块顶层就读 window.markdownit）。
 */
import { JSDOM } from "jsdom";
import { readFileSync } from "node:fs";

let ready = false;

export function setupDom() {
  if (ready) return;
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/app/editor.html", runScripts: "outside-only" });
  const { window } = dom;
  const keys = ["window", "document", "localStorage", "Node", "HTMLElement", "Element", "DocumentFragment", "DOMParser", "NodeFilter", "getComputedStyle"];
  for (const k of keys) {
    const value = k === "window" ? window : window[k];
    Object.defineProperty(globalThis, k, { value, configurable: true, writable: true });
  }
  if (typeof globalThis.navigator === "undefined") globalThis.navigator = window.navigator;
  // 按浏览器 <script> 的方式执行 UMD 包：没有 module/define，就挂到 window.markdownit
  window.eval(readFileSync(new URL("../../app/vendor/markdown-it.min.js", import.meta.url), "utf8"));
  ready = true;
}

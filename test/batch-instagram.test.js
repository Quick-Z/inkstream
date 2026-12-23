import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { advanceInstagramFeed } from "../shared/batch-instagram.js";
import { FEEDS } from "../shared/feed-scan.js";

function feedPage(t, url = FEEDS.instagram.homeUrl()) {
  const { window } = new JSDOM("<main><article></article><article></article></main>", { url, runScripts: "outside-only" });
  t.after(() => window.close());
  const cards = window.document.querySelectorAll("article");
  const last = cards[1];
  const events = [];
  window.scrollBy = ({ top, behavior }) => events.push(["page", top, behavior]);
  last.scrollIntoView = ({ block, behavior }) => events.push(["last", block, behavior]);
  last.getBoundingClientRect = () => ({ bottom: window.innerHeight + 500 });
  // 和 chrome.scripting 一样，只把函数本身送入页面。
  const advance = window.eval(`(${advanceInstagramFeed})`);
  return { window, last, events, advance };
}

test("Instagram 后台在原页滚到最后一张卡片，卡片已在屏内或只有预载数据时翻一屏", t => {
  const { advance, last, events, window } = feedPage(t);
  advance();
  last.getBoundingClientRect = () => ({ bottom: 100 });
  advance();
  window.document.querySelector("main").replaceChildren();
  advance();
  assert.deepEqual(events, [
    ["last", "end", "instant"], ["page", window.innerHeight, "instant"], ["page", window.innerHeight, "instant"]
  ]);
});

test("用户已切到 Instagram 页面时不再滚动", t => {
  const { advance, events, window } = feedPage(t);
  Object.defineProperty(window.document, "hidden", { value: false });
  advance();
  assert.deepEqual(events, []);
});

for (const url of ["https://www.instagram.com/accounts/login/", "https://www.instagram.com/challenge/",
  "https://www.instagram.com/p/demo/", "https://example.org/"]) {
  test(`Instagram 原页已经离开首页时不再翻页（${url}）`, t => {
    const { advance, events } = feedPage(t, url);
    advance();
    assert.deepEqual(events, []);
  });
}

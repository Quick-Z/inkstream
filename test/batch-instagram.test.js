import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { advanceInstagramFeed, fetchInstagramFeedPage, readInstagramSearchGrid } from "../shared/batch-instagram.js";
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

test("Instagram 后台关键词网格滚动到最后一个作品，忽略导航和用户链接", t => {
  const { window, advance, events } = feedPage(t, FEEDS.instagram.searchUrl("Avengers"));
  window.document.body.innerHTML = `<main><a href="/p/first/"></a><a href="/reel/second/"></a><a href="/person/"></a></main><nav><a href="/p/not-in-grid/"></a></nav>`;
  const last = window.document.querySelector('a[href="/reel/second/"]');
  last.getBoundingClientRect = () => ({ bottom: window.innerHeight + 200 });
  last.scrollIntoView = ({block,behavior}) => events.push([block,behavior]);
  advance();
  assert.deepEqual(events, [["end", "instant"]]);
});

test("用户已切到 Instagram 页面时不再滚动", t => {
  const { advance, events, window } = feedPage(t);
  Object.defineProperty(window.document, "hidden", { value: false });
  advance();
  assert.deepEqual(events, []);
});

test("搜索虚拟网格：只有首行 5 个链接时，取同一搜索已加载的 24 条，不读取子图和其他页面", t => {
  const { window } = feedPage(t, FEEDS.instagram.searchUrl("Avengers"));
  const read = window.eval(`(${readInstagramSearchGrid})`);
  const items = Array.from({ length: 24 }, (_, i) => ({ code: `post_${i}`, mediaType: i === 6 ? 2 : 1,
    mediaRef: { code: `other_${i}` }, username: "不应返回" }));
  const keys = items.slice(0, 5).map(m => m.code);
  window.document.querySelector("main").innerHTML = keys.map(code => `<a href="/p/${code}/"></a>`).join("");
  const link = window.document.querySelector("main a");
  assert.equal(read("Avengers", keys), null, "组件不可用时不猜编号");
  const props = { mediaItems: items, hasNextPage: true, isFetching: false };
  link.__reactFiber$test = { return: { memoizedProps: props } };
  const result = structuredClone(read("Avengers", keys));
  assert.equal(result.exhausted, false);
  assert.deepEqual(result.items.map(item => item.code), items.map(item => item.code));
  assert.deepEqual(result.items[6], { code: "post_6", mediaType: 2, ad: false });
  assert.equal(read("Other", keys), null);
  assert.equal(read("Avengers", []), null);
  assert.equal(read("Avengers", [...keys, "unrelated"]), null);
  props.hasNextPage = false;
  props.isFetching = true;
  assert.equal(read("Avengers", keys).exhausted, false);
  props.isFetching = false;
  assert.equal(read("Avengers", keys).exhausted, true);
  window.history.replaceState(null, "", "/");
  assert.equal(read("Avengers", keys), null);
});

for (const url of ["https://www.instagram.com/accounts/login/", "https://www.instagram.com/challenge/",
  "https://www.instagram.com/p/demo/", "https://example.org/"]) {
  test(`Instagram 原页已经离开首页时不再翻页（${url}）`, t => {
    const { advance, events } = feedPage(t, url);
    advance();
    assert.deepEqual(events, []);
  });
}

const igTimeline = (pageInfo) => {
  const connection = { edges: [], page_info: pageInfo };
  const data = { xdt_api__v1__feed__timeline__connection: connection };
  const json = { require: [{ __bbox: { result: { data } } }] };
  return `<script type="application/json">${JSON.stringify(json)}</script>`;
};

function apiPage(t, { html = "", cookie = "csrftoken=csrf-token", dtsg = "abc", fetch, url = FEEDS.instagram.homeUrl() } = {}) {
  const { window } = new JSDOM(`<html><body>${html}</body></html>`, { url, runScripts: "outside-only" });
  t.after(() => window.close());
  if (cookie) window.document.cookie = cookie;
  window.fb_dtsg = dtsg;
  const calls = [];
  window.fetch = async (input, init) => {
    calls.push({ input, init });
    return fetch ? fetch(input, init) : { status: 200, text: async () => "{}" };
  };
  const page = window.eval(`(${fetchInstagramFeedPage})`);
  return { window, calls, page };
}

test("Instagram 时间线接口按游标读取下一页，解析作品并保留完整请求参数", async t => {
  const html = igTimeline({ end_cursor: "start-cursor", has_next_page: true })
    + '<script>var q = "{\\"qeid\\":\\"17841402235911712\\"}";</script>';
  const reel = { code: "One", media_type: 2, product_type: "clips", user: { username: "alice" },
    caption: { text: " 海边 " }, like_count: 123 };
  const payload = {
    data: { xdt_api__v1__feed__timeline__connection: {
      edges: [
        { node: { media: reel } },
        { node: { media: { ...reel, code: "Story1", media_type: 1, product_type: "post", like_count: 5,
          like_and_view_counts_disabled: true } } },
        { node: { media: { ...reel, code: "Ad1", is_paid_partnership: true } } },
        { node: { suggested_users: [{ media: { ...reel, code: "Suggestion" } }] } },
        { node: { media: { code: "bad/path" } } },
        { node: { media: { ...reel, code: "One", caption: { text: "重复" } } } }
      ],
      page_info: { has_next_page: true, end_cursor: "next-cursor" }
    } }
  };
  const { calls, page } = apiPage(t, {
    html,
    fetch: async () => ({ status: 200, text: async () => JSON.stringify(payload) })
  });
  const result = await page("");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].input, "/graphql/query");
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.credentials, "include");
  assert.equal(calls[0].init.headers["Content-Type"], "application/x-www-form-urlencoded");
  assert.equal(calls[0].init.headers["X-CSRFToken"], "csrf-token");
  const body = new URLSearchParams(calls[0].init.body);
  assert.equal(body.get("av"), "17841402235911712");
  assert.equal(body.get("fb_dtsg"), "abc");
  assert.equal(body.get("jazoest"), `2${"abc".split("").reduce((sum, ch) => sum + ch.charCodeAt(0), 0)}`);
  assert.equal(body.get("doc_id"), "29740928988852688");
  assert.equal(body.get("fb_api_req_friendly_name"), "PolarisFeedRootPaginationCachedQuery_subscribe");
  const variables = JSON.parse(body.get("variables"));
  assert.equal(variables.after, "start-cursor");
  assert.equal(variables.first, 12);
  assert.equal(variables.variant, "home");
  assert.deepEqual(variables.data, {});
  assert.equal(variables.__relay_internal__pv__PolarisShortDramaEnabledrelayprovider, true);
  assert.equal(variables.__relay_internal__pv__PolarisIsMobileWebrelayprovider, false);
  assert.deepEqual(structuredClone(result), {
    ok: true,
    cursor: "next-cursor",
    hasNext: true,
    cards: [
      { key: "One", url: "https://www.instagram.com/p/One/", title: "海边", author: "alice", ad: false,
        adLabel: "", likes: 123, media: "video" },
      { key: "Story1", url: "https://www.instagram.com/p/Story1/", title: "海边", author: "alice", ad: false,
        adLabel: "", likes: -1, media: "image" },
      { key: "Ad1", url: "https://www.instagram.com/p/Ad1/", title: "海边", author: "alice", ad: true,
        adLabel: "赞助内容", likes: 123, media: "video" }
    ]
  });
});

test("Instagram 时间线接口使用传入游标，末页或异常时不抛错", async t => {
  const html = '<script>var q = "{\\"qeid\\":\\"17841402235911712\\"}";</script>';
  let payload = { data: { xdt_api__v1__feed__timeline__connection: {
    edges: [], page_info: { has_next_page: false, end_cursor: "" }
  } } };
  let { calls, page } = apiPage(t, {
    html,
    fetch: async () => ({ status: 200, text: async () => JSON.stringify(payload) })
  });
  assert.deepEqual(structuredClone(await page("given-cursor")), { ok: true, cards: [], cursor: "", hasNext: false });
  assert.equal(JSON.parse(new URLSearchParams(calls[0].init.body).get("variables")).after, "given-cursor");

  // 游标没有前进时不能当成还有下一页，避免反复请求同一页。
  payload = { data: { xdt_api__v1__feed__timeline__connection: {
    edges: [], page_info: { has_next_page: true, end_cursor: "same" }
  } } };
  ({ calls, page } = apiPage(t, {
    html,
    fetch: async () => ({ status: 200, text: async () => JSON.stringify(payload) })
  }));
  assert.deepEqual(structuredClone(await page("same")), { ok: true, cards: [], cursor: "", hasNext: false });

  ({ calls, page } = apiPage(t, {
    html,
    fetch: async () => ({ status: 403, text: async () => "forbidden" })
  }));
  assert.deepEqual(structuredClone(await page("c1")), { ok: false, error: "HTTP 403" });
  assert.equal(calls.length, 1);

  ({ calls, page } = apiPage(t, {
    html,
    fetch: async () => ({ status: 200, text: async () => JSON.stringify({ errors: [{ message: "execution error" }] }) })
  }));
  assert.deepEqual(structuredClone(await page("c1")), { ok: false, error: "execution error" });

  ({ calls, page } = apiPage(t, { html, fetch: async () => { throw new Error("offline"); } }));
  assert.deepEqual(structuredClone(await page("c1")), { ok: false, error: "请求失败" });
});

test("Instagram 时间线接口缺少令牌、游标或不在首页时不发请求", async t => {
  const html = igTimeline({ end_cursor: "start-cursor", has_next_page: true });
  for (const [name, options, cursor, expected] of [
    ["缺少令牌", { html, dtsg: "" }, "", /fb_dtsg/],
    ["缺少 CSRF", { html, cookie: "" }, "", /CSRF/],
    ["缺少用户编号", { html: "" }, "c1", /用户编号/],
    ["缺少游标", { html: "" }, "", /游标/]
  ]) {
    const { calls, page } = apiPage(t, options);
    const result = await page(cursor);
    assert.equal(result.ok, false, name);
    assert.match(result.error, expected, name);
    assert.equal(calls.length, 0, name);
  }
  const { calls, page } = apiPage(t, {
    html,
    url: "https://www.instagram.com/p/demo/"
  });
  assert.equal((await page("c1")).ok, false);
  assert.equal(calls.length, 0);
});

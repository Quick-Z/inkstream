import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { operationConfig, operationPlan, operationRule, OPERATIONS } from "../app/operations-rules.js";
import { runOperations } from "../app/operations-run.js";
import { clearLocalResidue } from "../app/local-residue.js";
import { ENTRIES } from "../app/entries.js";

const defaults = { keywords: "咖啡", limit: 2 };
const card = (id, title, icon = "#like_b", extra = "") => `<section class="note-item" data-key="${id}">
  <a class="cover" href="/search_result/${id}?xsec_token=demo"></a>${extra}
  <div class="footer"><a class="title" href="/explore/${id}">${title}</a><span class="name">小王</span>
  <span class="like-wrapper like-active"><svg class="like-icon"><use href="${icon}"></use></svg><span class="count">6</span></span></div>
</section>`;

// 只替换 Chrome 的标签页、脚本注入和时钟。实际扫描器和点赞函数在独立文档中按源码序列化运行。
function fixture(t, html, options = {}) {
  const saved = globalThis.chrome;
  const tabs = new Map();
  const queries = [], clicks = [], results = [], created = [];
  const controller = new AbortController();
  let sequence = 0;
  t.after(() => {
    for (const win of tabs.values()) win.close();
    globalThis.chrome = saved;
  });
  t.mock.method(globalThis, "setTimeout", (fn, ms, ...args) => {
    queueMicrotask(() => fn(...args));
    return 0;
  });
  globalThis.chrome = {
    tabs: {
      async create({ url, active }) {
        assert.equal(active, false);
        const key = new URL(url).searchParams.get("keyword");
        queries.push(key);
        const body = typeof html === "function" ? html(key) : html;
        const { window } = new JSDOM(body, { url, runScripts: "outside-only" });
        window.__active = active;
        window.__render = (nextUrl) => {
          const nextKey = new URL(nextUrl).searchParams.get("keyword");
          window.document.body.innerHTML = typeof html === "function" ? html(nextKey) : html;
          window.history.replaceState(null, "", nextUrl);
          window.scanned = false;
        };
        window.Element.prototype.getClientRects = function () { return this.closest("[hidden]") ? [] : [{}]; };
        window.HTMLElement.prototype.scrollIntoView = () => options.onScroll?.(window);
        window.setTimeout = (fn) => queueMicrotask(fn);
        window.document.addEventListener("click", (event) => {
          const btn = event.target.closest(".like-wrapper");
          clicks.push(btn?.closest(".note-item").dataset.key);
          if (options.onClick) options.onClick(window, btn);
          else btn.querySelector("use").setAttribute("href", "#liked");
        });
        tabs.set(++sequence, window);
        created.push(key);
        return { id: sequence };
      },
      async get(id) {
        if (!tabs.has(id)) throw new Error("No tab with id");
        const win = tabs.get(id);
        return { id, status: "complete", active: !!win.__active, url: win.location.href };
      },
      async update(id, patch) {
        if (!tabs.has(id)) throw new Error("No tab with id");
        const win = tabs.get(id);
        if (patch.url) {
          queries.push(new URL(patch.url).searchParams.get("keyword"));
          win.__render(patch.url);
        }
        if (typeof patch.active === "boolean") win.__active = patch.active;
        return { id, status: "complete", active: !!win.__active, url: win.location.href, windowId: 1 };
      },
      async remove(id) { tabs.get(id).close(); tabs.delete(id); }
    },
    windows: { update: async () => {} },
    scripting: {
      async executeScript({ target, world, func, args }) {
        assert.equal(world, "ISOLATED");
        const win = tabs.get(target.tabId);
        const documentId = `doc-${target.tabId}`;
        if (win.scanned) assert.deepEqual(target.documentIds, [documentId]);
        win.scanned = true;
        options.beforeInject?.(win, args[1], controller);
        const result = await win.eval(`(${func})`)(...structuredClone(args));
        if (func === OPERATIONS.xhs.scan) options.afterScan?.(win, controller);
        return [{ documentId, result: structuredClone(result) }];
      }
    }
  };
  const runPlan = (rules, preview = false, approved = null, adapters = OPERATIONS) => runOperations({
    rules, preview, approved, signal: controller.signal, loginWaitMs: options.loginWaitMs ?? 0,
    onStatus() {}, onResult(item) { results.push(item); options.onResult?.(item, controller); }
  }, adapters);
  const run = (rule = {}, preview, approved) => runPlan([{ platform: "xhs", ...operationRule({ ...defaults, ...rule }) }], preview, approved);
  return { run, runPlan, clicks, results, queries, created, tabs };
}

test("运营入口和适配器一致，关键词去重并保留短语，空词和越界上限不启动", () => {
  assert.deepEqual(ENTRIES.find((e) => e.key === "operations").plats, Object.keys(OPERATIONS));
  assert.deepEqual(operationRule({ ...defaults, keywords: " abc，ＡＢＣ、x y\n咖啡,咖啡 ", exclude: "团购、抽奖" }),
    { ...defaults, keywords: ["abc", "x y", "咖啡"], exclude: ["团购", "抽奖"] });
  for (const limit of [0, 1.5, -2, "", 21, "abc"]) assert.throws(() => operationRule({ ...defaults, limit }));
  for (const keywords of [" 、， ", "x".repeat(51), Array.from({ length: 11 }, (_, i) => i).join(",")]) {
    assert.throws(() => operationRule({ ...defaults, keywords }));
  }
  const restored = operationConfig({ platform: "xhs", ...defaults });
  assert.deepEqual(operationPlan(restored)[0], { platform: "xhs", keywords: ["咖啡"], exclude: [], limit: 2 });
});

test("多个平台共用默认规则、部分覆盖、恢复跟随和持久化往返", () => {
  const adapters = { ...OPERATIONS, second: { label: "测试平台" } };
  const config = operationConfig({ defaults: { ...defaults, exclude: "抽奖" } }, adapters);
  assert.equal(config.platforms.second.enabled, false);
  config.platforms.second.enabled = true;
  assert.deepEqual(operationPlan(config, adapters).map((r) => r.keywords), [["咖啡"], ["咖啡"]]);
  config.platforms.second = { enabled: true, useDefault: false, custom: { keywords: "茶", exclude: "", limit: "7" } };
  config.defaults.keywords = "手冲";
  let rules = operationPlan(operationConfig(JSON.parse(JSON.stringify(config)), adapters), adapters);
  assert.deepEqual(rules.map((r) => [r.platform, r.keywords, r.exclude, r.limit]), [
    ["xhs", ["手冲"], ["抽奖"], 2], ["second", ["茶"], [], 7]
  ]);
  config.platforms.second.useDefault = true;
  rules = operationPlan(config, adapters);
  assert.deepEqual(rules.map((r) => r.keywords), [["手冲"], ["手冲"]]);
  assert.equal(config.platforms.second.custom.keywords, "茶");
  config.defaults.keywords = "";
  assert.throws(() => operationPlan(config, adapters), /默认规则/);
  config.platforms.xhs.enabled = false;
  config.platforms.second.useDefault = false;
  assert.equal(operationPlan(config, adapters).length, 1, "所有开启的平台使用独立规则时默认规则可留空");
  config.platforms.second.enabled = false;
  assert.throws(() => operationPlan(config, adapters), /开启/);
});

test("多平台预览范围按平台保存，同编号、同标题也不能跨平台替换", async (t) => {
  const adapters = { ...OPERATIONS, second: { ...OPERATIONS.xhs, label: "模拟平台" } };
  const config = operationConfig({ defaults, platforms: { second: { enabled: true } } }, adapters);
  const plan = operationPlan(config, adapters);
  const demo = fixture(t, card("a", "咖啡店"));
  assert.equal(await demo.runPlan(plan, true, null, adapters), 2);
  assert.deepEqual(demo.results.map((item) => item.platform), ["xhs", "second"]);
  const approved = new Map([["second", new Map([["a", "咖啡店"]])]]);
  assert.equal(await demo.runPlan(plan, false, approved, adapters), 1);
  assert.equal(demo.results.at(-1).platform, "second");
  assert.deepEqual(demo.clicks, ["a"]);
});

test("自动点赞只按标题匹配，跨关键词去重，排除广告、排除词、已赞和未知状态，共用一次上限", async (t) => {
  const demo = fixture(t, (kw) => kw === "咖啡" ? [
    card("other", "推荐", "#like", "<span>咖啡</span>"), card("ad", "咖啡机", "#like", "<span>广告</span>"),
    card("omit", "咖啡团购"), card("liked", "咖啡豆", "#liked"), card("unknown", "咖啡店", "#something"),
    card("hot", "咖啡入门")
  ].join("") : card("hot", "咖啡入门") + card("iced", "ＩＣＥＤ Latte", "#like") + card("extra", "Iced Latte"));
  assert.equal(await demo.run({ keywords: "咖啡,iced latte", exclude: "团购" }), 2);
  assert.deepEqual(demo.queries, ["咖啡", "iced latte"]);
  assert.deepEqual(demo.created, ["咖啡"]);
  assert.deepEqual(demo.clicks, ["hot", "iced"]);
  assert.deepEqual(demo.results.map((r) => r.status), ["skipped", "skipped", "skipped", "skipped", "liked", "liked"]);
  assert.equal(demo.results.at(-1).url, "https://www.xiaohongshu.com/explore/iced?xsec_token=demo");
  assert.equal(demo.tabs.size, 0);
});

test("预览不点击，执行时不会用新帖子或同编号改标题的帖子补足", async (t) => {
  let preview = true;
  const demo = fixture(t, () => preview ? card("a", "咖啡店") + card("b", "咖啡馆") :
    card("new", "咖啡打卡") + card("a", "咖啡店改名") + card("b", "咖啡馆"));
  assert.equal(await demo.run({}, true), 2);
  assert.deepEqual(demo.clicks, []);
  const approved = new Map([["xhs", new Map(demo.results.map((r) => [r.key, r.title]))]]);
  preview = false;
  assert.equal(await demo.run({}, false, approved), 1);
  assert.deepEqual(demo.clicks, ["b"]);
});

test("点击前重查卡片，跳过被替换的标题、隐藏按钮、已按下的按钮、多个帖子链接和站外地址", async (t) => {
  const demo = fixture(t, card("a", "咖啡 A") + card("b", "咖啡 B") + card("c", "咖啡 C") +
    card("d", "咖啡 D", "#like", '<a href="/explore/foreign"></a>') +
    card("e", "咖啡 E").replace("/search_result/", "https://fake.xiaohongshu.com/search_result/"), {
    afterScan({ document }) {
      document.querySelector(".title").textContent = "茶";
      document.querySelector('[data-key="b"] .like-wrapper').hidden = true;
      document.querySelector('[data-key="c"] .like-wrapper').setAttribute("aria-pressed", "true");
    }
  });
  assert.equal(await demo.run(), 0);
  assert.deepEqual(demo.clicks, []);
});

test("搜索页要求登录或安全验证时停止，保留页面，不继续下一个词", async (t) => {
  for (const cls of ["login-modal", "captcha-container"]) {
    const wall = cls === "login-modal"
      ? '<div class="reds-modal reds-modal-open login-modal"><div class="login-container">登录后查看搜索结果 可用扫码</div></div>'
      : `<div class="${cls}"></div>`;
    const demo = fixture(t, wall + card("a", "咖啡"));
    await assert.rejects(demo.run({ keywords: "咖啡、猫" }), /登录|验证/);
    assert.deepEqual(demo.queries, ["咖啡"]);
    assert.equal(demo.tabs.size, 1);
    assert.deepEqual(demo.clicks, []);
  }
});

test("登录弹窗出现时复用同一搜索页等待扫码，登录后自动继续", async (t) => {
  let guards = 0;
  const demo = fixture(t, '<div class="reds-modal reds-modal-open login-modal"><div class="login-container">登录后查看搜索结果 可用扫码</div></div>' + card("a", "咖啡店"), {
    loginWaitMs: 3000,
    beforeInject(win, action) {
      if (action === "guard" && ++guards === 2) win.document.querySelector(".login-modal")?.remove();
    }
  });
  assert.equal(await demo.run(), 1);
  assert.equal(demo.created.length, 1);
  assert.equal(demo.tabs.size, 0);
  assert.deepEqual(demo.clicks, ["a"]);
});

test("搜索页换词或刷新就停，不在新页面点击", async (t) => {
  const demo = fixture(t, card("a", "咖啡"), {
    afterScan(win) { win.history.replaceState(null, "", "?keyword=茶"); }
  });
  await assert.rejects(demo.run(), /搜索页已切换/);
  assert.deepEqual(demo.clicks, []);
  assert.equal(demo.tabs.size, 1);
  const refreshed = fixture(t, card("b", "咖啡豆"), {
    beforeInject(_win, action) { if (action === "like") throw new Error("No document with id doc-1"); }
  });
  await assert.rejects(refreshed.run(), /搜索页已关闭或刷新/);
  assert.deepEqual(refreshed.clicks, []);
});

test("页面未确认或显示限制时不重试，也不继续下一条", async (t) => {
  for (const warning of [false, true]) {
    const demo = fixture(t, card("a", "咖啡 A") + card("b", "咖啡 B"), {
      onClick(win, btn) {
        if (!warning) return;
        btn.querySelector("use").setAttribute("href", "#liked");
        win.document.body.insertAdjacentHTML("beforeend", '<div class="reds-toast">操作频繁</div>');
      }
    });
    await assert.rejects(demo.run(), warning ? /操作受限/ : /未确认/);
    assert.deepEqual(demo.clicks, ["a"]);
    assert.equal(demo.results[0].status, "failed");
  }
});

test("手动停止后不会点击下一条，收起本次搜索页", async (t) => {
  const demo = fixture(t, card("a", "咖啡 A") + card("b", "咖啡 B"), {
    onResult(_item, controller) { controller.abort(); }
  });
  await assert.rejects(demo.run(), { name: "AbortError" });
  assert.deepEqual(demo.clicks, ["a"]);
  assert.equal(demo.tabs.size, 0);
});

test("运营页预览、取消、确认、改词和清理，结果不写入本地设置", async (t) => {
  const html = readFileSync(new URL("../app/operations.html", import.meta.url), "utf8");
  const { window } = new JSDOM(html, { url: "http://localhost/app/operations.html" });
  const { document, localStorage, Option, Node } = window;
  const values = { document, window, localStorage, Option, Node, navigator: { locks: { request: (_k, _opts, fn) => fn({}) } } };
  for (const [key, value] of Object.entries(values)) {
    const prev = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => prev ? Object.defineProperty(globalThis, key, prev) : delete globalThis[key]);
  }
  t.after(() => window.close());
  const demo = fixture(t, card("a", "咖啡店") + card("b", "咖啡豆", "#liked"));
  OPERATIONS.second = { ...OPERATIONS.xhs, label: "模拟平台", enabledByDefault: false };
  t.after(() => { delete OPERATIONS.second; });
  const $ = (selector) => document.querySelector(selector);
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  await import("../app/operations.js");
  assert.ok($(".topbar > .doc-meta #save-state"));
  assert.ok($(".topbar > .top-actions #btn-settings"));
  assert.ok($(".op-controls.card #defaults") && $(".op-controls.card #platforms"));
  assert.ok($(".op-results.card #results"));
  assert.equal($("#op-welcome").hidden, false);
  const keywords = $('#defaults [name="keywords"]');
  const change = (el, value) => { el.value = value; el.dispatchEvent(new window.Event("input", { bubbles: true })); };
  assert.equal($('#defaults [name="limit"]').value, "5");
  $("#start").click();
  assert.match($("#live").textContent, /关键词/);
  assert.equal($("#op-welcome").hidden, true);
  change(keywords, "咖啡");
  assert.equal($("#op-welcome").hidden, false);
  const second = $('#platforms [data-id="second"]');
  assert.equal(second.querySelector("input").checked, false);
  $("#toggle-all").click();
  assert.match($("#total").textContent, /2 个平台.*10 条/);
  $(".op-edit").click();
  assert.equal($('.modal [name="keywords"]').value, "咖啡");
  change($('.modal [name="keywords"]'), "独立词");
  $('.modal [data-id="save"]').click();
  await tick();
  change(keywords, "咖啡、奶茶");
  assert.equal($(".op-source").textContent, "独立规则");
  assert.equal($(".op-summary").textContent, "独立词");
  assert.equal(second.querySelector(".op-summary").textContent, "咖啡、奶茶");
  assert.equal($("#use-defaults").hidden, false);
  $("#use-defaults").click();
  assert.equal($(".op-summary").textContent, "咖啡、奶茶");
  second.querySelector("input").click();
  assert.match($("#total").textContent, /1 个平台.*5 条/);
  $(".op-edit").click();
  assert.equal($('.modal [name="keywords"]').value, "独立词");
  $('.modal [data-id="cancel"]').click();
  await tick();
  change(keywords, "咖啡");
  $("#preview").click();
  await tick();
  assert.match($("#start").textContent, /预览中的 1 条/);
  assert.ok($("#start svg"));
  assert.equal($("#start").title, $("#start-label").textContent);
  assert.equal($("#op-welcome").hidden, true);
  assert.equal($("#results").children.length, 2);
  $('#filters [data-filter="matched"]').click();
  assert.equal(document.querySelectorAll("#results li:not([hidden])").length, 1);
  $('#filters [data-filter="all"]').click();
  assert.equal(document.querySelectorAll("#results li:not([hidden])").length, 2);
  assert.deepEqual(demo.clicks, []);
  $("#start").click();
  $('.modal [data-id="cancel"]').click();
  await tick();
  assert.deepEqual(demo.queries, ["咖啡"]);
  $("#start").click();
  $('.modal [data-id="like"]').click();
  await tick();
  assert.deepEqual(demo.clicks, ["a"]);
  assert.match($("#live").textContent, /已点赞 1 条/);
  assert.doesNotMatch(localStorage.getItem("inkstream:operations"), /咖啡店|xsec_token/);
  $("#preview").click();
  await tick();
  change(keywords, "茶");
  assert.equal($("#results").children.length, 0);
  assert.equal($("#op-welcome").hidden, false);
  assert.equal($("#start").textContent, "开始点赞");
  await tick();
  // 另一个页面刚保存了平台规则，本页随后的关键词输入不能覆盖它。
  const fromAnotherTab = JSON.parse(localStorage.getItem("inkstream:operations"));
  fromAnotherTab.platforms.second = { enabled: false, useDefault: false, custom: { keywords: "别处修改", exclude: "", limit: "4" } };
  localStorage.setItem("inkstream:operations", JSON.stringify(fromAnotherTab));
  change(keywords, "咖啡豆");
  await tick();
  assert.equal(second.querySelector(".op-summary").textContent, "别处修改");
  clearLocalResidue("all");
  assert.equal(localStorage.getItem("inkstream:operations"), null);
});

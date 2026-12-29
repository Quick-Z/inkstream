import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { setupDom } from "./helpers/dom.js";

setupDom();
const { createPushPanel } = await import("../app/push-panel.js");
const { paintDeliveryTag } = await import("../app/push-options.js");
const { frequentPlatforms, readPreferences } = await import("../app/push-platforms.js");
const $ = selector => document.querySelector(selector);

test("平台按同类推送次数和最近使用排序，忽略排队目标与未知平台", () => {
  const job = (kind, ...ids) => ({ doc: { kind }, platforms: ids.map(id => ({ id, status: id === "q" ? "queued" : "done" })) });
  const history = [job("video", "v"), job("article", "a", "q", "b", "unknown"), job("article", "c", "b")];
  assert.deepEqual(frequentPlatforms(history, "article", ["a", "b", "c", "q", "v"]), ["b", "a", "c"]);
  localStorage.setItem("bad", JSON.stringify({ pins: ["a", "a", "v"], groups: [{ name: "组", ids: ["b", "v"], publish: true }, null] }));
  assert.deepEqual(readPreferences("bad", ["a", "b"]), { pins: ["a"], groups: [{ name: "组", ids: ["b"] }] });
});

for (const [page, kind] of [["editor", "article"], ["photo", "photo"], ["video", "video"]]) {
  test(`${kind}：展开、详情、固定、保存及应用组合，保留实时推送方式，删除不改选择`, async t => {
    t.mock.method(globalThis, "setInterval", () => 0);
    globalThis.MutationObserver = globalThis.window.MutationObserver;
    globalThis.requestAnimationFrame = fn => setTimeout(fn, 0);
    document.body.innerHTML = `<div id="push-modal" class="hidden"><div class="modal"><div class="modal-body">
      <div class="platform-head"><span></span><button id="btn-toggle-all"></button></div><ul id="platform-list"></ul>
      </div><div class="modal-actions"><button id="start"></button></div><div id="sum"></div></div></div>`;
    const els = { pushModal: $("#push-modal"), platformList: $("ul"), btnStartPush: $("#start"), pushSummary: $("#sum"), btnToggleAll: $("#btn-toggle-all") };
    const ids = ["a", "b", "c", "d", "instagram_video", "e"];
    const selected = new Set(["a", "b"]);
    let publish = false, locked = false;
    const delivery = id => publish && id === "a" ? "直接发布" : "存草稿";
    const panel = createPushPanel({ page, els, state: {}, platforms: ids.map(id => ({ id, name: id })),
      getDoc: () => ({ id: "doc", title: "标题" }), getRawTitle: () => "标题", getSelected: () => [...selected],
      getDelivery: page === "video" ? undefined : delivery, isDisabled: id => locked && id === "b",
      setSelected: (id, on) => on ? selected.add(id) : selected.delete(id), toast() {},
      renderPlatformList() {
        els.platformList.innerHTML = ids.map(id => `<li data-id="${id}" class="platform-item"><input type="checkbox"><div class="platform-info"><div class="platform-name">${id}</div><div class="platform-desc">说明</div></div><div data-role="status"></div></li>`).join("");
        for (const row of els.platformList.children) {
          if (page !== "video") paintDeliveryTag(row, delivery(row.dataset.id));
          row.addEventListener("click", () => assert.fail("操作不应触发整行勾选"));
        }
        panel.refreshSelection();
      }
    });
    panel.open();
    await setImmediate();
    assert.equal($("#start").textContent, "保存 2 份草稿");
    assert.equal($('[data-id="e"]').hidden, true);
    $(".pp-toggle").click();
    assert.equal($('[data-id="e"]').hidden, false);
    assert.equal($(".pp-toggle").getAttribute("aria-expanded"), "true");
    $('[data-id="e"] .pp-detail').click();
    assert.equal($('[data-id="e"] .platform-desc').hidden, false);
    $('[data-id="e"] .pp-pin').click();
    assert.equal($("ul").firstElementChild.dataset.id, "e");
    assert.equal(document.activeElement, $(".pp-pin"));
    $(".pp-toggle").click();
    assert.equal($(".pp-toggle").getAttribute("aria-expanded"), "false");
    assert.equal($('[data-id="e"]').hidden, false);
    $(".pp-save").click();
    $(".pp-input").value = "日常";
    $('button[data-id="save"]').click();
    await setImmediate();
    assert.deepEqual(JSON.parse(localStorage.getItem(`inkstream:push-platforms:${kind}`)), { pins: ["e"], groups: [{ name: "日常", ids: ["a", "b"] }] });
    selected.clear();
    selected.add("instagram_video");
    publish = locked = true;
    panel.refreshSelection();
    if (page === "video") assert.match($("#start").textContent, /待确认/);
    $(".pp-apply").click();
    assert.deepEqual([...selected], ["a"]);
    assert.equal($("#start").textContent, page === "video" ? "保存 1 份草稿" : "确认发布 · 1 个公开");
    $(".pp-delete").click();
    $('button[data-id="delete"]').click();
    await setImmediate();
    assert.equal($(".pp-apply"), null);
    assert.deepEqual([...selected], ["a"]);
    panel.toggleAll();
    for (const id of selected) assert.equal($(`[data-id="${id}"]`).hidden, false);
    assert.equal(selected.size, ids.length - 1);
    panel.toggleAll();
    assert.equal(selected.size, 0);
    assert.equal($("#start").disabled, true);
    assert.equal($(".pp-more").hidden, false);
    panel.close();
  });
}

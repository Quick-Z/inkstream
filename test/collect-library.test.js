import test from "node:test";
import assert from "node:assert/strict";
import { setupDom } from "./helpers/dom.js";
import {
  changeLibrary, readLibrary, COLLECT_LIBRARY_KEY, cleanCollectLibraryRaw, mergeCollectLibraryRaw,
  CONVERTED_KEY, rememberConverted, readConverted, conversionLinks, clearConvertedKindRaw, replaceLibraryIds
} from "../app/collect-library.js";
import { usageByRecord, matchesUsage, matchesLibrary, paintUsage } from "../app/collect-usage.js";
import { MAX_ENTRIES } from "../shared/push-history.js";

setupDom();
test.beforeEach(() => localStorage.clear());
test.after(() => globalThis.window.close());

test("收藏、合集的逐条与多选操作只改指定编号，移动不影响其他合集", () => {
  changeLibrary({ action: "favorite", ids: ["a", "b", "b"] });
  const origin = changeLibrary({ action: "create", name: "  夏日   美食  ", ids: ["a", "b", "c"] }).groups[0];
  const target = changeLibrary({ action: "create", name: "周末", ids: ["a"] }).groups[1];
  const third = changeLibrary({ action: "create", name: "古城", ids: ["b"] }).groups[2];
  assert.equal(origin.name, "夏日 美食");
  assert.throws(() => changeLibrary({ action: "create", name: "  " }), /合集名称/);
  assert.throws(() => changeLibrary({ action: "rename", groupId: origin.id, name: "周末 " }), /同名/);
  assert.throws(() => changeLibrary({ action: "move", from: origin.id, groupId: origin.id }), /不同/);
  changeLibrary({ action: "rename", groupId: origin.id, name: "小吃" });
  changeLibrary({ action: "move", ids: ["b", "c", "d"], from: origin.id, groupId: target.id });
  changeLibrary({ action: "remove", ids: ["a", "b"], groupId: target.id });
  changeLibrary({ action: "add", ids: ["b", "b"], groupId: third.id });
  changeLibrary({ action: "unfavorite", ids: ["b"] });
  const library = readLibrary();
  assert.deepEqual([...library.favorites], ["a"]);
  assert.deepEqual(library.groups.map((g) => [g.name, ...g.ids]), [["小吃", "a"], ["周末", "c"], ["古城", "b"]]);
  assert.ok(matchesLibrary({ id: "a", kind: "post", imageCount: 1 }, { favorite: true, kind: "photo", group: origin.id }, library, new Map()));
  assert.ok(!matchesLibrary({ id: "a", kind: "post", videoCount: 1 }, { kind: "photo" }, library, new Map()));
  changeLibrary({ action: "delete", groupId: origin.id });
  assert.deepEqual([...readLibrary().favorites], ["a"]);
  changeLibrary({ action: "create", name: "新选题", from: target.id, ids: ["c", "x"] });
  assert.deepEqual(readLibrary().groups.map((g) => [...g.ids]), [[], ["b"], ["c"]]);
  changeLibrary({ action: "forget", ids: ["a", "c"] });
  assert.deepEqual(readLibrary().groups.map((g) => [...g.ids]), [[], ["b"], []]);
  assert.equal(readLibrary().favorites.size, 0);
});

test("备份去掉未导出的素材、非法数据、重复成员和未知字段，恢复沿用本机同名合集并合并换号记录", () => {
  const raw = JSON.stringify({
    favorites: ["old", "trash", "<bad>", "__proto__", "old", "constructor"],
    groups: [{ id: "trip", name: "  春游 ", ids: ["old", "extra", "trash", "old"], body: "原文" },
      { id: "empty", name: "以后再写", ids: [] }, { id: "oops", name: " " }, { id: "<bad>", name: "错误" }], video: "视频"
  });
  assert.equal(cleanCollectLibraryRaw("{broken"), null);
  assert.equal(cleanCollectLibraryRaw("[]"), null);
  const incoming = cleanCollectLibraryRaw(raw, new Set(["old", "extra"]));
  assert.deepEqual(JSON.parse(incoming), {
    favorites: ["old"], groups: [{ id: "trip", name: "春游", ids: ["old", "extra"] }, { id: "empty", name: "以后再写", ids: [] }]
  });
  const local = JSON.stringify({ favorites: ["local"], groups: [{ id: "mine", name: "春游", ids: ["local"] }] });
  const merged = mergeCollectLibraryRaw(local, incoming, new Set(["old"]), new Map([["old", "kept"]]));
  assert.deepEqual(JSON.parse(merged), {
    favorites: ["local", "kept"], groups: [{ id: "mine", name: "春游", ids: ["local", "kept"] }, { id: "empty", name: "以后再写", ids: [] }]
  });
  assert.equal(mergeCollectLibraryRaw(merged, merged), merged);
  localStorage.setItem(COLLECT_LIBRARY_KEY, "{broken");
  assert.throws(() => changeLibrary({ action: "favorite", ids: ["keep"] }), /无法读取/);
  assert.equal(localStorage.getItem(COLLECT_LIBRARY_KEY), "{broken");
});

test("旧版映射可追加多个同类文稿，去重、换号和按类清理后仍保留其他文稿", () => {
  localStorage.setItem(CONVERTED_KEY, JSON.stringify({ c: { article: { id: "a1", at: 1 }, photo: { id: "p1", at: 2 } } }));
  rememberConverted("c", "article", "a2", 3);
  rememberConverted("c", "article", "a2", 4);
  rememberConverted(["d", "c"], "article", "a3", 5);
  changeLibrary({ action: "create", name: "合集", ids: ["c"] });
  changeLibrary({ action: "favorite", ids: ["c"] });
  assert.deepEqual(conversionLinks(readConverted().c).map((x) => x.id), ["a3", "a2", "p1", "a1"]);
  replaceLibraryIds(new Map([["c", "d"]]));
  assert.deepEqual([...readLibrary().groups[0].ids], ["d"]);
  assert.deepEqual([...readLibrary().favorites], ["d"]);
  assert.equal(readConverted().c, undefined);
  assert.deepEqual(conversionLinks(readConverted().d).map((x) => x.id), ["a3", "a2", "p1", "a1"]);
  const raw = clearConvertedKindRaw(localStorage.getItem(CONVERTED_KEY), "article");
  assert.deepEqual(conversionLinks(JSON.parse(raw).d), [{ kind: "photo", id: "p1", at: 2 }]);
  assert.equal(clearConvertedKindRaw(raw, "photo"), null);
});

test("使用记录按类型与编号关联，可恢复多来源、旧编号与回收站文稿，避免同链接旧版和视频串稿", () => {
  const items = [{ id: "c", url: "https://example.org/c" }, { id: "d" }, { id: "video" }];
  const docs = [
    { kind: "article", id: "a", title: "<第一篇>", sources: [{ id: "old", url: items[0].url }], at: 1 },
    { kind: "article", id: "b", title: "第二篇", sources: [{ id: "c" }, { id: "d" }], at: 2 },
    { kind: "photo", id: "b", title: "已删", sources: [{ id: "c" }], at: 3, deleted: true },
    { kind: "article", id: "trash", sources: [{ id: "older", url: items[0].url }] }
  ];
  const converted = { c: { article: { id: "b", at: 2 }, photo: { id: "gone", at: 4 } } };
  const history = [
    { id: "one", doc: { kind: "article", id: "b" }, platforms: [
      { id: "x", status: "done", published: true }, { id: "wechat_photo", status: "done" },
      { id: "instagram", status: "done", waiting: true }, { id: "wechat", status: "done", saved: false, warning: "请补封面" },
      { id: "csdn", status: "error", interrupted: true }, { id: "zhihu", status: "error", published: true, message: "<img src=x>" }
    ] },
    { id: "two", doc: { id: "a" }, platforms: [{ id: "x", status: "done", waiting: true }] },
    { id: "three", doc: { id: "b" }, platforms: [{ id: "x", status: "done", published: true }] },
    { id: "four", doc: { id: "video-draft", kind: "video" }, platforms: [{ id: "xhs_video", status: "done" }] }
  ];
  const usage = usageByRecord(items, { docs, converted, history, trash: [{ id: "older" }],
    video: { file: { name: "海边" }, source: { collectId: "video" } } });
  const hit = usage.get("c");
  assert.equal(hit.docs.length, 3);
  assert.deepEqual(hit.counts, { published: 1, draft: 1, waiting: 2, needsInfo: 1, uncertain: 1, error: 1 });
  assert.equal(usage.get("d").docs.length, 1);
  assert.equal(usage.get("d").counts.waiting, 1);
  assert.equal(usage.get("video").videos[0].title, "海边");
  assert.ok(matchesUsage(usage.get("video"), "noHistory"));
  assert.ok(!matchesUsage(usage.get("video"), "unused"));
  assert.ok(matchesUsage(hit, "converted"));
  assert.ok(matchesUsage(hit, "draft"));
  assert.ok(matchesUsage(hit, "published"));
  assert.ok(matchesUsage(undefined, "unused"));
  const box = document.createElement("details");
  paintUsage(box, hit);
  assert.equal(box.querySelectorAll("[data-doc]").length, 2);
  assert.equal(box.querySelector("img"), null);
  assert.match(box.textContent, /<第一篇>/);
  assert.match(box.textContent, /结果待核实/);
  assert.match(box.textContent, /需补封面/);
  assert.match(box.textContent, /最近 60 条/);
});

test("视频以独立文件编号区分当前视频和曾经使用过的视频，同名旧回执不计入", () => {
  const items = [{ id: "source1" }, { id: "source2" }];
  const history = [undefined, "video1", "video2"].map((videoId, i) => ({
    id: `job${i}`, doc: { id: "video-draft", kind: "video", videoId, title: "拍摄现场" },
    platforms: [{ id: "xhs_video", status: "done", published: i === 1 }]
  }));
  rememberConverted("source1", "video", "video1");
  const usage = usageByRecord(items, { converted: readConverted(), history,
    video: { source: { collectId: "source2" }, file: { name: "拍摄现场", editId: "video2" } } });
  assert.deepEqual(usage.get("source1").counts, { published: 1 });
  assert.deepEqual(usage.get("source2").counts, { draft: 1 });
  assert.equal(usage.get("source1").videos[0].deleted, true);
  const box = document.createElement("details");
  paintUsage(box, usage.get("source2"));
  assert.match(box.textContent, /小红书视频/);
  assert.ok(box.querySelector('[data-doc="video2"]'));
});

test("推送历史只统计保留范围内的回执，重试沿用、清空与淘汰均不改变转稿事实", () => {
  const item = { id: "c" };
  const docs = [{ kind: "article", id: "a", sources: [item] }];
  const receipt = { id: "push", doc: { id: "a", kind: "article" }, platforms: [{ id: "x", status: "done", published: true }] };
  const find = (history) => usageByRecord([item], { docs, history }).get("c");
  const retry = { ...receipt, id: "retry", retryOf: "push", platforms: [{ ...receipt.platforms[0], carried: true }] };
  assert.equal(find([retry, receipt]).counts.published, 1);
  const newer = Array.from({ length: MAX_ENTRIES }, (_, i) => ({ id: `job-${i}`, doc: { id: "other" } }));
  for (const history of [[], [...newer, receipt]]) {
    const hit = find(history);
    assert.equal(hit.docs.length, 1);
    assert.ok(matchesUsage(hit, "converted"));
    assert.ok(matchesUsage(hit, "noHistory"));
    assert.ok(!matchesUsage(hit, "published"));
    assert.ok(!matchesUsage(hit, "unused"));
  }
});

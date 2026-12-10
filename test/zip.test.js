import { test } from "node:test";
import assert from "node:assert/strict";
import { makeZip } from "../shared/zip.js";
import { openZip } from "../shared/unzip.js";

test("makeZip → openZip 来回一趟内容不变", async () => {
  const bin = new Uint8Array([0, 1, 2, 250, 255]);
  const blob = await makeZip([
    { name: "article.md", data: "# 墨川\n正文" },
    { name: "images/a.bin", data: bin },
    { name: "b.txt", blob: new Blob(["blob 内容"]) }
  ]);
  const zip = await openZip(new Uint8Array(await blob.arrayBuffer()));
  const names = zip.names().sort();
  assert.deepEqual(names, ["article.md", "b.txt", "images/a.bin"]);
  assert.equal(await zip.text("article.md"), "# 墨川\n正文");
  assert.equal(await zip.text("b.txt"), "blob 内容");
  assert.equal(zip.has("ARTICLE.md"), true);
  assert.equal(await zip.read("missing"), null);
  assert.deepEqual([...new Uint8Array(await zip.read("images/a.bin"))], [...bin]);
});

test("openZip 拒绝不是 zip 的数据", async () => {
  await assert.rejects(() => openZip(new TextEncoder().encode("hello")));
});

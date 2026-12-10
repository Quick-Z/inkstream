/** 照片封面的几何（app/cover-photo-render.js）：格子、裁切、文字位置，都不需要真画 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  backgroundColor,
  COVER_W,
  COVER_H,
  normalizePhotoStyle,
  defaultLayoutFor,
  layoutSlots,
  cellRects,
  coverPlacement,
  textLayout,
  meanLuminance,
  gridParts,
  shadowVector,
  rgba,
  TEXT_SIDE_PAD
} from "../app/cover-photo-render.js";

const style = (o = {}) => normalizePhotoStyle({ ...o });

test("normalizePhotoStyle：旧版存的上 / 中 / 下、白 / 黑能读回来", () => {
  const s = normalizePhotoStyle({ textPos: "bottom", textColor: "white" });
  assert.equal(s.textPos, "b");
  assert.equal(s.textColor, "#ffffff");
});

test("normalizePhotoStyle：坏值回默认、范围收紧", () => {
  const s = normalizePhotoStyle({ layout: "9x9", gap: 999, radius: -5, textSize: "abc", textPos: "left", text: "x".repeat(80) });
  assert.equal(s.layout, "1x3");
  assert.equal(s.gap, 48);
  assert.equal(s.radius, 0);
  assert.equal(s.textSize, 40);
  assert.equal(s.textPos, "c");
  assert.equal(s.text.length, 60);
  assert.equal(normalizePhotoStyle({ text: "1\n2\n3\n4" }).text, "1\n2\n3", "主标题最多 3 行");
  assert.equal(normalizePhotoStyle({ textColor: "#ABCDEF" }).textColor, "#ABCDEF");
  assert.equal(normalizePhotoStyle({ textColor: "red" }).textColor, "auto");
  assert.equal(normalizePhotoStyle({ shadowBlur: 999, shadowOpacity: -1, shadowColor: "nope" }).shadowBlur, 80);
  assert.equal(normalizePhotoStyle({ shadowOpacity: -1 }).shadowOpacity, 0);
  assert.equal(normalizePhotoStyle({ shadowColor: "nope" }).shadowColor, "#000000");
  assert.deepEqual(normalizePhotoStyle(null), normalizePhotoStyle(undefined));
});

test("张数 → 默认版式", () => {
  assert.equal(defaultLayoutFor(2), "1x2");
  assert.equal(defaultLayoutFor(3), "1x3");
  assert.equal(defaultLayoutFor(4), "2x2");
  assert.equal(defaultLayoutFor(8), "2x2");
  assert.equal(defaultLayoutFor(9), "3x3");
  assert.equal(layoutSlots("3x3"), 9);
});

test("单图：满版 / 白边 / 拍立得", () => {
  assert.deepEqual(cellRects(style({ frame: "full" }), 1), [{ x: 0, y: 0, w: COVER_W, h: COVER_H }]);
  const [b] = cellRects(style({ frame: "border", frameWidth: 40 }), 1);
  assert.deepEqual(b, { x: 40, y: 40, w: COVER_W - 80, h: COVER_H - 80 });
  const [p] = cellRects(style({ frame: "polaroid", frameWidth: 40 }), 1);
  assert.equal(p.x, 40);
  assert.ok(COVER_H - (p.y + p.h) > 40 * 3, "拍立得底边比其他三边宽");
});

test("拼图格子：铺满画布、间距一致、不重叠", () => {
  for (const [layout, n] of [["1x2", 2], ["1x3", 3], ["2x2", 4], ["3x3", 9]]) {
    for (const outer of [true, false]) {
      const s = style({ layout, gap: 12, outer });
      const cells = cellRects(s, n);
      assert.equal(cells.length, n);
      const m = outer ? 12 : 0;
      const right = Math.max(...cells.map((c) => c.x + c.w));
      const bottom = Math.max(...cells.map((c) => c.y + c.h));
      assert.ok(Math.abs(right - (COVER_W - m)) < 1e-6, `${layout} 右边距`);
      assert.ok(Math.abs(bottom - (COVER_H - m)) < 1e-6, `${layout} 下边距`);
      assert.ok(Math.abs(cells[0].x - m) < 1e-6 && Math.abs(cells[0].y - m) < 1e-6);
      cells.forEach((a, i) =>
        cells.forEach((b, j) => {
          if (i >= j) return;
          const overlap = a.x < b.x + b.w - 1e-6 && b.x < a.x + a.w - 1e-6 && a.y < b.y + b.h - 1e-6 && b.y < a.y + a.h - 1e-6;
          assert.ok(!overlap, `${layout} 第 ${i} 和 ${j} 格重叠`);
        })
      );
    }
  }
});

test("coverPlacement：铺满格子、居中、取景偏移和缩放", () => {
  const cell = { x: 100, y: 200, w: 300, h: 100 };
  const img = { width: 400, height: 400 };
  const mid = coverPlacement(img, cell);
  assert.equal(mid.w, 300);
  assert.equal(mid.h, 300);
  assert.equal(mid.x, 100);
  assert.equal(mid.y, 200 - 100);
  assert.equal(mid.spareX, 0);
  assert.equal(mid.spareY, 200);
  const top = coverPlacement(img, cell, { fy: 0 });
  assert.equal(top.y, 200);
  const zoomed = coverPlacement(img, cell, { zoom: 2 });
  assert.equal(zoomed.w, 600);
  assert.ok(zoomed.x <= cell.x && zoomed.x + zoomed.w >= cell.x + cell.w);
  const clamped = coverPlacement(img, cell, { zoom: 0.2, fx: 5 });
  assert.ok(clamped.w >= cell.w && clamped.h >= cell.h, "缩放下限 1：照片始终盖满格子");
});

test("textLayout：没字不排、字号跟着字宽走、九宫格位置", () => {
  const measure = (text, size) => text.length * size * 0.6;
  assert.equal(textLayout(style({ text: "", sub: "" }), measure), null);
  const a = textLayout(style({ text: "雷猴", textSize: 40 }), measure);
  assert.ok(Math.abs(measure("雷猴", a.size) - COVER_W * 0.4) < 1, "主字宽 = 画面宽 × 40%");
  assert.ok(Math.abs(a.lines[0].y - COVER_H / 2) < 1, "居中");
  assert.equal(a.align, "center");
  assert.equal(a.x, COVER_W / 2);
  const top = textLayout(style({ text: "雷猴", textPos: "t" }), measure);
  const bottom = textLayout(style({ text: "雷猴", textPos: "b" }), measure);
  assert.ok(top.lines[0].y < a.lines[0].y && a.lines[0].y < bottom.lines[0].y);
  const tl = textLayout(style({ text: "雷猴", textPos: "tl" }), measure);
  assert.equal(tl.align, "left");
  assert.equal(tl.x, TEXT_SIDE_PAD);
  assert.equal(tl.box.x, TEXT_SIDE_PAD);
  const br = textLayout(style({ text: "雷猴", textPos: "br" }), measure);
  assert.equal(br.align, "right");
  assert.ok(Math.abs(br.box.x + br.box.w - (COVER_W - TEXT_SIDE_PAD)) < 1);
  const big = textLayout(style({ text: "x", textSize: 90 }), measure);
  assert.ok(big.size <= COVER_H * 0.32 / 0.9 + 1e-6, "字号有上限");
});

test("textLayout：多行主标题 + 副标题", () => {
  const measure = (text, size) => text.length * size * 0.6;
  const t = textLayout(style({ text: "第一行\n第二行更长一些", sub: "副标题" }), measure);
  assert.equal(t.lines.length, 2);
  assert.ok(t.lines[1].y > t.lines[0].y);
  assert.ok(t.subY > t.lines[1].y && t.subSize < t.size);
  assert.ok(Math.abs(measure("第二行更长一些", t.size) - COVER_W * 0.4) < 1, "按最宽那行算字号");
  assert.ok(t.box.y >= 24 && t.box.y + t.box.h <= COVER_H - 24);
  const tall = textLayout(style({ text: "一\n二\n三", textSize: 90 }), measure);
  assert.ok(tall.box.h <= COVER_H * 0.6 + 1e-6, "整块字不超过画面高的 60%");
});

test("阴影方向和颜色", () => {
  assert.deepEqual(gridParts("tl"), { row: "top", col: "left" });
  assert.deepEqual(gridParts("nope"), { row: "middle", col: "center" });
  assert.deepEqual(shadowVector("c"), { x: 0, y: 0 });
  assert.deepEqual(shadowVector("b"), { x: 0, y: 1 });
  const d = shadowVector("br");
  assert.ok(Math.abs(Math.hypot(d.x, d.y) - 1) < 1e-9 && d.x > 0 && d.y > 0);
  assert.equal(rgba("#ff8000", 50), "rgba(255,128,0,0.5)");
  assert.equal(rgba("bad", 100), "rgba(0,0,0,1)");
});

test("meanLuminance", () => {
  const white = new Uint8ClampedArray(64).fill(255);
  const black = new Uint8ClampedArray(64).fill(0);
  assert.ok(Math.abs(meanLuminance(white) - 1) < 1e-9);
  assert.equal(meanLuminance(black), 0);
});

test("拍立得 + 文字放下：排进底边宽白边里", () => {
  const measure = (text, size) => text.length * size * 0.6;
  const s = normalizePhotoStyle({ frame: "polaroid", frameWidth: 56, text: "雷猴", sub: "2026.12", textPos: "b", textSize: 46 });
  const [photo] = cellRects(s, 1);
  const t = textLayout(s, measure, COVER_W, COVER_H, 1);
  assert.ok(t.box.y >= photo.y + photo.h, "文字整块在照片下面");
  assert.ok(t.box.y + t.box.h <= COVER_H, "没出画布");
  // 拼图时「下」还是原来的位置
  const collage = textLayout(s, measure, COVER_W, COVER_H, 3);
  assert.ok(collage.box.y + collage.box.h <= COVER_H - 24 + 1e-6 && collage.size > t.size);
});

test("底色：预设 id 或自定义 #rrggbb，别的回默认", () => {
  assert.equal(normalizePhotoStyle({ background: "cream" }).background, "cream");
  assert.equal(normalizePhotoStyle({ background: "#3A5F8C" }).background, "#3a5f8c");
  assert.equal(normalizePhotoStyle({ background: "red" }).background, "white");
  assert.equal(normalizePhotoStyle({ background: "#fff" }).background, "white");
  assert.equal(backgroundColor("black"), "#111111");
  assert.equal(backgroundColor("#3a5f8c"), "#3a5f8c");
  assert.equal(backgroundColor("nope"), "#ffffff");
});

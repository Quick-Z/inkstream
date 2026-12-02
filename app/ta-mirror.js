/**
 * 墨川 — 源码框（textarea）里某个字符位置的坐标
 *
 * textarea 没法直接问「第 n 个字在哪一行」，这里照着它的字体、内边距和宽度摆一个看不见的镜像 div，
 * 在要量的位置插标记再读 offsetTop。大纲（跳到 # 行）、查找（定位当前匹配）、打字机滚动共用。
 * 返回的坐标相对 textarea 内容顶端（不扣 scrollTop）。
 */

const COPY = [
  "fontFamily",
  "fontSize",
  "fontWeight",
  "fontStyle",
  "lineHeight",
  "letterSpacing",
  "wordSpacing",
  "tabSize",
  "textIndent",
  "paddingTop",
  "paddingRight",
  "paddingBottom",
  "paddingLeft",
  "borderTopWidth",
  "borderRightWidth",
  "borderBottomWidth",
  "borderLeftWidth",
  "boxSizing"
];

function makeMirror(ta) {
  const cs = getComputedStyle(ta);
  const div = document.createElement("div");
  COPY.forEach((prop) => {
    div.style[prop] = cs[prop];
  });
  div.style.position = "absolute";
  div.style.visibility = "hidden";
  div.style.pointerEvents = "none";
  div.style.whiteSpace = "pre-wrap";
  div.style.wordWrap = "break-word";
  div.style.overflowWrap = "break-word";
  div.style.top = "0";
  div.style.left = "-99999px";
  div.style.borderStyle = "solid";
  div.style.borderColor = "transparent";
  // clientWidth 不含滚动条；border-box 时补回左右边框
  const borders = parseFloat(cs.borderLeftWidth) + parseFloat(cs.borderRightWidth) || 0;
  div.style.width = `${ta.clientWidth + (cs.boxSizing === "border-box" ? borders : 0)}px`;
  return { div, lineHeight: parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.6 || 20 };
}

/**
 * 一次量多个位置。spans 可选：[{start, end}]，量的是这段文字第一行的矩形（宽度用于画当前匹配）。
 * @param {HTMLTextAreaElement} ta
 * @param {number[]} offsets  升序或乱序都行
 * @returns {Array<{top:number,left:number,height:number}>}  和 offsets 一一对应
 */
export function textareaPositions(ta, offsets) {
  if (!ta || !offsets.length) return [];
  const value = ta.value;
  const order = offsets.map((pos, i) => ({ pos: Math.max(0, Math.min(value.length, pos)), i })).sort((a, b) => a.pos - b.pos);
  const { div, lineHeight } = makeMirror(ta);
  const markers = [];
  let last = 0;
  order.forEach((o) => {
    if (o.pos > last) div.appendChild(document.createTextNode(value.slice(last, o.pos)));
    last = o.pos;
    const m = document.createElement("span");
    m.textContent = "\u200b";
    div.appendChild(m);
    markers.push({ m, i: o.i });
  });
  div.appendChild(document.createTextNode(value.slice(last) || "."));
  document.body.appendChild(div);
  const out = new Array(offsets.length);
  markers.forEach(({ m, i }) => {
    out[i] = { top: m.offsetTop, left: m.offsetLeft, height: lineHeight };
  });
  div.remove();
  return out;
}

/** 量一段文字（start..end）第一行的矩形，用来在源码框上画「当前匹配」 */
export function textareaSpanRect(ta, start, end) {
  if (!ta) return null;
  const value = ta.value;
  const { div, lineHeight } = makeMirror(ta);
  div.appendChild(document.createTextNode(value.slice(0, start)));
  const span = document.createElement("span");
  span.textContent = value.slice(start, end) || "\u200b";
  div.appendChild(span);
  div.appendChild(document.createTextNode(value.slice(end) || "."));
  document.body.appendChild(div);
  const rects = span.getClientRects();
  const box = div.getBoundingClientRect();
  let rect = null;
  if (rects.length) {
    const r = rects[0];
    rect = { top: r.top - box.top, left: r.left - box.left, width: r.width, height: r.height || lineHeight };
  } else {
    rect = { top: span.offsetTop, left: span.offsetLeft, width: span.offsetWidth, height: lineHeight };
  }
  div.remove();
  return rect;
}

/** 把源码框滚到 pos 所在那一行，让它停在可视高度的 ratio 处（0 = 顶端） */
export function scrollTextareaTo(ta, pos, { ratio = 0.15, smooth = false } = {}) {
  if (!ta) return;
  const [p] = textareaPositions(ta, [pos]);
  if (!p) return;
  const top = Math.max(0, p.top - ta.clientHeight * ratio);
  if (smooth) ta.scrollTo({ top, behavior: "smooth" });
  else ta.scrollTop = top;
}

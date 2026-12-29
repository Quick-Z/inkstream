// 列表、引用和表格的 HTML 可能在块之间带换行；正文里的空格、空段和图片都算内容。
function firstChild(node) {
  if (!node.matches?.('div,ul,ol,blockquote,table,thead,tbody,tr')) return node.firstChild;
  let child = node.firstChild;
  while (child?.nodeType === 3 && !child.data.trim() && child.nextSibling) child = child.nextSibling;
  return child;
}

function atRichStart(root) {
  const sel = root.ownerDocument.getSelection();
  if (!sel?.isCollapsed || !root.contains(sel.anchorNode)) return false;
  let node = sel.anchorNode;
  if (sel.anchorOffset && (node.nodeType !== 3 || /[^\u200b]/.test(node.data.slice(0, sel.anchorOffset)))) return false;
  while (node !== root) {
    if (node !== firstChild(node.parentNode)) return false;
    node = node.parentNode;
  }
  return true;
}

function focusFirstLine(body, rich) {
  body.focus({ preventScroll: true });
  body.scrollTop = body.scrollLeft = 0;
  if (!rich) return body.setSelectionRange(0, 0);
  let node = body;
  for (let child = firstChild(node); child; child = firstChild(node)) {
    if (child.matches?.('br,img,hr,[contenteditable="false"]')) break;
    node = child;
  }
  body.ownerDocument.getSelection().collapse(node, 0);
}

export function initWritingStart({ titleInput, wysiwyg, mdInput, fileInput }, { isRich, busy, edit, settings }) {
  const doc = titleInput.ownerDocument;
  const start = doc.getElementById("writing-start");
  const ai = doc.getElementById("writing-ai");
  const help = doc.getElementById("writing-ai-help");
  function showHelp(open) {
    help.hidden = !open;
    ai.setAttribute("aria-expanded", String(open));
  }
  function sync() {
    const p = wysiwyg.firstChild;
    const empty = isRich()
      ? !p || (!p.nextSibling && p.matches?.("p[data-ph]") && p.querySelectorAll("br").length <= 1)
      : !mdInput.value;
    if (start.hidden !== !empty) start.hidden = !empty;
    if (!empty && !help.hidden) showHelp(false);
  }
  function enterBody() {
    showHelp(false);
    const rich = isRich();
    focusFirstLine(rich ? wysiwyg : mdInput, rich);
  }
  doc.getElementById("writing-import").onclick = () => fileInput.click();
  ai.onclick = () => showHelp(help.hidden);
  doc.getElementById("writing-settings").onclick = settings;
  doc.getElementById("writing-begin").onclick = () => {
    if (!isRich()) edit();
    enterBody();
  };
  start.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !help.hidden) {
      showHelp(false);
      ai.focus();
    }
  });
  for (const field of [titleInput, wysiwyg, mdInput]) {
    let composing = false;
    field.addEventListener("compositionstart", () => { composing = true; });
    field.addEventListener("compositionend", () => { composing = false; });
    field.addEventListener("blur", () => { composing = false; });
    field.addEventListener("keydown", (e) => {
      if (e.defaultPrevented || composing || e.isComposing || e.keyCode === 229 ||
          e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      if (field === titleInput) {
        if (e.key !== "Enter" || busy()) return;
        e.preventDefault();
        enterBody();
        return;
      }
      if ((e.key !== "ArrowUp" && e.key !== "ArrowLeft") || busy()) return;
      if (field === wysiwyg ? !atRichStart(field) : field.selectionStart || field.selectionEnd) return;
      e.preventDefault();
      titleInput.focus();
      titleInput.setSelectionRange(titleInput.value.length, titleInput.value.length);
    });
  }
  sync();
  return sync;
}

/**
 * 墨川 — 长文编辑器：导入 Word / Markdown、拖拽文件、粘贴图片（从 app.js 拆出）
 */
import { rewriteImageRefs } from "./pipeline.js";
import { markdownFromEditor } from "./richtext.js";
import { docxToDom } from "./docx.js";
import { clipboardWantsImages } from "./paste.js";
import { themeStyles, getDefaultThemeId } from "./themes.js";
import { toast } from "./delete-undo.js";
import { untitledLabel } from "../shared/text.js";
import { takeFileDropTarget, insertAtDropTarget, isInternalTextDrop } from "./block-gutter.js";
import { applyTagStyle, autosave, createArticle, doSave, els, imageRefMode, insertionAnchor, isRich, markImagesDirty, onMdChanged, pendingImageBlock, placeBlocksAt, placeCaretBelow, placeCaretStart, render, renderEditorSurface, setImagesDirty, setPendingImageBlock, state, syncFromRich, topLevelBlock } from "./app.js";
import { commitHistory, resetHistory } from "./edit-history.js";

/* ------------------------------------------------------------------ */
/* 导入                                                                */
/* ------------------------------------------------------------------ */

export async function handleFiles(fileList, opts = {}) {
  const files = [...(fileList || [])];
  if (!files.length) return;
  const images = files.filter((f) => (f.type || "").startsWith("image/"));
  const mds = files.filter((f) => /\.(md|markdown|txt)$/i.test(f.name));
  const docs = files.filter((f) => /\.docx$/i.test(f.name));

  if (!mds.length && docs.length) {
    await importDocx(docs[0], docs.length);
    return;
  }

  if (!mds.length) {
    if (files.some((f) => /\.(doc|wps)$/i.test(f.name))) {
      toast("暂不支持老版 Word（.doc / .wps），请在 Word 或 WPS 里「另存为」.docx 后再导入");
    } else if (images.length) {
      await insertImages(images, opts);
      toast(`已加入 ${images.length} 张图片`);
    } else {
      toast("没有找到可导入的文稿（支持 .md / .txt / .docx）");
    }
    return;
  }

  const mdFile = mds[0];
  const rawText = await mdFile.text().then((t) => t.replace(/^\uFEFF/, ""));
  const added = await collectImages(images);
  const { markdown: text, matched } = rewriteImageRefs(rawText, added, imageRefMode());
  const title = guessTitle(mdFile.name, text);

  await openImported({ title, markdown: text, images: added });

  const missing = missingImages(state.markdown, state.images);
  if (added.length) {
    toast(`已导入《${state.title}》，匹配到 ${added.length} 张图片${missing.length ? `，${missing.length} 张没找到` : ""}`);
  } else {
    toast(`已导入《${state.title}》${mds.length > 1 ? "（只取了第一个 md）" : ""}`);
  }
}

/** 导入的文章：当前文稿是空的就直接填进来，否则新开一篇 */
async function openImported({ title, markdown, images }) {
  const currentEmpty = !state.title.trim() && !state.markdown.trim() && !state.images.length;
  if (currentEmpty) {
    state.title = title;
    state.markdown = markdown;
    state.images = images;
    markImagesDirty();
    els.titleInput.value = title;
    renderEditorSurface();
    render();
    resetHistory();
    await doSave(true);
  } else {
    await createArticle({ title, markdown, images, theme: getDefaultThemeId() });
    setImagesDirty(false);
  }
}

/**
 * Word 导入：docx.js 把文档读成编辑区同构的 DOM，这里把里面的图片登记成编辑器图片，
 * 再用和编辑区同一个序列化器转成 Markdown——编辑器语法是唯一标准，Word 的排版不带进来。
 */
async function importDocx(file, count = 1) {
  toast(`正在转换《${file.name.replace(/\.docx$/i, "")}》…`);
  let parsed;
  try {
    parsed = await docxToDom(await file.arrayBuffer());
  } catch (err) {
    console.error("[inkstream] docx 导入失败", err);
    toast(`没能读取《${file.name}》：${(err && err.message) || "文件可能已损坏"}`, { tone: "error" });
    return;
  }
  const { root, media, stats } = parsed;

  const added = await collectImages(media.map((m) => new File([m.blob], m.name, { type: m.mime })));
  const byPath = new Map(media.map((m, i) => [m.path, added[i]]));
  root.querySelectorAll("img[data-media]").forEach((img) => {
    const hit = byPath.get(img.getAttribute("data-media"));
    img.removeAttribute("data-media");
    if (!hit) {
      img.remove();
      return;
    }
    img.setAttribute("data-img-id", hit.id);
    img.setAttribute("src", hit.dataUrl);
    if (!img.getAttribute("alt")) img.setAttribute("alt", hit.filename.replace(/\.[a-z0-9]+$/i, ""));
  });

  const markdown = markdownFromEditor(root, added, imageRefMode());
  const title = parsed.title || file.name.replace(/\.docx$/i, "").trim() || untitledLabel("article");
  if (!markdown.trim() && !added.length) {
    toast(`《${title}》里没有读到正文`);
    return;
  }
  await openImported({ title, markdown, images: added });

  const notes = [];
  if (added.length) notes.push(`${added.length} 张图片`);
  if (stats.skippedImages) notes.push(`${stats.skippedImages} 张 EMF/WMF 等格式的图浏览器显示不了，已跳过`);
  if (stats.skippedCharts) notes.push(`${stats.skippedCharts} 个图表 / SmartArt 没法转换，已跳过`);
  if (count > 1) notes.push("一次只导入第一个 Word 文件");
  toast(`已导入《${title}》${notes.length ? `：${notes.join("；")}` : ""}`);
}

function guessTitle(filename, markdown) {
  const h1 = (markdown.match(/^#\s+(.+)$/m) || [])[1];
  if (h1) return h1.trim();
  return filename.replace(/\.(md|markdown|txt)$/i, "");
}

export function missingImages(markdown, images) {
  const refs = [...markdown.matchAll(/!\[[^\]]*\]\(\s*([^)\s]+)/g)].map((m) => m[1]);
  const names = new Set(images.map((i) => (i.path || i.filename).toLowerCase().split("/").pop()));
  return refs.filter((r) => {
    if (/^(https?:|data:|blob:)/i.test(r)) return false;
    if (r.startsWith("inkstream-img:")) return false;
    return !names.has(decodeURIComponent(r).toLowerCase().split("/").pop());
  });
}

export function collectImages(files) {
  return Promise.all(
    files.map(async (file, idx) => {
      const dataUrl = await readAsDataURL(file);
      const path = file.__relPath || file.webkitRelativePath || file.name;
      return {
        id: `img_${Date.now().toString(36)}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
        filename: file.name,
        path,
        dataUrl
      };
    })
  );
}

function readAsDataURL(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

export async function insertImages(fileList, { dropAt = null } = {}) {
  const files = [...(fileList || [])].filter((f) => (f.type || "").startsWith("image/"));
  if (!files.length) return;
  // 斜杠菜单选图时留下的空块：图片插在它前面，光标留在块里接着写
  const pending = pendingImageBlock && pendingImageBlock.isConnected ? pendingImageBlock : null;
  setPendingImageBlock(null);
  // 落点在读文件之前就记下（读大图要一会儿）；只认编辑区里的光标，标题框有焦点时退回上次的光标块（R15）
  const sel0 = window.getSelection();
  const caretNode = sel0 && sel0.rangeCount ? sel0.anchorNode : null;
  const caretOffset = sel0 && sel0.rangeCount ? sel0.anchorOffset : 0;
  const caretInEditor = !!(caretNode && els.wysiwyg && els.wysiwyg.contains(caretNode));
  const added = await collectImages(files);
  state.images.push(...added);
  markImagesDirty();

  if (isRich()) {
    commitHistory();
    const paras = added.map((img) => {
      const para = document.createElement("p");
      const el = document.createElement("img");
      el.setAttribute("src", img.dataUrl);
      el.setAttribute("data-img-id", img.id);
      el.setAttribute("alt", img.filename.replace(/\.[a-z0-9]+$/i, ""));
      el.setAttribute("style", themeStyles(state.theme).img);
      para.appendChild(el);
      applyTagStyle(para);
      return para;
    });
    if (dropAt && insertAtDropTarget(paras, dropAt)) {
      // P1-10：插在拖放的落点（蓝线的位置），光标放到图片下面一段
      placeCaretBelow(paras[paras.length - 1]);
    } else if (pending && pending.isConnected && pending.parentElement === els.wysiwyg) {
      paras.forEach((p) => pending.before(p));
      // 光标落在 <br> 前面，接着打字就在图片下面这一行，不会多出一个空行
      placeCaretStart(pending);
    } else {
      // 列表项、表格、引用里的图一律插到最外层容器后面，否则 <p> 落进 <ul> 保存时会被丢掉
      const pendingTop = pending && pending.isConnected ? topLevelBlock(pending) : null;
      let anchor = pendingTop ? { block: pending, top: pendingTop } : insertionAnchor(caretNode, caretOffset);
      if (anchor && !anchor.top.isConnected) anchor = insertionAnchor(null);
      const { blank, atEnd } = placeBlocksAt(paras, anchor);
      if (caretInEditor || pending) {
        if (blank) {
          els.wysiwyg.focus();
          placeCaretStart(blank);
        } else {
          placeCaretBelow(paras[paras.length - 1]);
        }
      }
      if (atEnd && !caretInEditor) toast("图片已插到正文末尾");
    }
    syncFromRich();
    commitHistory();
    render();
    return;
  }

  const mode = imageRefMode();
  const snippet = added
    .map((img) => {
      const alt = img.filename.replace(/\.[a-z0-9]+$/i, "");
      const src =
        mode === "path"
          ? String(img.path || img.filename).replace(/ /g, "%20")
          : `inkstream-img:${img.id}`;
      return `![${alt}](${src})\n`;
    })
    .join("");
  insertAtCursor(snippet);
  render();
  autosave();
}

export function insertAtCursor(text) {
  const ta = els.mdInput;
  const start = ta.selectionStart;
  const end = ta.selectionEnd;
  commitHistory();
  ta.setRangeText(text, start, end, "end");
  ta.focus();
  onMdChanged();
  commitHistory();
}

/* 拖拽：支持文件夹 */
export async function onDrop(e) {
  // E17：编辑区里拖动选中的文字，交给浏览器原生处理（随后的 input 事件会同步 Markdown）
  if (isInternalTextDrop(e)) return;
  e.preventDefault();
  setPendingImageBlock(null);
  // P1-10：落点在读文件夹（异步）之前就记下来，记的是块的引用，不是坐标
  const dropAt = takeFileDropTarget(e);
  const items = [...(e.dataTransfer.items || [])];
  const entries = items.map((i) => i.webkitGetAsEntry && i.webkitGetAsEntry()).filter(Boolean);
  if (!entries.length) {
    handleFiles(e.dataTransfer.files, { dropAt });
    return;
  }
  const files = [];
  for (const entry of entries) {
    await walkEntry(entry, "", files);
  }
  handleFiles(files, { dropAt });
}

function walkEntry(entry, prefix, out) {
  return new Promise((resolve) => {
    if (entry.isFile) {
      entry.file((file) => {
        file.__relPath = prefix + file.name;
        out.push(file);
        resolve();
      }, resolve);
      return;
    }
    if (entry.isDirectory) {
      const reader = entry.createReader();
      const all = [];
      const read = () => {
        reader.readEntries(async (batch) => {
          if (!batch.length) {
            for (const child of all) await walkEntry(child, prefix + entry.name + "/", out);
            resolve();
            return;
          }
          all.push(...batch);
          read();
        }, resolve);
      };
      read();
      return;
    }
    resolve();
  });
}

/* 粘贴图片 */
export async function onPaste(e) {
  // 编辑区 / 源码框已经处理过（Excel 的表格、Word 的正文等），或者剪贴板里有正文：不插图（E16）
  if (e.defaultPrevented || !clipboardWantsImages(e.clipboardData)) return;
  const files = [...(e.clipboardData?.files || [])];
  if (!files.length) return;
  e.preventDefault();
  setPendingImageBlock(null);
  await insertImages(files);
}

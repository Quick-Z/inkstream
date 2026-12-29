import { platformLimits, platformPlan } from "./platform-content.js";
import { escapeHtmlText } from "../shared/text.js";

// 只预览原稿。平台稿、短文案及固定开头结尾仍由推送面板处理。
export function photoPreview({ title, body, images }, id) {
  const plan = platformPlan({ moduleKey: "photo", title, body, images }, id);
  const { limits, titleLength, count } = plan;
  const merged = limits.combined && id !== "facebook";
  const titleOver = limits.title ? Math.max(0, titleLength - limits.title) : 0;
  const bodyOver = Math.max(0, count - limits.body);
  const label = id === "x" ? "加权合计" : merged ? "含标题" : "正文";
  const warnings = [];
  if (titleOver) warnings.push(`标题超出 ${titleOver} 字`);
  if (bodyOver) warnings.push(`${label}超出 ${bodyOver}`);
  if (warnings.length) warnings.push("预览已截断");
  if (!limits.images) warnings.push("草稿仅保留文字");
  else if (images.length > limits.images) warnings.push(`仅展示前 ${limits.images} 张图`);
  return {
    title: limits.combined ? "" : plan.finalTitle,
    text: plan.previewText,
    images: plan.images,
    titleOver, bodyOver,
    titleCount: limits.title ? `${titleLength} / ${limits.title}${titleOver ? ` · 超出 ${titleOver} 字` : ""}` : `${titleLength} 字 · 并入正文`,
    bodyCount: `${label === "正文" ? "" : `${label} `}${count} / ${limits.body}${bodyOver ? ` · 超出 ${bodyOver}` : ""}`,
    note: warnings.join(" · ")
  };
}

export function renderTitleRules(container, platforms) {
  const groups = new Map();
  for (const { id, name } of platforms) {
    const { title } = platformLimits("photo", id);
    const rule = title ? `最多 ${title} 字` : "并入正文首行";
    if (!groups.has(rule)) groups.set(rule, []);
    groups.get(rule).push(name);
  }
  for (const [rule, names] of groups) {
    const row = document.createElement("div");
    row.textContent = `${names.join("、")}：${rule}`;
    container.append(row);
  }
}

export function initPhotoPreview(els, platforms) {
  for (const { id, name } of platforms) els.previewSub.add(new window.Option(name, id));
  els.previewSub.value = "xhs";
  renderTitleRules(els.titleNote, platforms);
  els.titleRules.onclick = () => {
    els.titleNote.hidden = !els.titleNote.hidden;
    els.titleRules.setAttribute("aria-expanded", String(!els.titleNote.hidden));
    els.titleRules.textContent = els.titleNote.hidden ? "标题规则" : "收起规则";
  };
  const cover = els.noteCover;
  const card = cover.closest(".note");
  let lastPlatform, lastImages = [];
  return (state) => {
    const id = els.previewSub.value;
    const view = photoPreview(state, id);
    els.titleCount.textContent = `${els.previewSub.selectedOptions[0].text} · ${view.titleCount}`;
    els.bodyCount.textContent = view.bodyCount;
    els.titleCount.classList.toggle("over", !!view.titleOver);
    els.bodyCount.classList.toggle("over", !!view.bodyOver);
    els.previewNote.textContent = view.note;
    els.noteTitle.textContent = view.title;
    els.noteText.innerHTML = escapeHtmlText(view.text).replace(/#([^\s#]+)/g, '<span class="note-tag">#$1</span>');

    // 打字时保留当前查看的图片，避免重复解码。
    const { images } = view;
    if (lastPlatform === id && lastImages.length === images.length && images.every((img, i) => img === lastImages[i])) return;
    lastPlatform = id;
    lastImages = images;
    card.dataset.platform = id;
    cover.replaceChildren();
    cover.hidden = id === "reddit";
    if (cover.hidden) return;
    const grid = ["x", "facebook", "watcha", "juejin_pin"].includes(id) && images.length > 1;
    cover.classList.toggle("note-grid", grid);
    if (!images.length) {
      cover.innerHTML = '<span class="note-cover-empty">还没有图片</span>';
      return;
    }
    if (grid) {
      for (const [i, image] of images.entries()) {
        const img = document.createElement("img");
        img.src = image.dataUrl;
        img.alt = `第 ${i + 1} 张图`;
        cover.append(img);
      }
      return;
    }
    const img = document.createElement("img");
    img.src = images[0].dataUrl;
    img.alt = "封面";
    cover.append(img);
    if (images.length > 1) {
      const next = document.createElement("button");
      next.type = "button";
      next.className = "note-cover-count";
      next.title = "查看下一张图片";
      let index = 0;
      next.textContent = `1/${images.length} ›`;
      next.onclick = () => {
        index = (index + 1) % images.length;
        img.src = images[index].dataUrl;
        img.alt = `第 ${index + 1} 张图`;
        next.textContent = `${index + 1}/${images.length} ›`;
      };
      cover.append(next);
    }
  };
}

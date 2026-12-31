/**
 * 墨川 — 图文编辑器的「文生图 / 图生图」
 *
 * 文生图：写提示词 → 调设置里的图片生成 AI → 弹窗内预览，确认采用后再追加到当前图文。
 * 图生图：从当前图文里选一张参考图 + 提示词 → 调图片编辑接口 → 弹窗内预览，确认采用后再追加。
 *
 * 接口和 Key 在「设置 → AI 配置 → 图片生成 AI」里填（见 app/image-ai-config.js）。
 */

import { openModal } from "./push-dialog.js";
import { openAppPage } from "./nav.js";
import { requestOriginPermission } from "./ai-config.js";
import {
  IMAGE_AI_SIZES,
  editImage,
  generateImage,
  isImageAIConfigured,
  loadImageAIConfig,
  validateImageAIConfig
} from "./image-ai-config.js";

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}

function errorText(err) {
  if (err && err.name === "AbortError") return "已取消生成";
  return String((err && err.message) || err || "生成失败，请稍后再试");
}

export function initPhotoAI({ textButton, imageButton, getImages, addImage, toast, maxImages = 18, openSettings } = {}) {
  const run = (mode) => openPhotoAIDialog({ mode, getImages, addImage, toast, maxImages, openSettings });
  if (textButton) textButton.addEventListener("click", () => run("text"));
  if (imageButton) imageButton.addEventListener("click", () => run("image"));
}

export function openPhotoAIDialog({
  mode = "text",
  getImages,
  addImage,
  toast,
  maxImages = 18,
  openSettings = () => openAppPage("settings.html", { hash: "ai" })
} = {}) {
  const isEdit = mode === "image";
  const say = typeof toast === "function" ? toast : () => {};
  const images = (typeof getImages === "function" ? getImages() : []).filter((img) => img && img.dataUrl);
  if (!isImageAIConfigured()) {
    say("先到「设置 → AI 配置 → 图片生成 AI」填好接口、API Key 和模型", {
      tone: "error",
      action: { label: "去配置", onClick: () => openSettings() }
    });
    return;
  }
  if (images.length >= maxImages) {
    say(`图文最多 ${maxImages} 张图，先删掉一些再生成`, { tone: "error" });
    return;
  }
  if (isEdit && !images.length) {
    say("先往图文里加一张图片，再用图生图", { tone: "error" });
    return;
  }

  let referenceId = images[0]?.id || "";
  let generating = false;
  let controller = null;
  let previewDataUrl = "";
  let seq = 0;

  const body = el("div", "photo-ai-dialog");

  const promptField = el("label", "ai-image-field");
  promptField.append(el("span", "ai-image-label", isEdit ? "修改提示词" : "提示词"));
  const promptInput = el("textarea", "input ai-image-prompt");
  promptInput.rows = 4;
  promptInput.maxLength = 4000;
  promptInput.placeholder = isEdit
    ? "例如：保留人物姿势，把背景换成夜晚的东京街头，赛博朋克霓虹灯"
    : "例如：一只橘猫趴在窗台上晒太阳，水彩插画风格，暖色光线";
  promptField.appendChild(promptInput);
  body.appendChild(promptField);

  if (isEdit) {
    const refField = el("div", "ai-image-field");
    refField.appendChild(el("span", "ai-image-label", "参考图"));
    const refs = el("div", "ai-image-refs");
    refs.setAttribute("role", "radiogroup");
    refs.setAttribute("aria-label", "选择参考图");
    images.forEach((img, idx) => {
      const btn = el("button", "ai-ref");
      btn.type = "button";
      btn.setAttribute("role", "radio");
      btn.setAttribute("aria-checked", String(img.id === referenceId));
      btn.setAttribute("aria-label", `参考图第 ${idx + 1} 张`);
      btn.title = `第 ${idx + 1} 张`;
      const pic = el("img");
      pic.src = img.dataUrl;
      pic.alt = "";
      pic.decoding = "async";
      pic.draggable = false;
      btn.append(pic, el("span", "ai-ref-index", String(idx + 1)));
      btn.addEventListener("click", () => {
        if (generating) return;
        referenceId = img.id;
        refs.querySelectorAll(".ai-ref").forEach((node) => node.setAttribute("aria-checked", "false"));
        btn.setAttribute("aria-checked", "true");
      });
      refs.appendChild(btn);
    });
    refField.appendChild(refs);
    body.appendChild(refField);
  }

  const sizeField = el("label", "ai-image-field ai-image-size");
  sizeField.appendChild(el("span", "ai-image-label", "画幅"));
  const sizeSelect = el("select", "input");
  sizeSelect.setAttribute("aria-label", "生成图片画幅");
  for (const size of IMAGE_AI_SIZES) {
    const opt = document.createElement("option");
    opt.value = size.id;
    opt.textContent = size.label;
    sizeSelect.appendChild(opt);
  }
  sizeSelect.value = IMAGE_AI_SIZES.find((s) => s.id === "1024x1536") ? "1024x1536" : IMAGE_AI_SIZES[0].id;
  sizeField.appendChild(sizeSelect);
  body.appendChild(sizeField);

  const previewBox = el("div", "ai-image-preview");
  previewBox.hidden = true;
  const previewImg = el("img");
  previewImg.alt = "生成的图片预览";
  previewImg.decoding = "async";
  previewBox.appendChild(previewImg);
  body.appendChild(previewBox);

  const statusEl = el("p", "ai-image-status", "");
  statusEl.setAttribute("role", "status");
  statusEl.setAttribute("aria-live", "polite");
  body.appendChild(statusEl);
  body.appendChild(el(
    "p",
    "ai-image-note",
    isEdit
      ? "会把你填写的提示词和选中的参考图发到「设置 → AI 配置 → 图片生成 AI」里的接口；生成后先预览，点「加入图文」才会写入。"
      : "会把提示词发到「设置 → AI 配置 → 图片生成 AI」里的接口；生成后先预览，点「加入图文」才会写入。"
  ));

  const setStatus = (text, tone = "") => {
    statusEl.textContent = text || "";
    statusEl.className = `ai-image-status${tone ? ` is-${tone}` : ""}`;
  };

  let cancelBtn = null;
  let stopBtn = null;
  let genBtn = null;
  let applyBtn = null;

  function syncUi() {
    previewBox.hidden = !previewDataUrl;
    if (previewDataUrl) previewImg.src = previewDataUrl;
    else previewImg.removeAttribute("src");
    promptInput.disabled = generating;
    sizeSelect.disabled = generating;
    if (cancelBtn) cancelBtn.hidden = generating;
    if (stopBtn) stopBtn.hidden = !generating;
    if (genBtn) {
      genBtn.disabled = generating;
      genBtn.textContent = generating ? "生成中…" : previewDataUrl ? "重新生成" : "生成图片";
      genBtn.classList.toggle("primary", !previewDataUrl);
    }
    if (applyBtn) {
      applyBtn.hidden = generating || !previewDataUrl;
    }
  }

  function cancelGeneration() {
    if (!generating || !controller) return;
    seq += 1;
    const active = controller;
    controller = null;
    generating = false;
    active.abort();
    setStatus("已取消生成");
    syncUi();
  }

  function startGeneration() {
    if (generating) return;
    const prompt = promptInput.value.trim();
    if (!prompt) {
      setStatus("先写提示词", "err");
      promptInput.focus();
      return;
    }
    const config = loadImageAIConfig();
    const invalid = validateImageAIConfig(config);
    if (invalid) {
      setStatus(invalid, "err");
      return;
    }
    const image = isEdit ? images.find((item) => item.id === referenceId) : null;
    if (isEdit && !image) {
      setStatus("先选一张参考图", "err");
      return;
    }
    // 必须在点击手势里同步申请权限
    const permission = requestOriginPermission(config.baseUrl);
    const size = sizeSelect.value;
    const token = ++seq;
    const active = new AbortController();
    controller = active;
    generating = true;
    setStatus("正在生成图片，可能需要几十秒，可随时取消…");
    syncUi();

    (async () => {
      try {
        const granted = await permission;
        if (token !== seq || active.signal.aborted) return;
        if (!granted) throw new Error("还没有允许墨川访问这个接口。请到「设置 → AI 配置 → 图片生成 AI」再点一次「保存」并允许。");
        const dataUrl = isEdit
          ? await editImage({ config, prompt, image, size, signal: active.signal })
          : await generateImage({ config, prompt, size, signal: active.signal });
        if (token !== seq || active.signal.aborted) return;
        previewDataUrl = dataUrl;
        setStatus("图片已生成，确认满意后点击「加入图文」，或微调提示词重新生成。", "ok");
      } catch (err) {
        if (token !== seq) return;
        setStatus(errorText(err), err && err.name === "AbortError" ? "" : "err");
      } finally {
        if (token === seq) {
          generating = false;
          controller = null;
          syncUi();
        }
      }
    })();
  }

  openModal({
    title: isEdit ? "AI 图生图" : "AI 文生图",
    text: isEdit ? "选一张参考图，写清想改成什么样；生成后可先预览再加入图文。" : "写清画面内容、风格和构图；生成后可先预览再加入图文。",
    body,
    size: "m",
    className: "photo-ai-modal",
    dirty: () => !generating && (!!previewDataUrl || promptInput.value.trim().length > 0),
    discardText: () => (previewDataUrl ? "这张预览图还没加入图文，确定放弃吗？" : "提示词还没生成图片，确定放弃吗？"),
    initialFocus: promptInput,
    onOpen: ({ box }) => {
      cancelBtn = box.querySelector('.modal-actions [data-id="cancel"]');
      stopBtn = box.querySelector('.modal-actions [data-id="stop"]');
      genBtn = box.querySelector('.modal-actions [data-id="generate"]');
      applyBtn = box.querySelector('.modal-actions [data-id="apply"]');
      syncUi();
    },
    onClose: () => {
      if (controller) {
        seq += 1;
        controller.abort();
        controller = null;
        generating = false;
      }
    },
    buttons: [
      { id: "cancel", label: "取消" },
      {
        id: "stop",
        label: "取消生成",
        onClick: () => {
          cancelGeneration();
          return false;
        }
      },
      {
        id: "generate",
        label: "生成图片",
        kind: "primary",
        onClick: () => {
          startGeneration();
          return false;
        }
      },
      {
        id: "apply",
        label: "加入图文",
        kind: "primary",
        onClick: async ({ close }) => {
          if (generating || !previewDataUrl) return false;
          try {
            const added = await addImage({ dataUrl: previewDataUrl, filename: isEdit ? "AI-图生图.png" : "AI-文生图.png" });
            if (!added) throw new Error("图片没有加进去：图文可能已经达到张数上限，或者生成结果无效");
            previewDataUrl = "";
            say(`已生成图片并加入当前图文（第 ${added} 张）`, { tone: "success" });
            close("apply");
            return false;
          } catch (err) {
            setStatus(errorText(err), "err");
            return false;
          }
        }
      }
    ]
  });
}

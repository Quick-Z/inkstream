/**
 * 墨川 — 图文编辑器的「文生图 / 图生图」
 *
 * 文生图：写提示词 → 调设置里的图片生成 AI → 生成的图片追加到当前图文。
 * 图生图：从当前图文里选一张参考图 + 提示词 → 调图片编辑接口 → 结果追加到当前图文。
 *
 * 接口和 Key 在「设置 → AI 配置 → 图片生成 AI」里填（见 app/image-ai-config.js）。
 */

import { openModal } from "./push-dialog.js";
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
  if (err && err.name === "AbortError") return "已取消";
  return String((err && err.message) || err || "生成失败，请稍后再试");
}

export function initPhotoAI({ textButton, imageButton, getImages, addImage, toast, maxImages = 18 } = {}) {
  const run = (mode) => openPhotoAIDialog({ mode, getImages, addImage, toast, maxImages });
  if (textButton) textButton.addEventListener("click", () => run("text"));
  if (imageButton) imageButton.addEventListener("click", () => run("image"));
}

export function openPhotoAIDialog({ mode = "text", getImages, addImage, toast, maxImages = 18 } = {}) {
  const isEdit = mode === "image";
  const say = typeof toast === "function" ? toast : () => {};
  const images = (typeof getImages === "function" ? getImages() : []).filter((img) => img && img.dataUrl);
  if (!isImageAIConfigured()) {
    say("先到「设置 → AI 配置 → 图片生成 AI」填好接口、API Key 和模型", { tone: "error" });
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

  const statusEl = el("p", "ai-image-status", "");
  statusEl.setAttribute("role", "status");
  statusEl.setAttribute("aria-live", "polite");
  body.appendChild(statusEl);
  body.appendChild(el(
    "p",
    "ai-image-note",
    isEdit
      ? "会把你填写的提示词和选中的参考图发到「设置 → AI 配置 → 图片生成 AI」里的接口；生成的图片直接加入当前图文。"
      : "会把提示词发到「设置 → AI 配置 → 图片生成 AI」里的接口；生成的图片直接加入当前图文。"
  ));

  const setStatus = (text, tone = "") => {
    statusEl.textContent = text || "";
    statusEl.className = `ai-image-status${tone ? ` is-${tone}` : ""}`;
  };

  openModal({
    title: isEdit ? "AI 图生图" : "AI 文生图",
    text: isEdit ? "选一张参考图，写清想改成什么样；生成后加入当前图文。" : "写清画面内容、风格和构图；生成后加入当前图文。",
    body,
    size: "m",
    className: "photo-ai-modal",
    dirty: () => promptInput.value.trim().length > 0 && !generating,
    discardText: "提示词还没生成图片，确定放弃吗？",
    initialFocus: promptInput,
    buttons: [
      { id: "cancel", label: "取消" },
      {
        id: "generate",
        label: "生成图片",
        kind: "primary",
        onClick: async ({ button, close }) => {
          if (generating) return false;
          const prompt = promptInput.value.trim();
          if (!prompt) {
            setStatus("先写提示词", "err");
            promptInput.focus();
            return false;
          }
          const config = loadImageAIConfig();
          const invalid = validateImageAIConfig(config);
          if (invalid) {
            setStatus(invalid, "err");
            return false;
          }
          const image = isEdit ? images.find((item) => item.id === referenceId) : null;
          if (isEdit && !image) {
            setStatus("先选一张参考图", "err");
            return false;
          }
          // 必须在点击手势里同步申请权限
          const permission = requestOriginPermission(config.baseUrl);
          const size = sizeSelect.value;
          generating = true;
          const idleLabel = button.textContent;
          button.textContent = "生成中…";
          setStatus("正在生成图片，可能需要几十秒，请稍候…");
          try {
            const granted = await permission;
            if (!granted) throw new Error("还没有允许墨川访问这个接口。请到「设置 → AI 配置 → 图片生成 AI」再点一次「保存」并允许。");
            const dataUrl = isEdit
              ? await editImage({ config, prompt, image, size })
              : await generateImage({ config, prompt, size });
            const added = await addImage({ dataUrl, filename: isEdit ? "AI-图生图.png" : "AI-文生图.png" });
            if (!added) throw new Error("图片没有加进去：图文可能已经达到张数上限，或者生成结果无效");
            say(`已生成图片并加入当前图文（第 ${added} 张）`, { tone: "success" });
            close("generate");
            return false;
          } catch (err) {
            setStatus(errorText(err), "err");
            return false;
          } finally {
            generating = false;
            if (button.isConnected) button.textContent = idleLabel;
          }
        }
      }
    ]
  });
}

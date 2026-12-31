/**
 * 墨川 — 长文「AI 生成封面」
 *
 * 两种方式：
 *   · 按文章内容：先从几个风格里选一个，再把标题和正文节选交给 AI 写画面提示词（没配写作 AI 时直接用摘要），最后调图片生成 AI 出封面；
 *   · 自己写提示词：直接把用户输入交给图片生成 AI。
 * 生成后按 3:4 裁剪成 1080×1440，在弹窗内预览，用户点击「设为封面」才写入当前长文。
 */

import { openModal } from "./push-dialog.js";
import { openAppPage } from "./nav.js";
import { requestOriginPermission, hasOriginPermission, loadAIConfig, isAIConfigured, chatCompletion, cleanAIOutput } from "./ai-config.js";
import {
  generateImage,
  isImageAIConfigured,
  loadImageAIConfig,
  validateImageAIConfig
} from "./image-ai-config.js";

export const COVER_STYLES = [
  { id: "editorial", name: "极简编辑", desc: "留白 · 低饱和 · 杂志感", prompt: "极简杂志编辑部风格，大面积留白，克制的低饱和配色，主体清晰，现代平面设计感" },
  { id: "tech", name: "科技未来", desc: "深色 · 霓虹 · 光效", prompt: "深色科技感，冷色霓虹光效，未来感空间与光线，构图干净利落，高级数字艺术" },
  { id: "illustration", name: "手绘插画", desc: "温暖 · 柔和 · 故事感", prompt: "温暖的手绘插画风格，柔和配色与自然纹理，有故事感的场景，精致细节" },
  { id: "photo", name: "摄影写实", desc: "电影感 · 自然光", prompt: "电影感真实摄影，自然光与浅景深，真实材质和细节，画面有张力" },
  { id: "geometric", name: "扁平几何", desc: "撞色 · 图形化", prompt: "现代扁平化几何插画，明快撞色，简洁图形构成，清晰的视觉中心" },
  { id: "ink", name: "水墨国风", desc: "东方 · 留白 · 淡彩", prompt: "东方水墨与淡彩结合，宣纸质感，大面积留白，意境悠远，典雅配色" }
];

const NO_TEXT_HINT = "画面中不要出现任何文字、字母、数字、logo、署名标记或界面截图";
const COVER_MAX = 1200;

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

/** 从 Markdown 里抽取正文纯文本节选，给 AI 当文章内容参考 */
export function articleExcerpt(markdown, limit = COVER_MAX) {
  const text = String(markdown || "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`]*`/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/[#>*_~\-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

/**
 * 生成用于文生图的提示词。
 * 配了写作 AI 且已授权时，先让 AI 根据文章内容构思画面；否则直接用标题 + 正文节选 + 风格要求。
 */
export async function buildCoverPrompt({ title = "", markdown = "", style, signal } = {}) {
  if (!style || !style.prompt) throw new Error("先选一个封面风格");
  if (signal && signal.aborted) throw Object.assign(new Error("aborted"), { name: "AbortError" });
  const heading = String(title || "").trim();
  const excerpt = articleExcerpt(markdown);
  if (!heading && !excerpt) throw new Error("文章还没有内容，先写一点内容，或改用「自己写提示词」");
  const brief = [heading && `标题：${heading}`, excerpt && `正文节选：${excerpt}`].filter(Boolean).join("\n");

  const chat = loadAIConfig();
  if (isAIConfigured(chat) && (await hasOriginPermission(chat.baseUrl))) {
    if (signal && signal.aborted) throw Object.assign(new Error("aborted"), { name: "AbortError" });
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => controller.abort(), 45000);
    try {
      const reply = await chatCompletion({
        config: chat,
        temperature: 0.7,
        maxTokens: 420,
        signal: controller.signal,
        messages: [
          {
            role: "system",
            content: [
              "你是一位资深文章封面设计师。请根据文章标题和正文节选，写一段适合 AI 文生图的封面画面描述。",
              "只输出画面描述本身，不要解释、不要分点、不要加引号或 Markdown。",
              "只描述具体的视觉画面：主体、场景、构图、光线、色彩、氛围和材质；不要照搬抽象观点。",
              `画面风格：${style.name}——${style.prompt}。`,
              `硬性要求：${NO_TEXT_HINT}。`
            ].join("\n")
          },
          { role: "user", content: `${brief}\n\n请写一段用于生成文章封面的画面提示词。` }
        ]
      });
      const cleaned = String(cleanAIOutput(reply) || "").replace(/\s+/g, " ").trim().slice(0, 1800);
      if (cleaned) return `${cleaned}。${NO_TEXT_HINT}`;
    } catch (e) {
      if (signal && signal.aborted) throw Object.assign(new Error("aborted"), { name: "AbortError" });
      if (e && e.name === "AbortError") return `${style.prompt}。围绕文章《${heading || "这篇文章"}》的主题与内容设计封面：${excerpt || heading}。${NO_TEXT_HINT}`;
      /* 写作 AI 暂时不可用时退回直接用文章摘要 */
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener("abort", onAbort);
    }
  }
  return `${style.prompt}。围绕文章《${heading || "这篇文章"}》的主题与内容设计封面：${excerpt || heading}。${NO_TEXT_HINT}`;
}

/** 把生成结果居中裁剪成 3:4（1080×1440），和现有文章封面一致 */
function cropToCover(dataUrl) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      try {
        const W = 1080, H = 1440;
        const canvas = document.createElement("canvas");
        canvas.width = W;
        canvas.height = H;
        const ctx = canvas.getContext("2d");
        const scale = Math.max(W / img.naturalWidth, H / img.naturalHeight);
        const sw = W / scale;
        const sh = H / scale;
        const sx = (img.naturalWidth - sw) / 2;
        const sy = (img.naturalHeight - sh) / 2;
        ctx.drawImage(img, sx, sy, sw, sh, 0, 0, W, H);
        resolve(canvas.toDataURL("image/jpeg", 0.92));
      } catch (e) {
        reject(new Error("生成的图片处理失败"));
      }
    };
    img.onerror = () => reject(new Error("生成的图片无法读取"));
    img.src = dataUrl;
  });
}

export function openArticleAiCover({
  getDoc,
  onSetCover,
  toast,
  openSettings = () => openAppPage("settings.html", { hash: "ai" })
} = {}) {
  const say = typeof toast === "function" ? toast : () => {};
  if (!isImageAIConfigured()) {
    say("先到「设置 → AI 配置 → 图片生成 AI」填好图片生成接口、API Key 和模型", {
      tone: "error",
      action: { label: "去配置", onClick: () => openSettings() }
    });
    return;
  }
  const doc = typeof getDoc === "function" ? getDoc() : {};
  const title = String(doc.title || "").trim();
  const markdown = String(doc.markdown || doc.body || "");

  let mode = "auto";
  let styleId = "";
  let generating = false;
  let controller = null;
  let previewDataUrl = "";
  let seq = 0;

  const body = el("div", "ai-cover-dialog");

  const modes = el("div", "seg ai-cover-modes");
  modes.setAttribute("role", "tablist");
  modes.setAttribute("aria-label", "封面生成方式");
  const modeOptions = [
    { id: "auto", label: "按文章内容" },
    { id: "prompt", label: "自己写提示词" }
  ];
  const modeButtons = modeOptions.map((option) => {
    const btn = el("button", "", option.label);
    btn.type = "button";
    btn.setAttribute("role", "tab");
    btn.dataset.mode = option.id;
    btn.addEventListener("click", () => setMode(option.id));
    modes.appendChild(btn);
    return btn;
  });
  body.appendChild(modes);

  const autoPanel = el("div", "ai-cover-panel");
  autoPanel.appendChild(el("div", "ai-cover-label", "选择封面风格"));
  const styleGrid = el("div", "ai-cover-styles");
  styleGrid.setAttribute("role", "radiogroup");
  styleGrid.setAttribute("aria-label", "封面风格");
  const styleButtons = COVER_STYLES.map((style) => {
    const btn = el("button", "ai-cover-style");
    btn.type = "button";
    btn.setAttribute("role", "radio");
    btn.setAttribute("aria-checked", "false");
    btn.dataset.style = style.id;
    btn.append(el("strong", "", style.name), el("span", "", style.desc));
    btn.addEventListener("click", () => {
      if (generating) return;
      styleId = style.id;
      for (const item of styleButtons) item.setAttribute("aria-checked", String(item === btn));
      setStatus("");
    });
    styleGrid.appendChild(btn);
    return btn;
  });
  autoPanel.appendChild(styleGrid);
  autoPanel.appendChild(el(
    "p",
    "ai-cover-hint",
    title ? `会读取标题《${title}》和正文节选，自动写画面提示词。` : "会读取正文节选，自动写画面提示词。"
  ));
  body.appendChild(autoPanel);

  const promptPanel = el("label", "ai-cover-panel ai-image-field");
  promptPanel.appendChild(el("span", "ai-cover-label", "提示词"));
  const promptInput = el("textarea", "input ai-cover-prompt");
  promptInput.rows = 5;
  promptInput.maxLength = 4000;
  promptInput.placeholder = "例如：深蓝色夜空下的城市天际线，一束暖光穿过云层，电影感摄影，构图简洁";
  promptPanel.appendChild(promptInput);
  promptPanel.hidden = true;
  body.appendChild(promptPanel);

  const previewBox = el("div", "ai-image-preview ai-cover-preview");
  previewBox.hidden = true;
  const previewImg = el("img");
  previewImg.alt = "生成的封面预览";
  previewImg.decoding = "async";
  previewBox.appendChild(previewImg);
  body.appendChild(previewBox);

  const statusEl = el("p", "ai-image-status", "");
  statusEl.setAttribute("role", "status");
  statusEl.setAttribute("aria-live", "polite");
  body.appendChild(statusEl);
  body.appendChild(el("p", "ai-image-note", "生成后按 3:4 裁剪，在弹窗内预览，点「设为封面」才会保存到当前长文。图片会发送到你配置的图片生成 AI。"));

  let cancelBtn = null;
  let stopBtn = null;
  let genBtn = null;
  let applyBtn = null;

  function setStatus(text, tone = "") {
    statusEl.textContent = text || "";
    statusEl.className = `ai-image-status${tone ? ` is-${tone}` : ""}`;
  }

  function syncUi() {
    previewBox.hidden = !previewDataUrl;
    if (previewDataUrl) previewImg.src = previewDataUrl;
    else previewImg.removeAttribute("src");
    promptInput.disabled = generating;
    for (const btn of modeButtons) btn.disabled = generating;
    for (const btn of styleButtons) btn.disabled = generating;
    if (cancelBtn) cancelBtn.hidden = generating;
    if (stopBtn) stopBtn.hidden = !generating;
    if (genBtn) {
      genBtn.disabled = generating;
      genBtn.textContent = generating ? "生成中…" : previewDataUrl ? "重新生成" : "生成封面";
      genBtn.classList.toggle("primary", !previewDataUrl);
    }
    if (applyBtn) {
      applyBtn.hidden = generating || !previewDataUrl;
    }
  }

  function setMode(next, { focus = false } = {}) {
    if (generating) return;
    mode = next === "prompt" ? "prompt" : "auto";
    autoPanel.hidden = mode !== "auto";
    promptPanel.hidden = mode !== "prompt";
    for (const btn of modeButtons) {
      const on = btn.dataset.mode === mode;
      btn.classList.toggle("active", on);
      btn.setAttribute("aria-selected", String(on));
      btn.tabIndex = on ? 0 : -1;
      if (on && focus) btn.focus();
    }
    setStatus("");
  }
  setMode("auto");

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
    const config = loadImageAIConfig();
    const invalid = validateImageAIConfig(config);
    if (invalid) {
      setStatus(invalid, "err");
      return;
    }
    let prompt = "";
    let style = null;
    if (mode === "prompt") {
      prompt = promptInput.value.trim();
      if (!prompt) {
        setStatus("先写提示词", "err");
        promptInput.focus();
        return;
      }
    } else {
      style = COVER_STYLES.find((item) => item.id === styleId);
      if (!style) {
        setStatus("先选一个封面风格", "err");
        return;
      }
      if (!title && !articleExcerpt(markdown)) {
        setStatus("文章还没有内容，先写一点内容，或改用「自己写提示词」", "err");
        return;
      }
    }
    // 必须在点击手势里同步申请权限
    const permission = requestOriginPermission(config.baseUrl);
    const token = ++seq;
    const active = new AbortController();
    controller = active;
    generating = true;
    setStatus("正在准备生成封面，可随时取消…");
    syncUi();

    (async () => {
      try {
        const granted = await permission;
        if (token !== seq || active.signal.aborted) return;
        if (!granted) throw new Error("还没有允许墨川访问这个接口。请到「设置 → AI 配置 → 图片生成 AI」再点一次「保存」并允许。");
        if (mode === "auto") {
          setStatus("正在根据文章内容构思封面…");
          prompt = await buildCoverPrompt({ title, markdown, style, signal: active.signal });
        }
        if (token !== seq || active.signal.aborted) return;
        setStatus("正在生成封面图，可能需要几十秒，可随时取消…");
        const raw = await generateImage({ config, prompt, size: "1024x1536", signal: active.signal });
        if (token !== seq || active.signal.aborted) return;
        setStatus("正在裁剪封面…");
        const dataUrl = await cropToCover(raw);
        if (token !== seq || active.signal.aborted) return;
        previewDataUrl = dataUrl;
        setStatus("封面已生成，确认满意后点击「设为封面」，或重新生成。", "ok");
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
    title: "AI 生成封面",
    text: "用图片生成 AI 给这篇长文做一张 3:4 封面，先预览再决定是否使用。",
    body,
    size: "m",
    className: "article-ai-cover-modal",
    dirty: () => !generating && (!!previewDataUrl || (mode === "prompt" ? promptInput.value.trim().length > 0 : !!styleId)),
    discardText: () => (previewDataUrl ? "这张封面预览还没应用到长文，确定放弃吗？" : "还没生成封面，确定放弃吗？"),
    initialFocus: ".ai-cover-style",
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
        label: "生成封面",
        kind: "primary",
        onClick: () => {
          startGeneration();
          return false;
        }
      },
      {
        id: "apply",
        label: "设为封面",
        kind: "primary",
        onClick: async ({ close }) => {
          if (generating || !previewDataUrl) return false;
          try {
            const ok = await onSetCover({ dataUrl: previewDataUrl, filename: "AI文章封面.jpg", width: 1080, height: 1440 });
            if (!ok) throw new Error("封面没有保存成功");
            previewDataUrl = "";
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

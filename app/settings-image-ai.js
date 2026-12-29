/**
 * 墨川 — 设置页「图片生成 AI 配置」
 *
 * 在「AI 配置」页下方：给图文编辑器的「文生图 / 图生图」单独配一套接口。
 * Key 只存在本机 localStorage，不进备份；保存 / 测试时向 Chrome 申请该接口的 host 权限。
 */

import {
  IMAGE_AI_PRESETS,
  clearImageAIConfig,
  imageAIPresetById,
  imageEditEndpoint,
  imageGenerationEndpoint,
  loadImageAIConfig,
  normalizeImageAIConfig,
  saveImageAIConfig,
  testImageAIConfig,
  validateImageAIConfig
} from "./image-ai-config.js";
import { requestOriginPermission } from "./ai-config.js";
import { confirmDialog, toast } from "./delete-undo.js";

const AI_TAB_KEY = "inkstream:ai-tab";

/** AI 配置页的「写作 AI / 图片生成 AI」切换，只展开当前那一块 */
export function mountAITabs() {
  const tabs = [...document.querySelectorAll("[data-ai-tab]")];
  const panes = [...document.querySelectorAll("[data-ai-pane]")];
  if (!tabs.length || !panes.length) return;
  function show(id, { persist = true, focus = false } = {}) {
    if (!tabs.some((tab) => tab.dataset.aiTab === id)) id = "writing";
    for (const tab of tabs) {
      const on = tab.dataset.aiTab === id;
      tab.classList.toggle("active", on);
      tab.setAttribute("aria-selected", String(on));
      tab.tabIndex = on ? 0 : -1;
      if (on && focus) tab.focus();
    }
    for (const pane of panes) pane.hidden = pane.dataset.aiPane !== id;
    if (persist) {
      try {
        localStorage.setItem(AI_TAB_KEY, id);
      } catch (e) {
        /* 存不上不影响切换 */
      }
    }
  }
  tabs.forEach((tab, idx) => {
    tab.addEventListener("click", () => show(tab.dataset.aiTab));
    tab.addEventListener("keydown", (event) => {
      const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
      if (!step && event.key !== "Home" && event.key !== "End") return;
      event.preventDefault();
      const next = event.key === "Home"
        ? tabs[0]
        : event.key === "End"
          ? tabs[tabs.length - 1]
          : tabs[(idx + step + tabs.length) % tabs.length];
      show(next.dataset.aiTab, { focus: true });
    });
  });
  let saved = "writing";
  try {
    saved = localStorage.getItem(AI_TAB_KEY) || "writing";
  } catch (e) {
    saved = "writing";
  }
  show(saved, { persist: false });
}

export function mountImageAI() {
  const form = document.getElementById("image-ai-form");
  if (!form) return;

  const providerSel = document.getElementById("image-ai-provider");
  const keyInput = document.getElementById("image-ai-key");
  const toggleKey = document.getElementById("image-ai-toggle-key");
  const baseInput = document.getElementById("image-ai-base");
  const modelInput = document.getElementById("image-ai-model");
  const endpointEl = document.getElementById("image-ai-endpoint");
  const hintEl = document.getElementById("image-ai-hint");
  const saveBtn = document.getElementById("image-ai-save");
  const testBtn = document.getElementById("image-ai-test");
  const clearBtn = document.getElementById("image-ai-clear");
  const statusEl = document.getElementById("image-ai-status");
  if (!providerSel || !keyInput || !baseInput || !modelInput || !saveBtn || !testBtn || !statusEl) return;

  let busy = false;
  let lastPreset = imageAIPresetById(loadImageAIConfig().provider) || IMAGE_AI_PRESETS[0];
  let filling = false;

  function showStatus(text, tone = "") {
    statusEl.textContent = text || "";
    statusEl.className = `ai-status${tone ? ` is-${tone}` : ""}`;
  }

  function updateEndpoint() {
    const base = baseInput.value.trim();
    if (endpointEl) {
      endpointEl.textContent = base
        ? `文生图：${imageGenerationEndpoint(base)} · 图生图：${imageEditEndpoint(base)}`
        : "接口地址一般写到 /v1；填好后这里会显示实际请求的地址";
    }
  }

  function setHint(preset) {
    if (hintEl) hintEl.textContent = (preset && preset.hint) || "";
  }

  for (const preset of IMAGE_AI_PRESETS) {
    const opt = document.createElement("option");
    opt.value = preset.id;
    opt.textContent = preset.name;
    providerSel.appendChild(opt);
  }

  function readForm() {
    const preset = imageAIPresetById(providerSel.value) || IMAGE_AI_PRESETS[0];
    const base = baseInput.value.trim();
    const model = modelInput.value.trim();
    let provider = preset.id;
    // 改了预设的接口地址，就按自定义 OpenAI Images 兼容处理，避免继续用该预设的特殊请求格式
    if (preset.id !== "custom" && base && base !== preset.baseUrl) provider = "custom";
    return normalizeImageAIConfig({
      provider,
      apiKey: keyInput.value,
      baseUrl: base,
      model
    });
  }

  function fill(config) {
    const cfg = normalizeImageAIConfig(config);
    const preset = imageAIPresetById(cfg.provider) || imageAIPresetsDefault();
    filling = true;
    providerSel.value = preset.id;
    keyInput.value = cfg.apiKey;
    baseInput.value = cfg.baseUrl;
    modelInput.value = cfg.model;
    lastPreset = preset;
    setHint(preset);
    updateEndpoint();
    filling = false;
  }

  function imageAIPresetsDefault() {
    return IMAGE_AI_PRESETS.find((p) => p.id === "openai") || IMAGE_AI_PRESETS[0];
  }

  function onProviderChange() {
    if (filling) return;
    const preset = imageAIPresetById(providerSel.value) || imageAIPresetsDefault();
    const prev = lastPreset;
    const baseNow = baseInput.value.trim();
    const modelNow = modelInput.value.trim();
    const baseUntouched = !baseNow || (prev && baseNow === prev.baseUrl);
    const modelUntouched = !modelNow || (prev && modelNow === prev.model);
    if (preset.id !== "custom") {
      if (baseUntouched) baseInput.value = preset.baseUrl;
      if (modelUntouched) modelInput.value = preset.model;
    }
    lastPreset = preset;
    setHint(preset);
    updateEndpoint();
    showStatus(
      preset.id === "custom"
        ? "填好兼容 /images/generations 和 /images/edits 的接口。"
        : `${preset.name}：${preset.hint || ""}`
    );
  }

  function setBusy(value, label) {
    busy = value;
    saveBtn.disabled = value;
    testBtn.disabled = value;
    providerSel.disabled = value;
    keyInput.disabled = value;
    baseInput.disabled = value;
    modelInput.disabled = value;
    if (clearBtn) clearBtn.disabled = value;
    testBtn.textContent = value ? label || "测试中…" : "测试连接";
  }

  fill(loadImageAIConfig());
  showStatus("");

  providerSel.addEventListener("change", onProviderChange);
  baseInput.addEventListener("input", updateEndpoint);
  if (toggleKey) {
    toggleKey.addEventListener("click", () => {
      const show = keyInput.type === "password";
      keyInput.type = show ? "text" : "password";
      toggleKey.textContent = show ? "隐藏" : "显示";
      toggleKey.setAttribute("aria-label", show ? "隐藏 API Key" : "显示 API Key");
    });
  }

  saveBtn.addEventListener("click", () => {
    if (busy) return;
    const cfg = readForm();
    const err = validateImageAIConfig(cfg);
    if (err) {
      showStatus(err, "err");
      (cfg.apiKey ? baseInput : keyInput).focus();
      return;
    }
    // 必须在点击手势里同步申请权限
    const permission = requestOriginPermission(cfg.baseUrl);
    showStatus("正在等待浏览器授权…");
    setBusy(true, "保存中…");
    permission
      .then((granted) => {
        if (!granted) {
          showStatus("没有获得访问这个接口的权限。请再点一次「保存」，并在浏览器的提示里点允许。", "err");
          return;
        }
        saveImageAIConfig(cfg);
        fill(loadImageAIConfig());
        showStatus("已保存。回图文编辑器就能用「文生图」「图生图」了。", "ok");
        toast("已保存图片生成 AI 配置", { tone: "success" });
      })
      .catch((e) => showStatus((e && e.message) || String(e), "err"))
      .finally(() => setBusy(false));
  });

  testBtn.addEventListener("click", () => {
    if (busy) return;
    const cfg = readForm();
    const err = validateImageAIConfig(cfg);
    if (err) {
      showStatus(err, "err");
      return;
    }
    const permission = requestOriginPermission(cfg.baseUrl);
    setBusy(true);
    showStatus("正在连接…");
    permission
      .then(async (granted) => {
        if (!granted) throw new Error("没有获得访问这个接口的权限，请再点一次并在提示里允许");
        return testImageAIConfig(cfg);
      })
      .then((reply) => {
        showStatus(`${reply || "连接成功"}。点「保存」后图文编辑器才能用。`, "ok");
        toast("图片生成接口连接成功", { tone: "success" });
      })
      .catch((e) => showStatus((e && e.message) || String(e), "err"))
      .finally(() => setBusy(false));
  });

  if (clearBtn) {
    clearBtn.addEventListener("click", async () => {
      if (busy) return;
      const ok = await confirmDialog({
        title: "清除图片生成 AI 配置？",
        text: "会删掉这台浏览器里保存的图片生成 API Key、接口地址和模型。已经生成的图片不受影响。",
        confirmLabel: "清除配置"
      });
      if (!ok) return;
      clearImageAIConfig();
      fill(loadImageAIConfig());
      showStatus("已清除。", "");
      toast("已清除图片生成 AI 配置");
    });
  }
}

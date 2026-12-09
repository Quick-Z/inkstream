/**
 * 墨川 — 设置页「AI 配置」
 *
 * 填一个 OpenAI 兼容或 Anthropic Messages 的接口（预设或自定义），保存后长文编辑器的「提升写作」和「续写」就能用。
 * Key 只写进本机 localStorage，不进备份；保存 / 测试时会向 Chrome 申请访问该接口的 host 权限。
 */

import {
  AI_PRESETS,
  clearAIConfig,
  hasOriginPermission,
  listAIModels,
  loadAIConfig,
  normalizeAIConfig,
  presetById,
  requestEndpoint,
  requestOriginPermission,
  saveAIConfig,
  testAIConfig,
  validateAIConfig
} from "./ai-config.js";
import { confirmDialog, toast } from "./delete-undo.js";
import { attachMenuKeys } from "./menu-keys.js";

const CHECK_SVG =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>';

function escapeHtml(value) {
  return String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escapeAttr(value) {
  return escapeHtml(value).replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

export function mountAI() {
  const pane = document.getElementById("ai");
  if (!pane) return;

  const trigger = document.getElementById("ai-provider-trigger");
  const menu = document.getElementById("ai-provider-menu");
  const valueEl = document.getElementById("ai-provider-value");
  const selectBox = document.getElementById("ai-provider-select");
  const keyInput = document.getElementById("ai-key");
  const baseInput = document.getElementById("ai-base");
  const modelInput = document.getElementById("ai-model");
  const modelCombo = document.getElementById("ai-model-combo");
  const modelToggle = document.getElementById("ai-model-toggle");
  const modelMenu = document.getElementById("ai-model-menu");
  const modelList = document.getElementById("ai-model-list");
  const modelHint = document.getElementById("ai-model-hint");
  const modelRefresh = document.getElementById("ai-model-refresh");
  const modelManual = document.getElementById("ai-model-manual");
  const endpointEl = document.getElementById("ai-endpoint");
  const toggleKey = document.getElementById("ai-toggle-key");
  const saveBtn = document.getElementById("ai-save");
  const testBtn = document.getElementById("ai-test");
  const clearBtn = document.getElementById("ai-clear");
  const statusEl = document.getElementById("ai-status");

  if (
    !trigger ||
    !menu ||
    !valueEl ||
    !selectBox ||
    !keyInput ||
    !baseInput ||
    !modelInput ||
    !modelCombo ||
    !modelToggle ||
    !modelMenu ||
    !modelList ||
    !modelHint ||
    !modelRefresh ||
    !modelManual ||
    !saveBtn ||
    !testBtn ||
    !statusEl
  )
    return;

  let provider = "openai";
  let menuOpen = false;
  let detachKeys = null;
  let busy = false;
  let modelMenuOpen = false;
  let modelCache = { key: "", models: [], at: 0 };
  let modelAbort = null;
  let modelRequest = 0;
  let detachModelKeys = null;

  const MODEL_CACHE_TTL = 5 * 60 * 1000;

  function showStatus(text, tone = "") {
    statusEl.textContent = text || "";
    statusEl.className = `ai-status${tone ? ` is-${tone}` : ""}`;
  }

  /* ---------------- 模型列表 ---------------- */

  function setModelHint(text, tone = "") {
    modelHint.textContent = text || "";
    modelHint.title = text || "";
    modelHint.className = `ai-field-hint${tone ? ` is-${tone}` : ""}`;
  }

  function defaultModelHint() {
    if (!baseInput.value.trim()) return "填好接口地址后可获取";
    if (!keyInput.value.trim()) return "填好 API Key 后可获取";
    return "从接口获取，也可直接输入";
  }

  function modelCacheKey(cfg) {
    return `${currentProtocol()}|${cfg.baseUrl}`;
  }

  function setModelMenuOpen(open) {
    modelMenuOpen = open;
    modelMenu.classList.toggle("hidden", !open);
    modelCombo.classList.toggle("is-open", open);
    modelInput.setAttribute("aria-expanded", open ? "true" : "false");
    modelToggle.setAttribute("aria-expanded", open ? "true" : "false");
    modelToggle.setAttribute("aria-label", open ? "收起可用模型" : "获取可用模型");
    if (open) {
      document.addEventListener("mousedown", onModelOutside, true);
      window.addEventListener("resize", positionModelMenu);
      requestAnimationFrame(positionModelMenu);
    } else {
      document.removeEventListener("mousedown", onModelOutside, true);
      window.removeEventListener("resize", positionModelMenu);
    }
  }

  function onModelOutside(e) {
    if (!modelCombo.contains(e.target)) closeModelMenu();
  }

  /** 下方放不下就翻到输入框上方，免得手机上列表被视口截掉 */
  function positionModelMenu() {
    if (!modelMenuOpen) return;
    modelMenu.classList.remove("is-above");
    const field = modelCombo.getBoundingClientRect();
    const below = window.innerHeight - field.bottom;
    const height = modelMenu.offsetHeight;
    if (below < height + 10 && field.top > height + 10) {
      modelMenu.classList.add("is-above");
    }
  }

  function closeModelMenu({ focusInput = false } = {}) {
    if (modelMenuOpen) {
      setModelMenuOpen(false);
      if (detachModelKeys) {
        detachModelKeys();
        detachModelKeys = null;
      }
    }
    if (focusInput) modelInput.focus({ preventScroll: true });
  }

  function attachModelMenuKeys(focusFirst = true) {
    if (detachModelKeys) detachModelKeys();
    detachModelKeys = attachMenuKeys(modelMenu, {
      itemSelector: ".menu-item",
      onClose: () => closeModelMenu(),
      returnFocus: modelToggle,
      focusFirst
    });
  }

  /** 换服务商 / 改接口 / 改 Key 后，旧列表和正在飞的请求都作废 */
  function resetModelState({ silent = false } = {}) {
    if (modelAbort) {
      modelAbort.abort();
      modelAbort = null;
    }
    modelRequest += 1;
    modelCache = { key: "", models: [], at: 0 };
    if (modelMenuOpen) closeModelMenu();
    if (!silent) setModelHint(defaultModelHint());
  }

  function renderModelLoading() {
    modelList.innerHTML =
      '<div class="ai-model-note ai-model-loading">' +
      '<span class="ai-model-spinner" aria-hidden="true"></span>' +
      "<span>正在获取模型列表…</span>" +
      "</div>";
    setModelHint("正在获取模型列表…");
    requestAnimationFrame(positionModelMenu);
  }

  function renderModelNotice(text, { error = false } = {}) {
    modelList.innerHTML = `<div class="ai-model-note${error ? " is-err" : ""}">${escapeHtml(text)}</div>`;
    requestAnimationFrame(positionModelMenu);
  }

  function renderModelList(models) {
    const current = modelInput.value.trim();
    modelList.innerHTML = models
      .map((model) => {
        const selected = model.id === current;
        return (
          `<button type="button" class="menu-item ai-model-item" role="option" data-model="${escapeAttr(model.id)}" title="${escapeAttr(model.id)}" aria-selected="${selected}">` +
          '<span class="menu-text">' +
          `<span class="ai-model-name">${escapeHtml(model.id)}</span>` +
          (model.label ? `<span class="menu-desc">${escapeHtml(model.label)}</span>` : "") +
          "</span>" +
          `<span class="menu-check" aria-hidden="true">${CHECK_SVG}</span>` +
          "</button>"
        );
      })
      .join("");

    modelList.querySelectorAll(".ai-model-item").forEach((item) => {
      item.addEventListener("click", () => {
        modelInput.value = item.dataset.model || "";
        updateEndpoint();
        closeModelMenu({ focusInput: true });
        setModelHint("已选择，可继续手动修改");
      });
    });
    setModelHint(`已获取 ${models.length} 个模型`, "ok");
    requestAnimationFrame(positionModelMenu);
  }

  async function loadModels(cfg, key, permission, open) {
    if (modelAbort) modelAbort.abort();
    const controller = new AbortController();
    modelAbort = controller;
    const req = ++modelRequest;

    try {
      if (permission) {
        const granted = await permission;
        if (!granted) throw new Error("没有获得访问这个接口的权限，请再点一次并在提示里允许");
      }
      const now = readForm();
      if (now.baseUrl !== cfg.baseUrl || now.apiKey !== cfg.apiKey || now.protocol !== cfg.protocol) return;
      const models = await listAIModels(cfg, { signal: controller.signal });
      if (req !== modelRequest) return;
      modelCache = { key, models, at: Date.now() };
      if (open && modelMenuOpen) {
        renderModelList(models);
        attachModelMenuKeys(true);
      } else {
        setModelHint(`已获取 ${models.length} 个模型`, "ok");
      }
    } catch (e) {
      if (e && e.name === "AbortError") return;
      if (req !== modelRequest) return;
      const message = e && e.message ? e.message : String(e);
      setModelHint("获取失败，可直接输入模型名", "err");
      if (open && modelMenuOpen) {
        renderModelNotice(message, { error: true });
        attachModelMenuKeys(true);
      }
    } finally {
      if (modelAbort === controller) modelAbort = null;
    }
  }

  /** 聚焦输入框时在后台预取；没有 host 权限就不弹授权，等用户点右侧箭头 */
  async function prefetchModels() {
    const cfg = readForm();
    if (!cfg.baseUrl || !cfg.apiKey) {
      setModelHint(defaultModelHint());
      return;
    }
    const key = modelCacheKey(cfg);
    if (modelCache.key === key && modelCache.models.length && Date.now() - modelCache.at < MODEL_CACHE_TTL) {
      setModelHint(`已获取 ${modelCache.models.length} 个模型`, "ok");
      return;
    }
    if (modelAbort) return;
    const granted = await hasOriginPermission(cfg.baseUrl);
    if (!granted) {
      setModelHint("点右侧箭头获取模型列表");
      return;
    }
    if (modelMenuOpen || modelAbort) return;
    const now = readForm();
    if (now.baseUrl !== cfg.baseUrl || now.apiKey !== cfg.apiKey || now.protocol !== cfg.protocol) return;
    setModelHint("正在获取模型列表…");
    loadModels(cfg, key, Promise.resolve(true), false);
  }

  function openModelMenu() {
    if (modelMenuOpen) {
      closeModelMenu({ focusInput: true });
      return;
    }
    const cfg = readForm();
    if (!cfg.baseUrl || !cfg.apiKey) {
      setModelMenuOpen(true);
      renderModelNotice(!cfg.baseUrl ? "先填接口地址，再来获取模型列表。" : "先填 API Key，再来获取模型列表。");
      attachModelMenuKeys(true);
      setModelHint(!cfg.baseUrl ? "先填接口地址" : "先填 API Key", "err");
      return;
    }

    const key = modelCacheKey(cfg);
    if (modelCache.key === key && modelCache.models.length && Date.now() - modelCache.at < MODEL_CACHE_TTL) {
      setModelMenuOpen(true);
      renderModelList(modelCache.models);
      attachModelMenuKeys(true);
      return;
    }

    // 必须在点击手势里同步申请权限，不能先 await
    const permission = requestOriginPermission(cfg.baseUrl);
    setModelMenuOpen(true);
    renderModelLoading();
    attachModelMenuKeys(true);
    loadModels(cfg, key, permission, true);
  }

  function onRefreshModels() {
    const cfg = readForm();
    if (!cfg.baseUrl || !cfg.apiKey) {
      renderModelNotice(!cfg.baseUrl ? "先填接口地址，再来获取模型列表。" : "先填 API Key，再来获取模型列表。");
      attachModelMenuKeys(true);
      setModelHint(!cfg.baseUrl ? "先填接口地址" : "先填 API Key", "err");
      return;
    }
    const permission = requestOriginPermission(cfg.baseUrl);
    if (!modelMenuOpen) setModelMenuOpen(true);
    renderModelLoading();
    attachModelMenuKeys(true);
    loadModels(cfg, modelCacheKey(cfg), permission, true);
  }

  function onManualModel() {
    closeModelMenu({ focusInput: true });
    setModelHint("可直接输入模型名");
  }

  function renderProviderMenu() {
    menu.innerHTML = "";
    AI_PRESETS.forEach((preset) => {
      const item = document.createElement("button");
      item.type = "button";
      item.className = "menu-item ai-select-item";
      item.dataset.value = preset.id;
      item.setAttribute("role", "option");
      item.setAttribute("aria-selected", "false");
      item.innerHTML =
        `<span class="menu-text"><span class="ai-select-name">${escapeHtml(preset.name)}</span>` +
        (preset.hint ? `<span class="menu-desc">${escapeHtml(preset.hint)}</span>` : "") +
        `</span><span class="menu-check" aria-hidden="true">${CHECK_SVG}</span>`;
      item.addEventListener("click", () => chooseProvider(preset.id));
      menu.appendChild(item);
    });
  }

  function setProviderValue(id) {
    const preset = presetById(id) || presetById("openai");
    provider = preset.id;
    valueEl.textContent = preset.name;
    trigger.dataset.value = preset.id;
    trigger.setAttribute("aria-label", `服务商：${preset.name}`);
    menu.querySelectorAll(".ai-select-item").forEach((item) => {
      const on = item.dataset.value === preset.id;
      item.classList.toggle("is-current", on);
      item.setAttribute("aria-selected", on ? "true" : "false");
    });
  }

  function onOutside(e) {
    if (selectBox.contains(e.target)) return;
    if (e.target && e.target.closest && e.target.closest('label[for="ai-provider-trigger"]')) return;
    closeMenu();
  }

  function openMenu() {
    if (menuOpen) return;
    menuOpen = true;
    menu.classList.remove("hidden");
    trigger.setAttribute("aria-expanded", "true");
    detachKeys = attachMenuKeys(menu, {
      onClose: () => closeMenu({ focusTrigger: true }),
      returnFocus: trigger,
      focusFirst: "current"
    });
    document.addEventListener("mousedown", onOutside, true);
  }

  function closeMenu({ focusTrigger = false } = {}) {
    if (menuOpen) {
      menuOpen = false;
      menu.classList.add("hidden");
      trigger.setAttribute("aria-expanded", "false");
      if (detachKeys) {
        detachKeys();
        detachKeys = null;
      }
      document.removeEventListener("mousedown", onOutside, true);
    }
    if (focusTrigger && trigger.isConnected) trigger.focus({ preventScroll: true });
  }

  function chooseProvider(id) {
    const preset = presetById(id);
    if (!preset) return;
    const prevPreset = presetById(provider);
    const prevBase = baseInput.value.trim();
    const prevModel = modelInput.value.trim();
    // 只替换没动过的字段：用户自己填的接口地址和模型，切服务商时原样留着
    const baseUntouched = !prevBase || (prevPreset && prevBase === prevPreset.baseUrl);
    const modelUntouched = !prevModel || (prevPreset && prevModel === prevPreset.model);
    const isCustom = preset.id === "custom" || preset.id === "custom-anthropic";
    resetModelState({ silent: true });
    setProviderValue(id);
    closeMenu({ focusTrigger: true });
    // 自定义项没有默认地址和模型，直接保留当前内容，不清空
    if (!isCustom) {
      if (baseUntouched) baseInput.value = preset.baseUrl;
      if (modelUntouched) modelInput.value = preset.model;
    }
    syncProtocolFields();
    setModelHint(defaultModelHint());
    const kept = isCustom || !baseUntouched || !modelUntouched;
    showStatus(
      kept
        ? `${preset.name}：接口地址和模型保持原样。`
        : preset.hint
          ? `${preset.name}：${preset.hint}`
          : ""
    );
  }

  function currentProtocol() {
    const preset = presetById(provider);
    return preset && preset.protocol === "anthropic" ? "anthropic" : "openai";
  }

  function updateEndpoint() {
    const url = requestEndpoint(baseInput.value, currentProtocol());
    endpointEl.textContent = url
      ? `实际请求：${url}`
      : "接口地址一般写到 /v1；填好后这里会显示实际请求的地址";
  }

  /** 切换服务商时，输入框的占位提示和「实际请求」跟着协议走 */
  function syncProtocolFields() {
    const protocol = currentProtocol();
    keyInput.placeholder = protocol === "anthropic" ? "sk-ant-…" : "sk-…";
    baseInput.placeholder = protocol === "anthropic" ? "https://api.anthropic.com/v1" : "https://api.openai.com/v1";
    modelInput.placeholder = "选择模型，或直接输入";
    updateEndpoint();
  }

  function fill(config) {
    const cfg = normalizeAIConfig(config);
    const preset = presetById(cfg.provider);
    let providerValue = preset ? preset.id : cfg.protocol === "anthropic" ? "custom-anthropic" : "custom";
    // 存的协议和预设有冲突时（手改过配置），按下拉里能表达这个协议的那一项显示
    if (cfg.protocol === "anthropic" && preset && preset.protocol !== "anthropic") providerValue = "custom-anthropic";
    setProviderValue(providerValue);
    keyInput.value = cfg.apiKey;
    baseInput.value = cfg.baseUrl;
    modelInput.value = cfg.model;
    syncProtocolFields();
    resetModelState({ silent: true });
    setModelHint(defaultModelHint());
  }

  function readForm() {
    // 改了预设的接口地址就当成自定义；模型可以换，服务商还是原来那个
    const preset = presetById(provider);
    const base = baseInput.value.trim();
    const model = modelInput.value.trim();
    const isPreset = preset && preset.id !== "custom" && preset.id !== "custom-anthropic";
    const providerId =
      isPreset && base !== preset.baseUrl
        ? preset.protocol === "anthropic"
          ? "custom-anthropic"
          : "custom"
        : provider;
    return normalizeAIConfig({
      provider: providerId,
      apiKey: keyInput.value,
      baseUrl: base,
      model
    });
  }

  function setBusy(value, label) {
    busy = value;
    saveBtn.disabled = value;
    testBtn.disabled = value;
    trigger.disabled = value;
    modelToggle.disabled = value;
    modelInput.disabled = value;
    if (clearBtn) clearBtn.disabled = value;
    testBtn.textContent = value ? label || "测试中…" : "测试连接";
    if (value) {
      closeMenu();
      closeModelMenu();
    }
  }

  renderProviderMenu();
  fill(loadAIConfig());
  showStatus("");

  trigger.addEventListener("click", () => {
    if (menuOpen) closeMenu();
    else openMenu();
  });
  trigger.addEventListener("keydown", (e) => {
    if (menuOpen || e.isComposing) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      openMenu();
    }
  });

  baseInput.addEventListener("input", () => {
    resetModelState();
    updateEndpoint();
  });
  keyInput.addEventListener("input", () => {
    resetModelState();
  });
  modelInput.addEventListener("input", updateEndpoint);
  modelInput.addEventListener("focus", () => {
    if (modelMenuOpen) closeModelMenu();
    prefetchModels();
  });
  modelInput.addEventListener("keydown", (e) => {
    if (e.isComposing) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!modelMenuOpen) openModelMenu();
    }
  });
  modelToggle.addEventListener("click", openModelMenu);
  modelRefresh.addEventListener("click", onRefreshModels);
  modelManual.addEventListener("click", onManualModel);

  if (toggleKey) {
    toggleKey.addEventListener("click", () => {
      const show = keyInput.type === "password";
      keyInput.type = show ? "text" : "password";
      toggleKey.textContent = show ? "隐藏" : "显示";
      toggleKey.setAttribute("aria-label", show ? "隐藏 API Key" : "显示 API Key");
    });
  }

  // 保存：先同步申请权限（必须在点击手势里），再写 localStorage
  saveBtn.addEventListener("click", () => {
    if (busy) return;
    const cfg = readForm();
    const err = validateAIConfig(cfg);
    if (err) {
      showStatus(err, "err");
      (cfg.apiKey ? baseInput : keyInput).focus();
      return;
    }
    const permission = requestOriginPermission(cfg.baseUrl);
    showStatus("正在等待浏览器授权…");
    busy = true;
    saveBtn.disabled = true;
    testBtn.disabled = true;
    modelToggle.disabled = true;
    modelInput.disabled = true;
    closeModelMenu();
    if (clearBtn) clearBtn.disabled = true;
    permission
      .then((granted) => {
        if (!granted) {
          showStatus("没有获得访问这个接口的权限。请再点一次「保存」，并在浏览器的提示里点允许。", "err");
          return;
        }
        saveAIConfig(cfg);
        fill(loadAIConfig());
        showStatus("已保存。回长文编辑器试试「提升写作」，或把光标放到段落末尾点「续写」。", "ok");
        toast("已保存 AI 配置", { tone: "success" });
      })
      .catch((e) => {
        showStatus(e && e.message ? e.message : String(e), "err");
      })
      .finally(() => {
        busy = false;
        saveBtn.disabled = false;
        testBtn.disabled = false;
        modelToggle.disabled = false;
        modelInput.disabled = false;
        if (clearBtn) clearBtn.disabled = false;
      });
  });

  // 测试：同样先申请权限；只测当前表单，不自动保存
  testBtn.addEventListener("click", () => {
    if (busy) return;
    const cfg = readForm();
    const err = validateAIConfig(cfg);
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
        return testAIConfig(cfg);
      })
      .then((reply) => {
        showStatus(`连接成功，模型回复：${String(reply || "OK").slice(0, 80)}。点「保存」后编辑器才能用。`, "ok");
        toast("AI 接口连接成功", { tone: "success" });
      })
      .catch((e) => {
        showStatus(e && e.message ? e.message : String(e), "err");
      })
      .finally(() => {
        setBusy(false);
      });
  });

  if (clearBtn) {
    clearBtn.addEventListener("click", async () => {
      if (busy) return;
      const ok = await confirmDialog({
        title: "清除 AI 配置？",
        text: "会删掉这台浏览器里保存的 API Key、接口地址和模型。已经写好的文稿不受影响。",
        confirmLabel: "清除配置"
      });
      if (!ok) return;
      clearAIConfig();
      fill(loadAIConfig());
      showStatus("已清除。", "");
      toast("已清除 AI 配置");
    });
  }
}

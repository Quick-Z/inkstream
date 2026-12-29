/**
 * 墨川 — 图片生成 AI 配置（图文编辑器的「文生图 / 图生图」用）
 *
 * 默认走 OpenAI Images API 兼容接口：
 *   文生图：POST {base}/images/generations
 *   图生图：POST {base}/images/edits（multipart，image + prompt）
 * 也兼容几个常见国内服务商：硅基流动用 image_size / batch_size，智谱用 size。
 *
 * 配置存在 localStorage 的 inkstream:image-ai-config 里：
 *   { provider, apiKey, baseUrl, model }
 * 和写作 AI 一样：这只存在本机，不进备份；只有用户点「文生图 / 图生图」时才会把提示词
 * （图生图还包括选中的那张参考图）发到用户自己填的接口。
 */

import { listAIModels } from "./ai-config.js";

export const IMAGE_AI_CONFIG_KEY = "inkstream:image-ai-config";

export const IMAGE_AI_SIZES = [
  { id: "1024x1024", label: "1:1 方图（1024×1024）" },
  { id: "1024x1536", label: "2:3 竖图（1024×1536）" },
  { id: "1536x1024", label: "3:2 横图（1536×1024）" }
];

export const IMAGE_AI_PRESETS = [
  {
    id: "openai",
    name: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    model: "gpt-image-1",
    hint: "官方 Images API；gpt-image-1 支持文生图和图生图（dall-e-3 只支持文生图）"
  },
  {
    id: "siliconflow",
    name: "硅基流动",
    baseUrl: "https://api.siliconflow.cn/v1",
    model: "Kwai-Kolors/Kolors",
    hint: "文生图；图生图请填写支持图片编辑的模型（需要接口支持传入参考图）"
  },
  {
    id: "zhipu",
    name: "智谱 GLM",
    baseUrl: "https://open.bigmodel.cn/api/paas/v4",
    model: "cogview-3-flash",
    hint: "文生图，有免费额度；模型名可改"
  },
  {
    id: "custom",
    name: "自定义（OpenAI Images 兼容）",
    baseUrl: "",
    model: "",
    hint: "中转站 / 自建网关；支持 /images/generations 和 /images/edits"
  }
];

const PRESET_BY_ID = new Map(IMAGE_AI_PRESETS.map((p) => [p.id, p]));

export function imageAIPresetById(id) {
  return PRESET_BY_ID.get(String(id || "")) || null;
}

export function normalizeImageAIConfig(raw) {
  const value = raw && typeof raw === "object" ? raw : {};
  const provider = PRESET_BY_ID.has(value.provider) ? value.provider : "openai";
  const preset = PRESET_BY_ID.get(provider);
  const baseUrl = String(value.baseUrl || (preset && preset.baseUrl) || "").trim().slice(0, 500);
  const model = String(value.model || (preset && preset.model) || "").trim().slice(0, 200);
  const apiKey = String(value.apiKey || "").trim().slice(0, 400);
  return { provider, apiKey, baseUrl, model };
}

export function loadImageAIConfig() {
  try {
    return normalizeImageAIConfig(JSON.parse(localStorage.getItem(IMAGE_AI_CONFIG_KEY) || "null"));
  } catch (e) {
    return normalizeImageAIConfig(null);
  }
}

export function saveImageAIConfig(config) {
  const clean = normalizeImageAIConfig(config);
  localStorage.setItem(IMAGE_AI_CONFIG_KEY, JSON.stringify(clean));
  return clean;
}

export function clearImageAIConfig() {
  localStorage.removeItem(IMAGE_AI_CONFIG_KEY);
}

export function isImageAIConfigured(config = loadImageAIConfig()) {
  return !!(config.apiKey && config.baseUrl && config.model);
}

export function validateImageAIConfig(config, { requireKey = true } = {}) {
  const clean = normalizeImageAIConfig(config);
  if (!clean.baseUrl) return "先填图片生成接口地址";
  if (!/^https?:\/\//i.test(clean.baseUrl)) return "接口地址要以 http:// 或 https:// 开头";
  if (!clean.model) return "先填图片模型名";
  if (requireKey && !clean.apiKey) return "先填 API Key";
  return "";
}

function imageRoot(baseUrl) {
  return String(baseUrl || "")
    .trim()
    .replace(/\/+$/, "")
    .replace(/\/images\/(?:generations|edits)$/i, "");
}

export function imageGenerationEndpoint(baseUrl) {
  const root = imageRoot(baseUrl);
  return root ? `${root}/images/generations` : "";
}

export function imageEditEndpoint(baseUrl) {
  const root = imageRoot(baseUrl);
  return root ? `${root}/images/edits` : "";
}

function pickMessage(data, raw) {
  const pick = (v) => {
    if (typeof v === "string" && v.trim()) return v.trim();
    if (v && typeof v === "object" && typeof v.message === "string" && v.message.trim()) return v.message.trim();
    return "";
  };
  const fromBody =
    pick(data && data.error && data.error.message) ||
    pick(data && data.error) ||
    pick(data && data.message) ||
    pick(data && data.msg) ||
    pick(data && data.detail);
  if (fromBody) return fromBody.slice(0, 300);
  const text = String(raw || "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
  return text ? text.slice(0, 300) : "";
}

function httpError(status, data, raw) {
  const msg = pickMessage(data, raw);
  if (status === 401 || status === 403) return new Error(`API Key 不对或没有权限：${msg || `HTTP ${status}`}`);
  if (status === 404) return new Error(`接口地址不对（404）：${msg || "请检查接口地址和模型"}`);
  if (status === 429) return new Error(`请求太频繁或额度用完了（429）：${msg || "稍后再试"}`);
  return new Error(msg || `图片生成接口返回 HTTP ${status}`);
}

async function postImage(url, init, signal, timeoutMs = 180000) {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const onAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener("abort", onAbort, { once: true });
  }
  let res, raw = "";
  try {
    res = await fetch(url, { ...init, signal: controller.signal });
    raw = await res.text().catch(() => "");
  } catch (e) {
    if (e && e.name === "AbortError") {
      if (timedOut) throw new Error("图片生成超时，请稍后再试或换更快的模型");
      throw e;
    }
    throw new Error("连不上图片生成接口，检查网络或接口地址");
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener("abort", onAbort);
  }
  let data = null;
  try {
    data = raw ? JSON.parse(raw) : null;
  } catch (e) {
    data = null;
  }
  if (!res.ok) throw httpError(res.status, data, raw);
  return { data, raw };
}

/** 从各家返回体里取一张图：data[].b64_json、data[].url、images[].url 都认 */
function pickImage(data) {
  const list = [];
  if (data && typeof data === "object") {
    if (Array.isArray(data.data)) list.push(...data.data);
    if (Array.isArray(data.images)) list.push(...data.images);
    if (Array.isArray(data.result)) list.push(...data.result);
    if (data.data && !Array.isArray(data.data) && typeof data.data === "object") list.push(data.data);
    if (data.image) list.push(data.image);
  }
  for (const item of list) {
    if (typeof item === "string") {
      if (/^data:image\//i.test(item)) return { dataUrl: item };
      if (/^https?:\/\//i.test(item)) return { url: item };
      continue;
    }
    if (!item || typeof item !== "object") continue;
    const b64 = item.b64_json || item.base64 || item.image_base64 || item.b64;
    if (typeof b64 === "string" && b64.trim()) {
      return { dataUrl: /^data:image\//i.test(b64) ? b64 : `data:image/png;base64,${b64}` };
    }
    const url = item.url || item.image_url || item.imageUrl;
    if (typeof url === "string" && /^data:image\//i.test(url)) return { dataUrl: url };
    if (typeof url === "string" && /^https?:\/\//i.test(url)) return { url };
  }
  return null;
}

function blobToDataUrl(blob) {
  if (typeof FileReader !== "undefined") {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(new Error("图片读取失败"));
      reader.readAsDataURL(blob);
    });
  }
  return blob.arrayBuffer().then((buffer) => {
    const bytes = new Uint8Array(buffer);
    let binary = "";
    for (let i = 0; i < bytes.length; i += 8192) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
    }
    return `data:${blob.type || "image/png"};base64,${btoa(binary)}`;
  });
}

async function toDataUrl(picked, signal) {
  if (picked.dataUrl) return picked.dataUrl;
  let res;
  try {
    res = await fetch(picked.url, { credentials: "omit", signal });
  } catch (e) {
    if (e && e.name === "AbortError") throw e;
    throw new Error("接口只返回了图片地址，浏览器下载失败；请换支持 b64_json 的接口或模型");
  }
  if (!res.ok) throw new Error(`接口返回的图片地址下载失败（${res.status}）`);
  const blob = await res.blob();
  if (!/^image\//i.test(blob.type || "")) throw new Error("接口返回的图片地址不是图片");
  return blobToDataUrl(blob);
}

export function imageDataUrlToFile(dataUrl, filename = "reference.png") {
  const raw = String(dataUrl || "");
  const comma = raw.indexOf(",");
  if (!/^data:image\//i.test(raw) || comma < 0) throw new Error("参考图片数据无效");
  const meta = raw.slice(0, comma);
  const mime = (meta.match(/^data:([^;]+)/i) || [])[1] || "image/png";
  const isBase64 = /;base64/i.test(meta);
  let bytes;
  if (isBase64) {
    const bin = atob(raw.slice(comma + 1));
    bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  } else {
    bytes = new TextEncoder().encode(decodeURIComponent(raw.slice(comma + 1)));
  }
  const name = String(filename || "reference.png").replace(/[\\/:*?"<>|]/g, "_");
  return new File([bytes], name, { type: mime });
}

/** 各家支持的尺寸不完全一样，按模型换到最接近的合法尺寸 */
function compatibleSize(clean, size) {
  if (clean.provider === "zhipu") {
    if (size === "1024x1536") return "768x1344";
    if (size === "1536x1024") return "1344x768";
    return size;
  }
  if (/^dall-e-3/i.test(clean.model)) {
    if (size === "1024x1536") return "1024x1792";
    if (size === "1536x1024") return "1792x1024";
    return size;
  }
  if (/^dall-e-2/i.test(clean.model)) return "1024x1024";
  return size;
}

function requestBody(clean, { prompt, size, reference }) {
  const realSize = compatibleSize(clean, size);
  if (clean.provider === "siliconflow") {
    const body = { model: clean.model, prompt, image_size: realSize, batch_size: 1 };
    if (reference) body.image = reference;
    return body;
  }
  if (clean.provider === "zhipu") {
    const body = { model: clean.model, prompt, size: realSize };
    if (reference) body.image = reference;
    return body;
  }
  const body = { model: clean.model, prompt, n: 1, size: realSize };
  // gpt-image-1 固定返回 b64_json，不接受 response_format；其他 OpenAI 兼容模型主动要 base64
  if (!/^gpt-image/i.test(clean.model)) body.response_format = "b64_json";
  if (reference) body.image = reference;
  return body;
}

async function requestImages(clean, { prompt, size, reference, signal }) {
  const headers = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${clean.apiKey}`,
    Accept: "application/json"
  };
  const body = requestBody(clean, { prompt, size, reference });
  const { data } = await postImage(imageGenerationEndpoint(clean.baseUrl), {
    method: "POST",
    headers,
    body: JSON.stringify(body)
  }, signal);
  const picked = pickImage(data);
  if (!picked) throw new Error("图片生成接口没有返回图片");
  return toDataUrl(picked, signal);
}

async function requestEdit(clean, { prompt, size, image, signal }) {
  if (clean.provider === "siliconflow" || clean.provider === "zhipu") {
    return requestImages(clean, { prompt, size, reference: image.dataUrl, signal });
  }
  const file = imageDataUrlToFile(image.dataUrl, image.filename || "reference.png");
  const form = new FormData();
  form.append("model", clean.model);
  form.append("prompt", prompt);
  form.append(/^gpt-image/i.test(clean.model) ? "image[]" : "image", file, file.name);
  form.append("n", "1");
  form.append("size", compatibleSize(clean, size));
  if (!/^gpt-image/i.test(clean.model)) form.append("response_format", "b64_json");
  const { data } = await postImage(imageEditEndpoint(clean.baseUrl), {
    method: "POST",
    headers: { Authorization: `Bearer ${clean.apiKey}`, Accept: "application/json" },
    body: form
  }, signal);
  const picked = pickImage(data);
  if (!picked) throw new Error("图片生成接口没有返回图片");
  return toDataUrl(picked, signal);
}

function normalizeRequest(clean, prompt, size) {
  const text = String(prompt || "").trim();
  if (!text) throw new Error("先写提示词");
  if (text.length > 4000) throw new Error("提示词太长了，最多 4000 字");
  const pickSize = IMAGE_AI_SIZES.some((s) => s.id === size) ? size : IMAGE_AI_SIZES[0].id;
  return { text, size: pickSize };
}

/** 文生图：返回可以直接放进图文的 dataURL */
export async function generateImage({ config, prompt, size = "1024x1024", signal } = {}) {
  const clean = normalizeImageAIConfig(config);
  const err = validateImageAIConfig(clean);
  if (err) throw new Error(err);
  const req = normalizeRequest(clean, prompt, size);
  return requestImages(clean, { ...req, prompt: req.text, signal });
}

/** 图生图：选一张图作为参考，返回新图的 dataURL */
export async function editImage({ config, prompt, image, size = "1024x1024", signal } = {}) {
  const clean = normalizeImageAIConfig(config);
  const err = validateImageAIConfig(clean);
  if (err) throw new Error(err);
  if (!image || !/^data:image\//i.test(String(image.dataUrl || ""))) throw new Error("先选一张参考图片");
  const req = normalizeRequest(clean, prompt, size);
  return requestEdit(clean, { ...req, prompt: req.text, image, signal });
}

/** 设置页的「测试连接」：先看接口的 /models；没有模型列表但接口有响应时也算可访问 */
export async function testImageAIConfig(config) {
  const clean = normalizeImageAIConfig(config);
  const err = validateImageAIConfig(clean);
  if (err) throw new Error(err);
  try {
    const models = await listAIModels({
      provider: "custom",
      protocol: "openai",
      apiKey: clean.apiKey,
      baseUrl: clean.baseUrl,
      model: clean.model
    });
    return models.length ? `连接成功，接口返回 ${models.length} 个模型` : "连接成功";
  } catch (e) {
    const msg = String((e && e.message) || e);
    if (/没有模型列表|\(404\)|404/.test(msg)) return "接口可以访问（没有返回模型列表）";
    throw e;
  }
}

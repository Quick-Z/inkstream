/**
 * 墨川 — AI 配置（长文编辑器「提升写作」用）
 *
 * 支持两种接口协议：
 *   · OpenAI 兼容：POST {base}/chat/completions，Authorization: Bearer
 *   · Anthropic Messages：POST {base}/v1/messages，x-api-key + anthropic-version
 *     浏览器直连官方接口时还要带 anthropic-dangerous-direct-browser-access: true
 * 服务商预设给一组常用的接口地址和模型，也可以选「自定义」填自己的
 *（中转站、Ollama、局域网网关、Anthropic Messages 兼容网关都行）。
 *
 * 配置存在 localStorage 的 inkstream:ai-config 里：
 *   { provider, protocol, apiKey, baseUrl, model, temperature }
 * protocol 是 "openai" 或 "anthropic"；老配置没有这个字段时按 OpenAI 兼容处理。
 * 这是扩展自己的源，网页读不到；备份白名单（backup-schema.js 的 LS_RULES）里没有这个键，
 * 所以导出的备份 zip 不会带 API Key。除了编辑器里点「提升写作」时把选中的文字发给你配置的接口，
 * 墨川不会把 Key 或文稿发到别处。
 *
 * 接口地址需要 host 权限才能从扩展页 fetch。manifest 的 optional_host_permissions 开了
 * https://* / http://*，保存或测试时由用户在点击里授权（requestOriginPermission 必须同步调用，
 * 见 settings-ai.js 的按钮处理）。
 */

export const AI_CONFIG_KEY = "inkstream:ai-config";

export const AI_PRESETS = [
  {
    id: "openai",
    name: "OpenAI",
    protocol: "openai",
    baseUrl: "https://api.openai.com/v1",
    model: "gpt-4o-mini",
    hint: "ChatGPT 官方接口"
  },
  {
    id: "deepseek",
    name: "DeepSeek",
    protocol: "openai",
    baseUrl: "https://api.deepseek.com/v1",
    model: "deepseek-chat",
    hint: "国内可直连，价格便宜"
  },
  {
    id: "moonshot",
    name: "月之暗面 Kimi",
    protocol: "openai",
    baseUrl: "https://api.moonshot.cn/v1",
    model: "moonshot-v1-8k",
    hint: "中文写作友好"
  },
  {
    id: "zhipu",
    name: "智谱 GLM",
    protocol: "openai",
    baseUrl: "https://open.bigmodel.cn/api/paas/v4",
    model: "glm-4-flash",
    hint: "有免费额度"
  },
  {
    id: "siliconflow",
    name: "硅基流动",
    protocol: "openai",
    baseUrl: "https://api.siliconflow.cn/v1",
    model: "Qwen/Qwen2.5-7B-Instruct",
    hint: "聚合多种开源模型"
  },
  {
    id: "anthropic",
    name: "Anthropic Messages（Claude）",
    protocol: "anthropic",
    baseUrl: "https://api.anthropic.com/v1",
    model: "claude-sonnet-4-5",
    hint: "Claude 官方 Messages 接口，模型名可改"
  },
  {
    id: "custom",
    name: "自定义（OpenAI 兼容）",
    protocol: "openai",
    baseUrl: "",
    model: "",
    hint: "中转站 / Ollama / 自建网关；本地模型 Key 可随便填个占位"
  },
  {
    id: "custom-anthropic",
    name: "自定义（Anthropic Messages）",
    protocol: "anthropic",
    baseUrl: "",
    model: "",
    hint: "Anthropic Messages 兼容的中转 / 自建网关"
  }
];

const PRESET_BY_ID = new Map(AI_PRESETS.map((p) => [p.id, p]));

export function presetById(id) {
  return PRESET_BY_ID.get(String(id || "")) || null;
}

/** 读配置：坏数据当没配过；字段一律裁成字符串，避免把对象塞进 fetch */
export function normalizeAIConfig(raw) {
  const value = raw && typeof raw === "object" ? raw : {};
  const provider = PRESET_BY_ID.has(value.provider)
    ? value.provider
    : value.protocol === "anthropic"
      ? "custom-anthropic"
      : "openai";
  const preset = PRESET_BY_ID.get(provider);
  const protocol = value.protocol === "anthropic" || (preset && preset.protocol === "anthropic")
    ? "anthropic"
    : "openai";
  const baseUrl = String(value.baseUrl || (preset && preset.baseUrl) || "").trim().slice(0, 500);
  const model = String(value.model || (preset && preset.model) || "").trim().slice(0, 160);
  const apiKey = String(value.apiKey || "").trim().slice(0, 400);
  const temperature = Number.isFinite(Number(value.temperature))
    ? Math.min(1.5, Math.max(0, Number(value.temperature)))
    : 0.4;
  return { provider, protocol, apiKey, baseUrl, model, temperature };
}

export function loadAIConfig() {
  try {
    const raw = JSON.parse(localStorage.getItem(AI_CONFIG_KEY) || "null");
    return normalizeAIConfig(raw);
  } catch (e) {
    return normalizeAIConfig(null);
  }
}

export function saveAIConfig(config) {
  const clean = normalizeAIConfig(config);
  localStorage.setItem(AI_CONFIG_KEY, JSON.stringify(clean));
  return clean;
}

export function clearAIConfig() {
  localStorage.removeItem(AI_CONFIG_KEY);
}

export function isAIConfigured(config = loadAIConfig()) {
  return !!(config.apiKey && config.baseUrl && config.model);
}

/** 保存 / 测试前的检查；没问题返回空串 */
export function validateAIConfig(config, { requireKey = true } = {}) {
  if (!config.baseUrl) return "先填接口地址";
  if (!/^https?:\/\//i.test(config.baseUrl)) return "接口地址要以 http:// 或 https:// 开头";
  if (!config.model) return "先填模型名";
  if (requireKey && !config.apiKey) return "先填 API Key";
  return "";
}

/** 接口地址 → 请求地址；已经写到 /chat/completions 的就不再补一层 */
export function chatEndpoint(baseUrl) {
  const base = String(baseUrl || "").trim().replace(/\/+$/, "");
  if (!base) return "";
  if (/\/chat\/completions$/i.test(base)) return base;
  return `${base}/chat/completions`;
}

/** 接口地址 → Anthropic Messages 请求地址；没写 /v1 的补上 /v1/messages */
export function messagesEndpoint(baseUrl) {
  const base = String(baseUrl || "").trim().replace(/\/+$/, "");
  if (!base) return "";
  if (/\/messages$/i.test(base)) return base;
  if (/\/v1$/i.test(base)) return `${base}/messages`;
  return `${base}/v1/messages`;
}

/** 按协议取实际请求地址；设置页的「实际请求」也用这个 */
export function requestEndpoint(baseUrl, protocol = "openai") {
  return protocol === "anthropic" ? messagesEndpoint(baseUrl) : chatEndpoint(baseUrl);
}

/** 接口地址 → 模型列表地址；OpenAI 兼容和 Anthropic Models 都挂在 /models */
export function modelsEndpoint(baseUrl, protocol = "openai") {
  const base = String(baseUrl || "").trim().replace(/\/+$/, "");
  if (!base) return "";
  if (/\/models$/i.test(base)) return base;
  const root = base.replace(/\/(chat\/completions|messages)$/i, "");
  if (protocol === "anthropic") {
    return /\/v1$/i.test(root) ? `${root}/models` : `${root}/v1/models`;
  }
  return `${root}/models`;
}

/** 从各家 /models 的返回体里抠出 { id, label }：兼容 OpenAI、Anthropic 和只返回数组的网关 */
export function extractModelList(data) {
  const buckets = [];
  if (Array.isArray(data)) buckets.push(data);
  if (data && typeof data === "object") {
    if (Array.isArray(data.data)) buckets.push(data.data);
    if (Array.isArray(data.models)) buckets.push(data.models);
    if (Array.isArray(data.result)) buckets.push(data.result);
  }

  const seen = new Set();
  const models = [];
  for (const bucket of buckets) {
    for (const item of bucket) {
      let id =
        typeof item === "string"
          ? item.trim()
          : item && typeof item === "object"
            ? String(item.id || item.model || item.name || "").trim()
            : "";
      if (!id) continue;
      // Gemini 的 name 带 models/ 前缀；顺手去掉，方便直接填进配置
      if (/^models\//i.test(id)) id = id.slice(7);
      if (seen.has(id)) continue;
      seen.add(id);
      const label =
        item && typeof item === "object"
          ? String(item.display_name || item.displayName || item.title || "").trim()
          : "";
      models.push({ id, label: label && label !== id ? label : "" });
      if (models.length >= 500) return models;
    }
  }
  return models;
}

/** 拉一次可用模型列表；失败抛的 message 可以直接给用户看 */
export async function listAIModels(config, { signal } = {}) {
  const clean = normalizeAIConfig(config);
  const url = modelsEndpoint(clean.baseUrl, clean.protocol);
  if (!url) throw new Error("还没填 AI 接口地址");
  if (!clean.apiKey) throw new Error("还没填 API Key");

  const headers = { Accept: "application/json" };
  if (clean.protocol === "anthropic") {
    headers["x-api-key"] = clean.apiKey;
    headers["anthropic-version"] = "2023-06-01";
    try {
      if (new URL(clean.baseUrl).host === "api.anthropic.com") {
        headers["anthropic-dangerous-direct-browser-access"] = "true";
      }
    } catch (e) {
      /* 地址不合法时交给 fetch 报错 */
    }
  } else {
    headers.Authorization = `Bearer ${clean.apiKey}`;
  }

  let res;
  let raw = "";
  let timedOut = false;
  const controller = new AbortController();
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, 15000);
  const onAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener("abort", onAbort, { once: true });
  }

  try {
    res = await fetch(url, { headers, signal: controller.signal });
    try {
      raw = await res.text();
    } catch (e) {
      if (e && e.name === "AbortError") throw e;
      raw = "";
    }
  } catch (e) {
    if (e && e.name === "AbortError") {
      if (timedOut) throw new Error("获取模型列表超时，可直接输入模型名");
      throw e;
    }
    throw new Error("连不上 AI 接口，检查网络或接口地址");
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
  if (!res.ok) {
    const msg = errorMessage(res.status, data, raw);
    if (res.status === 401 || res.status === 403) throw new Error(`API Key 不对或没有权限：${msg}`);
    if (res.status === 404) throw new Error("这个接口没有模型列表（404），可直接输入模型名");
    if (res.status === 429) throw new Error(`请求太频繁或额度用完了（429）：${msg}`);
    throw new Error(msg);
  }

  const models = extractModelList(data);
  if (!models.length) throw new Error("接口没有返回模型，可直接输入模型名");
  return models;
}

/** 接口地址 → host 权限的匹配模式，例如 https://api.openai.com/v1 → https://api.openai.com/* */
export function originPatternFor(baseUrl) {
  try {
    const url = new URL(String(baseUrl || "").trim());
    if (!/^https?:$/.test(url.protocol)) return "";
    return `${url.protocol}//${url.hostname}/*`;
  } catch (e) {
    return "";
  }
}

/**
 * 申请访问接口地址的 host 权限。
 * 必须在用户点击里同步调用（不能先 await 别的），否则 Chrome 不认这次手势。
 * 已经不是扩展页（本地静态预览）时直接放行，让 fetch 自己去报错。
 */
export function requestOriginPermission(baseUrl) {
  const pattern = originPatternFor(baseUrl);
  if (!pattern) return Promise.resolve(false);
  if (typeof chrome === "undefined" || !chrome.permissions || !chrome.permissions.request) {
    return Promise.resolve(true);
  }
  try {
    return Promise.resolve(chrome.permissions.request({ origins: [pattern] })).catch(() => false);
  } catch (e) {
    return Promise.resolve(false);
  }
}

/** 只查不申请，给编辑器在发请求前判断，免得只报一个 Failed to fetch */
export async function hasOriginPermission(baseUrl) {
  const pattern = originPatternFor(baseUrl);
  if (!pattern) return false;
  if (typeof chrome === "undefined" || !chrome.permissions || !chrome.permissions.contains) return true;
  try {
    return await chrome.permissions.contains({ origins: [pattern] });
  } catch (e) {
    return true;
  }
}

/** 从各家五花八门的错误体里抠一句人话 */
function errorMessage(status, data, raw) {
  const pick = (v) => (typeof v === "string" && v.trim() ? v.trim() : "");
  const fromBody =
    pick(data && data.error && data.error.message) ||
    pick(data && data.message) ||
    pick(data && data.error) ||
    pick(data && data.detail);
  if (fromBody) return fromBody.slice(0, 300);
  const text = String(raw || "")
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (text) return text.slice(0, 300);
  return `HTTP ${status}`;
}

function contentOf(data, protocol) {
  if (protocol === "anthropic") {
    if (data && typeof data.content === "string") return data.content;
    const parts = data && Array.isArray(data.content) ? data.content : [];
    return parts
      .map((part) => (part && part.type === "text" && typeof part.text === "string" ? part.text : ""))
      .join("");
  }
  const choice = data && Array.isArray(data.choices) ? data.choices[0] : null;
  if (!choice) return "";
  const c = choice.message ? choice.message.content : choice.text;
  if (typeof c === "string") return c;
  if (Array.isArray(c)) {
    return c
      .map((part) => (typeof part === "string" ? part : part && (part.text || part.content) ? part.text || part.content : ""))
      .join("");
  }
  return "";
}

/**
 * 调一次 AI 接口（OpenAI 兼容 / Anthropic Messages）。
 * 失败抛 Error（message 已经是可以直接给用户看的中文 / 服务商原话）。
 * @param {{config: object, messages: Array, maxTokens?: number, temperature?: number, signal?: AbortSignal}} opts
 */
export async function chatCompletion({ config, messages, maxTokens = 1200, temperature, signal }) {
  const clean = normalizeAIConfig(config);
  const protocol = clean.protocol;
  const isAnthropic = protocol === "anthropic";
  const url = requestEndpoint(clean.baseUrl, protocol);
  if (!url) throw new Error("还没填 AI 接口地址");
  if (!clean.apiKey) throw new Error("还没填 API Key");
  if (!clean.model) throw new Error("还没填模型名");

  const temp = Math.min(isAnthropic ? 1 : 1.5, Math.max(0, temperature == null ? clean.temperature : temperature));
  const headers = { "Content-Type": "application/json" };
  let body;
  if (isAnthropic) {
    headers["x-api-key"] = clean.apiKey;
    headers["anthropic-version"] = "2023-06-01";
    // 只有 Anthropic 官方接口默认不允许浏览器直连；自建网关一般会忽略这个头，
    // 但不加更省得某些中转的 CORS 白名单不认它。
    try {
      if (new URL(clean.baseUrl).host === "api.anthropic.com") {
        headers["anthropic-dangerous-direct-browser-access"] = "true";
      }
    } catch (e) {
      /* 地址不合法时交给后面的 fetch 报错 */
    }
    const system = messages
      .filter((m) => m && m.role === "system")
      .map((m) => String(m.content || ""))
      .filter(Boolean)
      .join("\n\n");
    const turns = messages
      .filter((m) => m && m.role !== "system")
      .map((m) => ({ role: m.role === "assistant" ? "assistant" : "user", content: Array.isArray(m.content) ? m.content : String(m.content || "") }))
      .filter((m) => m.content);
    if (!turns.length) throw new Error("没有要发给 AI 的内容");
    body = { model: clean.model, max_tokens: maxTokens, temperature: temp, messages: turns };
    if (system) body.system = system;
  } else {
    headers.Authorization = `Bearer ${clean.apiKey}`;
    body = {
      model: clean.model,
      messages,
      temperature: temp,
      max_tokens: maxTokens,
      stream: false
    };
  }

  let res;
  try {
    res = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal
    });
  } catch (e) {
    if (e && e.name === "AbortError") throw e;
    throw new Error("连不上 AI 接口，检查网络或接口地址");
  }

  const raw = await res.text().catch(() => "");
  let data = null;
  try {
    data = raw ? JSON.parse(raw) : null;
  } catch (e) {
    data = null;
  }
  if (!res.ok) {
    const msg = errorMessage(res.status, data, raw);
    if (res.status === 401 || res.status === 403) throw new Error(`API Key 不对或没有权限：${msg}`);
    if (res.status === 404) throw new Error(`接口地址不对（404）：${msg}`);
    if (res.status === 429) throw new Error(`请求太频繁或额度用完了（429）：${msg}`);
    throw new Error(msg);
  }
  const content = contentOf(data, protocol);
  if (!content.trim()) throw new Error("AI 没有返回内容");
  return content;
}

/** 设置页的「测试连接」：一句话短请求，确认 Key、地址和模型都能用 */
export async function testAIConfig(config) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    const reply = await chatCompletion({
      config,
      messages: [
        { role: "system", content: "你是一个连接测试助手。只回复 OK 两个字母，不要别的内容。" },
        { role: "user", content: "连接测试" }
      ],
      maxTokens: 8,
      temperature: 0,
      signal: controller.signal
    });
    return reply.trim();
  } finally {
    clearTimeout(timer);
  }
}

/** 所有 AI 写作提示共用：沿用原文语种，避免英文稿被翻成中文 */
const KEEP_LANGUAGE_RULE =
  "语言：沿用原文的语种和文字系统（英文就写英文、中文就写中文、日文就写日文），不要翻译，也不要混用不同语言。Keep the source language; do not translate.";

/** 提升写作的系统提示：保意思、保事实，只改表达；结构留给原文 */
export const IMPROVE_SYSTEM_PROMPT = [
  "你是一位写作编辑。",
  "请在不改变原意、事实、数字、专有名词和作者语气的前提下，改写用户给出的文字：",
  "更通顺、更清晰、更具体，删掉重复、空话和书面腔，让句子长短有变化。",
  "不要添加原文没有的信息，不要扩写成新的段落，不要改变段落顺序。",
  KEEP_LANGUAGE_RULE,
  "只输出改写后的正文，不要解释，不要加引号，不要用 Markdown 代码块。",
  "如果原文已经足够好，可以原样返回。"
].join("\n");

export function buildImproveMessages(text) {
  return [
    { role: "system", content: IMPROVE_SYSTEM_PROMPT },
    { role: "user", content: `请用原文的语言改写下面这段文字（不要翻译）：\n\n${text}` }
  ];
}

/** 续写的系统提示：顺着光标往下写，同时接住后文 */
export const CONTINUE_SYSTEM_PROMPT = [
  "你是一位写作助手。请在用户给出的【光标处】续写一段文字。",
  "要求：",
  "- 顺着前文往下写；如果给了后文，续写的结尾要能自然接到后文开头。",
  "- 如果后文为空，就把这一段自然收束，不要写「总之」「综上所述」这类总结句。",
  "- 只输出续写的内容本身：不要重复前文，不要改写后文，不要解释，不要加引号，不要用 Markdown。",
  "- 只写一段，不要换行、不要分段；长度跟着上下文走，大约 80–200 字（英文等语言按同等信息量）。",
  "- 保持原文的人称、语气、称呼和事实；不要编造原文没有的具体数据。",
  KEEP_LANGUAGE_RULE
].join("\n");

export function buildContinueMessages({ before, after }) {
  const parts = [`前文：\n${before || "（前面还没有内容）"}`];
  if (after) parts.push(`后文（续写要能自然接到这里）：\n${after}`);
  parts.push("请在光标处续写一段。");
  return [
    { role: "system", content: CONTINUE_SYSTEM_PROMPT },
    { role: "user", content: parts.join("\n\n") }
  ];
}

/** 短标题的系统提示：只发标题本身，不发正文 */
export const SHORT_TITLE_SYSTEM_PROMPT = [
  "你是一位新媒体编辑。",
  "用户会给你一个标题和一个字数上限，请把它改短：保留原标题的核心信息和具体名词，",
  "去掉可有可无的修饰、铺陈和口号，不要换一个话题，不要用「震惊」「必看」这类夸张词。",
  KEEP_LANGUAGE_RULE,
  "不要加书名号、引号或句末标点，不要解释。",
  "按用户要求的行数输出，一行一个标题。"
].join("\n");

export function buildShortTitleMessages(title, limit, count = 3, hint = "") {
  return [
    { role: "system", content: SHORT_TITLE_SYSTEM_PROMPT },
    {
      role: "user",
      content:
        `原标题：${title}\n` +
        (hint ? `平台要求：${hint}\n` : "") +
        `上限：${limit} 个字符（汉字、字母、标点各算一个）。\n` +
        `请给 ${count} 个不同角度的版本，每个都不超过 ${limit} 个字符。\n` +
        "只输出标题本身，一行一个；不要编号、不要引号、不要解释。"
    }
  ];
}

/** 起标题的系统提示：只发正文节选（优化时再带原标题） */
export const TITLE_SYSTEM_PROMPT = [
  "你是一位编辑，擅长起标题。",
  "用户会给你一篇文章的正文节选，请根据内容拟标题：",
  "准确概括文章，不夸大、不做标题党；具体，优先保留正文里的关键名词、数字和结论；",
  "长度自然精炼：中文标题一般在 8–28 个字，英文等其他语言按同等信息量控制，不要过长。",
  KEEP_LANGUAGE_RULE,
  "不要加书名号、引号、句末标点，也不要「标题：」这类前缀。",
  "只输出标题本身，一行一个，不要编号，不要解释。"
].join("\n");

export function buildTitleMessages({ mode = "generate", title = "", content = "", count = 3, limit = null } = {}) {
  const base =
    mode === "optimize" && title
      ? `原稿标题：${title}\n请在原稿基础上优化：保留原来的角度、关键信息和语言，让表达更准确、更有吸引力，但不要夸大或改成标题党。`
      : "请根据下面的正文起标题（用正文的语言）。";
  const instruction = limit ? `${base}\n这次每个标题都不要超过 ${limit} 个字符。` : base;
  return [
    { role: "system", content: TITLE_SYSTEM_PROMPT },
    {
      role: "user",
      content: `${instruction}\n\n正文（节选）：\n${content}\n\n请给 ${count} 个版本，一行一个。`
    }
  ];
}

/** 模型偶尔会把整段包进 ``` 或加「优化后：」，这里统一剥掉 */
export function cleanAIOutput(raw) {
  let text = String(raw || "").trim();
  if (!text) return "";
  text = text
    .replace(/^```[a-zA-Z0-9_-]*\s*\n?/, "")
    .replace(/\n?```$/, "")
    .trim();
  text = text
    .replace(/^(改写后|优化后|润色后|修改后|提升后)(的?(版本|文本|内容|文字))?\s*[:：]\s*/i, "")
    .replace(/^(improved|rewritten|revised|optimized|polished)(\s+(version|text|copy))?\s*[:：]\s*/i, "")
    .trim();
  if (text.length > 1) {
    const first = text[0];
    const last = text[text.length - 1];
    if ((first === "“" && last === "”") || (first === '"' && last === '"') || (first === "「" && last === "」")) {
      const inner = text.slice(1, -1);
      // 只有整段确实被一对引号包住才剥；正文里本来就有引号时不动
      if (!/[“”"]/.test(inner)) text = inner.trim();
    }
  }
  return text;
}

/** 续写只留一段：把模型偶尔多写的分段 / 「续写：」标签收掉 */
export function cleanContinueOutput(raw) {
  let text = cleanAIOutput(raw);
  if (!text) return "";
  text = text
    .replace(/\s*\n+\s*/g, " ")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
  text = text.replace(/^(续写|接着写|后续|继续写)(的?(内容|一段|文字))?\s*[:：]\s*/i, "").trim();
  return text;
}

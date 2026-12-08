/**
 * 墨川 — 翻译服务（对接接口，不在本机跑模型）
 *
 * 学沉浸式翻译的做法：正文和模型解耦，服务商是一个下拉，谁都能换。现在两种：
 *   - Google 翻译：免费、不用 Key，走 translate.googleapis.com 的批量接口，一次发多段；
 *   - AI 服务商：复用「设置 → AI 配置」那套（OpenAI 兼容 / Anthropic），质量更好，但要有 Key。
 *
 * 再加一家（DeepL、微软、有道、自建网关…）只要两步：在 PROVIDERS 里加一项，
 * 在 translateTexts 里补一个分支。上游返回的段数对不上就当这一段失败，绝不猜。
 */

import { chatCompletion, isAIConfigured, loadAIConfig, requestOriginPermission } from "./ai-config.js";
import { splitLong } from "../shared/translate-core.js";

/** Google 那台机器的 origin（运行时申请权限用） */
export const GOOGLE_ORIGIN = "https://translate.googleapis.com";
/** 直接出广告语：告诉用户「不用 Key」是不是这么回事 */
export const PROVIDERS = [
  {
    id: "google",
    name: "Google 翻译",
    hint: "免费，不用 Key；网络要能连上 translate.googleapis.com",
    needKey: false
  },
  {
    id: "ai",
    name: "AI 服务商",
    hint: "用「设置 → AI 配置」里配的接口和 Key，译文更顺",
    needKey: true
  }
];

export function providerById(id) {
  return PROVIDERS.find((p) => p.id === id) || PROVIDERS[0];
}

/** AI 服务商现在能不能用（配置齐了没） */
export function aiReady() {
  try {
    return isAIConfigured(loadAIConfig());
  } catch (e) {
    return false;
  }
}

/**
 * 发起请求之前该申请的权限。必须在用户点击里同步调用（不能先 await 别的东西）。
 * Google：运行时申请那一个域名；AI：申请用户自己填的接口地址。
 */
export function primePermission(providerId) {
  if (providerId === "google") return requestOriginPermission(GOOGLE_ORIGIN);
  if (providerId === "ai") {
    try {
      return requestOriginPermission(loadAIConfig().baseUrl);
    } catch (e) {
      return Promise.resolve(false);
    }
  }
  return Promise.resolve(true);
}

/* ------------------------------------------------------------------ */
/* Google 翻译                                                          */
/* ------------------------------------------------------------------ */

const GOOGLE_URL = `${GOOGLE_ORIGIN}/translate_a/t?client=dict-chrome-ex`;
const GOOGLE_MAX_PARTS = 8;
const GOOGLE_MAX_CHARS = 3600;

function googleErrorText(status) {
  if (status === 429) return "Google 翻译请求太频繁，等一会儿再试，或者换成 AI 服务商";
  if (status === 400) return "Google 翻译没看懂这段文字（400）";
  if (status >= 500) return "Google 翻译那边出错了，稍后再试";
  return `Google 翻译返回 ${status}`;
}

function flattenGoogle(data, expect) {
  if (typeof data === "string") return [data];
  if (!Array.isArray(data)) return [];
  if (data.every((x) => typeof x === "string")) return data;
  // 单段时有时是 [[["译文","原文",…]]]
  if (expect === 1 && Array.isArray(data[0])) {
    const first = data[0];
    const lines = Array.isArray(first) && Array.isArray(first[0]) ? first.map((s) => s[0]).join("") : first[0];
    if (typeof lines === "string") return [lines];
  }
  return [];
}

async function googleChunk(parts, sourceLanguage, targetLanguage, signal) {
  const body = new URLSearchParams();
  body.append("sl", sourceLanguage);
  body.append("tl", targetLanguage);
  parts.forEach((text) => body.append("q", text));
  let res;
  try {
    res = await fetch(GOOGLE_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
      body: body.toString(),
      credentials: "omit",
      signal
    });
  } catch (e) {
    if (e && e.name === "AbortError") throw e;
    throw new Error("连不上 Google 翻译：网络不通，或者还没允许墨川访问 translate.googleapis.com");
  }
  if (!res.ok) throw new Error(googleErrorText(res.status));
  const raw = await res.text().catch(() => "");
  let data = null;
  try {
    data = raw ? JSON.parse(raw) : null;
  } catch (e) {
    data = null;
  }
  const out = flattenGoogle(data, parts.length);
  if (out.length !== parts.length) throw new Error("Google 翻译返回的段数对不上，这一段先跳过");
  return out;
}

/** 把太长的段先切成小段，翻完再拼回去 */
function expandLong(texts) {
  const leaves = [];
  texts.forEach((text, owner) => {
    const body = String(text == null ? "" : text);
    if (body.length <= 1200) leaves.push({ owner, text: body });
    else splitLong(body, 1200).forEach((part) => leaves.push({ owner, text: part }));
  });
  return leaves;
}

async function translateWithGoogle(texts, opts) {
  const { sourceLanguage, targetLanguage, signal, onProgress } = opts;
  const leaves = expandLong(texts);
  const results = new Array(leaves.length).fill(null);

  // 分批：条数和总字数都别顶到接口上限
  let at = 0;
  while (at < leaves.length) {
    if (signal && signal.aborted) throw Object.assign(new Error("已停止"), { name: "AbortError" });
    const batch = [];
    let chars = 0;
    while (at < leaves.length && batch.length < GOOGLE_MAX_PARTS) {
      const len = leaves[at].text.length;
      if (batch.length && chars + len > GOOGLE_MAX_CHARS) break;
      batch.push(at);
      chars += len;
      at += 1;
    }
    const parts = batch.map((i) => leaves[i].text);
    try {
      const got = await googleChunk(parts, sourceLanguage, targetLanguage, signal);
      batch.forEach((leafIndex, k) => {
        results[leafIndex] = got[k];
      });
    } catch (e) {
      if (e && e.name === "AbortError") throw e;
      // 整批失败就退到逐段：一家接口偶尔对某一段抽风
      for (const leafIndex of batch) {
        try {
          const got = await googleChunk([leaves[leafIndex].text], sourceLanguage, targetLanguage, signal);
          results[leafIndex] = got[0];
        } catch (err) {
          if (err && err.name === "AbortError") throw err;
          results[leafIndex] = null;
        }
      }
    }
    if (typeof onProgress === "function") {
      const done = at;
      onProgress(done, leaves.length);
    }
  }

  // 拼回原本的段
  const out = new Array(texts.length).fill(null);
  let failed = 0;
  leaves.forEach((leaf, k) => {
    if (out[leaf.owner] == null) out[leaf.owner] = "";
    if (results[k] == null) failed += 1;
    else out[leaf.owner] += results[k];
  });
  texts.forEach((_, i) => {
    if (out[i] === "") out[i] = null;
  });
  return { texts: out, failed };
}

/* ------------------------------------------------------------------ */
/* AI 服务商                                                            */
/* ------------------------------------------------------------------ */

const AI_MAX_PARTS = 10;
const AI_MAX_CHARS = 2400;
const AI_SEP = "<|>";

function aiMessages(parts, sourceLanguage, targetLanguage) {
  const system = [
    "你是翻译引擎，只做翻译，不解释、不总结、不增删内容。",
    `把用户给出的每一段文字翻译成${targetLanguage}（原文语言：${sourceLanguage}）。`,
    `逐段输出译文，段与段之间用 ${AI_SEP} 分隔，顺序和段数必须与原文一致。`,
    "保留原文里的 Markdown 标记（如 ** 、++ 、== 、~~ 、反引号、链接地址）和 {{0}} 这类占位符，原样不动。",
    "除了译文和分隔符，不要输出任何别的字。"
  ].join("\n");
  return [
    { role: "system", content: system },
    { role: "user", content: parts.join(`\n${AI_SEP}\n`) }
  ];
}

function splitAIOutput(raw, expect) {
  const text = String(raw || "")
    .replace(/^```[a-z]*\n?/i, "")
    .replace(/```$/, "")
    .trim();
  const parts = text.split(AI_SEP).map((s) => s.trim());
  if (parts.length === expect) return parts;
  // 模型偶尔把分隔符写成 <> 或 |||，只在段数对得上时才认
  for (const alt of ["<<<>>>", "<|", "|||", "\n\n"]) {
    const guess = text.split(alt).map((s) => s.trim());
    if (guess.length === expect) return guess;
  }
  return null;
}

async function translateWithAI(texts, opts) {
  const { sourceLanguage, targetLanguage, signal, onProgress } = opts;
  const config = loadAIConfig();
  if (!isAIConfigured(config)) throw new Error("还没配置 AI 服务商：去「设置 → AI 配置」填好接口、Key 和模型");

  const out = new Array(texts.length).fill(null);
  let failed = 0;
  let done = 0;

  let at = 0;
  while (at < texts.length) {
    if (signal && signal.aborted) throw Object.assign(new Error("已停止"), { name: "AbortError" });
    const batch = [];
    let chars = 0;
    while (at < texts.length && batch.length < AI_MAX_PARTS) {
      const len = String(texts[at]).length;
      if (batch.length && chars + len > AI_MAX_CHARS) break;
      batch.push(at);
      chars += len;
      at += 1;
    }
    const parts = batch.map((i) => String(texts[i]));
    try {
      const raw = await chatCompletion({
        config,
        messages: aiMessages(parts, sourceLanguage, targetLanguage),
        maxTokens: 4000,
        temperature: 0.2,
        signal
      });
      const got = splitAIOutput(raw, parts.length);
      if (!got) throw new Error("AI 返回的段数对不上");
      batch.forEach((textIndex, k) => {
        out[textIndex] = got[k];
      });
    } catch (e) {
      if (e && e.name === "AbortError") throw e;
      // 整批不成，退到一段一段来
      for (const textIndex of batch) {
        try {
          const raw = await chatCompletion({
            config,
            messages: aiMessages([String(texts[textIndex])], sourceLanguage, targetLanguage),
            maxTokens: 2000,
            temperature: 0.2,
            signal
          });
          out[textIndex] = String(raw || "").trim();
        } catch (err) {
          if (err && err.name === "AbortError") throw err;
          out[textIndex] = null;
        }
      }
    }
    done = at;
    if (typeof onProgress === "function") onProgress(done, texts.length);
    if (!out.some((v) => v == null)) break;
  }

  texts.forEach((_, i) => {
    if (out[i] == null || !String(out[i]).trim()) {
      out[i] = null;
      failed += 1;
    }
  });
  return { texts: out, failed };
}

/* ------------------------------------------------------------------ */
/* 出口                                                                 */
/* ------------------------------------------------------------------ */

/**
 * @param {string[]} texts 要翻的文字（已经用占位符遮好）
 * @param {{
 *   provider: "google"|"ai",
 *   sourceLanguage: string,
 *   targetLanguage: string,
 *   signal?: AbortSignal,
 *   onProgress?: (done:number, total:number)=>void
 * }} opts
 * @returns {Promise<{texts:(string|null)[], failed:number}>} 失败的那几段是 null
 */
export async function translateTexts(texts, opts) {
  const list = Array.isArray(texts) ? texts : [];
  if (!list.length) return { texts: [], failed: 0 };
  if (!opts || !opts.targetLanguage) throw new Error("还没选目标语言");
  if (opts.provider === "ai") return translateWithAI(list, opts);
  return translateWithGoogle(list, opts);
}

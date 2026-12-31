/**
 * 墨川 — 从 AI 选题提案派生本地长文、图文、内容计划或复制提纲
 *
 * 把关联的旧作复盘与外部热点来源一起带入文稿溯源字段（source / topicSources），
 * 形成「复盘与热点 → 选题 → 文稿 / 计划」的数据血缘。
 */

import { saveDoc, updateDocs } from "./store.js";
import { getDefaultThemeId } from "./themes.js";
import { upsertPhotoEntry, notifyPhotoChange } from "./photo-index.js";
import { safeHttpUrl } from "./source-bar.js";
import { openAppPage } from "./nav.js";
import { editContentItem } from "./content-plan-form.js";

function notifyArticlesSync() {
  try {
    const ch = new BroadcastChannel("inkstream:sync");
    ch.postMessage({ type: "articles" });
    ch.close();
  } catch {
    /* ignore */
  }
}

export function kindFromFormat(format) {
  const text = String(format || "");
  if (/图文|图集|贴图|小红书|卡片/.test(text)) return "gallery";
  if (/视频|短片|vlog/i.test(text)) return "video";
  return "article";
}

export function collectTopicProvenance(idea, history = [], sources = []) {
  const matchedHistory = (history || []).filter((h) => idea.history?.includes(h.key));
  const matchedSources = (sources || []).filter((s) => idea.sources?.includes(s.key));
  const topicSources = [];
  for (const src of matchedSources) {
    for (const item of src.links || []) {
      const url = safeHttpUrl(item.url);
      topicSources.push({
        kind: "news",
        title: src.title || "",
        site: item.site || "",
        url,
        date: item.date || src.date || "",
        discussion: item.story ? `https://news.ycombinator.com/item?id=${item.story}` : ""
      });
    }
  }
  for (const row of matchedHistory) {
    topicSources.push({
      kind: "review",
      title: row.title || "",
      platform: row.platform || "",
      url: safeHttpUrl(row.url)
    });
  }
  const primaryUrl = topicSources.find((item) => item.url)?.url || "";
  const primaryTitle = matchedSources[0]?.title || matchedHistory[0]?.title || "";
  const source = {
    platform: "AI 选题",
    ...(primaryTitle ? { author: primaryTitle } : {}),
    ...(primaryUrl ? { url: primaryUrl } : {})
  };
  return { matchedHistory, matchedSources, source, topicSources };
}

function formatReferencesMarkdown(matchedHistory, matchedSources) {
  const lines = [];
  for (const row of matchedHistory) {
    const url = safeHttpUrl(row.url);
    const label = [row.platform, `《${row.title}》`].filter(Boolean).join(" · ");
    lines.push(url ? `- 历史复盘：${label} — [原文链接](<${url}>)` : `- 历史复盘：${label}`);
  }
  for (const src of matchedSources) {
    const links = (src.links || [])
      .map((item) => {
        const parts = [];
        const url = safeHttpUrl(item.url);
        if (url) parts.push(`[${item.site || "原始来源"}](<${url}>)`);
        if (item.story) parts.push(`[核对讨论](<https://news.ycombinator.com/item?id=${item.story}>)`);
        return parts.join(" · ");
      })
      .filter(Boolean);
    const date = src.date ? `（${String(src.date).slice(0, 10)}）` : "";
    lines.push(`- 近期动态：${src.title}${date}${links.length ? ` — ${links.join(" / ")}` : ""}`);
  }
  return lines;
}

function formatReferencesPlain(matchedHistory, matchedSources) {
  const lines = [];
  for (const row of matchedHistory) {
    const url = safeHttpUrl(row.url);
    const label = [row.platform, `《${row.title}》`].filter(Boolean).join(" · ");
    lines.push(url ? `- 历史复盘：${label} ${url}` : `- 历史复盘：${label}`);
  }
  for (const src of matchedSources) {
    const links = (src.links || [])
      .flatMap((item) => [safeHttpUrl(item.url), item.story ? `https://news.ycombinator.com/item?id=${item.story}` : ""])
      .filter(Boolean);
    lines.push(`- 近期动态：${src.title}${links.length ? ` ${links.join(" ")}` : ""}`);
  }
  return lines;
}

export function buildArticleMarkdown(idea, matchedHistory, matchedSources) {
  const sections = [];
  const meta = [];
  if (idea.reader) meta.push(`> 目标读者：${idea.reader}`);
  if (idea.angle) meta.push(`> 切入角度：${idea.angle}`);
  if (meta.length) sections.push(meta.join("\n"));

  const body = ["## 写作思路", idea.angle || ""];
  if (matchedHistory.length && idea.delta) {
    body.push(`从《${matchedHistory[0].title}》延伸：${idea.delta}`);
  }
  sections.push(body.filter(Boolean).join("\n\n"));

  if (idea.verify) {
    sections.push(`## 待验证要点\n\n- [ ] ${idea.verify}`);
  }

  const refs = formatReferencesMarkdown(matchedHistory, matchedSources);
  if (refs.length) {
    sections.push(`## 参考依据\n\n${refs.join("\n")}`);
  }

  return sections.join("\n\n") + "\n";
}

export function buildPhotoBody(idea, matchedHistory, matchedSources) {
  const lines = [];
  if (idea.angle) lines.push(idea.angle);
  if (idea.reader) lines.push(`适合读者：${idea.reader}`);
  if (matchedHistory.length && idea.delta) lines.push(`延伸方向：${idea.delta}`);
  if (idea.verify) lines.push(`待验证：${idea.verify}`);
  const refs = formatReferencesPlain(matchedHistory, matchedSources);
  if (refs.length) lines.push("参考依据：\n" + refs.join("\n"));
  return lines.join("\n\n");
}

export function buildCopyOutline(idea, matchedHistory, matchedSources) {
  const lines = [
    idea.title,
    idea.format ? `形式：${idea.format}` : "",
    idea.reader ? `目标读者：${idea.reader}` : "",
    idea.angle ? `切入角度：${idea.angle}` : "",
    matchedHistory.length && idea.delta ? `旧作延伸（${matchedHistory[0].title}）：${idea.delta}` : "",
    idea.verify ? `待验证：${idea.verify}` : ""
  ].filter(Boolean);
  const refs = formatReferencesPlain(matchedHistory, matchedSources);
  if (refs.length) lines.push("参考依据：\n" + refs.join("\n"));
  return lines.join("\n");
}

export async function createArticleFromTopic(idea, history, sources) {
  const now = Date.now();
  const id = "a" + now.toString(36) + Math.random().toString(36).slice(2, 6);
  const title = String(idea.title || "").trim() || "未命名长文";
  const { matchedHistory, matchedSources, source, topicSources } = collectTopicProvenance(idea, history, sources);
  const markdown = buildArticleMarkdown(idea, matchedHistory, matchedSources);
  const doc = {
    title,
    markdown,
    theme: getDefaultThemeId(),
    updatedAt: now,
    source,
    ...(topicSources.length ? { topicSources } : {})
  };
  const entry = { id, title, updatedAt: now };
  await updateDocs(["article-index", "article:" + id], ([current]) => {
    const list = Array.isArray(current) ? current.filter((a) => a && a.id !== id) : [];
    return [[entry, ...list], doc];
  });
  notifyArticlesSync();
  await openAppPage("editor.html", { query: { doc: id }, reuse: false });
  return id;
}

export async function createPhotoFromTopic(idea, history, sources) {
  const now = Date.now();
  const id = "p" + now.toString(36) + Math.random().toString(36).slice(2, 6);
  const title = String(idea.title || "").trim() || "未命名图文";
  const { matchedHistory, matchedSources, source, topicSources } = collectTopicProvenance(idea, history, sources);
  const body = buildPhotoBody(idea, matchedHistory, matchedSources);
  await saveDoc(
    {
      title,
      body,
      updatedAt: now,
      source,
      ...(topicSources.length ? { topicSources } : {})
    },
    "photo:" + id
  );
  await upsertPhotoEntry({ id, title, updatedAt: now, count: 0, cover: null }, { front: true });
  notifyPhotoChange("created", id);
  await openAppPage("photo.html", { query: { doc: id }, reuse: false });
  return id;
}

export async function addTopicToPlan(idea, history) {
  const matchedHistory = (history || []).filter((h) => idea.history?.includes(h.key));
  return editContentItem({
    group: "schedules",
    initial: {
      title: String(idea.title || "").trim(),
      kind: kindFromFormat(idea.format),
      platform: matchedHistory[0]?.platform || ""
    }
  });
}

export async function copyTopicOutline(idea, history, sources) {
  const { matchedHistory, matchedSources } = collectTopicProvenance(idea, history, sources);
  const text = buildCopyOutline(idea, matchedHistory, matchedSources);
  if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    await navigator.clipboard.writeText(text);
    return text;
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.append(area);
  area.select();
  document.execCommand?.("copy");
  area.remove();
  return text;
}

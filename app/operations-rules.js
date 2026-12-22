/** 运营规则（开发者版）。跟随默认的平台只记录选择，运行前才解析实际规则。 */
import { xhsOperations } from "../shared/operations-xhs.js";
import { instagramOperations } from "../shared/operations-instagram.js";
import { juejinPinOperations } from "../shared/operations-juejin.js";

// 新接入的平台默认跟随公共规则，用户勾选后才参与运行。
export const OPERATIONS = {
  xhs: { ...xhsOperations, enabledByDefault: true },
  instagram: { ...instagramOperations, enabledByDefault: false },
  juejin_pin: { ...juejinPinOperations, enabledByDefault: false }
};
export const MAX_LIKES = 20;
export const MAX_COMMENTS = 20;
export const COMMENT_LANGUAGES = {
  auto: "跟随原帖", "zh-CN": "简体中文", "zh-TW": "繁體中文", en: "English", ja: "日本語",
  ko: "한국어", es: "Español", fr: "Français", de: "Deutsch", pt: "Português", it: "Italiano",
  ru: "Русский", ar: "العربية", th: "ไทย", vi: "Tiếng Việt", id: "Bahasa Indonesia"
};
export const MAX_BROWSES = 20;
export const MAX_BROWSE_SECONDS = 60;
export const MAX_KEYWORDS = 10;
export const fold = (s) => s.normalize("NFKC").toLowerCase();

// 记录原始位置。点击「咖啡豆、咖啡」里的第二个标签时不能选中第一个词的前半段。
export function wordEntries(value) {
  const unique = new Map();
  for (const part of String(value || "").matchAll(/[^\n,，、]+/g)) {
    const word = part[0].trim();
    const key = fold(word);
    if (word && !unique.has(key)) unique.set(key, { word, offset: part.index + part[0].indexOf(word) });
  }
  return [...unique.values()];
}

export function words(value) {
  return wordEntries(value).map(entry => entry.word);
}

// 保留输入中的空行和暂时不合法的值。保存草稿不会自动改动用户输入的数量。
function draft(raw) {
  return {
    keywords: typeof raw?.keywords === "string" ? raw.keywords : "",
    exclude: typeof raw?.exclude === "string" ? raw.exclude : "",
    matchAll: raw?.matchAll === true,
    // 过去的「开始点赞」需要另行确认。旧规则只沿用数量，不能自动获得点赞授权。
    browse: typeof raw?.browse === "boolean" ? raw.browse : raw?.like !== true && raw?.comment !== true,
    like: raw?.like === true,
    comment: raw?.comment === true,
    commentLimit: String(raw?.commentLimit ?? 3),
    commentLanguage: typeof raw?.commentLanguage === "string" ? raw.commentLanguage : "auto",
    commentPrompt: typeof raw?.commentPrompt === "string" ? raw.commentPrompt : "",
    commentAvoid: typeof raw?.commentAvoid === "string" ? raw.commentAvoid : "",
    browseLimit: String(raw?.browseLimit ?? raw?.limit ?? 5),
    browseMin: String(raw?.browseMin ?? raw?.browseSeconds ?? 2),
    browseMax: String(raw?.browseMax ?? raw?.browseSeconds ?? 6),
    workHours: raw?.workHours === true,
    workStart: typeof raw?.workStart === "string" ? raw.workStart : "09:00",
    workEnd: typeof raw?.workEnd === "string" ? raw.workEnd : "12:00",
    repeat: raw?.repeat === true,
    likeLimit: String(raw?.likeLimit ?? raw?.limit ?? 5)
  };
}

export function operationConfig(raw, adapters = OPERATIONS) {
  const platforms = {};
  for (const [id, adapter] of Object.entries(adapters)) {
    const saved = raw?.platforms?.[id];
    const custom = saved?.custom ? draft(saved.custom) : null;
    platforms[id] = {
      enabled: typeof saved?.enabled === "boolean" ? saved.enabled : !!adapter.enabledByDefault,
      useDefault: !custom || saved.useDefault !== false,
      custom
    };
  }
  // 旧页面在同一个键下保存的是单个平台的平铺表单。
  const defaults = raw?.defaults ?? (Object.hasOwn(adapters, raw?.platform) ? raw : null);
  return { defaults: draft(defaults), platforms };
}

export function effectiveRule(config, id) {
  const entry = config.platforms[id];
  return entry.useDefault ? config.defaults : entry.custom;
}

export function operationRule(raw) {
  const { keywords, exclude, matchAll, browse, like, browseLimit, likeLimit, browseMin, browseMax,
    workHours, workStart, workEnd, repeat, comment, commentLimit, commentLanguage, commentPrompt, commentAvoid } = draft(raw);
  const terms = words(keywords);
  const omitted = words(exclude);
  const all = matchAll === true && terms.length > 1;
  function invalid(field, message) {
    throw Object.assign(new Error(message), { field });
  }
  if (!browse && !like && !comment) invalid("browse", "请至少开启浏览、点赞或评论中的一项");
  if (comment && !Object.hasOwn(COMMENT_LANGUAGES, commentLanguage)) invalid("commentLanguage", "请选择评论语言");
  if (comment && commentPrompt.length > 500) invalid("commentPrompt", "评论要求最多 500 字");
  if (comment && commentAvoid.length > 500) invalid("commentAvoid", "反向提示词最多 500 字");
  if (!terms.length) invalid("keywords", "请填写至少一个关键词");
  if (terms.length > MAX_KEYWORDS || terms.some((s) => s.length > 50)) invalid("keywords", `最多 ${MAX_KEYWORDS} 个关键词，每个最多 50 个字`);
  const blocked = terms.filter((term) => omitted.some((word) => fold(term).includes(fold(word))));
  if (blocked.length && (all || blocked.length === terms.length)) {
    invalid("exclude", "排除词会过滤掉所有匹配的帖子，请调整排除词");
  }
  function amount(field, value, max, label) {
    const n = Number(value);
    if (!Number.isInteger(n) || n < 1 || n > max) invalid(field, `${label}应为 1 到 ${max} 之间的整数`);
    return n;
  }
  const min = browse ? amount("browseMin", browseMin, MAX_BROWSE_SECONDS, "最短停留秒数") : 0;
  const max = browse ? amount("browseMax", browseMax, MAX_BROWSE_SECONDS, "最长停留秒数") : 0;
  if (min > max) invalid("browseMax", "最长停留时间不能小于最短时间");
  if (workHours) {
    const time = /^([01]\d|2[0-3]):[0-5]\d$/;
    if (!time.test(workStart)) invalid("workStart", "请填写开始时间");
    if (!time.test(workEnd) || workStart === workEnd) invalid("workEnd", "请填写与开始时间不同的结束时间");
  }
  return {
    keywords: terms, exclude: omitted, ...(all && { matchAll: true }),
    browseLimit: browse ? amount("browseLimit", browseLimit, MAX_BROWSES, "浏览条数") : 0,
    browseMin: min, browseMax: max, repeat,
    ...(workHours && { workStart, workEnd }),
    ...(comment && {
      commentLimit: amount("commentLimit", commentLimit, MAX_COMMENTS, "每日评论条数"),
      commentLanguage, commentPrompt: commentPrompt.trim(), commentAvoid: commentAvoid.trim()
    }),
    likeLimit: like ? amount("likeLimit", likeLimit, MAX_LIKES, "点赞条数") : 0
  };
}

export function dwellSeconds(rule, random = Math.random) {
  return rule.browseMin + Math.floor(random() * (rule.browseMax - rule.browseMin + 1));
}

export function timeSummary(rule) {
  return (rule.workStart ? `${rule.workStart}–${rule.workEnd}` : "24 小时内") + (rule.repeat ? " · 每天重复" : "");
}

export function actionSummary({ browseLimit, likeLimit, commentLimit }) {
  return [browseLimit && `浏览 ${browseLimit} 条`, likeLimit && `点赞 ${likeLimit} 条`,
    commentLimit && `评论 ${commentLimit} 条/天`].filter(Boolean).join(" · ");
}

/** 搜索只提供候选。试匹配和执行对同一段文字使用相同判定。 */
export function matchText(rule, title) {
  const content = fold(title);
  const hits = rule.keywords.filter((word) => content.includes(fold(word)));
  if (!hits.length || (rule.matchAll && hits.length !== rule.keywords.length)) return null;
  const excluded = rule.exclude.find((word) => content.includes(fold(word)));
  return { keyword: rule.matchAll ? hits.join("、") : hits[0], excluded };
}

/** 所有启用平台先一起校验，再开始第一项。独立规则整套生效，空排除词也不会回退到默认值。 */
export function operationPlan(config, adapters = OPERATIONS) {
  const rules = [];
  for (const [id, adapter] of Object.entries(adapters)) {
    const entry = config.platforms[id];
    if (!entry?.enabled) continue;
    try {
      rules.push({ platform: id, ...operationRule(effectiveRule(config, id)) });
    } catch (error) {
      const source = entry.useDefault ? "总配置" : `${adapter.label}的独立配置`;
      throw Object.assign(new Error(`${source}：${error.message}`), { field: error.field, platform: entry.useDefault ? null : id });
    }
  }
  if (!rules.length) throw new Error("请至少开启一个运营平台");
  return rules;
}

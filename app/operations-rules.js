/** 运营规则（开发者版）。跟随默认的平台只记录选择，运行前才解析实际规则。 */
import { xhsOperations } from "../shared/operations-xhs.js";
import { instagramOperations } from "../shared/operations-instagram.js";

// 新接入的平台默认跟随公共规则，用户勾选后才参与运行。
export const OPERATIONS = {
  xhs: { ...xhsOperations, enabledByDefault: true },
  instagram: { ...instagramOperations, enabledByDefault: false }
};
export const MAX_LIKES = 20;
export const fold = (s) => s.normalize("NFKC").toLowerCase();

export function words(value) {
  const unique = new Map();
  for (const part of String(value || "").split(/[\n,，、]/)) {
    const word = part.trim();
    if (word && !unique.has(fold(word))) unique.set(fold(word), word);
  }
  return [...unique.values()];
}

// 保留输入中的空行和暂时不合法的值。保存草稿不会自动改动用户输入的数量。
function draft(raw) {
  return {
    keywords: typeof raw?.keywords === "string" ? raw.keywords : "",
    exclude: typeof raw?.exclude === "string" ? raw.exclude : "",
    limit: String(raw?.limit ?? 5)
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

export function operationRule({ keywords, exclude, limit }) {
  const terms = words(keywords);
  if (!terms.length) throw new Error("请填写至少一个关键词");
  if (terms.length > 10 || terms.some((s) => s.length > 50)) throw new Error("最多 10 个关键词，每个最多 50 个字");
  if (!Number.isInteger(Number(limit)) || limit < 1 || limit > MAX_LIKES) throw new Error(`点赞上限应为 1 到 ${MAX_LIKES} 之间的整数`);
  return { keywords: terms, exclude: words(exclude), limit: Number(limit) };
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
      const source = entry.useDefault ? "默认规则" : `${adapter.label}的独立规则`;
      throw new Error(`${source}：${error.message}`);
    }
  }
  if (!rules.length) throw new Error("请至少开启一个运营平台");
  return rules;
}

/** 平台稿只存差异。图片始终用原稿中的 ID 引用，绝不保存图片数据或发布权限。 */
export const EDIT_PREFIX = "inkstream:platform-edits:";
const ID = /^[A-Za-z0-9_-]{1,96}$/;
const PLATFORM = /^[a-z][a-z0-9_]{0,31}$/;

export function editKey(moduleKey, docId) {
  return docId ? `${EDIT_PREFIX}${moduleKey}:${docId}` : "";
}

export function editScope(key) {
  if (!key.startsWith(EDIT_PREFIX)) return null;
  const [moduleKey, id, ...rest] = key.slice(EDIT_PREFIX.length).split(":");
  if (rest.length || !["article", "photo", "video"].includes(moduleKey) || !id || !ID.test(id)) return null;
  return { moduleKey, id };
}

function imageList(value) {
  return Array.isArray(value) && value.length > 0 && value.length <= 30 && new Set(value).size === value.length &&
    value.every(id => typeof id === "string" && ID.test(id));
}

// 读取本地设置与导入备份走同一个白名单，保留有意清空的标题或正文。
export function cleanPlatformEdits(raw, moduleKey) {
  const data = JSON.parse(raw || "{}");
  if (!data || typeof data !== "object" || Array.isArray(data)) return {};
  const out = {};
  for (const [id, fields] of Object.entries(data).slice(0, 40)) {
    if (!PLATFORM.test(id) || id in Object.prototype || !fields || typeof fields !== "object") continue;
    const edit = {};
    if (typeof fields.title === "string" && fields.title.length <= 2000) edit.title = fields.title;
    if (typeof fields.body === "string" && fields.body.length <= 500000) edit.body = fields.body;
    if (moduleKey === "photo" && imageList(fields.imageIds) && imageList(fields.sourceIds) &&
        fields.imageIds.every(key => fields.sourceIds.includes(key))) {
      edit.imageIds = fields.imageIds;
      edit.sourceIds = fields.sourceIds;
    }
    if (Object.keys(edit).length) out[id] = edit;
  }
  return out;
}

export function readPlatformEdits(moduleKey, docId, { strict = false } = {}) {
  const key = editKey(moduleKey, docId);
  if (!key) return {};
  try {
    return cleanPlatformEdits(localStorage.getItem(key), moduleKey);
  } catch {
    if (strict) throw new Error("无法读取平台稿，请检查本地存储后重试。");
    return {};
  }
}

export function writePlatformEdit(moduleKey, docId, id, fields) {
  const key = editKey(moduleKey, docId);
  if (!editScope(key)) throw new Error("原稿还没有保存，请先保存原稿。");
  const all = cleanPlatformEdits(localStorage.getItem(key), moduleKey);
  if (!Object.keys(fields).length) delete all[id];
  else {
    const edit = cleanPlatformEdits(JSON.stringify({ [id]: fields }), moduleKey)[id];
    if (!edit || Object.keys(fields).some(field => !Object.hasOwn(edit, field))) {
      throw new Error("内容过长或图片已变动，请检查后再保存。");
    }
    all[id] = edit;
  }
  if (Object.keys(all).length) localStorage.setItem(key, JSON.stringify(all));
  else localStorage.removeItem(key);
}

/** 后台只把选中的图片按用户指定的顺序交给目标平台。缺图时中止，避免误用原稿前几张。 */
export function platformPayload(payload, id) {
  const { variants, ...base } = payload;
  const patch = variants?.[id] || {};
  const { imageIds } = patch;
  const per = { ...base };
  for (const key of ["title", "body", "markdown", "segments", "subreddit", "tags", "skippedImages"]) {
    if (Object.hasOwn(patch, key)) per[key] = patch[key];
  }
  if (imageIds !== undefined) {
    const byId = new Map((base.images || []).map(img => [img.id, img]));
    if (!Array.isArray(imageIds) || new Set(imageIds).size !== imageIds.length || imageIds.some(key => !byId.has(key))) {
      throw new Error("平台稿的图片已变动，请重新选图。");
    }
    per.images = imageIds.map(key => byId.get(key));
  }
  return per;
}

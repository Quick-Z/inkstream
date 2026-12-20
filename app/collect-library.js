/**
 * 素材整理。localStorage 只存合集名称和编号、收藏的素材编号，不存链接、正文、媒体或平台回执。
 *
 * 备份 / 清理接入（此模块不依赖页面或 Chrome）
 * - LS_RULES[COLLECT_LIBRARY_KEY] = { label: "素材收藏和合集", validate: cleanCollectLibraryRaw, merge: "collect" }。
 *   导出时 cleanCollectLibraryRaw(raw, collectIds) 只保留本次导出的素材编号（Set，含勾选的最近删除）。
 *   恢复时 mergeCollectLibraryRaw(current, incoming, collectIds, replacements) 返回字符串或 null。
 *   collectIds 可选，用于约束传入的编号；replacements 可选，Map<旧编号, 同链接保留的编号>。
 * - clearLocalResidue 的 collect / all 分支删除 COLLECT_LIBRARY_KEY 和已有的 CONVERTED_KEY。
 *   articles / photos 分支可用 clearConvertedKindRaw(raw, "article" | "photo") 清理对应转换缓存。
 * - CONVERTED_KEY 是本机兼容缓存，文稿正文 source / sources、convertedAt 随 IndexedDB 文稿备份。
 *   单篇转稿索引项还附带 collectId 和 convertedAt。合成长文的多来源列表只存在文稿 sources 中。
 *   video 链接以视频文件 editId 匹配回执 videoId，与视频草稿、推送历史一样不进备份。
 */

export const COLLECT_LIBRARY_KEY = "inkstream:collect-library:v1";
export const CONVERTED_KEY = "inkstream:collect-converted:v1";
export const GROUP_NAME_LIMIT = 40;

const idOk = (id) => typeof id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(id) && !Object.hasOwn(Object.prototype, id);
const groupName = (s) => typeof s === "string" ? s.trim().replace(/\s+/g, " ") : "";
const nameKey = (s) => s.normalize("NFKC").toLowerCase();
const array = (v) => Array.isArray(v) ? v : [];
const idsOf = (list) => [...new Set(array(list).filter(idOk))];

function parse(raw) {
  if (typeof raw !== "string" || !raw || raw.length > 5 * 1024 * 1024) return null;
  try {
    const v = JSON.parse(raw);
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

/** 同一主题的两个备份合并成员；本机同编号的合集保留本机名称。 */
export function mergeCollectLibraryRaw(current, incoming, collectIds, replacements) {
  const groups = [];
  const byId = new Map();
  const byName = new Map();
  const favorites = new Set();
  function merge(raw, allowed) {
    const library = parse(raw);
    if (!library) return;
    const mapIds = (ids) => idsOf(ids).filter((id) => !allowed || allowed.has(id))
      .map((id) => replacements?.get(id) || id).filter(idOk);
    for (const id of mapIds(library.favorites)) favorites.add(id);
    for (const item of array(library.groups)) {
      const name = groupName(item?.name);
      if (!name || name.length > GROUP_NAME_LIMIT || !idOk(item.id)) continue;
      let group = byId.get(item.id) || byName.get(nameKey(name));
      if (!group) {
        group = { id: item.id, name, ids: new Set() };
        groups.push(group);
        byName.set(nameKey(name), group);
      }
      byId.set(item.id, group);
      for (const id of mapIds(item.ids)) group.ids.add(id);
    }
  }
  merge(current);
  merge(incoming, collectIds);
  if (!favorites.size && !groups.length) return null;
  return JSON.stringify({ favorites: [...favorites], groups: groups.map((g) => ({ ...g, ids: [...g.ids] })) });
}

export function cleanCollectLibraryRaw(raw, collectIds) {
  return mergeCollectLibraryRaw(null, raw, collectIds);
}

function decodeLibrary(raw) {
  const data = parse(cleanCollectLibraryRaw(raw));
  return {
    favorites: new Set(data?.favorites),
    groups: array(data?.groups).map((g) => ({ ...g, ids: new Set(g.ids) }))
  };
}

export function readLibrary() {
  try {
    return decodeLibrary(localStorage.getItem(COLLECT_LIBRARY_KEY));
  } catch {
    return decodeLibrary(null);
  }
}

/** 每个动作都从最新快照开始，只改指定编号。写失败抛给界面，内存不提前换成未保存的版本。 */
export function changeLibrary({ action, ids = [], groupId, name, from }) {
  const raw = localStorage.getItem(COLLECT_LIBRARY_KEY);
  if (raw && !parse(raw)) throw new Error("本地素材整理数据无法读取，请先检查备份");
  const library = decodeLibrary(raw);
  const { favorites, groups } = library;
  const selected = idsOf(ids);
  const group = groups.find((g) => g.id === groupId);
  if (["rename", "delete", "add", "remove", "move"].includes(action) && !group) throw new Error("这个合集已被删除");
  if (action === "create" || action === "rename") {
    const value = groupName(name);
    if (!value || value.length > GROUP_NAME_LIMIT) throw new Error(`请填写 1 至 ${GROUP_NAME_LIMIT} 个字的合集名称`);
    if (groups.some((g) => g !== group && nameKey(g.name) === nameKey(value))) throw new Error("已有同名合集，请换个名称");
    if (action === "rename") group.name = value;
    else {
      const origin = groups.find((g) => g.id === from);
      if (from && !origin) throw new Error("来源合集已被删除");
      const members = origin ? selected.filter((id) => origin.ids.delete(id)) : selected;
      groups.push({ id: crypto.randomUUID(), name: value, ids: new Set(members) });
    }
  } else if (action === "delete") {
    groups.splice(groups.indexOf(group), 1);
  } else if (action === "favorite" || action === "unfavorite") {
    for (const id of selected) action === "favorite" ? favorites.add(id) : favorites.delete(id);
  } else if (action === "add" || action === "remove" || action === "move") {
    const origin = groups.find((g) => g.id === from);
    if (action === "move" && (!origin || origin === group)) throw new Error("请选择不同的来源和目标合集");
    for (const id of selected) {
      if (action === "move" && !origin.ids.delete(id)) continue;
      if (action === "remove") group.ids.delete(id);
      else group.ids.add(id);
    }
  } else if (action === "forget") {
    for (const id of selected) {
      favorites.delete(id);
      for (const g of groups) g.ids.delete(id);
    }
  } else throw new Error("无法识别这次整理操作");
  const value = JSON.stringify({ favorites: [...favorites], groups: groups.map((g) => ({ ...g, ids: [...g.ids] })) });
  if (value !== raw) {
    if (!groups.length && !favorites.size) localStorage.removeItem(COLLECT_LIBRARY_KEY);
    else localStorage.setItem(COLLECT_LIBRARY_KEY, value);
  }
  return library;
}

/** v1 曾经只记每类最后一篇。继续提供 article / photo，links 按时间保留同一来源的所有文稿。 */
export function conversionLinks(entry) {
  const seen = new Set();
  const out = [];
  const add = (kind, link) => {
    if (!["article", "photo", "video"].includes(kind) || !idOk(link?.id)) return;
    const key = `${kind}:${link.id}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ kind, id: link.id, at: Number.isFinite(link.at) ? link.at : 0 });
  };
  for (const row of array(entry?.links)) add(row?.kind, row);
  for (const kind of ["article", "photo"]) add(kind, entry?.[kind]);
  return out.sort((a, b) => b.at - a.at);
}

function convertedEntry(links) {
  const entry = { links };
  for (const { kind, id, at } of links) entry[kind] ??= { id, at };
  return entry;
}

export function clearConvertedKindRaw(raw, kind) {
  const out = {};
  for (const [recordId, entry] of Object.entries(parse(raw) || {})) {
    if (!idOk(recordId)) continue;
    const links = conversionLinks(entry).filter((link) => link.kind !== kind);
    if (links.length) out[recordId] = convertedEntry(links);
  }
  return Object.keys(out).length ? JSON.stringify(out) : null;
}

export function readConverted() {
  try {
    return parse(localStorage.getItem(CONVERTED_KEY)) || {};
  } catch {
    return {};
  }
}

function writeConverted(all) {
  try {
    if (Object.keys(all).length) localStorage.setItem(CONVERTED_KEY, JSON.stringify(all));
    else localStorage.removeItem(CONVERTED_KEY);
  } catch { /* 缓存满了仍有文稿自身的来源 */ }
}

export function rememberConverted(recordIds, kind, docId, at = Date.now()) {
  if (!idOk(docId) || !["article", "photo", "video"].includes(kind)) return;
  const all = readConverted();
  for (const id of idsOf([recordIds].flat())) {
    const links = [{ kind, id: docId, at }, ...conversionLinks(all[id]).filter((l) => l.kind !== kind || l.id !== docId)];
    all[id] = convertedEntry(links);
  }
  writeConverted(all);
}

/** 只在素材被彻底删除或编号被替换时清理，留在最近删除时仍要能恢复。 */
export function forgetConverted(ids) {
  const all = readConverted();
  for (const id of idsOf([ids].flat())) delete all[id];
  writeConverted(all);
}

/** 兼容旧版或导入后同一链接改了编号的情况。只对明确的替换对做迁移。 */
export function replaceLibraryIds(replacements) {
  const raw = localStorage.getItem(COLLECT_LIBRARY_KEY);
  const next = mergeCollectLibraryRaw(raw, null, null, replacements);
  if (next && next !== raw) localStorage.setItem(COLLECT_LIBRARY_KEY, next);
  const all = readConverted();
  for (const [from, to] of replacements) {
    if (!idOk(from) || !idOk(to) || from === to || !all[from]) continue;
    all[to] = convertedEntry(conversionLinks({ links: [...conversionLinks(all[to]), ...conversionLinks(all[from])] }));
    delete all[from];
  }
  writeConverted(all);
  return decodeLibrary(next);
}

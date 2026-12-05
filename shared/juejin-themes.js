/**
 * 墨川 — 掘金 Markdown 主题
 *
 * 掘金编辑器用正文开头的 Markdown 文件头记录主题：
 *
 *   ---
 *   theme: juejin
 *   highlight: juejin
 *   ---
 *
 * 主题列表和顺序取自掘金编辑器加载的 juejin-markdown-themes@1.34.0，
 * 与「Markdown 主题」菜单一致；highlight 是该主题配套的代码高亮，
 * 主题自己没配就不写这一行（掘金按默认处理）。
 * 墨川只在推送长文到掘金时把这段加到正文最前面；设置页的预览样式另见
 * shared/juejin-theme-styles.js。
 */

export const JUEJIN_THEME_KEY = "inkstream:juejin-theme";

export const JUEJIN_THEMES = [
  { id: "juejin", highlight: "juejin" },
  { id: "github", highlight: "github" },
  { id: "smartblue" },
  { id: "cyanosis", highlight: "atom-one-dark" },
  { id: "channing-cyan" },
  { id: "fancy" },
  { id: "hydrogen" },
  { id: "condensed-night-purple", highlight: "github-gist" },
  { id: "greenwillow" },
  { id: "v-green" },
  { id: "vue-pro", highlight: "monokai" },
  { id: "healer-readable", highlight: "srcery" },
  { id: "mk-cute" },
  { id: "jzman", highlight: "monokai" },
  { id: "geek-black", highlight: "monokai" },
  { id: "awesome-green" },
  { id: "qklhk-chocolate" },
  { id: "orange", highlight: "atom-one-light" },
  { id: "scrolls-light" },
  { id: "simplicity-green" },
  { id: "arknights", highlight: "atom-one-light" },
  { id: "vuepress", highlight: "base16/tomorrow-night" },
  { id: "Chinese-red", highlight: "xcode" },
  { id: "nico", highlight: "atelier-sulphurpool-light" },
  { id: "devui-blue" },
  { id: "serene-rose", highlight: "atom-one-dark" },
  { id: "z-blue", highlight: "androidstudio" },
  { id: "minimalism", highlight: "atom-one-dark" },
  { id: "koi", highlight: "base16/tomorrow-night" },
  { id: "yu", highlight: "atom-one-dark" },
  { id: "lilsnake", highlight: "hybrid" },
  { id: "keepnice", highlight: "github" }
];

export const JUEJIN_THEME_IDS = new Set(JUEJIN_THEMES.map((t) => t.id));

export function findJuejinTheme(id) {
  const key = String(id || "");
  return JUEJIN_THEMES.find((t) => t.id === key) || null;
}

/** 当前选中的掘金主题；没设置或值不认识时返回空字符串 */
export function getJuejinThemeId() {
  try {
    const raw = localStorage.getItem(JUEJIN_THEME_KEY) || "";
    return JUEJIN_THEME_IDS.has(raw) ? raw : "";
  } catch (e) {
    return "";
  }
}

/** 保存掘金主题；传空字符串就是取消设置 */
export function setJuejinThemeId(id) {
  const theme = findJuejinTheme(id);
  try {
    if (theme) localStorage.setItem(JUEJIN_THEME_KEY, theme.id);
    else localStorage.removeItem(JUEJIN_THEME_KEY);
  } catch (e) {
    /* localStorage 不可用时只影响这一台机器，推送时按未设置处理 */
  }
}

/** 掘金要求的 Markdown 文件头；没有配 highlight 的主题只写 theme；未设置时返回空字符串 */
export function juejinThemeCode(id) {
  const theme = findJuejinTheme(id);
  if (!theme) return "";
  const lines = [`theme: ${theme.id}`];
  if (theme.highlight) lines.push(`highlight: ${theme.highlight}`);
  return `---\n${lines.join("\n")}\n---`;
}

function upsertFrontmatterKey(lines, key, value) {
  const re = new RegExp(`^${key}\\s*:`);
  const index = lines.findIndex((line) => re.test(line));
  if (index >= 0) lines[index] = `${key}: ${value}`;
  else lines.push(`${key}: ${value}`);
}

/**
 * 把所选主题写进推送用的 Markdown：
 *   · 正文开头没有文件头 → 在最前面加一段；
 *   · 已经有 `---` 文件头 → 只合并 theme / highlight，保留其他字段，不重复添加。
 * 原稿不落这段，只在推送变体里用。未设置主题时原样返回。
 */
export function withJuejinTheme(markdown, themeId) {
  const theme = findJuejinTheme(themeId);
  if (!theme) return markdown;
  const src = String(markdown || "");
  if (!src.trim()) return src;

  const block = /^---\r?\n([\s\S]*?)\r?\n---(?=\r?\n|$)/.exec(src);
  if (!block) {
    const lines = [`theme: ${theme.id}`];
    if (theme.highlight) lines.push(`highlight: ${theme.highlight}`);
    return `---\n${lines.join("\n")}\n---\n\n${src}`;
  }

  const lines = block[1] ? block[1].split(/\r?\n/) : [];
  upsertFrontmatterKey(lines, "theme", theme.id);
  if (theme.highlight) upsertFrontmatterKey(lines, "highlight", theme.highlight);
  return `---\n${lines.join("\n")}\n---${src.slice(block[0].length)}`;
}

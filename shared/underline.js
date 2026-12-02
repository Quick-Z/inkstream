/**
 * 墨川 — Markdown 里的下划线
 *
 * Markdown 本身没有下划线语法。这里用 `++文字++` 表示下划线：
 *   - 编辑器里的 <u> 序列化成 ++文字++
 *   - 预览、公众号推送、卡片都通过同一个 markdown-it 插件还原成 <u>
 *
 * 已并入 shared/md-syntax.js（P0-3）：所有 markdown-it 实例改用 useInkstreamSyntax(md)，
 * 推到 Markdown 平台前由 portableMarkdown 降级。这里只留一个兼容出口，新代码别再从这里引。
 */

export { underlinePlugin } from "./md-syntax.js";

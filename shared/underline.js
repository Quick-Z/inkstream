/**
 * 墨川 inkstream — Markdown 里的下划线
 *
 * Markdown 本身没有下划线语法。这里用 `++文字++` 表示下划线：
 *   - 编辑器里的 <u> 序列化成 ++文字++
 *   - 预览、公众号推送、卡片都通过同一个 markdown-it 插件还原成 <u>
 *
 * 只处理简单的成对标记，不支持跨段落；插在行内规则里，代码块里的 ++ 不受影响。
 */

export function underlinePlugin(md) {
  function underline(state, silent) {
    const start = state.pos;
    const src = state.src;
    if (start + 4 > state.posMax) return false;
    if (src.charCodeAt(start) !== 0x2b || src.charCodeAt(start + 1) !== 0x2b) return false;
    if (src.charCodeAt(start + 2) === 0x2b) return false;
    let end = src.indexOf("++", start + 2);
    if (end <= start + 2) return false;
    if (silent) {
      state.pos = end + 2;
      return true;
    }

    const inner = src.slice(start + 2, end);
    const open = state.push("html_inline", "", 0);
    open.content = "<u>";
    state.md.inline.parse(inner, state.md, state.env, state.tokens);
    const close = state.push("html_inline", "", 0);
    close.content = "</u>";
    state.pos = end + 2;
    return true;
  }

  md.inline.ruler.before("emphasis", "inkstream_underline", underline);
}

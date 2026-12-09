/**
 * 墨川 — 标题右边的一键清除（长文 / 图文共用）
 *
 * 只做一件事：把标题清空，并且**留一条浏览器原生的撤销记录**。
 * 直接写 `input.value = ""` 会把输入框的 undo 栈清掉，⌘/Ctrl+Z 就撤不回来了；
 * 所以这里先聚焦、全选，再用 `execCommand("insertText")` 把选中的字替换成空串——
 * 浏览器把它当成一次正常编辑，撤销能原样还原，也会照常触发 input（页面照常自动保存）。
 *
 * 空标题时按钮仍然占位（不然输入第一个字时输入框宽度会跳一下），只是淡出、不可聚焦。
 */

const CLEAR_ICON =
  '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true" focusable="false"><path d="M6.4 6.4l7.2 7.2"/><path d="M13.6 6.4l-7.2 7.2"/></svg>';

/**
 * @param {object} opts
 * @param {HTMLElement} opts.button  标题右边的 ×
 * @param {HTMLInputElement} opts.input  标题输入框
 */
export function initTitleClear({ button, input }) {
  if (!button || !input) return null;

  button.innerHTML = CLEAR_ICON;

  function sync() {
    const empty = !input.value.trim();
    button.classList.toggle("is-empty", empty);
    button.tabIndex = empty ? -1 : 0;
    button.setAttribute("aria-hidden", empty ? "true" : "false");
  }

  // 页面载入稿件、AI 填标题、撤销……都是直接写 input.value，不会触发 input 事件，
  // 光靠监听 input 会让 × 一直停在「空」的样子。这里给这个实例挂一层 value 的 setter，
  // 任何赋值都顺手 sync 一次（只影响这一个 input）。
  const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
  if (desc && desc.get && desc.set) {
    Object.defineProperty(input, "value", {
      configurable: true,
      enumerable: true,
      get() {
        return desc.get.call(this);
      },
      set(value) {
        desc.set.call(this, value);
        sync();
      }
    });
  }

  function clearTitle() {
    if (!input.value) return;
    input.focus();
    let done = false;
    try {
      input.setSelectionRange(0, input.value.length);
      done = document.execCommand("insertText", false, "");
    } catch (e) {
      done = false;
    }
    if (!done) {
      // 极少数环境不支持 execCommand：至少把字清掉（这时会丢撤销栈）
      input.value = "";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
    // 焦点留在输入框里：撤不撤销、接着输入都不用再点一下
    input.focus();
    sync();
  }

  button.addEventListener("mousedown", (e) => {
    // 别让按钮抢走输入框的焦点，否则 undo 栈会跟着失焦断掉
    e.preventDefault();
  });
  button.addEventListener("click", (e) => {
    e.preventDefault();
    clearTitle();
  });

  input.addEventListener("input", sync);
  input.addEventListener("change", sync);
  input.addEventListener("focus", sync);
  sync();

  return { sync, clearTitle };
}

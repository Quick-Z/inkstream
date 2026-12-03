/**
 * 墨川 — 自绘气泡提示（app/tooltip.js）
 *
 * 原生 title 弹的是系统灰色小方块：出现慢、字体不跟主题、位置固定，和墨川的浮层不像一套东西。
 * 这里接管全站带 title / data-tip 的元素：鼠标停下 120ms 后在元素上方弹一个气泡，
 * 上方放不下就翻到下方，靠近窗口边缘时左右收一收。
 *
 * 用法：正常写 title（多行用 \n），或者写 data-tip（想保留 title 给读屏时）。
 * 气泡只负责看，不接鼠标事件；读屏仍然读 aria-label / title，气泡本身 aria-hidden。
 */
(() => {
  const SHOW_DELAY = 120;
  const HIDE_DELAY = 60;
  const GAP = 8;
  const EDGE = 8;
  const MAX_WIDTH = 280;

  let bubble = null;
  let showTimer = 0;
  let hideTimer = 0;
  let anchor = null;

  function ensureBubble() {
    if (bubble && bubble.isConnected) return bubble;
    bubble = document.createElement("div");
    bubble.className = "ink-tip";
    bubble.id = "ink-tip";
    bubble.setAttribute("role", "tooltip");
    bubble.setAttribute("aria-hidden", "true");
    bubble.hidden = true;
    document.body.appendChild(bubble);
    return bubble;
  }

  /** 拿到要显示的文字：data-tip 优先（脚本里动态改的那一份），其次是被接管下来的 title */
  function tipText(el) {
    const data = el.getAttribute("data-tip");
    if (data && data.trim()) return data.trim();
    const from = el.dataset.tipFrom;
    if (from && from.trim()) return from.trim();
    const title = el.getAttribute("title");
    return title && title.trim() ? title.trim() : "";
  }

  /** 接管 title：挪到 data-tipFrom，系统提示就不会跟着弹出来 */
  function attach(el) {
    if (el.dataset.tipFrom != null) return;
    const title = el.getAttribute("title");
    if (title == null || !title.trim()) return;
    el.dataset.tipFrom = title;
    el.removeAttribute("title");
  }

  /** 还回去。期间如果脚本又写了新的 title，以新的为准 */
  function detach(el) {
    if (el.dataset.tipFrom == null) return;
    const old = el.dataset.tipFrom;
    delete el.dataset.tipFrom;
    if (!el.hasAttribute("title")) el.setAttribute("title", old);
  }

  function position(el) {
    const b = ensureBubble();
    const r = el.getBoundingClientRect();
    const br = b.getBoundingClientRect();
    let top = r.top - br.height - GAP;
    if (top < EDGE) top = r.bottom + GAP;
    let left = r.left + r.width / 2 - br.width / 2;
    const maxLeft = window.innerWidth - br.width - EDGE;
    left = Math.max(EDGE, Math.min(left, Math.max(EDGE, maxLeft)));
    b.style.top = `${Math.round(top)}px`;
    b.style.left = `${Math.round(left)}px`;
  }

  function show(el) {
    const text = tipText(el);
    if (!text) return;
    const b = ensureBubble();
    b.textContent = text;
    b.style.maxWidth = `${MAX_WIDTH}px`;
    b.hidden = false;
    position(el);
    b.classList.add("is-on");
  }

  function hideNow() {
    if (!bubble || bubble.hidden) return;
    bubble.classList.remove("is-on");
    clearTimeout(hideTimer);
    hideTimer = window.setTimeout(() => {
      if (!bubble) return;
      bubble.hidden = true;
      bubble.textContent = "";
    }, 140);
  }

  function cancelShow() {
    clearTimeout(showTimer);
    showTimer = 0;
  }

  function schedule(show_, el) {
    if (show_) {
      cancelShow();
      clearTimeout(hideTimer);
      anchor = el;
      showTimer = window.setTimeout(() => {
        if (anchor !== el || !el.isConnected) return;
        show(el);
      }, SHOW_DELAY);
      return;
    }
    if (anchor === el) {
      cancelShow();
      anchor = null;
    }
  }

  function targetOf(node) {
    if (!node || !node.closest) return null;
    // 接管之后 title 已经被挪走，只认 data-tip / data-tip-from，否则在按钮内部移动就会把气泡收掉
    const el = node.closest("[title], [data-tip], [data-tip-from]");
    if (!el || el === bubble || (bubble && bubble.contains(el))) return null;
    return el;
  }

  document.addEventListener(
    "pointerover",
    (e) => {
      const el = targetOf(e.target);
      if (!el) {
        if (anchor) {
          detach(anchor);
          anchor = null;
          hideNow();
        }
        return;
      }
      if (el === anchor) return;
      if (anchor) {
        detach(anchor);
        hideNow();
      }
      attach(el);
      schedule(true, el);
    },
    true
  );

  document.addEventListener(
    "pointerout",
    (e) => {
      const el = targetOf(e.target);
      if (!el || el !== anchor) return;
      const to = e.relatedTarget;
      if (to && el.contains(to)) return;
      detach(el);
      schedule(false, el);
      hideNow();
    },
    true
  );

  // 点下去、滚起来、窗口变了都立刻收：气泡不能挂在半空中
  ["pointerdown", "wheel", "keydown"].forEach((type) => {
    document.addEventListener(
      type,
      () => {
        if (anchor) {
          detach(anchor);
          anchor = null;
        }
        cancelShow();
        hideNow();
      },
      { capture: true, passive: true }
    );
  });
  window.addEventListener("scroll", () => {
    if (!anchor) return;
    detach(anchor);
    anchor = null;
    cancelShow();
    hideNow();
  }, true);
  window.addEventListener("blur", () => {
    if (anchor) detach(anchor);
    anchor = null;
    cancelShow();
    hideNow();
  });
})();

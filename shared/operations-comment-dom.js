/** 在已确认的详情文档中分三步读取、填入和提交。Chrome 会单独序列化整个函数。 */
export async function operationCommentStep(platform, post, action, candidate, until) {
  const skip = reason => ({ status: "skipped", reason });
  const stop = reason => ({ status: "stop", reason });
  const visible = el => !!el?.getClientRects().length && getComputedStyle(el).visibility !== "hidden" &&
    !el.closest('[hidden], [inert], [aria-hidden="true"]');
  const all = (root, selector) => [...root.querySelectorAll(selector)].filter(visible);
  const one = (root, selector) => {
    const nodes = all(root, selector);
    return nodes.length === 1 ? nodes[0] : null;
  };
  const text = el => (el?.innerText || el?.textContent || "").replace(/\s+/g, " ").trim();
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const instagram = platform === "instagram";
  const juejin = platform === "juejin_pin";
  function blocked() {
    if (until && Date.now() >= until) return "工作时段已结束";
    if (juejin && all(document, ".main-header.unauthorized .login-button, .auth-modal, .login-modal").length) return "请先登录掘金再评论";
    if (all(document, 'iframe[src*="captcha" i], .captcha, .verify-modal, .login-modal .login-container, input[type="password"], input[autocomplete="one-time-code"]').length) {
      return "请先完成登录或验证";
    }
    if (all(document, '.reds-toast, .toast, .byte-message, .alert-list .alert, [role="alert"], [role="alertdialog"], [role="status"]').some(el =>
      /禁止|频繁|受限|验证|失败|异常|稍后|无法发表|审核中|绑定手机|请先登录|try again|failed|blocked|we restrict|couldn.t post/i.test(text(el)))) {
      return "平台提示评论受限或未成功";
    }
    return "";
  }

  function inspect() {
    if (juejin) {
      if (location.origin !== "https://juejin.cn" || location.pathname.replace(/\/$/, "") !== "/pin/" + post.key) return null;
      const root = one(document, ".pin-view > .main-area");
      const card = root && one(root, ":scope > .pin-card[data-pin-id]");
      if (!card || card.dataset.pinId !== post.key || card.querySelector('.ad-tag, .advertisement, [aria-label="广告"], [data-ad-id]')) return null;
      const body = one(card, ":scope > .pin-content-row .content-box > .content");
      if (text(body) !== post.title) return null;
      return { root, content: text(body) };
    }
    if (instagram) {
      if (location.origin !== "https://www.instagram.com" ||
          location.pathname.match(/^\/(?:[\w.]+\/)?(?:p|reels?|tv)\/([\w-]+)\/?$/)?.[1] !== post.key) return null;
      const dialog = one(document, '[role="dialog"]');
      const article = dialog && one(dialog, "article");
      if (!article) return null;
      const ids = new Set([...article.querySelectorAll("a[href]")].filter(a => a.origin === location.origin && a.querySelector("time"))
        .map(a => a.pathname.match(/^\/(?:[\w.]+\/)?(?:p|reels?|tv)\/([\w-]+)\/?$/)?.[1]).filter(Boolean));
      const caption = one(article, 'h1, [data-testid="post-caption"]');
      if (ids.size !== 1 || !ids.has(post.key) || text(caption) !== post.title) return null;
      if (all(article, "header span, header div").some(el => /^(广告|赞助|Sponsored|Paid partnership.*)$/i.test(text(el)))) return null;
      return { root: article, content: text(caption) };
    }
    if (platform !== "xhs" || location.origin !== "https://www.xiaohongshu.com" ||
        location.pathname.match(/^\/(?:explore|discovery\/item)\/([a-z0-9]+)\/?$/i)?.[1] !== post.key) return null;
    const root = one(document, "#noteContainer, .note-container");
    if (!root || text(one(root, "#detail-title")) !== post.title) return null;
    const body = text(one(root, "#detail-desc"));
    return { root, content: body ? post.title + "\n" + body : "" };
  }

  function form(root) {
    if (juejin) {
      // 只允许主帖下方的顶层评论框，不碰楼中楼回复或广场发帖框。
      const group = one(root, ":scope > .comment-wrap > .detail-comment > .comment-form");
      const input = group && one(group, '.comment-input .rich-input[contenteditable="true"]');
      if (!input || input.closest('.reply-item, .comment-item, [aria-disabled="true"], .disabled') ||
          /回复|回覆|reply/i.test(input.getAttribute("placeholder") || "") || group.querySelector(".preview-image, .image-preview")) return null;
      return { input, group };
    }
    const input = one(root, instagram ? 'form textarea' :
      '#content-textarea[contenteditable="true"], .input-box [contenteditable="true"], .input-box textarea');
    if (!input || input.closest('li, .comment-item, .reply-container, [disabled], [aria-disabled="true"]') || input.readOnly) return null;
    const group = instagram ? input.closest("form") : input.closest(".interactions") || input.closest(".comment-input, .input-box, form");
    if (!group || /回复|回覆|reply|répondre|返信/i.test([input.placeholder, input.getAttribute("aria-label"),
      input.getAttribute("data-placeholder"), text(group.querySelector(".reply-info, .reply-to"))].join(" "))) return null;
    return { input, group };
  }
  const inputText = input => input.tagName === "TEXTAREA" ? input.value : input.textContent;
  function echoed(root) {
    if (juejin) {
      return all(root, ".detail-comment .comment-list-root .comment-item > .comment-wrapper > .comment-content > .content")
        .some(node => {
          const item = node.closest(".comment-item");
          return item.dataset.jjHelperItemId === post.key && !item.closest(".reply-item") && text(node) === candidate;
        });
    }
    return all(root, instagram ? 'ul li span, [role="listitem"] span' : '.comment-item .content, .comment-item .note-text')
      .some(node => !node.closest("form, #detail-desc, h1") && text(node) === candidate);
  }

  const issue = blocked();
  if (issue) return stop(issue);
  const detail = inspect();
  if (!detail) return stop("帖子内容或页面已切换，请核对原帖");
  if (!detail.content) return skip("没有可读取的正文");
  if (post.content && post.content !== detail.content) return stop("正文已变化，未发表评论");
  // 沸点详情的主帖先渲染，评论区在页面挂载后才加载。等待期间不填入内容。
  if (juejin && action === "read") {
    for (let i = 0; i < 16 && !detail.root.querySelector(".detail-comment .comment-form .rich-input"); i++) {
      await wait(250);
      const warning = blocked();
      if (warning) return stop(warning);
      if (inspect()?.content !== detail.content) return stop("沸点正文已变化，未发表评论");
    }
  }
  const controls = form(detail.root);
  if (!controls) return skip("没有可用的主评论输入框");
  const { input, group } = controls;
  if (action !== "submit" && inputText(input).trim()) return skip("评论框已有内容");
  if (action === "read") return { status: "read", content: detail.content };
  if (!candidate || echoed(detail.root)) return skip("已有相同评论");
  if (action === "fill") {
    input.focus();
    if (inputText(input).trim()) return skip("评论框已有内容");
    if (input.tagName === "TEXTAREA") {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(input, candidate);
    } else {
      input.textContent = candidate;
    }
    input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: candidate }));
    await wait(300);
    return inputText(input).trim() === candidate ? { status: "filled" } : skip("未能填入评论");
  }
  if (action !== "submit" || inputText(input).trim() !== candidate) return skip("待发评论已变化");
  const buttons = all(group, juejin ? '.submit button.submit-btn' : 'button, [role="button"]').filter(btn => !btn.disabled &&
    (!juejin || text(btn) === "发送") &&
    !btn.closest('[disabled], [aria-disabled="true"], .disabled') && getComputedStyle(btn).pointerEvents !== "none" &&
    /^(发送|發送|发布|發佈|post|send|投稿する|게시|publicar|publier|veröffentlichen)$/i.test(text(btn) || btn.getAttribute("aria-label") || ""));
  if (buttons.length !== 1) return skip("未能确认评论发送按钮");
  buttons[0].click();
  // 点击后不重试。需同时看到输入框清空和评论列表新增原文，避免把提交动作当成成功。
  let confirmed = false;
  for (let i = 0; i < 12; i++) {
    await wait(500);
    const warning = blocked();
    const current = inspect();
    if (warning || !current || current.content !== post.content) break;
    const field = form(current.root)?.input;
    const found = field && !inputText(field).trim() && echoed(current.root);
    if (confirmed && found) return { status: "commented" };
    confirmed = found;
  }
  return { status: "failed", reason: "评论结果未确认，请核对原帖" };
}

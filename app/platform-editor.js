/** 平台稿的编辑与最终预览。草稿只在点保存时落盘，模型可选。 */
import { openModal } from "./push-dialog.js";
import { platformPlan, platformLimits, savedPlan } from "./platform-content.js";
import { readPlatformEdits, writePlatformEdit } from "../shared/platform-edits.js";
import { wrapFor, loadBodyWrap } from "../shared/body-wrap.js";
import { mountPlatformRewrite } from "./platform-rewrite.js";
import { platformIcon } from "../shared/brand-icons.js";
import { toast } from "./delete-undo.js";

function el(tag, cls, text) {
  const node = document.createElement(tag);
  node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}

function button(label, action, cls = "link-btn") {
  const btn = el("button", cls, label);
  btn.type = "button";
  btn.addEventListener("click", action);
  return btn;
}

function thumbnail(image) {
  const img = document.createElement("img");
  img.src = image.dataUrl;
  img.alt = "";
  img.decoding = "async";
  return img;
}

function imagePicker(host, source, fields, limit, refresh) {
  const images = source.images;
  const ids = images.map(img => img.id);
  const head = el("div", "pv-label");
  const caption = el("strong", "");
  const reset = button("跟随原稿", () => {
    delete fields.imageIds;
    delete fields.sourceIds;
    refresh();
  });
  head.append(caption, reset);
  const grid = el("div", "pv-grid");
  const help = el("p", "pv-muted", "按点击顺序选图，第一张为首图。再次点击可移除，右侧预览中可调整顺序。");
  const select = (keys) => {
    fields.imageIds = keys;
    fields.sourceIds = ids;
    refresh();
  };
  const selected = () => (fields.imageIds ?? ids.slice(0, limit)).filter(id => ids.includes(id));
  const actions = el("div", "pv-actions");
  actions.append(button("清空选择", () => select([])), button(`选前 ${Math.min(ids.length, limit)} 张`, () => select(ids.slice(0, limit))));
  const tiles = images.map((image, index) => {
    const btn = button("", () => {
      const current = selected();
      if (current.includes(image.id)) select(current.filter(id => id !== image.id));
      else if (current.length < limit) select([...current, image.id]);
      else toast(`最多选 ${limit} 张，请先移除一张。`);
    }, "pv-tile");
    btn.setAttribute("aria-label", `原稿图片 ${index + 1}`);
    btn.append(thumbnail(image), el("span", "pv-order"));
    return btn;
  });
  grid.append(...tiles);
  host.append(head, grid, actions, help);
  return {
    select,
    draw() {
      const keys = selected();
      caption.textContent = `图片 ${keys.length} / ${limit} 张`;
      reset.hidden = !fields.imageIds;
      tiles.forEach((btn, i) => {
        const order = keys.indexOf(images[i].id);
        btn.setAttribute("aria-pressed", String(order !== -1));
        btn.lastElementChild.textContent = order >= 0 ? String(order + 1) : "";
      });
    }
  };
}

export async function editPlatform({ id, name, getSource, onChange, mode, ensureSaved, renderArticle, getPeers, peers }) {
  if (ensureSaved) await ensureSaved();
  const initialSource = getSource();
  if (!initialSource.docId) return toast("请先保存原稿，再单独调整。", { tone: "error" });

  const rawPeers = typeof getPeers === "function" ? getPeers() : Array.isArray(peers) ? peers : [];
  const normalizedPeers = rawPeers
    .filter(p => p && p.id)
    .map(p => ({ id: p.id, name: p.name || p.id, mode: p.mode ?? mode, getSource: p.getSource || getSource }));
  const hasSelf = normalizedPeers.some(p => p.id === id);
  const peerList = normalizedPeers.length >= 2 && hasSelf
    ? normalizedPeers
    : [{ id, name, mode, getSource }];
  const multi = peerList.length >= 2;

  let wrapCfg = await loadBodyWrap();
  const wrapRoot = el("div", "pv-wrap");
  const tabsEl = multi ? el("div", "pv-tabs") : null;
  if (tabsEl) {
    tabsEl.setAttribute("role", "tablist");
    tabsEl.setAttribute("aria-label", "切换已选平台");
    wrapRoot.appendChild(tabsEl);
  }
  const panel = el("div", "pv-panel");
  wrapRoot.appendChild(panel);
  const error = el("span", "pv-error");
  error.setAttribute("role", "alert");

  let modalBox = null;
  let active = null;
  let switching = false;

  function syncChrome() {
    if (modalBox) {
      const heading = modalBox.querySelector(".modal-head h2");
      if (heading) heading.textContent = `${active.name} · 单独调整`;
      const resetBtn = modalBox.querySelector('[data-id="reset"]');
      if (resetBtn) resetBtn.hidden = !Object.keys(active.stored).length;
    }
    paintTabs();
  }

  function paintTabs() {
    if (!tabsEl) return;
    tabsEl.replaceChildren();
    for (const peer of peerList) {
      const peerSource = peer.getSource();
      const peerWrap = wrapFor(wrapCfg, peerSource.moduleKey, peer.id);
      const peerPlan = savedPlan(peerSource, peer.id, peerWrap);
      const tab = el("button", "pv-tab");
      tab.type = "button";
      tab.setAttribute("role", "tab");
      tab.dataset.platformTab = peer.id;
      const isActive = peer.id === active?.id;
      tab.setAttribute("aria-selected", String(isActive));
      tab.tabIndex = isActive ? 0 : -1;
      const ico = el("span", "pv-tab-ico");
      ico.innerHTML = platformIcon(peer.id, 16);
      tab.append(ico, el("span", "pv-tab-name", peer.name));
      const hasIssue = !!(peerPlan.blocks.length || peerPlan.issues.length);
      const isEdited = Object.keys(peerPlan.edit).length > 0;
      if (isEdited) {
        const dot = el("span", "pv-tab-dot is-edited");
        dot.title = "已单独修改";
        dot.setAttribute("aria-label", "已修改");
        tab.append(dot);
      }
      if (hasIssue) {
        const dot = el("span", "pv-tab-dot is-issue");
        dot.title = "有字数或图片提醒";
        dot.setAttribute("aria-label", "有提醒");
        tab.append(dot);
      }
      tab.addEventListener("click", () => {
        requestSwitch(peer.id);
      });
      tabsEl.append(tab);
    }
  }

  if (tabsEl) {
    tabsEl.addEventListener("keydown", (e) => {
      const idx = peerList.findIndex(p => p.id === active?.id);
      if (idx < 0) return;
      let next = -1;
      if (e.key === "ArrowRight") next = (idx + 1) % peerList.length;
      else if (e.key === "ArrowLeft") next = (idx - 1 + peerList.length) % peerList.length;
      else if (e.key === "Home") next = 0;
      else if (e.key === "End") next = peerList.length - 1;
      else return;
      e.preventDefault();
      requestSwitch(peerList[next].id, { focusTab: true });
    });
  }

  function mountPeer(peer, { focusTab = false } = {}) {
    active?.cleanup?.();
    error.textContent = "";
    panel.replaceChildren();

    const source = peer.getSource();
    const { moduleKey, docId } = source;
    let stored = readPlatformEdits(moduleKey, docId, { strict: true })[peer.id] || {};
    const fields = { ...stored };
    const limits = platformLimits(moduleKey, peer.id);
    const wrap = wrapFor(wrapCfg, moduleKey, peer.id);
    const imageIds = (source.images || []).map(img => img.id);
    const missing = fields.imageIds?.filter(key => !imageIds.includes(key)).length || 0;
    const changed = fields.sourceIds && JSON.stringify(imageIds) !== JSON.stringify(fields.sourceIds);
    if (changed) {
      fields.sourceIds = imageIds;
      fields.imageIds = fields.imageIds.filter(key => imageIds.includes(key));
    }
    let initial = JSON.stringify(fields);

    const form = el("section", "pv-form");
    const preview = el("section", "pv-preview");
    const top = el("div", "pv-label");
    const platform = el("strong", "pv-platform");
    platform.innerHTML = platformIcon(peer.id, 18);
    platform.append(document.createTextNode(`${peer.name}预览`));
    top.append(platform, el("span", "pv-mode", peer.mode));
    const notes = el("div", "pv-notes");
    notes.setAttribute("aria-live", "polite");
    const result = el("div", "pv-result");
    const media = el("div", "pv-media");
    preview.append(top, notes, result, media);
    panel.append(form, preview);
    if (changed) form.append(el("p", "pv-alert", `原稿图片有变动${missing ? `，原选图中有 ${missing} 张已移除` : ""}。确认图片和顺序后再保存。`));

    const inputs = {};
    const resets = {};
    const counts = {};
    function updateField(key, value) {
      inputs[key].value = value;
      if (value === source[key]) delete fields[key];
      else fields[key] = value;
    }
    for (const [key, label] of [["title", limits.combined ? "标题（并入正文）" : "标题"], ["body", moduleKey === "article" ? "正文 · Markdown" : moduleKey === "video" ? "简介" : "配文"]]) {
      const head = el("div", "pv-label");
      const input = el(key === "title" ? "input" : "textarea", "input pv-input");
      input.value = fields[key] ?? source[key];
      input.setAttribute("aria-label", label);
      input.placeholder = key === "title" ? "填写标题" : "填写内容";
      input.addEventListener("input", () => { updateField(key, input.value); refresh(); });
      const reset = button("跟随原稿", () => { updateField(key, source[key]); refresh(); });
      reset.setAttribute("aria-label", `${label}跟随原稿`);
      inputs[key] = input;
      counts[key] = el("span", "pv-muted");
      resets[key] = reset;
      head.append(el("strong", "", label), counts[key], reset);
      form.append(head, input);
    }
    const rewrite = el("div", "pv-rewrite");
    form.appendChild(rewrite);
    const picker = limits.images ? imagePicker(form, source, fields, limits.images, refresh) : null;

    let plan;
    let mediaKey = "";
    function drawMedia(images) {
      if (!picker) return;
      const keys = images.map(img => img.id);
      const key = JSON.stringify(keys);
      if (mediaKey === key) return;
      mediaKey = key;
      media.replaceChildren();
      const move = (index, delta) => {
        const next = keys.slice();
        const target = index + delta;
        [next[target], next[index]] = [next[index], next[target]];
        picker.select(next);
        const controls = media.children[target]?.querySelectorAll("button");
        const preferred = controls?.[delta > 0 ? 1 : 0];
        (preferred?.disabled ? media.children[target].querySelector("button:enabled") : preferred)?.focus();
      };
      images.forEach((image, i) => {
        const group = el("div", "pv-pick");
        const left = button("←", () => move(i, -1));
        const right = button("→", () => move(i, 1));
        left.disabled = i === 0;
        right.disabled = i === images.length - 1;
        left.setAttribute("aria-label", `第 ${i + 1} 张前移`);
        right.setAttribute("aria-label", `第 ${i + 1} 张后移`);
        group.append(thumbnail(image), left, right);
        media.appendChild(group);
      });
    }
    function refresh() {
      error.textContent = "";
      plan = platformPlan(source, peer.id, fields, wrap);
      for (const key of ["title", "body"]) {
        resets[key].hidden = fields[key] == null;
        const count = key === "title" ? plan.titleLength : plan.count;
        const prefix = key === "body" && limits.combined && peer.id !== "facebook" ? peer.id === "x" ? "加权合计 " : "合计 " : "";
        counts[key].textContent = `${prefix}${count}${limits[key] ? ` / ${limits[key]}` : ""}`;
      }
      picker?.draw();
      const hints = [];
      if (wrap.head || wrap.foot) hints.push("已计入设置的开头结尾");
      if (plan.usingShortText) hints.push("当前使用 X 短文案，单独改写后使用新内容");
      if (plan.usingShortTitle) hints.push("当前使用短标题");
      if (peer.id === "reddit") hints.push("Reddit 仅推送文字");
      notes.replaceChildren();
      if (hints.length) notes.append(el("div", "pv-muted", hints.join(" · ")));
      for (const warning of [...plan.blocks, ...plan.issues]) notes.append(el("div", "pv-alert", warning));
      result.replaceChildren();
      if (!limits.combined && plan.finalTitle) result.append(el("strong", "pv-preview-title", plan.finalTitle));
      if (moduleKey === "article" && renderArticle) renderArticle(result, plan);
      else result.append(el("div", "pv-copy", plan.previewText || "暂无正文"));
      drawMedia(plan.images);
    }
    async function save(next) {
      try {
        const latestWrapCfg = await loadBodyWrap();
        const currentWrap = wrapFor(latestWrapCfg, moduleKey, peer.id);
        const current = peer.getSource();
        if (current.docId !== docId || current.title !== source.title || current.body !== source.body ||
            current.shortTitle !== source.shortTitle || current.shortText !== source.shortText ||
            currentWrap.head !== wrap.head || currentWrap.foot !== wrap.foot ||
            JSON.stringify((current.images || []).map(img => img.id)) !== JSON.stringify(imageIds) ||
            JSON.stringify(readPlatformEdits(moduleKey, docId, { strict: true })[peer.id] || {}) !== JSON.stringify(stored)) {
          error.textContent = "原稿、平台稿或固定文案已变化，请重新打开核对。";
          return false;
        }
        writePlatformEdit(moduleKey, docId, peer.id, next);
        wrapCfg = latestWrapCfg;
        stored = readPlatformEdits(moduleKey, docId, { strict: true })[peer.id] || {};
        initial = JSON.stringify(stored);
      } catch (e) {
        error.textContent = e.name === "QuotaExceededError" ? "本地空间不足，请先清理或缩短文案。" : e.message;
        return false;
      }
      return true;
    }
    const cleanup = mountPlatformRewrite(rewrite, {
      moduleKey, platformId: peer.id, platformName: peer.name, titleLimit: limits.title, bodyLimit: limits.body,
      getDraft: () => ({ title: inputs.title.value, body: inputs.body.value }),
      onApply: ({ title, body }) => {
        if (typeof title === "string") updateField("title", title);
        if (typeof body === "string") updateField("body", body);
        refresh();
      }
    });
    refresh();

    active = {
      id: peer.id,
      name: peer.name,
      peer,
      inputs,
      get stored() { return stored; },
      get fields() { return fields; },
      get plan() { return plan; },
      dirty: () => JSON.stringify(fields) !== initial,
      save,
      cleanup
    };
    syncChrome();
    if (focusTab && tabsEl) {
      tabsEl.querySelector(`[data-platform-tab="${peer.id}"]`)?.focus({ preventScroll: true });
    } else if (modalBox) {
      inputs.title.focus({ preventScroll: true });
    }
  }

  async function requestSwitch(targetId, opts = {}) {
    if (switching || !active || targetId === active.id) return;
    const targetPeer = peerList.find(p => p.id === targetId);
    if (!targetPeer) return;
    switching = true;
    try {
      if (active.dirty()) {
        const res = await openModal({
          title: "切换前保存当前修改？",
          text: `「${active.name}」有未保存的调整。`,
          size: "s",
          className: "pv-switch-confirm",
          buttons: [
            { id: "cancel", label: "留下继续编辑" },
            { id: "discard", label: "放弃修改并切换" },
            {
              id: "save",
              label: "保存并切换",
              kind: "primary",
              onClick: async () => {
                if (active.plan.blocks.length) {
                  error.textContent = active.plan.blocks[0];
                  return false;
                }
                return active.save(active.fields);
              }
            }
          ]
        });
        if (res === "save") {
          onChange?.();
        } else if (res !== "discard") {
          return;
        }
      }
      wrapCfg = await loadBodyWrap();
      mountPeer(targetPeer, opts);
    } finally {
      switching = false;
    }
  }

  const startPeer = peerList.find(p => p.id === id) || peerList[0];
  mountPeer(startPeer);

  const buttons = [
    { id: "cancel", label: multi ? "完成" : "取消" },
    ...(multi || Object.keys(active.stored).length
      ? [{
          id: "reset",
          label: "恢复原稿",
          onClick: async () => {
            const ok = await active.save({});
            if (!ok) return false;
            if (!multi) return true;
            onChange?.();
            mountPeer(active.peer);
            toast(`已恢复「${active.name}」跟随原稿`);
            return false;
          }
        }]
      : []),
    {
      id: "save",
      label: "保存调整",
      kind: "primary",
      onClick: async () => {
        if (active.plan.blocks.length) {
          error.textContent = active.plan.blocks[0];
          return false;
        }
        const ok = await active.save(active.fields);
        if (!ok) return false;
        if (!multi) return true;
        onChange?.();
        syncChrome();
        toast(`已保存「${active.name}」的调整`, { tone: "success" });
        return false;
      }
    }
  ];

  const choice = await openModal({
    title: `${active.name} · 单独调整`,
    text: multi ? "可在顶部切换本次已选平台，未改动的部分继续跟随原稿。" : "仅修改这个平台。未改动的部分继续跟随原稿。",
    body: multi ? wrapRoot : panel,
    className: "platform-editor",
    size: "l",
    dirty: () => !!active?.dirty(),
    footNote: error,
    initialFocus: active.inputs.title,
    buttons,
    onOpen: ({ box }) => {
      modalBox = box;
      syncChrome();
    },
    onClose: () => {
      active?.cleanup?.();
      modalBox = null;
    }
  });
  if (!multi && (choice === "save" || choice === "reset")) onChange?.();
}

export function platformControl(host, { id, name, getSource, plan, onChange, mode, ensureSaved, renderArticle, getPeers }) {
  let bar = host.querySelector(".pv-control");
  if (!bar) {
    bar = el("div", "pv-control");
    const adjust = button("单独调整", e => {
      e.stopPropagation();
      if (host.closest(".is-disabled")) return;
      editPlatform({
        id, name, getSource, onChange, mode: bar.dataset.mode, ensureSaved, renderArticle,
        getPeers: bar._getPeers
      }).catch(err => toast(err.message || "无法打开平台稿", { tone: "error" }));
    });
    adjust.setAttribute("aria-label", `单独调整${name}`);
    bar.append(adjust, el("span", "pv-muted"));
    host.appendChild(bar);
  }
  bar._getPeers = getPeers;
  bar.dataset.mode = mode;
  bar.dataset.issue = String(!!(plan.blocks.length || plan.issues.length));
  bar.firstElementChild.disabled = !!host.closest(".is-disabled");
  const edited = !!Object.keys(plan.edit).length;
  const info = bar.lastElementChild;
  info.classList.toggle("pv-alert", bar.dataset.issue === "true");
  info.textContent = plan.blocks[0] || (id.endsWith("_video") && plan.issues[0]) || (edited ? "已单独修改" : "跟随原稿");
}

export function renderIssueCount(list) {
  const head = list.parentElement?.querySelector(".platform-head");
  if (!head) return;
  let note = head.querySelector(".pv-count");
  if (!note) {
    note = button("", () => {
      const first = list.querySelector('.pv-control[data-issue="true"] button');
      first?.focus();
      first?.scrollIntoView({ block: "nearest" });
    }, "link-btn pv-count");
    head.firstElementChild?.after(note);
  }
  const n = list.querySelectorAll('.pv-control[data-issue="true"]').length;
  note.hidden = !n;
  note.textContent = `${n} 个平台需检查`;
}

/** 只对实际将要发送的平台检查一次，确认后发送同一份内容。 */
export async function confirmPlatformPlans(plans, names, { automatic = false } = {}) {
  const blocked = plans.filter(p => p.blocks.length);
  const issues = plans.filter(p => p.issues.length > (p.titleCut && p.edit.title == null && !p.id.endsWith("_video") ? 1 : 0));
  if (blocked.length) {
    const first = blocked[0];
    toast(`${names[first.id]}：${first.blocks[0]}`, { tone: "error" });
    document.querySelector(`.platform-item[data-id="${first.id}"] .pv-control button`)?.focus();
    return false;
  }
  if (automatic || !issues.length) return true;
  const body = el("div", "pv-issues");
  for (const plan of issues) {
    const row = el("div", "pv-issue");
    row.append(el("strong", "", names[plan.id]), el("span", "", plan.issues.join("，")));
    body.appendChild(row);
  }
  const choice = await openModal({
    title: "推送前核对", text: "以下平台只能带上部分内容。可返回「单独调整」自行选择图片或精简文字。",
    body, size: "m", buttons: [{ id: "cancel", label: "返回调整", focus: true }, { id: "continue", label: "按预览继续", kind: "primary" }]
  });
  if (choice !== "continue") document.querySelector(`.platform-item[data-id="${issues[0].id}"] .pv-control button`)?.focus();
  return choice === "continue";
}

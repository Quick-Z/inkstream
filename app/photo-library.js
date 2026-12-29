import { getDoc, INDEX_KEY, imagesKey } from "../shared/collect-db.js";
import { openModal } from "./push-dialog.js";

/** 仅在用户打开时读本地索引，按素材加载图片，不访问素材原链接。 */
export async function pickLibraryImages(room, read = getDoc) {
  const body = document.createElement("div");
  body.className = "photo-library";
  body.innerHTML = `
    <select aria-label="选择素材"></select>
    <div role="status">正在读取素材库…</div>
    <div class="photo-library-grid"></div>`;
  const select = body.querySelector("select");
  const status = body.querySelector('[role="status"]');
  const grid = body.lastElementChild;
  const selected = new Map();
  const urls = [];
  let generation = 0;
  let confirm;
  function clearGrid() {
    generation++;
    grid.replaceChildren();
    for (const url of urls.splice(0)) URL.revokeObjectURL(url);
  }
  function update() {
    confirm.disabled = !selected.size;
    confirm.textContent = selected.size ? `添加 ${selected.size} 张` : "添加图片";
    status.textContent = selected.size === room ? "已选满，取消勾选可换图" : `按选择顺序添加，还可选 ${room - selected.size} 张`;
    for (const btn of grid.children) {
      const active = selected.has(btn.dataset.key);
      btn.setAttribute("aria-pressed", String(active));
      btn.disabled = !active && selected.size >= room;
    }
  }
  async function loadImages() {
    clearGrid();
    const token = generation;
    const id = select.value;
    status.textContent = "正在读取图片…";
    try {
      const images = await read(imagesKey(id));
      if (token !== generation) return;
      for (const [i, asset] of (images || []).entries()) {
        const img = document.createElement("img");
        if (asset?.blob instanceof Blob && asset.blob.type.startsWith("image/")) {
          img.src = URL.createObjectURL(asset.blob);
          urls.push(img.src);
        } else if (/^data:image\/[\w.+-]+;base64,/i.test(asset?.dataUrl)) img.src = asset.dataUrl;
        else continue;
        img.loading = "lazy";
        img.alt = asset.filename || `第 ${i + 1} 张图`;
        const button = document.createElement("button");
        button.type = "button";
        const key = `${id}:${i}`;
        button.dataset.key = key;
        button.append(img);
        button.onclick = () => {
          if (selected.has(key)) selected.delete(key);
          else if (selected.size < room) selected.set(key, asset);
          update();
        };
        grid.append(button);
      }
      update();
      if (!grid.children.length) status.textContent = "这条素材没有可用的本地图片";
    } catch {
      if (token === generation) status.textContent = "图片读取失败，请换一条素材或重新打开";
    }
  }
  select.onchange = loadImages;
  select.disabled = true;
  const result = await openModal({
    title: "从素材库选图", body, size: "m",
    buttons: [{ id: "cancel", label: "取消" }, { id: "add", label: "添加图片", kind: "primary", disabled: true }],
    onClose: clearGrid,
    async onOpen({ box }) {
      confirm = box.querySelector('[data-id="add"]');
      try {
        const rows = await read(INDEX_KEY);
        if (!box.isConnected) return;
        for (const item of rows || []) {
          if (item?.id && item.imageCount > 0) select.add(new window.Option(`${item.title || item.author || "未命名素材"} · ${item.imageCount} 张`, item.id));
        }
        if (!select.length) {
          select.hidden = true;
          status.textContent = "素材库暂无图片，可返回编辑器上传本地图片。";
          return;
        }
        select.disabled = false;
        await loadImages();
      } catch {
        status.textContent = "素材库读取失败，请稍后重试";
      }
    }
  });
  return result === "add" ? [...selected.values()] : [];
}

/**
 * 墨川 — 最小 zip 读取
 *
 * 原来写在 app/docx.js 里，备份恢复也要用，就挪到 shared/。
 * 只支持 store（0）和 deflate（8）两种压缩方式，不支持加密；zip64 只认结尾记录和 0x0001 扩展字段。
 * deflate 用浏览器自带的 DecompressionStream("deflate-raw") 解。
 *
 * 输入可以是 ArrayBuffer / Uint8Array，也可以直接给 Blob / File：
 * 给 File 时只按需 slice() 读结尾、中央目录和要用的条目，不把整包读进内存（R7）。
 *
 * 解压限额（S10）：边解边数字节，单条超过 entry、文本超过 text、这次打开累计超过 total 就停下报错；
 * 同一条目重复读也会累计（防「一个大条目被引用上千次」）；两个名字指向同一段数据只认第一个。
 *
 * @param {ArrayBuffer|Uint8Array|Blob} buffer
 * @param {{ invalid?: string, unsupported?: string, tooLarge?: string }} [messages] 出错时的提示文案
 * @param {{ entry?: number, text?: number, total?: number }} [limits] 解压限额，缺省用 UNZIP_LIMITS
 * @returns {Promise<{ read(path, opts?): Promise<Uint8Array|null>, readBlob(path, opts?): Promise<Blob|null>,
 *   text(path, opts?): Promise<string|null>, xml(path): Promise<Document|null>, has(path): boolean,
 *   names(): string[], info(path): object|null, size: number }>}
 */

export const UNZIP_LIMITS = {
  /** 单个条目解压后（图片、视频、docx 里的媒体） */
  entry: 200 * 1024 * 1024,
  /** text() / xml() 读出的单个文本（JSON、XML） */
  text: 50 * 1024 * 1024,
  /** 一次 openZip 累计解压出来的字节 */
  total: 4 * 1024 * 1024 * 1024,
  /** 中央目录本身 */
  centralDir: 64 * 1024 * 1024
};

function sourceOf(input) {
  if (typeof Blob !== "undefined" && input instanceof Blob) {
    return {
      size: input.size,
      bytes: async (start, end) => new Uint8Array(await input.slice(start, end).arrayBuffer()),
      blob: (start, end, type) => input.slice(start, end, type || "")
    };
  }
  let u8;
  if (input instanceof Uint8Array) u8 = input;
  else if (ArrayBuffer.isView(input)) u8 = new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  else u8 = new Uint8Array(input || new ArrayBuffer(0));
  return {
    size: u8.length,
    bytes: async (start, end) => u8.subarray(start, Math.min(end, u8.length)),
    blob: (start, end, type) => new Blob([u8.subarray(start, end)], { type: type || "" })
  };
}

const viewOf = (u8) => new DataView(u8.buffer, u8.byteOffset, u8.byteLength);

export async function openZip(buffer, messages = {}, limitsIn = {}) {
  const invalidMsg = messages.invalid || "不是有效的 zip 文件";
  const unsupportedMsg = messages.unsupported || "压缩包用了不支持的压缩方式";
  const tooLargeMsg = messages.tooLarge || "压缩包里的内容解压后太大，已停止读取（文件可能损坏或被改过）";
  const limits = { ...UNZIP_LIMITS, ...(limitsIn || {}) };

  const src = sourceOf(buffer);
  const size = src.size;
  if (size < 22) throw new Error(invalidMsg);

  // 结尾记录：最后 22 字节 + 最长 65535 的注释；再往前多读 20 字节给 zip64 locator
  const tailStart = Math.max(0, size - 65557 - 20);
  const tail = await src.bytes(tailStart, size);
  const tv = viewOf(tail);
  let eocd = -1;
  for (let i = tail.length - 22; i >= 0; i -= 1) {
    if (tv.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error(invalidMsg);

  let count = tv.getUint16(eocd + 10, true);
  let cdSize = tv.getUint32(eocd + 12, true);
  let cdOffset = tv.getUint32(eocd + 16, true);
  if (
    (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) &&
    eocd >= 20 &&
    tv.getUint32(eocd - 20, true) === 0x07064b50
  ) {
    const recOffset = Number(tv.getBigUint64(eocd - 20 + 8, true));
    if (recOffset >= 0 && recOffset + 56 <= size) {
      const rec = await src.bytes(recOffset, recOffset + 56);
      const rv = viewOf(rec);
      if (rv.getUint32(0, true) === 0x06064b50) {
        count = Number(rv.getBigUint64(32, true));
        cdSize = Number(rv.getBigUint64(40, true));
        cdOffset = Number(rv.getBigUint64(48, true));
      }
    }
  }
  if (!(cdOffset >= 0) || !(cdSize >= 0) || cdOffset + cdSize > size) throw new Error(invalidMsg);
  if (cdSize > limits.centralDir) throw new Error(tooLargeMsg);

  const cd = await src.bytes(cdOffset, cdOffset + cdSize);
  const cv = viewOf(cd);
  const entries = new Map();
  const seenOffsets = new Set();
  const decoder = new TextDecoder();
  let p = 0;
  for (let n = 0; n < count && p + 46 <= cd.length; n += 1) {
    if (cv.getUint32(p, true) !== 0x02014b50) break;
    const flags = cv.getUint16(p + 8, true);
    const method = cv.getUint16(p + 10, true);
    let compSize = cv.getUint32(p + 20, true);
    let rawSize = cv.getUint32(p + 24, true);
    const nameLen = cv.getUint16(p + 28, true);
    const extraLen = cv.getUint16(p + 30, true);
    const commentLen = cv.getUint16(p + 32, true);
    let localOffset = cv.getUint32(p + 42, true);
    if (p + 46 + nameLen + extraLen + commentLen > cd.length) break;
    const name = decoder.decode(cd.subarray(p + 46, p + 46 + nameLen));
    if (rawSize === 0xffffffff || compSize === 0xffffffff || localOffset === 0xffffffff) {
      let q = p + 46 + nameLen;
      const qEnd = q + extraLen;
      while (q + 4 <= qEnd) {
        const id = cv.getUint16(q, true);
        const len = cv.getUint16(q + 2, true);
        if (id === 0x0001) {
          let r = q + 4;
          const rEnd = Math.min(qEnd, r + len);
          if (rawSize === 0xffffffff && r + 8 <= rEnd) {
            rawSize = Number(cv.getBigUint64(r, true));
            r += 8;
          }
          if (compSize === 0xffffffff && r + 8 <= rEnd) {
            compSize = Number(cv.getBigUint64(r, true));
            r += 8;
          }
          if (localOffset === 0xffffffff && r + 8 <= rEnd) {
            localOffset = Number(cv.getBigUint64(r, true));
          }
          break;
        }
        q += 4 + len;
      }
    }
    p += 46 + nameLen + extraLen + commentLen;

    const key = name.toLowerCase();
    if (entries.has(key)) continue; // 重名只认第一个
    if (seenOffsets.has(localOffset)) continue; // 两个名字指向同一段数据：只认第一个（S10）
    if (localOffset + 30 > size || compSize > size) continue;
    seenOffsets.add(localOffset);
    entries.set(key, { name, flags, method, compSize, size: rawSize, localOffset, dataStart: -1 });
  }

  let used = 0;
  const tooLarge = () => {
    const err = new Error(tooLargeMsg);
    err.code = "ZIP_TOO_LARGE";
    return err;
  };
  const spend = (n) => {
    used += n;
    if (used > limits.total) throw tooLarge();
  };

  async function locate(entry) {
    if (entry.dataStart >= 0) return entry.dataStart;
    const head = await src.bytes(entry.localOffset, entry.localOffset + 30);
    if (head.length < 30) return -1;
    const hv = viewOf(head);
    if (hv.getUint32(0, true) !== 0x04034b50) return -1;
    const start = entry.localOffset + 30 + hv.getUint16(26, true) + hv.getUint16(28, true);
    if (start + entry.compSize > size) return -1;
    entry.dataStart = start;
    return start;
  }

  /** 找到条目并做好检查：返回 { entry, start } 或 null */
  async function prepare(path) {
    const entry = entries.get(String(path || "").toLowerCase());
    if (!entry) return null;
    if (entry.flags & 1) throw new Error(unsupportedMsg); // 加密
    if (entry.method !== 0 && entry.method !== 8) throw new Error(unsupportedMsg);
    const start = await locate(entry);
    if (start < 0) return null;
    return { entry, start };
  }

  /** deflate 条目边解边数，超过 max 或累计超过 total 立刻停 */
  async function inflate(entry, start, max) {
    const stream = src
      .blob(start, start + entry.compSize)
      .stream()
      .pipeThrough(new DecompressionStream("deflate-raw"));
    const reader = stream.getReader();
    const chunks = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.length;
        if (total > max) throw tooLarge();
        spend(value.length);
        chunks.push(value);
      }
    } catch (e) {
      try {
        reader.cancel();
      } catch (err) {
        /* ignore */
      }
      if (e && e.code === "ZIP_TOO_LARGE") throw e;
      throw new Error(invalidMsg);
    }
    return { chunks, total };
  }

  async function read(path, opts = {}) {
    const hit = await prepare(path);
    if (!hit) return null;
    const { entry, start } = hit;
    const max = Number(opts.max) || limits.entry;
    if (entry.method === 0) {
      if (entry.compSize > max) throw tooLarge();
      spend(entry.compSize);
      return src.bytes(start, start + entry.compSize);
    }
    const { chunks, total } = await inflate(entry, start, max);
    if (chunks.length === 1) return chunks[0];
    const out = new Uint8Array(total);
    let at = 0;
    chunks.forEach((c) => {
      out.set(c, at);
      at += c.length;
    });
    return out;
  }

  /** 读成 Blob：store 条目直接 slice 原文件，不复制字节（恢复大视频用） */
  async function readBlob(path, opts = {}) {
    const hit = await prepare(path);
    if (!hit) return null;
    const { entry, start } = hit;
    const max = Number(opts.max) || limits.entry;
    const type = typeof opts.type === "string" ? opts.type : "";
    if (entry.method === 0) {
      if (entry.compSize > max) throw tooLarge();
      spend(entry.compSize);
      return src.blob(start, start + entry.compSize, type);
    }
    const { chunks } = await inflate(entry, start, max);
    return new Blob(chunks, { type });
  }

  async function text(path, opts = {}) {
    const raw = await read(path, { max: Number(opts.max) || limits.text });
    if (!raw) return null;
    return new TextDecoder("utf-8").decode(raw);
  }

  async function xml(path) {
    const raw = await read(path, { max: limits.text });
    if (!raw) return null;
    const utf16 = raw[0] === 0xff && raw[1] === 0xfe;
    const str = new TextDecoder(utf16 ? "utf-16le" : "utf-8").decode(raw);
    const doc = new DOMParser().parseFromString(str, "application/xml");
    if (doc.getElementsByTagName("parsererror").length) return null;
    return doc;
  }

  function info(path) {
    const entry = entries.get(String(path || "").toLowerCase());
    if (!entry) return null;
    return { name: entry.name, method: entry.method, compSize: entry.compSize, size: entry.size };
  }

  return {
    read,
    readBlob,
    text,
    xml,
    info,
    size,
    has: (path) => entries.has(String(path || "").toLowerCase()),
    names: () => [...entries.values()].map((e) => e.name)
  };
}

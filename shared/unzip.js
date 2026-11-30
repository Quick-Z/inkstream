/**
 * 墨川 inkstream — 最小 zip 读取
 *
 * 原来写在 app/docx.js 里，备份恢复也要用，就挪到 shared/。
 * 只支持 store（0）和 deflate（8）两种压缩方式，不支持 zip64 和加密；
 * deflate 用浏览器自带的 DecompressionStream("deflate-raw") 解。
 *
 * @param {ArrayBuffer} buffer
 * @param {{ invalid?: string, unsupported?: string }} [messages] 出错时的提示文案
 * @returns {Promise<{ read(path): Promise<Uint8Array|null>, text(path): Promise<string|null>,
 *   xml(path): Promise<Document|null>, has(path): boolean, names(): string[] }>}
 */
export async function openZip(buffer, messages = {}) {
  const invalidMsg = messages.invalid || "不是有效的 zip 文件";
  const unsupportedMsg = messages.unsupported || "压缩包用了不支持的压缩方式";

  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i -= 1) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error(invalidMsg);

  const count = view.getUint16(eocd + 10, true);
  let p = view.getUint32(eocd + 16, true);
  const entries = new Map();
  const decoder = new TextDecoder();
  for (let n = 0; n < count && p + 46 <= bytes.length; n += 1) {
    if (view.getUint32(p, true) !== 0x02014b50) break;
    const method = view.getUint16(p + 10, true);
    const compSize = view.getUint32(p + 20, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const localOffset = view.getUint32(p + 42, true);
    const name = decoder.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    entries.set(name.toLowerCase(), { name, method, compSize, localOffset });
    p += 46 + nameLen + extraLen + commentLen;
  }

  async function read(path) {
    const entry = entries.get(String(path || "").toLowerCase());
    if (!entry) return null;
    const lo = entry.localOffset;
    if (view.getUint32(lo, true) !== 0x04034b50) return null;
    const start = lo + 30 + view.getUint16(lo + 26, true) + view.getUint16(lo + 28, true);
    const data = bytes.subarray(start, start + entry.compSize);
    if (entry.method === 0) return data;
    if (entry.method !== 8) throw new Error(unsupportedMsg);
    const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  async function text(path) {
    const raw = await read(path);
    if (!raw) return null;
    return new TextDecoder("utf-8").decode(raw);
  }

  async function xml(path) {
    const raw = await read(path);
    if (!raw) return null;
    const utf16 = raw[0] === 0xff && raw[1] === 0xfe;
    const str = new TextDecoder(utf16 ? "utf-16le" : "utf-8").decode(raw);
    const doc = new DOMParser().parseFromString(str, "application/xml");
    if (doc.getElementsByTagName("parsererror").length) return null;
    return doc;
  }

  return {
    read,
    text,
    xml,
    has: (path) => entries.has(String(path || "").toLowerCase()),
    names: () => [...entries.values()].map((e) => e.name)
  };
}

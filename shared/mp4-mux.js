/**
 * 墨川 — 把「只有画面」和「只有声音」的两个分段 MP4（fMP4，YouTube / DASH 的格式）合成一个能直接播放的 MP4。
 *
 * 不重新编码，只重新组织盒子（box）：
 *   ftyp      用视频文件的
 *   moov      视频的 mvhd + 两条轨道（视频 track 1、音频 track 2）+ mvex（两个 trex，加 mehd 写总时长，播放器才能拖进度条）
 *   moof+mdat 两边的分段按时间先后交错排列；每段里的轨道号、序号改成新的，数据偏移照原样（偏移是相对 moof 的）
 * sidx（只描述单条轨道的索引）丢掉。
 *
 * 零依赖，service worker 和 Node 里都能跑（测试用 Node）。
 */

const td = new TextDecoder("latin1");

function u32(b, o) {
  return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
}
function u64(b, o) {
  return u32(b, o) * 4294967296 + u32(b, o + 4);
}
function setU32(b, o, v) {
  b[o] = (v >>> 24) & 255;
  b[o + 1] = (v >>> 16) & 255;
  b[o + 2] = (v >>> 8) & 255;
  b[o + 3] = v & 255;
}
function setU64(b, o, v) {
  setU32(b, o, Math.floor(v / 4294967296));
  setU32(b, o + 4, v % 4294967296);
}

/** 列出 [start, end) 范围里的盒子：{ type, start, size, header } */
function boxes(buf, start = 0, end = buf.length) {
  const out = [];
  let i = start;
  while (i + 8 <= end) {
    let size = u32(buf, i);
    const type = td.decode(buf.subarray(i + 4, i + 8));
    let header = 8;
    if (size === 1) {
      size = u64(buf, i + 8);
      header = 16;
    } else if (size === 0) {
      size = end - i;
    }
    if (size < header || i + size > end) break;
    out.push({ type, start: i, size, header });
    i += size;
  }
  return out;
}

const child = (buf, box, type) => boxes(buf, box.start + box.header, box.start + box.size).find((b) => b.type === type) || null;
const children = (buf, box, type) => boxes(buf, box.start + box.header, box.start + box.size).filter((b) => b.type === type);
const copy = (buf, box) => buf.slice(box.start, box.start + box.size);

function makeBox(type, ...parts) {
  const size = 8 + parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(size);
  setU32(out, 0, size);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  let o = 8;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** 文件总时长（秒）：优先 sidx 里各段时长之和，没有就用 mvhd / mehd 里的 */
function durationSeconds(buf, top) {
  const sidx = top.find((b) => b.type === "sidx");
  if (sidx) {
    const o = sidx.start + sidx.header;
    const version = buf[o];
    const timescale = u32(buf, o + 8);
    let p = o + 12 + (version === 0 ? 8 : 16) + 2;
    const count = (buf[p] << 8) | buf[p + 1];
    p += 2;
    let total = 0;
    for (let i = 0; i < count; i++, p += 12) total += u32(buf, p + 4);
    if (timescale && total) return total / timescale;
  }
  const moov = top.find((b) => b.type === "moov");
  const mvhd = moov && child(buf, moov, "mvhd");
  if (mvhd) {
    const o = mvhd.start + mvhd.header;
    const v = buf[o];
    const timescale = v === 1 ? u32(buf, o + 20) : u32(buf, o + 12);
    const dur = v === 1 ? u64(buf, o + 24) : u32(buf, o + 16);
    if (timescale && dur) return dur / timescale;
  }
  return 0;
}

/** 一个文件里的轨道（trak / trex 复制一份）和全部分段 */
function parseTrackFile(buf, label) {
  const top = boxes(buf);
  const moov = top.find((b) => b.type === "moov");
  if (!moov) throw new Error(`${label}文件里没有 moov，不是 MP4`);
  const traks = children(buf, moov, "trak");
  if (traks.length !== 1) throw new Error(`${label}文件应只有一条轨道（现在 ${traks.length} 条）`);
  const mvex = child(buf, moov, "mvex");
  const trex = mvex && child(buf, mvex, "trex");
  if (!trex) throw new Error(`${label}文件不是分段 MP4（没有 trex）`);
  const mdhd = child(buf, child(buf, traks[0], "mdia"), "mdhd");
  const mo = mdhd.start + mdhd.header;
  const timescale = buf[mo] === 1 ? u32(buf, mo + 20) : u32(buf, mo + 12);

  const fragments = [];
  for (let i = 0; i < top.length; i++) {
    if (top[i].type !== "moof") continue;
    const moof = top[i];
    const mdat = top[i + 1] && top[i + 1].type === "mdat" ? top[i + 1] : null;
    if (!mdat) throw new Error(`${label}文件里有一段只有 moof 没有 mdat`);
    const traf = child(buf, moof, "traf");
    const tfdt = traf && child(buf, traf, "tfdt");
    let time = 0;
    if (tfdt) {
      const o = tfdt.start + tfdt.header;
      time = buf[o] === 1 ? u64(buf, o + 4) : u32(buf, o + 4);
    }
    fragments.push({ moof, mdat, seconds: timescale ? time / timescale : 0 });
  }
  if (!fragments.length) throw new Error(`${label}文件里没有分段`);
  return {
    buf,
    top,
    moov,
    trak: copy(buf, traks[0]),
    trex: copy(buf, trex),
    ftyp: top.find((b) => b.type === "ftyp"),
    mvhd: copy(buf, child(buf, moov, "mvhd")),
    duration: durationSeconds(buf, top),
    fragments
  };
}

/** 改 tkhd / trex 里的轨道号（trak 是复制出来的，可以直接改） */
function setTrakId(trak, id) {
  for (const b of boxes(trak, 8, trak.length)) {
    if (b.type !== "tkhd") continue;
    const o = b.start + b.header;
    setU32(trak, o + (trak[o] === 1 ? 20 : 12), id);
  }
}

/**
 * 复制一段 moof：mfhd 序号改成 seq，tfhd 轨道号改成 trackId；
 * 如果 tfhd 带的是绝对 base_data_offset，按 moof 挪动的距离一起挪。
 */
function rewriteMoof(buf, frag, trackId, seq, newPos) {
  const moof = copy(buf, frag.moof);
  const delta = newPos - frag.moof.start;
  for (const b of boxes(moof, 8, moof.length)) {
    if (b.type === "mfhd") setU32(moof, b.start + b.header + 4, seq);
    if (b.type !== "traf") continue;
    for (const t of boxes(moof, b.start + b.header, b.start + b.size)) {
      if (t.type !== "tfhd") continue;
      const o = t.start + t.header;
      const flags = (moof[o + 1] << 16) | (moof[o + 2] << 8) | moof[o + 3];
      setU32(moof, o + 4, trackId);
      if (flags & 0x1) setU64(moof, o + 8, u64(moof, o + 8) + delta);
    }
  }
  return moof;
}

/**
 * @param {Uint8Array} videoBytes 只有画面的分段 MP4
 * @param {Uint8Array} audioBytes 只有声音的分段 MP4（m4a）
 * @param {{ durationSeconds?: number }} [opts] 文件里读不到时长时用这个
 * @returns {Uint8Array} 合好的 MP4
 */
export function muxAudioVideo(videoBytes, audioBytes, opts = {}) {
  const v = parseTrackFile(videoBytes, "视频");
  const a = parseTrackFile(audioBytes, "音频");

  const vTrak = v.trak;
  const aTrak = a.trak;
  setTrakId(vTrak, 1);
  setTrakId(aTrak, 2);
  const vTrex = v.trex;
  const aTrex = a.trex;
  setU32(vTrex, 12, 1);
  setU32(aTrex, 12, 2);

  // mvhd：沿用视频的时间单位，写上总时长、下一个轨道号 3
  const mvhd = v.mvhd;
  const mo = 8;
  const version = mvhd[mo];
  const timescale = version === 1 ? u32(mvhd, mo + 20) : u32(mvhd, mo + 12);
  const seconds = Math.max(v.duration, a.duration, Number(opts.durationSeconds) || 0);
  const movieDuration = Math.round(seconds * timescale);
  if (version === 1) setU64(mvhd, mo + 24, movieDuration);
  else setU32(mvhd, mo + 16, Math.min(movieDuration, 0xffffffff));
  setU32(mvhd, mvhd.length - 4, 3);

  // mehd：整部片子的时长（分段 MP4 靠它告诉播放器有多长）
  const mehdBody = new Uint8Array(12);
  mehdBody[0] = 1; // version 1，64 位时长
  setU64(mehdBody, 4, movieDuration);
  const mvex = makeBox("mvex", makeBox("mehd", mehdBody), vTrex, aTrex);
  const moov = makeBox("moov", mvhd, vTrak, aTrak, mvex);
  const ftyp = v.ftyp ? copy(videoBytes, v.ftyp) : makeBox("ftyp", new Uint8Array([105, 115, 111, 53, 0, 0, 2, 0, 105, 115, 111, 53, 105, 115, 111, 54, 109, 112, 52, 49]));

  // 分段按时间交错：视频、音频谁早谁先
  const order = [
    ...v.fragments.map((f) => ({ f, src: videoBytes, id: 1 })),
    ...a.fragments.map((f) => ({ f, src: audioBytes, id: 2 }))
  ].sort((x, y) => x.f.seconds - y.f.seconds || x.id - y.id);

  let total = ftyp.length + moov.length;
  for (const { f } of order) total += f.moof.size + f.mdat.size;
  const out = new Uint8Array(total);
  let pos = 0;
  out.set(ftyp, pos);
  pos += ftyp.length;
  out.set(moov, pos);
  pos += moov.length;
  let seq = 1;
  for (const { f, src, id } of order) {
    out.set(rewriteMoof(src, f, id, seq++, pos), pos);
    pos += f.moof.size;
    out.set(src.subarray(f.mdat.start, f.mdat.start + f.mdat.size), pos);
    pos += f.mdat.size;
  }
  return out;
}

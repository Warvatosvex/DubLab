// ZIP без сжатия для .dubpack: внутри уже сжатый звук. Пишется и читается кусками, в памяти до 2 МБ.
import * as P from './platform.js';

const STEP = 2 << 20, enc = new TextEncoder(), dec = new TextDecoder();
const T = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
const crc = (c, b) => { for (let i = 0; i < b.length; i++) c = T[(c ^ b[i]) & 255] ^ (c >>> 8); return c; };
const rec = (sig, ...f) => { const n = f.reduce((a, [s]) => a + s, 4), u = new Uint8Array(n), v = new DataView(u.buffer); v.setUint32(0, sig, true); let o = 4; for (const [s, x] of f) { s === 2 ? v.setUint16(o, x, true) : v.setUint32(o, x >>> 0, true); o += s; } return u; };

const MAX = 0xffffffff, u64 = n => { const u = new Uint8Array(8), v = new DataView(u.buffer); v.setUint32(0, n % 2 ** 32, true); v.setUint32(4, Math.floor(n / 2 ** 32), true); return u; };
const join = l => { const u = new Uint8Array(l.reduce((a, x) => a + x.length, 0)); let o = 0; for (const x of l) { u.set(x, o); o += x.length; } return u; };

/** files: [{ name, data: Uint8Array } | { name, path }] */
export async function writeZip(out, files, onProgress) {
  const total = await Promise.all(files.map(f => f.data ? f.data.length : P.size(f.path))), sum = total.reduce((a, b) => a + b, 0) || 1;
  let at = 0, done = 0, first = true, hold = [], held = 0; const dir = [], blobs = [];
  const flush = async () => { if (!held) return; const b = join(hold); hold = []; held = 0; if (P.isNative) await P.append(out, b, first); else blobs.push(b); first = false; };
  const put = async b => { hold.push(b); held += b.length; at += b.length; if (held >= STEP) await flush(); };
  for (const [i, f] of files.entries()) {
    // Размер и контрольная сумма идут после данных: файл читается один раз.
    const name = enc.encode(f.name), big = total[i] >= MAX, start = at; let c = 0xffffffff;
    await put(rec(0x04034b50, [2, 45], [2, 0x808], [2, 0], [2, 0], [2, 0x21], [4, 0], [4, big ? MAX : 0], [4, big ? MAX : 0], [2, name.length], [2, big ? 20 : 0])); await put(name);
    if (big) await put(join([new Uint8Array([1, 0, 16, 0]), u64(0), u64(0)]));
    const step = async b => { c = crc(c, b); done += b.length; onProgress?.(done / sum); };
    if (f.data) { await put(f.data); await step(f.data); }
    else if (P.isNative) for (let o = 0; o < total[i]; o += STEP) { const b = await P.readPart(f.path, o, Math.min(STEP, total[i] - o)); await put(b); await step(b); }
    else { // браузер: в архив кладётся ссылка на файл, в память он не попадает
      await flush(); blobs.push(await P.blobOf(f.path)); at += total[i];
      for (let o = 0; o < total[i]; o += STEP) await step(await P.readPart(f.path, o, Math.min(STEP, total[i] - o)));
    }
    c = (c ^ 0xffffffff) >>> 0;
    await put(big ? join([rec(0x08074b50, [4, c]), u64(total[i]), u64(total[i])]) : rec(0x08074b50, [4, c], [4, total[i]], [4, total[i]]));
    const far = start >= MAX, ex = [...(big ? [u64(total[i]), u64(total[i])] : []), ...(far ? [u64(start)] : [])], n = ex.length * 8;
    dir.push(rec(0x02014b50, [2, 45], [2, 45], [2, 0x808], [2, 0], [2, 0], [2, 0x21], [4, c], [4, big ? MAX : total[i]], [4, big ? MAX : total[i]], [2, name.length], [2, n && n + 4], [2, 0], [2, 0], [2, 0], [4, 0], [4, far ? MAX : start]), name);
    if (n) dir.push(new Uint8Array([1, 0, n, 0]), ...ex);
  }
  const start = at; for (const x of dir) await put(x);
  const len = at - start, far = at >= MAX;
  if (far) { const end = at; await put(join([rec(0x06064b50, [4, 44], [4, 0], [2, 45], [2, 45], [4, 0], [4, 0]), u64(files.length), u64(files.length), u64(len), u64(start), rec(0x07064b50, [4, 0]), u64(end), rec(1).slice(0, 4)])); }
  await put(rec(0x06054b50, [2, 0], [2, 0], [2, files.length], [2, files.length], [4, len], [4, far ? MAX : start], [2, 0])); await flush();
  if (!P.isNative) await P.putBlob(out, new Blob(blobs));
}

/** Список файлов архива: Map имя → { at, size, crc } */
export async function listZip(path) {
  const bad = () => new Error('Это не файл DubLab или он скачался не до конца.');
  const size = await P.size(path), tail = await P.readPart(path, Math.max(0, size - 65557), Math.min(size, 65557)), v = new DataView(tail.buffer, tail.byteOffset, tail.length);
  let e = tail.length - 22; while (e >= 0 && v.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw bad();
  const n = v.getUint16(e + 10, true), len = v.getUint32(e + 12, true), out = new Map(); let from = v.getUint32(e + 16, true);
  const g64 = (w, o) => w.getUint32(o, true) + w.getUint32(o + 4, true) * 2 ** 32;
  if (from === MAX && e >= 76) from = g64(v, e - 76 + 48);
  if (from + len > size) throw bad();
  const d = await P.readPart(path, from, len), w = new DataView(d.buffer, d.byteOffset, d.length);
  for (let i = 0, o = 0; i < n; i++) {
    if (o + 46 > d.length || w.getUint32(o, true) !== 0x02014b50) throw bad();
    const nl = w.getUint16(o + 28, true), name = dec.decode(d.subarray(o + 46, o + 46 + nl)), xl = w.getUint16(o + 30, true); let sz = w.getUint32(o + 24, true), head = w.getUint32(o + 42, true);
    for (let q = o + 46 + nl, end = q + xl; q + 4 <= end;) { const id = w.getUint16(q, true), l = w.getUint16(q + 2, true); let k = q + 4; if (id === 1) { if (sz === MAX) { sz = g64(w, k); k += 16; } if (head === MAX) head = g64(w, k); } q += 4 + l; }
    if (w.getUint16(o + 10, true) !== 0) throw new Error('Архив пересжат. Отправьте исходный файл .dubpack без изменений.');
    const l = await P.readPart(path, head, 30), lv = new DataView(l.buffer, l.byteOffset, 30), at = head + 30 + lv.getUint16(26, true) + lv.getUint16(28, true);
    if (at + sz > size) throw bad();
    out.set(name, { at, size: sz, crc: w.getUint32(o + 16, true) }); o += 46 + nl + xl + w.getUint16(o + 32, true);
  }
  return out;
}
/** Достать файл: в память или, если задан dest, на диск */
export async function unzip(path, f, dest, onProgress) {
  let c = 0xffffffff; const all = dest ? null : new Uint8Array(f.size);
  if (dest) await P.append(dest, new Uint8Array(0), true);
  for (let o = 0; o < f.size; o += STEP) {
    const b = await P.readPart(path, f.at + o, Math.min(STEP, f.size - o)); c = crc(c, b);
    if (dest) await P.append(dest, b); else all.set(b, o); onProgress?.((o + b.length) / f.size);
  }
  if (((c ^ 0xffffffff) >>> 0) !== f.crc) { if (dest) await P.remove(dest); throw new Error('Файл повреждён при пересылке. Попросите друга отправить его ещё раз.'); }
  return all;
}

// ZIP без сжатия для .dubpack: внутри уже сжатый звук. Пишется и читается кусками, в памяти до 2 МБ.
import * as P from './platform.js';

const STEP = 2 << 20, enc = new TextEncoder(), dec = new TextDecoder();
const T = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
const crc = (c, b) => { for (let i = 0; i < b.length; i++) c = T[(c ^ b[i]) & 255] ^ (c >>> 8); return c; };
const rec = (sig, ...f) => { const n = f.reduce((a, [s]) => a + s, 4), u = new Uint8Array(n), v = new DataView(u.buffer); v.setUint32(0, sig, true); let o = 4; for (const [s, x] of f) { s === 2 ? v.setUint16(o, x, true) : v.setUint32(o, x >>> 0, true); o += s; } return u; };
const LIMIT = 0xf0000000;

/** files: [{ name, data: Uint8Array } | { name, path }] */
export async function writeZip(out, files, onProgress) {
  const total = (await Promise.all(files.map(f => f.data ? f.data.length : P.size(f.path)))), sum = total.reduce((a, b) => a + b, 0);
  if (sum > LIMIT) throw new Error('Файл получился бы больше 4 ГБ. Отправьте его без картинки.');
  let at = 0, done = 0, first = true, hold = [], held = 0; const dir = [];
  const flush = async () => { if (!held && !first) return; const b = new Uint8Array(held); let o = 0; for (const x of hold) { b.set(x, o); o += x.length; } hold = []; held = 0; await P.append(out, b, first); first = false; };
  const put = async b => { hold.push(b); held += b.length; at += b.length; if (held >= STEP) await flush(); };
  for (const [i, f] of files.entries()) {
    // Контрольная сумма стоит перед данными, поэтому файл читается дважды.
    let c = 0xffffffff; const each = async fn => { if (f.data) return fn(f.data); for (let o = 0; o < total[i]; o += STEP) await fn(await P.readPart(f.path, o, Math.min(STEP, total[i] - o))); };
    await each(b => { c = crc(c, b); }); c = (c ^ 0xffffffff) >>> 0;
    const name = enc.encode(f.name), common = [[2, 20], [2, 0x800], [2, 0], [2, 0], [2, 0x21], [4, c], [4, total[i]], [4, total[i]], [2, name.length], [2, 0]];
    dir.push(rec(0x02014b50, [2, 20], ...common, [2, 0], [2, 0], [2, 0], [4, 0], [4, at]), name);
    await put(rec(0x04034b50, ...common)); await put(name);
    await each(async b => { await put(b); done += b.length; onProgress?.(done / (sum || 1)); });
  }
  const start = at; for (const x of dir) await put(x);
  await put(rec(0x06054b50, [2, 0], [2, 0], [2, files.length], [2, files.length], [4, at - start], [4, start], [2, 0])); await flush();
}

/** Список файлов архива: Map имя → { at, size, crc } */
export async function listZip(path) {
  const bad = () => new Error('Это не файл DubLab или он скачался не до конца.');
  const size = await P.size(path), tail = await P.readPart(path, Math.max(0, size - 65557), Math.min(size, 65557)), v = new DataView(tail.buffer, tail.byteOffset, tail.length);
  let e = tail.length - 22; while (e >= 0 && v.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw bad();
  const n = v.getUint16(e + 10, true), len = v.getUint32(e + 12, true), from = v.getUint32(e + 16, true), out = new Map();
  if (from + len > size) throw bad();
  const d = await P.readPart(path, from, len), w = new DataView(d.buffer, d.byteOffset, d.length);
  for (let i = 0, o = 0; i < n; i++) {
    if (o + 46 > d.length || w.getUint32(o, true) !== 0x02014b50) throw bad();
    const nl = w.getUint16(o + 28, true), name = dec.decode(d.subarray(o + 46, o + 46 + nl)), sz = w.getUint32(o + 24, true), head = w.getUint32(o + 42, true);
    if (w.getUint16(o + 10, true) !== 0) throw new Error('Архив пересжат. Отправьте исходный файл .dubpack без изменений.');
    const l = await P.readPart(path, head, 30), lv = new DataView(l.buffer, l.byteOffset, 30), at = head + 30 + lv.getUint16(26, true) + lv.getUint16(28, true);
    if (at + sz > size) throw bad();
    out.set(name, { at, size: sz, crc: w.getUint32(o + 16, true) }); o += 46 + nl + w.getUint16(o + 30, true) + w.getUint16(o + 32, true);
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

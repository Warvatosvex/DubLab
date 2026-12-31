// Единая точка доступа к файлам, FFmpeg и разбору речи.
// APK: плагин Dub (DubPlugin.java). Windows: те же вызовы в desktop/main.cjs.
// Обычный браузер: файлы в IndexedDB, экспорт через web.js, распознавания речи нет.
const host = window.dubHost; // мост Electron
const Dub = window.__fakeDub || (host && new Proxy({ addListener: (n, f) => host.on(n, f) }, { get: (t, k) => t[k] || (a => host.call(k, a || {}).then(r => { if (r.error) throw Object.assign(new Error(r.error), { code: r.code }); return r.ok; })) })) ||
  (window.Capacitor?.isNativePlatform?.() ? window.capacitorExports.registerPlugin('Dub') : null);
export const isDesktop = !!host, isWeb = !Dub;

export const isNative = !!Dub;
let root = '';
const listeners = new Map();

export async function init() {
  if (!isNative) { navigator.storage?.persist?.().catch(() => {}); return; }
  root = (await Dub.info()).root;
  Dub.addListener('progress', e => listeners.get(e.id)?.(e.p));
  Dub.addListener('analysis', e => onAnalysis?.(e));
  Dub.addListener('export', e => onExport?.(e));
  Dub.addListener('incoming', () => onIncoming?.());
}

async function withProgress(id, cb, fn) {
  if (cb) listeners.set(id, cb);
  try { return await fn(); } finally { listeners.delete(id); }
}

// ---------- IndexedDB для браузера ----------
let dbp;
const db = () => dbp ??= new Promise((ok, no) => {
  const r = indexedDB.open('dublab', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('f');
  r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
});
async function idb(mode, fn) {
  const d = await db();
  return new Promise((ok, no) => {
    const tx = d.transaction('f', mode), rq = fn(tx.objectStore('f'));
    tx.oncomplete = () => ok(rq?.result); tx.onerror = () => no(tx.error);
  });
}
const blobUrls = new Map();

// ---------- файлы ----------
export const abs = p => `${root}/${p}`;

export async function url(p, bust) {
  if (host) return host.files + encodeURI(p) + (bust ? `?v=${bust}` : '');
  if (isNative) return window.Capacitor.convertFileSrc(abs(p)) + (bust ? `?v=${bust}` : '');
  if (!blobUrls.has(p)) {
    const b = await idb('readonly', s => s.get(p));
    if (!b) return null;
    blobUrls.set(p, URL.createObjectURL(b));
  }
  return blobUrls.get(p);
}

const toB64 = u8 => {
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
};

export async function write(path, data) {
  const u8 = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  if (!isNative) {
    if (blobUrls.has(path)) { URL.revokeObjectURL(blobUrls.get(path)); blobUrls.delete(path); }
    return idb('readwrite', s => s.put(new Blob([u8]), path));
  }
  // Большие файлы идут кусками по 3 МБ, чтобы не забить мост WebView.
  const step = 3 * 1024 * 1024;
  if (u8.length <= step) return Dub.writeFile({ path, data: toB64(u8) });
  // Старый файл заменяется одним действием, когда новый записан целиком.
  const tmp = path + '.new';
  for (let o = 0; o < u8.length; o += step)
    await Dub.writeFile({ path: tmp, data: toB64(u8.subarray(o, o + step)), append: o > 0 });
  await Dub.move({ from: tmp, to: path });
}
/** Браузер: положить готовый Blob, не читая его в память */
export async function putBlob(path, blob) {
  if (blobUrls.has(path)) { URL.revokeObjectURL(blobUrls.get(path)); blobUrls.delete(path); }
  await idb('readwrite', s => s.put(blob, path));
}
export const blobOf = path => idb('readonly', s => s.get(path));
/** Все файлы папки с размерами: [{ path, size }] */
export async function list(prefix) {
  if (isNative) return (await Dub.list({ path: prefix })).files;
  const keys = await idb('readonly', s => s.getAllKeys(IDBKeyRange.bound(prefix, prefix + '\uffff')));
  return Promise.all(keys.map(async path => ({ path, size: await size(path) })));
}

/** Дописать кусок в конец файла; first — начать файл заново */
export async function append(path, u8, first = false) {
  if (isNative) return Dub.writeFile({ path, data: toB64(u8), append: !first });
  const old = first ? null : await idb('readonly', s => s.get(path));
  return putBlob(path, new Blob(old ? [old, u8] : [u8]));
}
export async function size(path) {
  if (isNative) return (await Dub.exists({ path })).size ?? 0;
  return (await idb('readonly', s => s.get(path)))?.size ?? 0;
}
/** Кусок файла: большие файлы целиком в память не читаем */
export async function readPart(path, from, len) {
  if (!isNative) return new Uint8Array(await (await idb('readonly', s => s.get(path))).slice(from, from + len).arrayBuffer());
  const s = atob((await Dub.readFile({ path, from, len })).data), u = new Uint8Array(s.length);
  for (let i = 0; i < u.length; i++) u[i] = s.charCodeAt(i);
  return u;
}

export async function exists(path) {
  if (isNative) return (await Dub.exists({ path })).exists;
  return !!(await idb('readonly', s => s.getKey(path)));
}

export async function read(path) {
  if (!(await exists(path))) return null;
  const r = await fetch(await url(path, Date.now()));
  return r.ok ? r.arrayBuffer() : null;
}

export async function remove(prefix) {
  if (isNative) return Dub.remove({ path: prefix });
  return idb('readwrite', s => s.delete(IDBKeyRange.bound(prefix, prefix + '\uffff')));
}

/** Выбор файла. Возвращает {name, size} или null; содержимое уже лежит в dest. */
export async function pick(dest, { types, accept, onProgress }) {
  if (isNative) {
    const r = await withProgress('pick', onProgress, () => Dub.pickFile({ dest, types }));
    return r.cancelled ? null : r;
  }
  return new Promise(ok => {
    const i = document.createElement('input');
    i.type = 'file'; i.accept = accept || '';
    i.oncancel = () => ok(null);
    i.onchange = async () => {
      const f = i.files[0];
      if (!f) return ok(null);
      if (blobUrls.has(dest)) { URL.revokeObjectURL(blobUrls.get(dest)); blobUrls.delete(dest); }
      await idb('readwrite', s => s.put(f, dest));
      ok({ name: f.name, size: f.size });
    };
    i.click();
  });
}

// ---------- медиа ----------
export async function probe(path) {
  const { json } = await Dub.probe({ path });
  return JSON.parse(json.slice(json.indexOf('{'), json.lastIndexOf('}') + 1));
}
let ffSeq = 0;
export function ffmpeg(args, duration, onProgress) {
  const id = 'ff' + (++ffSeq);
  return withProgress(id, onProgress, () => Dub.ffmpeg({ id, duration, args: ['-y', '-hide_banner', ...args] }));
}
/** Уменьшенная картинка без звука */
export function lightCopy(path, out, w, h, duration, onProgress) { const id = 'lc' + (++ffSeq); return withProgress(id, onProgress, () => Dub.lightCopy({ id, path, out, w, h, bitrate: 180000, duration })); }
export async function move(from, to) {
  if (isNative) return Dub.move({ from, to });
  await putBlob(to, await blobOf(from)); await remove(from);
}
/** Системное окно «Поделиться»: файл или текст */
export const share = o => Dub.share(o);
/** Сохранить готовый файл туда, куда укажет человек. false — передумал. */
export async function saveAs(path, name) {
  if (isNative) return (await Dub.saveAs({ path, name })).saved;
  const a = document.createElement('a'); a.href = URL.createObjectURL(await blobOf(path)); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); return true;
}
export const hasIncoming = async () => !!(await Dub?.incoming?.({ peek: true }).catch(() => null))?.name;
export const showVideos = () => Dub.showVideos();
export const canOpenSettings = isNative;
export const openSettings = () => Dub.openSettings().catch(() => {});
/** Файл .dubpack, который открыли из Telegram или проводника: переложить в dest */
export const incoming = async dest => (await Dub?.incoming?.({ dest }))?.name || null;
export async function freeSpace() {
  if (isNative) return (await Dub.info()).free;
  const e = await navigator.storage?.estimate?.(); return e?.quota ? e.quota - e.usage : null;
}
/** Сырой звук → файл волны; считает Android потоком, в память страницы звук не попадает */
export const peaksOf = (raw, out, rate) => Dub.peaks({ raw, out, rate });
/** Убрать остатки. Возвращает { lost: [id] } — папки с целым проектом, которых нет в списке */
export const tidy = async keep => { try { return await Dub?.tidy({ keep }); } catch { return null; } };
export async function keepAwake(on) { try { await Dub?.keepAwake({ on }); } catch { /* не критично */ } }

// ---------- разбор и экспорт в фоне ----------
let onAnalysis = null, onExport = null, onIncoming = null;
export const listenIncoming = f => { onIncoming = f; };
export const listenAnalysis = f => { onAnalysis = f; };
export const listenExport = f => { onExport = f; };
export const analyze = (id, title, folder, video, duration, lang) => Dub.analyze({ id, title, dir: folder, video, duration, lang });
export const analyzeCancel = async id => { await Dub?.workCancel({ kind: 'analysis', id }); };
export const exportStart = o => Dub.exportStart({ ...o, steps: JSON.stringify(o.steps) });
export const exportCancel = async id => { await Dub?.workCancel({ kind: 'export', id }); };
export const exportPercent = async id => (await Dub?.workPercent({ kind: 'export', id }))?.percent ?? -1;

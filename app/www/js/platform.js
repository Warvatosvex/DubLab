// Единая точка доступа к файлам, FFmpeg и сети.
// В APK работает через плагин Dub (DubPlugin.java), в обычном браузере —
// через IndexedDB: там удобно править интерфейс, но экспорта нет.
const Dub = window.__fakeDub ||
  (window.Capacitor?.isNativePlatform?.() ? window.capacitorExports.registerPlugin('Dub') : null);

export const isNative = !!Dub;
let root = '';
const listeners = new Map();

export async function init() {
  if (!isNative) return;
  root = (await Dub.info()).root;
  Dub.addListener('progress', e => listeners.get(e.id)?.(e.p));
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
  for (let o = 0; o < u8.length; o += step)
    await Dub.writeFile({ path, data: toB64(u8.subarray(o, o + step)), append: o > 0 });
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
export const ffmpegCancel = () => Dub?.ffmpegCancel();
export const saveToGallery = (path, name) => Dub.saveToGallery({ path, name });
export async function keepAwake(on) { try { await Dub?.keepAwake({ on }); } catch { /* не критично */ } }

// ---------- сеть ----------
export async function http(method, u, { token = '', json } = {}) {
  let status, body;
  if (isNative) {
    ({ status, body } = await Dub.http({ method, url: u, token, ...(json !== undefined && { body: JSON.stringify(json) }) }));
  } else {
    const r = await fetch(u, {
      method, headers: { 'X-Token': token, ...(json !== undefined && { 'Content-Type': 'application/json' }) },
      body: json !== undefined ? JSON.stringify(json) : undefined,
    });
    status = r.status; body = await r.text();
  }
  let data; try { data = JSON.parse(body); } catch { data = null; }
  if (status >= 400) {
    const e = new Error(status === 401 ? 'Код доступа не подошёл. Он написан в окне сервера.' : data?.detail || `Сервер ответил ${status}`);
    e.status = status; throw e;
  }
  return data;
}

export async function upload(path, u, token, onProgress) {
  if (isNative) {
    const r = await withProgress('upload', onProgress, () => Dub.upload({ path, url: u, token, id: 'upload' }));
    if (r.status >= 400) throw new Error(`Сервер не принял видео (${r.status})`);
    return;
  }
  const b = await idb('readonly', s => s.get(path));
  const r = await fetch(u, { method: 'PUT', headers: { 'X-Token': token }, body: b });
  if (!r.ok) throw new Error(`Сервер не принял видео (${r.status})`);
}

export async function download(u, path, token, onProgress) {
  if (isNative) return withProgress('download', onProgress, () => Dub.download({ url: u, path, token, id: 'download' }));
  const r = await fetch(u, { headers: { 'X-Token': token } });
  if (!r.ok) throw new Error(`Сервер ответил ${r.status}`);
  await write(path, new Uint8Array(await r.arrayBuffer()));
}

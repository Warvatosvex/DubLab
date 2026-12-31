// Мелкие общие функции без зависимостей.
export const $ = (s, r = document) => r.querySelector(s);

export function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k in el && k !== 'list' && k !== 'role') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) el.append(c);
  return el;
}

export const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

export function fmt(t, frac = false) {
  t = Math.max(0, t);
  const hh = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, s = String(Math.floor(t % 60)).padStart(2, '0');
  return (hh ? `${hh}:${String(m).padStart(2, '0')}` : m) + ':' + s + (frac ? '.' + Math.floor((t * 10) % 10) : '');
}

/** Ошибка диска понятными словами */
export const diskText = e => /ENOSPC|No space|Quota/i.test(`${e?.name} ${e?.message}`) ? 'на устройстве закончилось место' : e?.message || String(e);

export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

export function debounce(fn, ms) {
  let id = 0;
  const f = (...a) => { clearTimeout(id); id = setTimeout(() => { id = 0; fn(...a); }, ms); };
  f.flush = () => { if (id) { clearTimeout(id); id = 0; return fn(); } };
  return f;
}

/** Склонение: plural(3, 'реплика', 'реплики', 'реплик') */
export function plural(n, one, few, many) {
  const a = n % 100, b = n % 10;
  return `${n} ${a > 10 && a < 20 ? many : b === 1 ? one : b >= 2 && b <= 4 ? few : many}`;
}

export const PALETTE = ['#4fb8ff', '#ffc24b', '#ff7a9c', '#6fdc8c', '#b79bff', '#ff9150', '#3fd9d0', '#e7e36a', '#f08be0'];

/** WAV 16 бит из Float32-каналов */
export function encodeWav(channels, rate) {
  const n = channels[0].length, c = channels.length;
  const buf = new ArrayBuffer(44 + n * c * 2), d = new DataView(buf);
  const str = (o, s) => [...s].forEach((ch, i) => d.setUint8(o + i, ch.charCodeAt(0)));
  str(0, 'RIFF'); d.setUint32(4, 36 + n * c * 2, true); str(8, 'WAVEfmt ');
  d.setUint32(16, 16, true); d.setUint16(20, 1, true); d.setUint16(22, c, true);
  d.setUint32(24, rate, true); d.setUint32(28, rate * c * 2, true);
  d.setUint16(32, c * 2, true); d.setUint16(34, 16, true);
  str(36, 'data'); d.setUint32(40, n * c * 2, true);
  const out = new Int16Array(buf, 44);
  for (let ch = 0; ch < c; ch++) {
    const x = channels[ch];
    for (let i = 0; i < n; i++) out[i * c + ch] = Math.max(-1, Math.min(1, x[i])) * 32767;
  }
  return new Uint8Array(buf);
}

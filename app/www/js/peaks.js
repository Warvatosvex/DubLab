// Огибающая звука и её уменьшенные копии («пирамида»).
// 100 значений в секунду = 720 КБ на двухчасовой фильм. Для мелкого масштаба берём
// уровень, где на столбик приходится 1–4 значения, поэтому цена кадра
// не зависит от длины видео.
export const RATE = 100;

/** pcm: Int16Array или Float32Array, моно → Uint8Array огибающей */
export function computePeaks(pcm, sampleRate) {
  const k = pcm instanceof Int16Array ? 1 / 32768 : 1;
  const n = Math.ceil(pcm.length / sampleRate * RATE), out = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.floor(i * sampleRate / RATE), b = Math.min(pcm.length, Math.floor((i + 1) * sampleRate / RATE));
    let m = 0;
    for (let j = a; j < b; j++) { const v = pcm[j] < 0 ? -pcm[j] : pcm[j]; if (v > m) m = v; }
    out[i] = Math.min(255, m * k * 255);
  }
  return out;
}

export class Peaks {
  constructor(base) {
    this.levels = [base];
    for (let p = base; p.length > 512;) {
      const q = new Uint8Array(Math.ceil(p.length / 4));
      for (let i = 0; i < p.length; i++) if (p[i] > q[i >> 2]) q[i >> 2] = p[i];
      this.levels.push(p = q);
    }
    // Тихие дорожки подтягиваем по 99,5-му процентилю, чтобы одиночный хлопок не сплющил волну.
    const hist = new Uint32Array(256);
    for (const v of base) hist[v]++;
    let left = base.length * 0.005, top = 255;
    while (top > 24 && (left -= hist[top]) > 0) top--;
    this.scale = 1 / Math.max(24, top);
  }
  get duration() { return this.levels[0].length / RATE; }

  /** Громкость 0..1 на отрезке [a, b) секунд */
  max(a, b) {
    let l = 0, span = (b - a) * RATE;
    while (span > 4 && l < this.levels.length - 1) { l++; span /= 4; }
    const p = this.levels[l], r = RATE / 4 ** l;
    const i0 = Math.max(0, Math.floor(a * r)), i1 = Math.min(p.length, Math.max(i0 + 1, Math.ceil(b * r)));
    let m = 0;
    for (let i = i0; i < i1; i++) if (p[i] > m) m = p[i];
    return Math.min(1, m * this.scale);
  }
}

/** Разметка по паузам: запасной путь, если распознавание не сработало. Только таймкоды. */
export function splitByPauses(base) {
  const n = base.length, w = 8, env = new Float32Array(n);
  let sum = 0;
  for (let i = 0; i < n; i++) { sum += base[i]; if (i >= w) sum -= base[i - w]; env[Math.max(0, i - (w >> 1))] = sum / w; }
  const s = Float32Array.from(env).sort();
  const lo = s[Math.floor(n * 0.15)], hi = s[Math.floor(n * 0.95)];
  const on = lo + (hi - lo) * 0.18, off = lo + (hi - lo) * 0.10;
  if (hi - lo < 4) return [];
  const raw = []; let start = -1, quiet = 0;
  for (let i = 0; i < n; i++) {
    if (start < 0) { if (env[i] > on) { start = i; quiet = 0; } }
    else if (env[i] < off) { if (++quiet > 35) { raw.push([start, i - quiet]); start = -1; } }
    else quiet = 0;
  }
  if (start >= 0) raw.push([start, n]);
  const out = [];
  for (let [a, b] of raw) {
    if (b - a < 30) continue;
    // Слишком длинные куски режем в самом тихом месте между 5-й и 10-й секундой.
    while (b - a > 1000) {
      let cut = a + 500;
      for (let i = a + 500; i < a + 1000; i++) if (env[i] < env[cut]) cut = i;
      out.push([a, cut]); a = cut;
    }
    out.push([a, b]);
  }
  return out.map(([a, b]) => ({ t0: Math.max(0, a / RATE - 0.08), t1: Math.min(n / RATE, b / RATE + 0.1) }));
}

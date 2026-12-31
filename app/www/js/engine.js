// Воспроизведение. Часы — элемент <video>; остальное подстраивается под него.
import { clips, muteIntervals, bgGain } from './model.js';
import * as P from './platform.js';

const AHEAD = 0.35, KEEP = 48;

export class Engine {
  constructor(video) {
    this.v = video;
    this.bg = new Audio(); this.voc = new Audio();
    this.bg.preload = this.voc.preload = 'auto';
    this.mode = 'orig';
    this.live = new Map(); this.cache = new Map(); this.loading = new Set();
    this.want = null; this.asked = null; this.stopAt = null; this.onstop = null; this.silent = false;
    this.lastSync = 0;
    video.addEventListener('seeked', () => {
      if (this.want != null && this.want !== this.asked) { this.asked = this.want; video.currentTime = this.want; }
      else { this.want = null; this.sync(true); }
    });
  }
  get ctx() { return this._ctx ??= new AudioContext(); }
  get t() { return this.want ?? this.v.currentTime; }
  get playing() { return !this.v.paused; }

  async open(p, { video, bg, vocals }) {
    this.p = p; this.stems = !!(p.stems && bg && vocals);
    if (this.v.src !== video) this.v.src = video;
    if (this.stems) { this.bg.src = bg; this.voc.src = vocals; }
    this.refresh();
  }
  /** Вызывать после любой правки реплик, дублей и громкости. */
  refresh() { this.clips = clips(this.p); this.mutes = muteIntervals(this.p); this.stopLive(); }

  setMode(m) { this.mode = m; this.stopLive(); this.sync(true); this.levels(); }

  seek(t) {
    this.want = Math.max(0, Math.min(this.p.duration, t));
    this.stopLive();
    if (!this.v.seeking) { this.asked = this.want; this.v.currentTime = this.want; }
  }
  async play(stopAt = null, onstop = null) {
    this.stopAt = stopAt; this.onstop = onstop;
    if (this.ctx.state === 'suspended') await this.ctx.resume();
    this.levels();
    if (this.mode === 'dub') this.preload(this.t);
    try { await this.v.play(); } catch (e) { if (e.name !== 'AbortError') throw e; }
    this.sync(true);
  }
  pause() {
    this.v.pause(); this.bg.pause(); this.voc.pause(); this.stopLive();
    this.stopAt = null; const f = this.onstop; this.onstop = null; f?.();
  }
  stopLive() { for (const s of this.live.values()) { try { s.stop(); } catch { /* уже остановлен */ } } this.live.clear(); }

  isMuted(t) {
    const m = this.mutes; let a = 0, b = m.length - 1;
    while (a <= b) { const k = (a + b) >> 1; if (t < m[k][0]) b = k - 1; else if (t > m[k][1]) a = k + 1; else return true; }
    return false;
  }
  /** Громкость оригинала в текущей точке */
  levels() {
    if (!this.p) return;
    if (this.silent) { this.v.muted = true; this.bg.volume = this.voc.volume = 0; return; }
    const dub = this.mode === 'dub', split = dub && this.stems, cut = dub && (this.isMuted(this.t) || this.isMuted(this.t + 0.09)); // чуть заранее: плеер отстаёт от команды
    this.v.muted = split;
    this.v.volume = cut && !split ? this.p.mix.duck : 1;
    this.bg.volume = Math.min(1, bgGain(this.p) * (cut ? this.p.mix.under ?? 1 : 1)); this.voc.volume = cut ? 0 : 1;
  }
  sync(force) {
    const run = this.playing && !this.silent && this.mode === 'dub' && this.stems && !this.v.seeking;
    for (const a of [this.bg, this.voc]) {
      if (!run) { if (!a.paused) a.pause(); continue; }
      const d = a.currentTime - this.v.currentTime;
      if (Math.abs(d) > (force ? 0.03 : 0.09) && !a.seeking) a.currentTime = this.v.currentTime;
      if (a.paused) a.play().catch(() => {});
    }
  }
  async load(path) {
    if (this.cache.has(path) || this.loading.has(path)) return;
    this.loading.add(path);
    try {
      const b = await P.read(path);
      if (b) {
        this.cache.set(path, await this.ctx.decodeAudioData(b));
        if (this.cache.size > KEEP) this.cache.delete(this.cache.keys().next().value);
      }
    } finally { this.loading.delete(path); }
  }
  preload(t) { for (const c of this.clips) if (c.start < t + 12 && c.start + c.dur > t) this.load(c.path); }
  forget(path) { this.cache.delete(path); }

  /** Раз в кадр */
  tick(now) {
    if (!this.p || !this.playing) return;
    const t = this.v.currentTime;
    if ((this.stopAt != null && t >= this.stopAt) || this.v.ended) return this.pause();
    if (this.v.seeking || this.v.readyState < 3) { if (this.live.size) this.stopLive(); return; }
    this.levels();
    if (this.mode !== 'dub' || this.silent) return;
    if (now - this.lastSync > 400) { this.lastSync = now; this.sync(false); this.preload(t); }
    for (const c of this.clips) {
      if (c.start > t + AHEAD || c.start + c.dur <= t || this.live.has(c.id)) continue;
      const buf = this.cache.get(c.path);
      if (!buf) { this.load(c.path); continue; }
      const src = this.ctx.createBufferSource(), g = this.ctx.createGain();
      src.buffer = buf; g.gain.value = c.gain;
      src.connect(g).connect(this.ctx.destination);
      const off = Math.max(0, t - c.start);
      if (off >= buf.duration) continue;
      src.start(this.ctx.currentTime + Math.max(0, c.start - t), off);
      this.live.set(c.id, src);
    }
  }
}

// Волны на Canvas. Рисуется только видимое окно; курсор стоит на месте,
// лента едет под ним: провёл пальцем — перемотал.
import { clamp, fmt } from './util.js';
import { charOf, isDubbed, takeStart, bgGain, NONAME, GREY, lowerBound, segsAt } from './model.js';

const STEP = 3;                       // шаг огибающей, px
const MIN = 0.12, MAX = 420;          // пикселей на секунду
// Те же отступы стоят у подписей слева (#lanes в index.html)
const LANES = { speech: [36, 44], dub: [86, 44], bg: [136, 32], sfx: [174, 32] };
const NAME_Y = 17;                    // полоска имён над речью
export const HEIGHT = 208;

export class Timeline {
  constructor(canvas, map, cb) {
    this.c = canvas; this.g = canvas.getContext('2d');
    this.m = map; this.mg = map.getContext('2d');
    this.cb = cb; this.pps = 46; this.dirty = true; this.vel = 0;
    this.pts = new Map(); this.takePeaks = new Map();
    this.sel = null; this.selSfx = null; this.filter = null;
    new ResizeObserver(() => this.resize()).observe(canvas);
    this.bind();
  }
  open(p, engine, { speech, bg }) {
    this.p = p; this.e = engine; this.speech = speech; this.bg = bg; this.takePeaks.clear(); if (this.last !== p.id) { this.last = p.id; this.pps = 46; } this.resize(); this.changed();
  }
  changed() { this.dirty = true; this.mapDirty = true; }
  resize() {
    const d = Math.min(2, devicePixelRatio || 1);
    this.w = this.c.clientWidth; this.mw = this.m.clientWidth; this.mh = this.m.clientHeight;
    if (!this.w) return;
    this.ax = Math.round(this.w * 0.32); // курсор ближе к левому краю: важнее то, что впереди
    this.c.width = this.w * d; this.c.height = HEIGHT * d; this.g.setTransform(d, 0, 0, d, 0, 0);
    this.m.width = this.mw * d; this.m.height = this.mh * d; this.mg.setTransform(d, 0, 0, d, 0, 0);
    this.changed();
  }
  x(t) { return (t - this.e.t) * this.pps + this.ax; }
  time(x) { return this.e.t + (x - this.ax) / this.pps; }

  /** Первая реплика, которая может быть видна с момента t */
  first(t) { return lowerBound(this.p.segs, t - 30); }

  // ---------- рисование ----------
  frame(now) {
    if (!this.p || !this.w) return;
    if (this.vel) {
      const dt = Math.min(50, now - (this.lastNow || now)) / 1000;
      this.e.seek(this.e.t - this.vel * dt / this.pps);
      this.vel *= Math.exp(-4.5 * dt);
      if (Math.abs(this.vel) < 12) this.vel = 0;
      this.dirty = true;
    }
    this.lastNow = now;
    if (!this.dirty && !this.e.playing && this.lastT === this.e.t) return;
    this.lastT = this.e.t; this.dirty = false;
    this.draw(); this.drawMap();
  }

  /** Гладкая волна: контур по сглаженной огибающей, симметричный относительно середины дорожки */
  wave(peaks, t0, dur, lane, off = 0) {
    const [y, hh] = lane, mid = y + hh / 2, dt = STEP / this.pps, g = this.g, half = hh / 2 - 5;
    const k0 = Math.floor(Math.max(t0, this.time(-6)) / dt), k1 = Math.ceil(Math.min(t0 + dur, this.time(this.w + 6)) / dt);
    if (k1 - k0 < 1) return false;
    const v = []; for (let k = k0 - 1; k <= k1 + 1; k++) { const t = k * dt - off; v.push(t < -dt || t > dur + dt ? 0 : peaks.max(Math.max(0, t), Math.max(0, t) + dt)); }
    const a = i => Math.max(0.8, (v[i - 1] + 2 * v[i] + v[i + 1]) / 4 * half);
    const n = k1 - k0 + 1, x = i => this.x((k0 + i) * dt);
    g.beginPath(); g.moveTo(x(0), mid);
    for (let i = 0; i < n - 1; i++) g.quadraticCurveTo(x(i), mid - a(i + 1), (x(i) + x(i + 1)) / 2, mid - (a(i + 1) + a(i + 2)) / 2);
    g.lineTo(x(n - 1), mid);
    for (let i = n - 1; i > 0; i--) g.quadraticCurveTo(x(i), mid + a(i + 1), (x(i) + x(i - 1)) / 2, mid + (a(i + 1) + a(i)) / 2);
    g.closePath(); return true;
  }

  draw() {
    const g = this.g, w = this.w, ta = this.time(0), tb = this.time(w), p = this.p;
    g.clearRect(0, 0, w, HEIGHT);
    const xa = Math.max(-10, this.x(0)), xb = Math.min(w + 10, this.x(p.duration));
    for (const k in LANES) { const [y, hh] = LANES[k]; g.fillStyle = '#1d2027'; this.rect(xa, y, xb - xa, hh, 8); g.fill(); }
    this.ruler(ta, tb);

    const vis = [];
    for (let i = this.first(ta); i < p.segs.length && p.segs[i].t0 < tb; i++) if (p.segs[i].t1 > ta || isDubbed(p.segs[i])) vis.push(p.segs[i]);
    const cs = new Map(p.characters.map(c => [c.id, c])), none = { name: NONAME, color: GREY }, charOf = (_, s) => cs.get(s.ch) || none;
    const fine = this.pps > 4; // издалека реплики уже пикселя: без скруглений и пустых мест
    const faded = s => this.filter && this.filter !== s.ch;

    // Оригинал: подложки реплик, затем волна в цвет говорящего
    const [sy, sh] = LANES.speech;
    if (fine) for (const s of vis) {
      const on = s.id === this.sel, ww = Math.max(2, (s.t1 - s.t0) * this.pps - 1);
      g.fillStyle = charOf(p, s).color; g.globalAlpha = (faded(s) ? 0.05 : 0.13) + (on ? 0.14 : 0);
      this.rect(this.x(s.t0), sy, ww, sh, 8); g.fill();
      if (on) { g.globalAlpha = 1; g.strokeStyle = g.fillStyle; g.lineWidth = 1.5; g.stroke(); }
    }
    g.globalAlpha = 1;
    if (this.speech && this.wave(this.speech, 0, p.duration, LANES.speech)) {
      g.save(); g.clip(); g.fillStyle = '#4b5260'; g.fillRect(0, sy, w, sh);
      for (const s of vis) if (!faded(s)) { g.fillStyle = charOf(p, s).color; g.fillRect(this.x(s.t0), sy, (s.t1 - s.t0) * this.pps, sh); }
      g.restore();
    }
    // Имена: только настоящие, безымянный голос узнаётся по серому цвету
    g.font = '650 11.5px Onest, sans-serif'; g.textBaseline = 'top';
    let edge = -99;
    if (fine) for (const s of vis) {
      const ch = charOf(p, s); if (ch.name === NONAME) continue;
      const x0 = Math.max(this.x(s.t0), 0), room = this.x(s.t1) - x0, tw = g.measureText(ch.name).width;
      if (tw > room || x0 < edge) continue; // обрезанных имён не бывает: не влезло — не пишем
      g.fillStyle = ch.color; g.fillText(ch.name, x0 + 2, NAME_Y + 3); edge = x0 + tw + 8;
    }

    // Озвучка
    const [dy, dh] = LANES.dub;
    for (const s of vis) {
      if (!s.dub) continue;
      const c = charOf(p, s).color;
      if (!s.take) { if (fine && !faded(s)) { g.fillStyle = c; g.globalAlpha = 0.07; this.rect(this.x(s.t0), dy, Math.max(3, (s.t1 - s.t0) * this.pps - 1), dh, 8); g.fill(); g.globalAlpha = 1; } continue; }
      const a = takeStart(s), x0 = this.x(a), ww = Math.max(3, s.take.dur * this.pps);
      if (x0 > w || x0 + ww < 0) continue;
      g.fillStyle = c; g.globalAlpha = 0.2; this.rect(x0, dy, ww, dh, 8); g.fill(); g.globalAlpha = 1;
      if (s.id === this.sel) { g.strokeStyle = c; g.lineWidth = 1.5; g.stroke(); }
      const pk = fine && this.cb.takePeaks(s);
      if (pk && this.wave(pk, a, s.take.dur, LANES.dub, a)) { g.fillStyle = c; g.fill(); }
    }

    if (this.bg && this.wave(this.bg, 0, p.duration, LANES.bg)) { g.fillStyle = bgGain(p) ? '#8f9bb0' : '#3b414d'; g.fill(); }

    // Свои эффекты
    const [fy, fh] = LANES.sfx; g.font = '600 12px Onest, sans-serif';
    for (const f of p.sfx) {
      const x0 = this.x(f.t), ww = Math.max(8, f.dur * this.pps);
      if (x0 > w || x0 + ww < 0) continue;
      g.fillStyle = f.id === this.selSfx ? '#fff' : '#c9d1de'; this.rect(x0, fy, ww, fh, 8); g.fill();
      if (g.measureText(f.name).width + 14 < ww) { g.fillStyle = '#16181d'; g.fillText(f.name, Math.max(x0, 0) + 8, fy + fh / 2 - 6); }
    }

    // Ручки выбранной реплики
    const s = this.sel && vis.find(q => q.id === this.sel);
    if (s) {
      g.fillStyle = '#fff';
      for (const t of [s.t0, s.t1]) { this.rect(this.x(t) - 2.5, sy + sh / 2 - 12, 5, 24, 2.5); g.fill(); }
    }
    g.fillStyle = '#fff'; this.rect(this.ax - 1, 14, 2, HEIGHT - 14, 1); g.fill();
    g.beginPath(); g.arc(this.ax, 14, 4, 0, 7); g.fill();
  }

  ruler(ta, tb) {
    const g = this.g, steps = [0.5, 1, 2, 5, 10, 30, 60, 120, 300, 600, 1200], st = steps.find(s => s * this.pps > 58) || 1800;
    g.font = '500 10px Onest, sans-serif'; g.textBaseline = 'top'; g.fillStyle = '#8a92a1';
    for (let t = Math.max(0, Math.ceil(ta / st) * st); t <= Math.min(tb, this.p.duration); t += st) {
      const x = this.x(t); g.fillRect(x, 14, 1, 5); g.fillText(fmt(t, st < 1), x + 4, 3);
    }
  }
  rect(x, y, w, h, r) { this.g.beginPath(); this.g.roundRect(x, y, Math.max(0, w), h, Math.max(0, Math.min(r, w / 2))); }

  /** Полоса всей серии: слой с репликами кэшируется, каждый кадр рисуется только курсор. */
  drawMap() {
    const g = this.mg, w = this.mw, hh = this.mh, D = this.p.duration || 1;
    if (!w) return;
    if (this.mapDirty) {
      this.mapDirty = false;
      const o = this.cacheMap = document.createElement('canvas'); o.width = this.m.width; o.height = this.m.height;
      const q = o.getContext('2d'); q.scale(o.width / w, o.height / hh);
      q.fillStyle = '#1b1e24'; q.fillRect(0, 0, w, hh);
      for (const s of this.p.segs) {
        q.globalAlpha = this.filter && this.filter !== s.ch ? 0.15 : 0.75;
        q.fillStyle = charOf(this.p, s).color; q.fillRect(s.t0 / D * w, 3, Math.max(1, (s.t1 - s.t0) / D * w), hh - 10);
        if (isDubbed(s)) { q.globalAlpha = 1; q.fillStyle = '#fff'; q.fillRect(s.t0 / D * w, hh - 5, Math.max(1.5, (s.t1 - s.t0) / D * w), 3); }
      }
    }
    g.clearRect(0, 0, w, hh); g.drawImage(this.cacheMap, 0, 0, w, hh);
    const a = clamp(this.time(0) / D, 0, 1) * w, b = clamp(this.time(this.w) / D, 0, 1) * w;
    g.fillStyle = 'rgba(255,255,255,.13)'; g.fillRect(a, 0, Math.max(3, b - a), hh);
    g.fillStyle = '#fff'; g.fillRect(this.e.t / D * w - 1, 0, 2, hh);
  }

  zoom(k) {
    // Лента привязана к курсору, поэтому масштаб меняется вокруг него.
    this.pps = clamp(this.pps * k, Math.max(MIN, this.w / (this.p.duration || 1) * 0.9), MAX); this.dirty = true;
  }

  // ---------- жесты ----------
  bind() {
    const c = this.c;
    c.addEventListener('pointerdown', e => {
      if (!this.p) return;
      c.setPointerCapture(e.pointerId);
      this.pts.set(e.pointerId, { x: e.offsetX, y: e.offsetY }); this.vel = 0;
      if (this.pts.size === 1) {
        this.start = { x: e.offsetX, y: e.offsetY, t: this.e.t, moved: false, hit: this.hit(e.offsetX, e.offsetY) };
        this.trail = [{ x: e.offsetX, at: e.timeStamp }];
      } else { this.start = null; this.pinch = this.span(); }
    });
    c.addEventListener('pointermove', e => {
      if (!this.pts.has(e.pointerId)) return;
      this.pts.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
      if (this.pts.size >= 2) { const d = this.span(); this.zoom(d / this.pinch); this.pinch = d; return; }
      const s = this.start; if (!s) return;
      const dx = e.offsetX - s.x;
      if (!s.moved && Math.abs(dx) < 6) return;
      if (!s.moved) { s.moved = true; if (this.e.playing) this.e.pause(); s.t = this.e.t; }
      if (s.hit?.drag) { s.hit.drag(dx / this.pps); this.changed(); return; }
      this.e.seek(s.t - dx / this.pps); this.dirty = true;
      this.trail.push({ x: e.offsetX, at: e.timeStamp }); if (this.trail.length > 6) this.trail.shift();
    });
    const up = e => {
      if (!this.pts.delete(e.pointerId)) return;
      const s = this.start; if (!s || this.pts.size) return;
      this.start = null;
      if (e.type === 'pointercancel') return;
      if (!s.moved) return this.cb.tap(s.hit, clamp(this.time(e.offsetX), 0, this.p.duration));
      if (s.hit?.drag) return this.cb.edited(s.hit);
      const a = this.trail[0], b = this.trail[this.trail.length - 1];
      if (e.timeStamp - b.at < 60 && b.at > a.at) this.vel = clamp((b.x - a.x) / (b.at - a.at) * 1000, -6000, 6000);
      if (Math.abs(this.vel) < 120) this.vel = 0;
    };
    c.addEventListener('pointerup', up); c.addEventListener('pointercancel', up);
    c.addEventListener('wheel', e => { e.preventDefault(); if (e.ctrlKey) this.zoom(Math.exp(-e.deltaY / 200)); else this.e.seek(this.e.t + (e.deltaX || e.deltaY) / this.pps); this.dirty = true; }, { passive: false });
    const go = e => { if (this.p && (e.buttons || e.type === 'pointerdown')) { this.vel = 0; this.e.seek(clamp(e.offsetX / this.mw, 0, 1) * this.p.duration); this.dirty = true; } };
    this.m.addEventListener('pointerdown', e => { this.m.setPointerCapture(e.pointerId); go(e); }); this.m.addEventListener('pointermove', go);
  }
  span() { const [a, b] = [...this.pts.values()]; return Math.max(20, Math.hypot(a.x - b.x, a.y - b.y)); }

  /** Что под пальцем. drag есть только у выбранного элемента — случайно ничего не сдвинуть. */
  hit(x, y) {
    const t = this.time(x), inLane = ([a, b]) => y >= a - 2 && y < a + b + 4, p = this.p;
    const sel = this.sel && p.segs.find(s => s.id === this.sel);
    if (y >= NAME_Y - 4 && y < LANES.speech[0]) {
      const s = segsAt(p, t)[0];
      if (s) return { kind: 'name', seg: s };
    }
    if (y >= NAME_Y - 2 && y < LANES.speech[0] + LANES.speech[1] + 3) {
      if (sel) {
        const d0 = Math.abs(x - this.x(sel.t0)), d1 = Math.abs(x - this.x(sel.t1)), a = sel.t0, b = sel.t1, off = sel.take?.offset;
        if (Math.min(d0, d1) < 16 && !this.cb.locked?.('edge', sel)) return d0 < d1
          ? { kind: 'edge', seg: sel, drag: d => { sel.t0 = clamp(a + d, 0, b - 0.2); if (sel.take) sel.take.offset = off + a - sel.t0; } }
          : { kind: 'edge', seg: sel, drag: d => { sel.t1 = clamp(b + d, a + 0.2, p.duration); } };
      }
      const s = segsAt(p, t)[0];
      return s && { kind: 'seg', seg: s };
    }
    if (inLane(LANES.dub)) {
      const s = p.segs.find(q => q.dub && (q.take ? t >= takeStart(q) && t <= takeStart(q) + q.take.dur : t >= q.t0 && t <= q.t1));
      if (!s) return null;
      if (s.id === this.sel && s.take && !this.cb.locked?.('take', s.take)) { const o = s.take.offset; return { kind: 'take', seg: s, drag: d => { s.take.offset = clamp(o + d, -s.t0, p.duration); } }; }
      return { kind: 'seg', seg: s };
    }
    if (inLane(LANES.sfx)) {
      const f = p.sfx.find(q => t >= q.t && t <= q.t + Math.max(q.dur, 24 / this.pps));
      if (!f) return null;
      const o = f.t;
      return { kind: 'sfx', sfx: f, ...(f.id === this.selSfx && !this.cb.locked?.('take', f) && { drag: d => { f.t = clamp(o + d, 0, p.duration); } }) };
    }
    return null;
  }
}

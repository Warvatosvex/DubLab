// Волны на Canvas. Рисуется только видимое окно; курсор всегда по центру,
// лента едет под ним: провёл пальцем — перемотал.
import { clamp, fmt } from './util.js';
import { charOf, isDubbed, takeStart } from './model.js';

const STEP = 3;                       // столбик 2 px + зазор
const MIN = 0.12, MAX = 420;          // пикселей на секунду
const LANES = { speech: [38, 54], dub: [97, 44], bg: [146, 28], sfx: [178, 24] };
const NAME_Y = 21;                    // полоска имён над речью
export const HEIGHT = 206;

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
    this.p = p; this.e = engine; this.speech = speech; this.bg = bg; this.takePeaks.clear(); this.resize(); this.changed();
  }
  changed() { this.dirty = true; this.mapDirty = true; }
  resize() {
    const d = Math.min(2, devicePixelRatio || 1);
    this.w = this.c.clientWidth; this.mw = this.m.clientWidth; this.mh = this.m.clientHeight;
    if (!this.w) return;
    this.c.width = this.w * d; this.c.height = HEIGHT * d; this.g.setTransform(d, 0, 0, d, 0, 0);
    this.m.width = this.mw * d; this.m.height = this.mh * d; this.mg.setTransform(d, 0, 0, d, 0, 0);
    this.changed();
  }
  x(t) { return (t - this.e.t) * this.pps + this.w / 2; }
  time(x) { return this.e.t + (x - this.w / 2) / this.pps; }

  /** Первая реплика, которая может быть видна с момента t (список отсортирован по t0) */
  first(t) {
    const s = this.p.segs; let a = 0, b = s.length;
    while (a < b) { const m = (a + b) >> 1; if (s[m].t0 < t - 30) a = m + 1; else b = m; }
    return a;
  }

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

  bars(peaks, t0, dur, lane, color, amp = 1, off = 0) {
    const [y, hh] = lane, mid = y + hh / 2, dt = STEP / this.pps, g = this.g;
    const k0 = Math.floor(Math.max(t0, this.time(0)) / dt), k1 = Math.ceil(Math.min(t0 + dur, this.time(this.w)) / dt);
    let last = null;
    for (let k = k0; k < k1; k++) {
      const t = k * dt, v = peaks.max(t - off, t - off + dt), bh = Math.max(1.5, v * amp * (hh - 8));
      const c = typeof color === 'function' ? color(t) : color;
      if (c !== last) g.fillStyle = last = c;
      g.fillRect(this.x(t), mid - bh / 2, 2, bh);
    }
  }

  draw() {
    const g = this.g, w = this.w, ta = this.time(0), tb = this.time(w), p = this.p;
    g.clearRect(0, 0, w, HEIGHT);
    for (const k in LANES) { const [y, hh] = LANES[k]; g.fillStyle = '#1b1e24'; g.fillRect(Math.max(0, this.x(0)), y, Math.min(w, this.x(p.duration)) - Math.max(0, this.x(0)), hh); }
    this.ruler(ta, tb);

    const vis = [];
    for (let i = this.first(ta); i < p.segs.length && p.segs[i].t0 < tb; i++) if (p.segs[i].t1 > ta || isDubbed(p.segs[i])) vis.push(p.segs[i]);

    // Речь: подложки реплик, затем столбики в цвет говорящего
    const [sy, sh] = LANES.speech;
    for (const s of vis) {
      const c = charOf(p, s).color, x0 = this.x(s.t0), ww = Math.max(2, (s.t1 - s.t0) * this.pps), on = s.id === this.sel;
      g.globalAlpha = (this.filter && this.filter !== s.ch ? 0.06 : 0.16) + (on ? 0.14 : 0);
      g.fillStyle = c; this.rect(x0, sy, ww, sh, 5); g.fill();
      if (on) { g.globalAlpha = 1; g.strokeStyle = c; g.lineWidth = 1.5; g.stroke(); }
    }
    g.globalAlpha = 1;
    if (this.speech) {
      let i = 0;
      this.bars(this.speech, 0, p.duration, LANES.speech, t => {
        while (i < vis.length && vis[i].t1 < t) i++;
        const s = vis[i];
        if (!s || s.t0 > t + STEP / this.pps) return '#4a505c';
        return this.filter && this.filter !== s.ch ? '#4a505c' : charOf(p, s).color;
      });
    }
    g.font = '600 11px Onest, sans-serif'; g.textBaseline = 'top';
    let edge = -99;
    for (const s of vis) {
      const ch = charOf(p, s), x0 = Math.max(this.x(s.t0), 0), room = this.x(s.t1) - x0, tw = g.measureText(ch.name).width + 10;
      if (room < 30 || x0 < edge) continue;
      const ww = Math.min(tw, room);
      g.save(); this.rect(x0, NAME_Y, ww, 15, 4); g.clip();
      g.fillStyle = ch.color; g.fillRect(x0, NAME_Y, ww, 15);
      g.fillStyle = '#16181d'; g.fillText(ch.name, x0 + 5, NAME_Y + 2); g.restore(); edge = x0 + ww + 2;
    }

    // Моя озвучка
    const [dy, dh] = LANES.dub;
    for (const s of vis) {
      if (!s.dub) continue;
      const c = charOf(p, s).color;
      if (!s.take) {
        g.strokeStyle = c; g.globalAlpha = 0.5; g.lineWidth = 1; g.setLineDash([4, 3]);
        this.rect(this.x(s.t0) + .5, dy + .5, Math.max(3, (s.t1 - s.t0) * this.pps - 1), dh - 1, 5); g.stroke(); g.setLineDash([]); g.globalAlpha = 1;
        continue;
      }
      const a = takeStart(s), x0 = this.x(a), ww = s.take.dur * this.pps;
      if (x0 > w || x0 + ww < 0) continue;
      g.fillStyle = c; g.globalAlpha = s.id === this.sel ? 0.34 : 0.2; this.rect(x0, dy, Math.max(3, ww), dh, 5); g.fill(); g.globalAlpha = 1;
      const pk = this.cb.takePeaks(s);
      if (pk) this.bars(pk, a, s.take.dur, LANES.dub, c, 1, a);
      if (s.id === this.sel) { g.strokeStyle = '#fff'; g.lineWidth = 1.5; this.rect(x0, dy + .75, ww, dh - 1.5, 5); g.stroke(); }
    }

    // Фон
    if (this.bg) this.bars(this.bg, 0, p.duration, LANES.bg, '#7d8aa0');

    // Эффекты
    const [fy, fh] = LANES.sfx;
    for (const f of p.sfx) {
      const x0 = this.x(f.t), ww = Math.max(6, f.dur * this.pps);
      if (x0 > w || x0 + ww < 0) continue;
      g.fillStyle = f.id === this.selSfx ? '#fff' : '#c9d1de'; this.rect(x0, fy, ww, fh, 4); g.fill();
      g.save(); g.beginPath(); g.rect(x0, fy, ww - 3, fh); g.clip(); g.fillStyle = '#16181d'; g.fillText(f.name, Math.max(x0, 0) + 5, fy + 6); g.restore();
    }

    // Ручки выбранной реплики
    const s = this.sel && p.segs.find(q => q.id === this.sel);
    if (s) {
      g.fillStyle = '#fff';
      for (const t of [s.t0, s.t1]) { this.rect(this.x(t) - 2.5, sy + sh / 2 - 13, 5, 26, 2.5); g.fill(); }
    }

    this.labels();
    g.fillStyle = '#fff'; g.fillRect(w / 2 - 0.75, 14, 1.5, HEIGHT - 14);
    g.beginPath(); g.moveTo(w / 2 - 5, 10); g.lineTo(w / 2 + 5, 10); g.lineTo(w / 2, 17); g.fill();
  }

  labels() {
    const g = this.g, p = this.p; g.font = '500 10px Onest, sans-serif'; g.textBaseline = 'middle';
    const L = [[LANES.speech, p.stems ? 'Речь' : 'Оригинал', true], [LANES.dub, 'Озвучка', true], [LANES.bg, p.stems ? 'Фон' : p.an?.status === 'run' ? 'Фон: отделяю от речи' : 'Фон не отделён', !p.stems], [LANES.sfx, 'Эффекты', !p.sfx.length]];
    for (const [[y, hh], text, strong] of L) {
      const ww = g.measureText(text).width, yy = y + hh - 8;
      g.fillStyle = 'rgba(22,24,29,.78)'; g.fillRect(0, yy - 8, ww + 12, 16);
      g.fillStyle = strong ? '#aab2c0' : '#8a92a1'; g.fillText(text, 6, yy);
    }
    g.textBaseline = 'top';
  }

  ruler(ta, tb) {
    const g = this.g, steps = [0.5, 1, 2, 5, 10, 30, 60, 120, 300, 600], st = steps.find(s => s * this.pps > 58) || 600;
    g.font = '500 10px Onest, sans-serif'; g.textBaseline = 'top'; g.fillStyle = '#8a92a1';
    for (let t = Math.max(0, Math.ceil(ta / st) * st); t <= Math.min(tb, this.p.duration); t += st) {
      const x = this.x(t); g.fillRect(x, 14, 1, 5); g.fillText(fmt(t, st < 1), x + 4, 3);
    }
  }
  rect(x, y, w, h, r) { this.g.beginPath(); this.g.roundRect(x, y, Math.max(0, w), h, Math.min(r, w / 2)); }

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

  zoom(k, cx = this.w / 2) {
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
      const s = p.segs.find(q => t >= q.t0 && t <= q.t1);
      if (s) return { kind: 'name', seg: s };
    }
    if (y >= NAME_Y - 2 && y < LANES.speech[0] + LANES.speech[1] + 3) {
      if (sel) {
        const d0 = Math.abs(x - this.x(sel.t0)), d1 = Math.abs(x - this.x(sel.t1)), a = sel.t0, b = sel.t1, off = sel.take?.offset;
        if (Math.min(d0, d1) < 16) return d0 < d1
          ? { kind: 'edge', seg: sel, drag: d => { sel.t0 = clamp(a + d, 0, b - 0.2); if (sel.take) sel.take.offset = off + a - sel.t0; } }
          : { kind: 'edge', seg: sel, drag: d => { sel.t1 = clamp(b + d, a + 0.2, p.duration); } };
      }
      const s = p.segs.find(q => t >= q.t0 && t <= q.t1);
      return s && { kind: 'seg', seg: s };
    }
    if (inLane(LANES.dub)) {
      const s = p.segs.find(q => q.dub && (q.take ? t >= takeStart(q) && t <= takeStart(q) + q.take.dur : t >= q.t0 && t <= q.t1));
      if (!s) return null;
      if (s.id === this.sel && s.take) { const o = s.take.offset; return { kind: 'take', seg: s, drag: d => { s.take.offset = clamp(o + d, -s.t0, p.duration); } }; }
      return { kind: 'seg', seg: s };
    }
    if (inLane(LANES.sfx)) {
      const f = p.sfx.find(q => t >= q.t && t <= q.t + Math.max(q.dur, 24 / this.pps));
      if (!f) return null;
      const o = f.t;
      return { kind: 'sfx', sfx: f, ...(f.id === this.selSfx && { drag: d => { f.t = clamp(o + d, 0, p.duration); } }) };
    }
    return null;
  }
}

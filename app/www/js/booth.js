// Пошаговая озвучка: одна реплика на экране, запись, прослушивание, следующая.
import { h, $, fmt, clamp } from './util.js';
import { charOf, NONAME } from './model.js';
import { RecError } from './recorder.js';
import { Draft, checkSpace, saveTake, silence, trimmed } from './takes.js';
import * as P from './platform.js';

const LEAD = 2, TAIL = 1.5, PAD = 0.3, HOLD = 0.3, QUIET = 1.3, LONG = 8;
const I = {
  close: 'M6 6l12 12M18 6L6 18', prev: 'M14.5 6l-6 6 6 6', next: 'M9.5 6l6 6-6 6',
  play: 'M8 5.5v13l11-6.5z', pause: 'M9 6v12M15 6v12', stop: 'M8 8h8v8H8z',
};
const icon = d => { const n = 'http://www.w3.org/2000/svg', s = document.createElementNS(n, 'svg'), q = document.createElementNS(n, 'path'); s.setAttribute('viewBox', '0 0 24 24'); q.setAttribute('d', d); s.append(q); return s; };

export class Booth {
  /** o: { engine, getProject, settings, onTake, onClose, onFinish, toast, speech() } */
  constructor(el, o) { this.el = el; this.e = o.engine; Object.assign(this, o); }

  open(list, i = 0) {
    this.list = list; this.i = i; this.el.hidden = false; P.keepAwake(true); this.go(i);
  }
  close(quiet) {
    if (this.el.hidden) return;
    if (this.r?.on) this.r.stop(); this.draft?.drop(); this.draft = null; this.trouble = null; this.unsaved?.drop(); this.unsaved = null;
    this.token = null; this.state = 'closed'; this.e.silent = false; this.e.pause(); this.r?.close();
    this.el.hidden = true; P.keepAwake(false); if (!quiet) this.onClose(this.seg);
  }
  get seg() { return this.list[this.i]; }

  /** Перейти к реплике. Запись сама не начинается: сначала можно прочитать и послушать. */
  go(i) {
    this.token = null; this.trouble = null; this.unsaved?.drop(); this.unsaved = null; if (this.state === 'rec') this.r.stop(); this.draft?.drop(); this.draft = null;
    this.i = clamp(i, 0, this.list.length - 1); const s = this.seg;
    this.state = s.take ? 'done' : 'idle'; this.e.silent = false; this.e.pause(); this.e.setMode('orig'); this.e.seek(s.t0 + 0.05);
    this.show();
  }
  next() {
    if (this.i + 1 < this.list.length) return this.go(this.i + 1);
    this.close(true); this.onFinish(this.seg);
  }

  show() {
    const p = this.getProject(), s = this.seg, c = charOf(p, s), k = p.segs.indexOf(s), done = this.list.filter(x => x.take).length;
    const near = q => q && Math.abs(q.t0 - s.t0) < 25 ? h('p', { class: 'nb' }, charOf(p, q).name === NONAME ? '' : h('b', { style: `color:${charOf(p, q).color}` }, charOf(p, q).name + (this.whose?.(q) || '') + ' '), q.text || '…') : null;
    this.el.style.setProperty('--c', c.color);
    this.el.replaceChildren(
      h('div', { class: 'hd' }, h('button', { class: 'ico', 'aria-label': 'Закончить озвучку', onclick: () => this.close() }, icon(I.close)),
        h('div', { class: 'cnt' }, h('span', {}, `Реплика ${this.i + 1} из ${this.list.length}`), h('div', { class: 'prog' }, h('i', { style: `width:${done / this.list.length * 100}%` }))),
        h('span', { class: 'dim small num' }, `готово ${done}`)),
      h('div', { class: 'cue' },
        this.trouble && h('div', { class: 'oops', role: 'alert' }, h('b', {}, 'Запись не удалась'), h('span', {}, this.trouble.text), s.take && h('span', {}, 'Прежняя запись этой реплики цела.'),
          this.again ? h('button', { class: 'btn small', onclick: () => this.again() }, 'Сохранить ещё раз') : this.trouble.kind === 'denied' && P.canOpenSettings && h('button', { class: 'btn small', onclick: () => P.openSettings() }, 'Открыть настройки')),
        near(p.segs[k - 1]),
        h('div', { class: 'me' }, h('span', { class: 'who' }, c.name), h('p', { style: `font-size:${s.text.length > 160 ? 20 : s.text.length > 70 ? 24 : 30}px` }, s.text || 'Текста нет. Говорите по картинке.')),
        near(p.segs[k + 1])),
      h('div', { class: 'state' }), h('div', { class: 'tools' }),
      h('div', { class: 'waves' }, h('span', {}, 'Оригинал'), h('canvas', { id: 'bw0' }), h('span', {}, 'Озвучка'), h('canvas', { id: 'bw1' })),
      h('div', { class: 'ctl' }));
    this.buttons(); this.say(s.take ? 'Записано' : `${fmt(s.t0, true)} · ${(s.t1 - s.t0).toFixed(1)} с`);
  }
  buttons() {
    this.tools(); const s = this.seg, live = this.state === 'lead' || this.state === 'rec' || this.state === 'saving', last = this.i + 1 === this.list.length;
    const b = (name, d, f, cls = '', off) => h('button', { class: cls, onclick: f, disabled: !!off }, h('span', { class: 'rnd' }, d && icon(d)), name);
    $('.ctl', this.el).replaceChildren(
      b('Назад', I.prev, () => this.go(this.i - 1), '', live || !this.i),
      b('Оригинал', this.hear === 'orig' ? I.pause : I.play, () => this.listen('orig'), '', live),
      live ? b('Стоп', I.stop, () => this.finish(), 'main live', this.state === 'saving') : b(this.trouble ? 'Повторить запись' : s.take ? 'Заново' : 'Записать', null, () => this.run(), 'main'),
      b('Моя', this.hear === 'dub' ? I.pause : I.play, () => this.listen('dub'), '', live || !s.take),
      b(last && s.take ? 'Готово' : 'Дальше', I.next, () => this.next(), s.take ? 'hot' : '', live));
  }
  tools() {
    const s = this.seg, q = this.state === 'done' && s.take && /\.wav$/.test(s.take.path) && silence(s.take);
    $('.tools', this.el)?.replaceChildren(...(q ? [h('button', { onclick: () => this.trim() }, `Обрезать тишину · ${q.cut.toFixed(1).replace('.', ',')} с`)] : []));
  }
  say(t, live) { const s = $('.state', this.el); if (s && s.textContent !== t) { s.textContent = t; s.classList.toggle('live', !!live); } }

  listen(mode) {
    const s = this.seg;
    if (this.hear) { const same = this.hear === mode; this.e.pause(); if (same) return; }
    this.hear = mode; this.buttons(); this.e.setMode(mode);
    this.e.seek(Math.max(0, s.t0 - PAD));
    this.e.play((mode === 'dub' ? Math.max(s.t1, s.t0 + s.take.offset + s.take.dur) : s.t1) + 0.15, () => { this.hear = null; if (this.el.hidden) return; this.buttons(); if (this.seg === s && this.state !== 'lead') setTimeout(() => { if (this.seg === s && !this.e.playing && !this.el.hidden) this.e.seek(s.t0 + 0.05); }, 50); }); // остаёмся на этой же реплике
  }

  async run() {
    const s = this.seg, my = this.token = {};
    this.e.pause(); this.hear = null; if (this.trouble) { this.trouble = null; this.state = s.take ? 'done' : 'idle'; this.show(); }
    this.say('Проверяю микрофон'); const old = this.unsaved; this.unsaved = null;
    try { await old?.drop(); await checkSpace(); await this.r.open(this.settings.denoise); } catch (e) { if (this.token === my) this.fail(e); return; }
    if (this.token !== my || this.el.hidden) { if (this.el.hidden) this.r.close(); return; }
    this.state = 'lead'; this.buttons(); this.say('Приготовьтесь');
    this.e.setMode('orig'); this.e.silent = !this.settings.monitor;
    this.e.seek(Math.max(0, s.t0 - LEAD));
    // В начале серии подводки не хватает: ждём недостающее время до старта видео.
    await new Promise(r => setTimeout(r, 150 + Math.max(0, LEAD - s.t0) * 1000));
    if (this.token !== my) return;
    try { await this.e.play(); } catch (e) { return this.fail(new RecError('mic', 'Видео не запустилось: ' + e.message)); }
    this.leadAt = performance.now();
  }
  /** Раз в кадр из общего цикла */
  tick() {
    if (this.el.hidden) return;
    const s = this.seg, t = this.e.t;
    if (this.state === 'lead' || this.state === 'rec') {
      const why = this.r.trouble() || this.draft?.error; if (why) { this.fail(why instanceof Error ? why : new RecError('mic', why)); return; }
    }
    if (this.state === 'lead' && this.leadAt && !this.e.playing && performance.now() - this.leadAt > 2500 && t < s.t0 - 0.12) { this.leadAt = 0; this.fail(new RecError('mic', 'Видео остановилось перед репликой. Повторите запись.')); return; }
    if (this.state === 'lead') {
      const left = s.t0 - t;
      if (left > 0.12) { if (left < LEAD) this.say(`Начало через ${Math.ceil(left)}`); }
      else if (this.e.playing) { this.t0 = this.e.v.currentTime; this.leadAt = 0; const d = this.draft = new Draft(this.getProject(), s, this.r.ctx.sampleRate, this.t0 - s.t0 - (this.settings.latency || 0) / 1000); this.r.start(x => d.add(x)); this.state = 'rec'; this.held = 0; this.say('Говорите', true); this.onTry?.(s); }
    } else if (this.state === 'rec') {
      // Реплика кончилась: картинка замирает и дальше не идёт, а запись ждёт, пока вы договорите.
      if (!this.held && (t > s.t1 + HOLD || !this.e.playing)) { this.held = performance.now(); this.e.pause(); }
      if (t > s.t1) this.say('Договаривайте. «Стоп» — закончить', true);
      if (this.held) {
        const b = this.r.bars, dt = 1024 / this.r.ctx.sampleRate; let max = 0, i = b.length; for (const v of b) if (v > max) max = v;
        const gate = Math.max(0.02, max * 0.12); while (i > 0 && b[i - 1] < gate) i--;
        const gone = (performance.now() - this.held) / 1000;
        if (gone > LONG || (gone > QUIET && (b.length - i) * dt > QUIET)) this.finish();
      }
    }
    this.draw(t);
  }
  /** Две дорожки одна под другой в общем масштабе: сразу видно, попали ли вы в реплику. */
  draw(t) {
    const p = this.getProject(), s = this.seg, from = s.t0 - PAD, end = Math.max(s.t1 + TAIL, this.state === 'rec' ? this.t0 + (this.r?.bars.length || 0) * 1024 / (this.r?.ctx.sampleRate || 48000) + 0.3 : s.take ? s.t0 + s.take.offset + Math.min(s.take.dur, 30) : 0), len = end - from, col = charOf(p, s).color;
    const take = this.state !== 'rec' && this.state !== 'lead' && s.take, bars = this.r?.bars || [], dt = this.r ? 1024 / this.r.ctx.sampleRate : 1;
    const speech = this.speech(), mine = take && this.takePeaks(s);
    const rows = [['#bw0', col, u => speech ? speech.max(Math.max(0, u), Math.max(0, u) + len / 110) : 0],
      ['#bw1', this.state === 'rec' ? '#ff4a45' : col, u => {
        if (take) { const q = u - s.t0 - take.offset; return q < 0 || q > take.dur || !mine ? 0 : mine.max(q, q + len / 110); }
        if (this.state !== 'rec') return 0;
        const j = Math.floor((u - this.t0) / dt), n = Math.ceil(len / 110 / dt); let m = 0; for (let i = Math.max(0, j); i < Math.min(bars.length, j + n); i++) m = Math.max(m, bars[i]); return Math.min(1, m * 1.6);
      }]];
    for (const [id, color, val] of rows) {
      const c = $(id, this.el); if (!c) return;
      const w = c.clientWidth, hh = c.clientHeight; if (c.width !== w * 2) { c.width = w * 2; c.height = hh * 2; }
      const g = c.getContext('2d'), X = u => (u - from) / len * w; g.setTransform(2, 0, 0, 2, 0, 0); g.clearRect(0, 0, w, hh);
      g.fillStyle = color; g.globalAlpha = 0.13; g.beginPath(); g.roundRect(X(s.t0), 0, X(s.t1) - X(s.t0), hh, 8); g.fill(); g.globalAlpha = 1;
      const n = 110, v = Array.from({ length: n }, (_, i) => val(from + i / n * len)), a = i => Math.max(0.8, ((v[i - 1] || 0) + 2 * v[i] + (v[i + 1] || 0)) / 4 * (hh / 2 - 4)), x = i => i / (n - 1) * w;
      g.beginPath(); g.moveTo(0, hh / 2);
      for (let i = 0; i < n - 1; i++) g.quadraticCurveTo(x(i), hh / 2 - a(i), (x(i) + x(i + 1)) / 2, hh / 2 - (a(i) + a(i + 1)) / 2);
      g.lineTo(w, hh / 2);
      for (let i = n - 1; i > 0; i--) g.quadraticCurveTo(x(i), hh / 2 + a(i), (x(i) + x(i - 1)) / 2, hh / 2 + (a(i) + a(i - 1)) / 2);
      g.fill();
      if (this.e.playing && t >= from && t <= from + len) { g.fillStyle = '#fff'; g.fillRect(X(t) - 1, 0, 2, hh); }
    }
  }

  async finish() {
    if (this.state === 'lead') { this.token = null; this.e.pause(); this.e.silent = false; this.state = this.seg.take ? 'done' : 'idle'; this.say(''); return this.buttons(); }
    if (this.state !== 'rec') return;
    this.state = 'saving'; this.token = null; this.say('Сохраняю'); this.buttons();
    const { pcm, rate } = this.r.stop(), s = this.seg, draft = this.draft, p = this.getProject(); this.draft = null;
    this.e.pause(); this.e.silent = false;
    if (pcm.length < rate * 0.15) { draft?.drop(); this.state = s.take ? 'done' : 'idle'; this.say('Слишком коротко, попробуйте ещё раз'); return this.buttons(); }
    const save = async () => {
      await draft?.chain;
      await this.onTake(s, await saveTake(p, pcm, rate, this.t0 - s.t0 - (this.settings.latency || 0) / 1000));
      draft?.drop();
    };
    try { await (this.job = save()); } catch (e) { this.unsaved = draft; return this.seg === s && this.fail(e, async () => { this.state = 'saving'; this.say('Сохраняю'); this.show(); try { await save(); this.after(s, pcm); } catch (x) { this.fail(x, this.again); } }); }
    this.after(s, pcm);
  }
  after(s, pcm) {
    if (this.el.hidden || this.seg !== s) return;
    this.trouble = null; this.state = 'done'; this.e.seek(s.t0 + 0.05); this.show();
    if (!pcm.some(x => Math.abs(x) > 0.02)) this.say('Записано, но почти без звука. Проверьте микрофон.');
  }
  /** Запись не удалась. Прежний дубль цел: он удаляется только после сохранения нового. */
  fail(e, again = null) {
    this.token = null; if (this.r?.on) this.r.stop(); this.draft?.drop(); this.draft = null; if (e.kind !== 'disk') this.r?.close();
    this.e.silent = false; this.e.pause(); this.again = again;
    this.trouble = { kind: e.kind || 'mic', text: e.message || String(e) }; this.state = 'error'; if (!this.el.hidden) this.show();
  }
  /** Приложение свернули или позвонили во время записи */
  interrupt(text) { if (this.state === 'lead' || this.state === 'rec') this.fail(new RecError('mic', text)); }
  async trim() {
    const s = this.seg; if (this.state !== 'done' || !s.take) return; this.state = 'saving'; this.buttons();
    try { const t = await trimmed(this.getProject(), s.take); if (t) await this.onTake(s, t); this.state = 'done'; this.show(); this.say('Тишина по краям убрана'); } catch (e) { this.fail(e); }
  }
}

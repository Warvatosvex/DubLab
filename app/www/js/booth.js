// Запись реплик: крупный текст, подводка видео, запись, прослушивание, следующая.
import { h, $, fmt, encodeWav, uid } from './util.js';
import { charOf, dir } from './model.js';
import { computePeaks, RATE } from './peaks.js';
import * as P from './platform.js';

const LEAD = 2, TAIL = 1.5;

export class Booth {
  constructor(el, { engine, recorder, getProject, settings, onTake, onClose, toast }) {
    Object.assign(this, { el, e: engine, r: recorder, getProject, settings, onTake, onClose, toast });
  }
  async open(list, i = 0) {
    this.list = list; this.i = i; this.state = 'idle';
    this.e.pause();
    try { await this.r.open(this.settings.denoise); } catch (e) { this.toast(e.message); return false; }
    this.el.hidden = false; P.keepAwake(true);
    this.show(); this.run();
    return true;
  }
  close() {
    if (this.el.hidden) return;
    this.state = 'closed'; this.e.silent = false; this.e.pause(); this.r.close();
    this.el.hidden = true; P.keepAwake(false); this.onClose();
  }
  get seg() { return this.list[this.i]; }

  show() {
    const p = this.getProject(), s = this.seg, c = charOf(p, s), k = p.segs.indexOf(s), prev = p.segs[k - 1], next = p.segs[k + 1];
    const near = q => q && Math.abs(q.t0 - s.t0) < 25 ? h('p', { class: 'nb' }, `${charOf(p, q).name}: ${q.text || '…'}`) : null;
    this.el.style.setProperty('--c', c.color);
    this.el.replaceChildren(
      h('div', { class: 'hd' }, h('b', {}, c.name), h('span', { class: 'dim small' }, this.list.length > 1 ? `${this.i + 1} из ${this.list.length} · ` : '', fmt(s.t0, true), ` · ${(s.t1 - s.t0).toFixed(1)} с`)),
      h('div', { class: 'cue' }, near(prev), h('p', { style: `font-size:${s.text.length > 160 ? 20 : s.text.length > 70 ? 25 : 32}px` }, s.text || 'Текста пока нет. Говорите по картинке.'), near(next)),
      h('div', { class: 'state' }), h('canvas'), h('div', { class: 'row' }));
    this.buttons();
  }
  buttons() {
    const row = $('.row', this.el), b = (t, f, cls = '') => h('button', { class: 'btn ' + cls, onclick: f }, t);
    if (this.state === 'lead' || this.state === 'rec') row.replaceChildren(b('Отмена', () => this.cancel()), b('Стоп', () => this.finish(), 'rec'));
    else if (this.state === 'done') row.replaceChildren(
      b('Прослушать', () => this.listen()), b('Записать заново', () => { this.show(); this.run(); }),
      b('Закончить', () => this.close()), this.i + 1 < this.list.length ? b('Следующая', () => { this.i++; this.show(); this.run(); }, 'main') : b('Готово', () => this.close(), 'main'));
    else row.replaceChildren(b('Закрыть', () => this.close()), b('Записать', () => { this.show(); this.run(); }, 'rec'));
  }
  say(t, live) { const s = $('.state', this.el); if (s && s.textContent !== t) { s.textContent = t; s.classList.toggle('live', !!live); } }

  async run() {
    const s = this.seg, my = this.token = {};
    this.state = 'lead'; this.buttons(); this.say('Приготовьтесь');
    this.e.pause(); this.e.setMode('orig'); this.e.silent = !this.settings.monitor;
    const from = Math.max(0, s.t0 - LEAD);
    this.e.seek(from);
    // В начале серии подводки не хватает: ждём недостающее время до старта видео.
    await new Promise(r => setTimeout(r, 150 + Math.max(0, LEAD - s.t0) * 1000));
    if (this.token !== my) return;
    await this.e.play();
  }
  /** Раз в кадр из общего цикла */
  tick() {
    if (this.el.hidden) return;
    const s = this.seg, t = this.e.t;
    if (this.state === 'lead') {
      const left = s.t0 - t;
      if (left > 0.12) { if (left < LEAD) this.say(`Начало через ${Math.ceil(left)}`); }
      else if (this.e.playing) { this.r.start(); this.t0 = this.e.v.currentTime; this.state = 'rec'; this.say('Говорите', true); }
    } else if (this.state === 'rec') {
      if (t > s.t1) this.say('Договаривайте', true);
      if (t > s.t1 + TAIL || !this.e.playing) this.finish();
    }
    this.meter();
  }
  meter() {
    const c = $('canvas', this.el); if (!c) return;
    const w = c.clientWidth, hh = c.clientHeight; if (c.width !== w * 2) { c.width = w * 2; c.height = hh * 2; }
    const g = c.getContext('2d'); g.setTransform(2, 0, 0, 2, 0, 0); g.clearRect(0, 0, w, hh);
    const s = this.seg, total = s.t1 - s.t0 + TAIL, bars = this.r.bars, dt = 1024 / this.r.ctx.sampleRate;
    g.fillStyle = 'rgba(255,255,255,.07)'; g.fillRect(0, 0, w * (s.t1 - s.t0) / total, hh);
    if (this.state === 'lead' || this.state === 'idle') { const v = Math.min(1, this.r.level * 1.6) * (hh - 10); g.fillStyle = '#6b7382'; g.fillRect(6, (hh - v) / 2, 4, Math.max(2, v)); return; }
    g.fillStyle = this.state === 'rec' ? '#ff4a45' : charOf(this.getProject(), s).color;
    const n = Math.floor(w / 3), per = total / n / dt;
    for (let i = 0; i < n && i * per < bars.length; i++) {
      let m = 0; for (let j = Math.floor(i * per); j < Math.min(bars.length, Math.ceil((i + 1) * per)); j++) m = Math.max(m, bars[j]);
      const v = Math.max(2, Math.min(1, m * 1.6) * (hh - 8)); g.fillRect(i * 3, (hh - v) / 2, 2, v);
    }
  }
  cancel() { this.token = null; this.r.stop(); this.e.pause(); this.e.silent = false; this.state = 'idle'; this.say(''); this.buttons(); }

  async finish() {
    if (this.state === 'lead') return this.cancel();
    if (this.state !== 'rec') return;
    this.state = 'saving'; this.token = null;
    const { pcm, rate } = this.r.stop(), s = this.seg;
    this.e.pause(); this.e.silent = false;
    if (pcm.length < rate * 0.15) { this.state = 'idle'; this.say('Слишком коротко'); return this.buttons(); }
    const take = await saveTake(this.getProject(), pcm, rate, this.t0 - s.t0 - (this.settings.latency || 0) / 1000);
    await this.onTake(s, take);
    const loud = pcm.some(x => Math.abs(x) > 0.02);
    this.state = 'done'; this.say(loud ? 'Записано' : 'Записано, но почти без звука. Проверьте микрофон.'); this.buttons();
  }
  listen() { const s = this.seg; this.e.setMode('dub'); this.e.seek(Math.max(0, s.t0 - 0.4)); this.e.play(Math.max(s.t1, s.t0 + s.take.offset + s.take.dur) + 0.2); }
}

/** Отсчёты → WAV на диске и запись дубля для проекта */
export async function saveTake(p, pcm, rate, offset) {
  const path = `${dir(p.id)}/takes/${uid()}.wav`;
  await P.write(path, encodeWav([pcm], rate));
  return { path, dur: pcm.length / rate, offset, gain: 1, peaks: btoa(String.fromCharCode(...computePeaks(pcm, rate).subarray(0, RATE * 120))) };
}

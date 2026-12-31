// Синхронизация проектов между устройствами одного аккаунта.
// У каждой реплики, героя и эффекта есть время последней правки. При встрече двух версий
// побеждает более свежая правка каждой реплики отдельно, поэтому работа на двух устройствах складывается.
import * as P from './platform.js';
import * as M from './model.js';
import * as C from './cloud.js';
import { computePeaks, RATE } from './peaks.js';
import { debounce } from './util.js';
import { tidOf, watch, watched, freshest } from './marks.js';

const enc = new TextEncoder(), dec = new TextDecoder();
const pipe = async (b, s) => new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(s)).arrayBuffer());
const b64 = u => { let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); };
const pack = async o => b64(await pipe(enc.encode(JSON.stringify(o)), new CompressionStream('gzip')));
const open = async s => JSON.parse(dec.decode(await pipe(Uint8Array.from(atob(s), c => c.charCodeAt(0)), new DecompressionStream('gzip'))));
// ---------- запись для облака ----------
const slim = t => t && { tid: tidOf(t), dur: t.dur, offset: t.offset, gain: t.gain ?? 1, ...(t.by && { by: t.by }) };
export function docOf(p) {
  return { v: 1, name: p.name, duration: p.duration, hasAudio: p.hasAudio, ver: p.ver, gm: p.gm || 1, mix: p.mix, gone: p.gone || {}, an: { status: 'done', n: p.an?.n || 0, ver: p.an?.ver, lang: p.an?.lang, cast: p.an?.cast },
    chars: p.characters, segs: p.segs.map(({ take, ...s }) => ({ ...s, take: slim(take) || null })), sfx: p.sfx.map(({ path, ...x }) => ({ ...x, tid: tidOf({ path, ...x }) })) };
}
const newer = (a, b) => (a?.m || 1) > (b?.m || 1);
/** Какие записи из облака нужны здесь: [{ tid, seg|sfx }] */
export function needs(p, d) {
  const S = new Map(p.segs.map(s => [s.id, s])), X = new Map(p.sfx.map(x => [x.id, x])), out = new Set();
  for (const s of d.segs) { const mine = S.get(s.id); if (s.take && (!mine ? !(p.gone?.['s' + s.id] >= (s.m || 1)) : newer(s, mine) && (!mine.take || tidOf(mine.take) !== s.take.tid))) out.add(s.take.tid); }
  for (const x of d.sfx) { const mine = X.get(x.id); if (!mine ? !(p.gone?.['x' + x.id] >= (x.m || 1)) : newer(x, mine) && tidOf(mine) !== x.tid) out.add(x.tid); }
  return [...out];
}
/** Внести облачную версию в проект. got: tid → { path, peaks }. Возвращает пути ненужных больше файлов. */
export function merge(p, d, got) {
  const drop = [], gone = { ...d.gone }; for (const [k, t] of Object.entries(p.gone || {})) gone[k] = Math.max(t, gone[k] || 0);
  const both = (mine, theirs, kind, take) => {
    const A = new Map(mine.map(x => [x.id, x])), out = [];
    for (const y of theirs) { const x = A.get(y.id); A.delete(y.id); out.push(x && !newer(y, x) ? x : take(x, y)); }
    out.push(...A.values());
    return out.filter(x => { const ok = x && !(gone[kind + x.id] >= (x.m || 1)); if (x && !ok) { if (x.take?.path) drop.push(x.take.path); else if (x.path) drop.push(x.path); } return ok; });
  };
  p.characters = both(p.characters, d.chars, 'c', (x, y) => Object.assign(x || {}, y));
  p.segs = both(p.segs, d.segs, 's', (x, y) => {
    const old = x?.take, same = old && y.take && tidOf(old) === y.take.tid, f = y.take && !same && got.get(y.take.tid);
    const take = !y.take ? null : same ? { ...old, offset: y.take.offset, gain: y.take.gain, by: y.take.by } : f ? { ...y.take, path: f.path, peaks: f.peaks } : old || null;
    if (old && take?.path !== old.path) drop.push(old.path);
    const s = Object.assign(x || {}, y, { take }); if (y.take && !take) s.m = (y.m || 1) - 1; // запись не скачалась: попробуем в следующий раз
    return s;
  }).sort((a, b) => a.t0 - b.t0);
  p.sfx = both(p.sfx, d.sfx, 'x', (x, y) => { const f = got.get(y.tid); if (x && tidOf(x) === y.tid) return Object.assign(x, y); if (!f) return x || null; if (x) drop.push(x.path); return { ...y, path: f.path }; });
  if ((d.gm || 1) > (p.gm || 1)) { p.name = d.name; p.mix = { ...p.mix, ...d.mix }; p.gm = d.gm; }
  p.gone = gone; watch(p); return drop;
}

/** Несколько передач сразу, но не все */
async function pool(list, fn, n = 4) { const q = [...list]; await Promise.all(Array.from({ length: Math.min(n, q.length) }, async () => { while (q.length) await fn(q.shift()); })); }

// ---------- обмен ----------
export class Sync {
  /** ui: { current(id) → открытый проект, busy(id), applied(p, drop), state(), decode(buf), forget(path) } */
  constructor(ui) { this.ui = ui; this.remote = []; this.state = 'off'; this.at = 0; this.marks = {}; this.soon = debounce(() => this.run(), 4000); }
  async load() { try { const b = await P.read('sync.json'); this.marks = b ? JSON.parse(dec.decode(b)) : {}; } catch { this.marks = {}; } }
  keep() { return P.write('sync.json', JSON.stringify(this.marks)).catch(() => {}); }
  set(state, error = '') { this.state = state; this.error = error; this.ui.state(); }
  /** Выход: метки прежнего аккаунта чужому не подходят */
  async forget() { this.marks = {}; this.remote = []; await this.keep(); this.set('off'); }

  run() { if (!C.user()) return Promise.resolve(); if (this.going) { this.again = true; return this.going; } return this.going = this.pass().finally(() => { this.going = null; if (this.again) { this.again = false; this.soon(); } }); }
  async pass() {
    this.set('run');
    try {
      this.remote = await C.list(); const local = await M.loadIndex(), R = new Map(this.remote.map(r => [r.id, r]));
      this.ui.state(); let trouble = null, left = 0;
      for (const x of local) {
        const r = R.get(x.id), mark = this.marks[x.id]; if (x.run || !x.lines || mark?.off) continue;
        if (r?.deleted) { this.marks[x.id] = { off: 1 }; continue; } // удалили на другом устройстве: здешняя копия остаётся, но в облако не вернётся
        if (r && mark && r.rev === mark.rev && x.mm === mark.mm) continue;
        if (this.ui.busy(x.id)) { left++; continue; }
        try { await this.project(x.id); } catch (e) { if (e.kind === 'net' || e.kind === 'auth') throw e; console.warn('Не синхронизирован', x.name, e); trouble = e; }
      }
      await this.keep(); this.at = Date.now(); if (left) this.soon();
      this.remote = await C.list(); this.set(trouble ? 'error' : 'ok', trouble?.message);
    } catch (e) { this.set(e.kind === 'net' ? 'wait' : e.kind === 'auth' ? 'auth' : 'error', e.message); }
  }
  async project(id) {
    const live = this.ui.current(id), p = live || await M.loadProject(id); if (!watched(p)) watch(p);
    for (let turn = 0; turn < 4; turn++) {
      const r = await C.get(id); if (r?.deleted) return; const have = r ? await C.files(id) : new Set();
      let cloud = null, theirs = 0;
      if (r?.doc) {
        const d = cloud = await open(r.doc), got = new Map(); theirs = freshest({ ...d, characters: d.chars });
        await pool(needs(p, d).filter(t => have.has(t)), async tid => got.set(tid, await this.fetch(id, tid)));
        if (this.ui.busy(id)) return; // пока качали, началась запись: вернёмся позже
        if (this.changes(p, d)) { const drop = merge(p, d, got); await M.saveProject(p); this.ui.applied(p, drop); }
      }
      // Сначала файлы, потом запись о них: другое устройство не увидит реплику без звука.
      const used = new Set(['peaks', 'thumb', 'scene']);
      for (const t of [...p.segs.map(s => s.take), ...p.sfx]) if (t) used.add(tidOf(t));
      const fresh = [...p.segs.map(s => s.take), ...p.sfx].filter(t => t && !have.has(tidOf(t))); let sent = 0;
      await pool(fresh, async t => { const b = await this.ui.packed(p, t); if (b) { await C.up(id, tidOf(t), b); have.add(tidOf(t)); } this.part = { id, x: ++sent / fresh.length }; if (sent % 5 === 0) this.ui.state(); }); this.part = null;
      const dir = M.dir(id);
      if (!have.has('peaks')) for (const k of ['vocals', 'mix']) { const b = await P.read(`${dir}/peaks-${k}.bin`); if (b) { await C.up(id, 'peaks', await pipe(b, new CompressionStream('gzip'))); break; } }
      if (!have.has('thumb')) { const b = await P.read(`${dir}/thumb.jpg`); if (b) await C.up(id, 'thumb', new Uint8Array(b)); }
      const mm = freshest(p), [done, total, tried] = counts(p);
      if (r?.doc && theirs === mm && !this.differs(p, cloud)) { this.marks[id] = { rev: r.rev, mm }; return; } // облако уже такое же
      const row = { name: p.name.slice(0, 300), duration: p.duration, done, total, tried, names: p.characters.map(c => [c.name, c.color]).slice(0, 6), doc: await pack(docOf(p)) };
      const rev = await C.put(id, row, r?.rev || 0);
      if (rev == null) continue; // другое устройство успело раньше: объединяем заново
      this.marks[id] = { rev, mm }; const old = [...have].filter(k => !used.has(k)); await C.del(id, old).catch(() => {});
      if (!have.has('scene')) this.scene(p).catch(e => console.warn('Звук сцены не отправлен', e));
      return;
    }
    throw new Error('Проект меняется сразу на двух устройствах. Попробую ещё раз позже.');
  }
  /** Отличается ли облачная версия чем-то более свежим */
  changes(p, d) {
    const cmp = (a, b) => { const A = new Map(a.map(x => [x.id, x])); return b.some(y => !A.has(y.id) || newer(y, A.get(y.id))); };
    return cmp(p.segs, d.segs) || cmp(p.characters, d.chars) || cmp(p.sfx, d.sfx) || (d.gm || 1) > (p.gm || 1) || Object.entries(d.gone).some(([k, t]) => (p.gone?.[k] || 0) < t);
  }
  /** Есть ли здесь то, чего в облаке нет или что там старее */
  differs(p, d) { return p.segs.length !== d.segs.length || p.sfx.length !== d.sfx.length || p.characters.length !== d.chars.length || [[p.segs, d.segs], [p.characters, d.chars], [p.sfx, d.sfx]].some(([a, b]) => { const B = new Map(b.map(x => [x.id, x])); return a.some(x => !B.has(x.id) || newer(x, B.get(x.id))); }) || (p.gm || 1) > (d.gm || 1); }
  async fetch(id, tid) {
    const path = `${M.dir(id)}/cloud/${tid}.m4a`, b = await C.down(id, tid); await P.write(path, b);
    let peaks = ''; try { const a = await this.ui.decode(b.slice().buffer); peaks = b64(computePeaks(a.getChannelData(0), a.sampleRate).subarray(0, RATE * 120)); } catch (e) { console.warn('Запись не читается', tid, e); }
    return { path, peaks };
  }
  /** Звук фильма в 32 кбит/с: с ним можно озвучивать на устройстве, где фильма нет */
  async scene(p) {
    if (!P.isNative || !p.hasAudio || !/video\.mp4$/.test(p.video || '')) return;
    const out = `${M.dir(p.id)}/share/cloud.m4a`; if (!(await P.exists(out))) { await P.write(out + '.lock', ''); await P.ffmpeg(['-i', P.abs(p.video), '-vn', '-map', '0:a:0', '-ac', '1', '-af', 'aresample=async=1:first_pts=0', '-c:a', 'aac', '-b:a', '32k', '-movflags', '+faststart', '-f', 'mp4', P.abs(out + '.part')], p.duration); await P.move(out + '.part', out); await P.remove(out + '.lock'); }
    const b = await P.read(out); if (b && b.byteLength < 49e6) await C.up(p.id, 'scene', new Uint8Array(b)); await P.remove(out).catch(() => {});
  }

  /** Проект, которого на этом устройстве ещё нет. Фильм в облаке не хранится. */
  async bring(id, onProgress) {
    const r = await C.get(id); if (!r?.doc) throw new Error('Проекта в облаке уже нет.');
    const d = await open(r.doc), have = await C.files(id), p = M.newProject(id, d.name, d.duration), dir = M.dir(id), got = new Map();
    Object.assign(p, { hasAudio: d.hasAudio, ver: d.ver, an: d.an, video: null, mix: d.mix, gm: d.gm });
    const list = needs(p, d); let n = 0; await pool(list, async tid => { if (have.has(tid)) got.set(tid, await this.fetch(id, tid)); onProgress(++n / (list.length + 1)); });
    if (have.has('peaks')) await P.write(`${dir}/peaks-mix.bin`, await pipe(await C.down(id, 'peaks'), new DecompressionStream('gzip')));
    if (have.has('thumb')) await P.write(`${dir}/thumb.jpg`, await C.down(id, 'thumb'));
    merge(p, d, got); await M.saveProject(p); this.marks[id] = { rev: r.rev, mm: freshest(p) }; await this.keep(); return p;
  }
  async bringScene(p) { const path = `${M.dir(p.id)}/scene.m4a`; await P.write(path, await C.down(p.id, 'scene')); return path; }
  async hasScene(id) { return !!C.user() && (await C.files(id)).has('scene'); }
  /** Убрать из облака: метка остаётся, чтобы другие устройства не вернули проект обратно */
  async remove(id) {
    for (let i = 0; i < 3; i++) { const r = await C.get(id); if (!r) return; if (await C.put(id, { deleted: true, doc: null }, r.rev) != null) { await C.del(id, [...await C.files(id)]); delete this.marks[id]; await this.keep(); return; } }
  }
}
export function counts(p) { let a = 0, b = 0, t = 0; for (const s of p.segs) if (s.dub) { b++; if (s.take) a++; else if (s.try) t++; } return [a, b, t]; }

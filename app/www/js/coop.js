// Совместная озвучка: комната, роли, обмен дублями по сети и файлом .dubpack.
// Хозяин комнаты («host») отвечает за список реплик и роли, каждый — за свои записи.
// Обе стороны раз в несколько секунд говорят, что у них есть; недостающее второй скачивает сам.
// Поэтому обрыв связи ничего не ломает: после него докачивается только то, чего не хватает.
import * as P from './platform.js';
import * as M from './model.js';
import { uid, debounce, diskText } from './util.js';
import { computePeaks, RATE } from './peaks.js';
import { Link, newCode, newKeys } from './link.js';
import { newDraft, pick, pass, ownerOf, other, freeRoles } from './draft.js';
import { tidOf } from './marks.js';
import { writeZip, listZip, unzip } from './zip.js';

const CHUNK = 48000, RELAY_MAX = 8e6;        // через релей идут только лёгкие файлы
export const SHORT = 20 * 60;                // до 20 минут картинка уходит другу сама
const PIC_RATE = 29000;                      // байт в секунду у лёгкой копии
export const picSize = p => p.duration * PIC_RATE;
const json = x => new TextEncoder().encode(JSON.stringify(x)), parse = b => JSON.parse(new TextDecoder().decode(b));
const through = async (b, s) => new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(s)).arrayBuffer());
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------- правила, общие для экрана и обмена ----------
export const me = p => p.room.role;
export const owner = (p, s) => ownerOf(p.room.draft, s);
export const takeBy = s => s.take ? s.take.by || 'host' : null;
/** Готова ли реплика: записана тем, кому она досталась */
export const ready = (p, s) => { const o = owner(p, s); return !!o && takeBy(s) === o; };
export function progress(p) {
  const r = { host: [0, 0], guest: [0, 0] };
  for (const s of p.segs) { const o = owner(p, s); if (o) { r[o][1]++; if (takeBy(s) === o) r[o][0]++; } }
  return r;
}
export const friendName = p => p.room.friend || 'Друг';
/** Герои, у которых есть реплики */
export const cast = p => { const n = new Map(); for (const s of p.segs) n.set(s.ch, (n.get(s.ch) || 0) + 1); return p.characters.filter(c => n.has(c.id)).map(c => ({ ...c, n: n.get(c.id) })).sort((a, b) => (a.name === M.NONAME) - (b.name === M.NONAME) || b.n - a.n); };

/** Мои записи и эффекты одним списком: ключ → строка */
function myRows(p) {
  const w = me(p), out = new Map();
  for (const s of p.segs) if (s.take && takeBy(s) === w) out.set('t:' + s.id, { k: 't', id: s.id, tid: tidOf(s.take), d: +s.take.dur.toFixed(4), o: +s.take.offset.toFixed(4), g: s.take.gain ?? 1 });
  for (const x of p.sfx) if ((x.by || 'host') === w) out.set('x:' + x.id, { k: 'x', id: x.id, tid: tidOf(x), d: +x.dur.toFixed(4), o: +x.t.toFixed(4), g: x.gain, n: x.name });
  return out;
}
function infoOf(p) {
  return { name: p.name, duration: p.duration, chars: p.characters.map(c => [c.id, c.name, c.color]), segs: p.segs.map(s => [s.id, s.t0, s.t1, s.text, s.ch, s.box || 0]) };
}
function applyInfo(p, i) {
  const old = new Map(p.segs.map(s => [s.id, s])), w = me(p);
  p.name = i.name; p.duration = i.duration; p.characters = i.chars.map(([id, name, color]) => ({ id, name, color, how: '' }));
  p.segs = i.segs.map(([id, t0, t1, text, ch, box]) => {
    const s = old.get(id) || { id, take: null, dub: false };
    if (s.take && takeBy(s) === w) s.take.offset += s.t0 - t0; // реплику подвинули: запись остаётся на месте
    return Object.assign(s, { t0, t1, text, ch, box: box || null });
  });
}
const setDub = p => { for (const s of p.segs) s.dub = !!owner(p, s); };

const jobs = new Map();
/** Запись в лёгком виде: AAC 160 кбит/с, около 20 КБ на секунду. Возвращает путь. */
export async function lightTake(p, src) {
  if (/\.m4a$/.test(src.path)) return src.path; // уже сжата: пришла от друга или с другого устройства
  const out = `${M.dir(p.id)}/send/${tidOf(src)}.m4a`;
  if (!jobs.has(out)) jobs.set(out, (async () => {
    if (await P.exists(out)) return;
    await P.write(out + '.lock', ''); // создаёт папку: FFmpeg сам этого не делает
    await P.ffmpeg(['-i', P.abs(src.path), '-vn', '-c:a', 'aac', '-b:a', '160k', '-f', 'mp4', P.abs(out + '.part')], src.dur); await P.move(out + '.part', out); await P.remove(out + '.lock');
  })().finally(() => jobs.delete(out)));
  await jobs.get(out); return out;
}

export class Coop {
  /** ui: { settings, toast, changed(p), line(s), refresh(), draw(), opened(p), scene(p), dropFile, forget, decode(buf), busyLine() } */
  constructor(ui) {
    this.ui = ui; this.p = null; this.link = null; this.asks = new Map(); this.q = 0; this.brokers = undefined;
    this.soon = debounce(() => this.publish(), 500); this.say = debounce(() => this.hello(), 60);
    let left = 0; document.addEventListener('visibilitychange', () => { if (document.hidden) left = Date.now(); else if (this.link && Date.now() - left > 4000) this.link.wake(); });
  }
  get r() { return this.p?.room; }
  get online() { return !!this.link?.online; }

  // ---------- комната ----------
  /** Новая комната в готовом проекте. withCode = false — обмен только файлами */
  async create(p, withCode) {
    p.room = { id: uid(), tag: uid().slice(-5), role: 'host', code: withCode ? newCode() : null, keys: withCode ? await newKeys() : null, peer: null, friend: '', draft: newDraft(!withCode), ver: 1, rev: 1, peerRev: 0, peerRows: {} };
    setDub(p); await M.saveProject(p); this.attach(p);
  }
  /** Комната по файлам получает код: можно продолжить по сети */
  async addCode() { const r = this.r; this.stop(); r.code = newCode(); r.keys = await newKeys(); r.peer = null; r.draft.free = false; if (!r.draft.turn) r.draft.turn = 'host'; await M.saveProject(this.p); const p = this.p; this.p = null; this.attach(p); }

  /** Войти по коду. Проект создаётся, как только хозяин ответил. */
  async join(code, signal) {
    const known = (await M.loadIndex()).find(x => x.room?.code === code && x.room.role === 'guest');
    if (known) return M.loadProject(known.id);
    this.detach(); const keys = await newKeys();
    return new Promise((ok, no) => {
      const end = e => { clearTimeout(t); link.close(); if (this.link === link) this.link = null; no(e); };
      const t = setTimeout(() => end(new Error(link.net ? 'Комната с таким кодом не отвечает. Проверьте цифры и попросите друга держать экран с кодом открытым.' : 'Нет связи с сервером обмена. Проверьте интернет или обменяйтесь файлом .dubpack.')), 30000);
      signal?.addEventListener('abort', () => end(new Error('')));
      const link = this.link = this.connect({ role: 'guest', code, keys, onFull: () => end(new Error('В этой комнате уже двое. Попросите друга создать новый код.')), onPeer: async (peer, i) => {
        clearTimeout(t);
        const p = M.newProject(uid(), i.name, i.duration); p.hasAudio = true; p.an = { status: 'done', n: 0 }; p.video = null;
        p.room = { id: i.id, tag: i.tag, role: 'guest', code, keys, peer, friend: i.nick || '', draft: newDraft(), ver: 0, rev: 1, peerRev: 0, peerRows: {} };
        p.ver = i.pv; this.p = p; this.begin(); ok(p); await M.saveProject(p).catch(no);
      } });
    });
  }
  connect(o) {
    return new Link({ ...o, brokers: this.brokers, ice: this.ice, info: () => ({ nick: this.ui.settings.nick || '', ...(o.role === 'host' && { id: this.r.id, tag: this.r.tag, name: this.p.name, duration: this.p.duration, pv: this.p.ver }) }),
      onMessage: (m, b) => { try { this.got(m, b); } catch (e) { console.warn('Сообщение друга не разобрано', m.t, e); } }, onState: () => { if (this.online && !this.wasOnline) this.hello(); this.wasOnline = this.online; this.kick(); this.ui.draw(); } });
  }
  /** Открыли проект с комнатой: держим связь, пока он открыт */
  attach(p) {
    if (this.p === p) return;
    this.detach(); if (!p.room) return;
    this.p = p; p.room.rev++; // после перезапуска друг сверит список записей целиком
    if (p.room.code) this.link = this.connect({ role: me(p), code: p.room.code, keys: p.room.keys, peer: p.room.peer, onPeer: (peer, i) => { this.r.peer = peer; this.r.friend = i?.nick || ''; this.store(); this.hello(); this.ui.toast(`${friendName(this.p)} в комнате`); this.prepare(); this.ui.draw(); }, onFull: () => this.ui.toast('Комната закрыта: друг создал новый код.') });
    this.begin();
  }
  begin() {
    this.snap = myRows(this.p); this.infoSig = JSON.stringify(infoOf(this.p)); this.info = null; this.files = {}; this.theirs = {}; this.asked = 0; this.pic = null; this.at = null;
    const my = this.token = {}; clearInterval(this.timer); this.timer = setInterval(() => this.hello(), 4000);
    this.lanes = {}; if (this.link) { this.lane('small', my); this.lane('big', my); }
    if (this.r.peer) this.prepare();
    this.store();
  }
  stop() { this.soon.flush(); this.store.flush(); this.token = null; clearInterval(this.timer); this.link?.close(); this.link = null; for (const a of this.asks.values()) a.no(new Error('Комната закрыта')); this.asks.clear(); }
  detach() { if (!this.p && !this.link) return; this.stop(); this.p = null; this.wasOnline = false; }
  async leave() {
    const p = this.p; this.link?.send({ t: 'bye' }, null, true); await sleep(200); this.detach();
    p.room = null; for (const s of p.segs) s.dub = true;
    for (const d of ['send', 'share']) await P.remove(`${M.dir(p.id)}/${d}`).catch(() => {});
    await M.saveProject(p);
  }
  store = debounce(() => { if (this.p) M.saveProject(this.p).catch(e => this.ui.toast('Проект не сохранился: ' + diskText(e))); }, 400);

  // ---------- роли ----------
  act(t, ids) {
    const d = this.r.draft, all = cast(this.p).map(c => c.id);
    if (me(this.p) === 'host' || d.free) { this.apply(me(this.p), t, ids, all); return; }
    this.pending = { t, ids, rev: d.rev }; this.link?.send(this.pending, null, true); this.ui.draw();
  }
  apply(who, t, ids, all = cast(this.p).map(c => c.id)) {
    const d = this.r.draft; let ok = false;
    if (t === 'pick') ok = pick(d, who, ids, all); else if (t === 'pass') ok = pass(d, who, all); else if (t === 'start' && !d.started) { d.started = true; d.rev++; ok = true; }
    if (ok) this.drafted();
    return ok;
  }
  drafted() { setDub(this.p); this.store(); this.say(); this.ui.changed(this.p); this.ui.draw(); }
  /** Снять роли, чтобы распределить заново. Записи остаются в проекте. */
  redraft() { const d = this.r.draft; this.r.draft = { ...newDraft(d.free), rev: d.rev + 1 }; this.drafted(); }

  // ---------- что у меня есть ----------
  hello() {
    const r = this.r; if (!this.link?.key || !r) return;
    const m = { t: 'hello', nick: this.ui.settings.nick || '', rows: r.rev, at: this.ui.busyLine() };
    if (r.role === 'host') Object.assign(m, { draft: r.draft, ver: r.ver, files: this.files }); else { m.film = !!r.film; m.scene = !!this.p.video; if (this.pending) this.link.send(this.pending, null, true); }
    this.link.send(m, null, true);
  }
  /** Вызывать после любой правки: сравниваем с тем, что уже объявлено */
  changed() { if (this.p) this.soon(); }
  publish() {
    const p = this.p; if (!p?.room) return; const r = p.room;
    if (r.role === 'host') { const sig = JSON.stringify(infoOf(p)); if (sig !== this.infoSig) { this.infoSig = sig; this.info = null; r.ver++; this.say(); this.store(); } }
    const now = myRows(p), set = [], del = [];
    for (const [k, x] of now) if (JSON.stringify(x) !== JSON.stringify(this.snap.get(k))) set.push(x);
    for (const [k, x] of this.snap) if (now.get(k)?.tid !== x.tid) { if (!now.has(k)) del.push(k); P.remove(`${M.dir(p.id)}/send/${x.tid}.m4a`).catch(() => {}); }
    if (!set.length && !del.length) return;
    this.snap = now; const from = r.rev++; this.store();
    this.link?.send({ t: 'delta', from, to: r.rev, set, del });
  }

  // ---------- сообщения ----------
  got(m, bin) {
    const r = this.r; if (!r) return; const p = this.p;
    if (m.t === 'data') { const a = this.asks.get(m.q); if (a) { this.asks.delete(m.q); clearTimeout(a.t); a.ok({ ...m, bin }); } return; }
    if (m.t === 'get') return this.serve(m);
    if (m.t === 'rows?') return this.link.send({ t: 'rows', rev: r.rev, all: [...this.snap.values()] });
    if (m.t === 'rows') { this.accept(m.all, m.rev); return; }
    if (m.t === 'delta') {
      if (m.from !== r.peerRev) return this.askRows();
      for (const k of m.del) delete r.peerRows[k]; for (const x of m.set) r.peerRows[`${x.k}:${x.id}`] = x;
      r.peerRev = m.to; this.settle(); return;
    }
    if (m.t === 'bye') { this.ui.toast(`${friendName(p)} больше не в комнате. Записи остались в проекте.`); this.link.last = 0; this.ui.draw(); return; }
    if (m.t === 'pic' && r.role === 'host') { this.prepare(true); return; }
    if (['pick', 'pass', 'start'].includes(m.t) && r.role === 'host') { if (m.rev !== r.draft.rev || !this.apply('guest', m.t, m.ids)) this.say(); return; }
    if (m.t !== 'hello') return;
    if ((m.nick || '') !== r.friend) { r.friend = m.nick || ''; this.store(); this.ui.refresh(); this.ui.draw(); }
    if (m.at !== this.at) { const was = this.at; this.at = m.at; for (const id of [was, m.at]) { const s = id && p.segs.find(x => x.id === id); if (s) this.ui.line(s); } }
    if (m.rows !== r.peerRev) this.askRows();
    if (r.role === 'guest') {
      const old = r.draft, news = JSON.stringify(old) !== JSON.stringify(m.draft);
      this.theirs = m.files || {}; this.hostVer = m.ver;
      if (news) { r.draft = m.draft; this.pending = null; setDub(p); this.store(); this.ui.changed(p); if (m.draft.started && !old.started) this.ui.started?.(); }
      this.kick(); this.ui.draw();
    } else { this.guestScene = m.scene; if (m.film !== this.guestFilm) { this.guestFilm = m.film; this.ui.draw(); } }
  }
  askRows() { if (Date.now() - this.asked > 2500) { this.asked = Date.now(); this.link?.send({ t: 'rows?' }); } }
  accept(all, rev) { const r = this.r; r.peerRows = Object.fromEntries(all.map(x => [`${x.k}:${x.id}`, x])); r.peerRev = rev; return this.settle(); }

  // ---------- записи друга ----------
  file(tid) { return `${M.dir(this.p.id)}/friend/${tid}.m4a`; }
  /** Привести проект к списку друга; чего нет на диске — поставить в очередь на загрузку */
  settle() {
    const p = this.p, r = this.r, peer = other(r.role), at = new Map(p.segs.map(s => [s.id, s])), need = []; let edits = false; const lines = [];
    const gone = path => { this.ui.forget(path); this.ui.dropFile(path); };
    for (const s of p.segs) if (s.take && s.take.by === peer && !r.peerRows['t:' + s.id]) { gone(s.take.path); s.take = null; edits = true; lines.push(s); }
    p.sfx = p.sfx.filter(x => { if (x.by !== peer || r.peerRows['x:' + x.id]) return true; gone(x.path); edits = true; return false; });
    for (const x of Object.values(r.peerRows)) {
      if (x.k === 't') {
        const s = at.get(x.id); if (!s || (s.take && takeBy(s) === r.role && owner(p, s) !== peer)) continue;
        if (s.take?.tid !== x.tid) need.push(x);
        else if (s.take.offset !== x.o || s.take.gain !== x.g) { s.take.offset = x.o; s.take.gain = x.g; edits = true; }
      } else {
        const f = p.sfx.find(q => q.id === x.id);
        if (!f || f.tid !== x.tid) need.push(x); else if (f.t !== x.o || f.gain !== x.g) { f.t = x.o; f.gain = x.g; edits = true; }
      }
    }
    this.need = need; if (edits) { this.store(); this.ui.changed(p); for (const s of lines) this.ui.line(s); }
    this.kick();
  }
  /** Файл уже на диске: поставить запись на место */
  async place(x) {
    const p = this.p, peer = other(this.r.role), path = this.file(x.tid), live = this.r.peerRows[`${x.k}:${x.id}`];
    if (!live || live.tid !== x.tid) return; // пока качали, друг перезаписал
    if (x.k === 'x') { p.sfx = p.sfx.filter(q => q.id !== x.id); p.sfx.push({ id: x.id, tid: x.tid, by: peer, name: x.n || 'Эффект', path, t: live.o, dur: x.d, gain: live.g }); }
    else {
      const b = await this.ui.decode(await P.read(path)), s = p.segs.find(q => q.id === x.id); if (!s) return;
      const pk = computePeaks(b.getChannelData(0), b.sampleRate).subarray(0, RATE * 120), old = s.take;
      s.take = { path, tid: x.tid, by: peer, dur: x.d, offset: live.o, gain: live.g, peaks: btoa(String.fromCharCode(...pk)) }; s.dub = !!owner(p, s);
      if (old) { this.ui.forget(old.path); this.ui.dropFile(old.path); }
      this.ui.line(s);
    }
    this.store(); this.ui.changed(p);
  }

  // ---------- загрузка ----------
  kick() { for (const f of Object.values(this.lanes || {})) f?.(); }
  async lane(name, my) {
    while (this.token === my) {
      let did = false;
      try { if (this.link?.key) did = await (name === 'small' ? this.small() : this.big()); } catch (e) { if (this.token !== my) return; console.warn('Загрузка прервалась:', e.message); await sleep(1500); did = true; }
      if (!did && this.token === my) await new Promise(ok => { this.lanes[name] = ok; setTimeout(ok, 5000); });
    }
  }
  async small() {
    const p = this.p, r = this.r, d = M.dir(p.id);
    if (r.role === 'guest' && this.hostVer && r.ver !== this.hostVer) {
      const ver = this.hostVer, i = parse(await through(await this.pull('info'), new DecompressionStream('gzip')));
      applyInfo(p, i); setDub(p); r.ver = ver; this.settle(); this.store(); this.ui.refresh(); this.ui.draw(); return true;
    }
    if (r.role === 'guest' && !r.peaks && this.theirs.peaks) { await P.write(`${d}/peaks-mix.bin`, await this.pull('peaks')); r.peaks = true; this.store(); this.ui.scene(p); return true; }
    const x = this.need?.shift(); if (!x) return false;
    try { if (!(await P.exists(this.file(x.tid)))) await P.write(this.file(x.tid), await this.pull('f:' + x.tid)); await this.place(x); }
    catch (e) { this.need?.push(x); throw e; }
    this.ui.draw(); return true;
  }
  async big() {
    const p = this.p, r = this.r; if (r.role !== 'guest' || r.film || !this.online) return false;
    const pic = this.theirs.picture?.size && r.scene !== 'mp4', k = pic && p.video ? 'picture' : this.theirs.sound?.size && !p.video ? 'sound' : pic ? 'picture' : null;
    if (!k) return false;
    const size = this.theirs[k].size, ext = k === 'sound' ? 'm4a' : 'mp4', path = `${M.dir(p.id)}/scene-${r.tag}.${ext}`;
    if (!this.link.direct && size > RELAY_MAX) { this.slow = true; this.ui.draw(); await sleep(1500); return true; }
    this.slow = false; await this.pull(k, path + '.part', x => { const was = Math.floor((this.load?.x ?? -1) * 100); this.load = { k, x }; if (Math.floor(x * 100) !== was) this.ui.draw(); }); this.load = null;
    if (r.film) { await P.remove(path + '.part').catch(() => {}); return true; }
    await P.move(path + '.part', path); this.setScene(path, ext); return true;
  }
  setScene(path, ext) {
    const p = this.p, old = p.video; p.video = path; this.r.scene = ext; this.store(); this.hello();
    this.ui.scene(p, old !== path && old); this.ui.draw();
  }
  ask(k, from) {
    const q = ++this.q;
    return new Promise((ok, no) => { this.asks.set(q, { ok, no, t: setTimeout(() => { this.asks.delete(q); no(new Error('друг не ответил')); }, k[0] === 'f' && !from ? 25000 : 10000) }); this.link.send({ t: 'get', q, k, from }); });
  }
  /** Скачать файл друга: в память или на диск с продолжением */
  async pull(k, dest, onProgress) {
    let at = dest ? await P.size(dest) : 0; const link = this.link, head = await this.ask(k, at);
    if (head.none) throw new Error(`у друга нет ${k}`);
    if (at > head.size) { await P.remove(dest); throw new Error('начинаю заново'); }
    const size = head.size, hold = []; let held = 0, next = at + head.bin.length; const fly = [];
    const all = dest ? null : new Uint8Array(size);
    const take = async b => { if (all) { all.set(b, at); at += b.length; } else { hold.push(b); held += b.length; at += b.length; if (held > 1 << 20 || at === size) await flush(); } onProgress?.(at / size); };
    const flush = async () => { const b = new Uint8Array(held); let o = 0; for (const x of hold) { b.set(x, o); o += x.length; } hold.length = held = 0; await P.append(dest, b, false); };
    await take(head.bin);
    while (at < size) {
      if (this.link !== link || !link) throw new Error('связь закрыта');
      while (next < size && fly.length < (link.direct ? 16 : 3)) { const from = next; fly.push([from, this.ask(k, from).catch(e => e)]); next += CHUNK; }
      const [from, w] = fly.shift(); let a = await w;
      for (let i = 0; a instanceof Error || a.none; i++) { if (i > 3 || a.none) { if (!all && held) await flush(); throw a instanceof Error ? a : new Error('файл исчез'); } a = await this.ask(k, from).catch(e => e); }
      await take(a.bin);
    }
    return all;
  }

  // ---------- отдача ----------
  async serve({ q, k, from }) {
    const link = this.link; let size = 0, bin = null;
    try {
      const mem = k === 'info' ? this.r.role === 'host' && (this.info ??= await through(json(infoOf(this.p)), new CompressionStream('gzip'))) : null;
      if (mem) { size = mem.length; bin = mem.subarray(from, from + CHUNK); }
      else {
        const path = k === 'peaks' ? await this.peaksPath() : k === 'sound' || k === 'picture' ? this.files[k]?.size && this.sharePath(k) : k.startsWith('f:') ? await this.packed(k.slice(2)) : null;
        if (path) { size = this.sizes?.get(path) ?? await P.size(path); (this.sizes ??= new Map()).set(path, size); bin = from >= size ? new Uint8Array(0) : await this.ahead(path, from, Math.min(CHUNK, size - from), size); }
      }
    } catch (e) { console.warn('Не удалось отдать', k, e); }
    if (link === this.link) link?.send(bin ? { t: 'data', q, size } : { t: 'data', q, none: 1 }, bin);
  }
  /** Читаем с диска по мегабайту, отдаём по кусочку */
  async ahead(path, from, len, size) {
    const c = this.cache; if (c?.path === path && from >= c.from && from + len <= c.from + c.len) return (await c.b).subarray(from - c.from, from - c.from + len);
    const n = Math.min(1 << 20, size - from); this.cache = { path, from, len: n, b: P.readPart(path, from, n) };
    return (await this.cache.b).subarray(0, len);
  }
  async peaksPath() { const d = M.dir(this.p.id); for (const k of this.p.stems ? ['vocals', 'mix'] : ['mix']) if (await P.exists(`${d}/peaks-${k}.bin`)) return `${d}/peaks-${k}.bin`; return null; }
  sharePath(k) { return `${M.dir(this.p.id)}/share/${k}-${this.r.tag}.${k === 'sound' ? 'm4a' : 'mp4'}`; }
  async packed(tid) {
    const p = this.p, src = p.segs.find(s => s.take && takeBy(s) === me(p) && tidOf(s.take) === tid)?.take || p.sfx.find(x => (x.by || 'host') === me(p) && tidOf(x) === tid);
    if (!src) return null; if (!P.isNative) return src.path;
    return lightTake(p, src);
  }
  /** Лёгкая копия сцены для друга: сначала звук, потом картинка */
  async prepare(wantPic) {
    const p = this.p, r = this.r; if (r?.role !== 'host') return; if (wantPic) this.pic = true;
    if (await this.peaksPath() && this.p === p) this.files.peaks = 1;
    if (!P.isNative) this.files.sound = { error: 1 }; // в браузере копию сцены сделать нечем
    this.say(); if (this.preparing || !P.isNative) return; this.preparing = true;
    try {
      if (p.hasAudio) await this.make('sound', p);
      if (this.p === p && !this.guestFilm && (this.pic || p.duration <= SHORT)) await this.make('picture', p);
    } finally { this.preparing = false; }
    if (this.p && this.p !== p) return this.prepare();
    if (this.p === p && this.pic && !this.files.picture && !this.guestFilm) return this.prepare();
  }
  async make(k, p, onProgress) {
    const out = this.sharePath(k), f = this.files, set = x => { if (this.p === p) { f[k] = x; this.say(); this.ui.draw(); } };
    if (await P.exists(out)) return set({ size: await P.size(out) });
    let at = 0; const step = x => { onProgress?.(x); if (x - at > 0.02) { at = x; set({ p: +x.toFixed(2) }); } };
    try {
      set({ p: 0 }); await P.write(out + '.lock', '');
      const sound = ['-ac', '1', '-af', 'aresample=async=1:first_pts=0', '-c:a', 'aac', '-b:a', '48k'];
      if (k === 'sound') await P.ffmpeg(['-i', P.abs(p.video), '-vn', '-map', '0:a:0', ...sound, '-movflags', '+faststart', '-f', 'mp4', P.abs(out + '.part')], p.duration, step);
      else {
        if (await P.freeSpace() < picSize(p) * 2.2 + 1e8) throw new Error('мало места на телефоне');
        const v = (await P.probe(p.video)).streams.find(s => s.codec_type === 'video'), turn = Math.abs(v.side_data_list?.find(x => x.rotation != null)?.rotation || 0) % 180 === 90, ar = turn ? v.height / v.width : v.width / v.height;
        const n = x => Math.max(16, Math.round(x / 16) * 16), [w, hh] = ar >= 1 ? [n(240 * ar), 240] : [240, n(240 / ar)];
const pic = out + '.pic.mp4'; await P.lightCopy(p.video, pic, w, hh, p.duration, x => step(x * 0.97));
        // Звук уже готов: он уходит другу первым.
        const snd = p.hasAudio && await P.exists(this.sharePath('sound')) ? ['-i', P.abs(this.sharePath('sound'))] : p.hasAudio ? ['-i', P.abs(p.video)] : [];
        await P.ffmpeg(['-i', P.abs(pic), ...snd, '-map', '0:v:0', ...(p.hasAudio ? ['-map', '1:a:0'] : []), '-c:v', 'copy', ...(p.hasAudio ? /sound-/.test(snd[1]) ? ['-c:a', 'copy'] : sound : []), '-movflags', '+faststart', '-f', 'mp4', P.abs(out + '.part')], 0);
        await P.remove(pic);
      }
      await P.move(out + '.part', out); await P.remove(out + '.lock'); set({ size: await P.size(out) });
    } catch (e) { console.warn('Копия для друга не вышла', k, e); set({ error: 1 }); if (onProgress) throw e; }
  }
  /** Друг открыл тот же фильм у себя */
  useFilm(video) { const p = this.p, old = p.video; this.r.film = true; this.load = null; this.r.scene = null; p.video = video; this.store(); this.hello(); this.ui.scene(p, old !== video && old); }
  wantPicture() { this.askedPic = true; this.link?.send({ t: 'pic' }, null, true); this.ui.draw(); }

  // ---------- файл .dubpack ----------
  /** Собрать файл для друга. scene: 'mp4' | 'm4a' | null. Возвращает путь. */
  async pack(scene, onProgress) {
    const p = this.p, r = this.r; this.publish();
    const rows = [...myRows(p).values()], head = { format: 'dubpack', v: 1, from: r.role, room: { id: r.id, tag: r.tag, draft: r.draft, ver: r.ver, nick: this.ui.settings.nick || '', pv: p.ver }, rev: r.rev, rows, scene, info: r.role === 'host' ? infoOf(p) : null };
    const files = [{ name: 'pack.json', data: json(head) }];
    if (r.role === 'host') {
      const pk = await this.peaksPath(); if (pk) files.push({ name: 'peaks.bin', path: pk });
      if (scene) { const k = scene === 'mp4' ? 'picture' : 'sound'; onProgress('Готовлю копию сцены', 0); await this.make(k, p, x => onProgress('Готовлю копию сцены', x)); files.push({ name: 'scene.' + scene, path: this.sharePath(k) }); }
    }
    for (const [i, x] of rows.entries()) { onProgress('Собираю записи', i / rows.length); const path = await this.packed(x.tid); if (path) files.push({ name: `f/${x.tid}.m4a`, path }); }
    const out = `share/${(p.name.replace(/[^\p{L}\p{N} ._-]+/gu, ' ').trim().slice(0, 60) || 'DubLab')} - ${r.role === 'host' ? 'для друга' : 'мои записи'}.dubpack`;
    await P.remove('share').catch(() => {}); await writeZip(out, files, x => onProgress('Собираю файл', x));
    return out;
  }
  /** Принять файл друга. Возвращает { p, count, fresh } */
  async unpack(path, onProgress) {
    const zip = await listZip(path), h = zip.get('pack.json'); if (!h) throw new Error('Это не файл DubLab.');
    const j = parse(await unzip(path, h)); if (j.format !== 'dubpack') throw new Error('Это не файл DubLab.');
    if (j.v > 1) throw new Error('Файл сделан в более новой версии DubLab. Обновите приложение.');
    const role = other(j.from), row = (await M.loadIndex()).find(x => x.room?.id === j.room.id && x.room.role === role), own = (await M.loadIndex()).find(x => x.room?.id === j.room.id && x.room.role === j.from);
    if (!row && own) throw new Error('Это ваш собственный файл. Отправьте его другу, а сюда откройте его ответ.');
    if (!row && role === 'host') throw new Error('Это записи к проекту, которого нет на этом телефоне.');
    this.detach(); let p, fresh = !row;
    if (row) p = await M.loadProject(row.id);
    else {
      p = M.newProject(uid(), j.info.name, j.info.duration); p.hasAudio = true; p.an = { status: 'done', n: 0 }; p.ver = j.room.pv; p.video = null;
      p.room = { id: j.room.id, tag: j.room.tag, role, code: null, keys: null, peer: null, friend: j.room.nick, draft: { ...newDraft(true), roles: {} }, ver: 0, rev: 1, peerRev: 0, peerRows: {} };
    }
    const r = p.room, d = M.dir(p.id); r.friend = j.room.nick || r.friend;
    if (j.rev < r.peerRev) throw new Error('Этот файл старее того, что уже в проекте. Попросите друга отправить свежий.');
    if (role === 'guest') {
      applyInfo(p, j.info); r.ver = j.room.ver;
      if (zip.has('peaks.bin') && !r.film) { await unzip(path, zip.get('peaks.bin'), `${d}/peaks-mix.bin`); r.peaks = true; }
      if (j.scene && !r.film && !(p.video && r.scene === 'mp4')) { const f = `${d}/scene-${j.room.tag}.${j.scene}`; await unzip(path, zip.get('scene.' + j.scene), f, x => onProgress('Открываю сцену', x)); if (p.video && p.video !== f) await P.remove(p.video); p.video = f; r.scene = j.scene; }
    }
    // Роли: у хозяина первое слово, остальное — кто что взял
    const h1 = role === 'guest' ? j.room.draft.roles : r.draft.roles, g1 = role === 'guest' ? r.draft.roles : j.room.draft.roles, roles = {};
    for (const [id, w] of Object.entries(g1)) if (w === 'guest') roles[id] = w; for (const [id, w] of Object.entries(h1)) if (w === 'host') roles[id] = w;
    r.draft.roles = roles; r.draft.rev++; if (r.draft.turn && !freeRoles(r.draft, cast(p).map(c => c.id)).length) r.draft.turn = null; setDub(p);
    this.p = p; let count = 0;
    try {
      r.peerRows = Object.fromEntries(j.rows.map(x => [`${x.k}:${x.id}`, x])); r.peerRev = j.rev; this.settle(); const need = this.need;
      for (const [i, x] of need.entries()) { const f = zip.get(`f/${x.tid}.m4a`); if (!f) continue; onProgress('Добавляю записи', i / need.length); await unzip(path, f, this.file(x.tid)); await this.place(x); if (x.k === 't') count++; }
      await M.saveProject(p);
    } finally { this.p = null; }
    return { p, count, fresh };
  }
}

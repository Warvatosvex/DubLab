import * as P from './platform.js';
import { h, $, fmt, plural, debounce, uid, clamp, PALETTE, encodeWav } from './util.js';
import { Peaks, computePeaks, splitByPauses } from './peaks.js';
import * as M from './model.js';
import { Engine } from './engine.js';
import { Timeline } from './timeline.js';
import { Recorder } from './recorder.js';
import { Booth, saveTake } from './booth.js';
import { importVideo, peaksFrom, thumbOf } from './media.js';
import { parseSubtitles, decodeText } from './subtitles.js';
import { readState, readAnalysis, applyAnalysis, upgrade, VERSION } from './analysis.js';
import { buildMixdown } from './mixdown.js';
import { VirtualList } from './list.js';
import { coopUi } from './coop-ui.js';
import { me, owner, ready, takeBy, friendName } from './coop.js';

const settings = { latency: 0, monitor: false, denoise: false };
const saveSettings = () => P.write('settings.json', JSON.stringify(settings));

let p = null;             // открытый проект
let filter = null;        // id персонажа в фильтре
let sel = null;           // id выбранной реплики
let peaks = {};           // mix | bg | vocals
let lastNow = null;       // реплика, которая звучит сейчас
let busy = null;          // идёт долгая работа, «Назад» её не закрывает
const video = $('#video'), engine = new Engine(video);
const recorder = { get r() { return this._r ??= new Recorder(engine.ctx); } };
const save = debounce(() => p && M.saveProject(p).catch(e => toast('Проект не сохранился: ' + e.message)), 500);

// ---------- панели и сообщения ----------
let toastId;
function toast(text) {
  const t = $('#toast'); t.textContent = text; t.hidden = false;
  clearTimeout(toastId); toastId = setTimeout(() => t.hidden = true, 3500 + text.length * 30);
}
function sheet(title, ...kids) {
  const box = h('div', { role: 'dialog', 'aria-label': title }, h('h2', {}, title), ...kids);
  $('#toast').hidden = true;
  const s = $('#sheet'); s.replaceChildren(box); s.hidden = false; return box;
}
const closeSheet = () => { $('#sheet').hidden = true; $('#sheet').replaceChildren(); };
$('#sheet').addEventListener('click', e => { if (e.target.id === 'sheet' && !busy) closeSheet(); });
const fail = e => { console.error(e); toast(e.message || String(e)); };
const guard = f => (...a) => Promise.resolve().then(() => f(...a)).catch(fail);
const btn = (text, f, cls = '') => h('button', { class: 'btn ' + cls, onclick: guard(f) }, text);
const range = (label, min, max, step, value, show, on, done) => {
  const out = h('output', {}, show(value));
  return h('label', { class: 'field' }, h('span', {}, label, out),
    h('input', { type: 'range', min, max, step, value, oninput: e => { out.textContent = show(+e.target.value); on(+e.target.value); }, onchange: () => done?.() }));
};
const pct = v => Math.round(v * 100) + '%';
function confirmSheet(title, text, yes, act, cls = 'rec') {
  sheet(title, h('p', { class: 'dim' }, text), h('div', { class: 'two' }, btn('Отмена', closeSheet), btn(yes, () => { closeSheet(); return act(); }, cls)));
}
function progressSheet(title, onCancel) {
  const s = h('p', { class: 'dim' }, ''), bar = h('i');
  sheet(title, s, h('div', { class: 'prog' }, bar), onCancel && btn('Отменить', onCancel, 'wide'));
  return (text, x) => { s.textContent = text + (x != null ? ` · ${Math.round(x * 100)}%` : ''); bar.style.width = (x ?? 0.03) * 100 + '%'; };
}

/** Кнопка «Назад» на телефоне. true — обработали сами. */
window.dublabBack = () => {
  if (busy) return true;
  if (!$('#sheet').hidden) { closeSheet(); return true; }
  if (!$('#booth').hidden) { booth.close(); return true; }
  if (aiming) { stopAim(); return true; }
  if (p && !$('#room').hidden) { guard(p.video && (me(p) === 'host' || p.room.draft.started) ? () => openEditor(p) : goHome)(); return true; }
  if (p || proc) { guard(goHome)(); return true; }
  return false;
};

// ---------- список проектов ----------
const screen = name => { for (const x of ['home', 'process', 'room', 'editor']) $('#' + x).hidden = x !== name; };
const runText = id => { const x = live.get(id); return x == null ? 'Обработка не закончена' : x >= 1 ? 'Почти готово, откройте' : `Анализирую видео · ${Math.floor((0.08 + 0.86 * x) * 100)}%`; };
async function goHome() {
  engine.pause(); await save.flush(); duo.coop.detach(); p = proc = null; P.keepAwake(false); sel = filter = null;
  video.removeAttribute('src'); video.load(); const home = $('#home'); screen('home');
  const list = await M.loadIndex();
  for (const x of list) if (x.run && !live.has(x.id)) { const st = await readState(x.id); if (st?.progress) live.set(x.id, st.done ? 1 : st.progress); }
  const rows = await Promise.all(list.map(async x => {
    const u = await P.exists(`${M.dir(x.id)}/thumb.jpg`) ? await P.url(`${M.dir(x.id)}/thumb.jpg`, x.updated) : null;
    return h('div', { class: 'proj' },
      h('button', { onclick: guard(() => openProject(x.id)) }, u ? h('img', { src: u, alt: '' }) : h('div', { class: 'ph' }),
        h('div', { style: 'min-width:0' }, h('b', {}, x.name),
          h('div', { class: 'dim small', 'data-run': x.run || exports.has(x.id) ? x.id : null }, exports.has(x.id) ? exportText(x.id) : x.run ? runText(x.id) : `${x.room ? `С другом${x.room.friend ? ` (${x.room.friend})` : ''} · ` : ''}${fmt(x.duration)} · ${x.lines ? x.dubbed ? `озвучено ${x.dubbed} из ${x.lines}` : plural(x.lines, 'реплика', 'реплики', 'реплик') : 'без реплик'}`),
          h('div', { class: 'names' }, x.names.map(([n, c]) => h('span', { style: `color:${c}` }, n))))),
      h('button', { class: 'ico', 'aria-label': 'Удалить проект', onclick: () => confirmSheet('Удалить проект?', `«${x.name}», все записи и копия видео внутри приложения. Исходный файл в телефоне останется.`, 'Удалить', async () => { toast('Удаляю'); await P.analyzeCancel(x.id); await P.exportCancel(x.id); exports.delete(x.id); live.delete(x.id); await M.deleteProject(x.id); await goHome(); }) },
        svg('M6 7h12M10 7V5h4v2M8 7l1 12h6l1-12')));
  }));
  home.replaceChildren(
    h('header', {}, h('h1', {}, 'DubLab'), h('button', { class: 'ico', 'aria-label': 'Настройки', onclick: settingsSheet }, svg('M4 7h9M17 7h3M4 17h3M11 17h9M15 4.5v5M9 14.5v5'))),
    h('button', { class: 'new', onclick: guard(createProject) }, svg('M12 5v14M5 12h14'), h('div', {}, h('b', {}, 'Открыть видео'), h('span', {}, 'Серия или фильм до 2 часов: MP4, MOV, MKV'))),
    h('button', { class: 'new second', onclick: () => duo.entry() }, svg('M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.5 20c.4-3.6 3-5.5 6.5-5.5s6.1 1.9 6.5 5.5M16 4.3a3.5 3.5 0 0 1 0 6.5M18 14.9c2 .7 3.2 2.4 3.5 5.1'), h('div', {}, h('b', {}, 'Озвучить с другом'), h('span', {}, 'По коду комнаты или файлом'))),
    ...(rows.length ? rows : [h('p', { class: 'empty' }, 'Здесь появятся ваши серии и фильмы. Из проекта можно выйти в любой момент: записи и правки сохраняются сами.')]));
}
function svg(d) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), q = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  s.setAttribute('viewBox', '0 0 24 24'); q.setAttribute('d', d); s.append(q); return s;
}

async function createProject() {
  const id = uid(), src = `${M.dir(id)}/source`; let f;
  const drop = () => P.remove(M.dir(id)).catch(() => {});
  try {
    f = await P.pick(src, {
      types: ['video/*', 'application/x-matroska', 'application/octet-stream'], accept: 'video/*,.mkv',
      onProgress: x => { if (!proc) showProcess(id, 'Новое видео', true); proc.target = 0.04 * x; },
    });
  } catch (e) { await drop(); await goHome(); throw e; }
  if (!f) { drop(); return; }
  await importProject(id, src, f.name);
}
async function importProject(id, src, fileName) {
  const name = fileName.replace(/\.[^.]+$/, '').replace(/[._]+/g, ' ').trim() || 'Без названия';
  showProcess(id, name, true); P.keepAwake(true); let q;
  try {
    const r = await importVideo(id, src, (text, x) => { proc.target = Math.max(proc.target, (text === 'Считаю волну' ? 0.06 : 0.04) + 0.02 * (x || 0)); });
    q = M.newProject(id, name, r.duration);
    q.video = r.video; q.hasAudio = r.hasAudio; q.ver = VERSION;
    if (r.hasAudio) q.an = { status: 'run', n: 0, want: 'auto' };
    await M.saveProject(q);
  } catch (e) { busy = null; await P.remove(M.dir(id)).catch(() => {}); await goHome(); throw e; }
  finally { busy = null; }
  thumbOf(await P.url(q.video), id, Math.min(q.duration * 0.12, 60)).then(showThumb);
  await (q.hasAudio ? runProcess(q) : openEditor(q));
}

// ---------- экран обработки: одна полоса от 0 до 100% ----------
let proc = null;         // { id, target, shown, began, base } пока видео не готово
const live = new Map();  // доля разбора по сериям, в том числе тем, что идут в фоне
function showProcess(id, name, importing) {
  if (proc?.id !== id) proc = { id, target: 0, shown: 0, began: performance.now(), base: 0 };
  busy = importing ? 'import' : null;
  $('#pname').textContent = name; $('#ptext').textContent = 'Анализирую видео…'; $('#pcancel').hidden = $('#pback').hidden = !!importing;
  $('#pleft').textContent = importing ? '' : 'Можно свернуть приложение: работа не прервётся.';
  screen('process');
}
async function showThumb() {
  if (!proc) return;
  const u = await P.exists(`${M.dir(proc.id)}/thumb.jpg`) && await P.url(`${M.dir(proc.id)}/thumb.jpg`, Date.now());
  if (u && proc) $('#process').style.setProperty('--pic', `url("${u}")`);
}
function drawProcess(dt) {
  proc.shown += Math.max(0, proc.target - proc.shown) * Math.min(1, dt * 3);
  if (proc.target - proc.shown < 0.003) proc.shown = Math.max(proc.shown, proc.target);
  const n = Math.min(100, Math.floor(proc.shown * 100 + 0.01));
  if (n === proc.n) return; proc.n = n;
  $('#pnum').textContent = n + '%'; $('#pnum').setAttribute('aria-valuenow', n); $('#pbar').style.width = proc.shown * 100 + '%';
  const sec = (performance.now() - proc.began) / 1000, gone = proc.target - proc.base;
  if (!busy && sec > 12 && gone > 0.05) {
    const left = (1 - proc.target) * sec / gone;
    $('#pleft').textContent = (left < 50 ? 'Осталось меньше минуты.' : `Осталось примерно ${left < 5400 ? Math.ceil(left / 60) + ' мин' : (left / 3600).toFixed(1).replace('.', ',') + ' ч'}.`) + ' Можно свернуть приложение.';
  }
}
/** Разбор на устройстве. Редактор откроется, только когда готово всё. */
async function runProcess(q) {
  $('#process').style.removeProperty('--pic'); showProcess(q.id, q.name); showThumb(); P.keepAwake(true);
  const mine = proc; mine.q = q; q.an.status = 'run';
  mine.target = Math.max(mine.target, 0.08 + 0.86 * (live.get(q.id) || 0));
  if (live.has(q.id)) mine.shown = Math.max(mine.shown, mine.target - 0.01); // вернулись: процент не начинается с нуля
  if (!P.isNative) return byPauses(q); // в браузере моделей нет
  const st = await readState(q.id);
  if (st?.progress && !st.done) { // продолжаем прерванное: полоса сразу стоит там, где остановились
    mine.target = Math.max(mine.target, 0.08 + 0.86 * st.progress); mine.shown = Math.max(mine.shown, mine.target - 0.005);
  }
  mine.began = performance.now(); mine.base = mine.target;
  if (st?.done) return finishProcess(mine, await readAnalysis(q.id));
  await P.analyze(q.id, q.name, M.dir(q.id), q.video, q.duration, q.an.want || 'auto');
}
P.listenAnalysis(e => {
  if (e.status === 'run' || e.status === 'done') live.set(e.id, e.p); else live.delete(e.id);
  const row = $(`[data-run="${e.id}"]`); if (row) row.textContent = runText(e.id);
  const mine = proc; if (!mine?.q || mine.id !== e.id) return;
  if (e.status === 'run') mine.target = Math.max(mine.target, 0.08 + 0.86 * e.p);
  else if (e.status === 'done') readAnalysis(e.id).then(st => finishProcess(mine, st)).catch(fail);
  else if (e.status === 'error') guard(processFailed)(mine, e.error);
});
async function finishProcess(mine, st) {
  if (mine.finishing) return; mine.finishing = true;
  const q = mine.q, d = M.dir(q.id); mine.target = Math.max(mine.target, 0.94);
  // Волны дорожек разбор пишет сам; у проектов прежней версии их ещё нет.
  for (const k of ['bg', 'vocals']) { if (!(await P.exists(`${d}/peaks-${k}.bin`))) await peaksFrom(`${d}/${k}.m4a`, `${d}/peaks-${k}.bin`, q.duration); mine.target = Math.max(mine.target, k === 'bg' ? 0.95 : 0.96); }
  await applyAnalysis(q, st); mine.target = Math.max(mine.target, 0.99);
  q.an.status = 'done'; q.stems = true;
  await M.saveProject(q); live.delete(q.id);
  await finale(mine, q.segs.length ? '' : 'Речи в видео не нашлось. Реплики можно добавить вручную.');
}
async function finale(mine, note) {
  mine.target = 1;
  for (let i = 0; i < 40 && proc === mine && mine.shown < 0.999; i++) await new Promise(r => setTimeout(r, 50));
  if (proc !== mine) return; // ушли к списку: серия откроется готовой
  await openEditor(mine.q); if (note) toast(note);
}
async function processFailed(mine, error) {
  console.error(error); const q = mine.q, st = await readAnalysis(q.id);
  q.an.error = error;
  if (st?.lines?.length) { await applyAnalysis(q, st); q.an.status = 'error'; await M.saveProject(q); return finale(mine, `Видео обработано не до конца: ${error}. Повторить можно, нажав на название.`); }
  return byPauses(q, `Распознать речь не вышло: ${error}. Реплики нарезаны по паузам, текст можно вписать.`);
}
async function byPauses(q, note = 'Реплики нарезаны по паузам: распознавание работает только в приложении.') {
  const b = await P.read(`${M.dir(q.id)}/peaks-mix.bin`);
  M.setLines(q, b ? splitByPauses(new Uint8Array(b)) : []); q.an.status = 'error'; await M.saveProject(q);
  if (proc?.q === q) await finale(proc, note);
}
$('#pback').onclick = () => window.dublabBack();
$('#pcancel').onclick = () => confirmSheet('Отменить обработку?', 'Видео удалится из приложения. Исходный файл в телефоне останется.', 'Отменить', async () => {
  const id = proc.id; await goHome(); toast('Отменяю'); await P.analyzeCancel(id); live.delete(id); await M.deleteProject(id); await goHome();
});

// ---------- редактор ----------
async function openProject(id) {
  const q = await M.loadProject(id);
  if (q.hasAudio && ((!q.an && !q.segs.length) || ['run', 'stopped'].includes(q.an?.status))) { q.an ??= { n: 0, want: 'auto' }; return runProcess(q); }
  if (await upgrade(q)) await M.saveProject(q);
  if (q.room && (!q.video || !q.room.draft.started)) return openRoom(q);
  await openEditor(q);
}
/** Комната совместной озвучки: код, роли, загрузка сцены */
async function openRoom(q) {
  engine.pause(); if (p !== q) { await save.flush(); proc = null; p = q; filter = sel = null; }
  duo.coop.attach(q); P.keepAwake(true); screen('room'); duo.openRoomView();
}
let stale = null; // сцена обновилась во время записи или просмотра: перечитаем, когда освободится
async function newScene(q, old) {
  if (q.video?.endsWith('.mp4') && old) P.url(q.video).then(u => thumbOf(u, q.id, Math.min(q.duration * 0.12, 60)));
  if (p !== q || $('#editor').hidden) { if (old) dropFile(old); return; }
  stale = [...(stale || []), ...(old ? [old] : [])];
}
async function freshScene() {
  const drop = stale, t = engine.t; stale = null; await loadPeaks(); if (!p) return; await reload(); engine.seek(t); for (const f of drop) dropFile(f);
}
async function openEditor(q) {
  if (p && p !== q) await save.flush();
  duo.coop.attach(q); stale = null;
  proc = null; p = q; filter = sel = null; engine.mode = 'orig'; P.keepAwake(false);
  $('#title').textContent = p.name; showExport();
  await loadPeaks(); screen('editor'); $('#m-dub').textContent = p.room ? 'Дубляж' : 'Мой дубляж'; $('#work').scrollTop = 0; await reload(); if (p.room) $('#work').scrollTop = $('#chips').offsetTop; setMode('orig'); engine.seek(0);
}
async function loadPeaks() {
  peaks = {};
  for (const k of p.stems ? ['mix', 'bg', 'vocals'] : ['mix']) {
    const b = await P.read(`${M.dir(p.id)}/peaks-${k}.bin`); if (b) peaks[k] = new Peaks(new Uint8Array(b));
  }
}
async function reload() {
  const d = M.dir(p.id);
  await engine.open(p, { video: await P.url(p.video), bg: p.stems && await P.url(`${d}/bg.m4a`), vocals: p.stems && await P.url(`${d}/vocals.m4a`) });
  timeline.open(p, engine, { speech: peaks.vocals || peaks.mix, bg: peaks.bg });
  render();
}
/** После правки данных */
function touched() { if (engine.p === p) { engine.refresh(); timeline.changed(); } save(); duo.coop.changed(); }
function render() { renderChips(); renderLines(); timeline.filter = filter; timeline.sel = sel; timeline.changed(); renderLanes(); lastNow = null; }
function renderLanes() {
  const on = p.stems && p.mix.bgOn !== false, b = $('#bgsw');
  b.setAttribute('aria-checked', String(on)); b.disabled = !p.stems;
}
function toggleBg(on = p.mix.bgOn === false) { p.mix.bgOn = on; touched(); renderLanes(); }

const visible = () => filter ? p.segs.filter(s => s.ch === filter) : p.segs;

function renderChips() {
  const n = new Map(); for (const s of p.segs) n.set(s.ch, (n.get(s.ch) || 0) + 1);
  const cs = p.characters.filter(c => n.has(c.id)).sort(byLines(n));
  const nav = $('#chips'); nav.hidden = !p.segs.length;
  const x = nav.scrollLeft;
  nav.replaceChildren(
    h('button', { class: 'chip all', 'aria-pressed': String(!filter), onclick: () => { filter = null; render(); } }, 'Все', h('i', {}, p.segs.length)),
    ...cs.map(c => h('button', { class: 'chip', style: `--c:${c.color}`, 'aria-pressed': String(filter === c.id), onclick: () => { if (filter === c.id) p.room?.role === 'guest' ? (filter = null, render()) : (c.name === M.NONAME ? namelessSheet() : nameSheet(c)); else { filter = c.id; render(); } } },
      c.name, h('i', {}, n.get(c.id)), filter === c.id && p.room?.role !== 'guest' && svg('M5 19l1-4L16 5l3 3L9 18z'))));
  nav.scrollLeft = x;
}

const byLines = n => (a, b) => (a.name === M.NONAME) - (b.name === M.NONAME) || n.get(b.id) - n.get(a.id);

function renderHead() {
  $('#start').textContent = 'Начать озвучку'; $('#start').classList.remove('quiet2'); $('#duo').hidden = !!p.room; $('#export').hidden = p.room?.role === 'guest'; $('#addline').hidden = p.room?.role === 'guest';
  if (p.room) {
    const go = duo.main(p), el = duo.head(p), box = $('#listhead'); box.hidden = $('#go').hidden = false;
    $('#start').textContent = go.text; $('#start').classList.toggle('quiet2', !!go.quiet);
    if (box.firstElementChild?.outerHTML !== el.outerHTML || box.children.length > 1) box.replaceChildren(el);
    return;
  }
  const v = visible(), on = v.filter(s => s.dub).length, done = v.filter(M.isDubbed).length, box = $('#listhead');
  box.hidden = $('#go').hidden = !p.segs.length;
  const all = h('input', { type: 'checkbox', checked: on === v.length && on > 0, 'aria-label': 'Отметить все', onchange: e => { for (const s of v) s.dub = e.target.checked; touched(); renderLines(); } });
  all.indeterminate = on > 0 && on < v.length;
  box.replaceChildren(h('label', {}, all, h('span', {}, on === v.length ? 'Озвучиваю все реплики' : `Озвучиваю ${on} из ${v.length}`)), h('span', { class: 'dim small num' }, `записано ${done}`));
}
const list = new VirtualList($('#lines'), $('#work'), s => lineEl(s));
function renderLines() {
  renderHead(); const box = $('#lines'); box.querySelector('.empty')?.remove();
  list.set(visible());
  if (!p.segs.length) { box.style.height = ''; box.append(h('p', { class: 'dim empty' }, p.hasAudio ? 'Речи в видео не нашлось.' : 'В этом видео нет звука.')); }
}
$('#addline').onclick = () => addLine();
function lineEl(s) {
  const c = M.charOf(p, s);
  if (p.room) return duoLine(s, c);
  return h('div', { class: 'ln' + (s.id === sel ? ' on' : '') + (s.id === lastNow ? ' now' : ''), id: 'l-' + s.id, style: `--c:${c.color}` },
    h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: s.dub, 'aria-label': 'Переозвучить эту реплику', onchange: e => { s.dub = e.target.checked; touched(); renderHead(); } })),
    h('button', { class: 'body', onclick: () => { engine.pause(); engine.seek(s.t0 + 0.05); select(s.id); lineSheet(s); } },
      h('span', { class: 'meta' }, h('b', { class: 'who' }, c.name), h('span', {}, fmt(s.t0)), s.take && h('span', { class: 'ok' }, 'записано')),
      h('span', { class: 'tx' + (s.text ? '' : ' none') }, s.text || 'Без текста')));
}
/** Реплика в совместной озвучке: чья она, готова ли, и одна кнопка справа */
function duoLine(s, c) {
  const st = duo.state(p, s), can = st.mine && !st.play;
  return h('div', { class: `ln duo-${st.c}` + (s.id === sel ? ' on' : '') + (s.id === lastNow ? ' now' : ''), id: 'l-' + s.id, style: `--c:${c.color}` },
    h('button', { class: 'body', onclick: () => { engine.pause(); engine.seek(s.t0 + 0.05); select(s.id); lineSheet(s); } },
      h('span', { class: 'meta' }, h('b', { class: 'who' }, c.name), h('span', {}, fmt(s.t0)), h('span', { class: 'st' }, st.t)),
      h('span', { class: 'tx' + (s.text ? '' : ' none') }, s.text || 'Без текста')),
    st.play ? h('button', { class: 'act', 'aria-label': 'Послушать запись', onclick: guard(() => { select(s.id); return engine.playing ? engine.pause() : listen(s, 'dub'); }) }, svg(ICON.play))
      : h('button', { class: 'act rec', disabled: !can, 'aria-label': can ? 'Записать эту реплику' : 'Записывает не вы', onclick: () => { const q = mineLines(); record(q, q.indexOf(s)); } }, h('i')));
}
const mineLines = () => p.segs.filter(s => owner(p, s) === me(p));
const refreshLine = s => list.refresh(s);

function select(id) {
  const old = sel; sel = id; timeline.sel = id; timeline.selSfx = null; timeline.changed();
  $('#l-' + old)?.classList.remove('on'); $('#l-' + id)?.classList.add('on');
}
function listen(s, mode) {
  setMode(mode);
  const end = mode === 'dub' && s.take ? Math.max(s.t1, M.takeStart(s) + s.take.dur) : s.t1;
  if (mode === 'dub' && !s.dub) { s.dub = true; touched(); refreshLine(s); renderHead(); }
  engine.seek(Math.max(0, mode === 'dub' ? Math.min(s.t0, M.takeStart(s)) - 0.15 : s.t0 - 0.05));
  return engine.play(end + 0.1, () => setTimeout(() => p && !engine.playing && engine.seek(s.t0), 50));
}
function addLine() {
  const t = engine.t, c = filter ? p.characters.find(x => x.id === filter) : M.addCharacter(p, M.NONAME);
  const s = { id: uid(), t0: t, t1: Math.min(p.duration, t + 2), text: '', ch: c.id, dub: true, box: null, take: null };
  p.segs.push(s); p.segs.sort((a, b) => a.t0 - b.t0); sel = s.id; touched(); render(); lineSheet(s);
}


// ---------- запись ----------
const booth = new Booth($('#booth'), {
  engine, getProject: () => p, settings, toast, onTake: putTake,
  speech: () => peaks.vocals || peaks.mix, takePeaks: s => timeline.cb.takePeaks(s),
  onClose: s => leaveBooth(s), onFinish: s => { leaveBooth(s); if (p.room) duoFinished(); else finishedSheet(); },
  whose: s => p.room && owner(p, s) && owner(p, s) !== me(p) ? ` (${friendName(p).toLowerCase() === 'друг' ? 'друг' : friendName(p)})` : '',
});
function leaveBooth(s) {
  $('#editor').classList.remove('dubbing'); setMode('dub'); render(); timeline.resize();
  if (s && p.segs.includes(s)) { engine.seek(s.t0); select(s.id); list.show(s.id); }
}
async function putTake(s, take) {
  const old = s.take; if (old) take.gain = old.gain;
  if (p.room) take.by = me(p);
  s.take = take; s.dub = true; timeline.takePeaks.delete(s.id); touched();
  await save.flush();
  if (old) { engine.forget(old.path); dropFile(old.path); }
}
function record(list, i = 0) {
  if (!list.length) return;
  booth.r = recorder.r; closeSheet(); $('#editor').classList.add('dubbing'); booth.open(list, i);
}

// ---------- кого озвучиваем ----------
function startSheet() {
  engine.pause();
  const n = new Map(), done = new Map(); for (const s of p.segs) if (s.dub) { n.set(s.ch, (n.get(s.ch) || 0) + 1); if (s.take) done.set(s.ch, (done.get(s.ch) || 0) + 1); }
  const cs = p.characters.filter(c => n.has(c.id)).sort(byLines(n));
  if (!cs.length) return toast('Все галочки сняты. Отметьте реплики, которые хотите озвучить.');
  const st = p.setup ??= { mode: 'one', ids: [] };
  st.ids = st.ids.filter(id => n.has(id)); if (filter && n.has(filter) && st.mode === 'one') st.ids = [filter]; if (!st.ids.length) st.ids = [cs[0].id];
  const pickMode = m => { st.mode = m; if (m === 'one') st.ids = st.ids.slice(0, 1); draw(); };
  const tap = id => {
    if (st.mode === 'one') st.ids = [id];
    else if (!st.ids.includes(id)) st.ids.push(id);
    else if (st.ids.length > 1) st.ids = st.ids.filter(x => x !== id);
    draw();
  };
  const draw = () => {
    const many = st.mode === 'many', queue = p.segs.filter(s => s.dub && st.ids.includes(s.ch)), left = queue.filter(s => !s.take).length;
    const y = $('#sheet > div')?.scrollTop;
    sheet('Кого озвучиваем?',
      h('div', { class: 'seg', role: 'group' }, h('button', { 'aria-pressed': String(!many), onclick: () => pickMode('one') }, 'Один персонаж'), h('button', { 'aria-pressed': String(many), onclick: () => pickMode('many') }, 'Несколько')),
      h('p', { class: 'dim small' }, many ? 'Отметьте героев. Их реплики пойдут подряд, как в серии.' : 'Реплики героя пойдут строго по очереди.'),
      h('div', { class: 'cast' }, cs.map(c => {
        const on = st.ids.includes(c.id), nn = c.name === M.NONAME;
        return h('button', { style: `--c:${c.color}`, role: many ? 'checkbox' : 'radio', 'aria-checked': String(on), onclick: () => tap(c.id) },
          h('span', { class: 'ava' }, nn ? '?' : c.name[0]), h('span', { class: 'nm' }, h('b', {}, c.name), h('span', { class: 'dim small' }, plural(n.get(c.id), 'реплика', 'реплики', 'реплик') + (done.get(c.id) ? ` · готово ${done.get(c.id)}` : ''))), h('i', { class: many ? 'box2' : 'dot' }));
      })),
      cs.some(c => c.name === M.NONAME) && btn('Назвать тех, кто без имени', namelessSheet, 'wide small'),
      h('button', { class: 'switch', role: 'switch', disabled: !p.stems, 'aria-checked': String(p.stems && p.mix.bgOn !== false), onclick: () => { toggleBg(); draw(); } },
        h('span', { class: 'nm' }, h('b', {}, 'Звуки и музыка оригинала'), h('span', { class: 'dim small' }, p.stems ? 'Шаги, взрывы, полёты, музыка' : 'Фон в этом видео не отделён от речи')), h('i')),
      btn(left ? `${left < queue.length ? 'Продолжить' : 'Начать'} · ${plural(left, 'реплика', 'реплики', 'реплик')}` : 'Пройти ещё раз', () => { save(); record(queue, Math.max(0, queue.findIndex(s => !s.take))); }, 'main wide'));
    if (y) $('#sheet > div').scrollTop = y;
  };
  draw();
}
function finishedSheet() {
  const left = p.segs.filter(s => s.dub && !s.take).length;
  sheet('Реплики пройдены', h('p', { class: 'dim' }, left ? `В серии ещё не записано: ${plural(left, 'реплика', 'реплики', 'реплик')}. Там останется оригинальный голос.` : 'Записано всё, что вы отметили.'),
    btn('Посмотреть с начала', () => { closeSheet(); setMode('dub'); engine.seek(0); return engine.play(); }, 'wide'),
    left > 0 && btn('Озвучить других', startSheet, 'wide'), btn('Экспорт в MP4', exportSheet, 'main wide'));
}

function duoFinished() {
  const go = duo.main(p), left = mineLines().filter(s => !ready(p, s)).length;
  sheet(left ? 'Реплики пройдены' : 'Ваши реплики готовы', h('p', { class: 'dim' }, left ? `Пропущено: ${plural(left, 'реплика', 'реплики', 'реплик')}.` : go.quiet && me(p) === 'host' ? 'Когда друг запишет свои, здесь появится кнопка «Собрать общий дубляж».' : go.quiet ? `Общий ролик соберёт ${p.room.friend || 'друг'}.` : 'Можно переходить к следующему шагу.'),
    btn('Посмотреть сцену', () => { closeSheet(); setMode('dub'); engine.seek(0); return engine.play(); }, go.quiet ? 'main wide' : 'wide'), !go.quiet && btn(go.text, () => { closeSheet(); return go.run(); }, 'main wide'));
}

/** Аудиофайл → Float32 моно или стерео */
async function pickAudio(tmp) {
  const f = await P.pick(tmp, { types: ['audio/*', 'video/*', 'application/ogg'], accept: 'audio/*' });
  if (!f) return null;
  try { return { name: f.name.replace(/\.[^.]+$/, ''), buf: await engine.ctx.decodeAudioData(await P.read(tmp)) }; }
  catch { throw new Error('Этот файл не читается как звук. Подойдут MP3, WAV, M4A, OGG.'); }
  finally { await P.remove(tmp).catch(() => {}); }
}
async function importTake(s) {
  const a = await pickAudio(`${M.dir(p.id)}/import.tmp`); if (!a) return;
  const n = a.buf.numberOfChannels, m = new Float32Array(a.buf.length);
  for (let c = 0; c < n; c++) { const x = a.buf.getChannelData(c); for (let i = 0; i < m.length; i++) m[i] += x[i] / n; }
  await putTake(s, await saveTake(p, m, a.buf.sampleRate, 0)); closeSheet(); render(); await listen(s, 'dub');
}

// ---------- панели реплики и имени ----------
function lineSheet(s) {
  const c = M.charOf(p, s);
  if (p.room && (p.room.role === 'guest' || owner(p, s) !== 'host')) { // чужую реплику можно прочитать и послушать
    const mine = owner(p, s) === me(p), host = p.room.role === 'host', st = duo.state(p, s);
    return sheet('Реплика',
      h('div', { class: 'rowline', style: `--c:${c.color}` }, h('b', { style: `color:${c.color}` }, c.name), h('span', { class: 'dim small num' }, `${fmt(s.t0, true)} · ${st.t}`)),
      h('p', { class: 'full' }, s.text || 'Без текста'),
      h('div', { class: 'two' }, btn('Оригинал', () => listen(s, 'orig')), Object.assign(btn(takeBy(s) === me(p) ? 'Моя запись' : 'Запись друга', () => listen(s, 'dub')), { disabled: !s.take })),
      mine && btn(ready(p, s) ? 'Записать заново' : 'Записать', () => { const q = mineLines(); record(q, q.indexOf(s)); }, 'rec wide'),
      mine && s.take && btn('Точная настройка', () => tuneSheet(s), 'wide quiet'),
      host && btn('Исправить текст или героя', () => editLine(s), 'wide quiet'));
  }
  editLine(s);
}
function editLine(s) {
  const c = M.charOf(p, s), mine = !p.room || owner(p, s) === me(p);
  sheet('Реплика',
    h('div', { class: 'rowline', style: `--c:${c.color}` }, h('button', { class: 'chip', 'aria-label': 'Сменить имя', onclick: () => whoSheet(s) }, c.name, svg('M5 19l1-4L16 5l3 3L9 18z')), h('span', { class: 'dim small num' }, `${fmt(s.t0, true)} · ${(s.t1 - s.t0).toFixed(1)} с`)),
    h('div', { class: 'field' }, h('textarea', { value: s.text, placeholder: 'Текст реплики', 'aria-label': 'Текст реплики', oninput: e => {
      s.text = e.target.value; save(); const t = $(`#l-${s.id} .tx`); if (t) { t.textContent = s.text || 'Без текста'; t.classList.toggle('none', !s.text); }
    } })),
    h('div', { class: 'two' }, btn('Оригинал', () => listen(s, 'orig')), Object.assign(btn('Моя запись', () => listen(s, 'dub')), { disabled: !s.take })),
    mine && btn(s.take ? 'Записать заново' : 'Записать', () => { s.dub = true; record([s]); }, 'rec wide'),
    btn('Точная настройка', () => tuneSheet(s), 'wide quiet'));
}
function tuneSheet(s) {
  const guest = p.room?.role === 'guest', own = !p.room || !s.take || takeBy(s) === me(p);
  const edit = f => { f(); touched(); };
  sheet('Точная настройка',
    !guest && h('div', { class: 'two' }, timeField('Начало', s.t0, v => edit(() => { const d = v - s.t0; s.t0 = clamp(v, 0, s.t1 - 0.2); if (s.take) s.take.offset -= d; p.segs.sort((a, b) => a.t0 - b.t0); })), timeField('Конец', s.t1, v => edit(() => { s.t1 = clamp(v, s.t0 + 0.2, p.duration); }))),
    own && s.take && range('Сдвиг моей записи', -1.5, 1.5, 0.02, s.take.offset, v => (v > 0 ? '+' : '') + v.toFixed(2) + ' с', v => edit(() => { s.take.offset = v; })),
    own && s.take && range('Громкость моей записи', 0, 2, 0.05, s.take.gain, pct, v => edit(() => { s.take.gain = v; })),
    btn('Показать говорящего в кадре', () => { closeSheet(); startAim(s); }, 'wide'),
    (!p.room || owner(p, s) === me(p)) && btn('Взять запись из файла', () => importTake(s), 'wide'),
    own && s.take && btn('Удалить запись', () => { const t = s.take; s.take = null; touched(); closeSheet(); render(); return dropFile(t.path); }, 'wide'),
    !guest && btn('Удалить реплику', () => confirmSheet('Удалить реплику?', 'В озвучке на этом месте останется оригинальный звук.', 'Удалить', async () => { p.segs = p.segs.filter(q => q !== s); if (s.take) await dropFile(s.take.path); sel = null; touched(); render(); }), 'wide'),
    btn('Готово', () => { closeSheet(); render(); }, 'main wide'));
}
const timeField = (label, v, on) => h('label', { class: 'field' }, label + ', сек', h('input', { type: 'number', inputmode: 'decimal', step: 0.1, min: 0, value: v.toFixed(2), onchange: e => { const x = parseFloat(e.target.value); if (isFinite(x)) on(x); } }));
/** Имена, которые стоит предложить: герои сериала и те, кого называют в репликах */
const nameHints = () => {
  // «Степан», «Степану» и «Дед Степан» — одно имя: сравниваем по основе слова.
  const root = w => w.toLowerCase().slice(0, Math.max(3, Math.min(5, w.length - 1))), seen = new Set(p.characters.map(c => root(c.name.split(' ').pop())));
  return [...(p.an?.cast || []), ...M.mentionedNames(p)].filter(w => !seen.has(root(w)) && seen.add(root(w))).slice(0, 8);
};
/** Реплики того же голоса: у безымянных по отпечатку, у названных — все реплики героя */
const sameVoice = s => M.charOf(p, s).name === M.NONAME ? (s.v >= 0 ? p.segs.filter(x => x.ch === s.ch && x.v === s.v) : [s]) : p.segs.filter(x => x.ch === s.ch);

function whoSheet(s, all = true) {
  const c = M.charOf(p, s), group = sameVoice(s), list = all ? group : [s];
  const input = h('input', { placeholder: 'Другое имя', maxLength: 40, autocapitalize: 'words', 'aria-label': 'Другое имя' });
  const give = name => {
    if (!name) return toast('Впишите имя');
    const whole = c.name !== M.NONAME && list.length === p.segs.filter(x => x.ch === c.id).length, same = p.characters.find(x => x.name.toLowerCase() === name.toLowerCase());
    if (whole && !same) { c.name = name; c.how = 'исправлено вручную'; for (const x of list) x.who = true; }
    else { const t = same || M.addCharacter(p, name, 'вручную'); for (const x of list) { x.ch = t.id; x.who = true; } }
    prune(); touched(); closeSheet(); render(); toast(`${name}: ${plural(list.length, 'реплика', 'реплики', 'реплик')}`);
  };
  sheet('Кто это говорит?',
    h('p', { class: 'dim' }, s.text || `Реплика на ${fmt(s.t0, true)}`),
    group.length > 1 && h('div', { class: 'seg', role: 'group' }, h('button', { 'aria-pressed': String(all), onclick: () => whoSheet(s, true) }, `Все реплики (${group.length})`), h('button', { 'aria-pressed': String(!all), onclick: () => whoSheet(s, false) }, 'Только эта')),
    h('div', { class: 'sw' }, p.characters.filter(x => x.name !== M.NONAME).map(x => h('button', { class: 'chip', style: `--c:${x.color}`, 'aria-pressed': String(x === c), onclick: () => give(x.name) }, x.name)),
      nameHints().map(t => h('button', { class: 'chip all', onclick: () => give(t) }, t))),
    h('div', { class: 'rowline field' }, input, btn('Назвать', () => give(input.value.trim()), 'main')),
    c.name !== M.NONAME && btn('Цвет и объединение героев', () => nameSheet(c), 'wide quiet'));
}
/** Одна карточка на всех безымянных: послушать голос и назвать его одним касанием */
function namelessSheet() {
  const none = p.characters.find(c => c.name === M.NONAME), g = new Map();
  for (const s of p.segs) if (s.ch === none?.id) { const k = s.v >= 0 ? s.v : 'x' + s.id; g.set(k, [...(g.get(k) || []), s]); }
  const rows = [...g.values()].sort((a, b) => b.length - a.length);
  sheet('Без имени', h('p', { class: 'dim' }, 'Программа не уверена, как зовут этих героев. Послушайте голос и назовите его: имя получат все его реплики.'),
    ...rows.slice(0, 30).map(v => { const s = v.reduce((a, b) => b.t1 - b.t0 > a.t1 - a.t0 ? b : a);
      return h('div', { class: 'voice' }, h('button', { class: 'ico', 'aria-label': 'Послушать', onclick: guard(() => engine.playing ? engine.pause() : listen(s, 'orig')) }, svg(ICON.play)), h('span', {}, h('span', { class: 'tx2' }, s.text || fmt(s.t0)), h('span', { class: 'dim small' }, plural(v.length, 'реплика', 'реплики', 'реплик'))), btn('Назвать', () => whoSheet(s), 'small')); }),
    rows.length > 30 && h('p', { class: 'dim small' }, `И ещё ${rows.length - 30}. Они появятся здесь, когда назовёте первых.`));
}
const prune = () => { const u = new Set(p.segs.map(s => s.ch)); p.characters = p.characters.filter(c => u.has(c.id)); if (filter && !u.has(filter)) filter = null; };
function nameSheet(c) {
  const input = h('input', { value: [M.NONAME, 'Новый герой'].includes(c.name) ? '' : c.name, placeholder: 'Имя', maxLength: 40, autocapitalize: 'words' });
  const hints = nameHints();
  const others = p.characters.filter(x => x !== c && x.name !== M.NONAME);
  sheet('Персонаж',
    h('label', { class: 'field' }, 'Имя', input),
    c.how && h('p', { class: 'dim small' }, `Откуда имя: ${c.how}`),
    hints.length > 0 && h('div', { class: 'field' }, 'Возможные имена', h('div', { class: 'sw' }, hints.map(n => h('button', { class: 'chip all', onclick: () => { input.value = n; } }, n)))),
    h('div', { class: 'field' }, 'Цвет', h('div', { class: 'sw' }, PALETTE.map(x => h('button', { style: `--c:${x}`, 'aria-label': 'Цвет ' + x, 'aria-pressed': String(x === c.color), onclick: e => { c.color = x; e.target.parentNode.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b === e.target))); touched(); } })))),
    others.length > 0 && h('label', { class: 'field' }, 'Это тот же герой, что и…', h('select', { onchange: e => { if (e.target.value) merge(c, p.characters.find(x => x.id === e.target.value)); } }, h('option', { value: '' }, 'Не объединять'), others.map(x => h('option', { value: x.id }, x.name)))),
    btn('Сохранить', () => {
      const n = input.value.trim(); if (!n) return toast('Впишите имя');
      rename(c, n);
    }, 'main wide'));
}
function merge(a, b) {
  for (const s of p.segs) if (s.ch === a.id) { s.ch = b.id; s.who = true; }
  p.characters = p.characters.filter(x => x !== a); if (filter === a.id) filter = b.id;
  touched(); closeSheet(); render(); toast(`Реплики перенесены: ${b.name}`);
}

// ---------- кто говорит в кадре ----------
let aiming = null, shownKey = '';
/** Прямоугольник картинки внутри плеера (без чёрных полей) */
function picture() {
  const W = video.clientWidth, H = video.clientHeight, k = Math.min(W / (video.videoWidth || 16), H / (video.videoHeight || 9));
  const w = (video.videoWidth || 16) * k, hh = (video.videoHeight || 9) * k;
  return { x: (W - w) / 2, y: (H - hh) / 2, w, h: hh };
}
function renderSpeakers(t) {
  const now = M.segsAt(p, t).filter(s => M.charOf(p, s).name !== M.NONAME);
  const key = now.map(s => s.id + (s.box || '') + M.charOf(p, s).name + M.charOf(p, s).color).join('|') + video.clientWidth + video.videoWidth;
  if (key === shownKey) return; shownKey = key;
  const r = picture(), tag = s => h('span', { class: 'badge', style: `--c:${M.charOf(p, s).color}` }, M.charOf(p, s).name);
  $('#boxes').replaceChildren(...now.filter(s => s.box).map(s => {
    const [x, y, w, hh] = s.box, top = r.y + y * r.h;
    return h('div', { class: 'box' + (top < 28 ? ' low' : ''), style: `--c:${M.charOf(p, s).color};left:${r.x + x * r.w}px;top:${top}px;width:${w * r.w}px;height:${hh * r.h}px` }, tag(s));
  }));
  const free = now.filter(s => !s.box);
  $('#badges').replaceChildren(...free.slice(0, 3).map(tag));
  const st = $('#stage'); st.classList.toggle('speak', free.length > 0); if (free[0]) st.style.setProperty('--c', M.charOf(p, free[0]).color);
}
function startAim(s) { engine.pause(); engine.seek(Math.min(s.t1 - 0.05, s.t0 + 0.3)); aiming = s; $('#stage').classList.add('aim'); $('#aimhint').hidden = false; }
function stopAim() { aiming = null; $('#stage').classList.remove('aim'); $('#aimhint').hidden = true; }
{
  const st = $('#stage'); let a = null;
  const at = e => { const b = st.getBoundingClientRect(), r = picture(); return [clamp((e.clientX - b.left - r.x) / r.w, 0, 1), clamp((e.clientY - b.top - r.y) / r.h, 0, 1)]; };
  st.addEventListener('pointerdown', e => { if (aiming) { a = at(e); st.setPointerCapture(e.pointerId); } });
  st.addEventListener('pointerup', e => {
    if (!aiming || !a) return;
    const b = at(e); let box = [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1])];
    if (box[2] < 0.04 || box[3] < 0.04) box = [clamp(b[0] - 0.1, 0, 0.8), clamp(b[1] - 0.18, 0, 0.64), 0.2, 0.36];
    aiming.box = box.map(v => +v.toFixed(3)); a = null; stopAim(); save(); swallow = true;
  });
}
let swallow = false; // нажатие, которым ставили рамку, не должно запускать видео

// ---------- проект ----------
const inRoom = () => p.room && (toast('Сначала выйдите из комнаты: «Роли» → «⋯» → «Выйти из комнаты». Иначе реплики у друга перестанут совпадать.'), true);
function restartAnalysis(want) {
  if (inRoom()) return;
  const go = async () => {
    const q = p, d = M.dir(q.id); closeSheet(); engine.pause(); await save.flush(); p = null;
    showProcess(q.id, q.name); $('#ptext').textContent = 'Начинаю заново…';
    await P.analyzeCancel(q.id); await P.exportCancel(q.id); for (const f of ['analysis.json', 'lines.jsonl', 'parts', 'peaks-bg.bin', 'peaks-vocals.bin', 'takes', 'voc.pcm', 'bg.pcm']) await P.remove(`${d}/${f}`).catch(() => {});
    q.segs = []; q.characters = []; q.setup = null; q.stems = false; q.an = { status: 'run', n: 0, want }; live.delete(q.id);
    await M.saveProject(q); await runProcess(q);
  };
  return p.segs.some(s => s.take || s.who) ? confirmSheet('Распознать заново?', 'Реплики, правки и ваши записи к ним в этом проекте будут удалены.', 'Распознать', go) : go();
}
async function importSubs() {
  if (inRoom()) return;
  const tmp = `${M.dir(p.id)}/subs.tmp`;
  const f = await P.pick(tmp, { types: ['application/x-subrip', 'text/*', 'application/octet-stream'], accept: '.srt,.vtt' }); if (!f) return;
  const list = parseSubtitles(decodeText(await P.read(tmp))).filter(l => l.t0 < p.duration); await P.remove(tmp);
  if (!list.length) throw new Error('В файле не нашлось реплик с таймкодами. Нужен SRT или VTT.');
  const go = async () => {
    if (exports.has(p.id)) throw new Error('Сначала дождитесь конца экспорта.');
    await P.remove(`${M.dir(p.id)}/takes`).catch(() => {}); M.setLines(p, list); filter = sel = null; touched(); await save.flush(); closeSheet(); render();
  };
  return p.segs.some(s => s.take) ? confirmSheet('Заменить реплики?', 'Текущие реплики и ваши записи к ним будут удалены.', 'Заменить', go) : go();
}
function projectSheet() {
  if (p.room?.role === 'guest') return duo.more();
  const name = h('input', { value: p.name, maxLength: 120 });
  const langs = [['auto', 'Определять самому'], ['ru', 'Русский'], ['uk', 'Українська'], ['en', 'English'], ['pl', 'Polski'], ['de', 'Deutsch'], ['fr', 'Français'], ['es', 'Español'], ['it', 'Italiano'], ['ja', '日本語']];
  const lang = h('select', {}, langs.map(([v, t]) => h('option', { value: v, selected: v === (p.an?.want || 'auto') }, t)));
  sheet('Проект', h('label', { class: 'field' }, 'Название', name),
    p.hasAudio && P.isNative && h('label', { class: 'field' }, 'Язык речи в видео', lang),
    p.hasAudio && P.isNative && btn('Распознать заново', () => restartAnalysis(lang.value), 'wide'),
    btn('Взять реплики из файла субтитров', importSubs, 'wide'),
    btn('Сохранить', () => { p.name = name.value.trim() || p.name; $('#title').textContent = p.name; save(); closeSheet(); }, 'main wide'));
}

function rename(c, name) {
  const same = p.characters.find(x => x !== c && x.name.toLowerCase() === name.toLowerCase());
  if (same) return merge(c, same);
  if (name !== c.name) { c.name = name; c.how = 'исправлено вручную'; for (const s of p.segs) if (s.ch === c.id) s.who = true; }
  touched(); closeSheet(); render();
}

// ---------- громкость, эффекты, настройки ----------
function mixerSheet() {
  const upd = f => v => { f(v); touched(); };
  sheet('Громкость и эффекты',
    p.stems ? range('Фон: музыка и шумы', 0, 1.5, 0.05, p.mix.bg, pct, upd(v => { p.mix.bg = v; }))
      : range('Оригинал под моей репликой', 0, 1, 0.05, p.mix.duck, pct, upd(v => { p.mix.duck = v; })),
    !p.stems && h('p', { class: 'dim small' }, 'Фон не отделён от речи, поэтому под вашей репликой приглушается весь звук.'),
    range('Моя озвучка', 0, 2, 0.05, p.mix.voice, pct, upd(v => { p.mix.voice = v; })),
    h('b', {}, 'Свои эффекты'),
    ...p.sfx.map(f => h('div', { class: 'field' }, h('div', { class: 'rowline' }, h('span', { style: 'color:var(--text);font-size:16px' }, `${f.name} · ${fmt(f.t, true)}`),
      btn('Слушать', () => { closeSheet(); setMode('dub'); engine.seek(Math.max(0, f.t - 0.5)); return engine.play(f.t + f.dur + 0.3); }, 'small'),
      p.room && (f.by || 'host') !== me(p) ? h('span', { class: 'dim small' }, 'от друга') : btn('Удалить', async () => { p.sfx = p.sfx.filter(x => x !== f); touched(); await save.flush(); await dropFile(f.path); mixerSheet(); }, 'small')),
      (!p.room || (f.by || 'host') === me(p)) && range('Громкость', 0, 2, 0.05, f.gain, pct, upd(v => { f.gain = v; })))),
    btn(`Добавить звук на ${fmt(engine.t, true)}`, addSfx, 'wide'),
    btn('Готово', () => { closeSheet(); }, 'main wide'));
}
async function addSfx() {
  const t = engine.t, a = await pickAudio(`${M.dir(p.id)}/import.tmp`); if (!a) return;
  if (a.buf.duration > 300) throw new Error('Эффект длиннее 5 минут. Возьмите файл короче.');
  const path = `${M.dir(p.id)}/sfx/${uid()}.wav`, ch = [a.buf.getChannelData(0)]; if (a.buf.numberOfChannels > 1) ch.push(a.buf.getChannelData(1));
  await P.write(path, encodeWav(ch, a.buf.sampleRate));
  const f = { id: uid(), name: a.name, path, t, dur: a.buf.duration, gain: 1 };
  if (p.room) f.by = me(p);
  p.sfx.push(f); timeline.selSfx = f.id; touched(); await save.flush(); closeSheet(); toast('Эффект добавлен. Нажмите на него и потяните, чтобы сдвинуть.');
}
function settingsSheet() {
  const check = (k, t) => h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: settings[k], onchange: e => { settings[k] = e.target.checked; saveSettings(); } }), t);
  sheet('Настройки',
    check('monitor', 'Слышать оригинал во время записи (только в наушниках)'), check('denoise', 'Шумоподавление микрофона'),
    range('Задержка микрофона', -100, 400, 10, settings.latency, v => v + ' мс', v => { settings.latency = v; }, saveSettings),
    h('p', { class: 'dim small' }, 'Если записи всегда звучат чуть позже, чем нужно, увеличьте задержку. С Bluetooth-наушниками она обычно больше.'),
    btn('Готово', () => { saveSettings(); closeSheet(); }, 'main wide'));
}

// ---------- экспорт ----------
async function exportSheet() {
  if (exports.has(p.id)) return exportProgress();
  engine.pause(); await save.flush();
  const done = p.segs.filter(M.isDubbed).length, miss = p.segs.filter(s => s.dub && !s.take).length;
  if (!done && !p.sfx.length) return toast('Пока нечего склеивать: запишите хотя бы одну реплику.');
  const his = p.room ? p.segs.filter(s => M.isDubbed(s) && takeBy(s) === 'guest').length : 0;
  sheet(p.room ? 'Общий дубляж' : 'Экспорт в MP4',
    h('p', {}, `${p.room ? `Ваших реплик: ${done - his}. От друга: ${his}` : `Ваших реплик: ${done}`}. ${p.sfx.length ? `Эффектов: ${p.sfx.length}. ` : ''}Картинка не пережимается, качество останется исходным.`),
    miss > 0 && h('p', { class: 'dim' }, `${p.room ? 'Ещё не записано' : 'Без вашей записи'}: ${plural(miss, 'реплика', 'реплики', 'реплик')}. Там останется оригинальный голос.`),
    btn(p.room ? 'Собрать общий дубляж' : 'Собрать видео', runExport, 'main wide'));
}
const exports = new Map(); // id → { p, name }: экспорт идёт в фоновой службе
const trash = [];          // удалённые дубли, которые ещё читает экспорт
const exportText = id => `Собираю видео · ${Math.floor(exports.get(id).p * 100)}%`;
async function dropFile(path) {
  if ([...exports.keys()].some(id => path.startsWith(M.dir(id) + '/'))) trash.push(path);
  else await P.remove(path).catch(() => {});
}
async function runExport() {
  if (!P.isNative) return toast('Экспорт работает в приложении на телефоне. В браузере нет FFmpeg.');
  const d = M.dir(p.id), mix = `${d}/mix`, name = `${p.name.replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 80)} (${p.room ? 'общий' : 'мой'} дубляж).mp4`;
  const { steps, list } = buildMixdown(p, { video: P.abs(p.video), bg: P.abs(`${d}/bg.m4a`), vocals: P.abs(`${d}/vocals.m4a`), tmp: f => P.abs(`${mix}/${f}`), out: '@OUT@', clip: P.abs }, p.hasAudio);
  await P.remove(mix).catch(() => {}); await P.write(`${mix}/list.txt`, list);
  exports.set(p.id, { p: 0, name }); showExport();
  try { await P.exportStart({ id: p.id, title: p.name, steps, tmp: mix, video: p.video, name, duration: p.duration }); }
  catch (e) { exports.delete(p.id); closeSheet(); showExport(); throw e; }
  exportProgress();
}
let exportSay = null;
function exportProgress() {
  const id = p.id;
  exportSay = progressSheet('Собираю видео', async () => { closeSheet(); toast('Отменяю экспорт'); await P.exportCancel(id); });
  $('#sheet > div').append(h('p', { class: 'dim small' }, 'Работает в фоне: можно свернуть приложение или вернуться к озвучке.'), btn('Скрыть', closeSheet, 'main wide'));
  exportSay(fmt(p.duration), exports.get(id)?.p || 0);
}
/** Процент на кнопке «Экспорт» и в списке проектов */
function showExport() {
  if (p) $('#export').textContent = exports.has(p.id) ? `Экспорт ${Math.floor(exports.get(p.id).p * 100)}%` : 'Экспорт';
  for (const id of exports.keys()) { const row = $(`[data-run="${id}"]`); if (row) row.textContent = exportText(id); }
}
P.listenExport(e => {
  const x = exports.get(e.id) || { p: 0, name: '' }, open = p?.id === e.id && $('#sheet [aria-label="Собираю видео"]');
  if (e.status === 'run') { x.p = Math.max(x.p, e.p); exports.set(e.id, x); if (open) exportSay(fmt(p.duration), x.p); return showExport(); }
  exports.delete(e.id); if (!exports.size) for (const f of trash.splice(0)) P.remove(f).catch(() => {});
  showExport(); if (open) closeSheet();
  if (e.status === 'done') {
    if ($('#sheet').hidden && $('#booth').hidden) sheet('Видео в галерее', h('p', {}, `Папка Movies/DubLab${x.name ? `, файл «${x.name}»` : ''}.`), btn('Хорошо', closeSheet, 'main wide'));
    else toast('Видео в галерее, папка Movies/DubLab.');
  } else if (e.status === 'error') fail(new Error(`Экспорт не удался. ${e.error}`)); else toast('Экспорт отменён');
  if (!p && !proc) guard(goHome)();
});

// ---------- кнопки и общий цикл ----------
const timeline = new Timeline($('#wave'), $('#map'), {
  takePeaks(s) {
    const c = timeline.takePeaks.get(s.id); if (c?.path === s.take.path) return c.pk;
    const pk = new Peaks(Uint8Array.from(atob(s.take.peaks), x => x.charCodeAt(0))); timeline.takePeaks.set(s.id, { path: s.take.path, pk }); return pk;
  },
  locked: (kind, x) => !!p?.room && (kind === 'edge' ? p.room.role === 'guest' : (x.by || 'host') !== me(p)),
  tap(hit, t) {
    if (hit?.kind === 'name' && p.room?.role !== 'guest') { engine.pause(); select(hit.seg.id); return whoSheet(hit.seg); }
    if (hit?.sfx) { select(null); timeline.selSfx = hit.sfx.id; timeline.changed(); return; }
    if (hit?.seg) { if (filter && hit.seg.ch !== filter) { filter = null; render(); } engine.pause(); select(hit.seg.id); timeline.selSfx = null; engine.seek(t); return lineSheet(hit.seg); } else if (sel) select(null);
    timeline.selSfx = null; engine.seek(t); timeline.dirty = true;
  },
  edited(hit) { p.segs.sort((a, b) => a.t0 - b.t0); touched(); if (hit.seg) refreshLine(hit.seg); },
});
function setMode(m) { engine.setMode(m); $('#m-orig').setAttribute('aria-pressed', String(m === 'orig')); $('#m-dub').setAttribute('aria-pressed', String(m === 'dub')); }
const toggle = guard(() => { if (swallow) { swallow = false; return; } if (aiming || !$('#booth').hidden) return; return engine.playing ? engine.pause() : engine.play(); });
$('#play').onclick = $('#playbig').onclick = toggle;
$('#m-orig').onclick = () => setMode('orig');
$('#m-dub').onclick = () => { setMode('dub'); if (!p.segs.some(M.isDubbed) && !p.sfx.length) toast('Записей пока нет: звучит оригинал.'); };
$('#start').onclick = guard(() => p.room ? duo.main(p).run() : startSheet());
$('#duo').onclick = () => duo.entry(p);
$('#bgsw').onclick = () => { toggleBg(); if (engine.mode === 'orig') toast(p.mix.bgOn ? 'Музыка и звуки включены в вашем дубляже.' : 'Музыка и звуки выключены в вашем дубляже.'); };
$('#back').onclick = () => window.dublabBack();
$('#mixer').onclick = mixerSheet; $('#export').onclick = guard(exportSheet);
$('#title').onclick = projectSheet;
document.addEventListener('visibilitychange', () => { if (document.hidden && p) { if (!$('#booth').hidden) booth.close(); engine.pause(); save.flush(); } });

const ICON = { play: 'M8 5.5v13l11-6.5z', pause: 'M8 6v12M16 6v12' }; let lastPlay = null;
let before = 0;
function loop(now) {
  const dt = Math.min(0.1, (now - before) / 1000); before = now; if (proc) drawProcess(dt);
  const at = onAir(); if (at !== wasAir) { wasAir = at; if (p?.room) duo.coop.say(); }
  if (p && !$('#editor').hidden) {
    if (stale && !engine.playing && $('#booth').hidden) freshScene().catch(fail);
    engine.tick(now); booth.tick(); if ($('#booth').hidden) timeline.frame(now);
    const t = engine.t; $('#clock').textContent = fmt(t, true);
    if (lastPlay !== engine.playing) { lastPlay = engine.playing; $('#play').replaceChildren(svg(lastPlay ? ICON.pause : ICON.play)); $('#stage').classList.toggle('playing', lastPlay); }
    renderSpeakers(t);
    if (engine.playing) {
      const s = M.segsAt(p, t)[0];
      if (s?.id !== lastNow) { if (lastNow) $('#l-' + lastNow)?.classList.remove('now'); lastNow = s?.id ?? null; if (s) $('#l-' + s.id)?.classList.add('now'); }
    }
  }
  requestAnimationFrame(loop);
}

// ---------- совместная озвучка ----------
/** Реплика, которую записывают прямо сейчас */
const onAir = () => p && !$('#booth').hidden && ['lead', 'rec'].includes(booth.state) ? booth.seg.id : null; let wasAir = null;
const showing = q => p === q && !$('#editor').hidden;
const duo = coopUi({
  sheet, closeSheet, btn, toast, svg, guard, settings, saveSettings, confirm: confirmSheet, exportSheet, openEditor, openRoom, goHome, importVideo,
  flush: () => save.flush(), isBusy: () => !!(busy || proc),
  busySheet(title) { const say = progressSheet(title); busy = 'file'; return say; }, busyEnd() { busy = null; closeSheet(); },
  record: q => { const i = q.findIndex(s => !ready(p, s)); record(q, Math.max(0, i)); },
  async load(id) { const q = await M.loadProject(id); await upgrade(q); await openEditor(q); return q; },
  render: () => { if (p && !$('#editor').hidden) { prune(); if ($('#booth').hidden) render(); else renderHead(); } }, head: () => { if (p?.room && !$('#editor').hidden) renderHead(); },
  line: s => { if (!$('#editor').hidden && $('#booth').hidden) refreshLine(s); },
  hooks: {
    settings, toast, dropFile, scene: newScene, forget: path => engine.forget(path), busyLine: onAir, decode: b => engine.ctx.decodeAudioData(b),
    changed: q => { if (!showing(q)) return; if (onAir()) { engine.clips = M.clips(q); engine.mutes = M.muteIntervals(q); } else engine.refresh(); timeline.changed(); renderHead(); },
  },
});

guard(async () => {
  await P.init();
  const b = await P.read('settings.json'); if (b) Object.assign(settings, JSON.parse(new TextDecoder().decode(b)));
  const all = await M.loadIndex(); await P.tidy(all.map(x => x.id));
  if (P.isNative) for (const x of all) { const n = await P.exportPercent(x.id); if (n >= 0) exports.set(x.id, { p: n / 100, name: '' }); }
  await goHome(); requestAnimationFrame(loop);
  if (P.isNative && await duo.incoming()) return;
  // Обработку прервали: продолжаем с того же места, не дожидаясь нажатия.
  const last = all.find(x => x.run); if (last && P.isNative) await openProject(last.id);
})();
// Точка входа для проверки на эмуляторе: файл уже лежит в projects/<id>/source.
window.dublabImport = (id, name) => { guard(importProject)(id, `${M.dir(id)}/source`, name); };
if (!P.isNative) window.__dub = { get p() { return p; }, coop: duo.coop, engine, timeline, settings, list }; // для отладки в браузере

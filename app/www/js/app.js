import * as P from './platform.js';
import { h, $, fmt, plural, debounce, uid, clamp, PALETTE, encodeWav } from './util.js';
import { Peaks, computePeaks, splitByPauses } from './peaks.js';
import * as M from './model.js';
import { Engine } from './engine.js';
import { Timeline } from './timeline.js';
import { Recorder } from './recorder.js';
import { Booth, saveTake } from './booth.js';
import { importVideo, peaksFrom, makeThumb } from './media.js';
import { parseSubtitles, decodeText } from './subtitles.js';
import { readAnalysis, mergeAnalysis } from './analysis.js';
import { buildMixdown } from './mixdown.js';

const settings = { latency: 0, monitor: false, denoise: false };
const saveSettings = () => P.write('settings.json', JSON.stringify(settings));

let p = null;             // открытый проект
let filter = null;        // id персонажа в фильтре
let sel = null;           // id выбранной реплики
let peaks = {};           // mix | bg | vocals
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
  if (p) { guard(goHome)(); return true; }
  return false;
};

// ---------- список проектов ----------
async function goHome() {
  engine.pause(); await save.flush(); p = null; sel = filter = null;
  video.removeAttribute('src'); video.load();
  $('#editor').hidden = true; const home = $('#home'); home.hidden = false;
  const list = await M.loadIndex();
  const rows = await Promise.all(list.map(async x => {
    const u = await P.exists(`${M.dir(x.id)}/thumb.jpg`) ? await P.url(`${M.dir(x.id)}/thumb.jpg`, x.updated) : null;
    return h('div', { class: 'proj' },
      h('button', { onclick: guard(() => openProject(x.id)) }, u ? h('img', { src: u, alt: '' }) : h('div', { class: 'ph' }),
        h('div', { style: 'min-width:0' }, h('b', {}, x.name),
          h('div', { class: 'dim small' }, x.run ? 'Реплики ещё распознаются' : `${fmt(x.duration)} · ${x.lines ? `озвучено ${x.dubbed} из ${x.lines}` : 'реплики не размечены'}`),
          h('div', { class: 'names' }, x.names.map(([n, c]) => h('span', { style: `color:${c}` }, n))))),
      h('button', { class: 'ico', 'aria-label': 'Удалить проект', onclick: () => confirmSheet('Удалить проект?', `«${x.name}», все записи и копия видео внутри приложения. Исходный файл в телефоне останется.`, 'Удалить', async () => { toast('Удаляю'); await P.analyzeCancel(x.id); await M.deleteProject(x.id); await goHome(); }) },
        svg('M6 7h12M10 7V5h4v2M8 7l1 12h6l1-12')));
  }));
  home.replaceChildren(
    h('header', {}, h('h1', {}, 'DubLab'), h('button', { class: 'ico', 'aria-label': 'Настройки', onclick: settingsSheet }, svg('M4 7h9M17 7h3M4 17h3M11 17h9M15 4.5v5M9 14.5v5'))),
    h('button', { class: 'new', onclick: guard(createProject) }, svg('M12 5v14M5 12h14'), h('div', {}, h('b', {}, 'Открыть видео'), h('span', {}, 'MP4, MOV или MKV до 30 минут'))),
    ...(rows.length ? rows : [h('p', { class: 'empty' }, 'Здесь появятся ваши серии. Из проекта можно выйти в любой момент: записи и правки сохраняются сами.')]));
}
function svg(d) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), q = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  s.setAttribute('viewBox', '0 0 24 24'); q.setAttribute('d', d); s.append(q); return s;
}

async function createProject() {
  const id = uid(), src = `${M.dir(id)}/source`;
  let say = null;
  let f;
  try { f = await P.pick(src, {
    types: ['video/*', 'application/x-matroska', 'application/octet-stream'], accept: 'video/*,.mkv',
    onProgress: x => (say ??= progressSheet('Готовлю видео'))('Копирую в приложение', x),
  }); } catch (e) { closeSheet(); await P.remove(M.dir(id)).catch(() => {}); throw e; }
  if (!f) { P.remove(M.dir(id)).catch(() => {}); return; }
  await importProject(id, src, f.name, say);
}
async function importProject(id, src, fileName, say) {
  say ??= progressSheet('Готовлю видео');
  busy = 'import'; P.keepAwake(true);
  try {
    const r = await importVideo(id, src, say);
    const np = M.newProject(id, fileName.replace(/\.[^.]+$/, '').replace(/[._]+/g, ' ').trim() || 'Без названия', r.duration);
    np.video = r.video; np.hasAudio = r.hasAudio;
    if (r.hasAudio) np.an = { status: 'run', n: 0, want: 'auto' };
    await M.saveProject(np);
  } catch (e) { await P.remove(M.dir(id)).catch(() => {}); throw e; }
  finally { busy = null; closeSheet(); P.keepAwake(false); }
  await openProject(id);
  if (p.duration > 31 * 60) toast('Видео длиннее 30 минут. Всё будет работать, но распознавание и экспорт займут больше времени.');
  $('#video').addEventListener('seeked', async () => { if (p?.id !== id) return; await makeThumb(video, id); if (p?.id === id && !engine.playing && !sel) engine.seek(0); }, { once: true });
  engine.seek(Math.min(p.duration * 0.12, 60));
}

// ---------- редактор ----------
async function openProject(id) {
  p = await M.loadProject(id); filter = sel = null; engine.mode = 'orig';
  $('#home').hidden = true; $('#editor').hidden = false;
  $('#title').textContent = p.name;
  await loadPeaks(); progress = 0; stemsReady = false;
  await reload(); setMode('orig');
  // Проект без реплик и без следов разбора: видео открыли в старой версии приложения.
  if (p.hasAudio && !p.an && !p.segs.length) p.an = { status: 'run', n: 0, want: 'auto' };
  if (p.an?.status === 'run') await startAnalysis();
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
function touched() { engine.refresh(); timeline.changed(); save(); }
function render() { renderChips(); renderLines(); timeline.filter = filter; timeline.sel = sel; timeline.changed(); renderJob(); renderQuick(); lastNow = null; }

const visible = () => filter ? p.segs.filter(s => s.ch === filter) : p.segs;

function renderChips() {
  const n = new Map(); for (const s of p.segs) n.set(s.ch, (n.get(s.ch) || 0) + 1);
  const cs = p.characters.filter(c => n.has(c.id)).sort((a, b) => n.get(b.id) - n.get(a.id));
  const nav = $('#chips'); nav.hidden = !p.segs.length;
  const x = nav.scrollLeft;
  nav.replaceChildren(
    h('button', { class: 'chip all', 'aria-pressed': String(!filter), onclick: () => { filter = null; render(); } }, 'Все', h('i', {}, p.segs.length)),
    ...cs.map(c => h('button', { class: 'chip', style: `--c:${c.color}`, 'aria-pressed': String(filter === c.id), onclick: () => { if (filter === c.id) nameSheet(c); else { filter = c.id; render(); } } },
      c.name, h('i', {}, n.get(c.id)), filter === c.id && svg('M5 19l1-4L16 5l3 3L9 18z'))));
  nav.scrollLeft = x;
}

function renderHead() {
  const v = visible(), on = v.filter(s => s.dub).length, done = v.filter(M.isDubbed).length, box = $('#listhead');
  box.hidden = !p.segs.length;
  const c = filter && p.characters.find(x => x.id === filter);
  const all = h('input', { type: 'checkbox', checked: on === v.length && on > 0, onchange: e => { for (const s of v) s.dub = e.target.checked; touched(); renderHead(); renderLines(); } });
  all.indeterminate = on > 0 && on < v.length;
  box.replaceChildren(h('label', {}, all, h('span', {}, on ? `Готово ${done} из ${on}` : `Отметить все (${v.length})`)),
    h('button', { class: 'btn small main', onclick: guard(recordAll) }, c ? `Озвучить: ${c.name}` : 'Озвучить подряд'));
}

function renderLines() {
  renderHead();
  const box = $('#lines');
  if (!p.segs.length) {
    box.replaceChildren(h('div', { class: 'note', style: 'margin:6px 0' },
      h('p', { class: 'dim' }, p.an?.status === 'run' ? 'Первые реплики появятся здесь через минуту-другую. Видео и волну уже можно смотреть.' : p.hasAudio ? 'Речи в видео не нашлось.' : 'В этом видео нет звука.'),
      p.an?.status !== 'run' && btn('Добавить реплику у курсора', addLine)));
    return;
  }
  box.replaceChildren(...visible().map(lineEl), btn('Добавить реплику у курсора', addLine, 'wide'));
}
function lineEl(s) {
  const c = M.charOf(p, s), on = s.id === sel;
  const el = h('div', { class: 'ln' + (on ? ' on' : ''), id: 'l-' + s.id, style: `--c:${c.color}` },
    h('div', { class: 'top' },
      h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: s.dub, 'aria-label': 'Переозвучить эту реплику', onchange: e => { s.dub = e.target.checked; touched(); renderHead(); refreshLine(s); } })),
      h('button', { class: 'body', 'aria-expanded': String(on), onclick: () => { select(s.id === sel ? null : s.id); if (sel) { engine.pause(); engine.seek(s.t0); } } },
        h('span', { class: 'who' }, c.name), h('span', { class: 'tm' }, `${fmt(s.t0, true)} · ${(s.t1 - s.t0).toFixed(1)} с`),
        s.take && h('span', { class: 'ok' }, s.dub ? 'записано' : 'запись выключена'),
        h('span', { class: 'tx' + (s.text ? '' : ' none') }, s.text || 'Без текста'))));
  if (on) el.append(h('div', { class: 'acts' },
    btn(s.take ? 'Записать заново' : 'Записать', () => record([s]), 'rec'),
    btn('Прослушать оригинал', () => listen(s, 'orig')),
    Object.assign(btn('Прослушать мою', () => listen(s, 'dub')), { disabled: !s.take }),
    btn('Ещё', () => lineSheet(s))));
  return el;
}
function refreshLine(s) { const el = $('#l-' + s.id); if (el) el.replaceWith(lineEl(s)); }

function select(id, scroll) {
  const old = sel; sel = id; timeline.sel = id; timeline.selSfx = null; timeline.changed();
  for (const x of [old, id]) { const s = x && p.segs.find(q => q.id === x); if (s) refreshLine(s); }
  renderQuick();
  if (id && scroll) {
    // Прокручиваем так, чтобы волны над списком не ушли с экрана.
    const el = $('#l-' + id), w = $('#work');
    if (el) { const y = el.offsetTop - w.clientHeight + el.offsetHeight + 12; if (y > w.scrollTop) w.scrollTop = y; }
  }
}
function listen(s, mode) {
  setMode(mode);
  const end = mode === 'dub' && s.take ? Math.max(s.t1, M.takeStart(s) + s.take.dur) : s.t1;
  if (mode === 'dub' && !s.dub) { s.dub = true; touched(); refreshLine(s); }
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
  engine, getProject: () => p, settings, toast,
  onTake: async (s, take) => { await putTake(s, take); },
  onClose: () => { $('#work').hidden = false; $('#transport').hidden = false; setMode('dub'); const s = p?.segs.find(q => q.id === booth.seg.id); render(); if (s) { engine.seek(s.t0); select(s.id, true); } },
});
async function putTake(s, take) {
  const old = s.take; if (old) take.gain = old.gain;
  s.take = take; s.dub = true; timeline.takePeaks.delete(s.id); touched();
  await save.flush();
  if (old) { engine.forget(old.path); P.remove(old.path).catch(() => {}); }
}
async function record(list) {
  if (!list.length) return;
  booth.r = recorder.r;
  if (await booth.open(list)) { $('#work').hidden = true; $('#transport').hidden = true; }
}
function recordAll() {
  const v = visible(); let marked = v.filter(s => s.dub);
  if (!marked.length) { for (const s of v) s.dub = true; touched(); marked = v; }
  const left = marked.filter(s => !s.take);
  if (!left.length) return confirmSheet('Всё уже записано', 'Пройти отмеченные реплики ещё раз? Старая запись заменится только там, где вы запишете новую.', 'Пройти заново', () => record(marked), 'main');
  return record(left);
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
  const edit = f => { f(); touched(); };
  sheet('Реплика',
    h('label', { class: 'field' }, 'Текст', h('textarea', { value: s.text, oninput: e => { s.text = e.target.value; save(); } })),
    h('label', { class: 'field' }, 'Кто говорит', charSelect(s)),
    h('div', { class: 'two' }, timeField('Начало', s.t0, v => edit(() => { const d = v - s.t0; s.t0 = clamp(v, 0, s.t1 - 0.2); if (s.take) s.take.offset -= d; p.segs.sort((a, b) => a.t0 - b.t0); })), timeField('Конец', s.t1, v => edit(() => { s.t1 = clamp(v, s.t0 + 0.2, p.duration); }))),
    s.take && range('Сдвиг моей записи', -1.5, 1.5, 0.02, s.take.offset, v => (v > 0 ? '+' : '') + v.toFixed(2) + ' с', v => edit(() => { s.take.offset = v; })),
    s.take && range('Громкость моей записи', 0, 2, 0.05, s.take.gain, pct, v => edit(() => { s.take.gain = v; })),
    btn('Указать говорящего в кадре', () => { closeSheet(); startAim(s); }, 'wide'),
    btn('Взять запись из файла', () => importTake(s), 'wide'),
    h('div', { class: 'two' },
      s.take ? btn('Удалить запись', () => { const t = s.take; s.take = null; touched(); closeSheet(); render(); return P.remove(t.path); }) : h('span'),
      btn('Удалить реплику', () => confirmSheet('Удалить реплику?', 'В озвучке на этом месте останется оригинальный звук.', 'Удалить', async () => { p.segs = p.segs.filter(q => q !== s); if (s.take) await P.remove(s.take.path); sel = null; touched(); render(); }))),
    btn('Готово', () => { closeSheet(); render(); }, 'main wide'));
}
const timeField = (label, v, on) => h('label', { class: 'field' }, label + ', сек', h('input', { type: 'number', inputmode: 'decimal', step: 0.1, min: 0, value: v.toFixed(2), onchange: e => { const x = parseFloat(e.target.value); if (isFinite(x)) on(x); } }));
function charSelect(s) {
  return h('select', { onchange: e => {
    if (e.target.value === '+') { const c = M.addCharacter(p, 'Новый герой', 'вручную'); s.ch = c.id; s.who = true; touched(); nameSheet(c); } else { s.ch = e.target.value; s.who = true; touched(); }
  } }, p.characters.map(c => h('option', { value: c.id, selected: c.id === s.ch }, c.name)), h('option', { value: '+' }, 'Добавить героя…'));
}
function nameSheet(c) {
  const input = h('input', { value: [M.NONAME, 'Новый герой'].includes(c.name) ? '' : c.name, placeholder: 'Имя', maxLength: 40, autocapitalize: 'words' });
  const taken = new Set(p.characters.map(x => x.name)), hints = M.mentionedNames(p).filter(n => !taken.has(n));
  const others = p.characters.filter(x => x !== c);
  sheet('Персонаж',
    h('label', { class: 'field' }, 'Имя', input),
    c.how && h('p', { class: 'dim small' }, `Откуда имя: ${c.how}`),
    hints.length > 0 && h('div', { class: 'field' }, 'Эти имена звучат в репликах', h('div', { class: 'sw' }, hints.map(n => h('button', { class: 'chip all', onclick: () => { input.value = n; } }, n)))),
    h('div', { class: 'field' }, 'Цвет', h('div', { class: 'sw' }, PALETTE.map(x => h('button', { style: `--c:${x}`, 'aria-label': 'Цвет ' + x, 'aria-pressed': String(x === c.color), onclick: e => { c.color = x; e.target.parentNode.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b === e.target))); touched(); } })))),
    others.length > 0 && h('label', { class: 'field' }, 'Это тот же герой, что и…', h('select', { onchange: e => { if (e.target.value) merge(c, p.characters.find(x => x.id === e.target.value)); } }, h('option', { value: '' }, 'Не объединять'), others.map(x => h('option', { value: x.id }, x.name)))),
    btn('Сохранить', () => {
      const n = input.value.trim(); if (!n) return toast('Впишите имя');
      rename(c, n);
    }, 'main wide'));
}
function merge(a, b) {
  for (const s of p.segs) if (s.ch === a.id) { s.ch = b.id; s.who = true; }
  b.auto = false;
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
  const now = []; for (const s of p.segs) { if (s.t0 > t) break; if (t <= s.t1) now.push(s); }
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

// ---------- разбор на устройстве ----------
let progress = 0, stemsReady = false, merging = null;
async function startAnalysis() {
  p.an.status = 'run'; renderJob();
  if (!P.isNative) return byPauses(); // в браузере моделей нет
  P.listenAnalysis(onAnalysis);
  await pull();
  if (p?.an?.status === 'run') await P.analyze(p.id, M.dir(p.id), p.video, p.duration, p.an.want || 'auto');
}
/** Забрать готовые реплики из файла разбора */
function pull() {
  const mine = p;
  return merging = (merging || Promise.resolve()).catch(() => {}).then(async () => {
    const st = await readAnalysis(mine.id);
    if (!st || p !== mine) return;
    progress = st.progress || 0;
    const first = !p.segs.length;
    if (mergeAnalysis(p, st)) { touched(); refreshList(); }
    renderJob();
    if (first && p.segs.length && !sel) toast('Первые реплики готовы, можно озвучивать. Остальные появятся по ходу.');
    if (st.done && p.an.status === 'run') await finishAnalysis();
  });
}
/** Новые реплики не должны сбивать то, что человек делает прямо сейчас */
function refreshList() {
  if (!$('#booth').hidden) return;
  const typing = document.activeElement?.closest?.('#quick');
  renderChips(); renderLines(); timeline.changed(); if (!typing) renderQuick();
}
function onAnalysis(e) {
  if (!p || e.id !== p.id) return;
  if (e.status === 'run' || e.status === 'done') return pull().catch(fail);
  if (e.status === 'error') { console.error(e.error); guard(analysisFailed)(e.error); }
}
async function finishAnalysis() {
  const mine = p, d = M.dir(p.id);
  progress = 0.98; renderJob('Рисую волны речи и фона');
  for (const k of ['bg', 'vocals']) await peaksFrom(`${d}/${k}.m4a`, `${d}/peaks-${k}.bin`, mine.duration);
  mine.an.status = 'done'; mine.stems = true;
  await M.saveProject(mine);
  if (p !== mine) return;
  stemsReady = true; renderJob(); // подключим дорожки, когда плеер и запись свободны
  if (!p.segs.length) return refreshList();
  const lost = p.characters.filter(c => c.how === 'имя не прозвучало').length;
  toast(`Готово: ${plural(p.segs.length, 'реплика', 'реплики', 'реплик')}.` + (lost ? ' Не все имена прозвучали. Нажмите на имя над волной, чтобы вписать.' : ''));
}
async function analysisFailed(error) {
  p.an.status = 'error'; p.an.error = error; renderJob(); save();
  if (!p.segs.length) return byPauses(`Распознать речь не вышло: ${error}. Реплики нарезаны по паузам, текст можно вписать.`);
  toast(`Распознавание остановилось: ${error}. Готовые реплики сохранены, продолжить можно в меню проекта.`);
}
function byPauses(text) {
  const list = peaks.mix ? splitByPauses(peaks.mix.levels[0]) : [];
  if (p.an.status === 'run') p.an.status = 'done';
  M.setLines(p, list); touched(); render();
  if (list.length) toast(text || `Нарезано по паузам: ${plural(list.length, 'реплика', 'реплики', 'реплик')}. Нажмите на реплику, чтобы вписать текст и имя.`);
}
function renderJob(text) {
  const b = $('#job'); b.hidden = p.an?.status !== 'run'; if (b.hidden) return;
  b.replaceChildren(h('div', { class: 'rowline' }, h('span', { class: 'small' }, text || (progress ? `Распознаю речь и имена · ${Math.round(progress * 100)}%` : 'Готовлю распознавание')), btn('Стоп', stopAnalysis, 'small')),
    h('div', { class: 'prog' }, h('i', { style: `width:${Math.max(3, progress * 100)}%` })));
}
async function stopAnalysis() {
  toast('Останавливаю'); await P.analyzeCancel(p.id); p.an.status = 'stopped'; save(); renderJob(); renderLines();
}
function restartAnalysis(want) {
  const go = async () => {
    closeSheet(); toast('Начинаю заново'); const d = M.dir(p.id);
    await P.analyzeCancel(p.id); for (const f of ['analysis.json', 'takes']) await P.remove(`${d}/${f}`).catch(() => {});
    p.segs = []; p.characters = []; filter = sel = null; progress = 0; p.an = { status: 'run', n: 0, want };
    touched(); await save.flush(); render(); await startAnalysis();
  };
  return p.segs.some(s => s.take || s.who) ? confirmSheet('Распознать заново?', 'Реплики, правки и ваши записи к ним в этом проекте будут удалены.', 'Распознать', go) : go();
}
async function importSubs() {
  const tmp = `${M.dir(p.id)}/subs.tmp`;
  const f = await P.pick(tmp, { types: ['application/x-subrip', 'text/*', 'application/octet-stream'], accept: '.srt,.vtt' }); if (!f) return;
  const list = parseSubtitles(decodeText(await P.read(tmp))).filter(l => l.t0 < p.duration); await P.remove(tmp);
  if (!list.length) throw new Error('В файле не нашлось реплик с таймкодами. Нужен SRT или VTT.');
  const go = async () => {
    await P.analyzeCancel(p.id); if (p.an) p.an.status = 'done';
    await P.remove(`${M.dir(p.id)}/takes`).catch(() => {}); M.setLines(p, list); filter = sel = null; touched(); await save.flush(); closeSheet(); render();
  };
  return p.segs.some(s => s.take) ? confirmSheet('Заменить реплики?', 'Текущие реплики и ваши записи к ним будут удалены.', 'Заменить', go) : go();
}
function projectSheet() {
  const name = h('input', { value: p.name, maxLength: 120 });
  const langs = [['auto', 'Определять самому'], ['ru', 'Русский'], ['uk', 'Українська'], ['en', 'English'], ['pl', 'Polski'], ['de', 'Deutsch'], ['fr', 'Français'], ['es', 'Español'], ['it', 'Italiano'], ['ja', '日本語']];
  const lang = h('select', {}, langs.map(([v, t]) => h('option', { value: v, selected: v === (p.an?.want || 'auto') }, t)));
  sheet('Проект', h('label', { class: 'field' }, 'Название', name),
    p.hasAudio && P.isNative && h('label', { class: 'field' }, 'Язык речи в видео', lang),
    p.hasAudio && P.isNative && ['stopped', 'error'].includes(p.an?.status) && btn('Продолжить распознавание', () => { closeSheet(); return startAnalysis(); }, 'wide'),
    p.hasAudio && P.isNative && btn('Распознать заново', () => restartAnalysis(lang.value), 'wide'),
    btn('Взять реплики из файла субтитров', importSubs, 'wide'),
    btn('Сохранить', () => { p.name = name.value.trim() || p.name; $('#title').textContent = p.name; save(); closeSheet(); }, 'main wide'));
}

// ---------- правка в одно касание под волной ----------
function renderQuick() {
  const q = $('#quick'), s = sel && p.segs.find(x => x.id === sel); q.hidden = !s; if (!s) return;
  const c = M.charOf(p, s);
  q.style.setProperty('--c', c.color);
  q.replaceChildren(h('button', { class: 'nm', onclick: () => whoSheet(s) }, c.name),
    h('textarea', { rows: 1, value: s.text, placeholder: 'Текст реплики', 'aria-label': 'Текст реплики', oninput: e => {
      // Строку в списке меняем на месте: если её пересоздать, следующее касание по кнопке пропадёт.
      s.text = e.target.value; save();
      const t = $(`#l-${s.id} .tx`); if (t) { t.textContent = s.text || 'Без текста'; t.classList.toggle('none', !s.text); }
    } }));
}
function whoSheet(s) {
  const c = M.charOf(p, s), n = p.segs.filter(x => x.ch === s.ch).length;
  const input = h('input', { value: '', placeholder: 'Новое имя', maxLength: 40, autocapitalize: 'words' });
  const taken = new Set(p.characters.map(x => x.name)), hints = M.mentionedNames(p).filter(x => !taken.has(x));
  const done = () => { touched(); closeSheet(); render(); };
  const pick = x => { s.ch = x.id; s.who = true; done(); };
  sheet('Кто говорит', h('p', { class: 'dim' }, s.text ? `«${s.text}»` : `Реплика на ${fmt(s.t0, true)}`),
    h('div', { class: 'sw' }, p.characters.map(x => h('button', { class: 'chip who', style: `--c:${x.color}`, 'aria-pressed': String(x === c), onclick: () => pick(x) }, x.name))),
    h('label', { class: 'field' }, 'Другое имя', input),
    hints.length > 0 && h('div', { class: 'sw' }, hints.map(t => h('button', { class: 'chip all who', onclick: () => { input.value = t; } }, t))),
    h('div', { class: 'two' },
      btn('Только здесь', () => { const t = input.value.trim(); if (!t) return toast('Впишите имя'); pick(M.addCharacter(p, t, 'вручную')); }),
      btn(`Везде (${n})`, () => { const t = input.value.trim(); if (!t) return toast('Впишите имя'); rename(c, t); }, 'main')),
    btn('Цвет и объединение героев', () => nameSheet(c), 'wide'));
}
function rename(c, name) {
  const same = p.characters.find(x => x !== c && x.name.toLowerCase() === name.toLowerCase());
  if (same) return merge(c, same);
  if (name !== c.name) { c.name = name; c.how = 'исправлено вручную'; c.auto = false; for (const s of p.segs) if (s.ch === c.id) s.who = true; }
  touched(); closeSheet(); render();
}

// ---------- громкость, эффекты, настройки ----------
function mixerSheet() {
  const upd = f => v => { f(v); touched(); };
  sheet('Громкость и эффекты',
    p.stems ? range('Фон: музыка и шумы', 0, 1.5, 0.05, p.mix.bg, pct, upd(v => { p.mix.bg = v; }))
      : range('Оригинал под моей репликой', 0, 1, 0.05, p.mix.duck, pct, upd(v => { p.mix.duck = v; })),
    !p.stems && h('p', { class: 'dim small' }, p.an?.status === 'run' ? 'Фон ещё отделяется от речи. Когда закончится, музыка и шумы под вашей репликой останутся как были.' : 'Фон не отделён от речи, поэтому под вашей репликой приглушается весь звук.'),
    range('Моя озвучка', 0, 2, 0.05, p.mix.voice, pct, upd(v => { p.mix.voice = v; })),
    h('b', {}, 'Свои эффекты'),
    ...p.sfx.map(f => h('div', { class: 'field' }, h('div', { class: 'rowline' }, h('span', { style: 'color:var(--text);font-size:16px' }, `${f.name} · ${fmt(f.t, true)}`),
      btn('Слушать', () => { closeSheet(); setMode('dub'); engine.seek(Math.max(0, f.t - 0.5)); return engine.play(f.t + f.dur + 0.3); }, 'small'),
      btn('Удалить', async () => { p.sfx = p.sfx.filter(x => x !== f); touched(); await P.remove(f.path); mixerSheet(); }, 'small')),
      range('Громкость', 0, 2, 0.05, f.gain, pct, upd(v => { f.gain = v; })))),
    btn(`Добавить звук на ${fmt(engine.t, true)}`, addSfx, 'wide'),
    btn('Готово', () => { closeSheet(); }, 'main wide'));
}
async function addSfx() {
  const t = engine.t, a = await pickAudio(`${M.dir(p.id)}/import.tmp`); if (!a) return;
  if (a.buf.duration > 300) throw new Error('Эффект длиннее 5 минут. Возьмите файл короче.');
  const path = `${M.dir(p.id)}/sfx/${uid()}.wav`, ch = [a.buf.getChannelData(0)]; if (a.buf.numberOfChannels > 1) ch.push(a.buf.getChannelData(1));
  await P.write(path, encodeWav(ch, a.buf.sampleRate));
  const f = { id: uid(), name: a.name, path, t, dur: a.buf.duration, gain: 1 };
  p.sfx.push(f); timeline.selSfx = f.id; touched(); closeSheet(); toast('Эффект добавлен. Потяните его по нижней дорожке, чтобы сдвинуть.');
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
  engine.pause(); await save.flush();
  const done = p.segs.filter(M.isDubbed).length, miss = p.segs.filter(s => s.dub && !s.take).length;
  if (!done && !p.sfx.length) return toast('Пока нечего склеивать: запишите хотя бы одну реплику.');
  sheet('Экспорт в MP4',
    h('p', {}, `Ваших реплик: ${done}. ${p.sfx.length ? `Эффектов: ${p.sfx.length}. ` : ''}Картинка не пережимается, качество останется исходным.`),
    miss > 0 && h('p', { class: 'dim' }, `Отмечены, но не записаны: ${miss}. Там останется оригинальный голос.`),
    btn('Собрать видео', runExport, 'main wide'));
}
async function runExport() {
  if (!P.isNative) return toast('Экспорт работает в приложении на телефоне. В браузере нет FFmpeg.');
  let stop = false;
  const say = progressSheet('Собираю видео', () => { stop = true; P.ffmpegCancel(); });
  const d = M.dir(p.id), out = `${d}/export.mp4`;
  const { steps, tmp } = buildMixdown(p, { video: P.abs(p.video), bg: P.abs(`${d}/bg.m4a`), vocals: P.abs(`${d}/vocals.m4a`), tmp: i => P.abs(`${d}/mix-${i}.flac`), out: P.abs(out), clip: P.abs }, p.hasAudio);
  const total = steps.reduce((a, s) => a + s.weight, 0); let done = 0; busy = 'export'; P.keepAwake(true);
  try {
    for (const s of steps) {
      if (stop) throw Object.assign(new Error('Отменено'), { code: 'CANCELLED' });
      say(s.label, done / total);
      await P.ffmpeg(s.args, s.duration, x => say(s.label, (done + x * s.weight) / total)); done += s.weight;
    }
    say('Сохраняю в галерею', 1);
    const name = `${p.name.replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 80)} (мой дубляж).mp4`;
    await P.saveToGallery(out, name);
    sheet('Видео в галерее', h('p', {}, `Папка Movies/DubLab, файл «${name}».`), btn('Хорошо', closeSheet, 'main wide'));
  } catch (e) { closeSheet(); if (e.code === 'CANCELLED' || stop) toast('Экспорт отменён'); else throw e; }
  finally { busy = null; P.keepAwake(false); for (const f of [out, ...tmp.map((_, i) => `${d}/mix-${i}.flac`)]) await P.remove(f).catch(() => {}); }
}

// ---------- кнопки и общий цикл ----------
const timeline = new Timeline($('#wave'), $('#map'), {
  takePeaks(s) {
    const c = timeline.takePeaks.get(s.id); if (c?.path === s.take.path) return c.pk;
    const pk = new Peaks(Uint8Array.from(atob(s.take.peaks), x => x.charCodeAt(0))); timeline.takePeaks.set(s.id, { path: s.take.path, pk }); return pk;
  },
  tap(hit, t) {
    if (hit?.kind === 'name') { select(hit.seg.id); return whoSheet(hit.seg); }
    if (hit?.sfx) { select(null); timeline.selSfx = hit.sfx.id; timeline.changed(); return; }
    if (hit?.seg) { if (filter && hit.seg.ch !== filter) { filter = null; render(); } select(hit.seg.id, true); } else if (sel) select(null);
    timeline.selSfx = null; engine.seek(t); timeline.dirty = true;
  },
  edited(hit) { p.segs.sort((a, b) => a.t0 - b.t0); touched(); if (hit.seg) refreshLine(hit.seg); },
});
function setMode(m) { engine.setMode(m); $('#m-orig').setAttribute('aria-pressed', String(m === 'orig')); $('#m-dub').setAttribute('aria-pressed', String(m === 'dub')); }
const toggle = guard(() => { if (swallow) { swallow = false; return; } if (aiming || !$('#booth').hidden) return; return engine.playing ? engine.pause() : engine.play(); });
$('#play').onclick = $('#playbig').onclick = toggle;
$('#m-orig').onclick = () => setMode('orig');
$('#m-dub').onclick = () => { setMode('dub'); if (!p.segs.some(M.isDubbed) && !p.sfx.length) toast('Записей пока нет: звучит оригинал.'); };
$('#zin').onclick = () => timeline.zoom(1.6); $('#zout').onclick = () => timeline.zoom(1 / 1.6);
$('#back').onclick = () => window.dublabBack();
$('#mixer').onclick = mixerSheet; $('#export').onclick = guard(exportSheet);
$('#title').onclick = projectSheet;
document.addEventListener('visibilitychange', () => { if (document.hidden && p) { if (!$('#booth').hidden) booth.close(); engine.pause(); save.flush(); } });

const ICON = { play: 'M8 5.5v13l11-6.5z', pause: 'M8 6v12M16 6v12' }; let lastPlay = null, lastNow = null;
function loop(now) {
  if (p) {
    engine.tick(now); booth.tick(); timeline.frame(now);
    const t = engine.t; $('#clock').textContent = fmt(t, true);
    if (lastPlay !== engine.playing) { lastPlay = engine.playing; $('#play').replaceChildren(svg(lastPlay ? ICON.pause : ICON.play)); $('#stage').classList.toggle('playing', lastPlay); }
    renderSpeakers(t);
    if (stemsReady && !engine.playing && $('#booth').hidden) { stemsReady = false; guard(async () => { const t0 = engine.t; await loadPeaks(); await reload(); engine.seek(t0); })(); }
    if (engine.playing) {
      const s = p.segs.find(q => t >= q.t0 && t <= q.t1);
      if (s?.id !== lastNow) { if (lastNow) $('#l-' + lastNow)?.classList.remove('now'); lastNow = s?.id ?? null; if (s) $('#l-' + s.id)?.classList.add('now'); }
    }
  }
  requestAnimationFrame(loop);
}

guard(async () => {
  await P.init();
  const b = await P.read('settings.json'); if (b) Object.assign(settings, JSON.parse(new TextDecoder().decode(b)));
  await goHome(); requestAnimationFrame(loop);
})();
// Точка входа для проверки на эмуляторе: файл уже лежит в projects/<id>/source.
window.dublabImport = (id, name) => { guard(importProject)(id, `${M.dir(id)}/source`, name); };
if (!P.isNative) window.__dub = { get p() { return p; }, engine, timeline, settings }; // для отладки в браузере

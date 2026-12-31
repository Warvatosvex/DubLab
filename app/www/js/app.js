import * as P from './platform.js';
import { h, $, fmt, plural, debounce, uid, clamp, diskText, PALETTE, encodeWav } from './util.js';
import { Peaks, computePeaks, splitByPauses } from './peaks.js';
import * as M from './model.js';
import { Engine } from './engine.js';
import { Timeline } from './timeline.js';
import { Recorder } from './recorder.js';
import { Booth } from './booth.js';
import { saveTake, silence, trimmed, lostDraft, rescue } from './takes.js';
import { RecError } from './recorder.js';
import { backup, sizes, readBackup, restore } from './backup.js';
import { importVideo, peaksFrom, thumbOf } from './media.js';
import { parseSubtitles, decodeText } from './subtitles.js';
import { readState, readAnalysis, applyAnalysis, upgrade, VERSION } from './analysis.js';
import { buildMixdown } from './mixdown.js';
import { VirtualList } from './list.js';
import * as C from './cloud.js';
import { Sync } from './sync.js';
import { lightTake } from './coop.js';
import { setWiki } from './analysis.js';
import { isName, fold } from './cast.js';
import { coopUi } from './coop-ui.js';
import { me, owner, ready, takeBy, friendName } from './coop.js';

const settings = { latency: 0, monitor: false, denoise: false, wiki: true };
const saveSettings = () => P.write('settings.json', JSON.stringify(settings));

let p = null;             // открытый проект
let filter = null;        // id персонажа в фильтре
let sel = null;           // id выбранной реплики
let peaks = {};           // mix | bg | vocals
let lastNow = null;       // реплика, которая звучит сейчас
let busy = null;          // идёт долгая работа, «Назад» её не закрывает
const video = $('#video'), engine = new Engine(video);
const recorder = { get r() { return this._r ??= new Recorder(engine.ctx); } };
const save = debounce(() => p && M.saveProject(p).catch(() => {}), 250); // об ошибке скажет строка состояния

// ---------- сохранение: что уже на диске ----------
let saved = 'saved', savedAt = Date.now(), retry = 0;
M.onSave((id, st, e) => {
  if (p?.id !== id) return;
  if (st === 'error') { console.error(e); if (saved !== 'error') toast('Проект не сохранился: ' + diskText(e)); clearTimeout(retry); retry = setTimeout(() => p?.id === id && M.saveProject(p).catch(() => {}), 5000); }
  if (st === 'saved') { savedAt = Date.now(); sync.soon(); }
  saved = st; showSaved();
});
const doneOf = q => { let a = 0, b = 0; for (const s of q.segs) if (s.dub) { b++; if (s.take) a++; } return [a, b]; };
function showSaved() {
  if (!p) return; const [a, b] = doneOf(p), t = `Озвучено ${a} / ${b}${b < 1000 ? ' ' + plural(b, 'реплика', 'реплики', 'реплик').split(' ')[1] : ''} • ${{ saved: C.user() && sync.state === 'ok' && !p.room ? 'В облаке' : 'Сохранено', saving: 'Сохраняю…', error: 'Не сохранено' }[saved]}`, el = $('#saved');
  if (el.textContent !== t) el.textContent = t; el.classList.toggle('bad', saved === 'error');
}
async function saveSheet() {
  engine.pause(); saveSession(true); await M.saveProject(p); const z = await sizes(p), gb = n => n < 1e6 ? 'меньше 1 МБ' : n < 1e9 ? Math.round(n / 1e6) + ' МБ' : (n / 1e9).toFixed(1).replace('.', ',') + ' ГБ', q = p;
  const file = withFilm => guard(async () => {
    const say = progressSheet('Собираю копию'); busy = 'file'; let r;
    try { r = await backup(q, withFilm, x => say(withFilm ? 'Проект и фильм' : 'Проект', x)); } finally { busy = null; closeSheet(); }
    sheet('Копия готова', h('p', {}, `«${r.name}», ${gb(r.size)}`), h('p', { class: 'dim small' }, 'Сохраните её вне приложения: в загрузках, на диске или в облаке. Открыть копию можно с главного экрана.'),
      btn('Сохранить на устройство', async () => { if (await P.saveAs(r.path, r.name)) { closeSheet(); toast('Копия сохранена'); await P.remove('share').catch(() => {}); } }, 'main wide'), P.isNative && !P.isDesktop && btn('Отправить', () => P.share({ path: r.path, name: r.name }), 'wide'));
  });
  sheet('Проект сохранён', h('p', { class: 'dim' }, `${$('#saved').textContent.split(' • ')[0]}. Приложение само сохраняет каждое действие. Копия в файл нужна на случай, если телефон сломается или приложение удалят.`),
    btn(`Копия без фильма · ${gb(z.light)}`, file(false), 'main wide'), btn(`Копия с фильмом · ${gb(z.full)}`, file(true), 'wide'), h('p', { class: 'dim small' }, 'Без фильма в файле реплики, герои и все записи. На другом устройстве понадобится тот же фильм.'));
}

// ---------- место, где остановились ----------
let ses = '', sesAt = 0;
function saveSession(now) {
  const s = p ? { id: p.id, screen: !$('#room').hidden ? 'room' : $('#booth').hidden ? 'editor' : 'booth', t: +engine.t.toFixed(2), sel, filter, mode: engine.mode, pps: +timeline.pps.toFixed(3), y: Math.round($('#work').scrollTop), top: list.anchor(), ...(!$('#booth').hidden && { seg: booth.seg?.id, kind: booth.kind }) } : {}, j = JSON.stringify(s);
  if (j === ses || (!now && Date.now() - sesAt < (engine.playing ? 3000 : 800))) return;
  ses = j; sesAt = Date.now(); P.write('session.json', j).catch(() => {});
}
async function resume(q, s) {
  await openProject(q); if (p?.id !== s.id) return;
  if (s.screen === 'room') { if (p.room) await openRoom(p); return; }
  if ($('#editor').hidden) return;
  if (p.characters.some(c => c.id === s.filter)) { filter = s.filter; render(); }
  if (s.pps > 0) timeline.pps = s.pps; setMode(s.mode === 'dub' ? 'dub' : 'orig'); engine.seek(s.t || 0); $('#work').scrollTop = s.y || 0; if (s.top) list.toAnchor(s.top);
  const at = p.segs.find(x => x.id === (s.seg || s.sel)); if (at) select(at.id);
  if (s.screen === 'booth' && at) {
    const l = s.kind === 'mine' && p.room ? mineLines() : s.kind === 'all' ? (visible().includes(at) ? visible() : p.segs) : s.kind === 'cast' && p.setup ? p.segs.filter(x => x.dub && p.setup.ids.includes(x.ch)) : [at], i = l.indexOf(at);
    if (i >= 0) record(l, i, s.kind);
  }
}
/** Запись, прерванная сбоем: звук остался на диске */
async function offerDraft(q) {
  const d = await lostDraft(q); if (!d || p !== q) return;
  sheet('Запись прервалась', h('p', {}, `Реплика «${d.seg.text || fmt(d.seg.t0)}»: на диске осталось ${d.seconds.toFixed(1).replace('.', ',')} с. ${d.seg.take ? 'Прежняя запись цела.' : ''}`),
    btn('Повторить запись', async () => { await d.drop(); if (p.room) { const l = mineLines(); record(l, Math.max(0, l.indexOf(d.seg)), 'mine'); } else record([d.seg], 0, 'one'); }, 'rec wide'),
    btn('Взять то, что записалось', async () => { const t = await rescue(p, d); await putTake(d.seg, t); await d.drop(); closeSheet(); if (!$('#booth').hidden) booth.close(); render(); select(d.seg.id); await listen(d.seg, 'dub'); }, 'wide'),
    btn('Удалить черновик', async () => { await d.drop(); closeSheet(); }, 'wide quiet'));
}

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
  engine.pause(); await booth.job?.catch(() => {}); await save.flush(); duo.coop.detach(); p = proc = null; P.keepAwake(false); sel = filter = null;
  video.removeAttribute('src'); video.load(); const home = $('#home'); screen('home');
  const list = await M.loadIndex();
  for (const x of list) if (x.run && !live.has(x.id)) { const st = await readState(x.id); if (st?.progress) live.set(x.id, st.done ? 1 : st.progress); }
  shelf = await Promise.all(list.map(async x => ({ ...x, pic: await P.exists(`${M.dir(x.id)}/thumb.jpg`) ? await P.url(`${M.dir(x.id)}/thumb.jpg`, x.updated) : null })));
  home.replaceChildren(
    h('header', {}, h('h1', {}, 'Моя библиотека'), h('button', { class: 'ico', 'aria-label': 'Настройки', onclick: settingsSheet }, svg('M4 7h9M17 7h3M4 17h3M11 17h9M15 4.5v5M9 14.5v5'))),
    h('button', { id: 'acc', onclick: accountSheet }),
    h('div', { class: 'pair' }, h('button', { class: 'new', onclick: guard(createProject) }, svg('M12 5v14M5 12h14'), h('div', {}, h('b', {}, 'Открыть видео'), h('span', {}, 'До 3 часов'))),
      h('button', { class: 'new second', onclick: () => duo.entry() }, svg('M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.5 20c.4-3.6 3-5.5 6.5-5.5s6.1 1.9 6.5 5.5M16 4.3a3.5 3.5 0 0 1 0 6.5M18 14.9c2 .7 3.2 2.4 3.5 5.1'), h('div', {}, h('b', {}, 'С другом'), h('span', {}, 'По коду или файлом')))),
    h('div', { id: 'tabs' }), h('div', { id: 'shelf' }),
    h('button', { class: 'btn wide quiet', onclick: guard(() => duo.openFile()) }, 'Открыть копию проекта из файла'));
  drawShelf(); drawAccount(); sync.soon();
  saveSession(true);
}
let shelf = [], tab = 'all';
const STATE = { todo: 'Не начато', work: 'В процессе', done: 'Озвучено' };
/** Проекты этого устройства и те, что пока лежат только в облаке */
function books() {
  const here = new Set(shelf.map(x => x.id)), R = new Map(sync.remote.map(r => [r.id, r]));
  return [...shelf.map(x => ({ ...x, total: x.total ?? x.lines, cloud: R.has(x.id) && !R.get(x.id).deleted })), ...sync.remote.filter(r => !r.deleted && !here.has(r.id)).map(r => ({ id: r.id, name: r.name, duration: r.duration, dubbed: r.done, total: r.total, tried: r.tried, names: r.names || [], updated: Date.parse(r.updated_at), cloud: true, away: true }))]
    .map(x => ({ ...x, st: x.run ? 'work' : M.projectState(x.dubbed, x.total, x.tried) })).sort((a, b) => b.updated - a.updated);
}
function drawShelf() {
  const box = $('#shelf'); if (!box || $('#home').hidden) return;
  const all = books(), n = k => all.filter(x => x.st === k).length; if (tab !== 'all' && !n(tab)) tab = 'all';
  const tabs = h('div', { id: 'tabs', role: 'group', hidden: all.length < 2 }, [['all', 'Все', all.length], ...Object.entries(STATE).map(([k, t]) => [k, t, n(k)])].map(([k, t, c]) => (k === 'all' || c > 0) && h('button', { class: 'tab st-' + k, 'aria-pressed': String(tab === k), onclick: () => { tab = k; drawShelf(); } }, t, h('i', {}, c))));
  const list = all.filter(x => tab === 'all' || x.st === tab), next = h('div', { id: 'shelf' }, list.length ? list.map(book) : h('p', { class: 'empty' }, 'Здесь появятся ваши серии и фильмы. Записи и правки сохраняются сами.'));
  if ($('#tabs').outerHTML !== tabs.outerHTML) $('#tabs').replaceWith(tabs); if (box.outerHTML !== next.outerHTML) box.replaceWith(next);
}
function book(x) {
  const info = exports.has(x.id) ? exportText(x.id) : x.run ? runText(x.id) : x.total ? `${x.dubbed} из ${x.total}` : 'без реплик';
  return h('div', { class: `proj st-${x.st}` },
    h('button', { onclick: guard(() => x.away ? bring(x) : openProject(x.id)) }, x.pic ? h('img', { src: x.pic, alt: '' }) : h('div', { class: 'ph' }, x.away && svg('M7 18.5a4.5 4.5 0 0 1-.6-8.96A6 6 0 0 1 18 10.5a4 4 0 0 1-.5 8M12 12v7M9 16.5l3 3 3-3')),
      h('div', { style: 'min-width:0;flex:1' }, h('b', {}, x.name),
        h('div', { class: 'small stl' }, h('i', { class: 'spot' }), STATE[x.st], h('span', { class: 'dim', 'data-run': x.run || exports.has(x.id) ? x.id : null }, info)),
        h('div', { class: 'prog' }, h('i', { style: `width:${x.total ? x.dubbed / x.total * 100 : 0}%` })),
        h('div', { class: 'names' }, h('span', { class: 'dim' }, `${fmt(x.duration)}${x.room ? ' · с другом' : ''}${x.away ? ' · в облаке' : ''}`), x.names.slice(0, 4).map(([n, c]) => h('span', { style: `color:${c}` }, n))))),
    h('button', { class: 'ico', 'aria-label': 'Удалить проект', onclick: () => dropBook(x) }, svg('M6 7h12M10 7V5h4v2M8 7l1 12h6l1-12')));
}
function dropBook(x) {
  const here = async () => { toast('Удаляю'); await P.analyzeCancel(x.id); await P.exportCancel(x.id); exports.delete(x.id); live.delete(x.id); await M.deleteProject(x.id); delete sync.marks[x.id]; await sync.keep(); };
  if (!x.cloud || !C.user()) return confirmSheet('Удалить проект?', `«${x.name}», все записи и копия видео внутри приложения. Исходный файл останется.`, 'Удалить', async () => { await here(); await goHome(); });
  sheet('Удалить проект?', h('p', { class: 'dim' }, x.away ? `«${x.name}» лежит только в облаке. Записи пропадут навсегда.` : `«${x.name}». Исходный файл фильма останется.`),
    !x.away && btn('Только с этого устройства', async () => { closeSheet(); await here(); await goHome(); }, 'wide'),
    btn('Удалить везде', async () => { closeSheet(); await sync.remove(x.id); if (!x.away) await here(); await sync.run(); await goHome(); }, 'rec wide'), btn('Отмена', closeSheet, 'wide quiet'));
}
async function bring(x) {
  const say = progressSheet('Загружаю проект'); busy = 'file'; let q;
  try { q = await sync.bring(x.id, v => say('Реплики и записи', v)); } finally { busy = null; closeSheet(); }
  await openProject(q.id);
}

// ---------- аккаунт ----------
const ago = t => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'только что' : m < 60 ? `${m} мин назад` : `в ${new Date(t).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}`; };
const syncText = () => ({ run: sync.part ? `Отправляю записи · ${Math.round(sync.part.x * 100)}%` : 'Синхронизирую…', ok: `Синхронизировано ${ago(sync.at)}`, wait: 'Нет связи. Отправлю, когда появится интернет', auth: 'Нужно войти ещё раз', error: sync.error || 'Не всё синхронизировано' })[sync.state] || 'Ещё не синхронизировано';
function drawAccount() {
  const b = $('#acc'); if (!b) return; const u = C.user(); b.className = u ? 'on s-' + sync.state : '';
  b.replaceChildren(svg('M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4.5 20.5c.6-4 3.6-6 7.5-6s6.9 2 7.5 6'), h('div', {}, h('b', {}, u ? u.email : 'Войти в аккаунт'), h('span', {}, u ? syncText() : 'Озвучивайте с телефона и ПК: прогресс будет общим')));
}
function accountSheet() {
  const u = C.user();
  if (u) return sheet('Аккаунт', h('p', {}, u.email), h('p', { class: 'dim' }, syncText() + '.'), h('p', { class: 'dim small' }, 'В облаке хранятся реплики, герои, статусы и ваши записи. Сам фильм туда не отправляется, только его звук в низком качестве, чтобы можно было продолжить там, где фильма нет.'),
    btn('Синхронизировать сейчас', async () => { closeSheet(); await sync.run(); if (['error', 'wait', 'auth'].includes(sync.state)) toast(syncText()); }, 'main wide'),
    btn('Выйти', () => confirmSheet('Выйти из аккаунта?', 'Проекты на этом устройстве останутся, но перестанут синхронизироваться.', 'Выйти', async () => { await C.signOut(); await sync.forget(); drawAccount(); drawShelf(); }, 'main'), 'wide quiet'));
  let fresh = false;
  const mail = h('input', { type: 'email', name: 'email', autocomplete: 'username', inputmode: 'email', autocapitalize: 'none', placeholder: 'mail@example.com', required: true }), pass = h('input', { type: 'password', name: 'password', autocomplete: 'current-password', minLength: 6, placeholder: 'Не меньше 6 символов', required: true }), note = h('p', { class: 'bad', role: 'alert' });
  const go = h('button', { class: 'btn main wide', type: 'submit' }, 'Войти'), flip = h('button', { class: 'btn wide quiet', type: 'button', onclick: () => { fresh = !fresh; go.textContent = fresh ? 'Создать аккаунт' : 'Войти'; flip.textContent = fresh ? 'У меня уже есть аккаунт' : 'Создать новый аккаунт'; pass.autocomplete = fresh ? 'new-password' : 'current-password'; note.textContent = ''; } }, 'Создать новый аккаунт');
  sheet('Вход в аккаунт', h('p', { class: 'dim' }, 'Один аккаунт на телефоне, ПК и в браузере. Проекты с этого устройства добавятся в него.'),
    h('form', { onsubmit: async e => {
      e.preventDefault(); note.textContent = ''; go.disabled = true; const was = go.textContent; go.textContent = 'Подождите…';
      try {
        const ok = fresh ? await C.signUp(mail.value.trim(), pass.value) : !!await C.signIn(mail.value.trim(), pass.value);
        if (!ok) { flip.click(); note.className = 'dim'; note.textContent = `Мы отправили письмо на ${mail.value.trim()}. Нажмите ссылку в нём, вернитесь сюда и войдите. Страница, которая откроется по ссылке, может показать ошибку: почта всё равно подтвердится.`; return; }
        closeSheet(); drawAccount(); sync.run();
      } catch (x) { note.className = 'bad'; note.textContent = x.message; } finally { go.disabled = false; if (go.textContent === 'Подождите…') go.textContent = was; }
    } }, h('label', { class: 'field' }, 'Почта', mail), h('label', { class: 'field' }, 'Пароль', pass), note, go, flip));
}
const sync = new Sync({
  current: id => p?.id === id ? p : proc?.q?.id === id ? proc.q : null, busy: id => proc?.id === id || (p?.id === id && (!!onAir() || ['rec', 'lead', 'saving'].includes(booth.state) || !!aiming)),
  applied(q, drop) { for (const f of drop) { engine.forget(f); dropFile(f); } if (showing(q)) { prune(); if ($('#booth').hidden) { engine.refresh(); render(); showSaved(); } } },
  state() { drawAccount(); drawShelf(); showSaved(); }, decode: b => engine.ctx.decodeAudioData(b),
  async packed(q, t) { const f = P.isWeb ? t.path : await lightTake(q, t), b = await P.read(f); if (!b) return null; return P.isWeb && /\.wav$/.test(f) ? (await import('./web.js')).toAac(b) : new Uint8Array(b); },
});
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
  if (q.an.keep) { q.an.keep = false; q.an.n = st.lines.length; } else await applyAnalysis(q, st); // keep: реплики уже есть, нужен был только звук
  mine.target = Math.max(mine.target, 0.99);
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
async function byPauses(q, note = 'Реплики нарезаны по паузам. Текст и имена сами распознают версии для Windows и Android; готовый проект оттуда можно открыть здесь копией.') {
  const b = await P.read(`${M.dir(q.id)}/peaks-mix.bin`);
  M.setLines(q, b ? splitByPauses(new Uint8Array(b)) : []); q.an.status = 'error'; await M.saveProject(q);
  if (proc?.q === q) await finale(proc, note);
}
$('#pback').onclick = () => window.dublabBack();
$('#pcancel').onclick = () => confirmSheet('Отменить обработку?', 'Видео удалится из приложения. Исходный файл в телефоне останется.', 'Отменить', async () => {
  const id = proc.id; await goHome(); toast('Отменяю'); await P.analyzeCancel(id); live.delete(id); await M.deleteProject(id); await goHome();
});

// ---------- редактор ----------
/** Файл из другого места: копия проекта или пакет друга */
async function openAny(tmp) {
  closeSheet();
  const drop = () => P.remove(tmp).catch(() => {}); let b;
  try { b = await readBackup(tmp); } catch (e) { await drop(); throw e; }
  if (!b) return duo.accept(tmp);
  await goHome();
  const go = replace => async () => {
    const say = progressSheet('Открываю копию'); busy = 'file'; let q;
    try { q = await restore(tmp, b, replace, x => say(b.head.project.name, x)); } finally { busy = null; closeSheet(); }
    await drop(); await openProject(q.id); toast('Копия открыта');
  };
  if (!b.here) return go(false)();
  const [n, all] = doneOf(b.head.project);
  sheet('Такой проект уже есть', h('p', { class: 'dim' }, `В копии от ${new Date(b.head.saved).toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })} озвучено ${n} из ${all}.`),
    btn('Открыть рядом, как новый', go(false), 'main wide'), btn('Заменить проект копией', go(true), 'wide'), btn('Отмена', () => { closeSheet(); return drop(); }, 'wide quiet'));
}
/** Проект из копии без фильма: просим тот же файл */
async function filmSheet(q) {
  const snd = !q.video && await sync.hasScene(q.id).catch(() => false);
  sheet('Нужен фильм', h('p', { class: 'dim' }, `Реплики и записи «${q.name}» уже здесь, а самого фильма на этом устройстве нет. Выберите тот же файл: он длится ${fmt(q.duration)}.${snd ? ' Или озвучивайте под звук: видео добавите позже.' : ''}`),
    btn('Выбрать фильм', async () => {
      const src = `${M.dir(q.id)}/source`; let say; const show = (t, x) => { say ??= (busy = 'file', progressSheet('Открываю фильм')); say(t, x); };
      const f = await P.pick(src, { types: ['video/*', 'application/x-matroska', 'application/octet-stream'], accept: 'video/*,.mkv', onProgress: x => show('Копирую', x) }); if (!f) return;
      try {
        show('Проверяю', 0); const len = P.isNative ? +(await P.probe(src)).format.duration : q.duration;
        if (Math.abs(len - q.duration) > 1.5) { await P.remove(src); throw new Error('Это другой файл: длительность не совпадает, реплики окажутся не на своих местах.'); }
        const old = q.video, r = await importVideo(q.id, src, show); q.video = r.video; q.hasAudio = r.hasAudio; if (old && old !== r.video) await P.remove(old).catch(() => {});
      } finally { busy = null; closeSheet(); }
      if (P.isNative && q.hasAudio) { for (const x of ['analysis.json', 'lines.jsonl']) await P.remove(`${M.dir(q.id)}/${x}`).catch(() => {}); q.an = { ...q.an, status: 'run', keep: true }; }
      if (p === q) p = null; await M.saveProject(q); await openProject(q.id);
    }, 'main wide'), snd && btn('Продолжить со звуком', async () => {
      const say = progressSheet('Загружаю звук фильма'); busy = 'file'; say('Около 14 МБ на час', null);
      try { q.video = await sync.bringScene(q); q.stems = false; await M.saveProject(q); } finally { busy = null; closeSheet(); }
      await openProject(q.id);
    }, 'wide'), btn('Позже', closeSheet, 'wide quiet'));
}
async function openProject(id) {
  const q = await M.loadProject(id); if (!q.video && !q.room) return goHome().then(() => filmSheet(q));
  if (q.hasAudio && ((!q.an && !q.segs.length) || ['run', 'stopped'].includes(q.an?.status))) { q.an ??= { n: 0, want: 'auto' }; return runProcess(q); }
  if (M.fixMix(q) | await upgrade(q)) await M.saveProject(q);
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
  $('#title').textContent = p.name; showExport(); saved = 'saved'; showSaved();
  await loadPeaks(); screen('editor'); $('#m-dub').textContent = p.room ? 'Дубляж' : 'Мой дубляж'; $('#work').scrollTop = 0; await reload(); if (p.room) $('#work').scrollTop = $('#chips').offsetTop; setMode('orig'); engine.seek(0); offerDraft(q).catch(fail);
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
function touched() { saved = 'saving'; showSaved(); if (engine.p === p) { engine.refresh(); timeline.changed(); } save(); duo.coop.changed(); }
function render() { renderChips(); renderLines(); timeline.filter = filter; timeline.sel = sel; timeline.changed(); renderLanes(); lastNow = null; }
function renderLanes() {
  const on = p.stems && p.mix.bgOn !== false, b = $('#bgsw');
  b.setAttribute('aria-checked', String(on)); b.disabled = !p.stems && !canSplit();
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
  box.replaceChildren(h('label', {}, all, h('span', {}, on === v.length ? 'Озвучиваю все реплики' : `Озвучиваю ${on} из ${v.length}`)), unnamed(p).length ? h('button', { class: 'btn small', onclick: namelessSheet }, 'Кто есть кто') : h('span', { class: 'dim small num' }, `записано ${done}`));
}
const list = new VirtualList($('#lines'), $('#work'), s => lineEl(s));
function renderLines() {
  renderHead(); const box = $('#lines'); box.querySelector('.empty')?.remove();
  list.set(visible());
  if (!p.segs.length) { box.style.height = ''; box.append(h('p', { class: 'dim empty' }, p.hasAudio ? 'Речи в видео не нашлось.' : 'В этом видео нет звука.')); }
}
$('#addline').onclick = () => addLine();
const LINE = { todo: 'Не записано', work: 'В процессе', done: 'Готово' };
function lineEl(s) {
  const c = M.charOf(p, s);
  if (p.room) return duoLine(s, c);
  const st = M.lineState(s);
  return h('div', { class: `ln st-${st}` + (s.id === sel ? ' on' : '') + (s.id === lastNow ? ' now' : ''), id: 'l-' + s.id, style: `--c:${c.color}` },
    h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: s.dub, 'aria-label': 'Переозвучить эту реплику', onchange: e => { s.dub = e.target.checked; touched(); renderHead(); } })),
    h('button', { class: 'body', onclick: () => { engine.pause(); engine.seek(s.t0 + 0.05); select(s.id); lineSheet(s); } },
      h('span', { class: 'meta' }, h('b', { class: 'who' }, c.name), h('span', {}, fmt(s.t0)), h('span', { class: 'stl' }, h('i', { class: 'spot' }), LINE[st])),
      h('span', { class: 'tx' + (s.text ? '' : ' none') }, s.text || 'Без текста')));
}
/** Реплика в совместной озвучке: чья она, готова ли, и одна кнопка справа */
function duoLine(s, c) {
  const st = duo.state(p, s), can = st.mine && !st.play;
  return h('div', { class: `ln duo-${st.c} st-${st.c === 'ok' ? 'done' : st.c === 'live' || (st.mine && s.try) ? 'work' : st.c === 'orig' ? 'none' : 'todo'}` + (s.id === sel ? ' on' : '') + (s.id === lastNow ? ' now' : ''), id: 'l-' + s.id, style: `--c:${c.color}` },
    h('button', { class: 'body', onclick: () => { engine.pause(); engine.seek(s.t0 + 0.05); select(s.id); lineSheet(s); } },
      h('span', { class: 'meta' }, h('b', { class: 'who' }, c.name), h('span', {}, fmt(s.t0)), h('span', { class: 'stl' }, h('i', { class: 'spot' }), st.t)),
      h('span', { class: 'tx' + (s.text ? '' : ' none') }, s.text || 'Без текста')),
    st.play ? h('button', { class: 'act', 'aria-label': 'Послушать запись', onclick: guard(() => { select(s.id); return engine.playing ? engine.pause() : listen(s, 'dub'); }) }, svg(ICON.play))
      : h('button', { class: 'act rec', disabled: !can, 'aria-label': can ? 'Записать эту реплику' : 'Записывает не вы', onclick: () => { const q = mineLines(); record(q, q.indexOf(s), 'mine'); } }, h('i')));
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
  onTry: s => { if (!s.try) { s.try = 1; save(); } },
  whose: s => p.room && owner(p, s) && owner(p, s) !== me(p) ? ` (${friendName(p).toLowerCase() === 'друг' ? 'друг' : friendName(p)})` : '',
});
function leaveBooth(s) {
  $('#editor').classList.remove('dubbing'); setMode('dub'); render(); timeline.resize();
  if (s && p.segs.includes(s)) { engine.seek(s.t0); select(s.id); list.show(s.id); }
}
async function putTake(s, take) {
  const q = p, old = s.take, dub = s.dub; if (old) take.gain = old.gain;
  if (p.room) take.by = me(p);
  s.take = take; s.dub = true;
  // Старый дубль удаляем только после того, как проект с новым дублем лёг на диск.
  try { await M.saveProject(q); } catch (e) { s.take = old; s.dub = dub; await P.remove(take.path).catch(() => {}); throw new RecError('disk', `Проект не сохранился: ${diskText(e)}.`); }
  timeline.takePeaks.delete(s.id); if (p === q) touched();
  if (old) { engine.forget(old.path); dropFile(old.path); }
}
function record(list, i = 0, kind = 'one') {
  if (!list.length) return; booth.kind = kind;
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
      cs.some(c => c.name === M.NONAME || c.voice) && btn('Назвать голоса', namelessSheet, 'wide small'),
      h('button', { class: 'switch', role: 'switch', disabled: !p.stems, 'aria-checked': String(p.stems && p.mix.bgOn !== false), onclick: () => { toggleBg(); draw(); } },
        h('span', { class: 'nm' }, h('b', {}, 'Звуки и музыка оригинала'), h('span', { class: 'dim small' }, p.stems ? 'Шаги, взрывы, полёты, музыка' : 'Сначала отделите речь: «Эффекты» → «Отделить речь от музыки»')), h('i')),
      btn(left ? `${left < queue.length ? 'Продолжить' : 'Начать'} · ${plural(left, 'реплика', 'реплики', 'реплик')}` : 'Пройти ещё раз', () => { save(); record(queue, Math.max(0, queue.findIndex(s => !s.take)), 'cast'); }, 'main wide'));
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
      mine && btn(ready(p, s) ? 'Записать заново' : 'Записать', () => { const q = mineLines(); record(q, q.indexOf(s), 'mine'); }, 'rec wide'),
      mine && trimBtn(s),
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
    mine && btn(s.take ? 'Записать заново' : 'Записать', () => { s.dub = true; const l = visible().includes(s) ? visible() : p.segs; record(l, l.indexOf(s), 'all'); }, 'rec wide'),
    mine && trimBtn(s),
    btn('Точная настройка', () => tuneSheet(s), 'wide quiet'));
}
const trimBtn = s => { const q = s.take && /\.wav$/.test(s.take.path) && silence(s.take); return q && btn(`Обрезать тишину · ${q.cut.toFixed(1).replace('.', ',')} с`, async () => { const t = await trimmed(p, s.take); if (t) await putTake(s, t); closeSheet(); refreshLine(s); return listen(s, 'dub'); }, 'wide'); };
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
  // «Степан», «Степану» и «Дед Степан» — одно имя: сравниваем по основам слов. Незнакомые слова не предлагаем.
  const root = w => fold(w).slice(0, Math.max(3, Math.min(5, w.length - 1))), roots = n => n.split(' ').filter(w => w.length > 2).map(root), seen = new Set(p.characters.filter(c => !c.voice).flatMap(c => roots(c.name)));
  const list = [...(p.an?.cast || []), ...M.mentionedNames(p).filter(isName)], out = [];
  for (const n of list) { const k = roots(n); if (!k.length || k.some(x => seen.has(x))) continue; k.forEach(x => seen.add(x)); out.push(n); }
  return out.slice(0, 14);
};
/** Реплики того же голоса: у безымянных по отпечатку, у названных — все реплики героя */
const sameVoice = s => M.charOf(p, s).name === M.NONAME ? (s.v >= 0 ? p.segs.filter(x => x.ch === s.ch && x.v === s.v) : [s]) : p.segs.filter(x => x.ch === s.ch);

function whoSheet(s, all = true) {
  const c = M.charOf(p, s), group = sameVoice(s), list = all ? group : [s];
  const input = h('input', { placeholder: 'Другое имя', maxLength: 40, autocapitalize: 'words', 'aria-label': 'Другое имя' });
  const give = name => {
    if (!name) return toast('Впишите имя');
    const whole = c.name !== M.NONAME && list.length === p.segs.filter(x => x.ch === c.id).length, same = p.characters.find(x => x.name.toLowerCase() === name.toLowerCase());
    if (whole && !same) { c.name = name; c.voice = false; c.how = 'исправлено вручную'; for (const x of list) x.who = true; }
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
const unnamed = q => q.characters.filter(c => c.name === M.NONAME || c.voice);
function namelessSheet() {
  const none = new Set(unnamed(p).map(c => c.id)), g = new Map();
  for (const s of p.segs) if (none.has(s.ch)) { const k = s.v >= 0 ? s.v : 'x' + s.id; g.set(k, [...(g.get(k) || []), s]); }
  const rows = [...g.values()].sort((a, b) => b.length - a.length);
  if (!rows.length) return toast('У всех голосов уже есть имена.');
  sheet('Кто есть кто', h('p', { class: 'dim' }, 'Программа не уверена, как зовут этих героев. Послушайте голос и выберите имя: его получат все реплики этого голоса.'),
    ...rows.slice(0, 30).map(v => { const s = v.reduce((a, b) => b.t1 - b.t0 > a.t1 - a.t0 ? b : a);
      return h('div', { class: 'voice' }, h('button', { class: 'ico', 'aria-label': 'Послушать', onclick: guard(() => engine.playing ? engine.pause() : listen(s, 'orig')) }, svg(ICON.play)), h('span', {}, h('span', { class: 'tx2' }, s.text || fmt(s.t0)), h('span', { class: 'dim small' }, `${M.charOf(p, s).name} · ${plural(v.length, 'реплика', 'реплики', 'реплик')}`)), btn('Назвать', () => whoSheet(s), 'small')); }),
    rows.length > 30 && h('p', { class: 'dim small' }, `И ещё ${rows.length - 30}. Они появятся здесь, когда назовёте первых.`));
}
const prune = () => { const u = new Set(p.segs.map(s => s.ch)); p.characters = p.characters.filter(c => u.has(c.id)); if (filter && !u.has(filter)) filter = null; };
function nameSheet(c) {
  const input = h('input', { value: c.name === M.NONAME || c.voice ? '' : c.name, placeholder: 'Имя', maxLength: 40, autocapitalize: 'words' });
  const hints = nameHints();
  const others = p.characters.filter(x => x !== c && x.name !== M.NONAME);
  sheet('Персонаж',
    h('label', { class: 'field' }, 'Имя', input),
    c.how && h('p', { class: 'dim small' }, `Откуда имя: ${c.how}`),
    hints.length > 0 && h('div', { class: 'field' }, 'Назвать одним касанием', h('div', { class: 'sw' }, hints.map(n => h('button', { class: 'chip all', onclick: () => rename(c, n) }, n)))),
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
  if (name !== c.name) { c.name = name; c.voice = false; c.how = 'исправлено вручную'; for (const s of p.segs) if (s.ch === c.id) s.who = true; }
  touched(); closeSheet(); render();
}

// ---------- громкость, эффекты, настройки ----------
function mixerSheet() {
  const upd = f => v => { f(v); touched(); };
  sheet('Громкость и эффекты',
    h('p', { class: 'dim small' }, p.stems ? 'Под вашими репликами оригинальный голос вырезан полностью, фон остаётся.' : 'Речь в этом фильме ещё не отделена от музыки, поэтому под вашими репликами оригинал молчит целиком, вместе с фоном.'),
    p.stems && range('Фон: музыка и шумы', 0, 1.5, 0.05, p.mix.bg, pct, upd(v => { p.mix.bg = v; })),
    p.stems && range('Фон под моими репликами', 0, 1, 0.05, p.mix.under ?? 1, pct, upd(v => { p.mix.under = v; })),
    canSplit() && btn('Отделить речь от музыки', splitSheet, 'main wide'),
    range('Моя озвучка', 0, 2, 0.05, p.mix.voice, pct, upd(v => { p.mix.voice = v; })),
    h('b', {}, 'Свои эффекты'),
    ...p.sfx.map(f => h('div', { class: 'field' }, h('div', { class: 'rowline' }, h('span', { style: 'color:var(--text);font-size:16px' }, `${f.name} · ${fmt(f.t, true)}`),
      btn('Слушать', () => { closeSheet(); setMode('dub'); engine.seek(Math.max(0, f.t - 0.5)); return engine.play(f.t + f.dur + 0.3); }, 'small'),
      p.room && (f.by || 'host') !== me(p) ? h('span', { class: 'dim small' }, 'от друга') : btn('Удалить', async () => { p.sfx = p.sfx.filter(x => x !== f); touched(); await save.flush(); await dropFile(f.path); mixerSheet(); }, 'small')),
      (!p.room || (f.by || 'host') === me(p)) && range('Громкость', 0, 2, 0.05, f.gain, pct, upd(v => { f.gain = v; })))),
    btn(`Добавить звук на ${fmt(engine.t, true)}`, addSfx, 'wide'),
    btn('Готово', () => { closeSheet(); }, 'main wide'));
}
const canSplit = () => !p.stems && P.isNative && p.hasAudio && !p.room && /video\.mp4$/.test(p.video || '');
/** Повторить только разделение звука: реплики, имена и записи остаются */
function splitSheet() {
  confirmSheet('Отделить речь от музыки?', 'Реплики и записи останутся на месте. Займёт столько же, сколько первая обработка, приложение можно свернуть.', 'Начать', async () => {
    const q = p, d = M.dir(q.id); await save.flush(); p = null;
    for (const x of ['analysis.json', 'lines.jsonl', 'parts', 'peaks-bg.bin', 'peaks-vocals.bin']) await P.remove(`${d}/${x}`).catch(() => {});
    q.an = { ...q.an, status: 'run', keep: true, want: q.an?.lang || q.an?.want || 'auto' }; live.delete(q.id); await M.saveProject(q); await runProcess(q);
  }, 'main');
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
  const check = (k, t) => h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: settings[k], onchange: e => { settings[k] = e.target.checked; setWiki(settings.wiki); saveSettings(); } }), t);
  sheet('Настройки',
    check('monitor', 'Слышать оригинал во время записи (только в наушниках)'), check('denoise', 'Шумоподавление микрофона'), check('wiki', 'Искать героев фильма в Википедии (отправляется только название)'),
    range('Задержка микрофона', -100, 400, 10, settings.latency, v => v + ' мс', v => { settings.latency = v; }, saveSettings),
    h('p', { class: 'dim small' }, 'Если записи всегда звучат чуть позже, чем нужно, увеличьте задержку. С Bluetooth-наушниками она обычно больше.'),
    btn('Готово', () => { saveSettings(); closeSheet(); }, 'main wide'));
}

// ---------- экспорт ----------
async function exportSheet() {
  if (exports.has(p.id)) return exportProgress();
  if (/scene/.test(p.video) && !p.room) { engine.pause(); return filmSheet(p); }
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
  if (P.isWeb) return webExport();
  const d = M.dir(p.id), mix = `${d}/mix`, name = `${p.name.replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 80)} (${p.room ? 'общий' : 'мой'} дубляж).mp4`;
  const { steps, list } = buildMixdown(p, { video: P.abs(p.video), bg: P.abs(`${d}/bg.m4a`), vocals: P.abs(`${d}/vocals.m4a`), tmp: f => P.abs(`${mix}/${f}`), out: '@OUT@', clip: P.abs }, p.hasAudio);
  await P.remove(mix).catch(() => {}); await P.write(`${mix}/list.txt`, list);
  exports.set(p.id, { p: 0, name }); showExport();
  try { await P.exportStart({ id: p.id, title: p.name, steps, tmp: mix, video: p.video, name, duration: p.duration }); }
  catch (e) { exports.delete(p.id); closeSheet(); showExport(); throw e; }
  exportProgress();
}
/** Браузер: картинка копируется как есть, звук сводится на странице. Вкладку закрывать нельзя. */
async function webExport() {
  const q = p, name = `${q.name.replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 80)} (${q.room ? 'общий' : 'мой'} дубляж).mp4`, W = await import('./web.js'), out = await W.target(name); if (!out) return;
  const stop = new AbortController(); exports.set(q.id, { p: 0, name, web: true }); showExport(); closeSheet();
  const say = progressSheet('Собираю видео', () => { stop.abort(); closeSheet(); }); $('#sheet > div').append(h('p', { class: 'dim small' }, 'Не закрывайте вкладку, пока видео собирается.')); busy = 'export';
  try { await W.exportMp4(q, out, x => { exports.get(q.id).p = x; say(fmt(q.duration), x); showExport(); }, stop.signal); busy = null; sheet('Видео готово', h('p', {}, `Файл «${out.name || name}» сохранён.`), btn('Хорошо', closeSheet, 'main wide')); }
  catch (e) { closeSheet(); if (stop.signal.aborted) toast('Экспорт отменён'); else throw e; } finally { busy = null; exports.delete(q.id); showExport(); }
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
    if ($('#sheet').hidden && $('#booth').hidden) sheet(P.isDesktop ? 'Видео готово' : 'Видео в галерее', h('p', {}, `Папка ${P.isDesktop ? '«Видео» → DubLab' : 'Movies/DubLab'}${x.name ? `, файл «${x.name}»` : ''}.`), P.isDesktop && btn('Открыть папку', P.showVideos, 'wide'), btn('Хорошо', closeSheet, 'main wide'));
    else toast(P.isDesktop ? 'Видео готово: папка «Видео» → DubLab.' : 'Видео в галерее, папка Movies/DubLab.');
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
$('#savebtn').onclick = guard(saveSheet);
$('#start').onclick = guard(() => p.room ? duo.main(p).run() : startSheet());
$('#duo').onclick = () => duo.entry(p);
$('#bgsw').onclick = () => { if (!p.stems) return splitSheet(); toggleBg(); if (engine.mode === 'orig') toast(p.mix.bgOn ? 'Музыка и звуки включены в вашем дубляже.' : 'Музыка и звуки выключены в вашем дубляже.'); };
$('#back').onclick = () => window.dublabBack();
$('#mixer').onclick = mixerSheet; $('#export').onclick = guard(exportSheet);
$('#title').onclick = projectSheet;
document.addEventListener('visibilitychange', () => {
  if (!document.hidden || !p) return;
  if (!$('#booth').hidden) { booth.interrupt('Запись остановилась: приложение свернули или пришёл звонок.'); booth.r?.close(); }
  engine.pause(); save.flush(); saveSession(true); sync.run();
});
setInterval(() => { if (!document.hidden) sync.run(); }, 60000); addEventListener('online', () => sync.run());
addEventListener('pagehide', () => { save.flush(); saveSession(true); });
if (matchMedia('(hover: hover)').matches) document.addEventListener('keydown', e => { // клавиатура ПК
  if (!p || /INPUT|TEXTAREA|SELECT/.test(e.target.tagName) || !$('#sheet').hidden || $('#editor').hidden) { if (e.key === 'Escape') window.dublabBack(); return; }
  const at = !$('#booth').hidden, tap = q => { const b = $(q); if (b && !b.disabled) b.click(); };
  if (e.key === ' ') { e.preventDefault(); if (e.repeat) return; at ? tap('.ctl .main') : toggle(); }
  else if (e.key === 'Escape') window.dublabBack();
  else if (at && e.key === 'ArrowRight') tap('.ctl button:last-child'); else if (at && e.key === 'ArrowLeft') tap('.ctl button:first-child');
  else if (!at && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) engine.seek(engine.t + (e.key === 'ArrowRight' ? 5 : -5));
  else if ((e.ctrlKey || e.metaKey) && e.code === 'KeyS') { e.preventDefault(); guard(saveSheet)(); }
});

const ICON = { play: 'M8 5.5v13l11-6.5z', pause: 'M8 6v12M16 6v12' }; let lastPlay = null;
let before = 0;
function loop(now) {
  const dt = Math.min(0.1, (now - before) / 1000); before = now; if (proc) drawProcess(dt);
  const at = onAir(); if (at !== wasAir) { wasAir = at; if (p?.room) duo.coop.say(); }
  if (p && !proc) saveSession();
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
  record: q => { const i = q.findIndex(s => !ready(p, s)); record(q, Math.max(0, i), 'mine'); },
  async load(id) { const q = await M.loadProject(id); await upgrade(q); await openEditor(q); return q; },
  openAny,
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
  setWiki(settings.wiki); await sync.load(); await C.restore();
  const all = await M.healIndex();
  if (P.isNative) for (const x of all) { const n = await P.exportPercent(x.id); if (n >= 0) exports.set(x.id, { p: n / 100, name: '' }); }
  const at = await P.read('session.json').then(x => x && JSON.parse(new TextDecoder().decode(x))).catch(() => null), back = at?.id && all.find(x => x.id === at.id && !x.run);
  // Возвращаемся ровно туда, где остановились; если не вышло — к списку.
  let here = false; if (back && !(P.isNative && await P.hasIncoming())) here = await resume(at.id, at).then(() => !!p, e => { console.error(e); return false; });
  if (!here) await goHome(); requestAnimationFrame(loop); if (here) return;
  if (P.isNative && await duo.incoming()) return;
  // Обработку прервали: продолжаем с того же места, не дожидаясь нажатия.
  const last = all.find(x => x.run); if (last && P.isNative) await openProject(last.id);
})();
// Точка входа для проверки на эмуляторе: файл уже лежит в projects/<id>/source.
window.dublabImport = (id, name) => { guard(importProject)(id, `${M.dir(id)}/source`, name); };
if (!P.isNative) window.__dub = { get p() { return p; }, coop: duo.coop, engine, timeline, settings, list }; // для отладки в браузере

// Экраны совместной озвучки: вход по коду, распределение ролей, статусы реплик, обмен файлами.
import * as P from './platform.js';
import * as M from './model.js';
import { h, $, plural } from './util.js';
import { Coop, cast, me, owner, ready, progress, friendName, picSize, SHORT, takeBy } from './coop.js';
import { canStart, freeRoles, other } from './draft.js';
import { cleanCode } from './link.js';

const mb = n => n < 1e6 ? 'меньше 1 МБ' : n > 1e9 ? (n / 1e9).toFixed(1).replace('.', ',') + ' ГБ' : Math.round(n / 1e6) + ' МБ';
const COL = { host: '#8fc7ff', guest: '#ffbe78' }; // цвета двух участников, не героев

/** a — возможности приложения: см. createCoop в app.js */
export function coopUi(a) {
  const { sheet, closeSheet, btn, toast, svg, guard } = a;
  const sel = new Set();
  const coop = new Coop({ ...a.hooks, draw: () => { draw(); a.head(); }, refresh: () => { draw(); a.render(); }, line: a.line, started() {
    if (!coop.p) return; const t = coop.r.draft.turn;
    if (!$('#room').hidden && coop.p.video && t !== me(coop.p)) begin(); else toast(`${friendName(coop.p)} начинает озвучку`);
  } });
  const room = () => coop.p && !$('#room').hidden;
  const nameField = () => h('label', { class: 'field' }, 'Как вас подписать у друга', h('input', { value: a.settings.nick || '', placeholder: 'Например, Аня', maxLength: 20, autocapitalize: 'words', onchange: e => { a.settings.nick = e.target.value.trim(); a.saveSettings(); coop.hello(); } }));

  // ---------- вход ----------
  function entry(p) {
    const code = h('input', { class: 'code', inputmode: 'numeric', autocomplete: 'off', maxLength: 7, placeholder: '000000', 'aria-label': 'Код комнаты', oninput: () => { const v = cleanCode(code.value).slice(0, 6); code.value = v; go.disabled = v.length < 6; } });
    const go = btn('Войти', () => join(cleanCode(code.value)), 'main'); go.disabled = true;
    sheet('Озвучить с другом', nameField(),
      h('div', { class: 'card' }, h('b', {}, 'Создать комнату'), h('p', { class: 'dim small' }, p ? 'Вы получите короткий код. Друг введёт его и увидит этих же героев и реплики.' : 'Выберите готовый проект. Друг введёт код и увидит тех же героев и реплики.'), btn('Создать комнату', () => p ? create(p, true) : choose(), 'main wide')),
      h('div', { class: 'card' }, h('b', {}, 'Войти по коду'), h('div', { class: 'rowline' }, code, go)),
      h('div', { class: 'card' }, h('b', {}, 'Без интернета'), h('p', { class: 'dim small' }, 'Файл .dubpack можно переслать в Telegram: друг озвучит своих героев и пришлёт записи обратно.'),
        h('div', { class: 'two' }, btn('Открыть файл', openFile), btn('Создать файл', () => p ? create(p, false) : choose(false)))));
  }
  async function choose(withCode = true) {
    const list = (await M.loadIndex()).filter(x => x.lines && !x.run && x.room?.role !== 'guest');
    if (!list.length) return toast('Сначала откройте видео и дождитесь 100%: другу нужен готовый список реплик.');
    sheet('Какой проект озвучиваем?', h('div', { class: 'cast' }, list.slice(0, 40).map(x => h('button', { onclick: guard(async () => { closeSheet(); const p = await a.load(x.id); if (p) await create(p, withCode); }) }, h('span', { class: 'nm' }, h('b', {}, x.name), h('span', { class: 'dim small' }, plural(x.lines, 'реплика', 'реплики', 'реплик')))))));
  }
  async function create(p, withCode) {
    closeSheet(); await a.flush();
    if (!p.segs.length) return toast('В проекте нет реплик: озвучивать пока нечего.');
    if (!p.room) await coop.create(p, withCode); else { coop.attach(p); if (withCode && !p.room.code) await coop.addCode(); }
    a.openRoom(p);
  }
  async function join(code) {
    const stop = new AbortController(), box = sheet('Ищу комнату', h('p', { class: 'dim' }, `Код ${code}. Друг должен держать экран с кодом открытым.`), h('div', { class: 'prog wait' }, h('i')), btn('Отменить', () => { stop.abort(); closeSheet(); }, 'wide'));
    try { const p = await coop.join(code, stop.signal); if (box.isConnected) closeSheet(); await a.openRoom(p); }
    catch (e) { if (box.isConnected) closeSheet(); if (e.message) sheet('Не получилось войти', h('p', {}, e.message), h('div', { class: 'two' }, btn('Открыть файл', openFile), btn('Ещё раз', () => entry(), 'main'))); }
  }

  // ---------- экран комнаты ----------
  function draw() {
    if (!room()) return;
    const p = coop.p, r = p.room, paired = !!r.peer || r.draft.free || r.role === 'guest';
    const status = !r.code ? 'Обмен файлами' : coop.online ? (coop.link.direct ? 'Друг в сети, прямое соединение' : 'Друг в сети') : coop.link?.net ? (r.peer ? 'Друг не в сети' : 'Ждём друга') : 'Подключаюсь к сети…';
    // Меняем только то, что изменилось: иначе обновление раз в секунду съедало бы нажатия.
    const swap = (box, next) => {
      const old = [...box.children]; next = next.filter(Boolean);
      if (old.length !== next.length) return box.replaceChildren(...next);
      next.forEach((x, i) => { if (x.outerHTML !== old[i].outerHTML) old[i].replaceWith(x); });
    };
    const el = $('#room'); if (!$('.body2', el)) el.replaceChildren(h('header', { class: 'bar' }), h('div', { class: 'body2' }), h('footer'));
    const [top, body, foot] = el.children;
    swap(top, [
      h('button', { class: 'ico', 'aria-label': 'Назад', onclick: () => window.dublabBack() }, svg('M15 5l-7 7 7 7')),
        h('div', { class: 'title2' }, h('b', {}, p.name), h('span', { class: 'dim small' }, h('i', { class: 'led' + (coop.online ? ' on' : '') }), status)),
        h('button', { class: 'ico', 'aria-label': 'Ещё', onclick: more }, svg('M5 12h.01M12 12h.01M19 12h.01'))]);
    swap(body, paired ? drafting(p) : lobby(p)); swap(foot, paired ? actions(p) : []);
  }
  function lobby(p) {
    const code = p.room.code;
    return [h('div', { class: 'lobby' }, h('p', { class: 'dim' }, 'Код комнаты'), h('p', { class: 'big', 'aria-label': code.split('').join(' ') }, code.slice(0, 3), h('span', {}), code.slice(3)),
      btn('Скопировать код', () => copy(code), 'main wide'),
      P.isNative && !P.isDesktop && btn('Отправить другу', () => P.share({ text: `Давай озвучим «${p.name}» вместе. Открой DubLab → «Озвучить с другом» → «Войти по коду»: ${code}` }), 'wide'),
      h('p', { class: 'dim small' }, 'Друг открывает DubLab, нажимает «Озвучить с другом» и вводит код. Не закрывайте этот экран, пока друг не войдёт.')),
    ];
  }
  async function copy(t) {
    try { await navigator.clipboard.writeText(t); } catch { const x = h('textarea', { value: t, style: 'position:fixed;opacity:0' }); document.body.append(x); x.select(); document.execCommand('copy'); x.remove(); }
    toast('Код скопирован');
  }
  function drafting(p) {
    const r = p.room, d = r.draft, w = me(p), f = friendName(p), cs = cast(p), free = freeRoles(d, cs.map(c => c.id)), mine = d.free ? free.length > 0 : d.turn === w;
    for (const id of sel) if (!free.includes(id)) sel.delete(id); if (!mine) sel.clear();
    const wait = coop.pending && w === 'guest';
    const turn = !cs.length ? 'Получаю список героев…' : d.free ? (free.length ? 'Отметьте своих героев' : 'Роли распределены') : !d.turn ? 'Роли распределены' : mine ? (wait ? 'Закрепляю…' : 'Ваш ход — выберите персонажа') : r.friend ? `Ход: ${f}…` : 'Ход друга…';
    const sub = d.free ? (w === 'host' ? 'Остальных выберет друг, когда откроет ваш файл.' : 'Свободные герои останутся в оригинале.') : mine && !wait ? 'Можно взять одного или сразу несколько.' : d.turn && !mine ? (coop.online ? 'После выбора ход перейдёт к вам.' : 'Сейчас не в сети. Выбор придёт, когда связь вернётся.') : free.length ? 'Кого никто не взял, останется с оригинальным голосом.' : '';
    return [
      h('div', { class: 'turn' + (mine && !wait ? ' my' : ''), role: 'status', style: `--p:${COL[mine ? w : other(w)]}` }, h('b', {}, turn), sub && h('span', {}, sub)),
      scene(p),
      h('div', { class: 'cast' }, cs.map(c => {
        const o = d.roles[c.id], on = sel.has(c.id), nn = c.name === M.NONAME;
        return h('button', { style: `--c:${c.color};--p:${COL[o] || 'transparent'}`, class: o ? 'taken' : '', role: 'checkbox', 'aria-checked': String(!!o || on), disabled: !!o || !mine || wait, onclick: () => { on ? sel.delete(c.id) : sel.add(c.id); draw(); } },
          h('span', { class: 'ava' }, nn ? '?' : c.name[0]), h('span', { class: 'nm' }, h('b', {}, c.name), h('span', { class: 'dim small' }, plural(c.n, 'реплика', 'реплики', 'реплик'))),
          o ? h('span', { class: 'who2' }, o === w ? 'Вы' : f) : mine && h('i', { class: 'box2' }));
      })),
    ];
  }
  /** Что у друга с картинкой и звуком сцены */
  function scene(p) {
    const r = p.room; if (r.role !== 'guest' || r.film || r.scene === 'mp4') return null;
    const s = coop.theirs?.sound, pic = coop.theirs?.picture, l = coop.load, on = coop.online;
    let text, x = null, ask = false;
    const long = p.duration > SHORT;
    if (l) { text = l.k === 'sound' ? 'Загружаю звук сцены' : 'Загружаю картинку, озвучивать уже можно'; x = l.x; }
    else if (coop.slow && on && !coop.link?.direct) text = 'Прямое соединение между телефонами не установилось, а файл сцены слишком большой для бесплатного релея. Откройте тот же фильм у себя или попросите друга прислать .dubpack.';
    else if (!p.video) { if (!r.code) text = 'В файле нет звука сцены. Откройте тот же фильм у себя.'; else if (!on) text = 'Звук сцены загрузится, когда друг будет в сети.'; else if (s?.error) text = 'Звук сцены отправить не вышло. Откройте тот же фильм у себя.'; else { text = 'Друг готовит звук сцены'; x = s?.p ?? 0; } }
    else if (pic?.p != null) { text = 'Друг готовит картинку, озвучивать уже можно'; x = pic.p; }
    else if (pic?.error) text = 'Картинку отправить не вышло, но звук есть. Чтобы видеть сцену, откройте тот же фильм у себя.';
    else { text = coop.askedPic && on ? 'Друг готовит картинку' : 'Звук сцены загружен, картинки пока нет.'; ask = long && !coop.askedPic && on && !!r.code; }
    return h('div', { class: 'card' }, h('span', { class: 'small' }, text + (x != null ? ` · ${Math.floor(x * 100)}%` : '')), x != null && h('div', { class: 'prog' }, h('i', { style: `width:${x * 100}%` })),
      h('div', { class: 'acts' }, btn('У меня есть этот фильм', ownFilm, 'small'), ask && btn(`Загрузить картинку, ${mb(picSize(p))}`, () => coop.wantPicture(), 'small')));
  }
  function actions(p) {
    const d = p.room.draft, w = me(p), mine = d.free || d.turn === w, names = cast(p).filter(c => sel.has(c.id)).map(c => c.name), has = Object.values(d.roles).includes(w), out = [];
    if (sel.size) out.push(btn(`Закрепить: ${names.slice(0, 3).join(', ')}${names.length > 3 ? ` и ещё ${names.length - 3}` : ''}`, () => { const ids = [...sel]; sel.clear(); coop.act('pick', ids); }, 'main wide'));
    else {
      if (mine && !d.free && d.turn && has && !coop.pending) out.push(btn('Мне хватит', () => coop.act('pass'), 'wide'));
      const send = d.free && w === 'host' && has && !Object.values(d.roles).includes('guest');
      if (d.free ? has : canStart(d)) out.push(btn(d.started ? 'К озвучке' : 'Начать озвучку', start, send ? 'wide' : 'main wide'));
      if (send) out.push(btn('Отправить файл другу', sendFile, 'main wide'));
      if (!out.length && mine && d.turn) out.push(Object.assign(btn('Закрепить', () => {}, 'main wide'), { disabled: true }));
    }
    return out;
  }
  function start() {
    const p = coop.p; if (!p.video) return toast('Подождите, пока загрузится звук сцены, или откройте тот же фильм у себя.');
    if (!p.room.draft.started) coop.act('start'); begin();
  }
  function begin() { a.openEditor(coop.p); }

  async function ownFilm() {
    const p = coop.p, d = M.dir(p.id), src = `${d}/source`; let say;
    const f = await P.pick(src, { types: ['video/*', 'application/x-matroska', 'application/octet-stream'], accept: 'video/*,.mkv', onProgress: x => (say ??= a.busySheet('Открываю фильм'))('Копирую', x) });
    if (!f) return; say ??= a.busySheet('Открываю фильм');
    try {
      const len = P.isNative ? +(await P.probe(src)).format.duration : p.duration;
      if (!(Math.abs(len - p.duration) < 1.5)) throw new Error(`Это другая версия: она ${len > p.duration ? 'длиннее' : 'короче'} на ${Math.round(Math.abs(len - p.duration))} с, реплики не совпадут. Нужен тот же файл, что у друга.`);
      const r = await a.importVideo(p.id, src, say); coop.useFilm(r.video);
    } catch (e) { await P.remove(src).catch(() => {}); throw e; } finally { a.busyEnd(); }
    draw();
  }

  // ---------- файлы ----------
  async function sendFile() {
    const p = coop.p, host = me(p) === 'host'; let pic = p.duration <= SHORT;
    const n = p.segs.filter(s => takeBy(s) === me(p)).length, run = guard(async () => {
      const say = a.busySheet('Собираю файл'); let path;
      try { path = await coop.pack(host ? (P.isNative ? pic ? 'mp4' : 'm4a' : null) : null, say); }
      catch (e) { throw pic && host && /FFmpeg/.test(e.message) ? new Error('Копию с картинкой сделать не вышло. Попробуйте отправить без неё.') : e; } finally { a.busyEnd(); }
      const name = path.split('/').pop();
      sheet('Файл готов', h('p', {}, `«${name}», ${mb(await P.size(path))}`), h('p', { class: 'dim small' }, host ? 'Друг откроет его в DubLab, выберет героев, озвучит и пришлёт файл с записями. Его ответ откройте здесь же: меню «⋯» → «Открыть файл друга».' : 'Друг откроет его в DubLab, и ваши записи встанут на свои места.'),
        btn(P.isNative && !P.isDesktop ? 'Отправить' : 'Сохранить файл', () => share(path, name), 'main wide'), btn('Готово', closeSheet, 'wide quiet'));
    });
    if (!host) return n ? run() : toast('Сначала запишите хотя бы одну реплику.');
    const upd = () => sheet('Файл для друга', h('p', { class: 'dim' }, `Герои, реплики${n ? `, ваши записи (${n})` : ''} и звук сцены.`),
      P.isNative && h('button', { class: 'switch', role: 'switch', 'aria-checked': String(pic), onclick: () => { pic = !pic; upd(); } }, h('span', { class: 'nm' }, h('b', {}, 'Добавить картинку'), h('span', { class: 'dim small' }, `Уменьшенная копия, примерно ${mb(picSize(p))}. Без неё ${mb(p.duration * 6200)}.`)), h('i')),
      btn('Собрать файл', run, 'main wide'));
    upd();
  }
  const share = (path, name) => P.isNative && !P.isDesktop ? P.share({ path, name }) : P.saveAs(path, name);
  async function openFile() {
    const tmp = 'inbox.dubpack', f = await P.pick(tmp, { types: ['*/*'], accept: '.dubpack,.dublab,.zip' }); if (f) await a.openAny(tmp);
  }
  async function accept(tmp) {
    closeSheet(); await a.goHome(); const say = a.busySheet('Открываю файл друга'); let r;
    try { r = await coop.unpack(tmp, say); } finally { a.busyEnd(); await P.remove(tmp).catch(() => {}); }
    const p = r.p; if (r.fresh || me(p) === 'guest') await a.openRoom(p); else await a.openEditor(p);
    toast(r.fresh ? 'Проект друга открыт. Отметьте своих героев.' : r.count ? `Новых записей друга: ${r.count}` : 'В файле нет новых записей.');
  }
  function more() {
    const p = coop.p, r = p.room, host = me(p) === 'host', has = p.segs.some(s => s.take);
    sheet('Комната', nameField(),
      btn(host ? 'Отправить файл другу' : 'Отправить мои записи файлом', sendFile, 'wide'), btn('Открыть файл друга', openFile, 'wide'),
      host && r.code && h('div', { class: 'two' }, btn(`Код ${r.code}`, () => copy(r.code)), btn('Новый код', () => a.confirm('Создать новый код?', 'Старый перестанет работать. Это нужно, если друг переустановил приложение или вошёл не тот человек.', 'Создать', async () => { await coop.addCode(); draw(); }, 'main'))),
      host && !r.code && btn('Подключить друга по коду', async () => { closeSheet(); await coop.addCode(); draw(); }, 'wide'),
      host && btn('Распределить роли заново', () => { const go = () => { closeSheet(); coop.redraft(); a.openRoom(p); }; return has ? a.confirm('Распределить роли заново?', 'Записи останутся, но реплики засчитаются только тем, кому герой достанется.', 'Распределить', go, 'main') : go(); }, 'wide'),
      btn('Выйти из комнаты', () => a.confirm('Выйти из комнаты?', host ? 'Проект и все записи, включая записи друга, останутся у вас. Обмен прекратится.' : 'Проект останется у вас, но новые записи до друга не дойдут.', 'Выйти', async () => { await coop.leave(); await a.goHome(); }), 'wide quiet'));
  }

  // ---------- редактор: статусы и кнопки ----------
  function state(p, s) {
    const o = owner(p, s), w = me(p); if (!o) return { t: 'Оригинал', c: 'orig' };
    if (coop.at === s.id && o !== w && coop.online) return { t: 'Друг записывает', c: 'live' };
    if (ready(p, s)) return { t: 'Готово', c: 'ok', play: true, mine: o === w };
    return o === w ? { t: 'Ваша реплика', c: 'mine', mine: true } : { t: p.room.friend ? `Озвучивает ${p.room.friend}` : 'Озвучивает друг', c: 'friend' };
  }
  function head(p) {
    const g = progress(p), w = me(p), o = other(w), one = (who, name) => h('span', { style: `--p:${COL[who]}` }, h('b', {}, name), ` ${g[who][0]} из ${g[who][1]}`);
    return h('button', { class: 'duo', onclick: () => a.openRoom(p) }, h('i', { class: 'led' + (coop.online ? ' on' : '') }), one(w, 'Вы'), one(o, friendName(p)), h('span', { class: 'go' }, 'Роли'));
  }
  /** Главная кнопка внизу: { text, run } */
  function main(p) {
    const g = progress(p), w = me(p), [d1, n1] = g[w], [d2, n2] = g[other(w)], f = friendName(p);
    if (!n1 && !n2) return { text: 'Выбрать роли', run: () => a.openRoom(p) };
    if (d1 < n1) return { text: `Озвучить своих · ${plural(n1 - d1, 'реплика', 'реплики', 'реплик')}`, run: () => a.record(p.segs.filter(s => owner(p, s) === w)) };
    if (d2 < n2 && !p.room.code) return { text: w === 'guest' || !d2 ? 'Отправить файл другу' : 'Открыть файл друга', run: w === 'guest' || !d2 ? sendFile : openFile };
    if (d2 < n2) return { text: `Ждём друга · осталось ${n2 - d2}`, run: () => toast(coop.online ? `${f} ещё записывает. Его дубли появятся здесь сами.` : `${f} сейчас не в сети. Можно попросить у него файл: «Роли» → «⋯».`), quiet: true };
    if (w === 'guest') return p.room.code ? { text: 'Всё записано', run: () => toast(`Общий ролик собирает ${p.room.friend || 'друг'}: у него фильм в полном качестве и отделённая музыка.`), quiet: true } : { text: 'Отправить файл другу', run: sendFile };
    return { text: 'Собрать общий дубляж', run: a.exportSheet };
  }
  P.listenIncoming(guard(incoming));
  async function incoming() { const n = await P.incoming('inbox.dubpack').catch(e => { toast(e.message); return null; }); if (n) { if (a.isBusy()) return toast('Сначала дождитесь конца обработки, потом откройте файл ещё раз.'); await a.openAny('inbox.dubpack'); return true; } return false; }

  return { coop, accept, openFile, entry, draw, state, head, main, more, incoming, openRoomView() { sel.clear(); $('#room').replaceChildren(); draw(); } };
}

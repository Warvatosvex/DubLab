// Кто говорит и как его зовут — без интернета.
// 1) voices(): реплики с похожим голосом собираются в одного героя.
// 2) guessNames(): имя ищется по обращениям. «Тимур, неси лестницу» — значит, Тимур
//    не тот, кто это сказал, а скорее тот, кто ответил следующим.
//    Одного случайного обращения мало: без уверенности голос остаётся без имени.

/** base64 int8 → нормированный вектор */
export function unpack(b64) {
  if (!b64) return null;
  const v = Float32Array.from(new Int8Array(Uint8Array.from(atob(b64), c => c.charCodeAt(0)).buffer));
  let n = 0; for (const x of v) n += x * x; n = Math.sqrt(n) || 1;
  for (let i = 0; i < v.length; i++) v[i] /= n;
  return v;
}
const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };

const LIMIT = 3500; // больше реплик попарно не сравниваем: берём самые длинные, остальные — к ближайшему голосу

/**
 * lines: [{t0,t1,v}] → номер голоса для каждой реплики (или -1).
 * Реплики сравниваются по всему фильму сразу, поэтому герой из первой сцены и он же
 * через полтора часа попадают в одну группу.
 */
export function voices(lines, join = 0.42) {
  const secs = i => lines[i].t1 - lines[i].t0;
  let long = lines.map((l, i) => i).filter(i => lines[i].v && secs(i) >= 1.1);
  if (long.length > LIMIT) long = long.sort((a, b) => secs(b) - secs(a)).slice(0, LIMIT).sort((a, b) => a - b);
  const n = long.length, S = long.map(() => new Float32Array(n));
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) S[i][j] = S[j][i] = dot(lines[long[i]].v, lines[long[j]].v);

  // Среднее связывание. Для каждой группы помним самую похожую — без полного перебора на каждом шаге.
  const m = long.map(i => [i]), alive = new Uint8Array(n).fill(1), nn = new Int32Array(n).fill(-1), nv = new Float32Array(n).fill(-2);
  const scan = i => { let v = -2, k = -1; const r = S[i]; for (let j = 0; j < n; j++) if (alive[j] && j !== i && r[j] > v) { v = r[j]; k = j; } nn[i] = k; nv[i] = v; };
  for (let i = 0; i < n; i++) scan(i);
  for (;;) {
    let a = -1, best = join;
    for (let i = 0; i < n; i++) if (alive[i] && nv[i] > best) { best = nv[i]; a = i; }
    if (a < 0) break;
    const b = nn[a], x = m[a].length, y = m[b].length;
    alive[b] = 0; m[a].push(...m[b]);
    for (let j = 0; j < n; j++) if (alive[j] && j !== a) S[a][j] = S[j][a] = (S[a][j] * x + S[b][j] * y) / (x + y);
    S[b] = null; scan(a);
    for (let j = 0; j < n; j++) if (alive[j] && j !== a) { if (nn[j] === a || nn[j] === b) scan(j); else if (S[j][a] > nv[j]) { nv[j] = S[j][a]; nn[j] = a; } }
  }

  const mean = g => { const v = new Float32Array(lines[g[0]].v.length); for (const i of g) { const w = Math.min(4, secs(i)); for (let d = 0; d < v.length; d++) v[d] += lines[i].v[d] * w; } const s = Math.sqrt(dot(v, v)) || 1; return v.map(x => x / s); };
  const total = g => g.reduce((s, i) => s + secs(i), 0);
  let groups = m.filter((_, i) => alive[i]).map(g => ({ g, c: mean(g) }));
  // Один герой мог распасться на «спокойного», «кричащего» и «в телефоне». У больших групп
  // средний голос надёжен: если средние близки, это один человек.
  for (;;) {
    let best = SAME, a = null, b = null;
    for (let i = 0; i < groups.length; i++) for (let j = i + 1; j < groups.length; j++) {
      if (Math.min(groups[i].g.length, groups[j].g.length) < 3) continue;
      const s = dot(groups[i].c, groups[j].c); if (s > best) { best = s; a = groups[i]; b = groups[j]; }
    }
    if (!a) break;
    a.g.push(...b.g); a.c = mean(a.g); groups = groups.filter(x => x !== b);
  }
  // Осколки (вскрик, шёпот) приклеиваем к ближайшему большому голосу, если он хоть немного похож.
  // «Большой» зависит от длины фильма: две случайные фразы за два часа — ещё не герой.
  groups.sort((x, y) => total(y.g) - total(x.g));
  const least = Math.max(6, lines.length * 0.012), big = groups.filter(x => total(x.g) > least || x.g.length > least / 2), rest = [];
  const cb = big.map(x => x.c);
  for (const x of groups) if (!big.includes(x)) {
    const sims = cb.map(c => dot(c, x.c)), k = sims.indexOf(Math.max(...sims));
    if (k >= 0 && sims[k] > 0.33) big[k].g.push(...x.g); else rest.push(x);
  }
  groups = [...big, ...rest];
  const out = new Array(lines.length).fill(-1), cent = groups.map(x => mean(x.g));
  groups.forEach((x, k) => x.g.forEach(i => { out[i] = k; }));
  // Короткие реплики: ближайший голос, при сомнении — тот, кто говорил вплотную рядом.
  lines.forEach((l, i) => {
    if (out[i] >= 0 || !cent.length) return;
    if (l.v) { let v = -2, k = -1; cent.forEach((c, j) => { const s = dot(c, l.v); if (s > v) { v = s; k = j; } }); if (v > 0.22) { out[i] = k; return; } }
    for (const j of [i - 1, i + 1]) if (lines[j] && out[j] >= 0 && Math.min(Math.abs(lines[j].t1 - l.t0), Math.abs(l.t1 - lines[j].t0)) < 0.12) { out[i] = out[j]; return; }
  });
  return out;
}
const SAME = 0.6;

/** Всё сразу: raw — строки разбора {t0,t1,text,e}. → { who, names: [[голос, имя]], cast } */
export function identify(raw, title) {
  const lines = raw.map(l => ({ ...l, v: unpack(l.e) })), who = voices(lines);
  return { who, names: [...guessNames(lines, who, title)], cast: findCast(title, lines).names };
}

const TITLES = 'дед|дедушка|баба|бабушка|дядя|тётя|тетя|мистер|миссис|мисс|доктор|капитан|профессор|господин|госпожа|сержант|агент|король|принц|принцесса|пан|пані|дід|дядько|тітка|mr|mrs|miss|dr|doctor|captain|professor|uncle|aunt|grandpa|grandma|king|princess|agent';
const COMMON = new Set(('алекс александр алексей алёна алена алина алиса алла анатолий андрей анна аня антон аня арина аркадий артём артем артур богдан борис боря вадим валентин валера валерий валя ваня варя василий вася вера вероника виктор виктория вика виталий витя влад владимир вова володя галина галя геннадий гена георгий глеб григорий гриша даниил данил даня дарья даша денис дима дмитрий евгений ева егор екатерина елена жанна женя зина зоя иван игорь илья инна ира ирина карина катя кира кирилл коля константин костя ксения ксюша лара лариса лев леонид лёша леша лена лёня леня лида лиза лина люба людмила люда люся макар максим макс маргарита марина мария марк маша миша михаил надя наташа наталья настя никита николай нина оксана олег оля ольга павел паша петя пётр петр полина рома роман руслан рита саша света светлана семён семен сергей серёжа сережа слава соня софия стас степан стёпа степа таня татьяна тимофей тимур тоня толя ульяна фёдор федор федя филипп эдик элла юлия юля юра юрий яна ярослав яша '
  + 'адам бен билл боб гарри джейк джек джейн джесси джим джо джон джордж джулия дэвид дейв кейт кевин клэр крис лили лиза люк майк майкл мэри морти ник оливер питер рик роб саймон саммер сара стив том томми фред фрэнк чарли шон эмма энди '
  + 'adam alex alice amy andy anna ben beth bill bob charlie chris claire dave david emily emma frank fred george harry jack jake jane jerry jesse jim joe john julia kate kevin leo lily lisa lucy luke mark mary max michael mike morty nick oliver paul peter rick rob sam sarah simon steve summer tom tommy '
  + 'андрій богдана василь ганна іван ірина катерина леся микола назар наталя оксана олена олексій остап петро сашко тарас юлія юрій').split(' '));
const STOP = new Set('да нет ну вот так эй ой ах ох ого слушай слушайте подожди подождите погоди стой стойте смотри смотрите простите прости извини извините пожалуйста спасибо привет здравствуйте конечно ладно хорошо отлично кстати конечно может наверное правда боже господи чёрт черт блин ребята друзья дорогой дорогая милый милая брат сынок мам мама пап папа дети парни девочки знаешь понимаешь видишь видите короче значит итак вообще кажется например впрочем поймал поймала yes no well hey oh ok okay look listen wait please sorry thanks hello hi god man guys dad mom son dude right anyway so and but now then'.split(' '));
const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
const W = "[А-ЯЁІЇЄҐA-Z][а-яёіїєґa-z’'-]+";

/** Имена-обращения и самопредставления в одной реплике */
function mentions(text, proper) {
  const out = { call: [], self: [], about: [] };
  const re = new RegExp(`(^|[.!?…,]\\s*|\\s)(?:(${TITLES})\\s+)?(${W})(?=\\s*([,.!?…]|$)|\\s)`, 'giu');
  const taken = new Set();
  for (const m of text.matchAll(re)) {
    const at = m.index + m[0].length - m[3].length;
    if (!/^[\p{Lu}]/u.test(text.slice(at))) continue;
    const word = m[3], low = word.toLowerCase(), before = text.slice(0, m.index + m[1].length).trimEnd(), after = text.slice(at + word.length).trimStart();
    const start = !before || /[.!?…]$/.test(before);
    if (STOP.has(low) || low.length < 3 || new RegExp(`^(${TITLES})$`, 'iu').test(low)) continue;
    if (!(COMMON.has(low) || proper.has(low) || (m[2] && !start))) continue;
    if (taken.has(at)) continue; taken.add(at);
    const name = m[2] ? `${cap(m[2].toLowerCase())} ${word}` : word;
    const left = start || /,$/.test(before), right = !after || /^[,.!?…]/.test(after);
    if (/(меня зовут|моё имя|my name is|мене звати|i am|i'm|это я,?|я —)\s*$/iu.test(before)) out.self.push(name);
    else if (left && right) out.call.push(name);
    else out.about.push(name);
  }
  return out;
}

// Главные герои известных сериалов: если серия узнана, чужие имена почти не принимаются.
const SHOWS = [
  [/рик и морти|rick and morty|rick & morty/i, 'Рик:Rick Морти:Morty Саммер:Summer Бет:Beth Джерри:Jerry'],
  [/симпсон|simpsons/i, 'Гомер:Homer Мардж:Marge Барт:Bart Лиза:Lisa Мэгги:Maggie Бёрнс:Burns Мо:Moe Нед:Ned Апу:Apu Милхаус:Milhouse'],
  [/гриффин|family guy/i, 'Питер:Peter Лоис:Lois Мег:Meg Крис:Chris Стьюи:Stewie Брайан:Brian Куагмир:Quagmire Джо:Joe Кливленд:Cleveland'],
  [/футурама|futurama/i, 'Фрай:Fry Лила:Leela Бендер:Bender Зойдберг:Zoidberg Эми:Amy Гермес:Hermes Профессор:Professor'],
  [/южный парк|south park/i, 'Картман:Cartman Стэн:Stan Кайл:Kyle Кенни:Kenny Баттерс:Butters Рэнди:Randy'],
  [/гравити фолз|gravity falls/i, 'Диппер:Dipper Мэйбл:Mabel Стэн:Stan Зус:Soos Венди:Wendy Форд:Ford Билл:Bill'],
  [/губка боб|spongebob/i, 'Боб:SpongeBob Патрик:Patrick Сквидвард:Squidward Крабс:Krabs Сэнди:Sandy Планктон:Plankton Гэри:Gary'],
  [/время приключений|adventure time/i, 'Финн:Finn Джейк:Jake Бубльгум:Bubblegum Марселин:Marceline'],
  [/смешарики/i, 'Крош Ёжик Бараш Нюша Лосяш Копатыч Совунья Пин Карыч'],
  [/шрек|shrek/i, 'Шрек:Shrek Осёл:Donkey Фиона:Fiona Фаркуад:Farquaad'],
];
const castOf = s => s.split(' ').map(x => x.split(':'));

function near(a, b) { // отличие не больше чем в одну букву
  if (a === b) return true;
  if (Math.min(a.length, b.length) < 4 || Math.abs(a.length - b.length) > 1) return false;
  let i = 0; while (i < a.length && a[i] === b[i]) i++;
  return a.slice(i + 1) === b.slice(i + 1) || a.slice(i + 1) === b.slice(i) || a.slice(i) === b.slice(i + 1);
}

/** Кто может быть в этой серии: по названию файла, а если оно молчит — по самим репликам */
export function findCast(title, lines) {
  const ru = lines.filter(l => /[а-яё]/i.test(l.text)).length > lines.length / 2, pick = c => (ru ? c[0] : c[1] || c[0]);
  let show = SHOWS.find(([re]) => re.test(title));
  if (!show) {
    const said = new Map();
    for (const l of lines) for (const m of l.text.matchAll(/[\p{Lu}][\p{Ll}]+/gu)) said.set(m[0].toLowerCase(), (said.get(m[0].toLowerCase()) || 0) + 1);
    // Двух первых, самых узнаваемых героев хватает, если каждого назвали хотя бы трижды.
    show = SHOWS.find(([, c]) => castOf(c).slice(0, 2).every(x => (said.get(pick(x).toLowerCase()) || 0) >= 3));
  }
  if (show) return { known: true, names: castOf(show[1]).map(pick) };
  const names = [...title.matchAll(/[\p{Lu}][\p{Ll}]+/gu)].map(m => m[0]).filter(w => COMMON.has(w.toLowerCase()));
  return { known: false, names };
}

/**
 * lines: [{t0,t1,text,v}], who: номера голосов, title: название серии.
 * → Map(номер голоса → имя). Один герой может получить два похожих голоса (шёпот, крик).
 * Голоса, в имени которых нет уверенности, в ответ не попадают.
 */
export function guessNames(lines, who, title = '') {
  // Слово с заглавной буквы не в начале предложения — имя собственное.
  const proper = new Set(), lower = new Set(), count = new Map(), cast = findCast(title, lines);
  for (const l of lines) {
    for (const m of l.text.matchAll(new RegExp(`(?<=[^.!?…\\s—–-]\\s+)${W}`, 'gu'))) { const w = m[0].toLowerCase(); count.set(w, (count.get(w) || 0) + 1); }
    for (const m of l.text.matchAll(/(?<![\p{L}])[\p{Ll}]{3,}/gu)) lower.add(m[0]);
  }
  for (const w of count.keys()) if (!lower.has(w)) proper.add(w);
  for (const n of cast.names) proper.add(n.toLowerCase());

  const inCast = n => cast.names.find(c => near(c.toLowerCase(), n.split(' ').pop().toLowerCase()));
  // «Степан» и «Дед Степан» — один человек, оставляем полную форму.
  const full = new Map(), all = lines.map(l => mentions(l.text, proper));
  for (const m of all) for (const n of [...m.call, ...m.self]) { const last = n.split(' ').pop(); if (n.includes(' ') || !full.has(last)) full.set(last, n); }
  const norm = n => inCast(n) || full.get(n.split(' ').pop()) || n;

  const ev = new Map(); // голос|имя → { s: очки, at: реплики-доказательства, self }
  const add = (k, n, s, i) => {
    if (k < 0) return;
    const key = k + '|' + n, e = ev.get(key) || { k, n, s: 0, at: new Set(), self: false };
    e.s += s; if (s > 0) e.at.add(i); ev.set(key, e); return e;
  };
  const reply = (i, step) => { // ближайшая реплика другого голоса
    for (let j = i + step, hops = 0; lines[j] && hops < 3; j += step, hops++) {
      if (Math.abs(lines[j].t0 - lines[i].t0) > 14) return -1;
      if (who[j] >= 0 && who[j] !== who[i]) return who[j];
    }
    return -1;
  };
  all.forEach((m, i) => {
    for (const n of new Set(m.self.map(norm))) { const e = add(who[i], n, 4, i); if (e) e.self = true; }
    for (const n of new Set(m.call.map(norm))) { add(who[i], n, -2, i); add(reply(i, 1), n, 1, i); add(reply(i, -1), n, 0.7, i); }
    for (const n of new Set(m.about.map(norm))) if (full.has(n.split(' ').pop()) || inCast(n)) add(who[i], n, -0.4, i);
  });

  // «Лина» и «Лена» у одного голоса — одно имя, которое распознавание услышало по-разному.
  const said = new Map(); for (const m of all) for (const n of [...m.call, ...m.self, ...m.about]) said.set(norm(n), (said.get(norm(n)) || 0) + 1);
  for (const e of ev.values()) for (const r of ev.values()) {
    if (e === r || e.k !== r.k || r.s <= 0 || e.s <= 0 || e.n[0] !== r.n[0] || !near(e.n.toLowerCase(), r.n.toLowerCase())) continue;
    if ((said.get(r.n) || 0) > (said.get(e.n) || 0) || (said.get(r.n) === said.get(e.n) && r.s > e.s)) continue;
    e.s += r.s; for (const i of r.at) e.at.add(i); r.s = 0;
  }

  const cent = new Map();
  const center = k => {
    if (!cent.has(k)) {
      const vs = lines.filter((l, i) => who[i] === k && l.v).map(l => l.v);
      cent.set(k, vs.length ? vs.reduce((a, v) => a.map((x, d) => x + v[d]), new Float32Array(vs[0].length)) : null);
    }
    return cent.get(k);
  };
  const alike = (a, b) => { const x = center(a), y = center(b); return x && y ? dot(x, y) / Math.sqrt(dot(x, x) * dot(y, y) || 1) : 0; };

  // Чем чаще имя звучит в фильме, тем больше подтверждений нужно: случайные совпадения тоже копятся.
  const calls = new Map(); for (const m of all) for (const x of new Set([...m.call, ...m.self].map(norm))) calls.set(x, (calls.get(x) || 0) + 1);
  const out = new Map(), holder = new Map(), rank = [...ev.values()].sort((a, b) => b.s - a.s);
  for (const e of rank) {
    if (out.has(e.k)) continue;
    const ours = !!inCast(e.n);
    const enough = e.self || (ours ? e.s >= 1.5 || (cast.known && e.s >= 1) : e.at.size >= 2 && e.s >= (cast.known ? 4 : 2));
    if (!enough || (!e.self && e.s < 0.3 * (calls.get(e.n) || 0))) continue;
    if (holder.has(e.n)) { if (alike(e.k, holder.get(e.n)) >= 0.25) out.set(e.k, e.n); continue; }
    // Имя с тем же успехом подходит другому, непохожему голосу — значит, уверенности нет.
    const rival = rank.find(r => r !== e && r.n === e.n && !out.has(r.k) && e.s - r.s < Math.max(0.5, 0.15 * e.s) && alike(e.k, r.k) < 0.25);
    if (rival && !e.self) continue;
    out.set(e.k, e.n); holder.set(e.n, e.k);
  }
  return out;
}

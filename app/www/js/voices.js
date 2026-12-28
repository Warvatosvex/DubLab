// Кто говорит и как его зовут — без интернета.
// 1) voices(): реплики с похожим голосом собираются в одного героя.
// 2) guessNames(): имя ищется по обращениям. «Тимур, неси лестницу» — значит, Тимур
//    не тот, кто это сказал, а скорее тот, кто ответил следующим.

/** base64 int8 → нормированный вектор */
export function unpack(b64) {
  if (!b64) return null;
  const v = Float32Array.from(new Int8Array(Uint8Array.from(atob(b64), c => c.charCodeAt(0)).buffer));
  let n = 0; for (const x of v) n += x * x; n = Math.sqrt(n) || 1;
  for (let i = 0; i < v.length; i++) v[i] /= n;
  return v;
}
const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };

/** lines: [{t0,t1,v}] → номер голоса для каждой реплики (или -1). Среднее связывание по косинусу. */
export function voices(lines, join = 0.42) {
  const long = lines.map((l, i) => i).filter(i => lines[i].v && lines[i].t1 - lines[i].t0 >= 1.1);
  const n = long.length, S = long.map(i => Float32Array.from(long, j => dot(lines[i].v, lines[j].v)));
  let cl = long.map((_, k) => ({ k, m: [k] }));
  const alive = new Uint8Array(n).fill(1), size = new Float32Array(n).fill(1);
  for (;;) {
    let best = join, a = -1, b = -1;
    for (let i = 0; i < n; i++) if (alive[i]) { const r = S[i]; for (let j = i + 1; j < n; j++) if (alive[j] && r[j] > best) { best = r[j]; a = i; b = j; } }
    if (a < 0) break;
    for (let j = 0; j < n; j++) if (alive[j] && j !== a && j !== b) S[a][j] = S[j][a] = (S[a][j] * size[a] + S[b][j] * size[b]) / (size[a] + size[b]);
    size[a] += size[b]; alive[b] = 0; cl[a].m.push(...cl[b].m);
  }
  let groups = cl.filter((_, i) => alive[i]).map(c => c.m.map(k => long[k]));
  const mean = g => { const v = new Float32Array(lines[g[0]].v.length); for (const i of g) for (let d = 0; d < v.length; d++) v[d] += lines[i].v[d]; let s = Math.sqrt(dot(v, v)) || 1; return v.map(x => x / s); };
  const secs = g => g.reduce((s, i) => s + lines[i].t1 - lines[i].t0, 0);
  // Осколки (крик, шёпот) приклеиваем к ближайшему большому голосу, если он хоть немного похож.
  groups.sort((x, y) => secs(y) - secs(x));
  const big = groups.filter(g => g.length > 2 || secs(g) > 6), cb = big.map(mean), rest = [];
  for (const g of groups) if (!big.includes(g)) {
    const m = mean(g), sims = cb.map(c => dot(c, m)), k = sims.indexOf(Math.max(...sims));
    if (k >= 0 && sims[k] > 0.3) big[k].push(...g); else rest.push(g);
  }
  groups = [...big, ...rest];
  const out = new Array(lines.length).fill(-1), cent = groups.map(mean);
  groups.forEach((g, k) => g.forEach(i => { out[i] = k; }));
  // Короткие реплики: ближайший голос, при сомнении — тот, кто говорил вплотную рядом.
  lines.forEach((l, i) => {
    if (out[i] >= 0 || !cent.length) return;
    if (l.v) { const s = cent.map(c => dot(c, l.v)), k = s.indexOf(Math.max(...s)); if (s[k] > 0.22) { out[i] = k; return; } }
    for (const j of [i - 1, i + 1]) if (lines[j] && out[j] >= 0 && Math.min(Math.abs(lines[j].t1 - l.t0), Math.abs(l.t1 - lines[j].t0)) < 0.12) { out[i] = out[j]; return; }
  });
  return out;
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
    else if (left && right && !(start && /^[.…]/.test(after) && text.length > word.length + 1)) out.call.push(name);
    else out.about.push(name);
  }
  return out;
}

/** lines: [{t0,t1,text}], who: номера голосов → Map(номер → {name, how}) */
export function guessNames(lines, who) {
  // Слово с заглавной буквы не в начале предложения — имя собственное.
  const proper = new Set(), lower = new Set(), count = new Map();
  for (const l of lines) {
    for (const m of l.text.matchAll(new RegExp(`(?<=[^.!?…\\s—–-]\\s+)${W}`, 'gu'))) { const w = m[0].toLowerCase(); count.set(w, (count.get(w) || 0) + 1); }
    for (const m of l.text.matchAll(/(?<![\p{L}])[\p{Ll}]{3,}/gu)) lower.add(m[0]);
  }
  for (const w of count.keys()) if (!lower.has(w)) proper.add(w);

  const score = new Map(), add = (k, n, s) => { if (k < 0) return; const key = k + '|' + n; score.set(key, (score.get(key) || 0) + s); };
  // «Степан» и «Дед Степан» — один человек, оставляем полную форму.
  const full = new Map(), all = lines.map(l => mentions(l.text, proper));
  for (const m of all) for (const n of [...m.call, ...m.self]) { const last = n.split(' ').pop(); if (n.includes(' ') || !full.has(last)) full.set(last, n); }
  const norm = n => full.get(n.split(' ').pop()) || n;
  const reply = (i, step) => { // ближайшая реплика другого голоса
    for (let j = i + step, hops = 0; lines[j] && hops < 3; j += step, hops++) {
      if (Math.abs(lines[j].t0 - lines[i].t0) > 14) return -1;
      if (who[j] >= 0 && who[j] !== who[i]) return who[j];
    }
    return -1;
  };
  all.forEach((m, i) => {
    for (const n of new Set(m.self.map(norm))) add(who[i], n, 4);
    for (const n of new Set(m.call.map(norm))) { add(who[i], n, -2); add(reply(i, 1), n, 1); add(reply(i, -1), n, 0.7); }
    for (const n of new Set(m.about.map(norm))) if (full.has(n.split(' ').pop())) add(who[i], n, -0.4);
  });
  const out = new Map(), used = new Set();
  for (const [key, s] of [...score].sort((a, b) => b[1] - a[1])) {
    const cut = key.indexOf('|'), k = +key.slice(0, cut), n = key.slice(cut + 1);
    if (s < 1 || out.has(k) || used.has(n)) continue;
    out.set(k, { name: n, how: 'по обращениям в диалоге' }); used.add(n);
  }
  return out;
}

/** Подпись для того, чьё имя не прозвучало. Номеров не бывает. */
export function nameless(text) {
  const s = text.replace(/[«»"„“]/g, '').split(/\s+/).slice(0, 3).join(' ').replace(/[\s.,!?…-]+$/, '');
  return s ? `Кто сказал «${s}…»` : 'Без имени';
}

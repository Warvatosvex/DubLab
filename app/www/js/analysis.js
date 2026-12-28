// Результат разбора на устройстве → реплики проекта.
// Разбор дописывает analysis.json раз в минуту видео, мы забираем только новое
// и никогда не трогаем то, что вы уже поправили.
import * as P from './platform.js';
import { addCharacter, dir, NONAME } from './model.js';
import { uid } from './util.js';
import { unpack, voices, guessNames, nameless } from './voices.js';

export async function readAnalysis(id) {
  const b = await P.read(`${dir(id)}/analysis.json`);
  try { return b && JSON.parse(new TextDecoder().decode(b)); } catch { return null; }
}

/** Вернёт true, если в проекте что-то изменилось */
export function mergeAnalysis(p, st) {
  const lines = st.lines || [], from = p.an.n || 0;
  if (lines.length === from && !st.done) return false;
  const none = addCharacter(p, NONAME);
  for (let i = from; i < lines.length; i++) {
    const l = lines[i];
    p.segs.push({ id: uid(), n: i, t0: l.t0, t1: l.t1, text: l.text, ch: none.id, dub: false, box: null, take: null });
  }
  p.an.n = lines.length; p.an.lang = st.lang;
  p.segs.sort((a, b) => a.t0 - b.t0);
  assignVoices(p, lines);
  return true;
}

function assignVoices(p, raw) {
  const lines = raw.map(l => ({ ...l, v: unpack(l.e) })), who = voices(lines), names = guessNames(lines, who);
  const seg = new Map(p.segs.filter(s => s.n != null).map(s => [s.n, s]));
  const groups = new Map(); who.forEach((k, i) => { if (k >= 0) groups.set(k, [...(groups.get(k) || []), i]); });
  const none = addCharacter(p, NONAME), taken = new Set([none.id]);
  for (const [k, idx] of [...groups].sort((a, b) => b[1].length - a[1].length)) {
    // Тот же голос в прошлый раз уже получил героя и цвет — оставляем их.
    const votes = new Map();
    for (const i of idx) { const s = seg.get(i); if (s && !taken.has(s.ch)) votes.set(s.ch, (votes.get(s.ch) || 0) + 1); }
    const best = [...votes].sort((a, b) => b[1] - a[1])[0];
    const name = names.get(k), label = name?.name || nameless(lines[idx[0]].text);
    let c = best && p.characters.find(x => x.id === best[0]);
    if (!c || !c.auto) c = c || p.characters.find(x => x.name.toLowerCase() === label.toLowerCase() && !taken.has(x.id));
    if (!c) { c = addCharacter(p, uid()); c.auto = true; c.name = label; }
    if (c.auto) { c.name = label; c.how = name?.how || 'имя не прозвучало'; }
    taken.add(c.id);
    for (const i of idx) { const s = seg.get(i); if (s && !s.who) s.ch = c.id; }
  }
  who.forEach((k, i) => { const s = seg.get(i); if (k < 0 && s && !s.who) s.ch = none.id; });
  // Два голоса не должны носить одно имя: оставляем его герою с большим числом реплик.
  const seen = new Map();
  for (const c of p.characters) { const key = c.name.toLowerCase(), o = seen.get(key); if (!o) seen.set(key, c); else { const loser = c.auto ? c : o; const s = p.segs.find(q => q.ch === loser.id); if (loser.auto && s) { loser.name = nameless(s.text); loser.how = 'имя не прозвучало'; } } }
  const used = new Set(p.segs.map(s => s.ch));
  p.characters = p.characters.filter(c => used.has(c.id) || !(c.auto || c.name === NONAME));
}

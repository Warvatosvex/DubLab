// Готовый разбор → реплики и герои проекта. Вызывается один раз, когда всё посчитано.
import * as P from './platform.js';
import { addCharacter, dir, NONAME } from './model.js';
import { uid } from './util.js';
import { unpack, voices, guessNames, findCast } from './voices.js';

export const VERSION = 3; // правила имён; проекты со старыми правилами пересчитываются при открытии

export async function readAnalysis(id) {
  const b = await P.read(`${dir(id)}/analysis.json`);
  try { return b && JSON.parse(new TextDecoder().decode(b)); } catch { return null; }
}

/** Добавить реплики, которых ещё нет в проекте, и раздать их героям */
export function applyAnalysis(p, st) {
  const lines = st.lines || [];
  for (let i = p.an.n || 0; i < lines.length; i++) {
    const l = lines[i];
    p.segs.push({ id: uid(), n: i, t0: l.t0, t1: l.t1, text: l.text, ch: null, dub: true, box: null, take: null });
  }
  p.an.n = lines.length; p.an.lang = st.lang;
  p.segs.sort((a, b) => a.t0 - b.t0);
  assign(p, lines);
  p.an.ver = VERSION;
}

function assign(p, raw) {
  const lines = raw.map(l => ({ ...l, v: unpack(l.e) })), who = voices(lines), names = guessNames(lines, who, p.name);
  p.an.cast = findCast(p.name, lines).names;
  // Героев, которых создала программа, собираем заново; ваши остаются.
  const kept = new Set(p.segs.filter(s => s.who || s.n == null).map(s => s.ch));
  p.characters = p.characters.filter(c => kept.has(c.id));
  for (const c of p.characters) c.auto = false;
  for (const s of [...p.segs].sort((a, b) => a.n - b.n)) {
    if (s.n == null) continue;
    s.v = who[s.n];
    if (s.who) continue;
    const name = names.get(s.v), c = addCharacter(p, name || NONAME, name ? 'по обращениям в диалоге' : '');
    if (name && c.auto == null) c.auto = true;
    s.ch = c.id;
  }
}

/** Проекты, размеченные прежними версиями: убрать цитаты вместо имён, включить галочки */
export async function upgrade(p) {
  if (p.ver === VERSION) return false;
  const st = p.an?.status === 'done' && p.an.ver !== VERSION ? await readAnalysis(p.id) : null;
  if (st?.lines?.length && p.segs.some(s => s.n != null)) applyAnalysis(p, st);
  const quotes = p.characters.filter(c => c.name.startsWith('Кто сказал «'));
  if (quotes.length) {
    p.characters = p.characters.filter(c => !quotes.includes(c));
    const none = addCharacter(p, NONAME), bad = new Set(quotes.map(c => c.id));
    for (const s of p.segs) if (bad.has(s.ch)) s.ch = none.id;
  }
  for (const s of p.segs) if (!s.take) s.dub = true;
  p.ver = VERSION;
  return true;
}

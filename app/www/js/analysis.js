// Готовый разбор → реплики и герои проекта. Вызывается один раз, когда всё посчитано.
import * as P from './platform.js';
import { addCharacter, dir, NONAME } from './model.js';
import { uid } from './util.js';
import { identify } from './voices.js';

export const VERSION = 4; // правила имён; проекты со старыми правилами пересчитываются при открытии

const text = b => new TextDecoder().decode(b);
/** Состояние разбора: { done, progress, … } или null */
export async function readState(id) {
  const b = await P.read(`${dir(id)}/analysis.json`);
  try { return b && JSON.parse(text(b)); } catch { return null; }
}
/** Состояние вместе с репликами. Они лежат отдельным файлом, строка — реплика. */
export async function readAnalysis(id) {
  const st = await readState(id); if (!st || st.lines) return st;
  const b = await P.read(`${dir(id)}/lines.jsonl`); st.lines = [];
  if (b) for (const l of text(b).split('\n')) if (l) try { st.lines.push(JSON.parse(l)); } catch { /* недописанный хвост */ }
  return st;
}
const think = (lines, title) => new Promise((ok, no) => {
  const w = new Worker(new URL('./voices-worker.js', import.meta.url), { type: 'module' });
  w.onmessage = e => { ok(e.data); w.terminate(); }; w.onerror = e => { no(e); w.terminate(); };
  w.postMessage({ lines, title });
}).catch(() => identify(lines, title));

/** Добавить реплики, которых ещё нет в проекте, и раздать их героям */
export async function applyAnalysis(p, st) {
  const lines = st.lines || [];
  for (let i = p.an.n || 0; i < lines.length; i++) {
    const l = lines[i];
    p.segs.push({ id: uid(), n: i, t0: l.t0, t1: l.t1, text: l.text, ch: null, dub: true, box: null, take: null });
  }
  p.an.n = lines.length; p.an.lang = st.lang;
  p.segs.sort((a, b) => a.t0 - b.t0);
  await assign(p, lines);
  p.an.ver = VERSION;
}

async function assign(p, raw) {
  const r = await think(raw, p.name), who = r.who, names = new Map(r.names);
  p.an.cast = r.cast;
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
  if (st?.lines?.length && p.segs.some(s => s.n != null)) await applyAnalysis(p, st);
  const quotes = p.characters.filter(c => c.name.startsWith('Кто сказал «'));
  if (quotes.length) {
    p.characters = p.characters.filter(c => !quotes.includes(c));
    const none = addCharacter(p, NONAME), bad = new Set(quotes.map(c => c.id));
    for (const s of p.segs) if (bad.has(s.ch)) s.ch = none.id;
  }
  if (!p.ver) for (const s of p.segs) if (!s.take) s.dub = true;
  p.ver = VERSION;
  return true;
}

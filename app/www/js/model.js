// Проект: загрузка, сохранение и правила, общие для плеера и экспорта.
import * as P from './platform.js';
import { PALETTE, uid } from './util.js';
import { stamp, watch as mark, freshest } from './marks.js';

export const dir = id => `projects/${id}`;

export async function loadIndex() {
  const b = await P.read('index.json');
  try { return b ? JSON.parse(new TextDecoder().decode(b)) : []; } catch { return []; } // список повреждён: соберём по папкам
}
async function saveIndex(list) { await P.write('index.json', JSON.stringify(list)); }

export const MAX_MINUTES = 180;

/** Номер первой реплики, которая начинается не раньше t (список отсортирован по началу) */
export function lowerBound(segs, t) { let a = 0, b = segs.length; while (a < b) { const m = (a + b) >> 1; if (segs[m].t0 < t) a = m + 1; else b = m; } return a; }
/** Реплики, которые звучат в момент t. Самая длинная — 30 секунд, дальше назад не смотрим. */
export function segsAt(p, t) { const out = []; for (let i = lowerBound(p.segs, t - 30); i < p.segs.length && p.segs[i].t0 <= t; i++) if (t <= p.segs[i].t1) out.push(p.segs[i]); return out; }

const text = b => JSON.parse(new TextDecoder().decode(b));
/** Проекты, которых нет в списке, но чьи папки целы: возвращаем их. Остатки без проекта удаляем. */
export async function healIndex() {
  const list = await loadIndex(), lost = (await P.tidy(list.map(x => x.id)))?.lost || [];
  for (const id of lost) try { list.push(rowOf(await loadProject(id))); } catch { /* пустая или битая папка */ }
  if (lost.length) await saveIndex(list.sort((a, b) => b.updated - a.updated));
  return list;
}
let watch = () => {};
/** Узнавать о сохранении: 'saving' | 'saved' | 'error' */
export const onSave = f => { watch = f; };
let chain = Promise.resolve();
export function saveProject(p) {
  stamp(p); p.updated = Date.now();
  const json = JSON.stringify(p);
  const row = rowOf(p); watch(p.id, 'saving');
  const job = chain = chain.catch(() => {}).then(async () => {
    await P.write(`${dir(p.id)}/project.json`, json);
    const list = (await loadIndex()).filter(x => x.id !== p.id);
    await saveIndex([row, ...list].sort((a, b) => b.updated - a.updated));
  });
  job.then(() => { if (chain === job) watch(p.id, 'saved'); }, e => watch(p.id, 'error', e));
  return job;
}
function rowOf(p) {
  return {
    id: p.id, name: p.name, duration: p.duration, updated: p.updated, lines: p.segs.length,
    dubbed: p.segs.filter(s => s.dub && s.take).length, total: p.segs.filter(s => s.dub).length, tried: p.segs.filter(s => s.dub && !s.take && s.try).length, mm: freshest(p), film: !!p.video && !/scene/.test(p.video), names: p.characters.map(c => [c.name, c.color]).slice(0, 6), run: p.an?.status === 'run',
    room: p.room && { id: p.room.id, code: p.room.code, role: p.room.role, friend: p.room.friend },
  };
}
export async function loadProject(id) {
  const main = `${dir(id)}/project.json`, spare = `${dir(id)}/project.bak.json`;
  for (const f of [main, spare]) {
    const b = await P.read(f); if (!b) continue;
    try { const p = text(b); mark(p); if (f === main) P.write(spare, new Uint8Array(b)).catch(() => {}); return p; } catch (e) { console.warn('Файл проекта повреждён, беру запасной', e); }
  }
  throw new Error('Файл проекта не найден');
}
export async function deleteProject(id) {
  await saveIndex((await loadIndex()).filter(x => x.id !== id));
  await P.remove(`${dir(id)}/project.json`); await P.remove(`${dir(id)}/project.bak.json`); await P.remove(dir(id));
}

/** Готовность: 'todo' не записано, 'work' в процессе, 'done' записано */
export const lineState = s => s.take ? 'done' : s.try ? 'work' : 'todo';
export const projectState = (done, total, tried) => total && done >= total ? 'done' : done || tried ? 'work' : 'todo';

export function newProject(id, name, duration) {
  return {
    v: 1, id, name, duration, created: Date.now(), characters: [], segs: [], sfx: [],
    stems: false, an: null, // an — состояние разбора на устройстве
    mix: { bg: 1, bgOn: true, voice: 1, duck: 0, under: 1, v: 2 }, // фон, моя озвучка, остаток оригинала под моей репликой, фон под ней же
  };
}

export const NONAME = 'Без имени', GREY = '#9aa6b8';
export function addCharacter(p, name, how = '') {
  const same = p.characters.find(c => c.name.toLowerCase() === name.toLowerCase());
  if (same) return same;
  const used = new Set(p.characters.map(c => c.color));
  const c = { id: uid(), name, how, color: name === NONAME ? GREY : PALETTE.find(x => !used.has(x)) || PALETTE[p.characters.length % PALETTE.length] };
  p.characters.push(c);
  return c;
}

/** Заменить реплики. list: [{t0,t1,text,name,how}] */
export function setLines(p, list) {
  p.characters = []; p.segs = [];
  for (const l of list) {
    const c = addCharacter(p, l.name || NONAME, l.how || '');
    p.segs.push({ id: uid(), t0: +l.t0.toFixed(3), t1: +l.t1.toFixed(3), text: l.text || '', ch: c.id, dub: true, box: null, take: null });
  }
  p.segs.sort((a, b) => a.t0 - b.t0);
}

export const charOf = (p, s) => p.characters.find(c => c.id === s.ch) || { name: NONAME, color: GREY };
/** Громкость фона с учётом выключателя «Фон / Музыка» */
export const bgGain = p => p.mix.bgOn === false ? 0 : p.mix.bg;
/** Проекты прежних версий: раньше без отделённого фона оригинал лишь приглушался и был слышен под вашей записью */
export function fixMix(p) { if (p.mix.v === 2) return false; Object.assign(p.mix, { duck: 0, under: 1, v: 2 }); return true; }
export const isDubbed = s => !!(s.dub && s.take);
export const takeStart = s => s.t0 + s.take.offset;

/** Где в дубле на самом деле звучит голос, сек от его начала. Тишина по краям чужую речь глушить не должна. */
const heard = new WeakMap();
export function voiced(take) {
  let r = heard.get(take); if (r) return r;
  let a = 0, b = take.dur;
  if (take.peaks) try {
    const k = atob(take.peaks), n = k.length; let max = 0; for (let i = 0; i < n; i++) max = Math.max(max, k.charCodeAt(i));
    if (max > 5) { const g = Math.max(3, max * 0.07); let i = 0, j = n; while (i < j && k.charCodeAt(i) < g) i++; while (j > i && k.charCodeAt(j - 1) < g) j--; a = i / 100; b = Math.min(take.dur, j / 100); if (n < take.dur * 100 - 2) b = take.dur; }
  } catch { /* волна повреждена: считаем, что голос звучит всё время */ }
  heard.set(take, r = [a, b]); return r;
}
/**
 * Где оригинальный голос вырезан целиком: вся реплика и всё время, пока звучит ваша запись,
 * даже если она длиннее реплики. Общее правило для предпросмотра и экспорта.
 */
export function muteIntervals(p) {
  const out = [];
  for (const s of p.segs) {
    if (!isDubbed(s)) continue;
    const v = voiced(s.take), at = takeStart(s), a = Math.max(0, Math.min(s.t0 - 0.06, at + v[0] - 0.05)), b = Math.max(s.t1 + 0.1, at + v[1] + 0.08), last = out[out.length - 1];
    // Щель между репликами короче трети секунды — это хвост слова, а не новая фраза.
    if (last && a <= last[1] + 0.3) { last[0] = Math.min(last[0], a); last[1] = Math.max(last[1], b); } else out.push([a, b]);
  }
  return out;
}

/** Всё, что звучит поверх: мои дубли и эффекты. */
export function clips(p) {
  const out = [];
  for (const s of p.segs) if (isDubbed(s)) out.push({ id: s.id, path: s.take.path, start: takeStart(s), dur: s.take.dur, gain: p.mix.voice * (s.take.gain ?? 1), kind: 'take' });
  for (const x of p.sfx) out.push({ id: x.id, path: x.path, start: x.t, dur: x.dur, gain: x.gain, kind: 'sfx' });
  return out;
}

/** Имена, которые звучат в самих репликах: подсказка при ручной правке. */
export function mentionedNames(p) {
  const n = new Map();
  for (const s of p.segs) {
    // Заглавная буква не в начале предложения: «Слушай, Морти, ...»
    for (const m of s.text.matchAll(/(?<=[^.!?…\s—–-]\s+["«]?)([А-ЯЁІЇЄҐA-Z][а-яёіїєґa-z’']{2,})/gu)) n.set(m[1], (n.get(m[1]) || 0) + 1);
  }
  return [...n].filter(x => x[1] > 1).sort((a, b) => b[1] - a[1]).slice(0, 8).map(x => x[0]);
}

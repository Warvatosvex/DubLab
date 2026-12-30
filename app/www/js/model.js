// Проект: загрузка, сохранение и правила, общие для плеера и экспорта.
import * as P from './platform.js';
import { PALETTE, uid } from './util.js';

export const dir = id => `projects/${id}`;

export async function loadIndex() {
  const b = await P.read('index.json');
  return b ? JSON.parse(new TextDecoder().decode(b)) : [];
}
async function saveIndex(list) { await P.write('index.json', JSON.stringify(list)); }

export const MAX_MINUTES = 120;

/** Номер первой реплики, которая начинается не раньше t (список отсортирован по началу) */
export function lowerBound(segs, t) { let a = 0, b = segs.length; while (a < b) { const m = (a + b) >> 1; if (segs[m].t0 < t) a = m + 1; else b = m; } return a; }
/** Реплики, которые звучат в момент t. Самая длинная — 30 секунд, дальше назад не смотрим. */
export function segsAt(p, t) { const out = []; for (let i = lowerBound(p.segs, t - 30); i < p.segs.length && p.segs[i].t0 <= t; i++) if (t <= p.segs[i].t1) out.push(p.segs[i]); return out; }

let chain = Promise.resolve();
export function saveProject(p) {
  p.updated = Date.now();
  const json = JSON.stringify(p);
  const row = {
    id: p.id, name: p.name, duration: p.duration, updated: p.updated, lines: p.segs.length,
    dubbed: p.segs.filter(s => s.dub && s.take).length, names: p.characters.map(c => [c.name, c.color]).slice(0, 6), run: p.an?.status === 'run',
    room: p.room && { id: p.room.id, code: p.room.code, role: p.room.role, friend: p.room.friend },
  };
  return chain = chain.catch(() => {}).then(async () => {
    await P.write(`${dir(p.id)}/project.json`, json);
    const list = (await loadIndex()).filter(x => x.id !== p.id);
    await saveIndex([row, ...list].sort((a, b) => b.updated - a.updated));
  });
}
export async function loadProject(id) {
  const b = await P.read(`${dir(id)}/project.json`);
  if (!b) throw new Error('Файл проекта не найден');
  return JSON.parse(new TextDecoder().decode(b));
}
export async function deleteProject(id) {
  await saveIndex((await loadIndex()).filter(x => x.id !== id));
  await P.remove(dir(id));
}

export function newProject(id, name, duration) {
  return {
    v: 1, id, name, duration, created: Date.now(), characters: [], segs: [], sfx: [],
    stems: false, an: null, // an — состояние разбора на устройстве
    mix: { bg: 1, bgOn: true, voice: 1, duck: 0.15 }, // фон, моя озвучка, приглушение оригинала без разделения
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
export const isDubbed = s => !!(s.dub && s.take);
export const takeStart = s => s.t0 + s.take.offset;

/** Где молчит оригинальный голос: отмеченные реплики, для которых есть запись. */
export function muteIntervals(p) {
  const out = [];
  for (const s of p.segs) {
    if (!isDubbed(s)) continue;
    const a = Math.max(0, s.t0 - 0.04), b = s.t1 + 0.06, last = out[out.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b); else out.push([a, b]);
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

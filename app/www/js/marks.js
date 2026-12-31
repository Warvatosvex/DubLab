// Время последней правки каждой реплики, героя и эффекта: по нему складываются версии с разных устройств.
export const tidOf = t => t.tid || t.path.split('/').pop().replace(/\.\w+$/, '');

// ---------- время правок ----------
const sig = {
  seg: s => JSON.stringify([s.t0, s.t1, s.text, s.ch, s.dub, s.box || 0, s.try || 0, s.take && [tidOf(s.take), s.take.offset, s.take.gain ?? 1, s.take.by || 0]]),
  ch: c => JSON.stringify([c.name, c.color]), sfx: x => JSON.stringify([tidOf(x), x.t, x.gain, x.name]), top: p => JSON.stringify([p.name, p.mix]),
};
const seen = new WeakMap();
const picture = p => ({ segs: new Map(p.segs.map(s => [s.id, sig.seg(s)])), ch: new Map(p.characters.map(c => [c.id, sig.ch(c)])), sfx: new Map(p.sfx.map(x => [x.id, sig.sfx(x)])), top: sig.top(p) });
/** Запомнить проект таким, какой он сейчас: дальше отмечаются только новые правки */
export const watched = p => seen.has(p);
export const watch = p => { seen.set(p, picture(p)); };
/** Поставить время на всё, что изменилось с прошлого раза. Вызывается при каждом сохранении. */
export function stamp(p) {
  const was = seen.get(p), now = picture(p), t = Date.now(); seen.set(p, now); if (!was) return;
  const mark = (list, a, b, kind) => { for (const x of list) if (a.get(x.id) !== b.get(x.id)) x.m = t; for (const id of a.keys()) if (!b.has(id)) (p.gone ??= {})[kind + id] = t; };
  mark(p.segs, was.segs, now.segs, 's'); mark(p.characters, was.ch, now.ch, 'c'); mark(p.sfx, was.sfx, now.sfx, 'x'); if (was.top !== now.top) p.gm = t;
}
/** Самая свежая правка: по ней видно, есть ли что отправить */
export function freshest(p) { let m = p.gm || 1; for (const l of [p.segs, p.characters, p.sfx]) for (const x of l) if (x.m > m) m = x.m; for (const t of Object.values(p.gone || {})) if (t > m) m = t; return m; }

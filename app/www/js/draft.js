// Распределение ролей. Чистые функции: одинаково работают на обоих телефонах.
export const other = w => w === 'host' ? 'guest' : 'host';

/** free — без очереди: при обмене файлами каждый отмечает своих, когда ему удобно */
export const newDraft = (free = false) => ({ turn: 'host', roles: {}, pass: {}, started: false, free, rev: 1 });
export const freeRoles = (d, all) => all.filter(id => !d.roles[id]);
export const canStart = d => { const r = Object.values(d.roles); return r.includes('host') && r.includes('guest'); };

function next(d, who, all) {
  const o = other(who);
  if (d.free) return;
  d.turn = !freeRoles(d, all).length ? null : !d.pass[o] ? o : !d.pass[who] ? who : null;
}
/** Закрепить одного или нескольких. Возвращает false, если сейчас нельзя. */
export function pick(d, who, ids, all) {
  const ok = [...new Set(ids)].filter(id => all.includes(id) && !d.roles[id]);
  if (!ok.length || (!d.free && d.turn !== who)) return false;
  for (const id of ok) d.roles[id] = who;
  d.rev++; next(d, who, all); return true;
}
/** «Мне хватит»: дальше выбирает только второй */
export function pass(d, who, all) {
  if (d.free || d.turn !== who) return false;
  d.pass[who] = true; d.rev++; next(d, who, all); return true;
}
/** Чья реплика: 'host', 'guest' или null — остаётся оригинал */
export const ownerOf = (d, s) => d?.roles[s.ch] || null;

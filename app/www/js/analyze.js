// Связь с сервером на ПК. Задача живёт на сервере: приложение можно закрыть и вернуться.
import * as P from './platform.js';
import { dir, setLines, saveProject } from './model.js';
import { peaksFrom } from './media.js';

export function normalizeUrl(s) {
  s = s.trim().replace(/\/+$/, '');
  if (!s) return '';
  if (!/^https?:\/\//.test(s)) s = 'http://' + s;
  if (!/:\d+$/.test(s.replace(/^https?:\/\//, '')) && s.startsWith('http://')) s += ':8765';
  return s;
}
export const ping = (server, token) => P.http('GET', `${server}/api/ping`, { token });

export async function start(p, { server, token }, title, onState) {
  onState({ stage: 'Соединяюсь с ПК', progress: null });
  await ping(server, token);
  const { id } = await P.http('POST', `${server}/api/jobs`, { token, json: { title } });
  await P.upload(p.video, `${server}/api/jobs/${id}/media`, token, x => onState({ stage: 'Передаю видео на ПК', progress: x }));
  await P.http('POST', `${server}/api/jobs/${id}/start`, { token });
  p.job = { id, server };
  await saveProject(p);
}

/** Ждать готовности. alive() === false прекращает опрос (вышли из проекта). */
export async function follow(p, token, onState, alive) {
  const base = `${p.job.server}/api/jobs/${p.job.id}`;
  let fails = 0;
  while (alive()) {
    let s;
    try { s = await P.http('GET', base, { token }); fails = 0; } catch (e) {
      if (e.status === 404) { p.job = null; await saveProject(p); throw new Error('На ПК такой задачи больше нет. Запустите разбор заново.'); }
      if (e.status) throw e;
      if (++fails > 3) onState({ stage: 'ПК не отвечает, пробую снова', progress: null });
    }
    if (s) {
      onState(s);
      if (s.status === 'error') { p.job = null; await saveProject(p); throw new Error(s.error); }
      if (s.status === 'done') return finish(p, base, token, onState, alive);
    }
    await new Promise(r => setTimeout(r, 2000));
  }
  return false;
}

async function finish(p, base, token, onState, alive) {
  const r = await P.http('GET', `${base}/result`, { token }), d = dir(p.id);
  if (r.stems) {
    for (const [k, n] of [['bg', 'фон'], ['vocals', 'речь']]) {
      await P.download(`${base}/stems/${k}.m4a`, `${d}/${k}.m4a`, token, x => onState({ stage: `Забираю дорожку: ${n}`, progress: x }));
      onState({ stage: 'Считаю волны', progress: null });
      await peaksFrom(`${d}/${k}.m4a`, `${d}/peaks-${k}.bin`, p.duration);
    }
    p.stems = true;
  }
  if (!alive()) return false;
  setLines(p, r.lines);
  p.job = null; p.notes = r.notes || [];
  await saveProject(p);
  return true;
}

// Копия проекта в одном файле .dublab: реплики, герои, записи, эффекты, роли.
// По желанию вместе с фильмом и разделённым звуком — тогда её можно открыть на любом устройстве.
import * as P from './platform.js';
import * as M from './model.js';
import { uid } from './util.js';
import { writeZip, listZip, unzip } from './zip.js';

const HEAVY = /\/(video\.mp4|source|scene[-.][^/]*|bg\.m4a|vocals\.m4a)$/, SKIP = /\/(parts|mix|send|share)\/|\.(tmp|new|part|lock|pcm)$|\/(project(\.bak)?|recording)\.json$|\/hear-/;
const enc = new TextEncoder();

export async function sizes(p) {
  const list = (await P.list(M.dir(p.id))).filter(f => !SKIP.test(f.path) && (!/\/source$/.test(f.path) || p.video === f.path)); let light = 0, full = 0;
  for (const f of list) { full += f.size; if (!HEAVY.test(f.path)) light += f.size; }
  return { list, light, full };
}
export async function backup(p, withFilm, onProgress) {
  const { list, light, full } = await sizes(p), free = await P.freeSpace(), need = withFilm ? full : light;
  if (free != null && free < need * 1.05 + 5e7) throw new Error(`Мало места: для копии нужно ${Math.ceil(need / 1e8) / 10} ГБ, свободно ${Math.floor(free / 1e8) / 10} ГБ.`);
  const root = M.dir(p.id) + '/', name = `${p.name.replace(/[^\p{L}\p{N} ._-]+/gu, ' ').trim().slice(0, 60) || 'DubLab'} - копия.dublab`, out = `share/${name}`;
  const files = [{ name: 'backup.json', data: enc.encode(JSON.stringify({ format: 'dublab-backup', v: 1, id: p.id, film: withFilm, saved: Date.now(), project: p })) }];
  for (const f of list) if (withFilm || !HEAVY.test(f.path)) files.push({ name: f.path.slice(root.length), path: f.path });
  await P.remove('share').catch(() => {}); await writeZip(out, files, onProgress);
  return { path: out, name, size: await P.size(out) };
}

/** Что внутри: { zip, head } */
export async function readBackup(path) {
  const zip = await listZip(path), h = zip.get('backup.json'); if (!h) return null;
  const head = JSON.parse(new TextDecoder().decode(await unzip(path, h)));
  if (head.format !== 'dublab-backup') return null;
  if (head.v > 1) throw new Error('Копия сделана в более новой версии DubLab. Обновите приложение.');
  return { zip, head, here: (await M.loadIndex()).some(x => x.id === head.id) };
}
/**
 * Развернуть копию. replace — на место проекта с тем же номером, иначе рядом, как новый.
 * Сначала распаковывается всё, и только потом меняется файл проекта: сбой посреди не портит прежний.
 */
export async function restore(path, { zip, head }, replace, onProgress) {
  const id = replace ? head.id : uid(), from = `projects/${head.id}/`, to = M.dir(id) + '/', p = JSON.parse(JSON.stringify(head.project).replaceAll(from, to)); p.id = id;
  const list = [...zip].filter(([n]) => n !== 'backup.json' && !n.includes('..') && !n.startsWith('/')), all = list.reduce((a, [, f]) => a + f.size, 0) || 1; let done = 0;
  const old = replace ? await M.loadProject(id).catch(() => null) : null;
  try {
    for (const [n, f] of list) { await unzip(path, f, to + n + '.new', x => onProgress((done + f.size * x) / all)); done += f.size; }
    for (const [n] of list) await P.move(to + n + '.new', to + n);
  } catch (e) { if (!replace) await P.remove(M.dir(id)).catch(() => {}); throw e; }
  if (!head.film) {
    if (old) Object.assign(p, { video: old.video, stems: old.stems }); // фильм уже на этом устройстве
    else { p.video = null; p.stems = false; }
  }
  if (!replace) { p.name += ' (копия)'; if (p.room) { p.room = null; for (const s of p.segs) s.dub = s.dub || !!s.take; } }
  await M.saveProject(p); return p;
}

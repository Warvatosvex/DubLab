// Дубли на диске. Правило одно: прежняя запись удаляется последней, когда новая уже
// записана, перечитана и упомянута в сохранённом проекте.
import * as P from './platform.js';
import { dir } from './model.js';
import { encodeWav, uid } from './util.js';
import { computePeaks, RATE } from './peaks.js';
import { RecError } from './recorder.js';

const NEED = 40e6; // меньше этого места на диске запись не начинаем
const b64 = u8 => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
const noteFile = p => `${dir(p.id)}/recording.json`, rawFile = (p, id) => `${dir(p.id)}/takes/${id}.pcm`;
const full = e => new RecError('disk', /ENOSPC|No space|Quota|мест/i.test(e?.name + ' ' + e?.message) ? 'На устройстве закончилось место. Освободите его и повторите.' : `Запись не сохранилась на диск: ${e?.message || e}`);

export async function checkSpace() {
  const free = await P.freeSpace().catch(() => null);
  if (free != null && free < NEED) throw new RecError('disk', `Мало места: свободно ${Math.round(free / 1e6)} МБ. Освободите хотя бы 100 МБ и повторите.`);
}

/** Черновик записи: звук уходит на диск, пока вы говорите */
export class Draft {
  constructor(p, seg, rate, offset) {
    this.p = p; this.id = uid(); this.error = null; this.bytes = 0;
    this.chain = P.write(noteFile(p), JSON.stringify({ seg: seg.id, id: this.id, rate, offset, at: Date.now() })).then(() => P.append(rawFile(p, this.id), new Uint8Array(0), true)).catch(e => { this.error = full(e); });
  }
  add(pcm) {
    const u = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength); this.bytes += u.length;
    this.chain = this.chain.then(() => this.error || P.append(rawFile(this.p, this.id), u)).catch(e => { this.error ??= full(e); });
  }
  /** Черновик больше не нужен: запись сохранена или отменена */
  async drop() { await this.chain; await dropDraft(this.p, this.id); }
}
async function dropDraft(p, id) { await P.remove(noteFile(p)).catch(() => {}); await P.remove(rawFile(p, id)).catch(() => {}); }

/** Черновик, оставшийся после сбоя: { note, seconds } или null */
export async function lostDraft(p) {
  const b = await P.read(noteFile(p)).catch(() => null); if (!b) return null;
  try {
    const note = JSON.parse(new TextDecoder().decode(b)), n = await P.size(rawFile(p, note.id)), seg = p.segs.find(s => s.id === note.seg);
    if (seg && n / 2 / note.rate > 0.3) return { note, seg, seconds: n / 2 / note.rate, drop: () => dropDraft(p, note.id) };
    await dropDraft(p, note.id);
  } catch { await P.remove(noteFile(p)).catch(() => {}); }
  return null;
}
export async function rescue(p, d) {
  const b = await P.readPart(rawFile(p, d.note.id), 0, 1 << 26), x = new Int16Array(b.buffer, 0, b.length >> 1), pcm = Float32Array.from(x, v => v / 32767);
  return saveTake(p, pcm, d.note.rate, d.note.offset);
}

/** Отсчёты → WAV на диске. Возвращает дубль, только если файл прочитался обратно без потерь. */
export async function saveTake(p, pcm, rate, offset) {
  const path = `${dir(p.id)}/takes/${uid()}.wav`, wav = encodeWav([pcm], rate);
  try {
    await P.write(path, wav);
    const size = await P.size(path), n = Math.min(4096, wav.length), tail = size === wav.length ? await P.readPart(path, size - n, n) : null;
    if (!tail || tail.some((v, i) => v !== wav[wav.length - n + i])) throw new Error('файл записался не полностью');
  } catch (e) { await P.remove(path).catch(() => {}); throw full(e); }
  return { path, dur: pcm.length / rate, offset, gain: 1, peaks: b64(computePeaks(pcm, rate).subarray(0, RATE * 120)) };
}

/** Где в дубле начинается и кончается звук, сек. null — обрезать нечего. */
export function silence(take) {
  const pk = Uint8Array.from(atob(take.peaks), c => c.charCodeAt(0)); let max = 0; for (const v of pk) if (v > max) max = v;
  if (max < 6) return null;
  const gate = Math.max(3, max * 0.07); let a = 0, b = pk.length;
  while (a < b && pk[a] < gate) a++; while (b > a && pk[b - 1] < gate) b--;
  const from = Math.max(0, a / RATE - 0.08), to = Math.min(take.dur, b / RATE + 0.15);
  return from > 0.12 || take.dur - to > 0.2 ? { from, to, cut: from + take.dur - to } : null;
}
/** Дубль без тишины по краям: новый файл, момент начала речи в фильме не меняется */
export async function trimmed(p, take) {
  const q = silence(take); if (!q || !/\.wav$/.test(take.path)) return null;
  const b = new Uint8Array(await P.read(take.path)), v = new DataView(b.buffer), ch = v.getUint16(22, true), rate = v.getUint32(24, true), x = new Int16Array(b.buffer, 44, (b.length - 44) >> 1);
  const i0 = Math.round(q.from * rate), i1 = Math.min(x.length / ch, Math.round(q.to * rate)), pcm = new Float32Array(i1 - i0);
  for (let i = 0; i < pcm.length; i++) pcm[i] = x[(i0 + i) * ch] / 32767;
  return { ...await saveTake(p, pcm, rate, take.offset + i0 / rate), gain: take.gain };
}

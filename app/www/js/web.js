// Только для браузерной версии: волна и экспорт без FFmpeg, на WebCodecs (библиотека mediabunny).
// Фильм читается кусками прямо из файла, в память целиком не попадает.
import { Input, Output, ALL_FORMATS, BlobSource, Mp4OutputFormat, StreamTarget, BufferTarget, AudioBufferSink, AudioBufferSource, EncodedPacketSink, EncodedVideoPacketSource, canEncodeAudio } from 'mediabunny';
import { registerAacEncoder } from '@mediabunny/aac-encoder';
import * as P from './platform.js';
import { dir, clips, muteIntervals, bgGain } from './model.js';
import { RATE as PEAKS } from './peaks.js';

const RATE = 48000, STEP = 20;
const open = async path => new Input({ source: new BlobSource(await P.blobOf(path)), formats: ALL_FORMATS });

export async function peaks(src, out, duration, onProgress) {
  const track = await (await open(src)).getPrimaryAudioTrack().catch(() => null); if (!track || !(await track.canDecode())) return false;
  const pk = new Uint8Array(Math.ceil(duration * PEAKS)); let n = 0;
  for await (const { buffer, timestamp } of new AudioBufferSink(track).buffers()) {
    const c = Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i)), k = PEAKS / buffer.sampleRate, t = timestamp * PEAKS;
    for (let i = 0; i < buffer.length; i += 2) { let v = 0; for (const x of c) v += x[i]; v = Math.min(255, Math.abs(v) / c.length * 255); const j = Math.floor(t + i * k); if (v > pk[j]) pk[j] = v; }
    if (++n % 400 === 0) onProgress(timestamp / duration);
  }
  await P.write(out, pk); return true;
}

/** WAV → AAC в MP4: в облаке запись занимает вчетверо меньше */
export async function toAac(wav) {
  if (!(await canEncodeAudio('aac'))) registerAacEncoder();
  const b = await new OfflineAudioContext(1, 1, RATE).decodeAudioData(wav), out = new Output({ format: new Mp4OutputFormat(), target: new BufferTarget() }), src = new AudioBufferSource({ codec: 'aac', bitrate: 160000 });
  out.addAudioTrack(src); await out.start(); await src.add(b); await out.finalize(); return new Uint8Array(out.target.buffer);
}

/** Куда сохранить: сразу в выбранный файл, а где браузер не умеет — через память. null — человек передумал. */
export async function target(name) {
  if (window.showSaveFilePicker) try {
    const f = await window.showSaveFilePicker({ suggestedName: name, types: [{ description: 'Видео', accept: { 'video/mp4': ['.mp4'] } }] });
    return { name: f.name, make: async () => new StreamTarget(await f.createWritable(), { chunked: true }), done: () => {} };
  } catch (e) { if (e.name === 'AbortError') return null; }
  return { name, make: async () => new BufferTarget(), done: t => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([t.buffer], { type: 'video/mp4' })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 120000); } };
}

/** Кусок дорожки [a, b) одним буфером с запасом по краям: стыки мелких буферов щёлкали бы */
async function slice(sink, a, b) {
  const list = []; for await (const x of sink.buffers(Math.max(0, a - 0.1), b + 0.1)) list.push(x);
  if (!list.length) return null;
  const r = list[0].buffer.sampleRate, ch = Math.min(2, list[0].buffer.numberOfChannels), t0 = list[0].timestamp, end = list.at(-1), len = Math.round((end.timestamp - t0) * r) + end.buffer.length, out = new AudioBuffer({ length: len, numberOfChannels: ch, sampleRate: r });
  for (const x of list) for (let c = 0; c < ch; c++) out.copyToChannel(x.buffer.getChannelData(c), c, Math.max(0, Math.round((x.timestamp - t0) * r)));
  return { buffer: out, t0 };
}

export async function exportMp4(p, to, onProgress, signal) {
  if (!(await canEncodeAudio('aac'))) registerAacEncoder();
  const film = await open(p.video), video = await film.getPrimaryVideoTrack(); if (!video) throw new Error('В файле нет видео.');
  const sinkOf = async path => { const t = await (await open(path)).getPrimaryAudioTrack(); return t && await t.canDecode() ? new AudioBufferSink(t) : null; };
  const d = dir(p.id), src = p.stems ? [[await sinkOf(`${d}/bg.m4a`), 'bg'], [await sinkOf(`${d}/vocals.m4a`), 'voice']] : p.hasAudio ? [[await sinkOf(p.video), 'orig']] : [];
  const tgt = await to.make(), out = new Output({ format: new Mp4OutputFormat({ fastStart: false }), target: tgt });
  const vs = new EncodedVideoPacketSource(video.codec), as = new AudioBufferSource({ codec: 'aac', bitrate: 192000 });
  out.addVideoTrack(vs, { rotation: video.rotation }); out.addAudioTrack(as); await out.start();
  const all = clips(p).sort((a, b) => a.start - b.start), mutes = muteIntervals(p), packets = new EncodedPacketSink(video), conf = await video.getDecoderConfig();
  const ctx = new OfflineAudioContext(2, 1, RATE), cache = new Map();
  const load = async path => { if (!cache.has(path)) cache.set(path, await ctx.decodeAudioData(await P.read(path))); return cache.get(path); };
  try {
    let pk = await packets.getFirstPacket(), first = true;
    for (let a = 0; a < p.duration; a += STEP) {
      signal.throwIfAborted();
      const b = Math.min(p.duration, a + STEP), mix = new OfflineAudioContext(2, Math.round((b - a) * RATE), RATE);
      const play = (buffer, at, gain) => { const s = mix.createBufferSource(); s.buffer = buffer; s.connect(gain).connect(mix.destination); const skip = Math.max(0, a - at); if (skip < buffer.duration) s.start(Math.max(0, at - a), skip); };
      for (const [sink, kind] of src) {
        const x = sink && await slice(sink, a, b); if (!x) continue;
        const g = mix.createGain(), low = kind === 'voice' ? 0 : p.mix.duck; g.gain.value = kind === 'bg' ? bgGain(p) : 1;
        const in1 = kind === 'bg' ? bgGain(p) * (p.mix.under ?? 1) : low, out1 = g.gain.value;
        for (const [m, n] of mutes) if (n > a && m < b) { g.gain.setValueAtTime(in1, Math.max(0, m - a)); g.gain.setValueAtTime(out1, Math.max(0, n - a)); }
        play(x.buffer, x.t0, g);
      }
      const mine = all.filter(c => c.start < b && c.start + c.dur > a);
      for (const c of mine) { const g = mix.createGain(); g.gain.value = c.gain; play(await load(c.path), c.start, g); }
      for (const k of cache.keys()) if (!mine.some(c => c.path === k)) cache.delete(k);
      const done = await mix.startRendering();
      for (let c = 0; c < 2; c++) { const x = done.getChannelData(c); for (let i = 0; i < x.length; i++) { const v = Math.abs(x[i]); if (v > 0.9) x[i] = Math.sign(x[i]) * (0.9 + 0.09 * Math.tanh((v - 0.9) / 0.09)); } }
      // Картинку кладём рядом со звуком того же отрезка: так плееру не приходится прыгать по файлу.
      while (pk && pk.timestamp < b) { await vs.add(pk, first ? { decoderConfig: conf } : undefined); first = false; pk = await packets.getNextPacket(pk); }
      await as.add(done); onProgress(b / p.duration);
    }
    await out.finalize(); to.done(tgt);
  } catch (e) { await out.cancel().catch(() => {}); throw e; }
}

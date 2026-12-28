// План экспорта: список команд FFmpeg. Чистая функция, тест — tests/mixdown.test.mjs.
import { muteIntervals, clips, bgGain } from './model.js';

const n = x => (+x).toFixed(3).replace(/\.?0+$/, '');
const BATCH = 24; // столько файлов открываем одновременно

/**
 * io: { video, bg, vocals, tmp(i), out, clip(path) } — готовые абсолютные пути.
 * hasAudio: есть ли звук в исходном видео.
 */
export function buildMixdown(p, io, hasAudio = true) {
  const steps = [], tmp = [], D = n(p.duration);
  const all = clips(p).filter(c => c.start < p.duration && c.start + c.dur > 0).sort((a, b) => a.start - b.start);

  // 1. Дубли и эффекты по пачкам собираем в FLAC: тишина между репликами почти не весит.
  for (let i = 0; i < all.length; i += BATCH) {
    const part = all.slice(i, i + BATCH), out = io.tmp(tmp.length);
    const f = part.map((c, k) => {
      const cut = c.start < 0 ? `atrim=start=${n(-c.start)},asetpts=PTS-STARTPTS,` : '';
      return `[${k}:a]${cut}aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${n(c.gain)},adelay=${Math.round(Math.max(0, c.start) * 1000)}:all=1[c${k}]`;
    });
    f.push(`${part.map((_, k) => `[c${k}]`).join('')}amix=inputs=${part.length}:normalize=0:dropout_transition=0,alimiter=limit=0.98:level=0[o]`);
    steps.push({
      label: 'Собираю озвучку', weight: 1, duration: Math.min(p.duration, Math.max(...part.map(c => c.start + c.dur))),
      args: [...part.flatMap(c => ['-i', io.clip(c.path)]), '-filter_complex', f.join(';'), '-map', '[o]', '-t', D, '-c:a', 'flac', '-sample_fmt', 's16', out],
    });
    tmp.push(out);
  }

  // 2. Оригинал: по дорожкам, если они разделены, иначе приглушаем весь звук под репликой.
  const mute = muteIntervals(p);
  const gate = (inside, outside) => mute.length
    ? `asetnsamples=n=256:p=0,volume=eval=frame:volume='if(${mute.map(([a, b]) => `between(t,${n(a)},${n(b)})`).join('+')},${n(inside)},${n(outside)})'`
    : `volume=${n(outside)}`;
  const st = 'aresample=48000:async=1:first_pts=0,aformat=sample_fmts=fltp:channel_layouts=stereo';
  const inputs = ['-i', io.video], f = [], mix = [];
  if (p.stems) {
    inputs.push('-i', io.bg, '-i', io.vocals);
    f.push(`[1:a]${st},volume=${n(bgGain(p))}[bg]`, `[2:a]${st},${gate(0, 1)}[vo]`);
    mix.push('[bg]', '[vo]');
  } else if (hasAudio) {
    f.push(`[0:a:0]${st},${gate(p.mix.duck, 1)}[orig]`);
    mix.push('[orig]');
  }
  const base = inputs.length / 2;
  tmp.forEach((t, i) => { inputs.push('-i', t); mix.push(`[${base + i}:a]`); });
  if (!mix.length) { f.push(`anullsrc=r=48000:cl=stereo[z]`); mix.push('[z]'); }
  f.push(`${mix.join('')}amix=inputs=${mix.length}:normalize=0:dropout_transition=0:duration=longest,alimiter=limit=0.97:level=0,apad[a]`);

  steps.push({
    label: 'Склеиваю видео и звук', weight: 4, duration: p.duration,
    args: [...inputs, '-filter_complex', f.join(';'), '-map', '0:v:0', '-map', '[a]',
      '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-t', D, '-movflags', '+faststart', io.out],
  });
  return { steps, tmp };
}

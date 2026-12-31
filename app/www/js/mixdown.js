// План экспорта: список команд FFmpeg. Чистая функция.
// Звук сводится окнами по две минуты: в каждом открыты только файлы этого окна и проверяются
// только его реплики. Память и время на окно не зависят от длины фильма.
import { muteIntervals, clips, bgGain } from './model.js';

const n = x => (+x).toFixed(3).replace(/\.?0+$/, '') || '0';
const WINDOW = 120, RATE = 48000;
const MAX = 40;    // столько дублей и эффектов открываем одной командой
const PRE = 0.25;  // запас перед окном: первый кадр AAC после перемотки звучит неполно

/**
 * io: { video, bg, vocals, tmp(имя), clip(путь), out } — готовые абсолютные пути.
 * Возвращает { steps, list }: list — текст файла для склейки окон, его надо записать в tmp('list.txt').
 */
export function buildMixdown(p, io, hasAudio = true) {
  const steps = [], list = [], count = Math.max(1, Math.ceil(p.duration / WINDOW));
  const all = clips(p).filter(c => c.start < p.duration && c.start + c.dur > 0).sort((a, b) => a.start - b.start);
  const mutes = muteIntervals(p), st = 'aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo';

  for (let w = 0; w < count; w++) {
    const a = w * WINDOW, b = Math.min(p.duration, a + WINDOW), len = b - a, samples = Math.round(len * RATE);
    const mine = all.filter(c => c.start < b && c.start + c.dur > a), extra = [];
    const fit = `apad=whole_len=${samples},atrim=end_sample=${samples},asetpts=N/SR/TB`;
    const clip = (c, k, out) => {
      const from = Math.max(0, a - c.start), at = Math.max(0, c.start - a);
      return `[${k}:a]${from ? `atrim=start=${n(from)},asetpts=PTS-STARTPTS,` : ''}aresample=48000,${st},volume=${n(c.gain)},adelay=${Math.round(at * 1000)}:all=1[${out}]`;
    };
    // Очень плотное окно (много эффектов сразу) сводим в несколько приёмов.
    while (mine.length > MAX) {
      const part = mine.splice(0, MAX), out = io.tmp(`w${w}-${extra.length}.flac`);
      const f = part.map((c, k) => clip(c, k, 'c' + k));
      f.push(`${part.map((_, k) => `[c${k}]`).join('')}amix=inputs=${part.length}:normalize=0:dropout_transition=0:duration=longest,volume=0.5,${fit}[o]`);
      steps.push({ weight: len * 0.4, duration: len, args: [...part.flatMap(c => ['-i', io.clip(c.path)]), '-filter_complex', f.join(';'), '-map', '[o]', '-c:a', 'flac', '-sample_fmt', 's16', out] });
      extra.push(out);
    }

    // Оригинал: по дорожкам, если они разделены, иначе приглушаем весь звук под репликой.
    const mute = mutes.filter(m => m[1] > a && m[0] < b).map(([x, y]) => [Math.max(-1, x - a), y - a]);
    const gate = (inside, outside) => mute.length
      ? `asetnsamples=n=256:p=0,volume=eval=frame:volume='if(${mute.map(([x, y]) => `between(t,${n(x)},${n(y)})`).join('+')},${n(inside)},${n(outside)})'`
      : `volume=${n(outside)}`;
    const pre = Math.min(PRE, a), seek = file => ['-ss', n(a - pre), '-t', n(len + pre + 0.1), '-i', file];
    const source = `aresample=48000:async=1:first_pts=0,${st}${pre ? `,atrim=start=${n(pre)},asetpts=PTS-STARTPTS` : ''}`;
    const inputs = [], f = [], mix = []; let k = 0;
    if (p.stems) {
      inputs.push(...seek(io.bg), ...seek(io.vocals));
      f.push(`[0:a]${source},${gate(bgGain(p) * (p.mix.under ?? 1), bgGain(p))}[bg]`, `[1:a]${source},${gate(0, 1)}[vo]`); mix.push('[bg]', '[vo]'); k = 2;
    } else if (hasAudio) {
      inputs.push(...seek(io.video)); f.push(`[0:a:0]${source},${gate(p.mix.duck, 1)}[orig]`); mix.push('[orig]'); k = 1;
    }
    for (const x of extra) { inputs.push('-i', x); f.push(`[${k}:a]${st},volume=2[x${k}]`); mix.push(`[x${k++}]`); }
    for (const c of mine) { inputs.push('-i', io.clip(c.path)); f.push(clip(c, k, 'c' + k)); mix.push(`[c${k++}]`); }
    if (!mix.length) { f.push('anullsrc=r=48000:cl=stereo[z]'); mix.push('[z]'); }
    // Половинная громкость — запас от перегруза; ограничитель один на весь фильм, в конце.
    f.push(`${mix.join('')}amix=inputs=${mix.length}:normalize=0:dropout_transition=0:duration=longest,volume=0.5,${fit}[o]`);
    const out = io.tmp(`w${w}.flac`);
    steps.push({ weight: len, duration: len, args: [...inputs, '-filter_complex', f.join(';'), '-map', '[o]', '-c:a', 'flac', '-compression_level', '2', '-sample_fmt', 's16', out] });
    list.push(`file '${out.replace(/'/g, "'\\''")}'`);
  }

  // Картинка копируется как есть, звук кодируется в AAC: по одному куску за раз, память не растёт.
  steps.push({
    weight: p.duration * 1.5, duration: p.duration,
    args: ['-i', io.video, '-f', 'concat', '-safe', '0', '-i', io.tmp('list.txt'), '-filter_complex', '[1:a]volume=2,alimiter=limit=0.97:level=0:latency=1[a]',
      '-map', '0:v:0', '-map', '[a]', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-t', n(p.duration), '-max_interleave_delta', '0', '-f', 'mp4', io.out],
  });
  return { steps, list: list.join('\n') + '\n' };
}

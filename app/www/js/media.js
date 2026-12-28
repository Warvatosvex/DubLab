// Импорт видео и расчёт волн.
import * as P from './platform.js';
import { computePeaks } from './peaks.js';
import { dir } from './model.js';

const COPY = ['h264', 'hevc', 'av1', 'vp9', 'mpeg4'];

/** Видео из src → projects/<id>/video.mp4 + peaks-mix.bin. Возвращает {duration, hasAudio}. */
export async function importVideo(id, src, onStage) {
  const d = dir(id);
  if (!P.isNative) {
    onStage('Считаю волну', null);
    const v = document.createElement('video'); v.preload = 'metadata'; v.src = await P.url(src);
    await new Promise((ok, no) => { v.onloadedmetadata = ok; v.onerror = () => no(new Error('Браузер не открывает этот формат. В приложении на телефоне он будет преобразован.')); });
    const hasAudio = await peaksFrom(src, `${d}/peaks-mix.bin`);
    return { duration: v.duration, hasAudio, video: src };
  }
  onStage('Проверяю видео', null);
  const info = await P.probe(src);
  const vs = info.streams.find(s => s.codec_type === 'video' && !s.disposition?.attached_pic);
  const as = info.streams.find(s => s.codec_type === 'audio');
  const duration = +info.format.duration;
  if (!vs || !(duration > 0)) throw new Error('В файле не нашлось видео.');
  if (!COPY.includes(vs.codec_name)) throw new Error(`Видео в формате ${vs.codec_name.toUpperCase()} телефон не покажет. Перекодируйте его в H.264 и попробуйте снова.`);
  // MKV и MOV перекладываем в MP4 без пережатия картинки, звук приводим к AAC стерео.
  const video = `${d}/video.mp4`;
  await P.ffmpeg(['-i', P.abs(src), '-map', '0:v:0', ...(as ? ['-map', `0:${as.index}`] : []), '-c:v', 'copy', ...(vs.codec_name === 'hevc' ? ['-tag:v', 'hvc1'] : []),
    ...(as ? (as.codec_name === 'aac' && as.channels <= 2 ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '192k', '-ac', '2']) : []),
    '-sn', '-dn', '-map_chapters', '-1', '-movflags', '+faststart', P.abs(video)], duration, p => onStage('Перекладываю в MP4', p));
  await P.remove(src);
  if (as) await peaksFrom(video, `${d}/peaks-mix.bin`, duration, p => onStage('Считаю волну', p));
  return { duration, hasAudio: !!as, video };
}

/** Файл со звуком → огибающая на диск */
export async function peaksFrom(path, out, duration = 0, onProgress) {
  let pcm;
  if (P.isNative) {
    const raw = out + '.pcm';
    await P.ffmpeg(['-i', P.abs(path), '-vn', '-ac', '1', '-ar', '8000', '-f', 's16le', P.abs(raw)], duration, onProgress);
    const b = await P.read(raw); pcm = new Int16Array(b, 0, b.byteLength >> 1);
    await P.remove(raw);
  } else {
    try {
      const a = await new OfflineAudioContext(1, 1, 8000).decodeAudioData(await P.read(path));
      pcm = a.getChannelData(0);
    } catch { return false; }
  }
  await P.write(out, computePeaks(pcm, 8000));
  return true;
}

/** Кадр для списка проектов: отдельный невидимый плеер, чтобы не трогать основной */
export async function thumbOf(src, id, t) {
  const video = document.createElement('video'); video.muted = true; video.preload = 'auto'; video.src = src;
  try {
    await new Promise((ok, no) => { video.onseeked = ok; video.onerror = no; video.onloadedmetadata = () => { video.currentTime = t; }; setTimeout(no, 15000); });
    const c = document.createElement('canvas'); c.width = 288; c.height = 162;
    const s = Math.max(c.width / video.videoWidth, c.height / video.videoHeight), w = video.videoWidth * s, hh = video.videoHeight * s;
    c.getContext('2d').drawImage(video, (c.width - w) / 2, (c.height - hh) / 2, w, hh);
    const b = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.8));
    await P.write(`${dir(id)}/thumb.jpg`, new Uint8Array(await b.arrayBuffer()));
  } catch { /* без картинки тоже можно */ } finally { video.removeAttribute('src'); video.load(); }
}

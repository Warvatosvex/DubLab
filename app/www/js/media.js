// Импорт видео и расчёт волн.
import * as P from './platform.js';
import { dir, MAX_MINUTES } from './model.js';

const COPY = ['h264', 'hevc', 'av1', 'vp9', 'mpeg4'];

function tooLong(sec) { if (sec > (MAX_MINUTES + 5) * 60) throw new Error(`Фильм идёт ${Math.round(sec / 60)} минут. Приложение берёт видео до ${MAX_MINUTES / 60} часов: разделите файл на части.`); }

/** Видео из src → projects/<id>/video.mp4 + peaks-mix.bin. Возвращает {duration, hasAudio}. */
export async function importVideo(id, src, onStage) {
  const d = dir(id);
  if (!P.isNative) {
    onStage('Считаю волну', 0);
    const v = document.createElement('video'); v.preload = 'metadata'; v.src = await P.url(src);
    await new Promise((ok, no) => { v.onloadedmetadata = ok; v.onerror = () => no(new Error('Браузер не показывает этот формат. Откройте MP4 (H.264) или возьмите версию для Windows или Android: они преобразуют файл сами.')); });
    const duration = v.duration; v.removeAttribute('src'); v.load(); tooLong(duration);
    return { duration, hasAudio: await (await import('./web.js')).peaks(src, `${d}/peaks-mix.bin`, duration, p => onStage('Считаю волну', p)), video: src };
  }
  onStage('Проверяю видео', null);
  const info = await P.probe(src);
  const vs = info.streams.find(s => s.codec_type === 'video' && !s.disposition?.attached_pic);
  const as = info.streams.find(s => s.codec_type === 'audio');
  const duration = +info.format.duration;
  if (!vs || !(duration > 0)) throw new Error('В файле не нашлось видео.');
  if (!COPY.includes(vs.codec_name)) throw new Error(`Видео в формате ${vs.codec_name.toUpperCase()} телефон не покажет. Перекодируйте его в H.264 и попробуйте снова.`);
  tooLong(duration);
  const video = `${d}/video.mp4`, plain = /mp4/.test(info.format.format_name) && info.streams.length === (as ? 2 : 1) && info.streams.every(s => Math.abs(+s.start_time || 0) < 0.05);
  // Обычный MP4 уже годится: не тратим минуты и гигабайты на вторую копию.
  if (plain && (!as || (as.codec_name === 'aac' && as.channels <= 2)) && (vs.codec_name !== 'hevc' || vs.codec_tag_string === 'hvc1')) {
    await P.move(src, video);
    if (as) await peaksFrom(video, `${d}/peaks-mix.bin`, duration, p => onStage('Считаю волну', p));
    return { duration, hasAudio: !!as, video };
  }
  const need = +info.format.size * 1.03 + 2e8, free = await P.freeSpace();
  if (free < need) throw new Error(`Мало места: этот файл нужно переложить в MP4, для этого понадобится ещё ${Math.ceil(need / 1e9 * 10) / 10} ГБ, свободно ${Math.floor(free / 1e9 * 10) / 10} ГБ.`);
  // MKV и MOV перекладываем в MP4 без пережатия картинки, звук приводим к AAC стерео.
  await P.ffmpeg(['-i', P.abs(src), '-map', '0:v:0', ...(as ? ['-map', `0:${as.index}`] : []), '-c:v', 'copy', ...(vs.codec_name === 'hevc' ? ['-tag:v', 'hvc1'] : []),
    ...(as ? (as.codec_name === 'aac' && as.channels <= 2 ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '192k', '-ac', '2']) : []),
    '-sn', '-dn', '-map_chapters', '-1', '-movflags', '+faststart', P.abs(video)], duration, p => onStage('Перекладываю в MP4', p));
  await P.remove(src);
  if (as) await peaksFrom(video, `${d}/peaks-mix.bin`, duration, p => onStage('Считаю волну', p));
  return { duration, hasAudio: !!as, video };
}

/** Файл со звуком → огибающая на диск */
export async function peaksFrom(path, out, duration = 0, onProgress) {
  const raw = out + '.pcm';
  await P.ffmpeg(['-i', P.abs(path), '-vn', '-ac', '1', '-af', 'aresample=8000:async=1:first_pts=0', '-f', 's16le', P.abs(raw)], duration, onProgress);
  await P.peaksOf(raw, out, 8000);
}

/** Кадр для списка проектов: отдельный невидимый плеер, чтобы не трогать основной */
export async function thumbOf(src, id, t) {
  const video = document.createElement('video'); video.muted = true; video.preload = 'auto'; if (src.startsWith('http://127')) video.crossOrigin = 'anonymous'; video.src = src;
  try {
    await new Promise((ok, no) => { video.onseeked = ok; video.onerror = no; video.onloadedmetadata = () => { video.currentTime = t; }; setTimeout(no, 15000); });
    const c = document.createElement('canvas'); c.width = 288; c.height = 162;
    const s = Math.max(c.width / video.videoWidth, c.height / video.videoHeight), w = video.videoWidth * s, hh = video.videoHeight * s;
    c.getContext('2d').drawImage(video, (c.width - w) / 2, (c.height - hh) / 2, w, hh);
    const b = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.8));
    await P.write(`${dir(id)}/thumb.jpg`, new Uint8Array(await b.arrayBuffer()));
  } catch { /* без картинки тоже можно */ } finally { video.removeAttribute('src'); video.load(); }
}

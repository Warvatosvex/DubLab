// Перед сборкой EXE: проверить модели и положить рядом программы FFmpeg именно для Windows.
import { existsSync, statSync } from 'node:fs';
const m = new URL('../app/android/app/src/main/assets/models/', import.meta.url);
for (const f of ['gigaam.int8.onnx', 'whisper-encoder.int8.onnx', 'whisper-decoder.int8.onnx', 'vocals.fp16.onnx', 'accompaniment.fp16.onnx', 'voice.onnx', 'silero_vad.onnx']) if (!existsSync(new URL(f, m))) { console.error(`Нет модели ${f}. Сначала запустите app/fetch-models.sh (на Windows — в Git Bash).`); process.exit(1); }
const need = ['node_modules/ffmpeg-static/ffmpeg.exe', 'node_modules/@ffprobe-installer/win32-x64/ffprobe.exe', 'node_modules/sherpa-onnx-win-x64/sherpa-onnx.node'];
for (const f of need) if (!existsSync(new URL(f, import.meta.url)) || statSync(new URL(f, import.meta.url)).size < 1e5) { console.error(`Нет ${f}. EXE собирается на Windows: npm ci и npm run exe нужно запускать там.`); process.exit(1); }
console.log('Всё на месте');

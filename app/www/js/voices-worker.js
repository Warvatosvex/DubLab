// Сравнение тысяч голосов идёт в отдельном потоке, чтобы экран не замирал.
import { identify } from './voices.js';
onmessage = e => postMessage(identify(e.data.lines, e.data.title, e.data.found));

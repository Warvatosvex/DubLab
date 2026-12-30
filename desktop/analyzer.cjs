// Разбор фильма на ПК. Тот же порядок и те же файлы, что в Analyzer.java:
// куски по 30 секунд с перекрытием, сжатые пятиминутки, продолжение с последнего готового куска.
// Работает отдельным процессом: окно не подвисает, а сбой модели не роняет приложение.
const fs = require('fs'), path = require('path'), os = require('os'), { spawn } = require('child_process');

const SR = 44100, SR16 = 16000, WIN = 512, CHUNK = 30, MARGIN = 1, PART = 10, EDGE = 8192, PEAKS = 100, FORMAT = 2, TRACKS = ['vocals', 'bg'];
const KEEP = false; // Electron не принимает внешние буферы нативных модулей

/** FFmpeg с процентом. stop() прерывает. */
class Ff {
  constructor(bin) { this.bin = bin; }
  run(args, duration = 0, onProgress) {
    return new Promise((ok, no) => {
      const p = this.p = spawn(this.bin, ['-y', '-hide_banner', '-nostdin', '-loglevel', 'error', ...(onProgress ? ['-progress', 'pipe:1'] : []), ...args], { windowsHide: true }); let err = '';
      p.stdout.on('data', d => { const m = /out_time_us=(\d+)/g; let x, t; while ((x = m.exec(d))) t = +x[1]; if (t != null && duration) onProgress(Math.min(1, t / 1e6 / duration)); });
      p.stderr.on('data', d => { err = (err + d).slice(-1500); });
      p.on('error', no); p.on('close', c => { this.p = null; c === 0 ? ok() : no(Object.assign(new Error('FFmpeg: ' + (err.trim().split('\n').pop() || 'код ' + c)), { stopped: this.stopped })); });
    });
  }
  stop() { this.stopped = true; this.p?.kill(); }
}

const cat = (a, b) => { const o = new Float32Array(a.length + b.length); o.set(a); o.set(b, a.length); return o; };
const s16 = v => Math.round(Math.max(-1, Math.min(1, v)) * 32767);
const cut = (f, n) => { fs.closeSync(fs.openSync(f, 'a')); fs.truncateSync(f, n); };
const replace = (f, data) => { const t = f + '.tmp', h = fs.openSync(t, 'w'); fs.writeSync(h, data); fs.fsyncSync(h); fs.closeSync(h); fs.renameSync(t, f); };
const FIR = (() => { const half = 40, fc = 7400 / SR, h = new Float64Array(2 * half + 1); let sum = 0; for (let i = 0; i < h.length; i++) { const n = i - half, s = n ? Math.sin(2 * Math.PI * fc * n) / (Math.PI * n) : 2 * fc; h[i] = s * (0.5 - 0.5 * Math.cos(2 * Math.PI * (i + 1) / (h.length + 1))); sum += h[i]; } return h.map(x => x / sum); })();

class Analyzer {
  /** o: { dir, video, duration, lang, models, ffmpeg } */
  constructor(o, progress) {
    Object.assign(this, o); this.progress = progress; this.ff = new Ff(o.ffmpeg); this.S = require('sherpa-onnx-node');
    this.threads = Math.max(2, Math.min(8, os.cpus().length >> 1)); this.parts = path.join(o.dir, 'parts'); this.state = path.join(o.dir, 'analysis.json'); this.linesFile = path.join(o.dir, 'lines.jsonl');
    try { this.st = JSON.parse(fs.readFileSync(this.state, 'utf8')); } catch { this.st = {}; }
    if (!this.st.done && this.st.format && this.st.format !== FORMAT) this.st = {};
    this.lang = this.st.lang ?? (o.lang === 'auto' ? '' : o.lang || ''); this.fresh = ''; this.count = 0;
    this.left = new Float32Array(0); this.hist = new Float32Array(0); this.histStart = this.lastEnd = this.vadStart = 0; this.waiting = [];
  }
  stop() { this.stopped = true; this.ff.stop(); }
  file(...n) { return path.join(this.parts, n.join('')); }
  peaks(t) { return path.join(this.dir, `peaks-${t}.bin`); }
  at(k, f) { this.progress(Math.min(0.9, 0.9 * (k + f) / this.chunks)); }

  async run() {
    if (this.st.done) return true;
    try { return await this.work(); } catch (e) { if (this.stopped) return false; throw e; }
  }
  async work() {
    this.chunks = Math.max(1, Math.ceil(this.duration / CHUNK)); let k = this.st.chunk || 0;
    const need = (this.duration - k * CHUNK) * 104000 + 160e6, d = fs.statfsSync(this.dir), free = d.bavail * d.bsize;
    if (free < need) throw new Error(`Мало места на диске: для разбора нужно ещё около ${Math.ceil(need / 1e6)} МБ, свободно ${Math.floor(free / 1e6)} МБ`);
    fs.mkdirSync(this.parts, { recursive: true }); this.count = this.st.count || 0; this.at(k, 0);
    if (!this.st.heardAll) {
      this.open(); cut(this.linesFile, this.st.bytes || 0);
      for (const t of TRACKS) { cut(this.file(t, '.pcm'), k % PART * CHUNK * SR * 4); cut(this.peaks(t), k * CHUNK * PEAKS); }
      if (k > 0) this.resumeSpeech();
      for (; k < this.chunks; k++) { if (this.stopped) return false; await this.chunk(k); }
      if (this.stopped) return false;
      this.vad.flush(); await this.collect(true); if (this.stopped) return false;
      this.st.heardAll = true; this.save(k); this.sep = this.vad = this.voice = this.asr = null;
    }
    for (let i = 0; i < TRACKS.length; i++) await this.join(TRACKS[i], i);
    this.st.done = true; this.save(this.chunks); fs.rmSync(this.parts, { recursive: true, force: true });
    for (const n of fs.readdirSync(this.dir)) if (n.startsWith('hear-')) fs.rmSync(path.join(this.dir, n));
    this.progress(1); return true;
  }
  async chunk(k) {
    const from = Math.max(0, k * CHUNK - MARGIN), skip = (k * CHUNK - from) * SR, end = skip + Math.round(Math.min(CHUNK, this.duration - k * CHUNK) * SR);
    this.at(k, 0.05); const [L, R] = await this.decode(from, k * CHUNK + CHUNK + MARGIN - from, end); this.at(k, 0.1);
    let silent = true; for (let i = 0; i < L.length && silent; i += 7) silent = Math.abs(L[i]) < 1e-4 && Math.abs(R[i]) < 1e-4;
    let s = [[L, R], [L, R]];
    if (!silent) { s = this.sep.process({ samples: [L, R], sampleRate: SR, enableExternalBuffer: KEEP }).stems; }
    this.at(k, 0.5); this.now = k; const full = (k + 1) % PART === 0 || k + 1 === this.chunks;
    for (let t = 0; t < 2; t++) {
      const n = TRACKS[t];
      if (k % PART === 0) fs.writeFileSync(this.file(n, '-pre.pcm'), this.pcm(s[t], skip - EDGE, skip));
      if (full) fs.writeFileSync(this.file(n, '-post.pcm'), this.pcm(s[t], end, end + EDGE));
      fs.appendFileSync(this.file(n, '.pcm'), this.pcm(s[t], skip, end)); fs.appendFileSync(this.peaks(n), this.wave(s[t], skip, end));
    }
    this.feed(this.to16k(s[0], skip, end)); await this.collect(false); if (this.stopped) return;
    if (full) for (const t of TRACKS) {
      const tmp = this.file('tmp.m4a');
      await this.ff.run(['-f', 's16le', '-ar', '' + SR, '-ac', '2', '-i', `concat:${this.file(t, '-pre.pcm')}|${this.file(t, '.pcm')}|${this.file(t, '-post.pcm')}`, '-c:a', 'aac', '-b:a', '256k', tmp]);
      fs.renameSync(tmp, this.file(t, '-', k / PART | 0, '.m4a'));
    }
    this.save(k + 1); if (full) for (const t of TRACKS) fs.rmSync(this.file(t, '.pcm'), { force: true });
    this.at(k + 1, 0);
  }
  async join(t, i) {
    const out = path.join(this.dir, t + '.m4a'), tmp = path.join(this.dir, `tmp-${t}.m4a`); if (fs.existsSync(out) && (this.st.joined || 0) > i) return;
    const n = Math.ceil(this.chunks / PART), a = []; let f = '', all = '';
    for (let p = 0; p < n; p++) { a.push('-i', this.file(t, '-', p, '.m4a')); const len = Math.min(PART * CHUNK * SR, Math.round((this.duration - p * PART * CHUNK) * SR)); f += `[${p}:a]apad=whole_len=${EDGE + len},atrim=start_sample=${EDGE}:end_sample=${EDGE + len},asetpts=N/SR/TB[p${p}];`; all += `[p${p}]`; }
    await this.ff.run([...a, '-filter_complex', `${f}${all}concat=n=${n}:v=0:a=1[o]`, '-map', '[o]', '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', tmp], this.duration, p => this.progress(0.9 + 0.05 * (i + p)));
    fs.renameSync(tmp, out); this.st.joined = i + 1; this.save(this.chunks);
  }

  open() {
    const M = n => path.join(this.models, n), S = this.S, numThreads = this.threads;
    this.sep = new S.OfflineSourceSeparation({ model: { spleeter: { vocals: M('vocals.fp16.onnx'), accompaniment: M('accompaniment.fp16.onnx') }, numThreads, provider: 'cpu' } });
    this.vad = new S.Vad({ sileroVad: { model: M('silero_vad.onnx'), threshold: 0.5, minSilenceDuration: 0.25, minSpeechDuration: 0.2, maxSpeechDuration: 12, windowSize: WIN }, sampleRate: SR16, numThreads: 1, provider: 'cpu' }, 120);
    this.voice = new S.SpeakerEmbeddingExtractor({ model: M('voice.onnx'), numThreads, provider: 'cpu' });
  }
  recognizer() {
    const M = n => path.join(this.models, n);
    return this.asr ??= new this.S.OfflineRecognizer({ featConfig: { sampleRate: SR16, featureDim: 80 }, modelConfig: { numThreads: this.threads, provider: 'cpu', ...(this.lang === 'ru'
      ? { nemoCtc: { model: M('gigaam.int8.onnx') }, tokens: M('gigaam-tokens.txt') }
      : { whisper: { encoder: M('whisper-encoder.int8.onnx'), decoder: M('whisper-decoder.int8.onnx'), language: this.lang, task: 'transcribe', tailPaddings: 800 }, tokens: M('whisper-tokens.txt') }) } });
  }

  async decode(from, len, min) {
    const f = this.file('chunk.pcm');
    await this.ff.run(['-ss', '' + from, '-i', this.video, '-t', '' + len, '-vn', '-map', '0:a:0', '-af', 'aresample=async=1:first_pts=0', '-ac', '2', '-ar', '' + SR, '-f', 's16le', f]);
    const b = fs.readFileSync(f), n = b.length >> 2, x = new Int16Array(b.buffer, b.byteOffset, n * 2), o = [new Float32Array(Math.max(n, min)), new Float32Array(Math.max(n, min))];
    for (let i = 0; i < n; i++) { o[0][i] = x[i * 2] / 32768; o[1][i] = x[i * 2 + 1] / 32768; }
    fs.rmSync(f); return o;
  }
  pcm([l, r], a, b) { const o = new Int16Array((b - a) * 2); for (let i = a, p = 0; i < b; i++, p += 2) if (i >= 0 && i < l.length) { o[p] = s16(l[i]); o[p + 1] = s16(r[i]); } return Buffer.from(o.buffer); }
  wave([l, r], a, b) { const w = SR / PEAKS, o = Buffer.alloc(Math.ceil((b - a) / w)); for (let j = 0; j < o.length; j++) { let m = 0; for (let i = a + j * w, e = Math.min(b, i + w); i < e; i++) m = Math.max(m, Math.abs(l[i] + r[i]) * 0.5); o[j] = Math.min(255, m * 255); } return o; }
  to16k([l, r], a, b) {
    const n = Math.ceil((b - a) * SR16 / SR), half = FIR.length >> 1, o = new Float32Array(n), at = i => i >= 0 && i < l.length ? l[i] + r[i] : 0;
    for (let j = 0; j < n; j++) { const pos = a + j * SR / SR16, c = Math.floor(pos), t = pos - c; let s0 = 0, s1 = 0; for (let i = 0; i < FIR.length; i++) { const q = c + i - half; s0 += FIR[i] * at(q); s1 += FIR[i] * at(q + 1); } o[j] = (s0 + (s1 - s0) * t) * 0.5; }
    return o;
  }

  feed(x) {
    this.hist = cat(this.hist, x); const over = Math.max(0, this.hist.length - SR16 * 90); if (over) { this.hist = this.hist.slice(over); this.histStart += over; }
    this.left = cat(this.left, x); let i = 0; for (; i + WIN <= this.left.length; i += WIN) this.vad.acceptWaveform(this.left.slice(i, i + WIN)); this.left = this.left.slice(i);
  }
  resumeSpeech() { this.histStart = this.vadStart = this.lastEnd = this.st.hearFrom || 0; const b = fs.readFileSync(path.join(this.dir, this.st.hear)), x = new Int16Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)); this.feed(Float32Array.from(x, v => v / 32768)); }
  async collect(last) {
    while (!this.vad.isEmpty()) {
      const s = this.vad.front(KEEP), a = this.vadStart + s.start, b = a + s.samples.length, i0 = Math.max(this.histStart, a - SR16 * 0.15, this.lastEnd), i1 = Math.min(b + SR16 / 10, this.histStart + this.hist.length);
      if (i1 > i0) this.waiting.push({ t0: i0 / SR16, x: this.hist.slice(i0 - this.histStart, i1 - this.histStart) });
      this.lastEnd = b; this.vad.pop();
    }
    if (!this.waiting.length || (!this.lang && !this.detect(last))) return;
    let n = 0; for (const p of this.waiting) { if (this.stopped) return; this.recognize(p); if (!last) this.at(this.now, 0.5 + 0.5 * ++n / this.waiting.length); await new Promise(setImmediate); }
    this.waiting = [];
  }
  detect(last) {
    let good = this.waiting.filter(p => p.x.length > SR16 * 1.5); if (good.length < 5 && !last) return false; if (!good.length) good = [...this.waiting];
    good.sort((a, b) => b.x.length - a.x.length); const M = n => path.join(this.models, n), vote = {};
    const id = new this.S.SpokenLanguageIdentification({ whisper: { encoder: M('whisper-encoder.int8.onnx'), decoder: M('whisper-decoder.int8.onnx') }, numThreads: this.threads, provider: 'cpu' });
    for (const p of good.slice(0, 5)) { const s = id.createStream(); s.acceptWaveform({ samples: p.x, sampleRate: SR16 }); const l = id.compute(s); if (l) vote[l] = (vote[l] || 0) + p.x.length; }
    this.lang = Object.entries(vote).sort((a, b) => b[1] - a[1])[0]?.[0] || 'ru'; return true;
  }
  recognize(p) {
    const r = this.recognizer(), s = r.createStream(); if (this.lang !== 'ru') s.setOption('max_tokens_per_second', '16');
    s.acceptWaveform({ samples: p.x, sampleRate: SR16 }); r.decode(s); const q = r.getResult(s), dur = p.x.length / SR16, tok = q.tokens || [], ts = q.timestamps || [];
    if (!tok.length || ts.length !== tok.length) return this.line(p, 0, dur, q.text || '');
    let cur = '', a = 0;
    for (let i = 0; i < tok.length; i++) {
      cur += tok[i].replaceAll('▁', ' '); const end = i + 1 === tok.length, next = end ? dur : ts[i + 1], t = cur.trim();
      if (end || (/[.?!…]$/.test(t) && next - a >= 1.2 && dur - next >= 0.8)) { const b = end ? next : Math.max(a + 0.3, next - 0.04); this.line(p, a, b, t); a = b; cur = ''; }
    }
  }
  line(p, a, b, text) {
    text = text.replace(/^[\s.…,]+/, '').replace(/\s+/g, ' ').trim(); if (!text) return;
    const o = { t0: Math.round((p.t0 + a) * 1000) / 1000, t1: Math.round((p.t0 + b) * 1000) / 1000, text }, x = p.x.slice(a * SR16 | 0, b * SR16 | 0);
    if (x.length > SR16 / 2) o.e = this.print(x); this.fresh += JSON.stringify(o) + '\n'; this.count++;
  }
  print(x) {
    const s = this.voice.createStream(); s.acceptWaveform({ samples: x, sampleRate: SR16 }); s.inputFinished(); const v = this.voice.compute(s, KEEP); let n = 0; for (const f of v) n += f * f; n = Math.sqrt(n) + 1e-9;
    return Buffer.from(Int8Array.from(v, f => Math.max(-127, Math.min(127, Math.round(f / n * 400)))).buffer).toString('base64');
  }
  /** Сначала данные, последним — состояние, которое на них ссылается */
  save(chunk) {
    if (this.fresh) { const h = fs.openSync(this.linesFile, 'a'); fs.writeSync(h, this.fresh); fs.fsyncSync(h); fs.closeSync(h); this.fresh = ''; }
    const st = this.st, old = st.hear;
    if (!st.heardAll) {
      const from = Math.max(this.histStart, this.waiting.length ? Math.round(this.waiting[0].t0 * SR16) : this.lastEnd), x = this.hist.slice(from - this.histStart);
      st.hear = `hear-${chunk}.pcm`; st.hearFrom = from; fs.writeFileSync(path.join(this.dir, st.hear), Buffer.from(Int16Array.from(x, s16).buffer));
    }
    Object.assign(st, { format: FORMAT, chunk, progress: Math.min(0.9, 0.9 * chunk / this.chunks), lang: this.lang, count: this.count, bytes: fs.existsSync(this.linesFile) ? fs.statSync(this.linesFile).size : 0 });
    replace(this.state, JSON.stringify(st)); if (old && old !== st.hear) fs.rmSync(path.join(this.dir, old), { force: true });
  }
}
module.exports = { Analyzer, Ff };

// Отдельный процесс Electron: параметры приходят сообщением, наружу идут проценты.
if (process.parentPort) {
  let a, last = -1;
  process.parentPort.on('message', async ({ data }) => {
    if (data.stop) return a?.stop();
    try { a = new Analyzer(data, p => { if (p - last > 0.0005 || p === 1) { last = p; process.parentPort.postMessage({ p }); } }); process.parentPort.postMessage({ end: await a.run() ? 'done' : 'stopped' }); }
    catch (e) { process.parentPort.postMessage({ end: 'error', error: e.message }); }
    setTimeout(() => process.exit(0), 100);
  });
}

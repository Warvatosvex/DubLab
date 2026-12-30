// Микрофон → сырые отсчёты через AudioWorklet: начало записи известно с точностью до отсчёта.
// Звук сразу уходит и в память, и кусками на диск. За микрофоном следим: если он замолчал,
// запись останавливается с понятной причиной, а не с пустым файлом.
const CODE = `registerProcessor('tap', class extends AudioWorkletProcessor {
  constructor() { super(); this.b = new Float32Array(1024); this.n = 0; }
  process(inp) {
    const c = inp[0][0];
    if (c) for (let i = 0; i < c.length; i++) {
      this.b[this.n++] = c[i];
      if (this.n === 1024) { this.port.postMessage(this.b.slice()); this.n = 0; }
    }
    return true;
  }
});`;

/** Ошибка записи: kind решает, какую подсказку и кнопку показать */
export class RecError extends Error { constructor(kind, text) { super(text); this.kind = kind; } }

const WHY = {
  NotAllowedError: ['denied', 'Нет доступа к микрофону. Разрешите его и нажмите «Повторить запись».'],
  SecurityError: ['denied', 'Браузер не даёт доступ к микрофону на этой странице.'],
  NotFoundError: ['mic', 'Микрофон не найден. Подключите его и повторите.'],
  NotReadableError: ['mic', 'Микрофон занят другим приложением или звонком. Освободите его и повторите.'],
  AbortError: ['mic', 'Микрофон отключился при запуске. Повторите запись.'],
};
/** granted | denied | prompt | unknown */
export async function micState() { try { return (await navigator.permissions.query({ name: 'microphone' })).state; } catch { return 'unknown'; } }
const limit = (p, ms, e) => { let t; return Promise.race([p, new Promise((_, no) => { t = setTimeout(() => no(e), ms); })]).finally(() => clearTimeout(t)); };

export class Recorder {
  constructor(ctx) { this.ctx = ctx; this.chunks = []; this.on = false; this.level = 0; this.bars = []; this.heard = 0; this.lost = null; }

  async open(denoise) {
    if (this.stream?.getAudioTracks()[0]?.readyState === 'live' && this.ctx.state === 'running' && !this.lost && performance.now() - this.heard < 700) return;
    this.close(); this.lost = null;
    if (!navigator.mediaDevices?.getUserMedia) throw new RecError('denied', 'Этот браузер не умеет записывать звук. Откройте страницу в Chrome или Edge.');
    if (this.ctx.state !== 'running') await limit(this.ctx.resume(), 4000, new RecError('mic', 'Звук устройства занят: закончите звонок или закройте другое приложение и повторите.'));
    const ask = await micState() !== 'granted'; // пока человек читает запрос, не торопим
    try {
      this.stream = await limit(navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: false, noiseSuppression: !!denoise, autoGainControl: false },
      }), ask ? 120000 : 8000, new RecError('mic', 'Микрофон не отвечает. Повторите запись.'));
    } catch (e) {
      if (e instanceof RecError) throw e;
      const [kind, text] = WHY[e.name] || ['mic', 'Микрофон не открылся: ' + e.message]; throw new RecError(kind, text);
    }
    if (!this.ready) {
      // Страница, открытая как файл, не может загрузить модуль из blob:, зато может из data:.
      try { await this.ctx.audioWorklet.addModule('data:text/javascript;charset=utf-8,' + encodeURIComponent(CODE)); }
      catch { const u = URL.createObjectURL(new Blob([CODE], { type: 'text/javascript' })); try { await this.ctx.audioWorklet.addModule(u); } catch { this.simple = true; } URL.revokeObjectURL(u); }
      this.ready = true;
    }
    const track = this.stream.getAudioTracks()[0], mine = this.stream;
    track.onended = () => { if (this.stream === mine) this.lost = 'Микрофон отключился.'; };
    track.onmute = () => setTimeout(() => { if (this.stream === mine && track.muted) this.lost = 'Микрофон забрал звонок или другое приложение.'; }, 400);
    this.src = this.ctx.createMediaStreamSource(this.stream);
    this.node = this.simple ? this.ctx.createScriptProcessor(1024, 1, 1) : new AudioWorkletNode(this.ctx, 'tap');
    const mute = this.ctx.createGain(); mute.gain.value = 0;
    this.src.connect(this.node).connect(mute).connect(this.ctx.destination);
    this.heard = 0;
    const first = new Promise(ok => { this.first = ok; });
    const got = e => {
      this.heard = performance.now(); this.first?.();
      let m = 0; for (const x of e.data) { const a = Math.abs(x); if (a > m) m = a; }
      this.level = Math.max(m, this.level * 0.8);
      if (this.on) { this.chunks.push(e.data); this.bars.push(m); if (this.chunks.length - this.sent >= 20) this.flush(); }
    };
    if (this.simple) this.node.onaudioprocess = e => got({ data: e.inputBuffer.getChannelData(0).slice() }); else this.node.port.onmessage = got;
    // Микрофон «открылся», но звука не даёт: лучше узнать это до начала реплики.
    try { await limit(first, 3000, new RecError('mic', 'Микрофон открылся, но звук не идёт. Повторите запись.')); } catch (e) { this.close(); throw e; }
  }
  /** Причина, по которой запись нельзя продолжать, или null */
  trouble() {
    if (this.lost) return this.lost;
    if (!this.stream) return 'Микрофон закрыт.';
    if (this.ctx.state !== 'running') return 'Звук прервали: звонок или другое приложение.';
    return performance.now() - this.heard > 1500 ? 'Микрофон перестал передавать звук.' : null;
  }
  /** sink(Int16Array) получает звук примерно дважды в секунду */
  start(sink) { this.chunks = []; this.bars = []; this.sent = 0; this.sink = sink; this.on = true; }
  flush() {
    const list = this.chunks.slice(this.sent); this.sent = this.chunks.length; if (!list.length || !this.sink) return;
    const out = new Int16Array(list.length * 1024); let o = 0;
    for (const c of list) for (let i = 0; i < c.length; i++) out[o++] = Math.max(-1, Math.min(1, c[i])) * 32767;
    this.sink(out);
  }
  stop() {
    if (this.on) this.flush(); this.on = false; this.sink = null;
    const n = this.chunks.reduce((a, c) => a + c.length, 0), pcm = new Float32Array(n);
    let o = 0; for (const c of this.chunks) { pcm.set(c, o); o += c.length; }
    this.chunks = [];
    return { pcm, rate: this.ctx.sampleRate };
  }
  close() {
    const s = this.stream; this.stream = null; s?.getTracks().forEach(t => t.stop());
    this.src?.disconnect(); this.node?.disconnect();
    this.src = this.node = null; this.on = false;
  }
}

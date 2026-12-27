// Микрофон → сырые отсчёты через AudioWorklet: начало записи известно с точностью до отсчёта.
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

export class Recorder {
  constructor(ctx) { this.ctx = ctx; this.chunks = []; this.on = false; this.level = 0; this.bars = []; }

  async open(denoise) {
    if (this.stream) return;
    if (this.ctx.state === 'suspended') await this.ctx.resume();
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: false, noiseSuppression: !!denoise, autoGainControl: false },
      });
    } catch (e) {
      throw new Error(e.name === 'NotAllowedError'
        ? 'Нет доступа к микрофону. Разрешите его в настройках телефона: Приложения → DubLab → Разрешения.'
        : 'Микрофон не открылся: ' + e.message);
    }
    if (!this.ready) {
      const u = URL.createObjectURL(new Blob([CODE], { type: 'text/javascript' }));
      await this.ctx.audioWorklet.addModule(u); URL.revokeObjectURL(u); this.ready = true;
    }
    this.src = this.ctx.createMediaStreamSource(this.stream);
    this.node = new AudioWorkletNode(this.ctx, 'tap');
    const mute = this.ctx.createGain(); mute.gain.value = 0;
    this.src.connect(this.node).connect(mute).connect(this.ctx.destination);
    this.node.port.onmessage = e => {
      let m = 0; for (const x of e.data) { const a = Math.abs(x); if (a > m) m = a; }
      this.level = Math.max(m, this.level * 0.8);
      if (this.on) { this.chunks.push(e.data); this.bars.push(m); }
    };
  }
  start() { this.chunks = []; this.bars = []; this.on = true; }
  stop() {
    this.on = false;
    const n = this.chunks.reduce((a, c) => a + c.length, 0), pcm = new Float32Array(n);
    let o = 0; for (const c of this.chunks) { pcm.set(c, o); o += c.length; }
    this.chunks = [];
    return { pcm, rate: this.ctx.sampleRate };
  }
  close() {
    this.stream?.getTracks().forEach(t => t.stop());
    this.src?.disconnect(); this.node?.disconnect();
    this.stream = this.src = this.node = null; this.on = false;
  }
}

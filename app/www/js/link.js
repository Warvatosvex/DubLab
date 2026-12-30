// Защищённая связь двух телефонов.
// Код комнаты даёт адрес на релее и ключ для знакомства. Дальше телефоны договариваются об общем
// ключе (ECDH) и всё шифруют им: релей видит только случайные байты. Как только получается,
// данные идут напрямую через WebRTC, релей остаётся запасным путём.
import { Relay } from './relay.js';

const enc = new TextEncoder(), dec = new TextDecoder(), S = crypto.subtle;
const PIECE = 30000; // байт в одном сообщении
const ICE = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }];
const EC = { name: 'ECDH', namedCurve: 'P-256' };
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');

/** Шесть цифр: легко продиктовать и набрать */
export const newCode = () => String(100000 + crypto.getRandomValues(new Uint32Array(1))[0] % 900000);
export const cleanCode = s => String(s).replace(/\D/g, '');
export async function newKeys() {
  const k = await S.generateKey(EC, true, ['deriveBits']);
  return { pub: await S.exportKey('jwk', k.publicKey), priv: await S.exportKey('jwk', k.privateKey) };
}
const bare = k => ({ kty: k.kty, crv: k.crv, x: k.x, y: k.y });
const samePub = (a, b) => a && b && a.x === b.x && a.y === b.y;

export class Link {
  /**
   * o: { role: 'host'|'guest', code, keys, peer (открытый ключ друга, если уже знакомы),
   *      onPeer(pub, info), onFull(), onMessage(msg, bin), onState(), info() }
   */
  constructor(o) {
    Object.assign(this, o); this.seen = new Set(); this.parts = new Map(); this.epoch = crypto.getRandomValues(new Uint32Array(1))[0]; this.n = 0;
    this.last = 0; this.dc = null; this.tries = 0; this.queue = Promise.resolve();
    this.started = this.start();
  }
  async start() {
    const base = await S.importKey('raw', enc.encode('dublab:' + this.code), 'PBKDF2', false, ['deriveBits']);
    const b = await S.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode('dublab-room-1'), iterations: 200000 }, base, 512);
    this.room = 'dublab/' + hex(b.slice(32, 44)); this.codeKey = await S.importKey('raw', b.slice(0, 32), 'AES-GCM', false, ['encrypt', 'decrypt']);
    if (this.peer) await this.meet(this.peer);
    if (this.closed) return;
    const h = `${this.room}/h`, g = `${this.room}/g`, host = this.role === 'host';
    this.relay = new Relay(host ? h : g, host ? g : h, { onMessage: d => this.feed(d), onState: () => { if (!this.key && !host) this.join(); this.onState?.(); }, brokers: this.brokers });
    this.timer = setInterval(() => this.beat(), 1500);
  }
  async meet(pub) {
    const priv = await S.importKey('jwk', this.keys.priv, EC, false, ['deriveBits']);
    const bits = await S.deriveBits({ name: 'ECDH', public: await S.importKey('jwk', bare(pub), EC, false, []) }, priv, 256);
    const mix = await S.importKey('raw', bits, 'HKDF', false, ['deriveKey']);
    this.key = await S.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: enc.encode(this.code), info: enc.encode('dublab-talk') }, mix, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    this.peer = bare(pub);
  }
  get online() { return Date.now() - this.last < 14000; }
  /** Прямой канал жив, только если по нему недавно что-то приходило: обрыв браузер замечает не сразу */
  get direct() { return this.dc?.readyState === 'open' && Date.now() - this.lastDirect < 10000; }
  get net() { return !!this.relay?.ready || this.direct; }

  beat() {
    if (!this.key) { if (this.role === 'guest') this.join(); return; }
    const on = this.online; if (on !== this.was) { this.was = on; this.onState?.(); }
    if (this.role === 'host' && on && !this.direct && Date.now() > (this.nextCall || 0)) this.call();
  }
  join() { this.raw({ t: 'join', pub: bare(this.keys.pub), info: this.info?.() }, null, 0); }

  // ---------- отправка ----------
  /** Сообщение и, если нужно, двоичный кусок. wide — через все релеи (для коротких и важных) */
  send(msg, bin, wide) { return this.key ? this.raw(msg, bin, 1, wide) : Promise.resolve(false); }
  async raw(msg, bin, kind, wide = kind === 0) {
    const head = enc.encode(JSON.stringify(msg)), body = new Uint8Array(4 + head.length + (bin?.length || 0));
    new DataView(body.buffer).setUint32(0, head.length); body.set(head, 4); if (bin) body.set(bin, 4 + head.length);
    const id = this.n = this.n + 1 >>> 0, count = Math.max(1, Math.ceil(body.length / PIECE)); let ok = true;
    for (let i = 0; i < count; i++) {
      const piece = body.subarray(i * PIECE, (i + 1) * PIECE), plain = new Uint8Array(12 + piece.length), v = new DataView(plain.buffer);
      v.setUint32(0, this.epoch); v.setUint32(4, id); v.setUint16(8, i); v.setUint16(10, count); plain.set(piece, 12);
      const iv = crypto.getRandomValues(new Uint8Array(12)), c = new Uint8Array(await S.encrypt({ name: 'AES-GCM', iv, additionalData: this.aad(true) }, kind ? this.key : this.codeKey, plain));
      const out = new Uint8Array(13 + c.length); out[0] = kind; out.set(iv, 1); out.set(c, 13);
      if (kind && this.direct && !wide) { try { this.dc.send(out); continue; } catch { /* канал закрылся: уйдёт через релей */ } }
      ok = !!this.relay?.send(out, wide) && ok;
      if (kind && wide && this.dc?.readyState === 'open') try { this.dc.send(out); } catch { /* хватит релея */ }
    }
    return ok;
  }
  /** Кто автор: своё сообщение, отражённое назад, не расшифруется */
  aad(mine) { return enc.encode((this.role === 'host') === mine ? 'h' : 'g'); }

  // ---------- приём ----------
  feed(d, direct) { this.queue = this.queue.then(() => this.take(d, direct)).catch(() => { /* чужое или повреждённое */ }); }
  async take(d, direct) {
    const kind = d[0], key = kind ? this.key : this.codeKey; if (!key || this.closed) return;
    const plain = new Uint8Array(await S.decrypt({ name: 'AES-GCM', iv: d.subarray(1, 13), additionalData: this.aad(false) }, key, d.subarray(13)));
    const v = new DataView(plain.buffer), name = `${v.getUint32(0)}:${v.getUint32(4)}`, i = v.getUint16(8), n = v.getUint16(10), tag = `${name}:${i}`;
    if (kind) {
      this.last = Date.now(); if (direct) this.lastDirect = this.last;
      const e = v.getUint32(0);
      if (e !== this.peerEpoch) { // друг перезапустил приложение: старый прямой канал ведёт в никуда
        if (this.peerEpoch != null && !direct) { this.pc?.close(); this.pc = this.dc = null; this.tries = 0; this.nextCall = 0; }
        this.peerEpoch = e;
      }
      if (!this.was) this.beat();
    }
    if (this.seen.has(tag)) return; // то же самое пришло через второй релей
    this.seen.add(tag); if (this.seen.size > 6000) for (const x of this.seen) { this.seen.delete(x); if (this.seen.size <= 4000) break; }
    let body = plain.subarray(12);
    if (n > 1) {
      const got = this.parts.get(name) || new Map(); got.set(i, body); this.parts.set(name, got);
      if (this.parts.size > 60) this.parts.delete(this.parts.keys().next().value);
      if (got.size < n) return;
      this.parts.delete(name); body = new Uint8Array([...got.values()].reduce((a, x) => a + x.length, 0)); let o = 0;
      for (let k = 0; k < n; k++) { body.set(got.get(k), o); o += got.get(k).length; }
    }
    const len = new DataView(body.buffer, body.byteOffset).getUint32(0), msg = JSON.parse(dec.decode(body.subarray(4, 4 + len))), bin = body.slice(4 + len);
    if (!kind) return this.greet(msg);
    if (msg.t === 'sig') return this.signal(msg);
    this.onMessage(msg, bin);
  }
  async greet(m) {
    if (this.role === 'host' && m.t === 'join') {
      if (this.peer && !samePub(this.peer, m.pub)) return this.raw({ t: 'full', to: m.pub.x }, null, 0);
      if (!this.peer) { await this.meet(m.pub); this.last = Date.now(); this.onPeer?.(this.peer, m.info); }
      await this.raw({ t: 'welcome', to: m.pub.x, pub: bare(this.keys.pub), info: this.info?.() }, null, 0); this.beat();
    } else if (this.role === 'guest' && m.to === this.keys.pub.x && !this.key) {
      if (m.t === 'full') return this.onFull?.();
      if (m.t === 'welcome') { await this.meet(m.pub); this.last = Date.now(); this.onPeer?.(this.peer, m.info); this.beat(); }
    }
  }

  // ---------- прямое соединение ----------
  peerConnection() {
    this.pc?.close(); const pc = this.pc = new RTCPeerConnection({ iceServers: this.ice ?? ICE });
    pc.onconnectionstatechange = () => { if (this.pc === pc && ['failed', 'closed', 'disconnected'].includes(pc.connectionState)) this.hang(pc.connectionState !== 'disconnected'); };
    return pc;
  }
  hang(now) { if (now) { this.dc = null; this.nextCall = Math.min(this.nextCall || Infinity, Date.now() + 5000); } this.onState?.(); }
  channel(dc, pc) {
    dc.binaryType = 'arraybuffer';
    const up = () => { if (this.pc === pc) { this.dc = dc; this.lastDirect = Date.now(); this.tries = 0; this.onState?.(); } };
    dc.onopen = up; if (dc.readyState === 'open') up();
    dc.onmessage = e => this.feed(new Uint8Array(e.data), true);
    dc.onclose = () => { if (this.dc === dc) this.hang(true); };
  }
  /** Все адреса одним сообщением: релей не гарантирует порядок отдельных */
  async gathered(pc) {
    if (pc.iceGatheringState !== 'complete') await new Promise(ok => { const t = setTimeout(ok, 3500); pc.addEventListener('icegatheringstatechange', () => { if (pc.iceGatheringState === 'complete') { clearTimeout(t); ok(); } }); });
    return pc.localDescription.sdp;
  }
  async call() {
    this.nextCall = Date.now() + Math.min(120000, 15000 * 2 ** this.tries++);
    try {
      const pc = this.peerConnection(); this.channel(pc.createDataChannel('dub', { ordered: true }), pc);
      await pc.setLocalDescription(await pc.createOffer()); const sdp = await this.gathered(pc);
      if (this.pc === pc) await this.send({ t: 'sig', k: this.callId = this.nextCall, offer: sdp }, null, true);
    } catch (e) { console.warn('Прямое соединение не вышло', e); }
  }
  async signal(m) {
    if (m.offer && this.role === 'guest') {
      const pc = this.peerConnection(); pc.ondatachannel = e => this.channel(e.channel, pc);
      await pc.setRemoteDescription({ type: 'offer', sdp: m.offer }); await pc.setLocalDescription(await pc.createAnswer());
      // Не держим очередь приёма, пока собираются адреса.
      this.gathered(pc).then(sdp => this.pc === pc && this.send({ t: 'sig', k: m.k, answer: sdp }, null, true)).catch(() => {});
    } else if (m.answer && m.k === this.callId && this.pc?.signalingState === 'have-local-offer') await this.pc.setRemoteDescription({ type: 'answer', sdp: m.answer });
  }
  wake() { this.last = 0; this.relay?.wake(); this.tries = 0; this.nextCall = Date.now() + 3000; }
  close() { this.closed = true; clearInterval(this.timer); this.relay?.close(); this.pc?.close(); this.pc = this.dc = null; }
}

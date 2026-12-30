// Бесплатный релей: открытые MQTT-серверы через WebSocket, без регистрации и ключей.
// Подключаемся сразу к нескольким: если один недоступен, сообщения идут через остальные.
// Содержимое сюда приходит уже зашифрованным (link.js).
export const BROKERS = ['wss://broker.emqx.io:8084/mqtt', 'wss://broker.hivemq.com:8884/mqtt', 'wss://test.mosquitto.org:8081/mqtt'];
const enc = new TextEncoder(), dec = new TextDecoder();
const KEEP = 30;

const str = s => { const b = enc.encode(s); return [b.length >> 8, b.length & 255, ...b]; };
function packet(type, ...parts) {
  const n = parts.reduce((a, p) => a + p.length, 0), head = [type];
  let left = n; do { let b = left & 127; left >>= 7; if (left) b |= 128; head.push(b); } while (left);
  const out = new Uint8Array(head.length + n); out.set(head); let o = head.length;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

/** Одно соединение с одним сервером. Само переподключается. */
class Socket {
  constructor(url, sub, on) { Object.assign(this, { url, sub, on, ready: false, wait: 1000, dead: false }); this.open(); }
  open() {
    if (this.dead) return;
    let ws; try { ws = this.ws = new WebSocket(this.url, 'mqtt'); } catch { return this.again(); }
    ws.binaryType = 'arraybuffer'; this.buf = new Uint8Array(0); this.heard = Date.now();
    const slow = setTimeout(() => ws.close(), 12000);
    ws.onopen = () => ws.send(packet(0x10, str('MQTT'), [4, 2, 0, KEEP], str('dl' + Math.random().toString(36).slice(2, 14))));
    ws.onmessage = e => { if (this.ws === ws) { this.heard = Date.now(); this.feed(new Uint8Array(e.data)); if (this.ready) clearTimeout(slow); } };
    ws.onclose = () => { clearTimeout(slow); if (this.ws === ws) { this.down(); this.again(); } };
  }
  down() { clearInterval(this.ping); const was = this.ready; this.ready = false; if (was) this.on.state(); }
  again() { if (!this.dead) { clearTimeout(this.timer); this.timer = setTimeout(() => this.open(), this.wait); this.wait = Math.min(30000, this.wait * 2); } }
  /** Телефон вернулся из сна или сменил сеть: не ждём, пока старое соединение само заметит обрыв */
  wake() { if (this.dead) return; const ws = this.ws; this.ws = null; this.down(); try { ws?.close(); } catch { /* уже закрыто */ } clearTimeout(this.timer); this.wait = 1000; this.open(); }
  close() { this.dead = true; clearTimeout(this.timer); clearInterval(this.ping); this.ready = false; try { this.ws?.close(); } catch { /* уже закрыто */ } }
  feed(x) {
    if (this.buf.length) { const j = new Uint8Array(this.buf.length + x.length); j.set(this.buf); j.set(x, this.buf.length); x = j; }
    for (;;) {
      let n = 0, k = 1, m = 0, b;
      do { if (k >= x.length) { this.buf = x; return; } b = x[k++]; n |= (b & 127) << m; m += 7; } while (b & 128 && m < 28);
      if (x.length < k + n) { this.buf = x; return; }
      this.got(x[0], x.subarray(k, k + n)); x = x.slice(k + n);
    }
  }
  got(type, d) {
    if (type === 0x20) { // CONNACK
      if (d[1]) return this.ws.close();
      this.ws.send(packet(0x82, [0, 1], str(this.sub), [0]));
    } else if (type === 0x90) { // SUBACK: теперь нас слышно
      if (d[2] === 128) return this.ws.close();
      this.ready = true; this.wait = 1000; this.on.state();
      this.ping = setInterval(() => { if (Date.now() - this.heard > KEEP * 1500) this.ws.close(); else this.ws.send(new Uint8Array([0xc0, 0])); }, KEEP * 500);
    } else if ((type & 0xf0) === 0x30) {
      const n = d[0] << 8 | d[1], q = type & 6 ? 2 : 0;
      if (dec.decode(d.subarray(2, 2 + n)) === this.sub) this.on.message(d.slice(2 + n + q), this);
    }
  }
  send(topic, data) { if (this.ready && this.ws.readyState === 1) { this.ws.send(packet(0x30, str(topic), data)); return true; } return false; }
}

export class Relay {
  /** Слушает тему sub, пишет в тему pub */
  constructor(sub, pub, { onMessage, onState, brokers = BROKERS }) {
    this.pub = pub; this.via = null;
    this.all = brokers.map(u => new Socket(u, sub, { state: () => onState?.(this.ready), message: (d, s) => { this.via = s; onMessage(d); } }));
  }
  get ready() { return this.all.some(s => s.ready); }
  /** wide — во все серверы сразу; иначе через тот, на котором последний раз слышали друга */
  send(data, wide) {
    if (!wide && this.via?.send(this.pub, data)) return true;
    let ok = false; for (const s of this.all) ok = s.send(this.pub, data) || ok; return ok;
  }
  wake() { for (const s of this.all) s.wake(); }
  close() { for (const s of this.all) s.close(); }
}

// SRT / VTT → реплики. Имена берём из «РИК: текст», «[Рик] текст» и <v Рик>.
export function decodeText(buf) {
  const u8 = new Uint8Array(buf);
  if (u8[0] === 0xff && u8[1] === 0xfe) return new TextDecoder('utf-16le').decode(u8);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(u8); }
  catch { return new TextDecoder('windows-1251').decode(u8); }
}
const T = /(?:(\d+):)?(\d{1,2}):(\d{2})[,.](\d{1,3})\s*-->\s*(?:(\d+):)?(\d{1,2}):(\d{2})[,.](\d{1,3})/;
const sec = (h, m, s, f) => (+h || 0) * 3600 + +m * 60 + +s + +f.padEnd(3, '0') / 1000;
const tidy = n => {
  n = n.trim().replace(/\s+/g, ' ');
  return n === n.toUpperCase() ? n.toLowerCase().replace(/(^|[\s-])(\p{L})/gu, (_, a, b) => a + b.toUpperCase()) : n;
};

export function parseSubtitles(text) {
  const out = [];
  let last = '';
  for (const block of text.replace(/\r/g, '').split(/\n{2,}/)) {
    const lines = block.split('\n'), i = lines.findIndex(l => T.test(l));
    if (i < 0) continue;
    const m = lines[i].match(T);
    let body = lines.slice(i + 1).join('\n').trim(), name = '';
    const v = body.match(/^<v(?:\.\S+)?\s+([^>]+)>/);
    if (v) name = v[1];
    body = body.replace(/<[^>]+>|\{\\[^}]+\}/g, '').trim();
    const a = !name && body.match(/^(?:[-–—]\s*)?(?:\[([^\]]{2,24})\]:?|\(([^)]{2,24})\):|(\p{Lu}[\p{L}.’' -]{1,23}):)\s*/u);
    if (a && body.length > a[0].length) { name = a[1] || a[2] || a[3]; body = body.slice(a[0].length); }
    body = body.replace(/\n/g, ' ').replace(/\s+/g, ' ').trim();
    if (!body) continue;
    if (name) last = tidy(name);
    out.push({ t0: sec(m[1], m[2], m[3], m[4]), t1: sec(m[5], m[6], m[7], m[8]), text: body, name: name ? last : '', how: name ? 'из субтитров' : '' });
  }
  return out.filter(l => l.t1 > l.t0);
}

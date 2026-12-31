// Аккаунт и облако: Supabase напрямую через REST, без библиотек.
// Ключ ниже открытый по замыслу Supabase: он только называет проект. Доступ к данным даёт вход,
// а правила в базе (supabase/schema.sql) показывают каждому лишь его строки и файлы.
import * as P from './platform.js';

const URL_ = 'https://kgxszxixuzshwbaxozja.supabase.co', KEY = 'sb_publishable_vXF4UPFj4ZvPHdPiC89LwA_k9W9Q1j_';
const TABLE = '/rest/v1/dub_projects', FILES = '/storage/v1/object';
export class CloudError extends Error { constructor(text, kind) { super(text); this.kind = kind; } }

const SAY = [
  [/invalid login credentials/i, 'Неверная почта или пароль.'], [/email not confirmed/i, 'Почта ещё не подтверждена. Откройте письмо от Supabase и нажмите ссылку.'],
  [/already registered|already exists/i, 'Такой аккаунт уже есть. Нажмите «Войти».'], [/password should|weak.?password|at least \d/i, 'Пароль слишком простой: нужно не меньше 6 символов.'],
  [/not authorized|email.*provider|sending confirmation|error sending/i, 'Сервер не смог отправить письмо на эту почту. Владельцу проекта нужно выключить «Confirm email» в Supabase: Authentication → Sign In / Providers → Email.'],
  [/rate limit|too many/i, 'Слишком много попыток. Подождите несколько минут.'], [/invalid.*email|validate email/i, 'Проверьте адрес почты.'],
  [/quota|exceeded|payload too large|maximum allowed size/i, 'В облаке закончилось место.'],
];
const human = t => SAY.find(([re]) => re.test(t))?.[1];

let acc = null; // { email, id, access, refresh, until }
const file = 'account.json';
export const user = () => acc && { email: acc.email, id: acc.id };
export async function restore() { try { const b = await P.read(file); acc = b ? JSON.parse(new TextDecoder().decode(b)) : null; } catch { acc = null; } return user(); }
const keep = () => P.write(file, JSON.stringify(acc));

async function call(path, { method = 'GET', body, headers = {}, auth = true, raw, timeout = 30000 } = {}) {
  if (auth) await fresh();
  const stop = new AbortController(), t = setTimeout(() => stop.abort(), timeout); let r;
  try {
    r = await fetch(URL_ + path, { method, signal: stop.signal, headers: { apikey: KEY, ...(auth && { Authorization: 'Bearer ' + acc.access }), ...(body && !(body instanceof Uint8Array) && { 'Content-Type': 'application/json' }), ...headers }, body: body instanceof Uint8Array ? new Blob([body]) : body && JSON.stringify(body) });
    if (r.ok && raw) return new Uint8Array(await r.arrayBuffer());
    const text = await r.text(); let j = null; try { j = text ? JSON.parse(text) : null; } catch { /* не JSON */ }
    if (r.ok) return j;
    const m = j?.msg || j?.message || j?.error_description || j?.error || text || `ошибка ${r.status}`;
    throw Object.assign(new CloudError(human(m) || `Облако ответило ошибкой ${r.status}: ${String(m).slice(0, 120)}`, r.status === 401 || /jwt/i.test(m) ? 'auth' : r.status === 404 || /not.?found/i.test(m) ? 'none' : 'server'), { status: r.status });
  } catch (e) {
    if (e instanceof CloudError) throw e;
    throw new CloudError('Нет связи с облаком. Проверьте интернет: всё сохранено на устройстве и отправится позже.', 'net');
  } finally { clearTimeout(t); }
}
const enter = (j, email) => { acc = { email: j.user?.email || email, id: j.user?.id || acc?.id, access: j.access_token, refresh: j.refresh_token, until: Date.now() + (j.expires_in || 3600) * 1000 }; return keep(); };
let turning = null;
/** Пропуск живёт час: меняем заранее. Одновременные запросы ждут одного обмена. */
async function fresh() {
  if (!acc) throw new CloudError('Войдите в аккаунт.', 'auth');
  if (Date.now() < acc.until - 90000) return;
  return turning ??= call('/auth/v1/token?grant_type=refresh_token', { method: 'POST', auth: false, body: { refresh_token: acc.refresh } }).then(j => enter(j)).catch(async e => {
    if (e.kind !== 'net' && e.status < 500) { acc = null; await P.remove(file); throw new CloudError('Вход устарел. Войдите ещё раз.', 'auth'); }
    throw e;
  }).finally(() => { turning = null; });
}
export async function signIn(email, password) { await enter(await call('/auth/v1/token?grant_type=password', { method: 'POST', auth: false, body: { email, password } }), email); return user(); }
/** true — сразу вошли, false — надо подтвердить почту */
export async function signUp(email, password) {
  const j = await call('/auth/v1/signup', { method: 'POST', auth: false, body: { email, password } });
  if (j.access_token) { await enter(j, email); return true; }
  // Повторную регистрацию Supabase не называет ошибкой, а отдаёт пользователя без способов входа.
  if (Array.isArray((j.user || j).identities) && !(j.user || j).identities.length) throw new CloudError('Такой аккаунт уже есть. Нажмите «Войти».');
  return false;
}
export async function signOut() { const a = acc; if (a) await call('/auth/v1/logout?scope=local', { method: 'POST' }).catch(() => {}); acc = null; await P.remove(file).catch(() => {}); }

// ---------- проекты ----------
const at = id => `${TABLE}?id=eq.${encodeURIComponent(id)}`;
export const list = () => call(`${TABLE}?select=id,name,duration,done,total,tried,names,rev,deleted,updated_at&order=updated_at.desc&limit=1000`);
export const get = async id => (await call(`${at(id)}&select=doc,rev,deleted`))[0] || null;
/** Записать, только если с прошлого чтения никто не успел раньше. null — успели, надо объединить заново. */
export async function put(id, row, rev) {
  const body = { ...row, updated_at: new Date().toISOString() }, headers = { Prefer: 'return=representation' };
  if (!rev) { try { return (await call(`${TABLE}?select=rev`, { method: 'POST', headers, body: { ...body, id, rev: 1 } }))[0].rev; } catch (e) { if (e.status === 409) return null; throw e; } }
  return (await call(`${at(id)}&rev=eq.${rev}&select=rev`, { method: 'PATCH', headers, body: { ...body, rev: rev + 1 } }))[0]?.rev ?? null;
}
// ---------- файлы ----------
const path = (id, key) => `dub/${acc.id}/${id}/${key}`;
export async function files(id) {
  await fresh(); const out = new Set();
  for (let offset = 0; ; offset += 1000) { const l = await call(`${FILES}/list/dub`, { method: 'POST', body: { prefix: `${acc.id}/${id}`, limit: 1000, offset, sortBy: { column: 'name', order: 'asc' } } }); for (const f of l) out.add(f.name); if (l.length < 1000) return out; }
}
export const up = async (id, key, data) => { await fresh(); return call(`${FILES}/${path(id, key)}`, { method: 'POST', body: data, headers: { 'x-upsert': 'true', 'Content-Type': 'application/octet-stream' }, timeout: 600000 }); };
export const down = async (id, key) => { await fresh(); return call(`${FILES}/authenticated/${path(id, key)}`, { raw: true, timeout: 600000 }); };
export const del = async (id, keys) => { if (!keys.length) return; await fresh(); for (let i = 0; i < keys.length; i += 500) await call(`${FILES}/dub`, { method: 'DELETE', body: { prefixes: keys.slice(i, i + 500).map(k => `${acc.id}/${id}/${k}`) } }); };

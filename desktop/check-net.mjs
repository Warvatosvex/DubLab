// Проверка того, что зависит от чужих серверов: роли в Википедии и правила доступа Supabase.
import { lookup } from '../app/www/js/cast.js';
import { readFileSync } from 'node:fs';
const say = t => console.log((process.env.GITHUB_ACTIONS ? '::notice::' : '') + t);
for (const [t, ru] of [['Fight.Club.1999.BDRip.1080p', true], ['Бойцовский клуб (1999)', true], ['Бегущий по лезвию 2049 (2017)', true], ['Остров проклятых (2010)', true], ['Dune.2021.1080p.WEB-DL', false], ['Лёд 2018', true], ['sample', true], ['VID_20261230_1200', true]])
  await new Promise(r => setTimeout(r, 6000)), say(`${t}: ` + await lookup(t, ru).then(c => c ? c.slice(0, 7).map(x => x.name).join(', ') : 'не нашлось', e => 'ошибка ' + e.message));
const s = readFileSync(new URL('../app/www/js/cloud.js', import.meta.url), 'utf8'), url = /https:\/\/[a-z]+\.supabase\.co/.exec(s)[0], apikey = /sb_publishable_[\w-]+/.exec(s)[0];
const ask = async (n, p, o = {}) => { const r = await fetch(url + p, { ...o, headers: { apikey, 'Content-Type': 'application/json', ...o.headers } }); say(`${n}: ${r.status} ${(await r.text()).slice(0, 160)}`); return r.status; };
const a = await ask('таблица без входа', '/rest/v1/dub_projects?select=id'), b = await ask('файлы без входа', '/storage/v1/object/list/dub', { method: 'POST', body: '{"prefix":""}' }), c = await ask('чужой пароль', '/auth/v1/token?grant_type=password', { method: 'POST', body: '{"email":"nobody@example.com","password":"wrong-password"}' });
await ask('настройки входа', '/auth/v1/settings');
if (a === 200 || c === 200) { console.log('::error::Данные доступны без входа'); process.exit(1); }

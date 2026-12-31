// Проверка собранного приложения для ПК: node test.mjs [путь к DubLab.exe]
// Открывает ролик, ждёт разбор, записывает реплику, «роняет» окно, возвращается и собирает MP4.
import { _electron as electron } from 'playwright-core';
import { mkdtempSync, readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
const exe = process.argv[2], here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1')), data = mkdtempSync(path.join(tmpdir(), 'dublab-')), sample = path.resolve(here, '../app/android/app/src/androidTest/assets/sample.mp4');
const env = { ...process.env, DUBLAB_DATA: data, DUBLAB_PICK: sample, DUBLAB_SAVE: data }, args = [...(exe ? [] : [here]), '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', ...(process.platform === 'linux' ? ['--no-sandbox'] : [])];
const say = t => console.log(process.env.GITHUB_ACTIONS ? '::notice::' + t : t), t0 = Date.now(), sec = () => ((Date.now() - t0) / 1000).toFixed(0) + ' s';
const start = async () => { const a = await electron.launch({ executablePath: exe, args, env, timeout: 90000 }), w = await a.firstWindow(); w.on('pageerror', e => say('page error: ' + e.message)); return [a, w]; };
const check = (ok, t) => { if (!ok) throw new Error(t); };
let [app, w] = await start();
try {
  await w.click('.new', { timeout: 60000 }); await w.waitForSelector('#editor:not([hidden])', { timeout: 600000 });
  const chips = (await w.innerText('#chips')).replace(/\s+/g, ' '); say(`analysis ${sec()}: ${chips}`); check(/Тимур/.test(chips) && /Лина/.test(chips), 'имена не нашлись');
  check(await w.evaluate(() => document.querySelector('#bgsw').getAttribute('aria-checked')) === 'true', 'фон не отделился');
  await w.click('#start'); await w.click('#sheet .btn.main'); await w.click('.ctl .main'); await w.waitForSelector('.ctl .hot', { timeout: 40000 }); await w.click('.ctl .hot'); await w.waitForTimeout(1500);
  const at = await w.innerText('.cnt'); say(`recorded, then ${at}`); if (process.env.SHOT) await w.screenshot({ path: process.env.SHOT + '1.png' });
  // Аварийное закрытие во время записи следующей реплики
  await w.click('.ctl .main'); await w.waitForFunction(() => /Говорите/.test(document.querySelector('#booth .state')?.textContent), null, { timeout: 20000 }); await w.waitForTimeout(1300);
  process.kill(await app.evaluate(() => process.pid), 'SIGKILL'); await new Promise(r => setTimeout(r, 6000)); [app, w] = await start();
  await w.waitForSelector('text=Запись прервалась', { timeout: 60000 }); check(await w.innerText('.cnt') === at, 'открылась не та реплика'); say('after crash: ' + (await w.innerText('#sheet p')).slice(0, 120)); if (process.env.SHOT) await w.screenshot({ path: process.env.SHOT + '2.png' });
  await w.click('text=Взять то, что записалось'); await w.waitForTimeout(1500); const st = await w.innerText('#saved'); say('status: ' + st); check(/Озвучено 2 \//.test(st), 'записи не на месте'); if (process.env.SHOT) await w.screenshot({ path: process.env.SHOT + '3.png' });
  await w.evaluate(() => document.querySelector('#play').click()); await w.waitForTimeout(700); await w.click('#savebtn'); await w.click('text=/Копия с фильмом/'); await w.click('text=Сохранить на устройство', { timeout: 60000 }); await w.waitForSelector('text=Копия сохранена', { timeout: 60000 });
  const f = readdirSync(data).find(x => x.endsWith('.dublab')); say(`backup ${(statSync(path.join(data, f)).size / 1e6).toFixed(1)} MB`);
  await w.click('#export'); await w.click('#sheet .btn.main'); await w.waitForSelector('text=/Видео (в галерее|готово)/', { timeout: 180000 }); say('export: ' + (await w.innerText('#sheet p')) + ' · ' + sec());
  say('disk: ' + readdirSync(path.join(data, 'files/projects', readdirSync(path.join(data, 'files/projects'))[0])).join(' '));
} catch (e) { console.log((process.env.GITHUB_ACTIONS ? '::error::' : '') + e.message.split('\n')[0] + ' | экран: ' + (await w.evaluate(() => document.body.innerText.slice(0, 500)).catch(() => '')).replace(/\n/g, ' ')); if (process.env.SHOT) await w.screenshot({ path: process.env.SHOT + 'e.png' }).catch(() => {}); process.exitCode = 1; }
await app.close().catch(() => {}); process.exit();

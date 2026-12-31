// DubLab для Windows: то же приложение (app/www) в окне Electron.
// Здесь те же вызовы, что у плагина на Android: файлы, FFmpeg, разбор речи, экспорт.
const { app, BrowserWindow, ipcMain, dialog, shell, session, protocol, utilityProcess, powerSaveBlocker, systemPreferences } = require('electron');
const fs = require('fs'), fsp = fs.promises, path = require('path'), { Readable } = require('stream'), { execFile } = require('child_process');
const { Ff } = require('./analyzer.cjs');

const packed = app.isPackaged, WWW = packed ? path.join(process.resourcesPath, 'www') : path.join(__dirname, '../app/www');
const MODELS = packed ? path.join(process.resourcesPath, 'models') : path.join(__dirname, '../app/android/app/src/main/assets/models');
const FFMPEG = process.env.DUBLAB_FFMPEG || require('ffmpeg-static'), FFPROBE = process.env.DUBLAB_FFPROBE || require('@ffprobe-installer/ffprobe').path;
if (process.env.DUBLAB_DATA) app.setPath('userData', process.env.DUBLAB_DATA);
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, codeCache: true } }]);
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

let win, root;
const emit = (name, data) => { if (win && !win.isDestroyed()) win.webContents.send('dub', name, data); };
function resolve(rel) { const f = path.resolve(root, rel || ''); if (f === root || !f.startsWith(root + path.sep)) throw new Error('Недопустимый путь: ' + rel); return f; }
async function forWrite(rel) { const f = resolve(rel); await fsp.mkdir(path.dirname(f), { recursive: true }); return f; }
const exists = f => fsp.stat(f).then(s => s, () => null);
/** Windows может держать файл открытым ещё мгновение (плеер, антивирус): пробуем несколько раз */
async function stubborn(fn) { for (let i = 0; ; i++) try { return await fn(); } catch (e) { if (i > 12 || !['EBUSY', 'EPERM', 'EACCES'].includes(e.code)) throw e; await new Promise(r => setTimeout(r, 50 + i * 40)); } }
const wipe = f => stubborn(() => fsp.rm(f, { recursive: true, force: true }));
const rename = (a, b) => stubborn(() => fsp.rename(a, b));
async function free() { const s = await fsp.statfs(root); return s.bavail * s.bsize; }

// ---------- файлы для страницы ----------
const MIME = { html: 'text/html; charset=utf-8', js: 'text/javascript', css: 'text/css', woff2: 'font/woff2', mp4: 'video/mp4', m4a: 'audio/mp4', wav: 'audio/wav', jpg: 'image/jpeg', json: 'application/json' };
async function serve(req) {
  const u = new URL(req.url), p = decodeURIComponent(u.pathname), files = p.startsWith('/files/'), base = files ? root : WWW, f = path.resolve(base, files ? p.slice(7) : p === '/' ? 'index.html' : p.slice(1));
  if (!f.startsWith(base + path.sep)) return new Response(null, { status: 403 });
  const st = await exists(f); if (!st?.isFile()) return new Response(null, { status: 404 });
  const head = { 'Content-Type': MIME[f.split('.').pop()] || 'application/octet-stream', 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache' }, r = /^bytes=(\d+)-(\d*)$/.exec(req.headers.get('range') || '');
  let a = 0, b = st.size - 1;
  if (r) { a = +r[1]; if (r[2]) b = Math.min(b, +r[2]); if (a > b) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${st.size}` } }); head['Content-Range'] = `bytes ${a}-${b}/${st.size}`; }
  head['Content-Length'] = String(Math.max(0, b - a + 1));
  return new Response(st.size ? Readable.toWeb(fs.createReadStream(f, { start: a, end: b })) : null, { status: r ? 206 : 200, headers: head });
}

// ---------- долгая работа ----------
const jobs = new Map(); // вид+id → { stop, p, done }
let awake = null;
function busyChanged() { if (jobs.size && awake == null) awake = powerSaveBlocker.start('prevent-app-suspension'); if (!jobs.size && awake != null) { powerSaveBlocker.stop(awake); awake = null; } if (win && !win.isDestroyed()) win.setProgressBar(jobs.size ? Math.max(0.01, [...jobs.values()][0].p) : -1); }
function job(kind, id, start) {
  const key = kind + id; if (jobs.has(key)) return;
  const j = { p: 0, stopped: false }; jobs.set(key, j); let shown = -1;
  const progress = p => { j.p = p; if (p - shown > 0.001 || p === 1) { shown = p; emit(kind, { id, status: 'run', p }); busyChanged(); } };
  j.done = Promise.resolve().then(() => start(j, progress)).then(ok => ok ? { status: 'done' } : { status: 'stopped' }, e => { console.error(e); return j.stopped ? { status: 'stopped' } : { status: 'error', error: e.message }; })
    .then(r => { jobs.delete(key); busyChanged(); emit(kind, { id, p: 1, ...r }); });
}
const analyze = o => (j, progress) => new Promise((ok, no) => {
  const c = utilityProcess.fork(path.join(__dirname, 'analyzer.cjs'), [], { serviceName: 'DubLab: разбор' }); let end = null;
  j.stop = () => { j.stopped = true; c.postMessage({ stop: true }); };
  c.on('message', m => { if (m.end) end = m; else progress(m.p); });
  c.on('exit', () => end?.end === 'done' ? ok(true) : end?.end === 'stopped' || j.stopped ? ok(false) : no(new Error(end?.error || 'Процесс разбора закрылся неожиданно. Откройте проект ещё раз: работа продолжится с того же места.')));
  c.postMessage(o);
});
const build = o => async (j, progress) => {
  const steps = JSON.parse(o.steps), all = steps.reduce((a, s) => a + s.weight, 0), dir = path.join(app.getPath('videos'), 'DubLab'), ff = new Ff(FFMPEG); let done = 0;
  j.stop = () => { j.stopped = true; ff.stop(); };
  const need = (await fsp.stat(resolve(o.video))).size + o.duration * 140000 + 2e8; if (await free() < need) throw new Error(`Мало места на диске: нужно около ${Math.ceil(need / 1e9)} ГБ.`);
  await fsp.mkdir(dir, { recursive: true }); let out = path.join(dir, o.name); for (let n = 2; await exists(out); n++) out = path.join(dir, o.name.replace(/\.mp4$/, ` ${n}.mp4`));
  const part = out.replace(/\.mp4$/, '.part.mp4');
  try {
    for (const s of steps) { if (j.stopped) return false; await ff.run(s.args.map(a => a === '@OUT@' ? part : a), s.duration, p => progress((done + s.weight * p) / all)); done += s.weight; progress(done / all); }
    await rename(part, out); j.out = out; return true;
  } finally { await wipe(resolve(o.tmp)).catch(() => {}); await wipe(part).catch(() => {}); }
};

// ---------- вызовы страницы ----------
let opened = null;
const packFrom = argv => argv.slice(1).find(a => /\.(dubpack|dublab)$/i.test(a) && fs.existsSync(a)) || null;
async function copy(from, to, id) { // с процентом: фильм копируется минутами
  const size = (await fsp.stat(from)).size; let n = 0, last = 0;
  await require('stream/promises').pipeline(fs.createReadStream(from, { highWaterMark: 1 << 20 }), async function* (src) { for await (const b of src) { n += b.length; if (n - last > size / 100) { last = n; emit('progress', { id, p: n / size }); } yield b; } }, fs.createWriteStream(to));
}
const api = {
  info: async () => ({ root, free: await free() }),
  async writeFile({ path: p, data, append }) {
    const f = await forWrite(p), out = append ? f : f + '.tmp', h = await fsp.open(out, append ? 'a' : 'w');
    try { await h.writeFile(Buffer.from(data, 'base64')); await h.sync(); } finally { await h.close(); }
    if (!append) await rename(out, f); return {};
  },
  async readFile({ path: p, from, len }) { const h = await fsp.open(resolve(p)); try { const b = Buffer.alloc(len), { bytesRead } = await h.read(b, 0, len, from); return { data: b.subarray(0, bytesRead).toString('base64') }; } finally { await h.close(); } },
  async exists({ path: p }) { const s = await exists(resolve(p)); return { exists: !!s, size: s?.size || 0 }; },
  async remove({ path: p }) { await wipe(resolve(p)); return {}; },
  async move({ from, to }) { await rename(resolve(from), await forWrite(to)); return {}; },
  async list({ path: p }) {
    const files = [], walk = async (f, rel) => { for (const k of await fsp.readdir(f, { withFileTypes: true }).catch(() => [])) { if (k.isDirectory()) await walk(path.join(f, k.name), `${rel}/${k.name}`); else files.push({ path: `${rel}/${k.name}`, size: (await fsp.stat(path.join(f, k.name))).size }); } };
    await walk(resolve(p), p); return { files };
  },
  async tidy({ keep }) {
    const lost = [], dir = path.join(root, 'projects');
    for (const d of await fsp.readdir(dir).catch(() => [])) { if (keep.includes(d)) continue; if (await exists(path.join(dir, d, 'project.json')) || await exists(path.join(dir, d, 'project.bak.json'))) lost.push(d); else await wipe(path.join(dir, d)); }
    return { lost };
  },
  async peaks({ raw, out, rate }) {
    const f = resolve(raw), win = rate / 100 | 0, w = fs.createWriteStream(await forWrite(out)); let rest = Buffer.alloc(0);
    for await (const c of fs.createReadStream(f, { highWaterMark: 1 << 20 })) {
      const b = Buffer.concat([rest, c]), n = Math.floor(b.length / 2 / win), o = Buffer.alloc(n);
      for (let i = 0; i < n; i++) { let m = 0; for (let k = 0; k < win; k++) m = Math.max(m, Math.abs(b.readInt16LE((i * win + k) * 2))); o[i] = Math.min(255, m * 255 / 32768 | 0); }
      rest = b.subarray(n * win * 2); if (!w.write(o)) await new Promise(r => w.once('drain', r));
    }
    await new Promise((ok, no) => { w.on('error', no); w.end(ok); }); await wipe(f); return {};
  },
  async pickFile({ dest, types }) {
    const video = types?.some(t => t.startsWith('video/')) && !types.some(t => t.startsWith('audio/')), audio = types?.some(t => t.startsWith('audio/'));
    const filters = [...(video ? [{ name: 'Видео', extensions: ['mp4', 'mkv', 'mov', 'm4v', 'webm', 'avi', 'ts'] }] : audio ? [{ name: 'Звук и видео', extensions: ['mp3', 'wav', 'm4a', 'ogg', 'flac', 'aac', 'mp4'] }] : []), { name: 'Все файлы', extensions: ['*'] }];
    const f = process.env.DUBLAB_PICK || (await dialog.showOpenDialog(win, { properties: ['openFile'], filters })).filePaths[0]; if (!f) return { cancelled: true };
    const size = (await fsp.stat(f)).size, need = size + 6e8; if (need > await free()) throw new Error(`Мало места: нужно около ${Math.ceil(need / 1e9)} ГБ.`);
    await copy(f, await forWrite(dest), 'pick'); return { name: path.basename(f), size };
  },
  async ffmpeg({ id, args, duration }) {
    await new Ff(FFMPEG).run(args.filter(x => x !== '-y' && x !== '-hide_banner'), duration, p => emit('progress', { id, p })); return {};
  },
  async lightCopy({ id, path: p, out, w, h, bitrate, duration }) { await new Ff(FFMPEG).run(['-i', resolve(p), '-map', '0:v:0', '-an', '-vf', `fps=24:start_time=0,scale=${w}:${h}`, '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-b:v', String(bitrate), '-g', '48', await forWrite(out)], duration, x => emit('progress', { id, p: x })); return {}; },
  probe: ({ path: p }) => new Promise((ok, no) => execFile(FFPROBE, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', resolve(p)], { maxBuffer: 1 << 24, windowsHide: true }, (e, out) => e ? no(new Error('Файл не похож на видео или повреждён')) : ok({ json: out }))),
  async analyze(a) { job('analysis', a.id, analyze({ dir: resolve(a.dir), video: resolve(a.video), duration: a.duration, lang: a.lang, models: MODELS, ffmpeg: FFMPEG })); return {}; },
  async exportStart(a) { job('export', a.id, build(a)); return {}; },
  async workCancel({ kind, id }) { const j = jobs.get(kind + id); if (j) { j.stopped = true; j.stop?.(); await j.done; } return {}; },
  async workPercent({ kind, id }) { const j = jobs.get(kind + id); return { percent: j ? Math.floor(j.p * 100) : -1 }; },
  async saveAs({ path: p, name }) { const r = process.env.DUBLAB_SAVE ? { filePath: path.join(process.env.DUBLAB_SAVE, name) } : await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath('documents'), name) }); if (!r.filePath) return { saved: false }; await copy(resolve(p), r.filePath, 'save'); return { saved: true }; },
  async share({ path: p, name }) { return api.saveAs({ path: p, name }); },
  async showVideos() { shell.openPath(path.join(app.getPath('videos'), 'DubLab')); return {}; },
  async openSettings() { shell.openExternal(process.platform === 'win32' ? 'ms-settings:privacy-microphone' : 'https://support.google.com/chrome/answer/2693767'); return {}; },
  async incoming({ dest, peek }) { if (!opened) return {}; if (peek) return { name: 'file' }; const f = opened; opened = null; await copy(f, await forWrite(dest), 'incoming'); return { name: path.basename(f) }; },
  async keepAwake() { return {}; },
};
ipcMain.handle('dub', async (e, name, args) => { try { if (!Object.hasOwn(api, name)) throw new Error('Нет такого вызова: ' + name); return { ok: await api[name](args || {}) }; } catch (x) { return { error: x.message, code: x.code }; } });

// ---------- окно ----------
if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', (e, argv) => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } const f = packFrom(argv); if (f) { opened = f; emit('incoming', {}); } });
app.whenReady().then(async () => {
  root = path.join(app.getPath('userData'), 'files'); fs.mkdirSync(root, { recursive: true }); opened = packFrom(process.argv);
  protocol.handle('app', r => serve(r).catch(e => { console.error(e); return new Response(null, { status: 500 }); }));
  session.defaultSession.setPermissionRequestHandler((w, p, ok) => ok(['media', 'clipboard-sanitized-write', 'clipboard-read'].includes(p)));
  session.defaultSession.setPermissionCheckHandler((w, p) => p !== 'media' || process.platform !== 'win32' || systemPreferences.getMediaAccessStatus('microphone') !== 'denied');
  win = new BrowserWindow({ width: 760, height: 940, minWidth: 420, minHeight: 600, backgroundColor: '#16181d', autoHideMenuBar: true, title: 'DubLab', webPreferences: { preload: path.join(__dirname, 'preload.cjs'), backgroundThrottling: false } });
  win.removeMenu(); win.webContents.setWindowOpenHandler(() => ({ action: 'deny' })); win.webContents.on('will-navigate', (e, u) => { if (!u.startsWith('app://')) e.preventDefault(); });
  // Закрытие посреди работы: разбор продолжится при следующем запуске, экспорт пришлось бы начинать заново.
  win.on('close', e => { if (![...jobs.keys()].some(k => k.startsWith('export')) || process.env.DUBLAB_DATA) return; if (dialog.showMessageBoxSync(win, { type: 'question', buttons: ['Продолжить сборку', 'Закрыть'], defaultId: 0, cancelId: 0, message: 'Видео ещё собирается', detail: 'Если закрыть DubLab, сборку придётся начать заново. Записи сохранены.' }) === 0) e.preventDefault(); });
  win.loadURL('app://dublab/');
});
let leaving = false;
app.on('window-all-closed', () => app.quit());
app.on('before-quit', e => { if (leaving || !jobs.size) return; e.preventDefault(); leaving = true; for (const j of jobs.values()) j.stop?.(); Promise.race([Promise.all([...jobs.values()].map(j => j.done)), new Promise(r => setTimeout(r, 6000))]).then(() => app.quit()); });

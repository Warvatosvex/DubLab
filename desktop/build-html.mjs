// Одна страница без сервера: весь код, стили, шрифты и рабочий поток внутри DubLab.html.
import { build } from 'esbuild';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
const www = new URL('../app/www/', import.meta.url), rd = f => readFileSync(new URL(f, www)), here = new URL('.', import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1');
const run = o => build({ bundle: true, format: 'iife', minify: true, target: 'es2022', write: false, charset: 'utf8', legalComments: 'inline', nodePaths: [here + 'node_modules'], logLevel: 'error', ...o }).then(r => r.outputFiles[0].text);
const dir = decodeURIComponent(www.pathname).replace(/^\/([A-Z]:)/, '$1');
const worker = await run({ entryPoints: [dir + 'js/voices-worker.js'] });
const js = await run({ entryPoints: [dir + 'js/app.js'], plugins: [{ name: 'worker', setup(b) { b.onLoad({ filter: /analysis\.js$/ }, a => { const s = readFileSync(a.path, 'utf8'), k = "new Worker(new URL('./voices-worker.js', import.meta.url), { type: 'module' })"; if (!s.includes(k)) throw new Error('Не нашёл запуск рабочего потока'); return { contents: s.replace(k, () => `new Worker(URL.createObjectURL(new Blob([${JSON.stringify(worker)}], { type: 'text/javascript' })))`) }; }); } }] });
const css = rd('css/app.css').toString().replace(/url\(\.\.\/(fonts\/[^)]+)\)/g, (m, f) => `url(data:font/woff2;base64,${rd(f).toString('base64')})`);
const html = rd('index.html').toString().replace(/<link rel="stylesheet"[^>]*>/, () => `<style>${css}</style>`).replace(/<script src="js\/vendor[^<]*<\/script>\s*/, '').replace(/<script type="module"[^<]*<\/script>/, () => `<script>${js.replaceAll('</script', '<\\/script')}</script>`);
if (/src="js\/|href="css\//.test(html)) throw new Error('Остались внешние ссылки');
mkdirSync(new URL('dist/', import.meta.url), { recursive: true }); writeFileSync(new URL('dist/DubLab.html', import.meta.url), html);
console.log('dist/DubLab.html', (html.length / 1e6).toFixed(1) + ' МБ');

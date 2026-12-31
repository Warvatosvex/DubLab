package app.dublab.studio;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import android.content.Context;
import android.database.Cursor;
import android.provider.MediaStore;
import android.util.Log;
import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import androidx.test.rule.GrantPermissionRule;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Rule;
import org.junit.Test;
import org.junit.runner.RunWith;

/** Проверка на эмуляторе: 72-секундная сцена с тремя голосами и музыкой. Сеть нужна только проверке комнаты. */
@RunWith(AndroidJUnit4.class)
public class DeviceTest {
    @Rule
    public GrantPermissionRule mic = GrantPermissionRule.grant(android.Manifest.permission.RECORD_AUDIO);

    private final Context ctx = InstrumentationRegistry.getInstrumentation().getTargetContext();

    private static void say(String s) {
        Log.i("DubLabTest", s);
    }

    private File sample(String path) throws Exception {
        File f = new File(ctx.getFilesDir(), path);
        f.getParentFile().mkdirs();
        try (InputStream in = InstrumentationRegistry.getInstrumentation().getContext().getAssets().open("sample.mp4"); OutputStream out = new FileOutputStream(f)) {
            byte[] b = new byte[65536];
            for (int n; (n = in.read(b)) > 0; ) out.write(b, 0, n);
        }
        return f;
    }

    private static JSONObject json(File f) throws Exception {
        return new JSONObject(new String(Files.readAllBytes(f.toPath()), StandardCharsets.UTF_8));
    }

    private static void ff(String... args) throws Exception {
        new Ff().run(args);
    }

    private static double seconds(File f) throws Exception {
        android.media.MediaMetadataRetriever r = new android.media.MediaMetadataRetriever();
        r.setDataSource(f.getPath());
        double d = Long.parseLong(r.extractMetadata(android.media.MediaMetadataRetriever.METADATA_KEY_DURATION)) / 1000.0;
        r.release();
        return d;
    }

    private static long memory() {
        android.os.Debug.MemoryInfo m = new android.os.Debug.MemoryInfo();
        android.os.Debug.getMemoryInfo(m);
        return m.getTotalPss() / 1024;
    }

    /** Шесть минут: стык пятиминутных кусков, остановка на середине и продолжение без потерь и дублей. */
    @Test
    public void resumesAfterStop() throws Exception {
        File one = sample("resume/one.mp4"), dir = one.getParentFile(), video = new File(dir, "video.mp4");
        ff("-stream_loop", "4", "-i", one.getPath(), "-c", "copy", "-t", "355", video.getPath());
        Analyzer first = new Analyzer(ctx, dir, video, 355, "auto");
        assertFalse(first.run(p -> {
            if (p > 0.55) first.stop();
        }));
        first.close();
        JSONObject half = json(new File(dir, "analysis.json"));
        long[] peak = {0};
        double[] from = {-1};
        long t = System.nanoTime();
        try (Analyzer second = new Analyzer(ctx, dir, video, 355, "auto")) {
            assertTrue(second.run(p -> {
                if (from[0] < 0) from[0] = p;
                peak[0] = Math.max(peak[0], memory());
            }));
        }
        JSONObject st = json(new File(dir, "analysis.json"));
        List<String> rows = Files.readAllLines(new File(dir, "lines.jsonl").toPath());
        say("resume: chunk " + half.getInt("chunk") + ", lines " + half.getInt("count") + " -> " + rows.size() + ", continued from " + Math.round(from[0] * 100) + "%, tail " + (System.nanoTime() - t) / 1000000 + " ms, memory " + peak[0] + " MB");
        assertEquals(rows.size(), st.getInt("count"));
        assertTrue(from[0] > 0.4 && rows.size() > 100 && rows.size() < 145);
        double prev = 0;
        int goats = 0;
        for (String r : rows) {
            JSONObject l = new JSONObject(r);
            assertTrue("реплики идут по порядку: " + r.substring(0, 60), l.getDouble("t0") >= prev - 0.05);
            prev = l.getDouble("t0");
            if (l.getString("text").contains("сидит на крыше")) goats++;
        }
        assertEquals("фраза про козу звучит один раз в каждом из пяти повторов", 5, goats);
        for (String track : new String[] {"bg", "vocals"}) {
            assertEquals(355, seconds(new File(dir, track + ".m4a")), 0.1);
            assertEquals(35500, new File(dir, "peaks-" + track + ".bin").length(), 2);
        }
        assertFalse(new File(dir, "parts").exists());
        Exporter.wipe(dir);
    }

    /** Файл тяжелее 2 ГБ: страница получает байты из самого конца. */
    @Test
    public void servesHugeFile() throws Exception {
        File f = new File(ctx.getFilesDir(), "huge.mp4");
        long at = 2_900_000_000L;
        try (java.io.RandomAccessFile r = new java.io.RandomAccessFile(f, "rw")) {
            r.setLength(3_000_000_000L);
            r.seek(at);
            r.write("КОЗА".getBytes(StandardCharsets.UTF_8));
        }
        try (ActivityScenario<MainActivity> a = ActivityScenario.launch(MainActivity.class)) {
            until(a, "главный экран", "document.querySelector('.new') && window.dublabImport", 60);
            js(a, "window.__r = null; fetch(Capacitor.convertFileSrc('" + f.getPath() + "'), {headers: {Range: 'bytes=" + at + "-" + (at + 7) + "'}}).then(async r => { const d = r.body.getReader(), x = await d.read(); d.cancel(); window.__r = r.status + ' ' + new TextDecoder().decode(x.value.slice(0, 8)) + ' ' + r.headers.get('content-range'); }).catch(e => { window.__r = String(e); })");
            until(a, "ответ", "window.__r", 60);
            say("ranges: " + probe(a, f, 100) + " | " + probe(a, f, 1_500_000_000L) + " | " + probe(a, f, 2_200_000_000L) + " | small " + probe(a, sample("small.mp4"), 1000));
            String r = js(a, "window.__r");
            say("huge: " + r);
            assertTrue(r, r.contains("206 КОЗА") && r.contains("/3000000000"));
        } finally {
            f.delete();
        }
    }

    private String probe(ActivityScenario<MainActivity> a, File f, long at) throws Exception {
        js(a, "window.__p = null; fetch(Capacitor.convertFileSrc('" + f.getPath() + "'), {headers: {Range: 'bytes=" + at + "-" + (at + 7) + "'}}).then(async r => { window.__p = r.status + ' ' + (await r.arrayBuffer()).byteLength; }).catch(e => { window.__p = String(e); })");
        until(a, "проба", "window.__p", 30);
        return at + " -> " + js(a, "window.__p");
    }

    /** Плеер перематывает фильм, у которого данные лежат дальше 2 ГБ. */
    @Test
    public void playsBeyondTwoGigabytes() throws Exception {
        File dir = new File(ctx.getFilesDir(), "big"), one = sample("big/one.mp4"), big = new File(dir, "big.mp4");
        // Настоящий фильм такого веса на эмуляторе не собрать: между оглавлением и данными ставим
        // пустой блок на 2,3 ГБ и сдвигаем на него адреса кадров (таблицы stco).
        byte[] src = Files.readAllBytes(one.toPath());
        long hole = 2_300_000_000L;
        java.nio.ByteBuffer b = java.nio.ByteBuffer.wrap(src);
        int head = b.getInt(0) + b.getInt(b.getInt(0));
        for (int i = 0; i < head - 12; i++) if (b.getInt(i) == 0x7374636f) {
            for (int k = 0, n = b.getInt(i + 8); k < n; k++) b.putInt(i + 12 + k * 4, (int) (b.getInt(i + 12 + k * 4) + hole));
        }
        try (java.io.RandomAccessFile w = new java.io.RandomAccessFile(big, "rw")) {
            w.write(src, 0, head);
            w.writeInt((int) hole);
            w.write("free".getBytes(StandardCharsets.US_ASCII));
            w.seek(head + hole);
            w.write(src, head, src.length - head);
        }
        try (ActivityScenario<MainActivity> a = ActivityScenario.launch(MainActivity.class)) {
            until(a, "страница", "window.dublabImport", 60);
            js(a, "window.__v = null; { const v = document.createElement('video'); v.muted = true; v.onerror = () => { window.__v = 'error ' + v.error.message; }; v.onloadedmetadata = () => { v.currentTime = 60; }; v.onseeked = () => { window.__v = 'ok ' + v.currentTime + ' of ' + v.duration + ' ready ' + v.readyState; }; v.src = Capacitor.convertFileSrc('" + big.getPath() + "'); }");
            until(a, "перемотка", "window.__v", 60);
            String v = js(a, "window.__v");
            say("player beyond 2 GB: " + v);
            assertTrue(v, v.contains("ok 60"));
        } finally {
            Exporter.wipe(dir);
        }
    }

    /** Трёхчасовой фильм: открыть, прокрутить, собрать свёрнутым приложением. */
    @Test
    public void threeHours() throws Exception {
        File one = sample("projects/long/one.mp4"), dir = one.getParentFile();
        String d = "10800";
        ff("-stream_loop", "155", "-i", one.getPath(), "-c", "copy", "-t", d, "-movflags", "+faststart", new File(dir, "video.mp4").getPath());
        ff("-i", new File(dir, "video.mp4").getPath(), "-vn", "-c", "copy", new File(dir, "bg.m4a").getPath());
        Files.copy(new File(dir, "bg.m4a").toPath(), new File(dir, "vocals.m4a").toPath());
        ff("-f", "lavfi", "-i", "sine=1500:r=48000:d=2", new File(dir, "take.wav").getPath());
        one.delete();
        byte[] pk = new byte[1080000];
        for (int i = 0; i < pk.length; i++) pk[i] = (byte) (Math.abs(Math.sin(i / 40.0)) * 200);
        for (String n : new String[] {"mix", "bg", "vocals"}) Files.write(new File(dir, "peaks-" + n + ".bin").toPath(), pk);
        JSONArray segs = new JSONArray();
        for (int i = 0; i < 3750; i++) {
            JSONObject s = new JSONObject().put("id", "s" + i).put("t0", 2 + i * 2.87).put("t1", 4 + i * 2.87).put("text", "Реплика фильма, которую надо озвучить").put("ch", "c" + i % 9).put("dub", true);
            s.put("take", i % 4 == 0 ? new JSONObject().put("path", "projects/long/take.wav").put("offset", 0).put("dur", 2).put("gain", 1).put("peaks", "QEBAQEBA") : JSONObject.NULL);
            segs.put(s);
        }
        JSONArray cs = new JSONArray();
        for (int i = 0; i < 9; i++) cs.put(new JSONObject().put("id", "c" + i).put("name", "Герой" + (char) ('А' + i)).put("color", "#4fb8ff"));
        JSONObject p = new JSONObject().put("v", 1).put("ver", 4).put("id", "long").put("name", "Длинный фильм").put("duration", 10800).put("hasAudio", true).put("stems", true)
            .put("video", "projects/long/video.mp4").put("characters", cs).put("segs", segs).put("sfx", new JSONArray())
            .put("an", new JSONObject().put("status", "done").put("ver", 4)).put("mix", new JSONObject().put("bg", 1).put("bgOn", true).put("voice", 1).put("duck", 0.15));
        Files.write(new File(dir, "project.json").toPath(), p.toString().getBytes(StandardCharsets.UTF_8));
        File index = new File(ctx.getFilesDir(), "index.json");
        Files.write(index.toPath(), new JSONArray().put(new JSONObject().put("id", "long").put("name", "Длинный фильм").put("duration", 10800).put("updated", 1).put("lines", 3750).put("dubbed", 938).put("names", new JSONArray())).toString().getBytes(StandardCharsets.UTF_8));
        try (ActivityScenario<MainActivity> a = ActivityScenario.launch(MainActivity.class)) {
            until(a, "проект в списке", "document.querySelector('.proj')", 60);
            long t = System.nanoTime();
            js(a, "document.querySelector('.proj button').click()");
            until(a, "редактор", "!document.querySelector('#editor').hidden && document.querySelector('.ln')", 60);
            say("3h editor in " + (System.nanoTime() - t) / 1000000 + " ms, rows " + js(a, "document.querySelectorAll('.ln').length"));
            js(a, "const v = document.querySelector('#video'); v.currentTime = 10500; window.__v = null; v.addEventListener('seeked', () => { window.__v = v.currentTime + ' ready ' + v.readyState; }, { once: true })");
            until(a, "перемотка в конец фильма", "window.__v", 60);
            say("3h seek: " + js(a, "window.__v"));
            js(a, "window.__f = null; (async () => { const w = document.querySelector('#work'), f = []; let last = performance.now(); for (let i = 0; i < 120; i++) { w.scrollTop = w.scrollHeight * i / 120; await new Promise(requestAnimationFrame); const n = performance.now(); f.push(n - last); last = n; } f.sort((a, b) => a - b); window.__f = 'p50 ' + f[60].toFixed(0) + ' p95 ' + f[114].toFixed(0) + ' ms, rows ' + document.querySelectorAll('.ln').length; })()");
            until(a, "прокрутка", "window.__f", 60);
            say("3h scroll: " + js(a, "window.__f"));
            t = System.nanoTime();
            js(a, "document.querySelector('#export').click()");
            until(a, "окно экспорта", "document.querySelector('#sheet .btn.main')", 10);
            js(a, "document.querySelector('#sheet .btn.main').click()");
            until(a, "экспорт пошёл", "/Экспорт [1-9]/.test(document.querySelector('#export').textContent)", 120);
            a.moveToState(androidx.lifecycle.Lifecycle.State.CREATED); // приложение свернули
            long peak = 0;
            for (int i = 0; i < 1500 && WorkService.busy(WorkService.EXPORT, "long"); i++) {
                peak = Math.max(peak, memory());
                Thread.sleep(1000);
            }
            assertFalse("экспорт закончился в фоне", WorkService.busy(WorkService.EXPORT, "long"));
            say("3h export in " + (System.nanoTime() - t) / 1000000000 + " s, memory " + peak + " MB, " + gallery("Длинный фильм", 10800000));
            a.moveToState(androidx.lifecycle.Lifecycle.State.RESUMED);
            assertFalse(new File(dir, "mix").exists());
        } finally {
            Exporter.wipe(dir);
            index.delete();
        }
    }

    private String gallery(String name, long ms) {
        try (Cursor c = ctx.getContentResolver().query(MediaStore.Video.Media.EXTERNAL_CONTENT_URI,
                new String[] {MediaStore.Video.Media.DISPLAY_NAME, MediaStore.Video.Media.DURATION, MediaStore.Video.Media.SIZE},
                MediaStore.Video.Media.DISPLAY_NAME + " LIKE ?", new String[] {name + "%"}, null)) {
            assertTrue("ролик есть в галерее", c.moveToFirst());
            assertTrue("длина " + c.getLong(1), Math.abs(c.getLong(1) - ms) < 700);
            return "gallery: " + c.getString(0) + ", " + c.getLong(1) + " ms, " + c.getLong(2) + " bytes";
        }
    }

    private String js(ActivityScenario<MainActivity> a, String code) throws Exception {
        String[] r = new String[1];
        CountDownLatch l = new CountDownLatch(1);
        a.onActivity(x -> x.getBridge().getWebView().evaluateJavascript(code, v -> {
            r[0] = v;
            l.countDown();
        }));
        l.await(20, TimeUnit.SECONDS);
        return r[0];
    }

    private void until(ActivityScenario<MainActivity> a, String what, String code, int seconds) throws Exception {
        for (int i = 0; i < seconds * 2; i++) {
            if ("true".equals(js(a, "!!(" + code + ")"))) return;
            Thread.sleep(500);
        }
        throw new AssertionError("Не дождались: " + what + ". Экран: " + js(a, "document.body.innerText.slice(0,600)"));
    }

    /** Комната на настоящем Android: публичные релеи, прямое соединение, ход, копия сцены для друга. */
    @Test
    public void friendRoom() throws Exception {
        File dir = sample("projects/duo/video.mp4").getParentFile();
        JSONArray cs = new JSONArray(), segs = new JSONArray();
        String[] names = {"Лина", "Тимур", "Степан"};
        for (int i = 0; i < 3; i++) cs.put(new JSONObject().put("id", "c" + i).put("name", names[i]).put("color", "#4fb8ff"));
        for (int i = 0; i < 12; i++) segs.put(new JSONObject().put("id", "s" + i).put("t0", 2 + i * 5).put("t1", 5 + i * 5).put("text", "Реплика " + i).put("ch", "c" + i % 3).put("dub", true).put("take", JSONObject.NULL));
        JSONObject p = new JSONObject().put("v", 1).put("ver", 4).put("id", "duo").put("name", "Сцена на двоих").put("duration", 72.25).put("hasAudio", true).put("stems", false)
            .put("video", "projects/duo/video.mp4").put("characters", cs).put("segs", segs).put("sfx", new JSONArray())
            .put("an", new JSONObject().put("status", "done").put("ver", 4)).put("mix", new JSONObject().put("bg", 1).put("bgOn", true).put("voice", 1).put("duck", 0.15));
        Files.write(new File(dir, "project.json").toPath(), p.toString().getBytes(StandardCharsets.UTF_8));
        Files.write(new File(dir, "peaks-mix.bin").toPath(), new byte[7225]);
        File index = new File(ctx.getFilesDir(), "index.json");
        Files.write(index.toPath(), new JSONArray().put(new JSONObject().put("id", "duo").put("name", "Сцена на двоих").put("duration", 72.25).put("updated", 1).put("lines", 12).put("dubbed", 0).put("names", new JSONArray())).toString().getBytes(StandardCharsets.UTF_8));
        try (ActivityScenario<MainActivity> a = ActivityScenario.launch(MainActivity.class)) {
            until(a, "проект в списке", "document.querySelector('.proj')", 60);
            js(a, "document.querySelector('.proj button').click()");
            until(a, "редактор", "!document.querySelector('#editor').hidden", 60);
            js(a, "document.querySelector('#duo').click(); document.querySelector('#sheet .card .main').click()");
            until(a, "код комнаты", "document.querySelector('.big')", 20);
            // Друг — вторая сторона в той же странице, но связь идёт через настоящие релеи.
            js(a, "window.G = { hello: null, n: 0 }; (async () => { const L = await import('https://localhost/js/link.js'); const l = G.l = new L.Link({ role: 'guest', code: L.cleanCode(document.querySelector('.big').textContent), keys: await L.newKeys(), info: () => ({ nick: 'Олег' }), onPeer: () => { G.met = true; }, onMessage: (m, b) => { if (m.t === 'hello') G.hello = m; if (m.t === 'data') { G.n += b.length; G.size = m.size; } } }); G.beat = setInterval(() => l.send({ t: 'hello', nick: 'Олег', rows: 1 }, null, true), 2000); })().catch(e => { G.err = String(e); })");
            try {
                until(a, "друг вошёл", "G.met && document.querySelector('.turn.my')", 90);
            } finally {
                say("relays: " + js(a, "G.err || G.l?.relay?.all.map(s => s.url.split('/')[2] + ' ' + s.ready).join(', ')"));
            }
            js(a, "document.querySelector('#room .cast button').click(); document.querySelector('#room footer .main').click()");
            until(a, "ход перешёл к другу", "G.hello && G.hello.draft.turn === 'guest' && /Ход: Олег/.test(document.querySelector('.turn').textContent)", 30);
            js(a, "G.l.send({ t: 'pick', ids: ['c1', 'c2'], rev: G.hello.draft.rev }, null, true)");
            until(a, "роли распределены", "/Роли распределены/.test(document.querySelector('.turn').textContent)", 30);
            until(a, "звук и картинка для друга готовы", "G.hello.files.sound?.size && (G.hello.files.picture?.size || G.hello.files.picture?.error)", 120);
            say("friend copy: " + js(a, "JSON.stringify(G.hello.files)"));
            assertEquals("аппаратный кодек сделал лёгкую копию", "true", js(a, "!!G.hello.files.picture.size"));
            // Картинка настоящая: плеер показывает кадр из середины, и он не чёрный.
            File pic = null;
            for (File x : new File(dir, "share").listFiles()) if (x.getName().startsWith("picture")) pic = x;
            js(a, "window.__v = null; { const v = document.createElement('video'); v.muted = true; v.onerror = () => { window.__v = 'error ' + v.error.message; }; v.onloadedmetadata = () => { v.currentTime = 40; }; v.onseeked = () => { const c = document.createElement('canvas'); c.width = 32; c.height = 18; const g = c.getContext('2d'); g.drawImage(v, 0, 0, 32, 18); let s = 0; for (const x of g.getImageData(0, 0, 32, 18).data) s += x; window.__v = v.videoWidth + 'x' + v.videoHeight + ' ' + v.duration.toFixed(1) + ' s, light ' + Math.round(s / (32 * 18 * 4)); }; v.src = Capacitor.convertFileSrc('" + pic.getPath() + "'); }");
            until(a, "кадр лёгкой копии", "window.__v", 60);
            String shown = js(a, "window.__v");
            say("friend picture: " + pic.length() + " bytes, " + shown);
            assertTrue(shown, shown.contains("432x240 72") && !shown.contains("light 64"));
            js(a, "G.l.send({ t: 'get', q: 1, k: 'sound', from: 0 })");
            until(a, "кусок звука дошёл", "G.n === 48000 || G.n === G.size", 30);
            int direct = 0;
            for (int i = 0; i < 60 && direct == 0; i++) {
                if ("true".equals(js(a, "!!G.l.direct"))) direct = i + 1;
                Thread.sleep(500);
            }
            say("friend room ok, direct link: " + (direct > 0 ? "yes" : "no") + ", status: " + js(a, "document.querySelector('.title2').textContent"));
            js(a, "document.querySelector('#room footer .main').click()");
            until(a, "редактор со статусами", "/Озвучивает Олег/.test(document.querySelector('#lines').textContent) && /Ваша реплика/.test(document.querySelector('#lines').textContent)", 20);
            js(a, "clearInterval(G.beat); G.l.close()");
        } finally {
            Exporter.wipe(dir);
            index.delete();
        }
    }

    /** Весь путь: видео → реплики с именами → запись → MP4 в галерее. */
    @Test
    public void wholePath() throws Exception {
        try (ActivityScenario<MainActivity> a = ActivityScenario.launch(MainActivity.class)) {
            until(a, "главный экран", "document.querySelector('.new') && window.dublabImport", 60);
            sample("projects/test/source"); // после запуска: папки без проекта приложение на старте убирает
            long t = System.nanoTime();
            js(a, "dublabImport('test','Коза на крыше.mp4')");
            until(a, "экран обработки", "!document.querySelector('#process').hidden", 30);
            StringBuilder seen = new StringBuilder();
            int last = -1;
            for (int i = 0; i < 4000 && !"true".equals(js(a, "!document.querySelector('#editor').hidden")); i++) {
                String v = js(a, "document.querySelector('#process').hidden ? -1 : (parseInt(document.querySelector('#pnum').textContent) || 0)");
                int n = Integer.parseInt(v);
                if (n >= 0) {
                    assertTrue("процент не идёт назад: " + last + " -> " + n, n >= last);
                    if (n / 10 != last / 10) seen.append(n).append(' ');
                    last = n;
                }
                Thread.sleep(150);
            }
            say("percent " + seen + "last " + last + ", editor in " + (System.nanoTime() - t) / 1000000 + " ms");
            assertTrue("редактор открылся на " + last + "%", last >= 99);
            assertEquals("в редакторе сразу все реплики", "true", js(a, "parseInt(document.querySelector('.chip i').textContent) > 15"));
            Thread.sleep(2500);

            JSONObject p = json(new File(ctx.getFilesDir(), "projects/test/project.json"));
            Map<String, Integer> count = new LinkedHashMap<>();
            Map<String, String> names = new LinkedHashMap<>();
            JSONArray cs = p.getJSONArray("characters"), segs = p.getJSONArray("segs");
            for (int i = 0; i < cs.length(); i++) names.put(cs.getJSONObject(i).getString("id"), cs.getJSONObject(i).getString("name"));
            for (int i = 0; i < segs.length(); i++) count.merge(names.get(segs.getJSONObject(i).getString("ch")), 1, Integer::sum);
            say("lines " + segs.length() + ", names " + count + ", first: " + segs.getJSONObject(0).getString("text"));
            assertTrue(p.getBoolean("stems"));
            assertTrue("" + count, count.containsKey("Тимур") && count.containsKey("Лина"));

            js(a, "document.querySelector('#start').click()");
            until(a, "меню героев", "document.querySelectorAll('.cast button').length === 3", 10);
            js(a, "document.querySelectorAll('#sheet .seg button')[1].click()");
            js(a, "document.querySelectorAll('.cast button')[1].click()");
            say("menu: " + js(a, "document.querySelector('#sheet .btn.main').textContent"));
            js(a, "document.querySelector('#sheet .btn.main').click()");
            for (int i = 1; i <= 2; i++) {
                js(a, "document.querySelector('.ctl .main').click()");
                until(a, "запись " + i, "/Записано/.test(document.querySelector('#booth .state')?.textContent) && document.querySelector('.ctl .hot')", 60);
                js(a, "document.querySelector('.ctl .hot').click()");
                until(a, "следующая реплика", "document.querySelector('.cnt').textContent.startsWith('Реплика " + (i + 1) + " из')", 10);
            }
            // «Вылет» посреди озвучки: страница открывается заново на той же реплике, записи на месте.
            say("status: " + js(a, "document.querySelector('#saved').textContent"));
            Thread.sleep(1200);
            js(a, "location.reload()");
            Thread.sleep(1500);
            until(a, "возврат на то же место", "document.querySelector('#booth:not([hidden]) .cnt')?.textContent.startsWith('Реплика 3 из')", 30);
            say("restored: " + js(a, "document.querySelector('.cnt').textContent + ' / ' + document.querySelector('#saved').textContent"));
            js(a, "document.querySelector('#booth .hd .ico').click()");
            Thread.sleep(1000);
            js(a, "document.querySelector('#m-dub').click(); document.querySelector('#play').click()");
            Thread.sleep(3000);
            String clock = js(a, "document.querySelector('#clock').textContent + ' playing=' + document.querySelector('#stage').classList.contains('playing') + ' stems=' + document.querySelector('#video').muted");
            say("playback " + clock);
            js(a, "document.querySelector('#play').click(); document.querySelector('#export').click()");
            until(a, "окно экспорта", "document.querySelector('#sheet .btn.main')", 10);
            js(a, "document.querySelector('#sheet .btn.main').click()");
            until(a, "видео в галерее", "/Видео в галерее/.test(document.querySelector('#sheet').textContent)", 180);
        }
        say(gallery("Коза на крыше", 71800));
    }
}

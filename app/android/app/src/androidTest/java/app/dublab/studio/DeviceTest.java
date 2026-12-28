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
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Rule;
import org.junit.Test;
import org.junit.runner.RunWith;

/** Проверка на эмуляторе: 72-секундная сцена с тремя голосами и музыкой, сеть не нужна. */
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

    /** Разбор прервали после первого куска: второй запуск продолжает и ничего не теряет. */
    @Test
    public void resumesAfterStop() throws Exception {
        File video = sample("resume/video.mp4"), dir = video.getParentFile();
        final Analyzer[] first = new Analyzer[1];
        first[0] = new Analyzer(ctx, dir, video, 71.8, "auto", p -> {
            if (p > 0.35) first[0].stop();
        });
        assertFalse(first[0].run());
        first[0].close();
        int half = json(new File(dir, "analysis.json")).getJSONArray("lines").length();
        long t = System.nanoTime();
        try (Analyzer second = new Analyzer(ctx, dir, video, 71.8, "auto", p -> {})) {
            assertTrue(second.run());
        }
        JSONObject st = json(new File(dir, "analysis.json"));
        JSONArray lines = st.getJSONArray("lines");
        say("resume: lines " + half + " -> " + lines.length() + ", lang " + st.getString("lang") + ", tail " + (System.nanoTime() - t) / 1000000 + " ms");
        assertTrue(half > 3 && lines.length() > half && lines.length() < 32);
        double prev = 0;
        for (int i = 0; i < lines.length(); i++) {
            double t0 = lines.getJSONObject(i).getDouble("t0");
            assertTrue("реплики идут по порядку", t0 >= prev - 0.05);
            prev = t0;
        }
        assertTrue(new File(dir, "bg.m4a").length() > 300000);
        assertFalse(new File(dir, "voc.pcm").exists());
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

    /** Весь путь: видео → реплики с именами → запись → MP4 в галерее. */
    @Test
    public void wholePath() throws Exception {
        sample("projects/test/source");
        try (ActivityScenario<MainActivity> a = ActivityScenario.launch(MainActivity.class)) {
            until(a, "главный экран", "document.querySelector('.new') && window.dublabImport", 60);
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
            assertEquals("в редакторе сразу все реплики", "true", js(a, "document.querySelectorAll('.ln').length > 15"));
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
        try (Cursor c = ctx.getContentResolver().query(MediaStore.Video.Media.EXTERNAL_CONTENT_URI,
                new String[] {MediaStore.Video.Media.DISPLAY_NAME, MediaStore.Video.Media.DURATION, MediaStore.Video.Media.SIZE}, null, null, null)) {
            assertEquals(1, c.getCount());
            c.moveToFirst();
            say("gallery: " + c.getString(0) + ", " + c.getLong(1) + " ms, " + c.getLong(2) + " bytes");
            assertTrue(Math.abs(c.getLong(1) - 71800) < 700);
        }
    }
}

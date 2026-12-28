package app.dublab.studio;

import android.content.Context;
import android.content.res.AssetManager;
import android.util.Base64;
import com.arthenica.ffmpegkit.FFmpegKit;
import com.arthenica.ffmpegkit.FFmpegSession;
import com.arthenica.ffmpegkit.ReturnCode;
import com.k2fsa.sherpa.onnx.OfflineRecognizer;
import com.k2fsa.sherpa.onnx.OfflineRecognizerConfig;
import com.k2fsa.sherpa.onnx.OfflineRecognizerResult;
import com.k2fsa.sherpa.onnx.OfflineStream;
import com.k2fsa.sherpa.onnx.OnlineStream;
import com.k2fsa.sherpa.onnx.SpeakerEmbeddingExtractor;
import com.k2fsa.sherpa.onnx.SpeakerEmbeddingExtractorConfig;
import com.k2fsa.sherpa.onnx.SpeechSegment;
import com.k2fsa.sherpa.onnx.SpokenLanguageIdentification;
import com.k2fsa.sherpa.onnx.SpokenLanguageIdentificationConfig;
import com.k2fsa.sherpa.onnx.Vad;
import com.k2fsa.sherpa.onnx.VadModelConfig;
import java.io.BufferedInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.RandomAccessFile;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Разбор серии прямо на телефоне, кусками по полминуты:
 * речь отдельно от фона → границы реплик → текст → отпечаток голоса.
 * После каждого куска состояние сохраняется в analysis.json, поэтому прерванный разбор
 * продолжается с того же места.
 */
final class Analyzer implements AutoCloseable {
    interface Listener {
        void onProgress(double p);
    }

    private static final int SR = 44100, SR16 = 16000, WIN = 512;
    private static final int CHUNK = 30, MARGIN = 1; // секунды
    private static final String M = "models/";

    private final Context ctx;
    private final AssetManager am;
    private final File dir, video, state, voc, bg;
    private final double duration;
    private final Listener listener;
    private final int threads = Math.max(2, Math.min(4, Runtime.getRuntime().availableProcessors() / 2));
    private volatile boolean stopped;

    private JSONObject st;
    private JSONArray lines;
    private String lang;
    private Vad vad;
    private Separator sep;
    private SpeakerEmbeddingExtractor voice;
    private OfflineRecognizer asr;

    // Речь 16 кГц: хвост для VAD и последние полторы минуты, чтобы брать реплику с запасом по краям.
    private float[] left = new float[0], hist = new float[0];
    private long histStart, lastEnd;
    private final List<Piece> waiting = new ArrayList<>();
    private final float[] fir = lowpass();

    private static final class Piece {
        final double t0;
        final float[] x;

        Piece(double t0, float[] x) {
            this.t0 = t0;
            this.x = x;
        }
    }

    Analyzer(Context ctx, File dir, File video, double duration, String wantLang, Listener listener) throws IOException, JSONException {
        this.ctx = ctx;
        this.am = ctx.getAssets();
        this.dir = dir;
        this.video = video;
        this.duration = duration;
        this.listener = listener;
        state = new File(dir, "analysis.json");
        voc = new File(dir, "voc.pcm");
        bg = new File(dir, "bg.pcm");
        st = state.exists() ? new JSONObject(new String(Files.readAllBytes(state.toPath()), StandardCharsets.UTF_8)) : new JSONObject();
        // Разбор начала прежняя версия с другой длиной куска: продолжить его нельзя.
        if (!st.optBoolean("done") && st.optInt("len", CHUNK) != CHUNK) st = new JSONObject();
        lines = st.optJSONArray("lines");
        if (lines == null) lines = new JSONArray();
        lang = st.optString("lang", "auto".equals(wantLang) ? "" : wantLang);
    }

    void stop() {
        stopped = true;
    }

    /** true — готово, false — остановили */
    boolean run() throws Exception {
        if (st.optBoolean("done")) return true;
        long need = (long) (duration * SR * 4 * 2 * 1.05);
        int k = st.optInt("chunk", 0);
        long have = voc.length() + bg.length();
        if (dir.getUsableSpace() + have < need) {
            throw new IOException("Мало места: на время разбора нужно около " + (need / 1048576) + " МБ");
        }
        chunks = Math.max(1, (int) Math.ceil(duration / CHUNK));
        at(k, 0);
        openModels();
        long frame = 4L;
        truncate(voc, (long) k * CHUNK * SR * frame);
        truncate(bg, (long) k * CHUNK * SR * frame);
        if (k > 0) resumeSpeech(k);

        for (; (long) k * CHUNK < duration; k++) {
            if (stopped) return false;
            int from = Math.max(0, k * CHUNK - MARGIN), skip = (k * CHUNK - from) * SR;
            at(k, 0.05);
            float[][] in = decode(from, k * CHUNK + CHUNK + MARGIN - from);
            if (in[0].length <= skip) break;
            at(k, 0.1);
            float[][] s = sep.split(in[0], in[1], SR);
            at(k, 0.5);
            now = k;
            int end = Math.min(skip + CHUNK * SR, in[0].length);
            append(voc, s[0], s[1], skip, end);
            append(bg, s[2], s[3], skip, end);
            feed(to16k(s[0], s[1], skip, end));
            collect(false);
            save(k + 1, false);
            at(k + 1, 0);
        }
        if (stopped) return false;
        vad.flush();
        collect(true);
        closeModels();
        encode(voc, new File(dir, "vocals.m4a"));
        listener.onProgress(0.97);
        encode(bg, new File(dir, "bg.m4a"));
        save(k, true);
        listener.onProgress(1);
        voc.delete();
        bg.delete();
        return true;
    }

    private int chunks, now;

    /** Доля готового: k полных кусков и часть f текущего. Последние 6% — кодирование дорожек. */
    private void at(int k, double f) {
        listener.onProgress(Math.min(0.94, 0.94 * (k + f) / chunks));
    }

    // ---------- модели ----------

    private void openModels() throws IOException {
        sep = new Separator(unpack("vocals.fp16.onnx"), unpack("accompaniment.fp16.onnx"), threads);
        VadModelConfig v = new VadModelConfig();
        v.getSileroVadModelConfig().setModel(M + "silero_vad.onnx");
        v.getSileroVadModelConfig().setThreshold(0.5f);
        v.getSileroVadModelConfig().setMinSilenceDuration(0.25f);
        v.getSileroVadModelConfig().setMinSpeechDuration(0.2f);
        v.getSileroVadModelConfig().setMaxSpeechDuration(12f);
        v.getSileroVadModelConfig().setWindowSize(WIN);
        v.setSampleRate(SR16);
        vad = new Vad(am, v);
        voice = new SpeakerEmbeddingExtractor(am, new SpeakerEmbeddingExtractorConfig(M + "voice.onnx", threads, false, "cpu"));
    }

    private OfflineRecognizer recognizer() {
        if (asr != null) return asr;
        OfflineRecognizerConfig c = new OfflineRecognizerConfig();
        if ("ru".equals(lang)) {
            c.getModelConfig().getNemo().setModel(M + "gigaam.int8.onnx");
            c.getModelConfig().setTokens(M + "gigaam-tokens.txt");
        } else {
            c.getModelConfig().getWhisper().setEncoder(M + "whisper-encoder.int8.onnx");
            c.getModelConfig().getWhisper().setDecoder(M + "whisper-decoder.int8.onnx");
            c.getModelConfig().getWhisper().setLanguage(lang);
            c.getModelConfig().getWhisper().setTailPaddings(800);
            c.getModelConfig().setTokens(M + "whisper-tokens.txt");
        }
        c.getModelConfig().setNumThreads(threads);
        return asr = new OfflineRecognizer(am, c);
    }

    private void closeModels() {
        if (sep != null) sep.close();
        if (vad != null) vad.release();
        if (voice != null) voice.release();
        if (asr != null) asr.release();
        sep = null;
        vad = null;
        voice = null;
        asr = null;
    }

    @Override
    public void close() {
        closeModels();
    }

    /** Разделителю нужен настоящий файл, а не ресурс внутри APK. */
    private String unpack(String name) throws IOException {
        File f = new File(ctx.getNoBackupFilesDir(), name);
        if (!f.exists()) {
            File t = new File(f.getPath() + ".tmp");
            try (InputStream in = am.open(M + name); OutputStream out = new FileOutputStream(t)) {
                byte[] b = new byte[1 << 16];
                for (int n; (n = in.read(b)) > 0; ) out.write(b, 0, n);
            }
            if (!t.renameTo(f)) throw new IOException("Не удалось распаковать модель");
        }
        return f.getPath();
    }

    // ---------- звук ----------

    private void ffmpeg(String... args) throws IOException {
        FFmpegSession s = FFmpegKit.executeWithArguments(args);
        if (!ReturnCode.isSuccess(s.getReturnCode())) {
            String log = s.getAllLogsAsString();
            throw new IOException("FFmpeg: " + (log == null ? "" : log.substring(Math.max(0, log.length() - 400))));
        }
    }

    private float[][] decode(int from, int len) throws IOException {
        File f = new File(dir, "chunk.pcm");
        ffmpeg("-y", "-v", "error", "-ss", "" + from, "-i", video.getPath(), "-t", "" + len, "-vn", "-ac", "2", "-ar", "" + SR, "-f", "s16le", f.getPath());
        int n = (int) (f.length() / 4);
        float[][] o = new float[2][n];
        byte[] b = new byte[1 << 16];
        try (InputStream in = new BufferedInputStream(new FileInputStream(f))) {
            int i = 0, r;
            while (i < n && (r = readFully(in, b)) > 0) {
                for (int p = 0; p + 3 < r && i < n; p += 4, i++) {
                    o[0][i] = (short) ((b[p] & 255) | b[p + 1] << 8) / 32768f;
                    o[1][i] = (short) ((b[p + 2] & 255) | b[p + 3] << 8) / 32768f;
                }
            }
        }
        f.delete();
        return o;
    }

    private static int readFully(InputStream in, byte[] b) throws IOException {
        int n = 0, r;
        while (n < b.length && (r = in.read(b, n, b.length - n)) > 0) n += r;
        return n;
    }

    private static void truncate(File f, long len) throws IOException {
        try (RandomAccessFile r = new RandomAccessFile(f, "rw")) {
            r.setLength(len);
        }
    }

    private static void append(File f, float[] l, float[] r, int a, int b) throws IOException {
        byte[] o = new byte[(b - a) * 4];
        for (int i = a, p = 0; i < b; i++, p += 4) {
            int x = pcm(l[i]), y = pcm(r[i]);
            o[p] = (byte) x;
            o[p + 1] = (byte) (x >> 8);
            o[p + 2] = (byte) y;
            o[p + 3] = (byte) (y >> 8);
        }
        try (FileOutputStream out = new FileOutputStream(f, true)) {
            out.write(o);
        }
    }

    private static int pcm(float v) {
        return Math.round(Math.max(-1f, Math.min(1f, v)) * 32767f);
    }

    private void encode(File pcm, File out) throws IOException {
        File t = new File(dir, "tmp-" + out.getName());
        ffmpeg("-y", "-v", "error", "-f", "s16le", "-ar", "" + SR, "-ac", "2", "-i", pcm.getPath(), "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", t.getPath());
        if (!t.renameTo(out)) throw new IOException("Не удалось сохранить " + out.getName());
    }

    private static float[] lowpass() {
        int half = 40;
        double fc = 7400.0 / SR, sum = 0;
        double[] h = new double[2 * half + 1];
        for (int i = 0; i < h.length; i++) {
            int n = i - half;
            double sinc = n == 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * n) / (Math.PI * n);
            h[i] = sinc * (0.5 - 0.5 * Math.cos(2 * Math.PI * (i + 1) / (h.length + 1)));
            sum += h[i];
        }
        float[] f = new float[h.length];
        for (int i = 0; i < h.length; i++) f[i] = (float) (h[i] / sum);
        return f;
    }

    /** Стерео 44,1 кГц [a, b) → моно 16 кГц. Соседние куски берут края из запаса, стыков не слышно. */
    private float[] to16k(float[] l, float[] r, int a, int b) {
        int n = (int) Math.ceil((b - a) * (double) SR16 / SR), half = fir.length / 2;
        float[] o = new float[n];
        for (int j = 0; j < n; j++) {
            double pos = a + j * (double) SR / SR16;
            int c = (int) pos;
            float t = (float) (pos - c), s0 = 0, s1 = 0;
            for (int i = 0; i < fir.length; i++) {
                int q = c + i - half;
                if (q >= 0 && q < l.length) s0 += fir[i] * (l[q] + r[q]);
                if (q + 1 >= 0 && q + 1 < l.length) s1 += fir[i] * (l[q + 1] + r[q + 1]);
            }
            o[j] = (s0 + (s1 - s0) * t) * 0.5f;
        }
        return o;
    }

    // ---------- реплики ----------

    private static float[] cat(float[] a, float[] b) {
        float[] o = new float[a.length + b.length];
        System.arraycopy(a, 0, o, 0, a.length);
        System.arraycopy(b, 0, o, a.length, b.length);
        return o;
    }

    private void feed(float[] x) {
        hist = cat(hist, x);
        int cut = Math.max(0, hist.length - SR16 * 90);
        if (cut > 0) {
            hist = java.util.Arrays.copyOfRange(hist, cut, hist.length);
            histStart += cut;
        }
        left = cat(left, x);
        int i = 0;
        for (; i + WIN <= left.length; i += WIN) vad.acceptWaveform(java.util.Arrays.copyOfRange(left, i, i + WIN));
        left = java.util.Arrays.copyOfRange(left, i, left.length);
    }

    private long vadStart; // с какого отсчёта VAD начал слушать (не ноль после продолжения)

    /** После перезапуска: дослушать речь от конца последней готовой реплики до текущей минуты. */
    private void resumeSpeech(int k) throws IOException {
        long endAll = (long) k * CHUNK;
        double from = Math.max(st.optDouble("heard", 0), endAll - 80);
        int a = (int) (from * SR);
        int n = (int) (endAll * SR - a);
        histStart = vadStart = lastEnd = Math.round(from * SR16);
        if (n <= 0) return;
        float[] l = new float[n], r = new float[n];
        byte[] b = new byte[n * 4];
        try (RandomAccessFile f = new RandomAccessFile(voc, "r")) {
            f.seek(a * 4L);
            f.readFully(b);
        }
        for (int i = 0; i < n; i++) {
            l[i] = (short) ((b[i * 4] & 255) | b[i * 4 + 1] << 8) / 32768f;
            r[i] = (short) ((b[i * 4 + 2] & 255) | b[i * 4 + 3] << 8) / 32768f;
        }
        feed(to16k(l, r, 0, n));
    }

    private void collect(boolean last) throws JSONException {
        while (!vad.empty()) {
            SpeechSegment s = vad.front();
            long a = vadStart + s.getStart(), b = a + s.getSamples().length;
            // Запас по краям: VAD срезает первые согласные.
            long i0 = Math.max(Math.max(histStart, a - SR16 * 15 / 100), lastEnd), i1 = Math.min(b + SR16 / 10, histStart + hist.length);
            if (i1 > i0) waiting.add(new Piece(i0 / (double) SR16, java.util.Arrays.copyOfRange(hist, (int) (i0 - histStart), (int) (i1 - histStart))));
            lastEnd = b;
            vad.pop();
        }
        if (waiting.isEmpty()) return;
        if (lang.isEmpty() && !detectLanguage(last)) return;
        int done = 0;
        for (Piece p : waiting) {
            if (stopped) return;
            recognize(p);
            if (!last) at(now, 0.5 + 0.5 * ++done / waiting.size());
        }
        waiting.clear();
    }

    /** Язык — голосованием по самым длинным репликам. false — речи пока мало. */
    private boolean detectLanguage(boolean last) {
        List<Piece> good = new ArrayList<>();
        for (Piece p : waiting) if (p.x.length > SR16 * 3 / 2) good.add(p);
        if (good.size() < 5 && !last) return false;
        if (good.isEmpty()) good.addAll(waiting);
        good.sort((a, b) -> b.x.length - a.x.length);
        SpokenLanguageIdentificationConfig c = new SpokenLanguageIdentificationConfig();
        c.getWhisper().setEncoder(M + "whisper-encoder.int8.onnx");
        c.getWhisper().setDecoder(M + "whisper-decoder.int8.onnx");
        c.setNumThreads(threads);
        SpokenLanguageIdentification id = new SpokenLanguageIdentification(am, c);
        Map<String, Integer> vote = new HashMap<>();
        for (Piece p : good.subList(0, Math.min(5, good.size()))) {
            OfflineStream s = id.createStream();
            s.acceptWaveform(p.x, SR16);
            vote.merge(id.compute(s), p.x.length, Integer::sum);
            s.release();
        }
        id.release();
        int best = -1;
        for (Map.Entry<String, Integer> e : vote.entrySet()) {
            if (e.getValue() > best && !e.getKey().isEmpty()) {
                best = e.getValue();
                lang = e.getKey();
            }
        }
        if (lang.isEmpty()) lang = "ru";
        return true;
    }

    private void recognize(Piece p) throws JSONException {
        OfflineStream s = recognizer().createStream();
        if (!"ru".equals(lang)) s.setOption("max_tokens_per_second", "16"); // кириллица в Whisper дробится мелко
        s.acceptWaveform(p.x, SR16);
        recognizer().decode(s);
        OfflineRecognizerResult res = recognizer().getResult(s);
        s.release();
        double dur = p.x.length / (double) SR16;
        String[] tok = res.getTokens();
        float[] ts = res.getTimestamps();
        if (tok.length == 0 || ts.length != tok.length) {
            line(p, 0, dur, res.getText());
            return;
        }
        // Длинную фразу делим на предложения по точкам и времени слов.
        StringBuilder cur = new StringBuilder();
        double a = 0;
        for (int i = 0; i < tok.length; i++) {
            cur.append(tok[i].replace('▁', ' '));
            boolean end = i + 1 == tok.length;
            double next = end ? dur : ts[i + 1];
            String t = cur.toString().trim();
            boolean dot = !t.isEmpty() && ".?!…".indexOf(t.charAt(t.length() - 1)) >= 0;
            if (end || (dot && next - a >= 1.2 && dur - next >= 0.8)) {
                double b = end ? next : Math.max(a + 0.3, next - 0.04);
                line(p, a, b, t);
                a = b;
                cur.setLength(0);
            }
        }
    }

    private void line(Piece p, double a, double b, String text) throws JSONException {
        text = text.replaceAll("^[\\s.…,]+", "").replaceAll("\\s+", " ").trim();
        if (text.isEmpty()) return;
        JSONObject o = new JSONObject();
        o.put("t0", Math.round((p.t0 + a) * 1000) / 1000.0);
        o.put("t1", Math.round((p.t0 + b) * 1000) / 1000.0);
        o.put("text", text);
        float[] x = java.util.Arrays.copyOfRange(p.x, (int) (a * SR16), Math.min(p.x.length, (int) (b * SR16)));
        if (x.length > SR16 / 2) o.put("e", print(x));
        lines.put(o);
    }

    /** Отпечаток голоса: нормированный вектор, сжатый до байта на число */
    private String print(float[] x) {
        OnlineStream s = voice.createStream();
        s.acceptWaveform(x, SR16);
        s.inputFinished();
        float[] v = voice.compute(s);
        s.release();
        double n = 0;
        for (float f : v) n += f * f;
        n = Math.sqrt(n) + 1e-9;
        byte[] o = new byte[v.length];
        for (int i = 0; i < v.length; i++) o[i] = (byte) Math.max(-127, Math.min(127, Math.round(v[i] / n * 400)));
        return Base64.encodeToString(o, Base64.NO_WRAP);
    }

    private void save(int chunk, boolean done) throws IOException, JSONException {
        st.put("chunk", chunk);
        st.put("lang", lang);
        // Пока язык не ясен, реплики ждут: при продолжении их надо услышать заново.
        double heard = waiting.isEmpty() ? lastEnd / (double) SR16 : waiting.get(0).t0;
        st.put("heard", heard);
        st.put("lines", lines);
        st.put("len", CHUNK);
        st.put("done", done);
        File t = new File(state.getPath() + ".tmp");
        try (FileOutputStream o = new FileOutputStream(t)) {
            o.write(st.toString().getBytes(StandardCharsets.UTF_8));
            o.getFD().sync();
        }
        if (!t.renameTo(state)) throw new IOException("Не удалось сохранить разбор");
    }
}

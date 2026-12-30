package app.dublab.studio;

import android.content.Context;
import android.content.res.AssetManager;
import android.util.Base64;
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
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Разбор фильма прямо на телефоне, кусками по полминуты с перекрытием в секунду:
 * речь отдельно от фона → границы реплик → текст → отпечаток голоса.
 *
 * Память не зависит от длины: в ней только текущий кусок. Готовый звук каждые 5 минут
 * сжимается в AAC (parts/), волны и реплики дописываются в конец файлов, а analysis.json
 * хранит лишь номер куска. Прерванный разбор продолжается с последнего готового куска.
 */
final class Analyzer implements Work {
    private static final int SR = 44100, SR16 = 16000, WIN = 512;
    private static final int CHUNK = 30, MARGIN = 1; // секунды
    private static final int PART = 10; // кусков в одном сжатом файле
    private static final int EDGE = 8192; // запас по краям сжатого файла: у начала и конца AAC звучит неточно
    private static final int PEAKS = 100; // значений волны в секунду
    private static final int FORMAT = 2;
    private static final String[] TRACKS = {"vocals", "bg"};
    private static final String M = "models/";

    private final Context ctx;
    private final AssetManager am;
    private final File dir, video, state, linesFile, parts;
    private final double duration;
    private Progress progress;
    private final Ff ff = new Ff();
    private final int threads = Math.max(2, Math.min(4, Runtime.getRuntime().availableProcessors() / 2));
    private volatile boolean stopped;

    private JSONObject st;
    private final StringBuilder fresh = new StringBuilder(); // реплики, ещё не записанные на диск
    private int count;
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

    Analyzer(Context ctx, File dir, File video, double duration, String wantLang) throws IOException, JSONException {
        this.ctx = ctx;
        this.am = ctx.getAssets();
        this.dir = dir;
        this.video = video;
        this.duration = duration;
        state = new File(dir, "analysis.json");
        linesFile = new File(dir, "lines.jsonl");
        parts = new File(dir, "parts");
        st = state.exists() ? new JSONObject(new String(Files.readAllBytes(state.toPath()), StandardCharsets.UTF_8)) : new JSONObject();
        // Разбор начала прежняя версия приложения: её промежуточные файлы не подходят.
        if (!st.optBoolean("done") && st.optInt("format", FORMAT) != FORMAT || st.has("len") && !st.optBoolean("done")) {
            st = new JSONObject();
            new File(dir, "voc.pcm").delete();
            new File(dir, "bg.pcm").delete();
        }
        lang = st.optString("lang", "auto".equals(wantLang) ? "" : wantLang);
    }

    @Override
    public void stop() {
        stopped = true;
        ff.stop();
    }

    private File pcmFile(String track) {
        return new File(parts, track + ".pcm");
    }

    private File edgeFile(String track, String side) {
        return new File(parts, track + "-" + side + ".pcm");
    }

    /** EDGE отсчётов начиная с from; за пределами куска — тишина */
    private static void edge(File f, float[] l, float[] r, int from) throws IOException {
        float[] a = new float[EDGE], b = new float[EDGE];
        for (int i = 0; i < EDGE; i++) if (from + i >= 0 && from + i < l.length) {
            a[i] = l[from + i];
            b[i] = r[from + i];
        }
        truncate(f, 0);
        append(f, a, b, 0, EDGE);
    }

    private File partFile(String track, int i) {
        return new File(parts, track + "-" + i + ".m4a");
    }

    private File peaksFile(String track) {
        return new File(dir, "peaks-" + track + ".bin");
    }

    @Override
    public boolean run(Progress progress) throws Exception {
        this.progress = progress;
        if (st.optBoolean("done")) return true;
        try {
            return work();
        } catch (IOException e) {
            if (stopped) return false; // остановили посреди команды FFmpeg
            throw e;
        }
    }

    private boolean work() throws Exception {
        chunks = Math.max(1, (int) Math.ceil(duration / CHUNK));
        int k = st.optInt("chunk", 0);
        long left = (long) ((duration - k * CHUNK) * 104000) + (160L << 20); // две дорожки: сжатые куски и итог
        if (dir.getUsableSpace() < left) {
            throw new IOException("Мало места: для разбора нужно ещё около " + (left >> 20) + " МБ, свободно " + (dir.getUsableSpace() >> 20) + " МБ");
        }
        if (!parts.isDirectory() && !parts.mkdirs()) throw new IOException("Не удалось создать папку");
        count = st.optInt("count", 0);
        at(k, 0);
        if (!st.optBoolean("heardAll")) {
            openModels();
            // Всё, что дописали после последнего сохранения, отбрасываем.
            truncate(linesFile, st.optLong("bytes", 0));
            for (String t : TRACKS) {
                truncate(pcmFile(t), (long) (k % PART) * CHUNK * SR * 4);
                truncate(peaksFile(t), (long) k * CHUNK * PEAKS);
            }
            if (k > 0) resumeSpeech();
            for (; k < chunks; k++) {
                if (stopped) return false;
                chunk(k);
            }
            if (stopped) return false;
            vad.flush();
            collect(true);
            if (stopped) return false;
            st.put("heardAll", true);
            save(k);
            closeModels();
        }
        for (int i = 0; i < TRACKS.length; i++) join(TRACKS[i], i);
        st.put("done", true);
        save(chunks);
        Exporter.wipe(parts);
        File[] old = dir.listFiles((d, n) -> n.startsWith("hear-"));
        if (old != null) for (File f : old) f.delete();
        progress.at(1);
        return true;
    }

    private void chunk(int k) throws Exception {
        int from = Math.max(0, k * CHUNK - MARGIN), skip = (k * CHUNK - from) * SR;
        int end = skip + (int) Math.round(Math.min(CHUNK, duration - k * CHUNK) * SR);
        at(k, 0.05);
        float[][] in = decode(from, k * CHUNK + CHUNK + MARGIN - from, end);
        at(k, 0.1);
        boolean silent = true;
        for (int i = 0; i < in[0].length && silent; i += 7) silent = Math.abs(in[0][i]) < 1e-4f && Math.abs(in[1][i]) < 1e-4f;
        float[][] s = silent ? new float[][] {in[0], in[1], in[0], in[1]} : sep.split(in[0], in[1], SR);
        at(k, 0.5);
        now = k;
        boolean full = (k + 1) % PART == 0 || k + 1 == chunks;
        for (int t = 0; t < 2; t++) {
            // Соседний звук берём из перекрытия куска: он настоящий, поэтому стыка не слышно.
            if (k % PART == 0) edge(edgeFile(TRACKS[t], "pre"), s[t * 2], s[t * 2 + 1], skip - EDGE);
            if (full) edge(edgeFile(TRACKS[t], "post"), s[t * 2], s[t * 2 + 1], end);
            append(pcmFile(TRACKS[t]), s[t * 2], s[t * 2 + 1], skip, end);
            wave(peaksFile(TRACKS[t]), s[t * 2], s[t * 2 + 1], skip, end);
        }
        feed(to16k(s[0], s[1], skip, end));
        collect(false);
        if (stopped) return;
        if (full) for (String t : TRACKS) {
            File out = partFile(t, k / PART), tmp = new File(parts, "tmp.m4a");
            ff.run("-f", "s16le", "-ar", "" + SR, "-ac", "2", "-i", "concat:" + edgeFile(t, "pre").getPath() + "|" + pcmFile(t).getPath() + "|" + edgeFile(t, "post").getPath(),
                "-c:a", "aac", "-b:a", "256k", tmp.getPath());
            if (!tmp.renameTo(out)) throw new IOException("Не удалось сохранить " + out.getName());
        }
        save(k + 1);
        if (full) for (String t : TRACKS) pcmFile(t).delete();
        at(k + 1, 0);
    }

    /** Пятиминутки → одна дорожка на весь фильм. Каждая обрезается до точного числа отсчётов, стыки не слышны. */
    private void join(String track, int i) throws IOException {
        File out = new File(dir, track + ".m4a"), tmp = new File(dir, "tmp-" + track + ".m4a");
        if (out.exists() && st.optInt("joined", 0) > i) return;
        int n = (chunks + PART - 1) / PART;
        List<String> a = new ArrayList<>();
        StringBuilder f = new StringBuilder(), all = new StringBuilder();
        for (int p = 0; p < n; p++) {
            a.add("-i");
            a.add(partFile(track, p).getPath());
            long len = Math.min((long) PART * CHUNK * SR, Math.round((duration - (double) p * PART * CHUNK) * SR));
            f.append('[').append(p).append(":a]apad=whole_len=").append(EDGE + len).append(",atrim=start_sample=").append(EDGE).append(":end_sample=").append(EDGE + len).append(",asetpts=N/SR/TB[p").append(p).append("];");
            all.append("[p").append(p).append(']');
        }
        f.append(all).append("concat=n=").append(n).append(":v=0:a=1[o]");
        for (String x : new String[] {"-filter_complex", f.toString(), "-map", "[o]", "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", tmp.getPath()}) a.add(x);
        ff.run(duration, p -> progress.at(0.9 + 0.05 * (i + p)), a.toArray(new String[0]));
        if (!tmp.renameTo(out)) throw new IOException("Не удалось сохранить " + out.getName());
        try {
            st.put("joined", i + 1);
            save(chunks);
        } catch (JSONException e) {
            throw new IOException(e);
        }
    }

    private int chunks, now;

    /** Доля готового: k полных кусков и часть f текущего. Последние 10% — сборка дорожек. */
    private void at(int k, double f) {
        progress.at(Math.min(0.9, 0.9 * (k + f) / chunks));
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

    /** Не меньше min отсчётов: если звук в файле кончился или повреждён, дальше идёт тишина. */
    private float[][] decode(int from, int len, int min) throws IOException {
        File f = new File(parts, "chunk.pcm");
        ff.run("-ss", "" + from, "-i", video.getPath(), "-t", "" + len, "-vn", "-map", "0:a:0", "-af", "aresample=async=1:first_pts=0",
            "-ac", "2", "-ar", "" + SR, "-f", "s16le", f.getPath());
        int n = (int) (f.length() / 4);
        float[][] o = new float[2][Math.max(n, min)];
        byte[] b = new byte[1 << 16];
        try (InputStream in = new FileInputStream(f)) {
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

    /** Волна дорожки: максимум громкости за каждую сотую секунды, дописывается в конец файла */
    private static void wave(File f, float[] l, float[] r, int a, int b) throws IOException {
        int win = SR / PEAKS;
        byte[] o = new byte[(b - a + win - 1) / win];
        for (int j = 0; j < o.length; j++) {
            float m = 0;
            for (int i = a + j * win; i < Math.min(b, a + (j + 1) * win); i++) m = Math.max(m, Math.abs(l[i] + r[i]) * 0.5f);
            o[j] = (byte) Math.min(255, m * 255);
        }
        try (FileOutputStream out = new FileOutputStream(f, true)) {
            out.write(o);
        }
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

    /** После перезапуска: дослушать речь от конца последней готовой реплики до текущего куска. */
    private void resumeSpeech() throws IOException {
        histStart = vadStart = lastEnd = st.optLong("hearFrom", 0);
        byte[] b = Files.readAllBytes(new File(dir, st.optString("hear")).toPath());
        float[] x = new float[b.length / 2];
        for (int i = 0; i < x.length; i++) x[i] = (short) ((b[i * 2] & 255) | b[i * 2 + 1] << 8) / 32768f;
        feed(x);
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
        fresh.append(o).append('\n');
        count++;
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

    /** Порядок важен: сначала данные, последним — состояние, которое на них ссылается. */
    private void save(int chunk) throws IOException, JSONException {
        if (fresh.length() > 0) {
            try (FileOutputStream o = new FileOutputStream(linesFile, true)) {
                o.write(fresh.toString().getBytes(StandardCharsets.UTF_8));
                o.getFD().sync();
            }
            fresh.setLength(0);
        }
        String old = st.optString("hear"), name = "hear-" + chunk + ".pcm";
        if (!st.optBoolean("heardAll")) {
            // Пока язык не ясен, реплики ждут: при продолжении их надо услышать заново.
            long from = Math.max(histStart, waiting.isEmpty() ? lastEnd : Math.round(waiting.get(0).t0 * SR16));
            int a = (int) (from - histStart);
            byte[] b = new byte[Math.max(0, hist.length - a) * 2];
            for (int i = 0; i < b.length / 2; i++) {
                int v = pcm(hist[a + i]);
                b[i * 2] = (byte) v;
                b[i * 2 + 1] = (byte) (v >> 8);
            }
            Files.write(new File(dir, name).toPath(), b);
            st.put("hear", name);
            st.put("hearFrom", from);
        }
        st.put("format", FORMAT);
        st.put("chunk", chunk);
        st.put("progress", Math.min(0.9, 0.9 * chunk / chunks));
        st.put("lang", lang);
        st.put("count", count);
        st.put("bytes", linesFile.length());
        File t = new File(state.getPath() + ".tmp");
        try (FileOutputStream o = new FileOutputStream(t)) {
            o.write(st.toString().getBytes(StandardCharsets.UTF_8));
            o.getFD().sync();
        }
        if (!t.renameTo(state)) throw new IOException("Не удалось сохранить разбор");
        if (!old.isEmpty() && !old.equals(st.optString("hear"))) new File(dir, old).delete();
    }
}

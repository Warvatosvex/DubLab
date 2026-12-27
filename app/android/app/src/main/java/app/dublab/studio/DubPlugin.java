package app.dublab.studio;

import android.app.Activity;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Environment;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.view.WindowManager;
import androidx.activity.result.ActivityResult;
import com.arthenica.ffmpegkit.FFmpegKit;
import com.arthenica.ffmpegkit.FFmpegSession;
import com.arthenica.ffmpegkit.FFprobeKit;
import com.arthenica.ffmpegkit.FFprobeSession;
import com.arthenica.ffmpegkit.ReturnCode;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Всё, чего не умеет WebView: выбор файла без загрузки в память, FFmpeg,
 * потоковая передача больших файлов на ПК и сохранение ролика в галерею.
 * Пути в вызовах относительные, корень один: files/ приложения.
 */
@CapacitorPlugin(name = "Dub")
public class DubPlugin extends Plugin {

    private final ExecutorService io = Executors.newCachedThreadPool();

    // ---------- файлы ----------

    private File root() {
        return getContext().getFilesDir();
    }

    private File resolve(String rel) throws IOException {
        File base = root().getCanonicalFile();
        File f = new File(base, rel == null ? "" : rel).getCanonicalFile();
        if (f.equals(base) || !f.getPath().startsWith(base.getPath() + File.separator)) {
            throw new IOException("Недопустимый путь: " + rel);
        }
        return f;
    }

    private File resolveForWrite(String rel) throws IOException {
        File f = resolve(rel);
        File dir = f.getParentFile();
        if (dir != null && !dir.isDirectory() && !dir.mkdirs()) throw new IOException("Не удалось создать папку " + dir);
        return f;
    }

    private interface Job {
        void run() throws Exception;
    }

    private void async(PluginCall call, Job job) {
        io.execute(() -> {
            try {
                job.run();
            } catch (Exception e) {
                String m = e.getMessage();
                call.reject(m == null ? e.getClass().getSimpleName() : m);
            }
        });
    }

    @PluginMethod
    public void info(PluginCall call) {
        JSObject r = new JSObject();
        r.put("root", root().getAbsolutePath());
        r.put("free", root().getUsableSpace());
        call.resolve(r);
    }

    @PluginMethod
    public void writeFile(PluginCall call) {
        async(call, () -> {
            File f = resolveForWrite(call.getString("path"));
            byte[] data = Base64.decode(call.getString("data", ""), Base64.DEFAULT);
            boolean append = Boolean.TRUE.equals(call.getBoolean("append", false));
            // Через временный файл: если приложение закроют посреди записи, старая версия уцелеет.
            File out = append ? f : new File(f.getPath() + ".tmp");
            try (FileOutputStream os = new FileOutputStream(out, append)) {
                os.write(data);
                os.getFD().sync();
            }
            if (!append && !out.renameTo(f)) throw new IOException("Не удалось сохранить " + f.getName());
            call.resolve();
        });
    }

    @PluginMethod
    public void exists(PluginCall call) {
        async(call, () -> {
            JSObject r = new JSObject();
            r.put("exists", resolve(call.getString("path")).exists());
            call.resolve(r);
        });
    }

    @PluginMethod
    public void remove(PluginCall call) {
        async(call, () -> {
            deleteTree(resolve(call.getString("path")));
            call.resolve();
        });
    }

    private void deleteTree(File f) {
        File[] kids = f.listFiles();
        if (kids != null) for (File k : kids) deleteTree(k);
        f.delete();
    }

    // ---------- выбор файла ----------

    @PluginMethod
    public void pickFile(PluginCall call) {
        try {
            resolveForWrite(call.getString("dest"));
            Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT);
            i.addCategory(Intent.CATEGORY_OPENABLE);
            i.setType("*/*");
            JSArray types = call.getArray("types");
            if (types != null && types.length() > 0) {
                List<String> list = types.toList();
                i.putExtra(Intent.EXTRA_MIME_TYPES, list.toArray(new String[0]));
            }
            startActivityForResult(call, i, "onPicked");
        } catch (Exception e) {
            call.reject("Не удалось открыть выбор файла: " + e.getMessage());
        }
    }

    @ActivityCallback
    private void onPicked(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Intent data = result.getData();
        if (result.getResultCode() != Activity.RESULT_OK || data == null || data.getData() == null) {
            JSObject r = new JSObject();
            r.put("cancelled", true);
            call.resolve(r);
            return;
        }
        Uri uri = data.getData();
        async(call, () -> {
            ContentResolver cr = getContext().getContentResolver();
            String name = "file";
            long size = -1;
            try (Cursor c = cr.query(uri, null, null, null, null)) {
                if (c != null && c.moveToFirst()) {
                    int n = c.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                    int s = c.getColumnIndex(OpenableColumns.SIZE);
                    if (n >= 0 && c.getString(n) != null) name = c.getString(n);
                    if (s >= 0 && !c.isNull(s)) size = c.getLong(s);
                }
            }
            File dest = resolveForWrite(call.getString("dest"));
            if (size > 0 && size * 2 > root().getUsableSpace()) {
                throw new IOException("Мало места: нужно около " + (size * 2 / 1048576) + " МБ свободной памяти");
            }
            try (InputStream in = cr.openInputStream(uri); OutputStream os = new FileOutputStream(dest)) {
                if (in == null) throw new IOException("Файл не читается");
                copy(in, os, size, "pick");
            }
            JSObject r = new JSObject();
            r.put("name", name);
            r.put("size", dest.length());
            call.resolve(r);
        });
    }

    private void copy(InputStream in, OutputStream out, long total, String id) throws IOException {
        byte[] buf = new byte[1 << 16];
        long done = 0, last = 0;
        int n;
        while ((n = in.read(buf)) > 0) {
            out.write(buf, 0, n);
            done += n;
            if (total > 0 && done - last > total / 100) {
                last = done;
                progress(id, (double) done / total);
            }
        }
        out.flush();
    }

    private void progress(String id, double p) {
        JSObject e = new JSObject();
        e.put("id", id);
        e.put("p", Math.max(0, Math.min(1, p)));
        notifyListeners("progress", e);
    }

    // ---------- FFmpeg ----------

    /** args — готовый массив аргументов; duration (сек) нужна только для процентов. */
    @PluginMethod
    public void ffmpeg(PluginCall call) {
        try {
            List<String> args = call.getArray("args").toList();
            String id = call.getString("id", "ffmpeg");
            double duration = call.getDouble("duration", 0.0);
            FFmpegKit.executeWithArgumentsAsync(
                args.toArray(new String[0]),
                (FFmpegSession s) -> {
                    if (ReturnCode.isSuccess(s.getReturnCode())) {
                        call.resolve();
                    } else if (ReturnCode.isCancel(s.getReturnCode())) {
                        call.reject("Отменено", "CANCELLED");
                    } else {
                        String log = s.getAllLogsAsString();
                        if (log == null) log = "";
                        call.reject("FFmpeg: " + log.substring(Math.max(0, log.length() - 600)));
                    }
                },
                null,
                st -> {
                    if (duration > 0) progress(id, st.getTime() / 1000.0 / duration);
                }
            );
        } catch (Exception e) {
            call.reject("FFmpeg не запустился: " + e.getMessage());
        }
    }

    @PluginMethod
    public void ffmpegCancel(PluginCall call) {
        FFmpegKit.cancel();
        call.resolve();
    }

    @PluginMethod
    public void probe(PluginCall call) {
        async(call, () -> {
            File f = resolve(call.getString("path"));
            FFprobeSession s = FFprobeKit.executeWithArguments(new String[] {
                "-v", "error", "-print_format", "json", "-show_format", "-show_streams", f.getPath()
            });
            if (!ReturnCode.isSuccess(s.getReturnCode())) throw new IOException("Файл не похож на видео или повреждён");
            JSObject r = new JSObject();
            r.put("json", s.getOutput());
            call.resolve(r);
        });
    }

    // ---------- сеть (потоково, минуя память WebView) ----------

    private HttpURLConnection open(PluginCall call, String method) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(call.getString("url")).openConnection();
        c.setRequestMethod(method);
        c.setConnectTimeout(8000);
        c.setReadTimeout(120000);
        String token = call.getString("token", "");
        if (token != null && !token.isEmpty()) c.setRequestProperty("X-Token", token);
        return c;
    }

    private String body(HttpURLConnection c) throws IOException {
        InputStream in = c.getResponseCode() < 400 ? c.getInputStream() : c.getErrorStream();
        if (in == null) return "";
        try (InputStream is = in; ByteArrayOutputStream os = new ByteArrayOutputStream()) {
            byte[] b = new byte[8192];
            int n;
            while ((n = is.read(b)) > 0) os.write(b, 0, n);
            return os.toString("UTF-8");
        }
    }

    private void finish(PluginCall call, HttpURLConnection c) throws IOException {
        JSObject r = new JSObject();
        r.put("status", c.getResponseCode());
        r.put("body", body(c));
        c.disconnect();
        call.resolve(r);
    }

    @PluginMethod
    public void http(PluginCall call) {
        async(call, () -> {
            HttpURLConnection c = open(call, call.getString("method", "GET"));
            String payload = call.getString("body");
            if (payload != null) {
                byte[] b = payload.getBytes(StandardCharsets.UTF_8);
                c.setDoOutput(true);
                c.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                c.setFixedLengthStreamingMode(b.length);
                try (OutputStream os = c.getOutputStream()) {
                    os.write(b);
                }
            }
            finish(call, c);
        });
    }

    @PluginMethod
    public void upload(PluginCall call) {
        async(call, () -> {
            File f = resolve(call.getString("path"));
            HttpURLConnection c = open(call, "PUT");
            c.setDoOutput(true);
            c.setRequestProperty("Content-Type", "application/octet-stream");
            c.setFixedLengthStreamingMode(f.length());
            try (InputStream in = new FileInputStream(f); OutputStream os = c.getOutputStream()) {
                copy(in, os, f.length(), call.getString("id", "upload"));
            }
            finish(call, c);
        });
    }

    @PluginMethod
    public void download(PluginCall call) {
        async(call, () -> {
            HttpURLConnection c = open(call, "GET");
            if (c.getResponseCode() != 200) throw new IOException("Сервер ответил " + c.getResponseCode());
            File dest = resolveForWrite(call.getString("path"));
            File tmp = new File(dest.getPath() + ".part");
            try (InputStream in = c.getInputStream(); OutputStream os = new FileOutputStream(tmp)) {
                copy(in, os, c.getContentLengthLong(), call.getString("id", "download"));
            }
            if (!tmp.renameTo(dest)) throw new IOException("Не удалось сохранить " + dest.getName());
            call.resolve();
        });
    }

    // ---------- галерея и экран ----------

    @PluginMethod
    public void saveToGallery(PluginCall call) {
        async(call, () -> {
            File f = resolve(call.getString("path"));
            ContentResolver cr = getContext().getContentResolver();
            ContentValues v = new ContentValues();
            v.put(MediaStore.Video.Media.DISPLAY_NAME, call.getString("name", "dub.mp4"));
            v.put(MediaStore.Video.Media.MIME_TYPE, "video/mp4");
            v.put(MediaStore.Video.Media.RELATIVE_PATH, Environment.DIRECTORY_MOVIES + "/DubLab");
            v.put(MediaStore.Video.Media.IS_PENDING, 1);
            Uri uri = cr.insert(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, v);
            if (uri == null) throw new IOException("Галерея не приняла файл");
            try {
                try (InputStream in = new FileInputStream(f); OutputStream os = cr.openOutputStream(uri)) {
                    if (os == null) throw new IOException("Галерея не приняла файл");
                    copy(in, os, f.length(), "gallery");
                }
                v.clear();
                v.put(MediaStore.Video.Media.IS_PENDING, 0);
                cr.update(uri, v, null, null);
            } catch (Exception e) {
                cr.delete(uri, null, null);
                throw e;
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void keepAwake(PluginCall call) {
        boolean on = Boolean.TRUE.equals(call.getBoolean("on", false));
        getActivity().runOnUiThread(() -> {
            if (on) getActivity().getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            else getActivity().getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            call.resolve();
        });
    }
}

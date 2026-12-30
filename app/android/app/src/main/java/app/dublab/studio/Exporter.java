package app.dublab.studio;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.net.Uri;
import android.os.Environment;
import android.provider.MediaStore;
import com.arthenica.ffmpegkit.FFmpegKitConfig;
import java.io.File;
import java.io.IOException;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Экспорт: звук сводится кусками по две минуты, затем одной командой кладётся рядом с исходной
 * картинкой прямо в файл галереи — без ещё одной копии фильма на диске.
 * Сами команды строит www/js/mixdown.js.
 */
final class Exporter implements Work {
    static final String OUT = "@OUT@";

    private final Context ctx;
    private final JSONArray steps;
    private final File tmp;
    private final String name;
    private final long need;
    private final Ff ff = new Ff();
    private volatile boolean stopped;

    /** need — сколько свободного места понадобится, байт */
    Exporter(Context ctx, JSONArray steps, File tmp, String name, long need) {
        this.ctx = ctx;
        this.steps = steps;
        this.tmp = tmp;
        this.name = name;
        this.need = need;
    }

    @Override
    public void stop() {
        stopped = true;
        ff.stop();
    }

    @Override
    public boolean run(Progress progress) throws Exception {
        if (tmp.getUsableSpace() < need) {
            throw new IOException("Мало места: для экспорта нужно около " + (need >> 20) + " МБ, свободно " + (tmp.getUsableSpace() >> 20) + " МБ");
        }
        ContentResolver cr = ctx.getContentResolver();
        Uri uri = null;
        boolean ok = false;
        try {
            double total = 0, done = 0;
            for (int i = 0; i < steps.length(); i++) total += steps.getJSONObject(i).getDouble("weight");
            for (int i = 0; i < steps.length(); i++) {
                if (stopped) return false;
                JSONObject s = steps.getJSONObject(i);
                JSONArray a = s.getJSONArray("args");
                String[] args = new String[a.length()];
                for (int k = 0; k < args.length; k++) {
                    args[k] = a.getString(k);
                    if (OUT.equals(args[k])) {
                        uri = create(cr);
                        args[k] = FFmpegKitConfig.getSafParameter(ctx, uri, "rw");
                    }
                }
                double w = s.getDouble("weight"), base = done, all = total;
                ff.run(s.getDouble("duration"), p -> progress.at((base + w * p) / all), args);
                done += w;
                progress.at(done / total);
            }
            ContentValues v = new ContentValues();
            v.put(MediaStore.Video.Media.IS_PENDING, 0);
            cr.update(uri, v, null, null);
            ok = true;
            return true;
        } catch (IOException e) {
            if (stopped) return false;
            throw e;
        } finally {
            if (!ok && uri != null) cr.delete(uri, null, null);
            wipe(tmp);
        }
    }

    private Uri create(ContentResolver cr) throws IOException {
        ContentValues v = new ContentValues();
        v.put(MediaStore.Video.Media.DISPLAY_NAME, name);
        v.put(MediaStore.Video.Media.MIME_TYPE, "video/mp4");
        v.put(MediaStore.Video.Media.RELATIVE_PATH, Environment.DIRECTORY_MOVIES + "/DubLab");
        v.put(MediaStore.Video.Media.IS_PENDING, 1);
        Uri uri = cr.insert(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, v);
        if (uri == null) throw new IOException("Галерея не приняла файл");
        return uri;
    }

    static void wipe(File f) {
        File[] kids = f.listFiles();
        if (kids != null) for (File k : kids) wipe(k);
        f.delete();
    }
}

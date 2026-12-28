package app.dublab.studio;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.IBinder;
import android.os.PowerManager;
import android.util.Log;
import java.io.File;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;

/** Держит разбор живым, когда приложение свёрнуто или экран погас. Серии разбираются по очереди. */
public class AnalyzeService extends Service {
    interface Events {
        void onEvent(String id, String status, double progress, String error);
    }

    private static final String CHANNEL = "analyze";
    private static final ExecutorService QUEUE = Executors.newSingleThreadExecutor();
    private static final Map<String, Analyzer> LIVE = new LinkedHashMap<>();
    private static final Map<String, Future<?>> JOBS = new LinkedHashMap<>();
    private static AnalyzeService service;
    private static String current;
    private static boolean stopEarly;
    private static int shown = -1;
    static volatile Events events;

    /** Поставить серию в очередь. Повторный вызов для той же серии безвреден. */
    static synchronized void submit(Context c, String id, File dir, File video, double duration, String lang) {
        if (JOBS.containsKey(id)) return;
        Context app = c.getApplicationContext();
        try {
            app.startForegroundService(new Intent(app, AnalyzeService.class));
        } catch (RuntimeException e) {
            Log.w("DubLab", "Фоновая служба не запустилась, работаем без неё", e);
        }
        JOBS.put(id, QUEUE.submit(() -> work(app, id, dir, video, duration, lang)));
    }

    static synchronized void cancel(String id) {
        Future<?> f = JOBS.get(id);
        if (f == null) return;
        Analyzer a = LIVE.get(id);
        if (a != null) a.stop();
        else if (id.equals(current)) stopEarly = true; // модели ещё открываются
        else {
            f.cancel(false);
            finished(id);
        }
    }

    static synchronized boolean busy(String id) {
        return JOBS.containsKey(id);
    }

    private static void work(Context app, String id, File dir, File video, double duration, String lang) {
        PowerManager.WakeLock lock = ((PowerManager) app.getSystemService(Context.POWER_SERVICE)).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "DubLab:analyze");
        lock.acquire(3 * 60 * 60 * 1000L);
        String status = "stopped", error = null;
        synchronized (AnalyzeService.class) {
            current = id;
            stopEarly = false;
        }
        try (Analyzer a = new Analyzer(app, dir, video, duration, lang, p -> {
            notifyProgress(p);
            emit(id, "run", p, null);
        })) {
            synchronized (AnalyzeService.class) {
                LIVE.put(id, a);
                if (stopEarly) a.stop();
            }
            if (a.run()) status = "done";
        } catch (Throwable e) { // в том числе нехватка памяти и сбой загрузки библиотек
            Log.e("DubLab", "Разбор не удался", e);
            status = "error";
            error = e.getMessage() == null ? e.toString() : e.getMessage();
        } finally {
            lock.release();
            finished(id);
        }
        emit(id, status, 1, error);
    }

    private static void emit(String id, String status, double p, String error) {
        Events e = events;
        if (e != null) e.onEvent(id, status, p, error);
    }

    private static synchronized void finished(String id) {
        LIVE.remove(id);
        JOBS.remove(id);
        if (id.equals(current)) current = null;
        if (JOBS.isEmpty() && service != null) {
            service.stopForeground(STOP_FOREGROUND_REMOVE);
            service.stopSelf();
        }
    }

    private static synchronized void notifyProgress(double p) {
        int percent = (int) Math.round(p * 100);
        if (percent == shown) return; // система выбрасывает слишком частые уведомления
        shown = percent;
        if (service != null) ((NotificationManager) service.getSystemService(NOTIFICATION_SERVICE)).notify(1, service.note(percent));
    }

    private Notification note(int percent) {
        PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE);
        return new Notification.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_note)
            .setContentTitle("Анализирую видео")
            .setContentText(percent + "%")
            .setProgress(100, percent, percent == 0)
            .setContentIntent(open)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .build();
    }

    @Override
    public void onCreate() {
        super.onCreate();
        NotificationChannel ch = new NotificationChannel(CHANNEL, "Разбор видео", NotificationManager.IMPORTANCE_LOW);
        ((NotificationManager) getSystemService(NOTIFICATION_SERVICE)).createNotificationChannel(ch);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        startForeground(1, note(0), ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
        synchronized (AnalyzeService.class) {
            service = this;
            if (JOBS.isEmpty()) { // успели закончить раньше, чем служба поднялась
                stopForeground(STOP_FOREGROUND_REMOVE);
                stopSelf();
            }
        }
        return START_NOT_STICKY;
    }

    @Override
    public void onDestroy() {
        synchronized (AnalyzeService.class) {
            if (service == this) service = null;
        }
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}

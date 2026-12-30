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
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;

/**
 * Держит разбор и экспорт живыми, когда приложение свёрнуто или экран погас.
 * Разборы идут по очереди, экспорт — своей очередью и разбора не ждёт.
 */
public class WorkService extends Service {
    interface Events {
        void onEvent(String kind, String id, String status, double progress, String error);
    }

    private static final class Job {
        String kind, id, title;
        Future<?> future;
        Work work;
        boolean started, stop;
        int percent;
    }

    static final String ANALYZE = "analysis", EXPORT = "export";
    private static final String CHANNEL = "work";
    private static final Map<String, ExecutorService> QUEUES = new LinkedHashMap<>();
    private static final Map<String, Job> JOBS = new LinkedHashMap<>();
    private static WorkService service;
    static volatile Events events;

    /** Поставить в очередь. Повторный вызов для той же работы безвреден. */
    static synchronized void submit(Context c, String kind, String id, String title, Callable<Work> factory) {
        String key = kind + id;
        if (JOBS.containsKey(key)) return;
        Context app = c.getApplicationContext();
        Job j = new Job();
        j.kind = kind;
        j.id = id;
        j.title = title;
        JOBS.put(key, j);
        try {
            app.startForegroundService(new Intent(app, WorkService.class));
        } catch (RuntimeException e) {
            Log.w("DubLab", "Фоновая служба не запустилась, работаем без неё", e);
        }
        j.future = QUEUES.computeIfAbsent(kind, k -> Executors.newSingleThreadExecutor()).submit(() -> work(app, j, factory));
    }

    static synchronized void cancel(String kind, String id) {
        Job j = JOBS.get(kind + id);
        if (j == null) return;
        j.stop = true;
        if (j.work != null) j.work.stop();
        else if (!j.started) {
            j.future.cancel(false);
            finished(j);
        }
    }

    static synchronized boolean busy(String kind, String id) {
        return JOBS.containsKey(kind + id);
    }

    /** Процент идущей работы или -1 */
    static synchronized int percent(String kind, String id) {
        Job j = JOBS.get(kind + id);
        return j == null ? -1 : j.percent;
    }

    private static void work(Context app, Job j, Callable<Work> factory) {
        PowerManager.WakeLock lock = ((PowerManager) app.getSystemService(Context.POWER_SERVICE)).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "DubLab:work");
        lock.acquire(12 * 60 * 60 * 1000L);
        String status = "stopped", error = null;
        synchronized (WorkService.class) {
            j.started = true;
        }
        try (Work w = factory.call()) {
            synchronized (WorkService.class) {
                j.work = w;
                if (j.stop) w.stop();
            }
            boolean ok = w.run(p -> {
                note(j, p);
                emit(j, "run", p, null);
            });
            if (ok) status = "done";
        } catch (Throwable e) { // в том числе нехватка памяти и сбой загрузки библиотек
            if (!j.stop) {
                Log.e("DubLab", "Работа не удалась", e);
                status = "error";
                error = e.getMessage() == null ? e.toString() : e.getMessage();
            }
        } finally {
            lock.release();
            finished(j);
        }
        emit(j, status, 1, error);
    }

    private static void emit(Job j, String status, double p, String error) {
        Events e = events;
        if (e != null) e.onEvent(j.kind, j.id, status, p, error);
    }

    private static synchronized void finished(Job j) {
        JOBS.remove(j.kind + j.id);
        if (JOBS.isEmpty() && service != null) {
            service.stopForeground(STOP_FOREGROUND_REMOVE);
            service.stopSelf();
        } else notifyNow();
    }

    private static synchronized void note(Job j, double p) {
        int percent = (int) Math.floor(p * 100);
        if (percent == j.percent) return; // система выбрасывает слишком частые уведомления
        j.percent = percent;
        notifyNow();
    }

    private static void notifyNow() {
        if (service != null) ((NotificationManager) service.getSystemService(NOTIFICATION_SERVICE)).notify(1, service.build());
    }

    private Notification build() {
        String title = "DubLab", text = "";
        int percent = 0;
        synchronized (WorkService.class) {
            for (Job j : JOBS.values()) {
                if (!j.started) continue;
                title = j.title;
                percent = j.percent;
                text += (text.isEmpty() ? "" : " · ") + (EXPORT.equals(j.kind) ? "Собираю видео " : "Анализирую видео ") + percent + "%";
            }
        }
        PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE);
        return new Notification.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_note)
            .setContentTitle(title)
            .setContentText(text)
            .setProgress(100, percent, percent == 0)
            .setContentIntent(open)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .build();
    }

    @Override
    public void onCreate() {
        super.onCreate();
        NotificationChannel ch = new NotificationChannel(CHANNEL, "Обработка и экспорт", NotificationManager.IMPORTANCE_LOW);
        ((NotificationManager) getSystemService(NOTIFICATION_SERVICE)).createNotificationChannel(ch);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        startForeground(1, build(), ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
        synchronized (WorkService.class) {
            service = this;
            if (JOBS.isEmpty()) { // успели закончить раньше, чем служба поднялась
                stopForeground(STOP_FOREGROUND_REMOVE);
                stopSelf();
            }
        }
        return START_NOT_STICKY;
    }

    /** Android 15+ даёт фоновой службе 6 часов в сутки. Разбор сохранён и продолжится при следующем открытии. */
    @Override
    public void onTimeout(int startId, int type) {
        synchronized (WorkService.class) {
            for (Job j : JOBS.values()) {
                j.stop = true;
                if (j.work != null) j.work.stop();
            }
            service = null;
        }
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    @Override
    public void onDestroy() {
        synchronized (WorkService.class) {
            if (service == this) service = null;
        }
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}

package app.dublab.studio;

import com.arthenica.ffmpegkit.FFmpegKit;
import com.arthenica.ffmpegkit.FFmpegKitConfig;
import com.arthenica.ffmpegkit.FFmpegSession;
import com.arthenica.ffmpegkit.ReturnCode;
import java.io.IOException;
import java.util.Arrays;

/** Команды FFmpeg одна за другой, с процентами и остановкой посреди команды. */
final class Ff {
    private volatile long current;
    private volatile boolean stopped;

    void stop() {
        stopped = true;
        long id = current;
        if (id != 0) FFmpegKit.cancel(id);
    }

    void run(String... args) throws IOException {
        run(0, null, args);
    }

    void run(double duration, Work.Progress progress, String... args) throws IOException {
        if (stopped) throw new IOException("Остановлено");
        String[] full = new String[args.length + 3];
        full[0] = "-y";
        full[1] = "-loglevel";
        full[2] = "error";
        System.arraycopy(args, 0, full, 3, args.length);
        FFmpegSession s = FFmpegSession.create(full, null, null, st -> {
            if (progress != null && duration > 0) progress.at(Math.max(0, Math.min(1, st.getTime() / 1000.0 / duration)));
        });
        current = s.getSessionId();
        try {
            FFmpegKitConfig.ffmpegExecute(s);
        } finally {
            current = 0;
        }
        if (!ReturnCode.isSuccess(s.getReturnCode())) {
            if (stopped) throw new IOException("Остановлено");
            String log = s.getAllLogsAsString();
            if (log == null || log.isEmpty()) log = "код " + s.getReturnCode() + ", " + Arrays.toString(args);
            throw new IOException("FFmpeg: " + log.substring(Math.max(0, log.length() - 500)));
        }
    }
}

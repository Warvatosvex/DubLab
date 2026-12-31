package app.dublab.studio;

import android.content.Context;
import android.media.Image;
import android.media.MediaCodec;
import android.media.MediaCodecInfo;
import android.media.MediaFormat;
import android.media.MediaMuxer;
import com.arthenica.ffmpegkit.FFmpegKit;
import com.arthenica.ffmpegkit.FFmpegKitConfig;
import com.arthenica.ffmpegkit.FFmpegSession;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Уменьшенная картинка фильма для друга. FFmpeg декодирует и уменьшает кадры, H.264 делает кодек телефона.
 * Кодек вызываем сами: h264_mediacodec внутри FFmpeg иногда молча отдаёт пустое видео.
 */
final class LightCopy {
    private static final int FPS = 24;

    static int make(Context ctx, File src, File out, int w, int h, int bitrate, double duration, Work.Progress progress) throws IOException {
        String pipe = FFmpegKitConfig.registerNewFFmpegPipe(ctx);
        AtomicBoolean opened = new AtomicBoolean();
        FFmpegSession s = FFmpegKit.executeWithArgumentsAsync(new String[] {
            "-y", "-hide_banner", "-loglevel", "error", "-i", src.getPath(), "-map", "0:v:0", "-an", "-vf", "fps=" + FPS + ":start_time=0,scale=" + w + ":" + h + ",format=yuv420p", "-f", "rawvideo", pipe
        }, x -> {
            // FFmpeg не дошёл до записи: открываем трубу сами, иначе чтение ждало бы вечно
            if (!opened.get()) try (FileOutputStream o = new FileOutputStream(pipe)) {
                o.flush();
            } catch (IOException e) {
                // читатель уже ушёл
            }
        });
        MediaCodec codec = null;
        MediaMuxer mux = null;
        boolean started = false, ok = false;
        int fed = 0, written = 0, track = -1;
        try (InputStream in = new FileInputStream(pipe)) {
            opened.set(true);
            MediaFormat f = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, w, h);
            f.setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420Flexible);
            f.setInteger(MediaFormat.KEY_BIT_RATE, bitrate);
            f.setInteger(MediaFormat.KEY_FRAME_RATE, FPS);
            f.setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 2);
            codec = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_VIDEO_AVC);
            codec.configure(f, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE);
            codec.start();
            mux = new MediaMuxer(out.getPath(), MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4);
            byte[] frame = new byte[w * h * 3 / 2];
            MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
            boolean end = false;
            long quiet = System.nanoTime();
            while (true) {
                if (!end) {
                    int i = codec.dequeueInputBuffer(5000);
                    if (i >= 0) {
                        long pts = fed * 1000000L / FPS;
                        if (in.readNBytes(frame, 0, frame.length) == frame.length) {
                            fill(codec.getInputImage(i), frame, w, h);
                            codec.queueInputBuffer(i, 0, frame.length, pts, 0);
                            if (++fed % 48 == 0) progress.at(Math.min(1, fed / (duration * FPS)));
                        } else {
                            codec.queueInputBuffer(i, 0, 0, pts, MediaCodec.BUFFER_FLAG_END_OF_STREAM);
                            end = true;
                        }
                        quiet = System.nanoTime();
                    }
                }
                int o = codec.dequeueOutputBuffer(info, end ? 10000 : 0);
                if (o == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                    track = mux.addTrack(codec.getOutputFormat());
                    mux.start();
                    started = true;
                } else if (o >= 0) {
                    ByteBuffer b = codec.getOutputBuffer(o);
                    if (info.size > 0 && (info.flags & MediaCodec.BUFFER_FLAG_CODEC_CONFIG) == 0) {
                        mux.writeSampleData(track, b, info);
                        written++;
                    }
                    codec.releaseOutputBuffer(o, false);
                    quiet = System.nanoTime();
                    if ((info.flags & MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) break;
                }
                if (System.nanoTime() - quiet > 20_000_000_000L) throw new IOException("Кодек телефона перестал отвечать");
            }
            if (written < Math.max(1, duration * FPS * 0.9)) throw new IOException("Получилось только " + written + " кадров");
            mux.stop();
            started = false;
            ok = true;
            return written;
        } catch (IllegalStateException | IllegalArgumentException e) {
            throw new IOException("Кодек телефона не справился: " + e.getMessage(), e);
        } finally {
            if (!ok) s.cancel();
            if (codec != null) codec.release();
            if (mux != null) try {
                if (started) mux.stop();
                mux.release();
            } catch (IllegalStateException e) {
                // файл всё равно неполный
            }
            if (!ok) out.delete();
            FFmpegKitConfig.closeFFmpegPipe(pipe);
        }
    }

    /** Плоскости кадра кодек раскладывает по-своему: у каждой свой шаг строки и отсчёта. */
    private static void fill(Image img, byte[] src, int w, int h) {
        int at = 0;
        for (int p = 0; p < 3; p++) {
            Image.Plane q = img.getPlanes()[p];
            ByteBuffer b = q.getBuffer();
            int pw = p == 0 ? w : w / 2, ph = p == 0 ? h : h / 2, row = q.getRowStride(), step = q.getPixelStride();
            for (int y = 0; y < ph; y++, at += pw) {
                if (step == 1) {
                    b.position(y * row);
                    b.put(src, at, pw);
                } else for (int x = 0; x < pw; x++) b.put(y * row + x * step, src[at + x]);
            }
        }
    }

    private LightCopy() {}
}

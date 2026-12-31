package app.dublab.studio;

import java.io.BufferedReader;
import java.io.File;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.io.RandomAccessFile;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.UUID;

/**
 * Перехват запросов в WebView не умеет отдавать байты дальше 2 ГБ от начала файла.
 * Такие фильмы плеер берёт с этого крошечного сервера: он слушает только сам телефон,
 * а в адресе стоит случайный ключ, без которого ответа нет.
 */
final class BigFiles {
    static final long LIMIT = Integer.MAX_VALUE - 1L;
    private static BigFiles one;
    private final ServerSocket socket;
    private final String key = UUID.randomUUID().toString();
    private final File root;

    private BigFiles(File root) throws IOException {
        this.root = root.getCanonicalFile();
        socket = new ServerSocket(0, 16, InetAddress.getByName("127.0.0.1"));
        Thread t = new Thread(this::listen, "big-files");
        t.setDaemon(true);
        t.start();
    }

    static synchronized String url(File root, String rel) throws IOException {
        if (one == null || one.socket.isClosed()) one = new BigFiles(root);
        return "http://127.0.0.1:" + one.socket.getLocalPort() + "/" + one.key + "/" + java.net.URLEncoder.encode(rel, "UTF-8");
    }

    private void listen() {
        while (!socket.isClosed()) {
            try {
                Socket s = socket.accept();
                Thread t = new Thread(() -> answer(s), "big-file");
                t.setDaemon(true);
                t.start();
            } catch (IOException e) {
                return;
            }
        }
    }

    private void answer(Socket s) {
        try (Socket c = s) {
            BufferedReader in = new BufferedReader(new InputStreamReader(c.getInputStream(), StandardCharsets.ISO_8859_1));
            String first = in.readLine(), line, range = null;
            while ((line = in.readLine()) != null && !line.isEmpty()) if (line.toLowerCase(Locale.ROOT).startsWith("range:")) range = line.substring(6).trim();
            if (first == null) return;
            OutputStream out = c.getOutputStream();
            String path = first.split(" ")[1], prefix = "/" + key + "/";
            int q = path.indexOf('?');
            if (q >= 0) path = path.substring(0, q);
            File f = path.startsWith(prefix) ? new File(root, URLDecoder.decode(path.substring(prefix.length()), "UTF-8")).getCanonicalFile() : null;
            if (f == null || !f.getPath().startsWith(root.getPath() + File.separator) || !f.isFile()) {
                out.write("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".getBytes(StandardCharsets.ISO_8859_1));
                return;
            }
            long size = f.length(), a = 0, b = size - 1;
            boolean part = range != null && range.matches("bytes=\\d+-\\d*");
            if (part) {
                String[] r = range.substring(6).split("-");
                a = Long.parseLong(r[0]);
                if (r.length > 1) b = Math.min(b, Long.parseLong(r[1]));
            }
            String head = a > b ? "HTTP/1.1 416 Range Not Satisfiable\r\nContent-Length: 0\r\n"
                : "HTTP/1.1 " + (part ? "206 Partial Content" : "200 OK") + "\r\nContent-Type: video/mp4\r\nContent-Length: " + (b - a + 1) + "\r\n" + (part ? "Content-Range: bytes " + a + "-" + b + "/" + size + "\r\n" : "");
            out.write((head + "Accept-Ranges: bytes\r\nAccess-Control-Allow-Origin: https://localhost\r\nConnection: close\r\n\r\n").getBytes(StandardCharsets.ISO_8859_1));
            if (a > b || first.startsWith("HEAD")) return;
            try (RandomAccessFile r = new RandomAccessFile(f, "r")) {
                r.seek(a);
                byte[] buf = new byte[1 << 16];
                for (long left = b - a + 1; left > 0; ) {
                    int n = r.read(buf, 0, (int) Math.min(buf.length, left));
                    if (n < 0) break;
                    out.write(buf, 0, n);
                    left -= n;
                }
            }
        } catch (IOException | RuntimeException e) {
            // плеер перемотал и закрыл соединение
        }
    }
}

package app.dublab.studio;

import android.net.Uri;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeWebViewClient;
import java.io.File;
import java.io.FileInputStream;
import java.io.FilterInputStream;
import java.io.IOException;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

/**
 * Отдаёт WebView файлы проектов. Встроенный в Capacitor способ считает размер в int,
 * поэтому в фильме тяжелее 2 ГБ перемотка дальше этой отметки ломается.
 */
final class FileClient extends BridgeWebViewClient {
    private static final String PREFIX = "/_capacitor_file_";
    private final String root;
    private final String host;

    FileClient(Bridge bridge) throws IOException {
        super(bridge);
        root = bridge.getContext().getFilesDir().getCanonicalPath() + File.separator;
        host = bridge.getHost();
    }

    @Override
    public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
        Uri u = request.getUrl();
        String path = u.getPath();
        if (path != null && path.startsWith(PREFIX) && host.equals(u.getHost())) {
            try {
                File f = new File(path.substring(PREFIX.length())).getCanonicalFile();
                if (f.getPath().startsWith(root) && f.isFile()) return serve(f, request);
            } catch (IOException e) {
                // ниже ответит Capacitor
            }
        }
        return super.shouldInterceptRequest(view, request);
    }

    private static WebResourceResponse serve(File f, WebResourceRequest request) throws IOException {
        long size = f.length(), from = 0, to = size - 1;
        String range = null;
        for (Map.Entry<String, String> h : request.getRequestHeaders().entrySet()) if ("range".equalsIgnoreCase(h.getKey())) range = h.getValue();
        Map<String, String> head = new HashMap<>();
        head.put("Accept-Ranges", "bytes");
        head.put("Cache-Control", "no-cache");
        boolean part = range != null && range.matches("bytes=\\d+-\\d*");
        if (part) {
            String[] r = range.substring(6).split("-");
            from = Long.parseLong(r[0]);
            if (r.length > 1) to = Math.min(to, Long.parseLong(r[1]));
            if (from > to) return new WebResourceResponse("text/plain", null, 416, "Range Not Satisfiable", head, null);
            head.put("Content-Range", "bytes " + from + "-" + to + "/" + size);
        }
        head.put("Content-Length", String.valueOf(to - from + 1));
        // К нужному байту WebView перематывает поток сам, через skip(). available() возвращает int:
        // ноль значит «неизвестно», и проверка границ в 2 ГБ не срабатывает.
        FilterInputStream in = new FilterInputStream(new FileInputStream(f)) {
            @Override
            public int available() {
                return 0;
            }
        };
        return new WebResourceResponse(mime(f.getName()), null, part ? 206 : 200, part ? "Partial Content" : "OK", head, in);
    }

    private static String mime(String name) {
        String ext = name.substring(name.lastIndexOf('.') + 1).toLowerCase(Locale.ROOT);
        switch (ext) {
            case "mp4": return "video/mp4";
            case "m4a": return "audio/mp4";
            case "wav": return "audio/wav";
            case "jpg": return "image/jpeg";
            case "json": return "application/json";
            default: return "application/octet-stream";
        }
    }
}

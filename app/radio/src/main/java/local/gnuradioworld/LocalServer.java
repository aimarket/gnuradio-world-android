package local.gnuradioworld;

import android.content.Context;
import android.util.Log;

import java.io.BufferedOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.atomic.AtomicLong;

/**
 * DESIGN.md section 3: route B's small HTTP server, 127.0.0.1 only, serving
 * the same assets/site/ tree as route A's WebView interceptor (both go
 * through SiteFiles + CoiHeaders). GET and HEAD, one Range, keep-alive, a
 * bounded thread pool, large files streamed.
 */
final class LocalServer implements Runnable {
    private static final String TAG = "GRW-SERVER";
    private static final int MAX_LINE = 8192, MAX_HEADERS = 100; // far more than any browser sends

    private final Context appContext;
    // A real browser keeps several keep-alive connections open per origin (6 is
    // Chrome's classic default) even when idle; sized well above that so idle
    // connections (see the timeout below) can never starve a fresh request.
    private final ExecutorService pool = Executors.newFixedThreadPool(16);
    private ServerSocket serverSocket;
    private volatile boolean running;
    private int port = -1;
    final AtomicLong lastRequestAt = new AtomicLong(System.currentTimeMillis());

    LocalServer(Context context) {
        this.appContext = context.getApplicationContext();
    }

    /** Binds 8090..8099, first free wins. Returns the chosen port. */
    synchronized int start() throws IOException {
        if (running) return port;
        IOException last = null;
        for (int p = 8090; p <= 8099; p++) {
            try {
                serverSocket = new ServerSocket(p, 50, InetAddress.getByName("127.0.0.1"));
                port = p;
                running = true;
                new Thread(this, "LocalServer-accept").start();
                Log.i(TAG, "listening on 127.0.0.1:" + port);
                return port;
            } catch (IOException e) {
                last = e;
            }
        }
        throw last != null ? last : new IOException("no free port 8090-8099");
    }

    synchronized void stop() {
        running = false;
        try { if (serverSocket != null) serverSocket.close(); } catch (IOException ignored) {}
        pool.shutdownNow();
        Log.i(TAG, "stopped");
    }

    int port() { return port; }

    @Override
    public void run() {
        while (running) {
            try {
                Socket s = serverSocket.accept();
                try {
                    pool.execute(() -> handle(s));
                } catch (RejectedExecutionException stopping) { // Stop was tapped in this very moment
                    s.close();
                }
            } catch (IOException e) {
                if (running) Log.w(TAG, "accept failed: " + e);
            }
        }
    }

    private void handle(Socket socket) {
        try (Socket s = socket) {
            s.setSoTimeout(5000); // frees the thread quickly once a client stops reusing the connection
            InputStream in = s.getInputStream();
            OutputStream rawOut = s.getOutputStream();
            // One socket, possibly several keep-alive requests.
            while (true) {
                RequestLine req = readRequestLine(in);
                if (req == null) return; // client closed, or idle timeout
                lastRequestAt.set(System.currentTimeMillis());
                Map<String, String> headers = readHeaders(in);
                boolean keepAlive = !"close".equalsIgnoreCase(headers.get("connection"));
                boolean ok = respond(req, headers, rawOut);
                rawOut.flush();
                if (!ok || !keepAlive) return;
            }
        } catch (SocketTimeoutException ignored) {
            // idle keep-alive connection timed out; normal.
        } catch (IOException | RuntimeException e) {
            // Also RuntimeException: on Android an uncaught one ends the whole app, and any app on the phone can send requests here.
            Log.d(TAG, "connection ended: " + e);
        }
    }

    private static final class RequestLine { String method, path, version; }

    private RequestLine readRequestLine(InputStream in) throws IOException {
        String line = readLine(in);
        if (line == null || line.isEmpty()) return null;
        String[] parts = line.split(" ");
        if (parts.length != 3) throw new IOException("bad request line: " + line);
        RequestLine r = new RequestLine();
        r.method = parts[0];
        r.path = parts[1];
        r.version = parts[2];
        return r;
    }

    private Map<String, String> readHeaders(InputStream in) throws IOException {
        Map<String, String> headers = new java.util.HashMap<>();
        String line;
        while ((line = readLine(in)) != null && !line.isEmpty()) {
            int colon = line.indexOf(':');
            if (headers.size() >= MAX_HEADERS) throw new IOException("too many headers");
            if (colon > 0) headers.put(line.substring(0, colon).trim().toLowerCase(java.util.Locale.ROOT),
                    line.substring(colon + 1).trim());
        }
        return headers;
    }

    private String readLine(InputStream in) throws IOException {
        java.io.ByteArrayOutputStream buf = new java.io.ByteArrayOutputStream();
        int b;
        boolean any = false;
        while ((b = in.read()) != -1) {
            any = true;
            if (b == '\n') break;
            if (b != '\r') buf.write(b);
            if (buf.size() > MAX_LINE) throw new IOException("line too long");
        }
        if (!any && buf.size() == 0) return null; // stream closed with nothing read
        return buf.toString(StandardCharsets.UTF_8.name());
    }

    /** @return whether the connection may be kept alive. */
    private boolean respond(RequestLine req, Map<String, String> headers, OutputStream rawOut) throws IOException {
        // respondInner() writes into this wrapper. Flushing rawOut does not flush
        // the bytes still in the wrapper, and the end of the response would never
        // reach the socket (Chrome: net::ERR_CONTENT_LENGTH_MISMATCH). So the
        // wrapper is flushed here, on every return path.
        BufferedOutputStream out = new BufferedOutputStream(rawOut);
        try {
            return respondInner(req, headers, out);
        } finally {
            out.flush();
        }
    }

    private boolean respondInner(RequestLine req, Map<String, String> headers, BufferedOutputStream out) throws IOException {
        // Only 127.0.0.1 / localhost, on our own port -- never a hostname that
        // could be used to make this look like a public server (DESIGN.md section 3).
        String host = headers.get("host");
        String okHost1 = "127.0.0.1:" + port, okHost2 = "localhost:" + port;
        if (host == null || !(host.equals(okHost1) || host.equals(okHost2))) {
            writeStatus(out, 400, "Bad Request", null, 0, null);
            return false;
        }
        if (!req.method.equals("GET") && !req.method.equals("HEAD")) {
            writeStatus(out, 405, "Method Not Allowed", null, 0, null);
            return false;
        }

        String urlPath = req.path;
        int q = urlPath.indexOf('?');
        if (q >= 0) urlPath = urlPath.substring(0, q);
        String assetPath = SiteFiles.normalize(urlPath);
        if (assetPath == null) {
            writeStatus(out, 404, "Not Found", "text/plain", 0, null);
            Log.i(TAG, "404 (invalid path) " + req.path);
            return true;
        }

        SiteFiles.Opened file;
        try {
            file = SiteFiles.open(appContext.getAssets(), assetPath);
        } catch (IOException notFound) {
            writeStatus(out, 404, "Not Found", "text/plain", 0, null);
            Log.i(TAG, "404 " + req.path);
            return true;
        }
        try (InputStream content = file.stream) {
            ByteRange range = ByteRange.of(headers.get("range"), file.total);
            if (!range.satisfiable) {
                writeStatus(out, 416, "Range Not Satisfiable", null, 0, range.contentRange(file.total));
                return true;
            }
            Map<String, String> extra = new java.util.LinkedHashMap<>();
            extra.put("Accept-Ranges", "bytes");
            if (range.partial) extra.put("Content-Range", range.contentRange(file.total));
            writeStatus(out, range.partial ? 206 : 200, range.partial ? "Partial Content" : "OK",
                    SiteFiles.contentType(assetPath), range.length(), null, extra);
            if (req.method.equals("GET")) {
                skipFully(content, range.start);
                copyExactly(content, out, range.length());
            }
        }
        Log.i(TAG, "200 " + req.path);
        return true;
    }

    /** InputStream.skip() may skip fewer bytes than asked, without saying so. */
    private static void skipFully(InputStream in, long toSkip) throws IOException {
        while (toSkip > 0) {
            long skipped = in.skip(toSkip);
            if (skipped <= 0) break;
            toSkip -= skipped;
        }
        while (toSkip > 0 && in.read() >= 0) toSkip--;
    }

    private void writeStatus(BufferedOutputStream out, int code, String reason, String contentType,
                              long contentLength, String contentRangeOnError) throws IOException {
        writeStatus(out, code, reason, contentType, contentLength, contentRangeOnError, java.util.Collections.emptyMap());
    }

    private void writeStatus(BufferedOutputStream out, int code, String reason, String contentType,
                              long contentLength, String contentRangeOnError, Map<String, String> extraHeaders) throws IOException {
        StringBuilder sb = new StringBuilder();
        sb.append("HTTP/1.1 ").append(code).append(' ').append(reason).append("\r\n");
        sb.append("Connection: keep-alive\r\n");
        if (contentType != null) sb.append("Content-Type: ").append(contentType).append("\r\n");
        if (contentLength >= 0) sb.append("Content-Length: ").append(contentLength).append("\r\n");
        if (contentRangeOnError != null) sb.append("Content-Range: ").append(contentRangeOnError).append("\r\n");
        for (Map.Entry<String, String> e : extraHeaders.entrySet()) {
            sb.append(e.getKey()).append(": ").append(e.getValue()).append("\r\n");
        }
        // DESIGN.md section 3: headers on every answer, including errors.
        for (Map.Entry<String, String> e : CoiHeaders.forResponse().entrySet()) {
            sb.append(e.getKey()).append(": ").append(e.getValue()).append("\r\n");
        }
        sb.append("\r\n");
        out.write(sb.toString().getBytes(StandardCharsets.UTF_8));
        out.flush();
    }

    private static void copyExactly(InputStream in, OutputStream out, long length) throws IOException {
        byte[] buf = new byte[64 * 1024];
        long remaining = length;
        while (remaining > 0) {
            int n = in.read(buf, 0, (int) Math.min(buf.length, remaining));
            if (n < 0) break;
            out.write(buf, 0, n);
            remaining -= n;
        }
    }

}

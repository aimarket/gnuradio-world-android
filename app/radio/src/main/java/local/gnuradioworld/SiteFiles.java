package local.gnuradioworld;

import android.content.res.AssetFileDescriptor;
import android.content.res.AssetManager;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;

/**
 * DESIGN.md section 3: "one class turns a URL path into a file from the APK
 * plus its headers, and both routes use it." This class does only the path
 * part (decode + validate + which asset + which content type); the headers
 * (same for both routes) live in CoiHeaders, and each route (the WebView
 * interceptor in RadioActivity, or LocalServer) turns it into its
 * own response type.
 *
 * Every file under app/src/main/assets/site/ is the packaged site
 * (tools/make-site.mjs's output). Nothing outside assets/site/ is reachable.
 */
final class SiteFiles {
    private SiteFiles() {}

    /** MIME map copied from upstream scripts/http-support.mjs (DESIGN.md section 3). */
    private static final Map<String, String> MIME = new HashMap<>();
    static {
        MIME.put("css", "text/css");
        MIME.put("data", "application/octet-stream");
        MIME.put("gif", "image/gif");
        MIME.put("grc", "application/x-yaml; charset=utf-8");
        MIME.put("html", "text/html; charset=utf-8");
        MIME.put("ico", "image/x-icon");
        MIME.put("jpeg", "image/jpeg");
        MIME.put("jpg", "image/jpeg");
        MIME.put("js", "text/javascript; charset=utf-8");
        MIME.put("json", "application/json");
        MIME.put("map", "application/json");
        MIME.put("mjs", "text/javascript; charset=utf-8");
        MIME.put("png", "image/png");
        MIME.put("py", "text/x-python; charset=utf-8");
        MIME.put("svg", "image/svg+xml");
        MIME.put("ttf", "font/ttf");
        MIME.put("txt", "text/plain; charset=utf-8");
        // A wrong type here stops streaming compilation of the WASM module
        // (DESIGN.md section 3) -- Emscripten/Qt falls back to a slow
        // ArrayBuffer compile, or in stricter cases refuses to instantiate.
        MIME.put("wasm", "application/wasm");
        MIME.put("woff", "font/woff");
        MIME.put("woff2", "font/woff2");
        MIME.put("whl", "application/zip");
        MIME.put("zip", "application/zip");
        MIME.put("xml", "application/xml; charset=utf-8");
        MIME.put("sigmf-meta", "application/json");
        MIME.put("sigmf-data", "application/octet-stream");
        MIME.put("", "text/plain; charset=utf-8"); // LICENSE, the only file without an extension
    }

    static String contentType(String assetPath) {
        String name = assetPath;
        int slash = name.lastIndexOf('/');
        if (slash >= 0) name = name.substring(slash + 1);
        // sigmf-meta/-data are two-part "extensions"; check those before the
        // last dot alone, which would otherwise see only "meta"/"data".
        if (name.endsWith(".sigmf-meta")) return MIME.get("sigmf-meta");
        if (name.endsWith(".sigmf-data")) return MIME.get("sigmf-data");
        int dot = name.lastIndexOf('.');
        String ext = dot >= 0 ? name.substring(dot + 1).toLowerCase(java.util.Locale.ROOT) : "";
        String type = MIME.get(ext);
        return type != null ? type : "application/octet-stream";
    }


    /**
     * urlPath is the request path (e.g. "/", "/runner/build/runner.wasm"),
     * NOT yet percent-decoded. Returns null for anything that must be a 404:
     * a path that can't be decoded, escapes the site root, or (deliberately,
     * per DESIGN.md: "never a fallback page") simply doesn't exist is also
     * null here -- callers check existence themselves via AssetManager, this
     * method only rules out what must never be attempted.
     */
    static String normalize(String urlPath) {
        if (urlPath == null) return null;
        String decoded;
        try {
            // path segments only; a literal '+' in a filename is rare enough
            // that URLDecoder's query-string convention (+ -> space) is an
            // acceptable simplification here.
            decoded = URLDecoder.decode(urlPath, StandardCharsets.UTF_8.name());
        } catch (Exception e) {
            return null;
        }
        if (decoded.indexOf('\0') >= 0 || decoded.indexOf('\\') >= 0) return null;
        // Strip query/fragment defensively (callers normally pass a bare path).
        int q = decoded.indexOf('?');
        if (q >= 0) decoded = decoded.substring(0, q);
        int h = decoded.indexOf('#');
        if (h >= 0) decoded = decoded.substring(0, h);
        if (!decoded.startsWith("/")) decoded = "/" + decoded;

        // Reject any ".." segment outright, rather than resolving and
        // re-checking containment -- simpler to get right, and this is a
        // read-only, no-symlink asset tree so there is nothing to resolve.
        for (String segment : decoded.split("/", -1)) {
            if (segment.equals("..")) return null;
        }

        String rel = decoded.substring(1); // drop leading '/'
        if (rel.isEmpty() || rel.equals("example_flowgraphs")) {
            // The editor fetches the bare path (DESIGN.md section 3 / section
            // 4): "/" (and any folder) gives index.html, but
            // "/example_flowgraphs" is the one exception, matching upstream's
            // server.mjs and scripts/assemble-site.mjs -- it gives the
            // directory listing that make-site.mjs bakes into index.json.
            rel = rel.isEmpty() ? "index.html" : "example_flowgraphs/index.json";
        } else if (rel.endsWith("/")) {
            rel = rel + "index.html";
        }
        return rel;
    }

    /** A file of the site from its first byte, and its full size. */
    static final class Opened {
        final InputStream stream;
        final long total;
        Opened(InputStream stream, long total) { this.stream = stream; this.total = total; }
    }

    /** Files that the APK stores compressed are read into memory, because only then is their size known. Throws if there is no such file. */
    static Opened open(AssetManager assets, String assetPath) throws IOException {
        String full = "site/" + assetPath;
        try {
            AssetFileDescriptor afd = assets.openFd(full);
            return new Opened(afd.createInputStream(), afd.getLength());
        } catch (IOException compressedOrMissing) {
            try (InputStream in = assets.open(full)) {
                ByteArrayOutputStream all = new ByteArrayOutputStream();
                byte[] buf = new byte[65536];
                for (int n; (n = in.read(buf)) > 0; ) all.write(buf, 0, n);
                return new Opened(new ByteArrayInputStream(all.toByteArray()), all.size());
            }
        }
    }
}

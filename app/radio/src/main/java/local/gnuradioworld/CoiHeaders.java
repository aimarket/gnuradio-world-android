package local.gnuradioworld;

import java.util.LinkedHashMap;
import java.util.Map;

/**
 * DESIGN.md section 3's fixed header set, "on every answer, including
 * workers and errors" -- shared by route A (RadioActivity's WebView
 * interceptor) and route B (LocalServer). Document-Isolation-Policy plus the
 * WebView allowlist is what isolates route A (DESIGN.md section 6), and adding
 * COOP/COEP alongside does not get in the way, so both routes send the same
 * headers.
 */
final class CoiHeaders {
    private CoiHeaders() {}

    static Map<String, String> forResponse() {
        Map<String, String> h = new LinkedHashMap<>();
        h.put("Cross-Origin-Opener-Policy", "same-origin");
        h.put("Cross-Origin-Embedder-Policy", "require-corp");
        h.put("Cross-Origin-Resource-Policy", "same-origin");
        h.put("Document-Isolation-Policy", "isolate-and-require-corp");
        h.put("X-Content-Type-Options", "nosniff");
        h.put("Cache-Control", "no-cache");
        return h;
    }
}

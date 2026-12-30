package local.gnuradioworld;

import android.app.Activity;
import android.app.Application;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.util.Base64;
import android.util.Log;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.ConsoleMessage;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebBackForwardList;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import androidx.webkit.Profile;
import androidx.webkit.ProfileStore;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.regex.Pattern;

/**
 * DESIGN.md section 8.2: one WebView, route A as in section 3, shared by the
 * standalone app (exported as its launcher) and an app that embeds the
 * library (opened with an {@code example} extra, running in its own ":radio" process -- see
 * AndroidManifest.xml in this module and {@link #setUpProcessDataDir()}).
 *
 * Not exported here: whichever app hosts this class exports it, or a small
 * subclass, through its own manifest.
 */
public class RadioActivity extends Activity {
    private static final String TAG = "GRW";
    private static final String DOMAIN = "appassets.androidplatform.net";
    private static final String ORIGIN = "https://" + DOMAIN;
    // DESIGN.md section 8.1: web/ (start.html, check.html, fallback.html, shared
    // css/js), served as /app/ by both apps' packaged site.
    private static final String START_URL = ORIGIN + "/app/start.html";
    private static final String FALLBACK_URL = ORIGIN + "/app/fallback.html";
    // DESIGN.md section 8.2: "The name is checked against this before it is used."
    private static final Pattern EXAMPLE_NAME = Pattern.compile("^[A-Za-z0-9_-]+(/[A-Za-z0-9_-]+)*$");
    private static final int REQUEST_FILE_CHOOSER = 1;
    private static final int REQUEST_SAVE_FILE = 2;
    private static final int REQUEST_NOTIFICATIONS = 3;
    private static final int REQUEST_MIC = 4;

    private WebView webView;
    private boolean askingPage; // Back was pressed, and the page has not said yet whether it had something to close
    private final AtomicInteger blockedRequests = new AtomicInteger();

    private ValueCallback<Uri[]> pendingFileChooser;
    private byte[] pendingSaveBytes;
    private String pendingSaveMime;
    private String pendingSaveName;
    private PermissionRequest pendingMicRequest;
    private Runnable pendingNotificationAction;

    // Recovery from a lost render process (DESIGN.md section 3): survives
    // across Activity recreation via `recreate()`.
    private static String reopenUrl;
    private static long lostAt = -60_000;
    private static int lostInARow;
    private boolean thisInstanceLost;
    private boolean onScreen;
    private static final String STATE_URL = "url";

    // DESIGN.md section 8.3: set once per process, before any WebView exists in it.
    private static boolean dataDirSuffixAttempted;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setUpProcessDataDir();
        setUpEdgeToEdge();

        webView = new WebView(this);
        FrameLayout frame = new FrameLayout(this);
        frame.addView(webView);
        setContentView(frame);
        keepAboveKeyboard(frame);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setDomStorageEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false); // DESIGN.md section 3: sound without a tap allowed
        WebView.setWebContentsDebuggingEnabled(isDebuggable());

        webView.addJavascriptInterface(new GnuRadioApp(), "GnuRadioApp");
        installDownloadHook();

        setUpAllowlist(); // every process start, before the first load -- DESIGN.md section 6

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri url = request.getUrl();
                String scheme = url.getScheme();
                if ("data".equals(scheme) || "blob".equals(scheme)) return null;
                if (!DOMAIN.equals(url.getHost())) {
                    int n = blockedRequests.incrementAndGet();
                    Log.w(TAG, "blocked subresource request #" + n + " to " + url);
                    return new WebResourceResponse("text/plain", "utf-8",
                            new ByteArrayInputStream(new byte[0]));
                }
                return handleSiteRequest(url, request.getRequestHeaders());
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri url = request.getUrl();
                if (DOMAIN.equals(url.getHost())) return false; // normal same-origin navigation
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, url));
                } catch (Exception e) {
                    Log.w(TAG, "could not open externally: " + url);
                }
                return true;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                boolean running = showsFlowgraph(url);
                // DESIGN.md section 8.2: screen kept on while a flowgraph runs.
                if (running) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                updateStatusBarAppearance(isEditor(url));
            }

            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                // DESIGN.md section 3: "A lost page process is recovered from, not a crash."
                if (thisInstanceLost) return true;
                if (!onScreen) { // behind Chrome a new page would be ended again at once: wait for onStart()
                    reopenUrl = view.getUrl();
                    thisInstanceLost = true;
                    Log.w(TAG, "render process gone while hidden, waiting on " + reopenUrl);
                    return true;
                }
                long now = SystemClock.elapsedRealtime();
                // A minute, not seconds: a flowgraph that slowly fills the memory would start over for ever.
                lostInARow = now - lostAt > 60_000 ? 1 : lostInARow + 1;
                lostAt = now;
                String lost = view.getUrl();
                boolean again = lostInARow > 1;
                if (again && lost != null && lost.startsWith(START_URL)) return false; // even the list doesn't stay: let the app close
                thisInstanceLost = true;
                Log.w(TAG, "render process gone (loss #" + lostInARow + ") on " + lost);
                if (again) {
                    lostInARow = 0; // the next flowgraph gets its own two tries
                    Toast.makeText(getApplicationContext(), "Stopped twice by Android, probably for lack of free memory.", Toast.LENGTH_LONG).show();
                    if (askedFor(getIntent()) != null) { // opened by another screen or app: back to there
                        finish();
                        return true;
                    }
                }
                reopenUrl = again ? START_URL : lost;
                recreate();
                return true;
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onConsoleMessage(ConsoleMessage cm) {
                Log.i(TAG, "[console] " + cm.message() + " (" + cm.sourceId() + ":" + cm.lineNumber() + ")");
                return true;
            }

            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (pendingFileChooser != null) pendingFileChooser.onReceiveValue(null);
                pendingFileChooser = callback;
                try {
                    Intent choose = params.createIntent();
                    // ".grc" and ".sigmf-data" mean nothing to Android, and it would then offer no file at all
                    if (choose.getType() == null || !choose.getType().contains("/")) choose.setType("*/*");
                    startActivityForResult(Intent.createChooser(choose, null), REQUEST_FILE_CHOOSER);
                } catch (Exception e) {
                    Log.w(TAG, "could not open file chooser: " + e);
                    pendingFileChooser = null;
                    return false;
                }
                return true;
            }

            @Override
            public void onPermissionRequest(PermissionRequest request) {
                // DESIGN.md section 8.2: "microphone only in the standalone app, asked
                // for when a flowgraph needs it." An app that does not declare
                // RECORD_AUDIO has it refused here, before any permission dialog.
                for (String resource : request.getResources()) {
                    if (!PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource)) continue;
                    if (!manifestDeclaresMic()) { request.deny(); return; }
                    if (ContextCompat.checkSelfPermission(RadioActivity.this, android.Manifest.permission.RECORD_AUDIO)
                            == PackageManager.PERMISSION_GRANTED) {
                        request.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
                    } else {
                        pendingMicRequest = request;
                        ActivityCompat.requestPermissions(RadioActivity.this,
                                new String[]{android.Manifest.permission.RECORD_AUDIO}, REQUEST_MIC);
                    }
                    return;
                }
                request.deny();
            }
        });

        String openUrl;
        if (reopenUrl != null) {
            // Recovering from a lost render process: reopen where it was, not the intent's URL again.
            openUrl = reopenUrl;
        } else if (savedInstanceState != null && savedInstanceState.getString(STATE_URL) != null) {
            openUrl = savedInstanceState.getString(STATE_URL); // Android ended the whole process while hidden
        } else {
            String asked = askedFor(getIntent());
            openUrl = asked != null ? asked : START_URL;
        }
        reopenUrl = null;
        webView.loadUrl(openUrl);
    }

    /** The address of the flowgraph an intent asks for, or null: none, or a malformed name (DESIGN.md 8.5). */
    private String askedFor(Intent intent) {
        String example = intent != null ? intent.getStringExtra("example") : null;
        if (example == null) return null;
        if (!EXAMPLE_NAME.matcher(example).matches()) {
            Log.w(TAG, "ignoring malformed example extra: " + example);
            return null;
        }
        return isolationSupported()
                ? flowgraphUrl(example, intent.getStringExtra("title"), intent.getStringExtra("theme"))
                : FALLBACK_URL + "#example=" + Uri.encode(example);
    }

    /** Another flowgraph is asked for while this screen is still open (launchMode singleTop): show that one. */
    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        String url = askedFor(intent);
        if (url == null || webView == null || url.equals(askedFor(getIntent()))) return; // the same one: leave it running
        setIntent(intent);
        // Two addresses that differ only after the # are one page to the WebView, which would not load again.
        webView.loadUrl(url.replaceFirst("#", (url.contains("?") ? "&" : "?") + "again=" + SystemClock.uptimeMillis() + "#"));
    }

    private static String flowgraphUrl(String example, String title, String theme) {
        StringBuilder q = new StringBuilder("?embed=1&run=1&zoom=fit");
        if (title != null) q.append("&title=").append(Uri.encode(title));
        if (theme != null && (theme.equals("light") || theme.equals("dark"))) q.append("&theme=").append(theme);
        return ORIGIN + "/" + q + "#example=" + Uri.encode(example);
    }

    /** Route A's half of SiteFiles + CoiHeaders (DESIGN.md section 3), Range included. */
    private WebResourceResponse handleSiteRequest(Uri url, Map<String, String> requestHeaders) {
        String assetPath = SiteFiles.normalize(url.getPath());
        if (assetPath == null) return notFound();
        String type = SiteFiles.contentType(assetPath);
        String mime = type, charset = null;
        int semi = type.indexOf(';');
        if (semi >= 0) {
            mime = type.substring(0, semi).trim();
            int eq = type.indexOf("charset=", semi);
            if (eq >= 0) charset = type.substring(eq + 8).trim();
        }
        String rangeHeader = null;
        for (Map.Entry<String, String> e : requestHeaders.entrySet()) {
            if (e.getKey().equalsIgnoreCase("range")) { rangeHeader = e.getValue(); break; }
        }

        SiteFiles.Opened file;
        try {
            file = SiteFiles.open(getAssets(), assetPath);
        } catch (IOException notFound) {
            return notFound();
        }
        ByteRange range = ByteRange.of(rangeHeader, file.total);
        // The stream starts at the beginning of the file even for a Range
        // request: WebView reads the Range header too and skips to the first
        // byte asked for by itself (Chromium's InputStreamReader::Seek).
        InputStream content = new BoundedInputStream(file.stream, range.end + 1);
        WebResourceResponse response = new WebResourceResponse(mime, charset, content);
        if (!range.satisfiable) response.setStatusCodeAndReasonPhrase(416, "Range Not Satisfiable");
        else response.setStatusCodeAndReasonPhrase(range.partial ? 206 : 200, range.partial ? "Partial Content" : "OK");
        Map<String, String> h = new LinkedHashMap<>(CoiHeaders.forResponse());
        h.put("Accept-Ranges", "bytes");
        if (range.partial) h.put("Content-Range", range.contentRange(file.total));
        response.setResponseHeaders(h);
        return response;
    }

    /** Reads at most `limit` bytes from `in`, then acts as if at EOF. */
    private static final class BoundedInputStream extends InputStream {
        private final InputStream in;
        private long remaining;
        BoundedInputStream(InputStream in, long limit) { this.in = in; this.remaining = limit; }
        @Override public int read() throws IOException {
            if (remaining <= 0) return -1;
            int b = in.read();
            if (b >= 0) remaining--;
            return b;
        }
        @Override public int read(byte[] b, int off, int len) throws IOException {
            if (remaining <= 0) return -1;
            int n = in.read(b, off, (int) Math.min(len, remaining));
            if (n > 0) remaining -= n;
            return n;
        }
        @Override public int available() { return (int) Math.min(remaining, Integer.MAX_VALUE); }
        @Override public long skip(long n) throws IOException {
            long skipped = remaining <= 0 || n <= 0 ? 0 : in.skip(Math.min(n, remaining));
            remaining -= skipped;
            return skipped;
        }
        @Override public void close() throws IOException { in.close(); }
    }

    private WebResourceResponse notFound() {
        WebResourceResponse response = new WebResourceResponse("text/plain", "utf-8",
                new ByteArrayInputStream("not found".getBytes(StandardCharsets.UTF_8)));
        response.setStatusCodeAndReasonPhrase(404, "Not Found");
        response.setResponseHeaders(CoiHeaders.forResponse());
        return response;
    }

    private void setUpAllowlist() {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)
                || !WebViewFeature.isFeatureSupported(WebViewFeature.CROSS_ORIGIN_ISOLATED_ALLOWLIST)) {
            Log.w(TAG, "allowlist APIs not supported on this WebView; route A cannot be isolated");
            return;
        }
        Profile profile = ProfileStore.getInstance().getOrCreateProfile(Profile.DEFAULT_PROFILE_NAME);
        Set<String> rules = new HashSet<>(Collections.singletonList(ORIGIN));
        profile.setCrossOriginIsolatedAllowlist(rules);
        Log.i(TAG, "allowlist set for " + rules + ", now=" + profile.getCrossOriginIsolatedAllowlist());
    }

    private static boolean isolationSupported() {
        return WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)
                && WebViewFeature.isFeatureSupported(WebViewFeature.CROSS_ORIGIN_ISOLATED_ALLOWLIST);
    }

    /**
     * DESIGN.md section 8.3: RadioActivity and ServeService run in process
     * ":radio" inside an app that embeds the library (manifest-declared), so
     * that memory is given back when the activity closes and a crash there never
     * touches the rest of that app. A WebView requires a distinct data-directory suffix per
     * non-default process in the same app, set before any WebView is made
     * in that process -- the standalone app's own manifest overrides the
     * process back to the default one, where this is a no-op.
     */
    private static void setUpProcessDataDir() {
        if (dataDirSuffixAttempted) return;
        dataDirSuffixAttempted = true;
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) return;
        String process = Application.getProcessName();
        if (process == null || !process.contains(":")) return; // default process: nothing to do
        String suffix = process.substring(process.indexOf(':') + 1).replaceAll("[^A-Za-z0-9_]", "_");
        try {
            WebView.setDataDirectorySuffix(suffix);
        } catch (IllegalStateException alreadyInitialized) {
            Log.w(TAG, "setDataDirectorySuffix: a WebView already exists in this process: " + alreadyInitialized);
        }
    }

    private void setUpEdgeToEdge() {
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        updateStatusBarAppearance(false); // a sensible default until the first page finishes loading
    }

    /**
     * The page is drawn behind the bars, and then Android no longer makes room
     * for the keyboard either: it would cover the field one types into.
     */
    private static void keepAboveKeyboard(View frame) {
        ViewCompat.setOnApplyWindowInsetsListener(frame, (view, insets) -> {
            int keyboard = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom;
            view.setPadding(0, 0, 0, keyboard);
            if (keyboard == 0) return insets;
            // What the padding already covers, the page must not leave free a second time.
            Insets bars = insets.getInsets(WindowInsetsCompat.Type.navigationBars());
            return new WindowInsetsCompat.Builder(insets)
                    .setInsets(WindowInsetsCompat.Type.ime(), Insets.NONE)
                    .setInsets(WindowInsetsCompat.Type.navigationBars(), Insets.of(bars.left, bars.top, bars.right, 0))
                    .build();
        });
    }

    private void showFullScreen(boolean on) {
        WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        controller.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
        if (on) controller.hide(WindowInsetsCompat.Type.systemBars());
        else controller.show(WindowInsetsCompat.Type.systemBars());
    }

    /**
     * DESIGN.md section 8.2: "light and dark status bar icons." A flowgraph
     * (route A's editor/runner bundle) always has a dark top toolbar of its
     * own, independent of the phone's light/dark setting -- so its icons stay
     * light (white) regardless. Our own start/check/fallback pages follow
     * prefers-color-scheme (DESIGN.md section 3), so there the requested
     * theme extra, or the system setting, decides instead.
     */
    private void updateStatusBarAppearance(boolean showingFlowgraph) {
        boolean light;
        if (showingFlowgraph) {
            light = false;
        } else {
            String theme = getIntent() != null ? getIntent().getStringExtra("theme") : null;
            boolean systemDark = (getResources().getConfiguration().uiMode
                    & android.content.res.Configuration.UI_MODE_NIGHT_MASK)
                    == android.content.res.Configuration.UI_MODE_NIGHT_YES;
            light = theme != null ? theme.equals("light") : !systemDark;
        }
        WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        controller.setAppearanceLightStatusBars(light);
        controller.setAppearanceLightNavigationBars(light);
    }

    private static boolean showsFlowgraph(String url) { return url != null && url.contains("#example="); }

    /** GNU Radio World itself, with or without a flowgraph: always dark at the top. Our own pages are under /app/. */
    private static boolean isEditor(String url) {
        String path = url == null ? null : Uri.parse(url).getPath();
        return path != null && (path.isEmpty() || path.equals("/") || path.equals("/index.html"));
    }

    @Override
    public void onConfigurationChanged(android.content.res.Configuration newConfig) { // dark mode, or the phone turned
        super.onConfigurationChanged(newConfig);
        updateStatusBarAppearance(isEditor(webView.getUrl()));
    }

    private boolean isDebuggable() {
        return (getApplicationInfo().flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0;
    }

    private boolean manifestDeclaresMic() {
        try {
            PackageInfo info = getPackageManager().getPackageInfo(getPackageName(), PackageManager.GET_PERMISSIONS);
            if (info.requestedPermissions == null) return false;
            for (String p : info.requestedPermissions) {
                if (android.Manifest.permission.RECORD_AUDIO.equals(p)) return true;
            }
        } catch (PackageManager.NameNotFoundException ignored) {}
        return false;
    }

    private boolean isChromeInstalled() {
        try {
            getPackageManager().getPackageInfo("com.android.chrome", 0);
            return true;
        } catch (PackageManager.NameNotFoundException e) {
            return false;
        }
    }

    /**
     * A WebView never delivers a blob:/data: link's download by itself (no
     * File System Access API, and WebView.setDownloadListener never fires for
     * either scheme). DESIGN.md section 8.2: "inject or serve a small script
     * that catches clicks on a[download] and programmatic ones" -- this is
     * that script, run before any page script on every navigation so it is in
     * place before upstream's own save buttons (editor's downloadBlob(),
     * recording-palette.ts's anchors) are ever clicked.
     *
     * The page is drawn under the status bar and the gesture bar. Keeping
     * clear of them is the page's own work: tools/patches/embed-topbar.mjs.
     */
    private void installDownloadHook() {
        String script =
                "(function(){" +
                "if(window.__grwDownloadHook)return;window.__grwDownloadHook=true;" +
                "var proto=HTMLAnchorElement.prototype,orig=proto.click;" +
                "function isDl(a){return a&&a.download&&/^(blob:|data:)/.test(a.href);}" +
                "function save(a){var name=a.download||'download';" +
                "fetch(a.href).then(function(r){return r.blob();}).then(function(blob){" +
                "var reader=new FileReader();reader.onload=function(){" +
                "var b64=String(reader.result).split(',')[1]||'';" +
                "if(window.GnuRadioApp&&window.GnuRadioApp.saveFile)window.GnuRadioApp.saveFile(name,blob.type||'application/octet-stream',b64);" +
                "};reader.readAsDataURL(blob);});}" +
                "proto.click=function(){if(isDl(this)){save(this);return;}return orig.call(this);};" +
                "document.addEventListener('click',function(e){" +
                "var a=e.target&&e.target.closest?e.target.closest('a[download]'):null;" +
                "if(isDl(a)){e.preventDefault();save(a);}},true);" +
                "})();";
        // Any WebView that can run a flowgraph at all (isolationSupported) is far newer than this feature.
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT))
            WebViewCompat.addDocumentStartJavaScript(webView, script, Collections.singleton(ORIGIN));
    }

    /** JS bridge, DESIGN.md section 8.2, on our own origin only. */
    private final class GnuRadioApp {
        @JavascriptInterface
        public String info() {
            JSONObject o = new JSONObject();
            try {
                o.put("app", getPackageName().startsWith("local.gnuradioworld") ? "standalone" : "embedded");
                String version = "unknown";
                try { version = getPackageManager().getPackageInfo(getPackageName(), 0).versionName; } catch (Exception ignored) {}
                o.put("version", version);
                o.put("android", Build.VERSION.RELEASE);
                o.put("sdk", Build.VERSION.SDK_INT);
                String webviewVersion = "unknown";
                try {
                    android.content.pm.PackageInfo wv = WebView.getCurrentWebViewPackage();
                    if (wv != null) webviewVersion = wv.versionName;
                } catch (Exception ignored) {}
                o.put("webview", webviewVersion);
                o.put("isolationSupported", isolationSupported());
                o.put("chrome", isChromeInstalled());
            } catch (Exception e) {
                Log.w(TAG, "info(): " + e);
            }
            return o.toString();
        }

        @JavascriptInterface
        public void openInChrome(String path) {
            if (path == null || !path.startsWith("/")) return;
            runOnUiThread(() -> startServeAndOpenChrome(path));
        }

        @JavascriptInterface
        public void close() {
            runOnUiThread(RadioActivity.this::finish);
        }

        /** The arrow at the top left: back to the page before, or to the app that opened this one. */
        @JavascriptInterface
        public void leave() {
            runOnUiThread(RadioActivity.this::leavePage);
        }

        /** Hides Android's own bars; the page makes its plots fill the screen by itself. */
        @JavascriptInterface
        public void fullScreen(boolean on) {
            runOnUiThread(() -> showFullScreen(on));
        }

        @JavascriptInterface
        public void saveFile(String name, String mime, String base64) {
            if (name == null || base64 == null) return;
            byte[] bytes;
            try {
                bytes = Base64.decode(base64, Base64.DEFAULT);
            } catch (IllegalArgumentException badBase64) {
                Log.w(TAG, "saveFile: bad base64 for " + name);
                return;
            }
            pendingSaveBytes = bytes;
            pendingSaveMime = mime != null ? mime : "application/octet-stream";
            pendingSaveName = name;
            runOnUiThread(() -> {
                Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType(pendingSaveMime);
                intent.putExtra(Intent.EXTRA_TITLE, name);
                try {
                    startActivityForResult(intent, REQUEST_SAVE_FILE);
                } catch (Exception e) {
                    Log.w(TAG, "could not open save dialog: " + e);
                    Toast.makeText(RadioActivity.this, "Could not save " + name, Toast.LENGTH_SHORT).show();
                }
            });
        }
    }

    private void startServeAndOpenChrome(String path) {
        Runnable startChrome = () -> {
            ServeService.pendingReady = () -> {
                Integer port = ServeService.currentPort();
                if (port == null) { Log.e(TAG, "ServeService did not report a port"); return; }
                Uri chromeUrl = Uri.parse("http://127.0.0.1:" + port + path);
                Intent view = new Intent(Intent.ACTION_VIEW, chromeUrl);
                view.setPackage("com.android.chrome");
                try {
                    startActivity(view);
                } catch (Exception e) {
                    Log.w(TAG, "Chrome not found, falling back to the default browser: " + e);
                    startActivity(new Intent(Intent.ACTION_VIEW, chromeUrl));
                }
            };
            try {
                startForegroundService(new Intent(this, ServeService.class));
            } catch (Exception e) {
                Log.e(TAG, "could not start ServeService: " + e);
                ServeService.pendingReady = null;
            }
        };
        // DESIGN.md section 8.2: "notification permission ... asked only when Chrome is opened."
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                && ContextCompat.checkSelfPermission(this, android.Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED) {
            pendingNotificationAction = startChrome;
            ActivityCompat.requestPermissions(this,
                    new String[]{android.Manifest.permission.POST_NOTIFICATIONS}, REQUEST_NOTIFICATIONS);
        } else {
            startChrome.run();
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        boolean granted = grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED;
        if (requestCode == REQUEST_NOTIFICATIONS) {
            Runnable r = pendingNotificationAction;
            pendingNotificationAction = null;
            // Whether or not it was granted, Chrome still opens; the notification
            // just may not be visible (foreground services do not require it).
            if (r != null) r.run();
        } else if (requestCode == REQUEST_MIC) {
            PermissionRequest r = pendingMicRequest;
            pendingMicRequest = null;
            if (r == null) return;
            if (granted) r.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
            else r.deny();
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQUEST_FILE_CHOOSER) {
            ValueCallback<Uri[]> cb = pendingFileChooser;
            pendingFileChooser = null;
            if (cb == null) return;
            Uri[] result = null;
            if (resultCode == RESULT_OK && data != null) {
                Uri single = data.getData();
                if (single != null) result = new Uri[]{single};
                else if (data.getClipData() != null) {
                    int n = data.getClipData().getItemCount();
                    result = new Uri[n];
                    for (int i = 0; i < n; i++) result[i] = data.getClipData().getItemAt(i).getUri();
                }
            }
            cb.onReceiveValue(result);
        } else if (requestCode == REQUEST_SAVE_FILE) {
            byte[] bytes = pendingSaveBytes;
            String name = pendingSaveName;
            pendingSaveBytes = null;
            pendingSaveName = null;
            pendingSaveMime = null;
            if (resultCode != RESULT_OK || data == null || data.getData() == null || bytes == null) return;
            Uri target = data.getData();
            writeSavedFile(target, bytes, name);
        }
    }

    private final ExecutorService ioExecutor = Executors.newSingleThreadExecutor();

    private void writeSavedFile(Uri target, byte[] bytes, String name) {
        ioExecutor.execute(() -> {
            boolean ok = false;
            try (OutputStream out = getContentResolver().openOutputStream(target)) {
                if (out != null) { out.write(bytes); ok = true; }
            } catch (IOException e) {
                Log.w(TAG, "saveFile: could not write " + name + ": " + e);
            }
            boolean finalOk = ok;
            runOnUiThread(() -> Toast.makeText(RadioActivity.this,
                    finalOk ? "Saved " + name : "Could not save " + name, Toast.LENGTH_SHORT).show());
        });
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        outState.putString(STATE_URL, thisInstanceLost ? reopenUrl : webView.getUrl());
    }

    @Override
    protected void onStart() {
        super.onStart();
        onScreen = true;
        if (thisInstanceLost) recreate();
    }

    @Override
    protected void onStop() {
        onScreen = false;
        super.onStop();
    }

    @Override
    public void onBackPressed() {
        // The page first: Back closes an open dialog, menu or full screen, and
        // goes from the plots to the flowgraph (editor/src/phone-shell.ts).
        // Pressed again while the page is too busy to answer, it leaves.
        if (askingPage) { askingPage = false; leavePage(); return; }
        askingPage = true;
        webView.evaluateJavascript("!!(window.__grBack && window.__grBack())", closed -> {
            if (!askingPage) return;
            askingPage = false;
            if (!"true".equals(closed)) leavePage();
        });
        webView.postDelayed(() -> { if (askingPage) { askingPage = false; leavePage(); } }, 1500);
    }

    /**
     * To the page before this one. Every run of a flowgraph adds an entry of
     * its own to the history, with the same address, and those are skipped. Not
     * on the other pages: the start page's sheet is a step of its own there.
     * DESIGN.md section 3: on the page it was opened with, Back ends the activity.
     */
    private void leavePage() {
        showFullScreen(false);
        WebBackForwardList pages = webView.copyBackForwardList();
        int now = pages.getCurrentIndex();
        String here = webView.getUrl();
        boolean flowgraph = here != null && "/".equals(Uri.parse(here).getPath());
        for (int i = now - 1; i >= 0; i--) {
            if (flowgraph && withoutHash(pages.getItemAtIndex(i).getUrl()).equals(withoutHash(here))) continue;
            webView.goBackOrForward(i - now);
            return;
        }
        finish();
    }

    private static String withoutHash(String url) { return url == null ? "" : url.split("#", 2)[0]; }

    @Override
    protected void onDestroy() {
        ioExecutor.shutdownNow();
        WebView dying = thisInstanceLost ? webView : null;
        super.onDestroy();
        if (dying == null) return;
        if (dying.getParent() instanceof ViewGroup) ((ViewGroup) dying.getParent()).removeView(dying);
        dying.destroy();
    }
}

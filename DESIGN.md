# How it works

GNU Radio Offline packs [GNU Radio World](https://github.com/777arc/gnuradio-world) by Marc Lichtman, real GNU Radio compiled to WebAssembly, into an Android app that needs no internet. This document says how, why it is built this way, and what we learned about WebView, Qt and phones while doing it. The code refers to its section numbers.

`upstream/` is GNU Radio World at commit 510eeab. It is GPL-3.0-or-later, and so is everything here.

## 1. The problem

GNU Radio runs every block in its own thread. In a browser that needs `SharedArrayBuffer`, which a page only gets when it is *cross-origin isolated*. On Android there are two ways to have that. The app uses A, and keeps B for phones whose WebView is too old and for radios on the USB port.

| | A. In the app | B. In Chrome |
|---|---|---|
| Shown by | the app's own WebView | Chrome, started by the app |
| Files come from | `shouldInterceptRequest`, origin `https://appassets.androidplatform.net` | a small web server inside the app, on 127.0.0.1 only |
| Isolation | `Profile.setCrossOriginIsolatedAllowlist` (androidx.webkit 1.18.0, needs a recent WebView) and the header `Document-Isolation-Policy: isolate-and-require-corp` | `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`, as on the website |
| Radio over USB | no, WebView has no WebUSB | possible: WebUSB works in Chrome, and 127.0.0.1 counts as secure |

## 2. Folders

```
app/app/         the standalone app: manifest, icon, launcher, signing. No logic of its own beyond that
app/radio/       Android library, package local.gnuradioworld: RadioActivity, SiteFiles, ByteRange, CoiHeaders, LocalServer, ServeService
editor/          our copy of upstream's editor, changed for phones (section 9)
web/             our own pages, served as /app/: start.html, check.html, fallback.html
tools/           the build. tools/patches/ holds everything that differs from upstream outside the editor;
                 patches/index.mjs is the only file of it that make-site.mjs calls
tests/           desktop Chrome at phone size, and the app on an emulator
upstream/ toolchain/ recordings/ pyodide-files/ site-*/ dist/      downloaded or generated, not in Git
```

## 3. Serving the files

- `SiteFiles`: one class turns a URL path into a file from the APK plus its headers, and both routes use it. `/` and folders give `index.html`; a missing file is a 404, never a fallback page. A wrong type for `.wasm` stops streaming compilation. Headers on **every** answer, including workers and errors: COOP `same-origin`, COEP `require-corp`, CORP `same-origin`, DIP `isolate-and-require-corp`, `X-Content-Type-Options: nosniff`, `Cache-Control: no-cache`. Paths are decoded once and checked: no `..`, no backslash, no NUL.
- `LocalServer`: GET and HEAD, `Content-Length`, one `Range` (206, 416), keep-alive, a thread pool with a limit, large files streamed. Bound to 127.0.0.1 only, port 8090 or, if taken, the next free one up to 8099. It refuses a `Host` that isn't 127.0.0.1 or localhost with its own port. Read-only, public files only.
- `ServeService`: a foreground service that owns `LocalServer` while Chrome shows a flowgraph, with a notification and a Stop action. It stops itself after 30 minutes without a request.
- The WebView loads only its own origin. Everything else is blocked and counted; links a person taps open in the browser. JavaScript on, file and content access off, debugging only in debug builds, sound without a tap allowed.
- Permissions: INTERNET (needed even for 127.0.0.1), FOREGROUND_SERVICE, FOREGROUND_SERVICE_SPECIAL_USE, POST_NOTIFICATIONS, and in the standalone app RECORD_AUDIO. minSdk 29, target and compile SDK 36. `allowBackup=false`.
- "Check this phone" (`web/check.html`) says in plain words whether this phone can run flowgraphs: WebView version, isolation, shared memory, threads, speed on one and on four threads. The report holds nothing personal and is never sent anywhere.

## 4. The files (`tools/make-site.mjs`)

It assembles what the app serves, from the editor's and the runner's build output, and applies the patches on the way. Two variants:

- `full` (`site-full/`): the app. Everything upstream's own `scripts/assemble-site.mjs` ships, except what only makes sense online: contributing recordings, review pages, search engine files, analytics, the website's privacy policy and terms.
- `--public` (`site-public/`): `full` for passing on. Without the recordings whose authors state no licence, the examples that play them, and every page or link about those. The list isn't kept by hand: `core:license` in a recording's `.sigmf-meta` decides.
- `starter` (`site-starter/`): only the eleven starter flowgraphs (`tools/starter.mjs`) and what they load. It is what `tools/export-library.sh` packs for use inside another app (section 8.4).

Recordings and Pyodide are fetched before (`tools/fetch-recordings.mjs`, upstream's `deps/fetch-pyodide.sh`) and served from the app's own origin (`VITE_RECORDINGS_R2_BASE=/recordings` when the editor is built). Nothing may ask another host for anything. A file that is expected and missing is an error with its path, never skipped: a gap would otherwise only show as an empty plot on a phone in airplane mode.

`tools/licenses.mjs` writes `THIRD-PARTY-LICENSES.txt`: the licence of every part, read from the sources the app was built from, and author and licence of every recording. `UPSTREAM-SOURCE.txt` names the commits, so that everyone who has the app can get its source, as the GPL asks.

## 5. What counts as working

In airplane mode, after a fresh install: a flowgraph starts within 20 s, its plots change (two pictures 1 s apart differ), no error in the console, no request to another host, speed at least 0.9 times real time as the runner reports it, and it still runs after 60 s. Stopping and opening another one works five times in a row without memory climbing.

An emulator says whether it works. Only a real phone says how fast.

## 6. What we found out

Tested with WebView and Chrome 157 (Android SDK 37).

### Cross-origin isolation in a WebView

- It needs **both** `Profile.setCrossOriginIsolatedAllowlist(Set.of("https://appassets.androidplatform.net"))` on the Default profile **and** the response header `Document-Isolation-Policy: isolate-and-require-corp`. Either alone leaves `crossOriginIsolated: false` and `SharedArrayBuffer` undefined.
- COOP and COEP do nothing by themselves in a WebView, which has no process isolation between pages. They don't get in the way either.
- The allowlist is not kept after the process ends. It has to be set again on every cold start. It does affect a page that is already loaded: set it, then `webView.reload()`.
- It has to land on the **Default profile**: `new WebView(context)` always binds to that one.
- Isolation carries into a same-origin iframe and into the workers it starts.

### Traps

- **`Range` in intercepted requests.** WebView reads the `Range` header of an intercepted request too, and skips to the first requested byte of our stream by itself (`InputStreamReader::Seek` in Chromium's `input_stream_reader.cc`). An app that skips there as well applies the offset twice, and the stream is at its end. So route A returns the stream from the first byte of the file, cut off after the last requested one, with a truthful `available()`. Route B is an ordinary server and does skip.
- **Back.** With targetSdk 36, predictive back bypasses `Activity.onBackPressed()` unless the manifest says `android:enableOnBackInvokedCallback="false"`.
- **Threads of a small server.** Browsers open six connections per origin and keep them. A pool of six threads is then full of idle connections; the pool has 16, and idle ones end after 5 s.
- **Numbers from outside.** An uncaught exception in a server thread ends an Android app, and `Range: bytes=99999999999999999999999-` was enough. Numbers, line lengths and the number of headers have limits, and an error ends only its own connection. Any app on the phone can reach the server while it runs, which is accepted: it only hands out public, read-only files.
- **Airplane mode in tests.** `settings put global airplane_mode_on 1` only moves the switch, the network stays up. `cmd connectivity airplane-mode enable` does it, and the tests prove it with a ping that has to fail.
- **Look at the picture.** With the page's height gone, Qt's screen is 0 px high and nothing is drawn, while every counter still runs. `tests/visible.mjs` decodes real screenshots: how much of the plot area is drawn, and how much changes.

### Sound

Chrome only starts sound after a touch, so "no gaps" without one means silence. On an emulator, which has no sound device, short gaps appear on both routes. In desktop Chrome all of them fall in the first second.

## 7. Rules

- Files in `upstream/` are never edited. The editor is changed in `editor/`, everything else through `tools/patches/`, on a copy or during the build.
- A patch that no longer finds the place it was made for stops the build.
- The app never asks another host for anything, and what can't work offline is not offered, or says why.
- Tests address one device by its serial (`adb -s`). On a real phone they change no settings.

## 8. The app

### 8.1 Two ways to use it

| | GNU Radio Offline | As a library |
|---|---|---|
| What | the whole GNU Radio World: editor, all blocks, the examples that work offline | the starter flowgraphs, opened by another Android app |
| Made by | `tools/build-apk.sh`, with `site-full`, or `site-public` with `--public` | `tools/export-library.sh`, with `site-starter` |
| File | `dist/gnuradio-offline.apk` or `dist/gnuradio-offline-public.apk`, id `local.gnuradioworld` | `dist/library/gnuradio.aar` |

### 8.2 RadioActivity

One WebView, route A. The library doesn't export it; the standalone app does, as its launcher. Intent extras, all optional:

- `example`: for example `analog/noise_awgn_psd` opens `/?embed=1&run=1&zoom=fit#example=...`. Without it: the start page, `/app/start.html`. The name is checked against `^[A-Za-z0-9_-]+(/[A-Za-z0-9_-]+)*$`.
- `title`: only kept in the address; the top bar takes the title from `titles.json`.
- `theme`: `light` or `dark`; without it the phone's setting counts.

A second request while the screen is open (`onNewIntent`) shows the new flowgraph. Back on the page it was opened with ends the activity.

Inside another app, `RadioActivity` and `ServeService` run in a process of their own, `android:process=":radio"` (with `WebView.setDataDirectorySuffix`). Its memory is given back when it closes, and a crash there never touches the other app.

JavaScript object `GnuRadioApp`, on our own origin only:

| Method | Does |
|---|---|
| `info()` | JSON string: `app` (`standalone` or `embedded`), `version`, `android`, `sdk`, `webview`, `isolationSupported`, `chrome` (is Chrome there) |
| `openInChrome(path)` | starts `ServeService`, opens that path of the site in Chrome |
| `fullScreen(on)` | hides or shows Android's own bars |
| `close()` | ends the activity |
| `leave()` | leaves the page the way Back does |
| `saveFile(name, mime, base64)` | Android's "save as" dialog, then a short message |

Also: a file chooser for `<input type=file>`; the microphone, only in the standalone app and asked for when a flowgraph needs it; downloads of `blob:` and `data:` links go through `saveFile`. A page that finds `crossOriginIsolated` false goes to `/app/fallback.html`, which says so in one sentence and offers Chrome.

### 8.3 A running flowgraph on a phone screen

- **Top bar** (`embed-topbar.mjs`) instead of floating buttons: back, title, Run or Stop. It is also the one place that measures the safe areas, which is unreliable inside the runner's iframe, and passes them on by `postMessage`.
- **Plots stand below each other** when the screen is narrow. For the starters that is written into their GUI Layout during the build (`stack-gui-layout.mjs`), for every other flowgraph it is decided while it runs (`setUpResponsiveStack()` in `scroll-runner-stage.mjs`). Qt only reads the size of its container again on a `resize` event, so one is sent after a change. A widget kind without a height in `HEIGHT_ROWS` gets one row, or a plot's five if its name says that it is one.
- **Scrolling.** Touches on a plot don't reach Qt: there a swipe zooms, and a phone has no way back. A touch on a slider or number field is held back until it is a tap, a sideways drag of more than 6 px or a press of 250 ms, so that scrolling past a slider doesn't move it.
- **Press and hold a plot** opens Qt's own plot menu (on a computer: middle mouse button), with averaging, FFT size and window. Its rows are 40 px high, so that all 15 fit in one column. While a menu is open a swipe scrolls the page.
- **Sliders** can be taken hold of anywhere on their line (`cpp/apply.mjs`): the handle is 14 px wide, and a finger beside it moved the value by one small step only.
- **Examples that answer in text** (`text-output.mjs`): 39 print their result instead of, or besides, drawing it. The page shows that text below or instead of the plots.
- **Maps** (`offline-maps.mjs`): ships and aircraft are drawn on upstream's own plain background, without map tiles.
- **Tap count** (`tap-count.mjs`): the low-pass starter shows how many taps its filter needs, which upstream's flowgraph doesn't.
- **Iridium** (`iridium-short-recording.mjs`): the recording is cut from 1.3 s to 0.17 s, so the block learns the noise from 64 instead of 512 blocks; with 512 it finds nothing. With room for 30 ms per burst it needs 0.9 instead of 2.9 GB and decodes the same 17 frames, bit for bit.
- **Memory.** Files live in memory here. The ATSC transmitter records what it sends, 86 MB per second: its file sink is off in the app (`atsc-no-recording.mjs`). Every block is a thread, and that is most of what a flowgraph costs. Most need 1 to 2 GB in desktop Chrome, three up to 3 GB; their description says so.
- **A page that Android ends** for lack of memory is started again once. Ended twice within a minute, the app says why and goes back.

### 8.4 The library: `dist/library/`

`gnuradio.aar` (the code and `site-starter` as assets), `flowgraphs.json` (`{"analog/noise_awgn_psd": {"title", "poster", "width", "height"}, ...}`), `posters/*.webp` (pictures of the running plots, each under 40 kB, made by `tools/make-posters.mjs`), `LICENSE`, `UPSTREAM-SOURCE.txt`.

An app that uses it adds `androidx.webkit:webkit:1.18.0` and `noCompress "wasm", "data", "runner.js"` itself, and starts `local.gnuradioworld.RadioActivity` with the extra `example`. minSdk 29. The licence, GPL-3.0-or-later, then counts for that app too.

### 8.5 Our own pages

`web/start.html` lists the examples: the starters first, then by category, with a search. `web/examples-curated.json` has a title, a description, a category and a state for each: `runs`, `needs-usb`, `needs-other`, `broken`. `tests/examples.mjs` finds the state out by opening every one of them. Only what runs is offered; what needs a USB radio has a section of its own and opens in Chrome.

## 9. The editor on a phone

Upstream's editor is made for a computer: menus and a toolbar wider than a phone, ports 17 px high, and a finger on a block drags it. Fitting it to a phone takes changes in the code itself, more than text patches can carry:

- `editor/` is our changed copy of `upstream/editor/{src,index.html,recording}`. Packages and generated files (`node_modules`, `public/`) still come from there. `tools/build-editor.sh` builds it in seconds into `editor/dist`.
- To see everything we changed: `diff -r upstream/editor/src editor/src`. New files are ours: `phone-shell.ts`, `phone-icons.ts`, `phone.css` (the frame), `canvas-touch.ts` (the gestures), `phone-dialogs.css` (dialogs and lists).

### 9.1 The frame

`html.phone` is set while upstream's narrow layout applies (`NARROW_LAYOUT` in `main.ts`; phones upright and sideways). In a wide window nothing of this shows. One bar of 48 px:

- stopped: back, title (a tap opens name and settings), undo, Run, menu
- running: back, `Flowgraph | Plots`, full screen, Stop, menu

The menu is a sheet with eight buttons and every desktop menu below them; `NOT_ON_A_PHONE` in `main.ts` lists what is left out (needs a network, a keyboard or a window). A selected block or wire brings up a bar with what one can do to it. The console is one line until it is opened. While plots are on the screen it is gone, except for flowgraphs that print their results.

### 9.2 The gestures

| | on a block | on a wire | on a port | on empty canvas |
|---|---|---|---|---|
| tap | select | select | begin or end a wire | let go |
| double tap | properties | | | zoom in here, or show all |
| hold | menu | menu | | paste, add a block, select several |
| hold and move | moves it | | | |
| move | pans; a selected block moves | pans | draws a wire | pans |

Two fingers zoom and pan together, wherever they are. A port reaches 24 px around itself, a wire 14 px, and the nearer one wins. While two fingers move, only the finished picture is scaled; it is drawn again when they let go, because drawing 40 blocks 60 times a second is too much for a phone.

`canvas-touch.ts` catches every touch on `#canvasScroll` before upstream's mouse code sees it, and `touchstart` is cancelled there: otherwise the browser adds a click of its own, which lands on the sheet that has just opened. The mouse still goes through upstream's code.

A flowgraph opens as a whole, but not below 45 %, where block titles stop being readable.

### 9.3 Plots, dialogs, recordings

**Plots** (`tools/patches/scroll-runner-stage.mjs`, inside the runner page):

- fosphor, the spectrum analyzer and the maps are pictures laid over the page. They move with it, and one finger on them scrolls. On maps two fingers move the map.
- Pinching a Qt plot draws the frame Qt's own zoom expects from a mouse; pinching together goes one step back. Two taps make a plot as high as the screen, two more put it back. Not on fosphor, where two taps tune.
- Upright all plots stand below each other. Sideways they stay where the author put them, unless that leaves a slider under 280 px or a plot under 240 px: then two columns.

**Dialogs**: no field takes the focus on opening, which would bring up the keyboard. In the GUI Layout a swipe scrolls and holding a tile moves it.

**Recording viewer** (`editor/src/recording/`): one finger moves, two zoom, two taps show everything, a tap shows the value. In the spectrogram that is time. Upstream's time scale beside the spectrogram ignores the zoom; ours follows it.

### 9.4 Back

`RadioActivity.onBackPressed` asks the page first: `window.__grBack()` closes the topmost thing (sheet, menu, dialog, wire, selection, full screen, block list), then goes from the plots to the flowgraph, and answers false when nothing is left. Then the app leaves the page. Every run adds an entry with the same address to the browser history; those are skipped.

Full screen: the page makes the plots fill the window (`html.ph-full`), `GnuRadioApp.fullScreen` hides Android's bars. The keyboard: `keepAboveKeyboard` makes room for it, which Android no longer does for a page drawn behind the bars.

### 9.5 Tests

`tests/editor-touch.mjs` does 9.1, 9.2 and 9.4 with real touches in desktop Chrome, plus one round with a mouse in a wide window. `tests/plots-touch.mjs` and `tests/dialogs-touch.mjs` do 9.3. What only Android has (the Back key, the keyboard, its bars) is in `tests/standalone.mjs`, check `fingers`. `tests/upstream-editor.sh` runs upstream's own tests against our copy.

// Lets a flowgraph's plots be taller than the screen and scroll, instead of
// the runner shrinking every row until they fit (runner.cpp, apply_gui_layout).
//
// The scrolling happens inside the runner's own page, not around its <iframe>:
// the status bar (#gr-diag) is position:fixed in that page, so it stays put
// only if that page is the thing that scrolls.
//
// Three details, each of which broke the app when it was wrong:
//
// 1. html and body keep `height: 100%`, and only html scrolls. Without that
//    height, Qt's own `.qt-screen { height: 100%; overflow: hidden }` resolves
//    to 0 px: the plots are still drawn, but clipped away, and no touch reaches
//    them. (With `overflow` on body as well, body becomes a second scroll box
//    and the page itself no longer scrolls.)
// 2. #screen gets its height from a rule with !important, because diag.js sets
//    `style.height = calc(100% - 29px)` on it again whenever the bar changes.
//    100vh makes it follow a rotation of the phone.
// 3. Qt puts `touch-action: none` on every div in its shadow root, and what
//    counts is the strictest value on the way up to the scroller. So the rule
//    has to cover all of those divs, not only the canvas, and has to be added
//    inside the shadow root, which outside style sheets don't reach. pan-y:
//    the browser takes upward and downward swipes, Qt keeps taps and sideways
//    drags, which is what its sliders need.
//
// 4. Qt would still see the first moment of every swipe, as a press and a small
//    drag. On a plot that zooms in to a tiny box, and zooming out needs a right
//    click, which a finger can't do. On a slider it jumps. So touches on plots
//    never reach Qt as a drag, and touches on sliders and number fields are held
//    back until they turn out to be a tap, a sideways drag or a longer press.
//    Where the plots are comes from window.__grGuiLayout, which the runner keeps
//    up to date (post_widgets_to_editor). A mouse is not affected.
// 5. A hold on a plot (450 ms, under 8 px of movement) is not swallowed: it
//    opens Qt's own plot menu, with its settings (FFT Average, FFT Window,
//    Control Panel). Qt listens for that on a *middle* mouse button, not a
//    right one and not a plain touch -- found by trying each on this build --
//    and only via PointerEvent, not MouseEvent, so that is what gets
//    synthesized. While a menu is open a tap reaches Qt (it picks a row, or
//    closes the menu outside it) and a swipe scrolls the page, since sideways
//    the menu is higher than the screen. While a dialog is open every touch
//    goes straight to Qt.
//
// The height itself comes from example_flowgraphs/gui-heights.json, written by
// make-site.mjs. tests/look.mjs checks all of this on real screenshots.

const STYLE_MARKER = 'html, body { padding: 0; margin: 0; overflow: hidden; height: 100% }';
const SCREEN_DIV_MARKER = '<div id="screen"></div>';
export const STATUS_BAR_PX = 29;

// --status-bar-px is ${STATUS_BAR_PX}px plus whatever --safe-bottom the
// top document's safe-area bridge (tools/patches/embed-topbar.mjs) has
// posted in -- see that file's header comment for why this frame's own
// env(safe-area-inset-bottom) cannot be trusted. Both default to 0, so a
// desktop browser (no safe area, no bridge message yet) gets exactly the
// old fixed ${STATUS_BAR_PX}px.
const STYLE = `html, body { padding: 0; margin: 0; height: 100% }
      html { overflow-x: hidden; overflow-y: auto }
      body { overflow: visible }
      /* The safe-area padding below (tools/patches/embed-topbar.mjs's
         bridge) opens a gap between the last plot/the status bar and the
         screen edge; without this it was the page's own white background,
         not the status bar's dark one, showing through that gap. Same
         colour as #gr-diag's background below (diag.js), opaque since it
         sits under that bar's own translucent one. */
      html, body { background: #10141c }
      #screen { height: max(calc(100vh - var(--status-bar-px, ${STATUS_BAR_PX}px)), var(--gui-height, 0px)) !important }
      body::after { content: ""; display: block; height: var(--status-bar-px, ${STATUS_BAR_PX}px) } /* room for the status bar below the last plot */
      /* Below the status line, around the phone's gesture bar: no scrap of a plot. */
      body::before { content: ""; position: fixed; left: 0; right: 0; bottom: 0; height: var(--safe-bottom, 0px); background: #10141c; z-index: 2147483000; pointer-events: none }
      #result { display: none } /* upstream's own test line; failures are also shown in the window */
      /* diag.js's own fixed bottom status bar: kept clear of the gesture
         bar/home indicator, and of the rounded corners/notch when sideways.
         !important because diag.js (re)inserts its own <style> at runtime,
         which can land after this one in document order at equal
         specificity -- see this file's comment on #screen above for the
         same fight. */
      #gr-diag { bottom: var(--safe-bottom, 0px) !important; }
      #gr-diag .bar { padding-left: calc(10px + var(--safe-left, 0px)) !important;
        padding-right: calc(10px + var(--safe-right, 0px)) !important; }
      #gr-diag .body { padding-left: calc(10px + var(--safe-left, 0px)) !important;
        padding-right: calc(10px + var(--safe-right, 0px)) !important; }
      /* Picture layers (fosphor_webgpu.js, spectrum_analyzer.js, adsb_map.js,
         ais_map.js): each makes its own overlay, sized every layout report to
         the Qt widget's rect -- reported in DOCUMENT coordinates, the same
         ones onWidget() below compares a touch's page-y against. position:
         fixed only happens to look right at scroll top 0; anywhere else it
         stays glued to the viewport while whatever now scrolls underneath it
         moves on -- that is the "fosphor covers the constellation" bug.
         absolute needs no extra JS on scroll: the browser moves it with the
         document for free, in the same frame, since the left/top it is
         given already are document coordinates. !important beats the inline
         style each file sets once at construction. */
      .gr-fosphor-webgpu, .gr-fosphor-webgpu-stats, .gr-spectrum-analyzer, .gr-adsb-map, .gr-ais-map { position: absolute !important; }
      @media (max-width: 480px) {
        /* The fosphor info line ("WebGPU · 38 fps · ... · 932 skipped") is one
           nowrap div sized by its own text, off the right edge of a 360px
           phone. Wrap it instead of widening the page. */
        .gr-fosphor-webgpu-stats { white-space: normal !important; max-width: min(320px, calc(100vw - 24px)) !important; font-size: 11px !important; line-height: 1.35 !important; }
        /* Their own buttons/selects are ~26-28px tall: fine for a mouse, not for a finger. */
        .gr-spectrum-analyzer button, .gr-spectrum-analyzer select,
        .gr-adsb-map button, .gr-ais-map button { min-height: 40px !important; padding: 6px 10px !important; }
        /* The aircraft/ship list beside the map (adsb_map.js/ais_map.js's own
           "compact" width is 220px, chosen from the widget's own rect width,
           not the phone's) plus the map's own 180px minimum would need more
           width than a 360px tile has and push the page sideways. Drop the
           list rather than squeeze the map to nothing; Fit/Home/Follow still
           reach every aircraft or ship without it. */
        .gr-adsb-map aside, .gr-ais-map aside { display: none !important; }
      }`;

const SCRIPT = `    <script>
      // Added by tools/patches/scroll-runner-stage.mjs.
      (function () {
        // Safe-area bridge receiver: tools/patches/embed-topbar.mjs measures
        // the real insets in the top document (reliable there) and posts
        // them down, because this frame's own env(safe-area-inset-*) is not
        // reliable in this WebView. Defaults (0) are exactly the old,
        // pre-safe-area behaviour, so a desktop browser with no bridge
        // message (tests/look.mjs) is unaffected.
        window.addEventListener('message', function (e) {
          if (e.source !== window.parent) return;
          var d = e.data;
          if (!d || d.type !== 'gr-safe-area') return;
          var root = document.documentElement.style;
          root.setProperty('--safe-top', (Number(d.top) || 0) + 'px');
          root.setProperty('--safe-right', (Number(d.right) || 0) + 'px');
          root.setProperty('--safe-bottom', (Number(d.bottom) || 0) + 'px');
          root.setProperty('--safe-left', (Number(d.left) || 0) + 'px');
          root.setProperty('--status-bar-px', (${STATUS_BAR_PX} + (Number(d.bottom) || 0)) + 'px');
          // The stage has another height now, and Qt only looks at a resize.
          requestAnimationFrame(function () { dispatchEvent(new Event('resize')); });
        });

        // Widget ids, shared by the touch router and the hint below. PLOT_RE
        // is Qt's own compiled plots (QwtPlotZoomer); PICTURE_RE is the
        // browser-native overlays (fosphor_webgpu.js, spectrum_analyzer.js,
        // adsb_map.js, ais_map.js); MAP_RE, a subset of PICTURE_RE, is the two that embed
        // their own MapLibre map and so get real, untouched touches instead
        // of this file's hold/scroll router (see the pointerdown handler
        // below for why).
        var PLOT_RE = /^qtgui_.*_sink/;
        var PICTURE_RE = /^(wasm_spectrum_analyzer_sink|fosphor_qt_sink_c|uhd_rfnoc_fosphor|wasm_adsb_map_sink|wasm_ais_map_sink)$/;
        var MAP_RE = /^(wasm_adsb_map_sink|wasm_ais_map_sink)$/;
        // The one plot currently filling the visible area (double-tap):
        // { name, tiles, columns, rowHeight, scrollY } of what to go back
        // to, or null. Read by setUpResponsiveStack() below (it must not
        // "correct" this deliberate, temporary layout back to normal) and
        // written by toggleEnlarge() further down.
        var enlarged = null;

        // ---- responsive stacking (DESIGN.md 8.3): "Plots stand one under
        // the other when the screen is narrow, for every flowgraph, not
        // only the starters ... decided while it runs, not written into the
        // .grc." Skipped for the starter flowgraphs, which already get a
        // fixed stack baked into their .grc copy at build time
        // (tools/patches/stack-gui-layout.mjs) with a known height
        // (example_flowgraphs/gui-heights.json) -- see below, where that is
        // told apart from everything else by that same lookup. Works
        // wherever window.__grGuiLayout does: the embedded runner iframe
        // and the full editor's QT GUI tab alike, since both load this
        // same runner.html.
        var NARROW_PX = 600;
        // Rows per widget kind, at the runner's own row_height (whatever the
        // flowgraph's GUI Layout block already carries -- unlike the build-time
        // patch this does not rewrite it, only the per-widget tile heights).
        // Same numbers as stack-gui-layout.mjs's HEIGHT_ROWS for every kind
        // the starters use, extended with the other kinds
        // upstream/example_flowgraphs/ uses (gui-layout.md: "Which blocks
        // take a tile"): a number display, an LED, a check box, a chooser, a
        // label, push buttons, a tab widget, the browser-native spectrum
        // analyzer/fosphor overlays, an image sink and the two maps. A kind
        // missing here: see rowsFor().
        var HEIGHT_ROWS = {
          variable_qtgui_range: 1, qtgui_const_sink_x: 6, qtgui_freq_sink_x: 5,
          qtgui_waterfall_sink_x: 5, qtgui_time_sink_x: 5, qtgui_eye_sink_x: 5,
          qtgui_histogram_sink_x: 5, wasm_gr_world_recording: 1, wasm_sigmf_source: 1,
          qtgui_number_sink: 3, wasm_packet_rate_sink: 2, qtgui_ledindicator: 1, variable_qtgui_check_box: 1,
          variable_qtgui_chooser: 1, variable_qtgui_label: 1, variable_qtgui_push_button: 1,
          variable_qtgui_msg_push_button: 1, variable_qtgui_toggle_button_msg: 1,
          qtgui_tab_widget: 6, wasm_spectrum_analyzer_sink: 5, fosphor_qt_sink_c: 6,
          uhd_rfnoc_fosphor: 6, wasm_adsb_map_sink: 6, wasm_ais_map_sink: 6,
          hrpt_image_sink: 6, satellites_image_receiver: 6, tempest_image_source: 6,
          paint_image_source: 6, wasm_musical_keyboard_source: 4,
          inspector_qtgui_sink_vf: 6, radar_qtgui_time_plot: 5, radar_qtgui_scatter_plot: 6,
          rds_panel: 6, qtgui_edit_box_msg: 2, variable_qtgui_dial_control: 3, qtgui_msgdigitalnumbercontrol: 2,
        };
        // A plot this table does not know (a block of an add-on, or one that
        // came with an update) gets a plot's height: in one row it would be
        // squeezed until nothing of it is left.
        function rowsFor(id) {
          if (HEIGHT_ROWS[id] !== undefined) return HEIGHT_ROWS[id];
          return /sink|plot|raster|matrix|graph|curve|image/.test(id) ? (id === 'qtgui_sink_x' ? 10 : 5) : 1;
        }
        // 1 row here is 44px: a slider's own natural row, and rowsFor(id) *
        // UNIT_PX reproduces the ~220px a spectrum/time/eye/histogram plot
        // needs and the ~260px a constellation needs. Used below as a floor
        // under the author's own arrangement too, not only the narrow stack.
        var UNIT_PX = 44;

        // Extra room below the content so the bottom status line (and, below
        // that, the gesture bar/home indicator on the real phone) never
        // covers the lowest plot's own axis title -- seen when a flowgraph's
        // natural content height came out exactly equal to the screen, so
        // there was no scroll room at all below it. #screen's own CSS rule
        // and body::after (both above) already reserve the status line's
        // height once; this reserves it again, deliberately, as a floor
        // under --gui-height itself rather than trusting that the two
        // reservations compose the way intended in every case.
        function clearancePx() {
          var root = getComputedStyle(document.documentElement);
          return ${STATUS_BAR_PX} + (parseFloat(root.getPropertyValue('--safe-bottom')) || 0);
        }

        function applyTiles(tiles, columns, rowHeight) {
          var instance = window.__grRunnerInstance;
          if (!instance || typeof instance._gr_apply_gui_layout !== 'function') return;
          var stack = instance.stackSave();
          try {
            instance._gr_apply_gui_layout(
              instance.stringToUTF8OnStack(JSON.stringify(tiles)), columns, rowHeight);
          } finally { instance.stackRestore(stack); }
        }

        function setUpResponsiveStack() {
          var authorTiles = null;  // the wide/author report to stack from or restore to
          var applying = false;    // true while we are the ones causing the next report
          var narrowNow = null;
          var ourResize = false;   // true only for the synthetic resize dispatched below
          function syntheticResize() { ourResize = true; try { dispatchEvent(new Event('resize')); } finally { ourResize = false; } }

          function sideways() { return innerWidth >= NARROW_PX && innerHeight < 480; }
          function tooTight(layout) {
            var column = innerWidth / (layout.columns || 1);
            return layout.widgets.length > 1 && layout.widgets.some(function (w) {
              return w.w * column < (w.id === 'variable_qtgui_range' ? 280 : rowsFor(w.id) > 3 ? 240 : 110);
            });
          }

          function decide() {
            if (!authorTiles || !authorTiles.widgets.length) return;
            var narrow = innerWidth < NARROW_PX;
            if (narrow) {
              if (narrow === narrowNow) return; // only reflow once per transition into narrow
              narrowNow = narrow;
              var ordered = authorTiles.widgets.slice().sort(function (a, b) {
                return a.row !== b.row ? a.row - b.row : a.col - b.col;
              });
              var row = 0, tiles = {};
              for (var i = 0; i < ordered.length; i++) {
                var w = ordered[i], h = rowsFor(w.id);
                tiles[w.name] = [0, row, authorTiles.columns, h];
                row += h;
              }
              // Every widget's row-span here is exactly rowsFor(its kind), so
              // the minimum pixels it needs (rowsFor(id) * UNIT_PX) divided
              // by that same span is UNIT_PX itself, for every widget alike
              // -- raised only if the author's own rowHeight already asked
              // for something bigger.
              var neededRowHeight = Math.max(authorTiles.rowHeight, UNIT_PX);
              applying = true;
              document.documentElement.style.setProperty('--gui-height', (row * neededRowHeight + clearancePx()) + 'px');
              // Qt's own layout fits itself to #screen's ACTUAL rendered box
              // size, not to row_height * total rows -- raising --gui-height
              // alone does nothing for an already-squeezed flowgraph unless
              // the browser has had a chance to act on it (relayout #screen
              // taller) before _gr_apply_gui_layout runs; one rAF is for the
              // style to take effect, a second for the resulting layout/paint.
              requestAnimationFrame(function () {
                requestAnimationFrame(function () {
                  // Qt/Emscripten's own canvas only re-reads its size on an
                  // actual window "resize" event, not just because its CSS
                  // container grew -- a real rotation or Android's own
                  // stepped resize fires one; a plain custom-property change
                  // does not, so it is dispatched here by hand. Marked
                  // "ours" so the real resize listener below does not
                  // re-trigger decide() from it and loop forever.
                  syntheticResize();
                  try { applyTiles(tiles, authorTiles.columns, neededRowHeight); } finally { applying = false; }
                });
              });
              return;
            }
            // Wide: the author's own arrangement (or, for a flowgraph with no
            // GUI Layout block of its own, the same default full-width stack
            // every unarranged flowgraph gets) -- but never squeezed below a
            // sensible minimum per widget kind. A window that is wide but LOW
            // (the phone turned sideways) must scroll instead of shrinking
            // every row to fit; the runner's own default row_height for an
            // unarranged flowgraph is just whatever divides the CURRENT
            // viewport evenly, so it has to be raised here, not trusted as a
            // "natural" size. This runs on every call, not only the
            // narrow<->wide transition: height alone can change without width
            // crossing NARROW_PX (one-handed rotation, Android's own stepped
            // resize), and each such case still has to be caught.
            narrowNow = narrow;
            var totalRows = 0, neededRowHeight = authorTiles.rowHeight;
            for (var j = 0; j < authorTiles.widgets.length; j++) {
              var v = authorTiles.widgets[j];
              totalRows = Math.max(totalRows, v.row + v.h);
              neededRowHeight = Math.max(neededRowHeight, rowsFor(v.id) * UNIT_PX / v.h);
            }
            var wide = {};
            for (var k = 0; k < authorTiles.widgets.length; k++) {
              var u = authorTiles.widgets[k];
              wide[u.name] = [u.col, u.row, u.w, u.h];
            }
            var wideColumns = authorTiles.columns;
            if (sideways() && tooTight(authorTiles)) {
              // The phone on its side: three things next to each other leave
              // a slider's label cut off and its track 15px long. Two columns
              // instead, each next thing into the shorter one.
              var ends = [0, 0];
              wide = {}; wideColumns = 2; neededRowHeight = UNIT_PX;
              authorTiles.widgets.slice().sort(function (a, b) { return a.row !== b.row ? a.row - b.row : a.col - b.col; }).forEach(function (t) {
                var side = ends[1] < ends[0] ? 1 : 0, rows = rowsFor(t.id);
                wide[t.name] = [side, ends[side], 1, rows]; ends[side] += rows;
              });
              totalRows = Math.max(ends[0], ends[1]);
            }
            applying = true;
            document.documentElement.style.setProperty('--gui-height', (totalRows * neededRowHeight + clearancePx()) + 'px');
            // See the narrow branch above for why this is deferred two
            // frames: #screen has to actually grow to --gui-height's new
            // size before Qt is asked to lay out at the un-squeezed
            // neededRowHeight, or it just fits itself to the still-small box.
            requestAnimationFrame(function () {
              requestAnimationFrame(function () {
                syntheticResize(); // see the narrow branch above
                try { applyTiles(wide, wideColumns, neededRowHeight); } finally { applying = false; }
              });
            });
          }

          (globalThis.__grGuiLayoutListeners = globalThis.__grGuiLayoutListeners || []).push(function (report) {
            // ignore the echo of our own applyTiles() call, and any report
            // while a plot fills the screen (toggleEnlarge()): its
            // deliberately lopsided layout is not something to "correct".
            if (!report || applying || enlarged) return;
            // The first natural report is the baseline to stack from / restore
            // to. A live Arrange-mode edit made while wide becomes the new
            // baseline too, so dragging a plot around still works at normal
            // (wide) size; one made while narrow is the stack itself, not a
            // new baseline. Also re-captured any time the current baseline
            // has no widgets in it at all: Qt's very first report or two, as
            // it starts up, can be empty, and starting narrow (the phone
            // upright) that empty report would otherwise be "locked in"
            // forever -- it only satisfies !authorTiles once, and nothing
            // while narrow ever replaces it after that -- leaving every
            // flowgraph that happens to start upright stuck in its raw,
            // unstacked, possibly squeezed authored grid.
            if (!authorTiles || !authorTiles.widgets.length || (innerWidth >= NARROW_PX && !sideways())) authorTiles = report;
            decide();
          });
          // Debounced: Android's own stepped resize (no on-screen keyboard
          // involved, just the window changing size in several small jumps)
          // fires many resize events in quick succession, and each wide-mode
          // decide() now calls into the WASM layout engine even when nothing
          // has settled yet.
          var resizeTimer = null;
          addEventListener('resize', function () { if (ourResize || enlarged) return; clearTimeout(resizeTimer); resizeTimer = setTimeout(decide, 80); });
          addEventListener('orientationchange', function () { if (!enlarged) setTimeout(decide, 60); });
        }

        var hash = '';
        try { hash = window.parent !== window ? window.parent.location.hash : ''; } catch (e) { /* not embedded */ }
        var m = /#example=([^&]+)/.exec(hash);
        fetch('/example_flowgraphs/gui-heights.json').then(function (r) { return r.json(); }).then(function (heights) {
          var px = m ? heights[decodeURIComponent(m[1]).replace(/\\.grc$/, '')] : undefined;
          if (px > 0) document.documentElement.style.setProperty('--gui-height', px + 'px');
          else setUpResponsiveStack();
        }).catch(function (e) { console.warn('gui-heights.json:', e); setUpResponsiveStack(); });

        // Qt attaches its shadow root after this script has run, and nothing
        // outside is told about it, so look for it until it is there.
        var shadowRoot = null;
        var extraWindowOpen = false; // a menu, submenu or dialog besides the one frameless main window
        var dialogOpen = false;      // one of them is a dialog: those have a title bar, menus have none
        function recountWindows() {
          if (!shadowRoot) return;
          var wins = shadowRoot.querySelectorAll('.qt-decorated-window');
          var extra = 0, dialogs = 0;
          for (var i = 0; i < wins.length; i++) {
            var w = wins[i];
            if (w.classList.contains('frameless')) continue; // the flowgraph's own full-screen window
            if (w.style.display === 'none') continue;
            extra++;
            if (w.classList.contains('has-title')) dialogs++;
          }
          extraWindowOpen = extra > 0; dialogOpen = dialogs > 0;
        }
        var shadowTimer = setInterval(function () {
          var host = document.getElementById('qt-shadow-container');
          if (!host || !host.shadowRoot) return;
          clearInterval(shadowTimer);
          shadowRoot = host.shadowRoot;
          var style = document.createElement('style');
          style.textContent = '.qt-screen div, .qt-screen canvas { touch-action: pan-y !important }';
          shadowRoot.appendChild(style);
          new MutationObserver(recountWindows).observe(shadowRoot, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'class'] });
          recountWindows();
        }, 50);

        // Double-tap to enlarge, on the two maps too.
        // They bypass this file's touch router entirely (MAP_RE above), so a
        // real 'dblclick' reaches them on time, unlike the spectrum analyzer
        // (handled instead via registerTapEnlarge() further down, where this
        // file's own router already holds its taps). fosphor_webgpu.js
        // already answers a double-click/tap by tuning to that frequency
        // (installControls()'s dblclick handler) and keeps that instead of
        // gaining this one -- the two would be the same gesture with two
        // meanings on the same element.
        var enlargeBound = new WeakSet();
        setInterval(function () {
          document.querySelectorAll('.gr-adsb-map, .gr-ais-map').forEach(function (el) {
            if (enlargeBound.has(el)) return;
            enlargeBound.add(el);
            el.addEventListener('dblclick', function () { if (el.dataset.blockName) toggleEnlarge(el.dataset.blockName); });
          });
        }, 300);

        // The widget (if any) matching kind under a point, in page coordinates
        // the way window.__grGuiLayout reports them (see the file header).
        function widgetAt(x, y, kind) {
          var layout = window.__grGuiLayout, yy = y + document.scrollingElement.scrollTop;
          if (!layout) return null;
          for (var i = 0; i < layout.widgets.length; i++) {
            var w = layout.widgets[i], r = w.rect;
            if (w.visible && kind.test(w.id) && x >= r.x && x < r.x + r.width && yy >= r.y && yy < r.y + r.height) return w;
          }
          return null;
        }
        function onWidget(e, kind) { return !!widgetAt(e.clientX, e.clientY, kind); }

        // Make one widget fill the visible area (double-tap), or put
        // it back the way it was (another double-tap on the same one). Pure
        // CSS grid math over window.__grGuiLayout -- the same {col,row,w,h}
        // shape applyTiles() above already sends to _gr_apply_gui_layout --
        // so it works for a Qt plot (PLOT_RE) and a picture layer
        // (PICTURE_RE) alike: both are
        // named widgets in the one layout grid.
        function toggleEnlarge(name) {
          var layout = window.__grGuiLayout;
          if (!layout || !layout.widgets || !layout.widgets.length) return;
          if (enlarged && enlarged.name === name) {
            var prev = enlarged; enlarged = null;
            // --gui-height (and so #screen's actual height) must go back too,
            // or the restored, shorter grid is stretched to fill the taller
            // box the enlarged one left behind instead of resuming its own
            // real size.
            document.documentElement.style.setProperty('--gui-height', prev.guiHeight);
            requestAnimationFrame(function () {
              requestAnimationFrame(function () {
                dispatchEvent(new Event('resize'));
                applyTiles(prev.tiles, prev.columns, prev.rowHeight);
                requestAnimationFrame(function () { scrollTo(0, prev.scrollY); });
              });
            });
            return;
          }
          var target = layout.widgets.filter(function (w) { return w.name === name; })[0];
          if (!target || target.col === undefined) return; // no grid coordinates to restore to later
          var columns = layout.columns || 1, rowHeight = layout.rowHeight || 44;
          var prevTiles = {};
          for (var i = 0; i < layout.widgets.length; i++) {
            var w = layout.widgets[i];
            prevTiles[w.name] = [w.col, w.row, w.w, w.h];
          }
          // The target first, as tall as the visible area (at least its own
          // natural height); everything else follows it, single file, in its
          // original order -- the same shape as the narrow stack above, just
          // with one widget's height raised and moved to the front.
          var ordered = layout.widgets.slice().sort(function (a, b) { return a.row !== b.row ? a.row - b.row : a.col - b.col; });
          var fillRows = Math.max(target.h, Math.round((innerHeight - clearancePx()) / rowHeight));
          var tiles = {}, row = fillRows;
          tiles[name] = [0, 0, columns, fillRows];
          for (var j = 0; j < ordered.length; j++) {
            if (ordered[j].name === name) continue;
            tiles[ordered[j].name] = [0, row, columns, ordered[j].h];
            row += ordered[j].h;
          }
          enlarged = {
            name: name, tiles: prevTiles, columns: columns, rowHeight: rowHeight,
            scrollY: document.scrollingElement.scrollTop,
            guiHeight: getComputedStyle(document.documentElement).getPropertyValue('--gui-height'),
          };
          document.documentElement.style.setProperty('--gui-height', (row * rowHeight + clearancePx()) + 'px');
          requestAnimationFrame(function () {
            requestAnimationFrame(function () {
              dispatchEvent(new Event('resize'));
              applyTiles(tiles, columns, rowHeight);
              requestAnimationFrame(function () { scrollTo(0, 0); });
            });
          });
        }
        // A quick tap on a plot does nothing by itself (a hold opens the
        // menu, a drag/pinch is handled below).
        // Two of them close together, on the same widget, enlarge it instead
        // (toggleEnlarge(), also for the spectrum analyzer -- which, unlike the Qt plots, is not swallowed
        // and replayed by this file's own touch router, only delayed by it
        // (release(), below), so a *real* 'dblclick' on it cannot be trusted
        // to fire on time; this is tracked by hand here instead, the same
        // way as for a Qt plot. fosphor_webgpu.js is deliberately left out:
        // its own double-tap already means something, see further down. The
        // two maps bypass this file's touch router entirely (see MAP_RE
        // above) and so get a real, on-time 'dblclick' of their own).
        var ENLARGE_RE = /^(qtgui_.*_sink|wasm_spectrum_analyzer_sink)/;
        var lastTap = null; // { name, time }
        function registerTapEnlarge(downEvent) {
          var w = widgetAt(downEvent.clientX, downEvent.clientY, ENLARGE_RE);
          if (!w) return;
          var now = performance.now();
          if (lastTap && lastTap.name === w.name && now - lastTap.time < 350) { lastTap = null; toggleEnlarge(w.name); }
          else lastTap = { name: w.name, time: now };
        }

        // Pinch on a Qt plot: upstream's QwtPlotZoomer zooms to a box
        // the LEFT mouse button drags out, and steps back out one zoom level
        // on a plain right click (see the setMousePattern lines in
        // *DisplayPlot.cc) -- both only via PointerEvent, same as the
        // existing middle-click-opens-menu trick above. So a pinch shows a
        // light preview of the box the fingers currently bound, and on lift
        // turns into one such drag (opening) or one such click (closing).
        var pinch = null; // { target, ids:[idA,idB], start:{id:{x,y}}, now:{id:{x,y}}, preview }
        function pinchBox() {
          var a = pinch.now[pinch.ids[0]], b = pinch.now[pinch.ids[1]];
          return { x0: Math.min(a.x, b.x), x1: Math.max(a.x, b.x), y0: Math.min(a.y, b.y), y1: Math.max(a.y, b.y) };
        }
        function updatePinchPreview() {
          var box = pinchBox(), p = pinch.preview.style;
          p.left = box.x0 + 'px'; p.top = box.y0 + 'px';
          p.width = Math.max(1, box.x1 - box.x0) + 'px'; p.height = Math.max(1, box.y1 - box.y0) + 'px';
        }
        function startPinch(target, idA, downA, idB, downB) {
          pinch = { target: target, ids: [idA, idB], start: {}, now: {} };
          pinch.start[idA] = pinch.now[idA] = { x: downA.clientX, y: downA.clientY };
          pinch.start[idB] = pinch.now[idB] = { x: downB.clientX, y: downB.clientY };
          pinch.preview = document.createElement('div');
          pinch.preview.style.cssText = 'position:fixed;z-index:2147483000;border:2px solid #5aa9e6;' +
            'background:rgba(90,169,230,.18);pointer-events:none';
          document.body.appendChild(pinch.preview);
          updatePinchPreview();
        }
        function syntheticDrag(target, x0, y0, x1, y1, button, buttons) {
          var base = { bubbles: true, cancelable: true, composed: true, view: window, pointerType: 'mouse', pointerId: 1, isPrimary: true };
          var events = [
            new PointerEvent('pointerdown', Object.assign({}, base, { clientX: x0, clientY: y0, button: button, buttons: buttons })),
            new PointerEvent('pointermove', Object.assign({}, base, { clientX: x1, clientY: y1, button: button, buttons: buttons })),
            new PointerEvent('pointerup', Object.assign({}, base, { clientX: x1, clientY: y1, button: button, buttons: 0 })),
          ];
          events.forEach(function (ev) { ours.add(ev); target.dispatchEvent(ev); });
          if (navigator.vibrate) navigator.vibrate(10);
        }
        function endPinch() {
          var box = pinchBox(), a = pinch.start[pinch.ids[0]], b = pinch.start[pinch.ids[1]];
          var startDist = Math.hypot(b.x - a.x, b.y - a.y), nowDist = Math.hypot(
            pinch.now[pinch.ids[1]].x - pinch.now[pinch.ids[0]].x, pinch.now[pinch.ids[1]].y - pinch.now[pinch.ids[0]].y);
          var target = pinch.target;
          pinch.preview.remove(); pinch = null;
          if (Math.abs(nowDist - startDist) < 24) return; // a shaky hold, not a real pinch
          if (nowDist > startDist) {
            // Zooming into just a frequency range or just an amplitude range
            // (a box that is thin in one direction) is a real QwtPlotZoomer
            // move -- only a pinch with no real extent in EITHER direction
            // (a shaky hold caught above, usually) is not a box to zoom to.
            if (box.x1 - box.x0 < 16 && box.y1 - box.y0 < 16) return;
            syntheticDrag(target, box.x0, box.y0, box.x1, box.y1, 0, 1); // left button: QwtPlotZoomer zooms in
          } else {
            var cx = (box.x0 + box.x1) / 2, cy = (box.y0 + box.y1) / 2;
            syntheticDrag(target, cx, cy, cx, cy, 2, 2); // right button: one step back out
          }
        }

        var ours = new WeakSet(), touches = new Map(); // pointerId -> { plot }, { scroll }, { passed } or, while undecided, { down, target, timer }
        function release(id) {
          var t = touches.get(id), d = t.down;
          clearTimeout(t.timer); touches.set(id, { passed: true });
          var again = new PointerEvent('pointerdown', { bubbles: true, cancelable: true, composed: true, view: window, detail: d.detail,
            pointerId: d.pointerId, pointerType: d.pointerType, isPrimary: d.isPrimary, width: d.width, height: d.height, pressure: d.pressure,
            button: d.button, buttons: d.buttons, clientX: d.clientX, clientY: d.clientY, screenX: d.screenX, screenY: d.screenY });
          ours.add(again); t.target.dispatchEvent(again);
        }
        // On a busy phone the timer can run before movement that has already
        // happened is reported. The browser reports it right before the next
        // frame, so decide after that.
        function longPress(id, down) {
          requestAnimationFrame(function () {
            setTimeout(function () { var t = touches.get(id); if (t && t.down === down) release(id); }, 0);
          });
        }
        // Qt keeps a menu inside the whole stage, which is higher than the
        // screen when the page scrolls (the phone sideways): move the page so
        // that as much of the menu as fits is in view, its first row included.
        function showWholeMenu() {
          if (!shadowRoot) return;
          shadowRoot.querySelectorAll('.qt-decorated-window').forEach(function (w) {
            if (w.classList.contains('frameless') || w.style.display === 'none') return;
            var box = w.getBoundingClientRect(), below = box.bottom - (innerHeight - clearancePx());
            if (below > 0) scrollBy({ top: Math.min(below, Math.max(0, box.top)), behavior: 'smooth' });
          });
        }
        // A held finger on a plot: opens Qt's own menu by sending it the same
        // event Qt would see from a middle mouse click, at the same spot, on
        // the actual element the finger is over (not a light-DOM ancestor --
        // Qt's canvas lives inside the shadow root, and dispatchEvent does not
        // reach into one; composedPath()[0], taken at pointerdown time since
        // it goes empty once that event is done dispatching, is that element).
        // The real finger's own lift is still swallowed below (via
        // "!t.passed"), so it cannot also land as a tap on whatever the menu
        // just opened under it.
        function openPlotMenu(id, down, at) {
          requestAnimationFrame(function () {
            setTimeout(function () {
              var t = touches.get(id);
              if (!t || t.plotDown !== down) return;
              var opts = { bubbles: true, cancelable: true, composed: true, view: window, clientX: down.clientX, clientY: down.clientY,
                screenX: down.screenX, screenY: down.screenY, button: 1, buttons: 4, pointerType: 'mouse', pointerId: 1, isPrimary: true };
              var press = new PointerEvent('pointerdown', opts), lift = new PointerEvent('pointerup', Object.assign({}, opts, { buttons: 0 }));
              ours.add(press); ours.add(lift);
              at.dispatchEvent(press); at.dispatchEvent(lift);
              if (navigator.vibrate) navigator.vibrate(15);
              touches.set(id, { menuOpened: true });
              setTimeout(showWholeMenu, 150);
            }, 0);
          });
        }
        ['pointerdown', 'pointermove', 'pointerup', 'pointercancel'].forEach(function (type) {
          document.addEventListener(type, function (e) {
            if (e.pointerType !== 'touch' || ours.has(e)) return;
            var id = e.pointerId, t = touches.get(id);
            // In a dialog, a touch goes straight to Qt: text fields, lists.
            // In a menu a tap picks a row or, outside it, closes it, but a
            // swipe only scrolls the page: sideways the menu is higher than
            // the screen, and a swipe used to pick the row it started on. So
            // there the finger is held back until it is clear which it is,
            // the same as anywhere else that is not a plot.
            if (dialogOpen && !t) return;
            // Piano keys must sound at once.
            if (type === 'pointerdown' && !extraWindowOpen && onWidget(e, /keyboard/)) return;
            // The map's own MapLibre canvas (adsb_map.js/ais_map.js) gets every
            // touch untouched, from the very first one: cooperativeGestures
            // (tools/patches/offline-maps.mjs) already does one-finger-scrolls,
            // two-fingers-pan-or-zoom on its own, and needs its real, un-
            // delayed pointer stream to tell the two apart and to track a
            // pinch -- holding either finger back the way every other widget's
            // touch is held back below would desync them from each other.
            if (type === 'pointerdown' && !extraWindowOpen && onWidget(e, MAP_RE)) return;
            if (type === 'pointerdown') {
              e.stopImmediatePropagation();
              var target = e.composedPath()[0];
              // A second finger on a plot already being held starts a pinch
              // instead of a press-and-hold.
              var partner = null;
              touches.forEach(function (o, k) { if (o.plotDown) { clearTimeout(o.timer); partner = { id: k, down: o.plotDown }; touches.set(k, { plot: true }); } });
              if (!extraWindowOpen && onWidget(e, PLOT_RE)) {
                if (partner) { touches.set(id, { plot: true }); startPinch(target, partner.id, partner.down, id, e); }
                else touches.set(id, { plotDown: e, timer: setTimeout(function () { openPlotMenu(id, e, target); }, 450) });
              } else {
                touches.set(id, { down: e, target: target, timer: setTimeout(function () { longPress(id, e); }, 250) });
              }
              return;
            }
            if (!t) return;
            if (t.plot && pinch && pinch.ids.indexOf(id) !== -1) {
              pinch.now[id] = { x: e.clientX, y: e.clientY };
              if (type === 'pointermove') updatePinchPreview();
              else if (type === 'pointerup' || type === 'pointercancel') { endPinch(); touches.delete(id); }
              e.stopImmediatePropagation();
              return;
            }
            var origin = t.down || t.plotDown;
            var dx = origin && Math.abs(e.clientX - origin.clientX), dy = origin && Math.abs(e.clientY - origin.clientY);
            if (t.plotDown && type === 'pointermove' && (dx > 8 || dy > 8)) { clearTimeout(t.timer); t = { plot: true }; touches.set(id, t); }
            // A quick tap on a plot does nothing by itself; a second one on
            // the same plot, close behind it, enlarges it (toggleEnlarge()).
            if (t.plotDown && type === 'pointerup') { clearTimeout(t.timer); registerTapEnlarge(t.plotDown); }
            // A quick tap on the spectrum analyzer (not a Qt plot: it keeps
            // its own drag-to-zoom and is not held in a plotDown/plot state
            // above) still passes through release() below, as usual;
            // this only ALSO counts it towards a double-tap.
            if (t.down && type === 'pointerup' && dx <= 6 && dy <= 6) registerTapEnlarge(t.down);
            if (t.down && type === 'pointermove' && dy > 6 && dy > dx) { clearTimeout(t.timer); t = { scroll: true }; touches.set(id, t); }
            if (t.down && (type === 'pointerup' || (type === 'pointermove' && dx > 6))) { release(id); t = touches.get(id); }
            if (!t.passed) e.stopImmediatePropagation();
            if (type === 'pointerup' || type === 'pointercancel') { clearTimeout(t.timer); touches.delete(id); }
          }, true);
        });

        // "Pinch to zoom, double-tap to enlarge, hold for options": once, for
        // a few seconds, the first time a flowgraph that has a plot or a
        // picture layer starts. Never under the clock or the gesture bar, and
        // never in the way of a touch: it sits low over the page and nothing
        // in it can be hit. The storage key names this hint; an earlier hint
        // used another one, so people who saw that see this one too.
        function showHintOnce() {
          var layout = window.__grGuiLayout;
          if (!layout || !layout.widgets.some(function (w) { return PLOT_RE.test(w.id) || PICTURE_RE.test(w.id); })) return;
          clearInterval(hintTimer);
          if (localStorage.getItem('grTouchHintShown')) return;
          try { localStorage.setItem('grTouchHintShown', '1'); } catch (e) { /* private mode: show it again next time, harmless */ }
          var hint = document.createElement('div');
          hint.textContent = 'Pinch to zoom, double-tap to enlarge, hold for options';
          hint.style.cssText = 'position:fixed;left:50%;bottom:max(24px,env(safe-area-inset-bottom));transform:translateX(-50%);' +
            'max-width:88vw;padding:10px 16px;border-radius:10px;background:rgba(20,20,20,.88);color:#fff;' +
            'font:14px/1.3 sans-serif;text-align:center;z-index:999999;pointer-events:none;transition:opacity .4s';
          document.body.appendChild(hint);
          setTimeout(function () { hint.style.opacity = '0'; setTimeout(function () { hint.remove(); }, 400); }, 3500);
        }
        var hintTimer = setInterval(showHintOnce, 200);
      })();
    </script>`;

export function apply(html, pathForErrors = 'runner.html') {
  for (const marker of [STYLE_MARKER, SCREEN_DIV_MARKER])
    if (!html.includes(marker)) throw new Error(`scroll-runner-stage patch: ${pathForErrors}: "${marker}" not found`);
  return html.replace(STYLE_MARKER, STYLE).replace(SCREEN_DIV_MARKER, `${SCREEN_DIV_MARKER}\n${SCRIPT}`);
}

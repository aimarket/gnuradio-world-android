// DESIGN.md 8.3: "A top bar instead of the floating buttons" in ?embed=1. This
// file is also the one place that computes safe-area insets for the whole page.
//
// Three things, all scoped under #app.embedded unless said otherwise:
//
// 1. A real top bar (56px + env(safe-area-inset-top), dark) that takes
//    layout space instead of floating over the flowgraph the way upstream's
//    own #embedControls does (position:absolute, top:10px -- see
//    editor.css). It holds a Back button (closes the activity, or
//    history.back() outside the app), the flowgraph's own title (one line,
//    ellipsis, as written to
//    example_flowgraphs/titles.json), and upstream's own #embedRun -- moved
//    into the bar by appendChild, not duplicated, so it stays "the button
//    that does the work" (same element, same listeners, same running/failed
//    classList toggling main.ts already does).
//
// 2. #embedControls keeps existing (for .embed-corner's zoom pair -- an
//    embed's only way to zoom the stopped-state block diagram, since there
//    is no toolbar or keyboard) but .embed-corner itself is repositioned to
//    the bottom-right, clear of the diagram that starts drawing from the
//    top-left: at 360px wide the old top-left corner placement sat on top of
//    the first blocks (DESIGN.md 8.3). #embedOpen/#embedOpenBlock stay
//    hidden -- there is nowhere offline for "Open in GNU Radio World" to
//    open.
//
// 3. Safe-area insets, measured once here in the top document (where env()
//    is reliable) and used three ways: this bar's own padding-top; plain CSS
//    on `header` (full, non-embed editor) and `body` (left/right/bottom,
//    both layouts); and broadcast by postMessage to the runner iframe, whose
//    own env() is not reliable in this WebView (Chromium does not always
//    propagate safe-area env() into a nested same-origin iframe's document)
//    -- scroll-runner-stage.mjs's injected script is the receiving end, for
//    diag.js's fixed bottom status bar and the scrollable height.

const HEAD_MARKER = '</head>';
const BODY_MARKER = '</body>';

export const BAR_PX = 56;

export function apply(html) {
  if (!html.includes(HEAD_MARKER)) throw new Error('embed-topbar patch: no </head> in index.html');
  if (!html.includes(BODY_MARKER)) throw new Error('embed-topbar patch: no </body> in index.html');

  const style = `<style>
/* tools/patches/embed-topbar.mjs */
header { padding-top: env(safe-area-inset-top) !important; }
body { padding-left: env(safe-area-inset-left); padding-right: env(safe-area-inset-right);
  padding-bottom: env(safe-area-inset-bottom); }
/* Gated on html.embed-has-topbar (added by the script below), not
   #app.embedded: #embedTopBar is appended as a direct child of <body>, a
   sibling of #app rather than a descendant of it, so an #app.embedded
   ancestor-based selector would never match it, and the bar would be laid
   out after #app, at the bottom of the page. */
html.embed-has-topbar .embed-run { display: none; } /* moved into #embedTopBar below, not duplicated */
html.embed-has-topbar .embed-corner { position: fixed !important; grid-column: auto; justify-self: auto;
  top: auto !important; left: auto !important;
  right: calc(10px + env(safe-area-inset-right)) !important;
  bottom: calc(10px + env(safe-area-inset-bottom)) !important; z-index: 45; }
#embedOpen, #embedOpenBlock { display: none !important; } /* offline: nowhere for this to open */
html.embed-has-topbar #embedTopBar { position: fixed; top: 0; left: 0; right: 0; z-index: 50;
  height: calc(${BAR_PX}px + env(safe-area-inset-top));
  padding: env(safe-area-inset-top) max(8px, env(safe-area-inset-right)) 0 max(8px, env(safe-area-inset-left));
  box-sizing: border-box; display: flex; align-items: center; gap: 4px;
  background: #181b26; border-bottom: 1px solid #333a4d; }
html.embed-has-topbar #embedTopBarBack { flex: 0 0 auto; width: 48px; height: 48px; display: flex;
  align-items: center; justify-content: center; background: transparent; border: 0;
  color: #e6e9f0; font-size: 22px; line-height: 1; cursor: pointer; padding: 0; box-shadow: none; }
html.embed-has-topbar #embedTopBarBack:hover { filter: none; background: #2f3650; }
html.embed-has-topbar #embedTopBarTitle { flex: 1 1 auto; min-width: 0; overflow: hidden;
  text-overflow: ellipsis; white-space: nowrap; color: #e6e9f0;
  font: 600 15px/1.3 system-ui, -apple-system, Arial, sans-serif; }
html.embed-has-topbar #embedTopBarRunSlot { flex: 0 0 auto; }
html.embed-has-topbar #embedTopBarRunSlot .embed-run { display: inline-flex; position: static; }
/* The bar takes real layout space: #workspace (canvas or QT GUI, whichever
   is showing) is pushed down by it rather than the bar floating over
   either, so nothing it ever draws -- the block diagram stopped, the plots
   and sliders running -- is covered in either state. */
html.embed-has-topbar #workspace { padding-top: calc(${BAR_PX}px + env(safe-area-inset-top)); box-sizing: border-box; }
</style>
`;

  const script = `<script>
(function () {
  function flagOn(name) {
    var v = new URLSearchParams(location.search).get(name);
    return v !== null && v !== '0' && v.toLowerCase() !== 'false';
  }
  // Same rule main.ts uses for EMBEDDED/TRAINING_EXAMPLE, done again here
  // because this script runs before that module and must not assume it.
  var training = !!(new URLSearchParams(location.search).get('training') || '').trim();
  var embedded = !training && flagOn('embed');

  if (embedded) {
    // Every example reachable through ?embed=1 (examples/,
    // recording/) is known to run -- upstream's own "Run without a rate
    // limit?" dialog (run-pacing.ts, shown for any flowgraph with no active
    // throttle/rate-limiter block) is one more tap between opening the page
    // and seeing it run, for no benefit here. Answering 'yes' only for this
    // one key, only for localStorage.getItem (never setItem, so nothing is
    // actually written), makes unpacedRunWarningDismissed() true on this
    // page without touching real storage -- the full editor (no ?embed=1,
    // where someone really might want the warning) still asks normally.
    try {
      // On the prototype: assigning to localStorage.getItem itself would store a value named "getItem".
      var realGetItem = Storage.prototype.getItem;
      Storage.prototype.getItem = function (key) {
        return key === 'gnuradio-world.unpaced-run-warning-dismissed' ? 'yes' : realGetItem.call(this, key);
      };
    } catch (e) { /* no storage (rare, e.g. file://) -- the dialog just asks */ }

    document.documentElement.classList.add('embed-has-topbar');
    var bar = document.createElement('div');
    bar.id = 'embedTopBar';
    var back = document.createElement('button');
    back.id = 'embedTopBarBack'; back.type = 'button'; back.setAttribute('aria-label', 'Back');
    back.textContent = '\\u2190';
    back.addEventListener('click', function () {
      if (window.__grBack && window.__grBack()) return; // something was open: phone-shell.ts
      if (window.GnuRadioApp && typeof window.GnuRadioApp.leave === 'function') window.GnuRadioApp.leave();
      else history.back();
    });
    var title = document.createElement('div');
    title.id = 'embedTopBarTitle';
    var runSlot = document.createElement('div');
    runSlot.id = 'embedTopBarRunSlot';
    bar.appendChild(back); bar.appendChild(title); bar.appendChild(runSlot);

    function mount() {
      document.body.appendChild(bar);
      var run = document.getElementById('embedRun');
      if (run) runSlot.appendChild(run); // reparented, not copied -- same element, same listeners
    }
    if (document.body) mount();
    else document.addEventListener('DOMContentLoaded', mount);

    // example_flowgraphs/titles.json holds the titles as shown
    // (tools/make-site.mjs). #example=<name> is read the same way
    // scroll-runner-stage.mjs reads it for example_flowgraphs/gui-heights.json.
    var m = /#example=([^&]+)/.exec(location.hash);
    if (m) {
      fetch('/example_flowgraphs/titles.json').then(function (r) { return r.json(); }).then(function (titles) {
        var name = decodeURIComponent(m[1]).replace(/\\.grc$/, '');
        // titles.json is built from each .grc's own raw title text (see
        // tools/make-site.mjs), which for two gr-droneid flowgraphs holds a
        // literal six-character "\\u2014" instead of a real em dash -- decoded
        // here too, since titles.json itself is built before
        // tools/patches/index.mjs's own exampleFlowgraph() decode runs.
        if (titles[name]) title.textContent = titles[name].replace(/\\\\u([0-9a-fA-F]{4})/g, function (_, hex) { return String.fromCharCode(parseInt(hex, 16)); });
      }).catch(function (e) { console.warn('titles.json:', e); });
    }
  }

  // ---- safe-area bridge: measured here (always -- the full editor's QT GUI
  // tab needs this too, not only ?embed=1), sent to the runner iframe. See
  // this file's header comment for why its own env() cannot be trusted.
  var probe = document.createElement('div');
  probe.style.cssText = 'position:fixed;inset:0;pointer-events:none;visibility:hidden;' +
    'padding-top:env(safe-area-inset-top);padding-right:env(safe-area-inset-right);' +
    'padding-bottom:env(safe-area-inset-bottom);padding-left:env(safe-area-inset-left)';
  document.documentElement.appendChild(probe);
  function pushSafeArea() {
    var cs = getComputedStyle(probe);
    var frame = document.getElementById('runFrame');
    if (!frame || !frame.contentWindow) return;
    frame.contentWindow.postMessage({
      type: 'gr-safe-area',
      top: parseFloat(cs.paddingTop) || 0, right: parseFloat(cs.paddingRight) || 0,
      bottom: parseFloat(cs.paddingBottom) || 0, left: parseFloat(cs.paddingLeft) || 0,
    }, location.origin);
  }
  var runFrameEl = document.getElementById('runFrame');
  if (runFrameEl) runFrameEl.addEventListener('load', pushSafeArea);
  addEventListener('resize', pushSafeArea);
  addEventListener('orientationchange', function () { setTimeout(pushSafeArea, 60); });
  pushSafeArea();
})();
</script>
`;

  return html.replace(HEAD_MARKER, style + HEAD_MARKER).replace(BODY_MARKER, script + BODY_MARKER);
}

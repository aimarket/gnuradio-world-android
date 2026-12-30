// diag.js's status bar (upstream, read-only), in
// two ways. diag.js is not a file of its own under runner/build/: it is an
// Emscripten --post-js, compiled straight into runner.js, so that is the
// file this patch (and the runnerFiles['runner.js'] entry in index.mjs) runs
// against -- the anchor strings below are the same literal text either way.
//
// 1. Its background is rgba(16,20,28,.94): 6% see-through, so the lowest
//    plot's own pixels still show faintly behind the stats text at phone
//    scale. Made fully opaque.
// 2. Collapsed, the bar lists ten stats in a row that only fits on a wide
//    screen; narrower, it is horizontally scrollable (overflow-x:auto) but
//    nothing is literally cut off -- still, "realtime 0.96x" and the dot
//    before it are the one glance a reader needs while the rest scrolls out
//    of a 360px phone, so those two keep their width even when the row as a
//    whole has to shrink to fit, and the row's own font/gap/padding shrink a
//    little first so more of it fits without scrolling at all.
const BACKGROUND = 'background:rgba(16,20,28,.94);border-top:1px solid #2b3547;';
// The closing line of the bar's own <style> text, as plain CSS content with
// no quote characters of its own: runner.js (where this patch actually runs
// -- see above) re-quotes every string piece from ' to " when it inlines
// diag.js, so anchoring on the quotes/semicolon that end the JS statement,
// the way the un-bundled source would read, misses in the one place this
// patch runs against. Appending more CSS text right after this match, still
// inside whichever quote character wraps it, needs no such assumption.
const CLOSE = 'white-space:nowrap;text-align:right;letter-spacing:-1px}';
// A new rule, same syntax as the ones around it: narrower media queries are
// unchanged by the ' -> " re-quoting, since they hold no quote of their own.
const NARROW = '@media (max-width: 420px) {#gr-diag .bar{gap:8px;padding:5px 7px;font-size:10px}' +
  '#gr-diag .dot,#gr-diag #d-rt{flex:0 0 auto}}';

export function apply(js) {
  if (js.split(BACKGROUND).length !== 2) throw new Error('phone-diag patch: the status bar background is not found exactly once');
  if (js.split(CLOSE).length !== 2) throw new Error('phone-diag patch: the end of the status bar\'s own <style> is not found exactly once');
  return js
    .replace(BACKGROUND, 'background:rgb(16,20,28);border-top:1px solid #2b3547;')
    .replace(CLOSE, CLOSE + NARROW);
}

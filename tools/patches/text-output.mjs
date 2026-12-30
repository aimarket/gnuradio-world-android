// About 40 examples answer in text: decoded satellite packets, Iridium frames,
// LTE cells. GNU Radio World prints that in the editor's console, and hides the
// console with ?embed=1, so such an example showed an empty grey page although
// it worked. Here the console comes back for exactly those examples: below the
// plots, or on most of the screen when there are no plots.
//
// make-site.mjs asks kind() for each flowgraph and writes the answers to
// example_flowgraphs/text-output.json. The page looks itself up there.

const PRINTS = /^ +id: \S*(message_debug|tag_debug|frame_printer|print_\w+|text_sink|chu_decode|parse_mac)$/m;
const DRAWS = /^ +id: \S*(qtgui|fosphor|map_sink|js_block|js_widget)/m;

/** null, 'also' (next to plots) or 'only' (nothing else to see). */
export const kind = (grcText) => (!PRINTS.test(grcText) ? null : DRAWS.test(grcText) ? 'also' : 'only');

const HEAD = '</head>', BODY = '</body>';
export function apply(html) {
  for (const need of [HEAD, BODY, 'id="log"', 'id="workspace"']) if (html.split(need).length !== 2) throw new Error(`text-output patch: ${need} is not in index.html exactly once`);
  return html.replace(HEAD, `<style>
/* tools/patches/text-output.mjs */
html.embed-text #app.embedded #workspace { grid-template-rows: minmax(0, 1fr) minmax(0, 32%); }
html.embed-text-only #app.embedded #workspace { grid-template-rows: minmax(0, 1fr) minmax(0, 1fr); }
html.embed-text-only:has(.embed-run.running) #app.embedded #workspace { grid-template-rows: minmax(0, 150px) minmax(0, 1fr); }
html.embed-text #app.embedded #log { display: block; max-height: none; box-sizing: border-box; overscroll-behavior: contain;
  padding: 10px 14px; font-size: 13px; line-height: 1.5; border-top: 1px solid #333a4d; overflow-wrap: anywhere; }
</style>
${HEAD}`).replace(BODY, `<script>
(function () { // tools/patches/text-output.mjs
  var name = /#example=([^&]+)/.exec(location.hash);
  if (!name || !/[?&]embed=1(&|$)/.test(location.search)) return;
  name = decodeURIComponent(name[1]).replace(/\\.grc$/, '');
  fetch('/example_flowgraphs/text-output.json').then(function (r) { return r.json(); }).then(function (all) {
    if (!all[name]) return;
    document.documentElement.classList.add('embed-text');
    if (all[name] === 'only') document.documentElement.classList.add('embed-text-only');
    dispatchEvent(new Event('resize')); // the plots have less room now
  }).catch(function (e) { console.warn('text-output.json:', e); });
})();
</script>
${BODY}`);
}

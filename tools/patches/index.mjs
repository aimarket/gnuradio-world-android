// Everything that is changed on the way from upstream to the app, in one place.
// make-site.mjs calls only these; which patch does what is in each file.
import * as stripAnalytics from './strip-analytics.mjs';
import * as embedTopbar from './embed-topbar.mjs';
import * as offlineEditorUi from './offline-editor-ui.mjs';
import * as stackGuiLayout from './stack-gui-layout.mjs';
import * as ctrlpanelOff from './ctrlpanel-off.mjs';
import * as scrollRunnerStage from './scroll-runner-stage.mjs';
import * as tapCount from './tap-count.mjs';
import * as iridiumShort from './iridium-short-recording.mjs';
import * as atscNoRecording from './atsc-no-recording.mjs';
import * as textOutput from './text-output.mjs';
import * as offlineMaps from './offline-maps.mjs';
import * as recordingInMemory from './recording-in-memory.mjs';
import * as shortLabels from './short-labels.mjs';
import * as phoneDiag from './phone-diag.mjs';
import * as phonePages from './phone-pages.mjs';

/** The editor's index.html. */
export const editorPage = html => textOutput.apply(offlineEditorUi.apply(embedTopbar.apply(stripAnalytics.apply(html))));
/** Any other page of the full site (terms, block modules, examples): the same analytics, written differently. */
export const staticPage = (html, rel = '') => {
  const out = html.replace(/[ \t]*(?:<!-- Google tag \(gtag\.js\) -->\s*)?<script async src="https:\/\/www\.googletagmanager\.com[^>]*><\/script>\s*<script>[^<]*<\/script>\n?/, '');
  if (/googletagmanager|gtag\(/.test(out)) throw new Error('staticPage: analytics are still in the page, upstream writes them differently now');
  return rel === 'cgran/index.html' ? phonePages.cgranPage(out) : out;
};
/** runner/build/runner.html, before make-site.mjs stamps it. */
export const runnerPage = html => scrollRunnerStage.apply(html, 'runner.html');
/** Files in runner/build/ that change, by name. */
export const runnerFiles = {
  'browser_file_reader.js': js => recordingInMemory.apply(js),
  'adsb_map.js': js => offlineMaps.apply(js, 'adsb_map.js'), // full site only
  'ais_map.js': js => offlineMaps.apply(js, 'ais_map.js'),
  // diag.js is not a file of its own: Emscripten inlines it (a --post-js)
  // into runner.js. phone-diag.mjs's phone-sized fixes for its status bar
  // (DESIGN.md 8.3) run against that instead.
  'runner.js': js => phoneDiag.apply(js),
};
/** One flowgraph of the starters: { text, height in px that its plots need at phone width }. */
export function starterFlowgraph(grcText, rel) {
  const text = shortLabels.apply(ctrlpanelOff.apply(tapCount.apply(grcText, rel), rel));
  const { text: stacked, totalRows, rowHeightPx } = stackGuiLayout.apply(text, rel);
  if (!(totalRows > 0)) throw new Error(`${rel}: no plots or sliders found, so its height is unknown`);
  return { text: stacked, height: totalRows * rowHeightPx };
}
/** Does this flowgraph answer in text? null, 'also' or 'only': see text-output.mjs. */
export const textKind = grcText => textOutput.kind(grcText);
/** After all starter flowgraphs: throws if a patch no longer finds what it was made for. */
export const checkStarterFlowgraphs = () => shortLabels.checkAllUsed();

/**
 * One flowgraph of the full site that is not a starter: only the
 * safe, generic patches (works on any .grc, never throws for a flowgraph
 * shaped differently than the starters). Not stacked to full width/given an
 * explicit scroll height -- stack-gui-layout.mjs requires a `wasm_gui_layout`
 * block shaped like the starters', which is not guaranteed across all 125; see
 * DESIGN.md 8.3 (this is meant to become a runtime decision for every
 * flowgraph, which is further work, not done here). Without an entry in
 * gui-heights.json these just get the viewport height, same as before any
 * stacking patch existed.
 */
export function exampleFlowgraph(grcText, rel) {
  // gr-droneid/droneid_mavic3.grc and droneid_mini_2.grc hold a literal
  // six-character "\u2014" in their title (a real em dash was apparently
  // meant, but never decoded going into the .grc) -- decode any such escape
  // generically rather than special-casing these two titles by name.
  const text = grcText.replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  return atscNoRecording.apply(iridiumShort.apply(shortLabels.apply(ctrlpanelOff.apply(text, rel)), rel), rel);
}

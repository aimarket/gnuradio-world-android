#!/usr/bin/env node
// Drives the real app on a device/emulator and checks as much of DESIGN.md
// section 5 as a script can, for a route (A: the WebView, B: Chrome via
// LocalServer/ServeService) and a list of the starter flowgraphs.
//
// Both routes are Chromium underneath (WebView's own DevTools Protocol
// socket for A, Chrome's for B), so one CDP-based harness drives both --
// screenshots, console messages, and reading the runner's own "realtime"
// figure off its diagnostics bar all work the same way for either.
//
// Visibility and touch are judged on real device screenshots (adb exec-out
// screencap), decoded with the same tests/visible.mjs the desktop
// tests/look.mjs uses, not on CDP's own screenshot: a CDP screenshot is
// Chromium's compositor output straight from the DOM, and can still look
// "different between two frames" (HUD text, anti-aliasing) even when the
// actual plot canvas is blank (for example 0 px high), so a pixel hash of CDP
// screenshots misses that.
//
// Usage:
//   node tests/emulator.mjs [--serial ID] [--route a|b|both] [--phone]
//                           [--package appId] [--flowgraphs name1,name2,...]
//                           [--timeout-ms N] [--skip-endurance] [--skip-extra]
//
// --package: the applicationId to test (DESIGN.md section 8.1): either app,
// since both export the same local.gnuradioworld.RadioActivity (debug and
// release builds have different ids: local.gnuradioworld[.debug], and a
// standalone-app build and an app that embeds the library can each be
// tested). Default: local.gnuradioworld.debug.
//
// Release builds: this whole harness drives the app over its own WebView's
// DevTools Protocol socket, which only exists when the app is debuggable
// (RadioActivity.onCreate: WebView.setWebContentsDebuggingEnabled(isDebuggable()),
// deliberately, so a real release install can't be remote-debugged) -- so it
// cannot run against a release build at all, route A *or* B (B still needs
// the app's own WebView to simulate the "Open in Chrome" tap before Chrome
// ever opens). Build and install --debug to use this script; check a
// release build by hand (adb install -r, launch, look).
//
// --phone: the target is someone's own device, not a throwaway emulator --
// never changes its airplane-mode/settings, never force-stops or clears data
// of any app besides this one and Chrome, and skips the fresh-install step
// (install the APK yourself first with `adb -s <serial> install -r ...`).
//
// --skip-extra: skip runExtraChecks (file save/reopen, Back ends a directly-
// opened flowgraph, a malformed intent extra is refused, crash recovery) --
// these run once per --package, not per flowgraph, and use UI automation
// (uiautomator) for the system "save a copy" dialog, which is slower and a
// little more version-sensitive than the rest of this script.
//
// Needs: this project's debug APK already installed (tools/build-apk.sh),
// adb on PATH or ANDROID_HOME set, Node 18+.
import { execFileSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { writeFileSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { changed, decode, drawn } from './visible.mjs';
import { STARTER_FLOWGRAPHS } from '../tools/starter.mjs';

const TESTS_DIR = dirname(fileURLToPath(import.meta.url));
const ROOT = dirname(TESTS_DIR);
const SHOTS_DIR = join(TESTS_DIR, 'screenshots');
const SITE = realpathSync(join(ROOT, 'site-starter'));
const TOP = 60, BAR = 29; // CSS px: our bar with Stop, and the runner's status bar (both inside the WebView)
const GUI_HEIGHTS = JSON.parse(readFileSync(join(SITE, 'example_flowgraphs/gui-heights.json'), 'utf8'));


// The 60s-endurance and five-open/close-rounds checks are the slow ones; run
// those on just these two (one four-plot flowgraph, and the FM recording)
// instead of all of them, to keep the full run short.
const ENDURANCE_FLOWGRAPHS = ['digital/digital_modulation_constellations', 'audio/fm_receiver_recording'];

// DESIGN.md section 8.2: RadioActivity's java package is fixed regardless of
// which app hosts it (an applicationIdSuffix like ".debug" only changes the
// *package* attribute, not the class's own package) -- always address it by
// its fully-qualified name, never a relative ".RadioActivity".
const ACTIVITY = 'local.gnuradioworld.RadioActivity';
const DEFAULT_APP_ID = 'local.gnuradioworld.debug';

// ---- CLI -------------------------------------------------------------------

function parseArgs(argv) {
  const a = {
    serial: 'emulator-5582', route: 'both', phone: false, timeoutMs: 20000,
    flowgraphs: STARTER_FLOWGRAPHS, skipEndurance: false, skipExtra: false, appId: DEFAULT_APP_ID,
  };
  for (let i = 0; i < argv.length; i++) {
    const v = argv[i];
    if (v === '--serial') a.serial = argv[++i];
    else if (v === '--route') a.route = argv[++i];
    else if (v === '--phone') a.phone = true;
    else if (v === '--package') a.appId = argv[++i];
    else if (v === '--timeout-ms') a.timeoutMs = parseInt(argv[++i], 10);
    else if (v === '--flowgraphs') a.flowgraphs = argv[++i].split(',').map(s => s.trim()).filter(Boolean);
    else if (v === '--skip-endurance') a.skipEndurance = true;
    else if (v === '--skip-extra') a.skipExtra = true;
    else throw new Error('unknown arg: ' + v);
  }
  return a;
}

// ---- adb helpers -------------------------------------------------------------

function adbBin() {
  return process.env.ANDROID_HOME ? join(process.env.ANDROID_HOME, 'platform-tools', 'adb') : 'adb';
}
function adb(serial, args, opts = {}) {
  return execFileSync(adbBin(), ['-s', serial, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...opts });
}
function adbShell(serial, cmd) {
  return adb(serial, ['shell', cmd]);
}
function realScreenshot(serial) {
  return execFileSync(adbBin(), ['-s', serial, 'exec-out', 'screencap', '-p'], { maxBuffer: 64 * 1024 * 1024 });
}
function swipe(serial, x1, y1, x2, y2, durationMs = 300) {
  adbShell(serial, `input swipe ${x1} ${y1} ${x2} ${y2} ${durationMs}`);
}

// ---- a tiny CDP client over one forwarded devtools socket -------------------

const ALL_TEXT_EXPR = [
  '(function() {',
  '  var parts = [document.body.innerText];',
  '  var frames = document.querySelectorAll("iframe");',
  '  for (var i = 0; i < frames.length; i++) {',
  '    try {',
  '      var d = frames[i].contentDocument;',
  '      if (d && d.body) parts.push(d.body.innerText);',
  '    } catch (e) {}',
  '  }',
  '  return parts.join("\\n");',
  '})()',
].join('\n');

// Reads scroll position/room from the runner's own scrollingElement, and the
// viewport size and device pixel ratio, the same way tests/look.mjs does --
// exact DOM numbers, not something inferred from pixels.
const SCROLL_EXPR = '(function(){var f=document.getElementById("runFrame");var d=f&&f.contentWindow;var e=d&&d.document.scrollingElement;return e?[Math.round(e.scrollTop),e.scrollHeight-e.clientHeight,window.innerWidth,window.innerHeight,window.devicePixelRatio]:null;})()';
const STATS_EXPR = '(function(){var f=document.getElementById("runFrame");return (f&&f.contentWindow&&f.contentWindow.__grstats)||null;})()';
const SCROLL_TOP_EXPR = '(function(){var f=document.getElementById("runFrame");var d=f&&f.contentWindow;if(d)d.scrollTo(0,0);return true;})()';
const SCROLL_BOTTOM_EXPR = '(function(){var f=document.getElementById("runFrame");var d=f&&f.contentWindow;if(d)d.scrollTo(0,1e6);return true;})()';

class Cdp {
  constructor(ws) { this.ws = ws; this.id = 1; this.pending = new Map(); this.onEvent = null; }
  static async connect(url) {
    const ws = new WebSocket(url);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    const cdp = new Cdp(ws);
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && cdp.pending.has(msg.id)) { cdp.pending.get(msg.id)(msg); cdp.pending.delete(msg.id); }
      else if (msg.method && cdp.onEvent) cdp.onEvent(msg.method, msg.params);
    };
    return cdp;
  }
  send(method, params = {}) {
    const id = this.id++;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve) => this.pending.set(id, resolve));
  }
  async evaluate(expression) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    return r.result && r.result.result ? r.result.result.value : undefined;
  }
  // The runner's diagnostics bar (where "realtime N.NNx" lives) is inside the
  // same-origin iframe the editor embeds it in, so the top document's own
  // innerText alone won't see it.
  async allText() { return this.evaluate(ALL_TEXT_EXPR); }
  close() { this.ws.close(); }
}

// ---- finding the on-screen content band, without assuming device geometry --
//
// TOP/BAR above are CSS px inside the WebView; what a real screencap shows
// also includes Android's own status bar on top, at a height this script
// doesn't assume. Instead of calculating pixel offsets from density, find the
// band empirically: scan rows for "mostly dark" (our bar, the runner's status
// bar, and Android's status bar are all dark) from the top and from the
// bottom, and treat whatever is left as the content area.
function rowDarkFraction(img, y) {
  let dark = 0, n = 0;
  for (let x = 0; x < img.width; x += 4) {
    const c = img.at(x, y), r = c >> 16, g = (c >> 8) & 255, b = c & 255;
    if (r < 70 && g < 70 && b < 90) dark++;
    n++;
  }
  return dark / n;
}
function findContentBand(img) {
  let top = 0; while (top < img.height - 1 && rowDarkFraction(img, top) > 0.5) top++;
  let bottom = img.height; while (bottom > top + 1 && rowDarkFraction(img, bottom - 1) > 0.5) bottom--;
  return { top, bottom };
}

// Finds the slider handle the same way tests/look.mjs does: its filled track
// is the only thing in this blue, with the handle at its right/leading end.
// Scanned as a fraction of the content band's height so it doesn't depend on
// device resolution or orientation.
function findSliderHandle(img, top, bottom) {
  const scanBottom = Math.min(bottom, top + Math.round((bottom - top) * 0.3));
  for (let y = top + 2; y < scanBottom; y++) {
    let x = 0, run = 0;
    for (let i = 0; i < img.width - 1; i++) {
      const c = img.at(i, y), r = c >> 16, g = (c >> 8) & 255, b = c & 255;
      if (b > 190 && g > 110 && g < 200 && r < 100) { run++; x = i; }
    }
    if (run >= 1) return [x + 2, y];
  }
  return null;
}

async function listTargets(devtoolsPort) {
  const res = await fetch(`http://127.0.0.1:${devtoolsPort}/json/list`);
  return res.json();
}

// Forwards a device's webview devtools socket for the app's *current*
// process (the socket name is keyed to the pid, so this must be redone after
// every relaunch), retrying until the process exists and the forward
// actually answers. Returns the pid, since callers that relaunch need it too.
async function forwardWebviewDevtools(serial, appId, port) {
  let pid = '';
  for (let i = 0; i < 20 && !pid; i++) {
    await sleep(500);
    pid = (adbShell(serial, `pidof ${appId}`) || '').trim().split(/\s+/)[0] || '';
  }
  if (!pid) throw new Error(`${appId} never appeared in pidof`);
  let forwarded = false;
  for (let i = 0; i < 20 && !forwarded; i++) {
    try {
      adb(serial, ['forward', `tcp:${port}`, `localabstract:webview_devtools_remote_${pid}`]);
      const probe = await fetch(`http://127.0.0.1:${port}/json/list`).catch(() => null);
      if (probe && probe.ok) forwarded = true;
    } catch {}
    if (!forwarded) await sleep(500);
  }
  if (!forwarded) throw new Error(`webview_devtools_remote_${pid} never came up`);
  return pid;
}

// DESIGN.md section 8.2: route B has no debug intent-extra backdoor anymore --
// it is only reachable through the real window.GnuRadioApp.openInChrome() JS
// bridge. So route B is driven exactly as a person would: start the app on
// its own start screen (no `example` extra), then call the bridge over the
// WebView's own devtools socket -- the same call start.html's "Open in
// Chrome" button makes. Needs android.permission.POST_NOTIFICATIONS
// pre-granted (main() does this once for the whole route-b run): otherwise
// the first call pops a system permission dialog that nothing here can
// dismiss, and the whole run would hang.
async function triggerRouteB(serial, appId, flowgraph, webviewPort) {
  adbShell(serial, `am start -n ${appId}/${ACTIVITY}`);
  await forwardWebviewDevtools(serial, appId, webviewPort);
  const path = `/?embed=1&run=1&zoom=fit#example=${encodeURIComponent(flowgraph)}`;
  let page = null;
  for (let i = 0; i < 20 && !page; i++) {
    const targets = await listTargets(webviewPort);
    page = targets.find(t => t.type === 'page' && t.url && t.url.includes('/app/start.html'));
    if (!page) await sleep(500);
  }
  if (!page) throw new Error('start.html did not appear in the WebView devtools list');
  const cdp = await Cdp.connect(page.webSocketDebuggerUrl);
  const ok = await cdp.evaluate(
    `(function(){if(!window.GnuRadioApp)return false;window.GnuRadioApp.openInChrome(${JSON.stringify(path)});return true;})()`);
  cdp.close();
  if (!ok) throw new Error('window.GnuRadioApp was not present on the start screen');
}

// Chrome restores every tab it had open when its *process* dies, and
// `am force-stop com.android.chrome` only kills the process, not its tabs --
// over a long run of repeated launches this piles up dozens of duplicate
// tabs for the same flowgraph. findPageFor's `.find()` can then lock onto an
// old, backgrounded (and so frozen/non-reporting) tab instead of the new one,
// which makes the five-open/close-rounds check on route B fail ("round
// 1 never reappeared"): not an app bug, Chrome's own tab restore. Close
// every page target before each relaunch so there's only ever the one we
// just opened.
async function closeAllPages(devtoolsPort, keepUrlSubstring) {
  try {
    const targets = await listTargets(devtoolsPort);
    for (const t of targets) {
      if (t.type === 'page' && !(keepUrlSubstring && t.url && t.url.includes(keepUrlSubstring))) {
        await fetch(`http://127.0.0.1:${devtoolsPort}/json/close/${t.id}`).catch(() => {});
      }
    }
  } catch {}
}

// Chrome's own tab restore keeps creating old tabs for a few seconds after
// its process starts (dozens of them within a few seconds),
// so a single cleanup pass isn't enough, and if more than one
// tab matches this flowgraph (an old restored one plus the fresh one this
// run just opened), prefer whichever is actually running: an old restored
// tab reopens in a stopped state and never reports "realtime".
async function findPageFor(devtoolsPort, flowgraph, attempts = 20) {
  const urlPart = encodeURIComponent(flowgraph).replace(/%2F/gi, '%2F');
  for (let i = 0; i < attempts; i++) {
    await closeAllPages(devtoolsPort, urlPart);
    const targets = await listTargets(devtoolsPort);
    const hits = targets.filter(t => t.type === 'page' && t.url && t.url.includes(urlPart));
    if (hits.length === 1) return hits[0];
    if (hits.length > 1) {
      for (const h of hits) {
        try {
          const cdp = await Cdp.connect(h.webSocketDebuggerUrl);
          const t = await cdp.allText();
          cdp.close();
          if (/realtime\s+[\d.]+\s*[x×]/i.test(t || '')) return h;
        } catch {}
      }
      return hits[0]; // none actively running yet; give the caller's own retry loop a chance
    }
    await sleep(500);
  }
  return null;
}

// ---- one check ---------------------------------------------------------------

async function checkOneFlowgraph({ serial, route, flowgraph, timeoutMs, devtoolsPort, startedAt, expectHost, runEndurance, appId }) {
  const result = { route, flowgraph, pass: false, notes: [] };
  const started = startedAt;

  const page = await findPageFor(devtoolsPort, flowgraph, Math.ceil(timeoutMs / 500));
  const startedWithinLimit = !!page && (Date.now() - started) <= timeoutMs;
  result.notes.push(`started_within_${timeoutMs}ms=${startedWithinLimit ? 1 : 0}`);
  if (!page) { result.notes.push('FAIL: flowgraph page never appeared in DevTools'); return result; }

  const cdp = await Cdp.connect(page.webSocketDebuggerUrl);
  const consoleErrors = [];
  const otherHosts = new Set();
  let soundGaps = 0; // the runner reports its running total in the console
  cdp.onEvent = (method, params) => {
    if (method === 'Runtime.consoleAPICalled') {
      const text = params.args.map(x => x.value ?? '').join(' '), gaps = /underrun/i.test(text) && /(\d+)/.exec(text);
      if (gaps) soundGaps = Math.max(soundGaps, +gaps[1]);
    }
    if (method === 'Log.entryAdded' && params.entry.level === 'error') consoleErrors.push(params.entry.text);
    if (method === 'Runtime.exceptionThrown') consoleErrors.push(params.exceptionDetails.text);
    if (method === 'Network.requestWillBeSent') {
      try {
        const host = new URL(params.request.url).host;
        if (host && !host.startsWith(expectHost) && !params.request.url.startsWith('data:')) otherHosts.add(host);
      } catch {}
    }
  };
  await cdp.send('Log.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  await cdp.send('Network.enable');

  mkdirSync(SHOTS_DIR, { recursive: true });
  const base = `${route}-${flowgraph.replace(/\//g, '_')}`;

  // Wait for the flowgraph to actually start running (the HUD only appears a
  // little after the page does), then read realtime: 5s to start, then a 15s
  // window alone (no other adb/CDP traffic) before the final reading, to keep
  // the full 11x2 run short.
  await sleep(5000);
  let m = null;
  for (let i = 0; i < 6 && !m; i++) {
    const t = await cdp.allText();
    m = /realtime\s+([\d.]+)\s*[x×]/i.exec(t || '');
    if (!m) await sleep(1000);
  }
  // Speed over the whole 15 s, from the block counters: the figure in the
  // status bar is one moment, and a flowgraph that loads a recording in pieces
  // jumps between 0 and 1.4. The block marked ref is the speakers, if there are any.
  const stats = async () => { const raw = await cdp.evaluate(STATS_EXPR).catch(() => null); return raw ? JSON.parse(raw) : null; };
  const from = await stats();
  const gapsBefore = soundGaps;
  await sleep(15000); // alone: nothing else touches the device during this window
  const to = await stats();
  let realtime = null;
  if (from && to) {
    const pick = st => st.blocks.find(b => b.ref) ?? st.blocks[0];
    const x = pick(from), y = pick(to), rate = to.ref_item_rate;
    realtime = (y.items - x.items) / (to.uptime_s - from.uptime_s) / rate;
    result.notes.push(`realtime=${realtime.toFixed(2)} (${y.name})`);
    if (flowgraph.startsWith('audio/')) result.notes.push(`sound_gaps_in_15s=${soundGaps - gapsBefore}`);
  } else result.notes.push('realtime=unknown');
  const realtimeOk = realtime !== null && realtime >= 0.9;

  // Visibility: two real screenshots 1.5s apart. "Drawn" (visible.mjs) is the
  // share of pixels in the content band that aren't the single most common
  // colour -- a blank/collapsed plot area is ~0%, real plot content is large.
  const shot1 = realScreenshot(serial);
  await sleep(1500);
  const shot2 = realScreenshot(serial);
  writeFileSync(join(SHOTS_DIR, `${base}-t0.png`), shot1);
  writeFileSync(join(SHOTS_DIR, `${base}-t1.png`), shot2);
  const img1 = decode(shot1), img2 = decode(shot2);
  const { top, bottom } = findContentBand(img1);
  const seen = drawn(img1, 0, top, img1.width, bottom);
  const moves = changed(img1, img2, 0, top, img1.width, bottom);
  result.notes.push(`drawn=${(seen * 100).toFixed(0)}%`, `moving=${(moves * 100).toFixed(1)}%`);
  const plotsVisible = seen >= 0.1;
  const plotsChanged = moves >= 0.001;
  if (!plotsVisible) result.notes.push('FAIL: plots are not visible');
  if (!plotsChanged) result.notes.push('FAIL: plots do not move');

  // Touch: a sideways drag on a slider changes its value, judged on the
  // digit-display box to the slider's right, same spot tests/look.mjs reads.
  let sliderOk = null;
  const handle = findSliderHandle(img2, top, bottom);
  if (handle) {
    const [hx, hy] = handle;
    const dims = await cdp.evaluate('[window.innerWidth, window.devicePixelRatio]').catch(() => null);
    const dpr = (dims && dims[1]) || (img1.width / ((dims && dims[0]) || img1.width));
    const before = realScreenshot(serial);
    swipe(serial, hx, hy, Math.min(hx + Math.round(45 * dpr), img1.width - 2), hy, 300);
    await sleep(900);
    const after = realScreenshot(serial);
    const imgA = decode(before), imgB = decode(after);
    // The digit box (DESIGN.md's web/ UI: a number input with its own
    // up/down spinner) runs right up to the edge, with the spinner itself
    // occupying the last 20 px. Read the strip up to the spinner's left: with
    // a tiny step (0.000001 in the multipath one) only the digit right next
    // to the spinner changes.
    const nx0 = Math.max(0, img1.width - Math.round(159 * dpr)), nx1 = Math.max(nx0 + 1, img1.width - Math.round(24 * dpr));
    const ny0 = Math.max(top, hy - Math.round(12 * dpr)), ny1 = Math.min(bottom, hy + Math.round(12 * dpr));
    const by = changed(imgA, imgB, nx0, ny0, nx1, ny1);
    sliderOk = by >= 0.01;
    result.notes.push(`slider_changed=${(by * 100).toFixed(0)}%`);
    if (!sliderOk) result.notes.push('FAIL: sideways drag did not move the slider');
  } else {
    result.notes.push('slider not found (flowgraph may not have one in view)');
  }

  // Touch: an upward swipe scrolls the page, when there's scroll room at all.
  // Read scrollTop/scrollHeight/clientHeight from the DOM directly (exact,
  // like tests/look.mjs), and also judge the actual screen with real
  // screenshots, since a scroll that updates the DOM without the display
  // actually following would be exactly the bug these checks exist for.
  let scrollOk = null, room = null, wanted = null;
  const before3 = await cdp.evaluate(SCROLL_EXPR).catch(() => null);
  if (before3) {
    const [, roomPx, innerW, innerH] = before3;
    room = roomPx;
    wanted = Math.max(0, (GUI_HEIGHTS[flowgraph] ?? 0) + BAR - (innerH - TOP));
    result.notes.push(`scroll_room=${room} wanted=${wanted}`);
    if (Math.abs(room - wanted) > 20) result.notes.push(`note: scroll room off from gui-heights.json (within tolerance for a real device, not the fixed 360x740 desktop viewport)`);
    if (room > 40) {
      const beforeShot = realScreenshot(serial);
      swipe(serial, Math.round(img1.width / 2), Math.round(bottom - (bottom - top) * 0.1), Math.round(img1.width / 2), top + 10, 300);
      await sleep(900);
      const afterDom = await cdp.evaluate(SCROLL_EXPR).catch(() => null);
      const afterShot = realScreenshot(serial);
      const domScrolled = afterDom && afterDom[0] > 0;
      const pixelsScrolled = changed(decode(beforeShot), decode(afterShot), 0, top, img1.width, bottom) >= 0.02;
      scrollOk = domScrolled && pixelsScrolled;
      result.notes.push(`scroll_dom_after=${afterDom ? afterDom[0] : 'unknown'} scroll_pixels_changed=${pixelsScrolled ? 1 : 0}`);
      if (!scrollOk) result.notes.push('FAIL: upward swipe on a plot did not scroll');
      await cdp.evaluate(SCROLL_TOP_EXPR).catch(() => {});
      await sleep(400);
    }
  } else {
    result.notes.push('scroll metrics unavailable (runner iframe not reachable from top document)');
  }

  result.notes.push(`console_errors=${consoleErrors.length}`);
  if (consoleErrors.length) result.notes.push(...consoleErrors.slice(0, 5).map(e => `  console error: ${e}`));
  result.notes.push(`other_hosts=${otherHosts.size}`);
  if (otherHosts.size) result.notes.push(`  unexpected hosts: ${[...otherHosts].join(', ')}`);

  let stillRunning = true, enduranceOk = true, openCloseOk = true;
  if (runEndurance) {
    // 60s endurance, same page.
    await sleep(60000);
    const t3 = await cdp.allText();
    const m3 = /realtime\s+([\d.]+)\s*[x×]/i.exec(t3 || '');
    stillRunning = m3 !== null;
    result.notes.push(`still_running_after_60s=${stillRunning ? 1 : 0} realtime_60s=${m3 ? m3[1] : 'unknown'}`);
    cdp.close();

    // Five open/close rounds: relaunch the same flowgraph five times in a
    // row and confirm it comes back up clean each time. Route A's devtools
    // socket name is keyed to the app's pid, which changes on every relaunch,
    // so the port forward from main() goes stale here and must be redone;
    // route B's Chrome tab also needs a generous timeout since this app has
    // to start ServeService and hand off to Chrome all over again each round.
    for (let i = 0; i < 5 && openCloseOk; i++) {
      adbShell(serial, 'am force-stop com.android.chrome');
      adbShell(serial, `am force-stop ${appId}`);
      await sleep(700);

      let roundPort = devtoolsPort;
      if (route === 'a') {
        adbShell(serial, `am start -n ${appId}/${ACTIVITY} --es example ${flowgraph}`);
        try {
          await forwardWebviewDevtools(serial, appId, roundPort);
        } catch (e) {
          openCloseOk = false; result.notes.push(`FAIL: round ${i + 1} of 5: ${e.message}`); break;
        }
      } else {
        try {
          await triggerRouteB(serial, appId, flowgraph, roundPort + 1000); // a webview port distinct from the Chrome one being reused below
        } catch (e) {
          openCloseOk = false; result.notes.push(`FAIL: round ${i + 1} of 5: ${e.message}`); break;
        }
        // Chrome restores every tab from its last session as soon as its
        // process starts, well before this round's new tab opens -- close
        // whatever's already there so findPageFor can't lock onto a stale one.
        for (let j = 0; j < 20; j++) {
          const probe = await fetch(`http://127.0.0.1:${roundPort}/json/list`).catch(() => null);
          if (probe && probe.ok) break;
          await sleep(500);
        }
        await closeAllPages(roundPort, encodeURIComponent(flowgraph).replace(/%2F/gi, '%2F'));
      }

      const page2 = await findPageFor(roundPort, flowgraph, 40).catch(() => null);
      if (!page2) { openCloseOk = false; result.notes.push(`FAIL: round ${i + 1} of 5 never reappeared in DevTools`); break; }
      const cdp2 = await Cdp.connect(page2.webSocketDebuggerUrl);
      let mm = null;
      for (let j = 0; j < 10 && !mm; j++) { const t = await cdp2.allText(); mm = /realtime\s+([\d.]+)\s*[x×]/i.exec(t || ''); if (!mm) await sleep(1000); }
      if (!mm) { openCloseOk = false; result.notes.push(`FAIL: round ${i + 1} of 5 did not start running`); }
      cdp2.close();
    }
    result.notes.push(`open_close_5_rounds=${openCloseOk ? 1 : 0}`);
  } else {
    cdp.close();
  }

  result.pass = startedWithinLimit && plotsVisible && plotsChanged && realtimeOk && stillRunning
    && consoleErrors.length === 0 && otherHosts.size === 0 && sliderOk !== false && scrollOk !== false && openCloseOk;
  return result;
}

// ---- extra checks (file save/reopen, Back, malformed extra, crash) --------

function uiDump(serial) {
  adbShell(serial, 'uiautomator dump /sdcard/grw_dump.xml');
  return adbShell(serial, 'cat /sdcard/grw_dump.xml') || '';
}

// uiautomator's attribute order within a <node> is consistent (text comes
// well before bounds) but this doesn't assume it -- it reads both out of
// whichever single <node .../> tag matched, independent of attribute order.
function findNodeBounds(xml, textPattern) {
  const nodeRe = /<node\b[^>]*\/>/g;
  let m;
  while ((m = nodeRe.exec(xml))) {
    const tag = m[0];
    const textM = /text="([^"]*)"/.exec(tag);
    const boundsM = /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(tag);
    if (textM && boundsM && textPattern.test(textM[1])) {
      const [, x1, y1, x2, y2] = boundsM;
      return [Math.round((+x1 + +x2) / 2), Math.round((+y1 + +y2) / 2)];
    }
  }
  return null;
}

async function tapByText(serial, textPattern, attempts = 10) {
  for (let i = 0; i < attempts; i++) {
    const pos = findNodeBounds(uiDump(serial), textPattern);
    if (pos) { adbShell(serial, `input tap ${pos[0]} ${pos[1]}`); return true; }
    await sleep(500);
  }
  return false;
}

async function waitForPid(serial, appId, attempts = 20) {
  let pid = '';
  for (let i = 0; i < attempts && !pid; i++) {
    await sleep(500);
    pid = (adbShell(serial, `pidof ${appId}`) || '').trim().split(/\s+/)[0] || '';
  }
  return pid;
}

async function findStartPage(port, attempts = 20) {
  let page = null;
  for (let i = 0; i < attempts && !page; i++) {
    const targets = await listTargets(port).catch(() => []);
    page = targets.find(t => t.type === 'page' && t.url && t.url.includes('/app/start.html'));
    if (!page) await sleep(500);
  }
  return page;
}

// DESIGN.md 8.2: GnuRadioApp.saveFile(name, mime, base64) -> ACTION_CREATE_DOCUMENT.
// Drives the system "Save a copy" picker with uiautomator (it's a system UI,
// not a page in the WebView, so CDP can't see or click it), then reads the
// saved file back off the device to check its content round-tripped.
async function checkFileSaveReopen(serial, appId) {
  const notes = [];
  adbShell(serial, `am force-stop ${appId}`);
  await sleep(500);
  adbShell(serial, `am start -n ${appId}/${ACTIVITY}`);
  const port = 9335;
  await forwardWebviewDevtools(serial, appId, port);
  const page = await findStartPage(port);
  if (!page) { notes.push('FAIL: file save/reopen: start.html never appeared in DevTools'); return { pass: false, notes }; }

  const content = `gnuradio offline test ${Date.now()}`;
  const name = `grw-test-${Date.now()}.txt`;
  const b64 = Buffer.from(content, 'utf8').toString('base64');
  const cdp = await Cdp.connect(page.webSocketDebuggerUrl);
  const triggered = await cdp.evaluate(
    `(function(){if(!window.GnuRadioApp||!window.GnuRadioApp.saveFile)return false;` +
    `window.GnuRadioApp.saveFile(${JSON.stringify(name)},'text/plain',${JSON.stringify(b64)});return true;})()`);
  cdp.close();
  if (!triggered) { notes.push('FAIL: file save/reopen: window.GnuRadioApp.saveFile is not present'); return { pass: false, notes }; }

  await sleep(1500);
  const tappedSave = await tapByText(serial, /^save$/i, 16);
  if (!tappedSave) { notes.push('FAIL: file save/reopen: no "Save" control found in the system picker'); return { pass: false, notes }; }
  await sleep(1500);

  const found = (adbShell(serial, `find /sdcard/Download /storage/emulated/0/Download -iname '${name}' 2>/dev/null`) || '')
    .trim().split('\n').filter(Boolean)[0];
  if (!found) { notes.push(`FAIL: file save/reopen: ${name} not found under Download after saving`); return { pass: false, notes }; }
  const readBack = (adbShell(serial, `cat '${found}'`) || '').trim();
  const ok = readBack === content;
  notes.push(`file_save_reopen=${ok ? 1 : 0} (${found})`);
  if (!ok) notes.push(`FAIL: file save/reopen: content mismatch (wrote "${content}", read back "${readBack}")`);
  adbShell(serial, `rm -f '${found}'`);
  return { pass: ok, notes };
}

// DESIGN.md 8.2/8.5: a flowgraph opened directly (an `example` intent extra,
// no start-screen history) has nowhere for the WebView to go Back to, so
// Back must end the activity rather than leave a blank WebView on screen.
async function checkBackEndsActivity(serial, appId) {
  const notes = [];
  adbShell(serial, `am force-stop ${appId}`);
  await sleep(500);
  adbShell(serial, `am start -n ${appId}/${ACTIVITY} --es example analog/noise_awgn_psd`);
  const pid = await waitForPid(serial, appId);
  if (!pid) { notes.push('FAIL: back ends activity: app never started'); return { pass: false, notes }; }
  await sleep(4000); // let the flowgraph actually load before testing Back
  adbShell(serial, 'input keyevent KEYCODE_BACK');
  await sleep(1500);
  // The field name differs by API level (older: mResumedActivity, newer:
  // topResumedActivity) -- match either, and don't let a clean "no match"
  // (grep exit 1, meaning nothing at all is resumed) throw as if it failed.
  const top = adbShell(serial, 'dumpsys activity activities | grep -iE "mResumedActivity|topResumedActivity" || true') || '';
  // Only this test's own package counts: both apps share the literal class
  // name "RadioActivity", so a lingering, unrelated instance of the *other*
  // one resuming (e.g. whatever task was underneath in Recents) must not
  // read as "did not end" -- only this run's own appId resuming would mean that.
  const stillTop = top.includes(`${appId}/`);
  notes.push(`back_ends_activity=${stillTop ? 0 : 1}`);
  if (stillTop) notes.push(`FAIL: Back did not end the directly-opened activity (top: ${top.trim()})`);
  return { pass: !stillTop, notes };
}

// DESIGN.md 8.2: RadioActivity validates the `example` extra against
// EXAMPLE_NAME before trusting it: a malformed value must be ignored (fall
// back to the start screen), not crash or load something unintended.
async function checkMalformedExtraRefused(serial, appId) {
  const notes = [];
  adbShell(serial, `am force-stop ${appId}`);
  await sleep(500);
  adbShell(serial, `am start -n ${appId}/${ACTIVITY} --es example "bad name!"`);
  const pid = await waitForPid(serial, appId);
  if (!pid) { notes.push('FAIL: malformed extra: app crashed or never started'); return { pass: false, notes }; }
  const port = 9336;
  try { await forwardWebviewDevtools(serial, appId, port); } catch (e) {
    notes.push(`FAIL: malformed extra: ${e.message}`); return { pass: false, notes };
  }
  const page = await findStartPage(port, 16);
  notes.push(`malformed_extra_refused=${page ? 1 : 0}`);
  if (!page) notes.push('FAIL: a malformed example extra did not fall back to the start screen');
  return { pass: !!page, notes };
}

// DESIGN.md section 6: RadioActivity.onRenderProcessGone recovers from a
// lost render process (recreate(), up to 3 times in 10s) instead of leaving
// a dead WebView on screen. chrome://crash kills only the renderer, not the
// app's own process, so the same webview_devtools_remote_<pid> forward still
// answers once a fresh page target reappears.
async function checkCrashRecovery(serial, appId) {
  const notes = [];
  adbShell(serial, `am force-stop ${appId}`);
  await sleep(500);
  adbShell(serial, `am start -n ${appId}/${ACTIVITY} --es example analog/noise_awgn_psd`);
  const port = 9337;
  try { await forwardWebviewDevtools(serial, appId, port); } catch (e) {
    notes.push(`FAIL: crash recovery: ${e.message}`); return { pass: false, notes };
  }
  await sleep(4000);
  const targets = await listTargets(port).catch(() => []);
  const page = targets.find(t => t.type === 'page' && t.url && t.url.includes('example='));
  if (!page) { notes.push('FAIL: crash recovery: the flowgraph page never appeared before the crash'); return { pass: false, notes }; }
  const cdp = await Cdp.connect(page.webSocketDebuggerUrl);
  await cdp.send('Page.navigate', { url: 'chrome://crash' }).catch(() => {});
  cdp.close();

  let recovered = false;
  for (let i = 0; i < 20 && !recovered; i++) {
    await sleep(1000);
    const stillPid = (adbShell(serial, `pidof ${appId}`) || '').trim();
    if (!stillPid) break; // the whole app died too -- not recovery
    const t2 = await listTargets(port).catch(() => []);
    if (t2.some(x => x.type === 'page')) recovered = true;
  }
  notes.push(`crash_recovery=${recovered ? 1 : 0}`);
  if (!recovered) notes.push('FAIL: the app did not recover from a lost render process');
  return { pass: recovered, notes };
}

async function runExtraChecks(serial, appId) {
  console.log(`--- extra checks (${appId}): file save/reopen, Back ends a direct flowgraph, malformed extra refused, crash recovery ---`);
  const checks = [
    ['file_save_reopen', checkFileSaveReopen],
    ['back_ends_activity', checkBackEndsActivity],
    ['malformed_extra_refused', checkMalformedExtraRefused],
    ['crash_recovery', checkCrashRecovery],
  ];
  const notes = [];
  let pass = true;
  for (const [label, fn] of checks) {
    try {
      const r = await fn(serial, appId);
      notes.push(...r.notes);
      pass = pass && r.pass;
    } catch (e) {
      notes.push(`EXCEPTION in ${label}: ${e.message}`);
      pass = false;
    }
  }
  console.log(`${pass ? 'PASS' : 'FAIL'} extra checks: ${notes.join(' | ')}`);
  return { route: 'extra', flowgraph: '(n/a)', pass, notes };
}

// ---- main ---------------------------------------------------------------------

async function main() {
  const a = parseArgs(process.argv.slice(2));
  const routes = a.route === 'both' ? ['a', 'b'] : [a.route];

  if (!a.phone) {
    console.log('=== airplane mode on (emulator only; never with --phone) ===');
    // Not `settings put global airplane_mode_on 1`: that sets the switch but
    // leaves mobile data running. Prove that the network is gone, too.
    adbShell(a.serial, 'cmd connectivity airplane-mode enable');
    await sleep(3000);
    if (!/unreachable|100% packet loss/i.test(adbShell(a.serial, 'ping -c1 -W3 1.1.1.1 2>&1 || true')))
      throw new Error('the network is still reachable, so this would not be an offline test');
    console.log('network unreachable: ok');
  }

  // Fresh install note: this script assumes tools/build-apk.sh's output is
  // already installed (`adb install -r`) before it runs.
  if (routes.includes('b')) {
    // DESIGN.md section 8.2: "notification permission ... asked only when
    // Chrome is opened" -- pre-grant it so that first ask, mid-automation,
    // isn't a system dialog this script has no way to tap through.
    adbShell(a.serial, `pm grant ${a.appId} android.permission.POST_NOTIFICATIONS`);
  }

  const results = [];
  for (const route of routes) {
    const expectHost = route === 'a' ? 'appassets.androidplatform.net' : '127.0.0.1';
    for (const flowgraph of a.flowgraphs) {
      const runEndurance = !a.skipEndurance && ENDURANCE_FLOWGRAPHS.includes(flowgraph);
      console.log(`--- route ${route} : ${flowgraph}${runEndurance ? ' (+ endurance, 5x open/close)' : ''} ---`);
      adbShell(a.serial, 'am force-stop com.android.chrome');
      adbShell(a.serial, `am force-stop ${a.appId}`);
      await sleep(500);
      adb(a.serial, ['logcat', '-c']);

      let startedAt;
      let devtoolsPort;
      try {
        if (route === 'a') {
          startedAt = Date.now();
          adbShell(a.serial, `am start -n ${a.appId}/${ACTIVITY} --es example ${flowgraph}`);
          devtoolsPort = 9333;
          await forwardWebviewDevtools(a.serial, a.appId, devtoolsPort);
        } else {
          devtoolsPort = 9222;
          // Cold-starting the app to its own start screen is test-harness
          // overhead a real tap on "Open in Chrome" never pays (the app is
          // already open) -- the clock for "started within Nms" starts only
          // once the bridge call that a real tap makes actually runs.
          await triggerRouteB(a.serial, a.appId, flowgraph, 9334);
          startedAt = Date.now();
          let forwarded = false;
          for (let i = 0; i < 20 && !forwarded; i++) {
            try {
              adb(a.serial, ['forward', `tcp:${devtoolsPort}`, 'localabstract:chrome_devtools_remote']);
              const probe = await fetch(`http://127.0.0.1:${devtoolsPort}/json/list`).catch(() => null);
              if (probe && probe.ok) forwarded = true;
            } catch {}
            if (!forwarded) await sleep(500);
          }
          if (!forwarded) throw new Error('chrome_devtools_remote never came up');
          // Close whatever tabs Chrome just restored from its last session
          // before looking for this run's new one (see closeAllPages).
          await closeAllPages(devtoolsPort, encodeURIComponent(flowgraph).replace(/%2F/gi, '%2F'));
        }
        const r = await checkOneFlowgraph({ serial: a.serial, route, flowgraph, timeoutMs: a.timeoutMs, devtoolsPort, startedAt, expectHost, runEndurance, appId: a.appId });
        results.push(r);
        console.log(`${r.pass ? 'PASS' : 'FAIL'} ${route} ${flowgraph}: ${r.notes.join(' | ')}`);
      } catch (e) {
        results.push({ route, flowgraph, pass: false, notes: [`EXCEPTION: ${e.message}`] });
        console.log(`FAIL ${route} ${flowgraph}: EXCEPTION ${e.message}`);
      }
    }
  }

  if (!a.skipExtra) {
    try {
      results.push(await runExtraChecks(a.serial, a.appId));
    } catch (e) {
      results.push({ route: 'extra', flowgraph: '(n/a)', pass: false, notes: [`EXCEPTION: ${e.message}`] });
      console.log(`FAIL extra checks: EXCEPTION ${e.message}`);
    }
  }

  if (!a.phone) {
    adbShell(a.serial, 'cmd connectivity airplane-mode disable');
  }

  const passed = results.filter(r => r.pass).length;
  console.log(`\n=== ${passed}/${results.length} passed ===`);
  process.exit(passed === results.length ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(2); });

#!/usr/bin/env node
// For the full variant's start page (DESIGN.md section 4): opens every
// example in desktop Chrome at phone size, network limited to our own
// server, and sorts each into "runs" / "needs-usb" / "needs-other" /
// "broken". Screenshots go to tests/screenshots/examples/ for a human to
// read afterwards (a grey window that "runs" isn't good -- see README).
//
// Run in parts so no single command takes long:
//   node tests/examples.mjs --part 1/4 --out tests/examples-part1.json
//   node tests/examples.mjs --part 2/4 --out tests/examples-part2.json
//   node tests/examples.mjs --only 'gr-rds|ofdm/'       just these
//   ...
// Then merge the --out files by hand (or with a one-liner) into one list.
//
//   SITE_NAME=site-ex node tests/examples.mjs --part 1/1 --out all.json
import { createServer } from 'node:http';
import { createReadStream, readFileSync } from 'node:fs';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { extname, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { decode, changed } from './visible.mjs';
import { textKind } from '../tools/patches/index.mjs';

const TESTS_DIR = dirname(fileURLToPath(import.meta.url));
const ROOT = dirname(TESTS_DIR);
const SITE = join(ROOT, process.env.SITE_NAME ?? 'site-full');
const SHOTS = join(TESTS_DIR, 'screenshots', 'examples');
const PORT = +(process.env.EXAMPLES_PORT ?? 8241);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const CHROME_PATH = process.env.CHROME ?? '/usr/bin/google-chrome';
const WIDTH = 360, HEIGHT = 760;

function parseArgs(argv) {
  let part = 1, parts = 1, out = null, concurrency = 3, only = /./;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--part') { [part, parts] = argv[++i].split('/').map(Number); }
    else if (argv[i] === '--out') out = argv[++i];
    else if (argv[i] === '--only') only = new RegExp(argv[++i]);
    else if (argv[i] === '--concurrency') concurrency = Number(argv[++i]);
  }
  if (!(part >= 1 && parts >= 1 && part <= parts)) throw new Error(`bad --part ${part}/${parts}`);
  return { part, parts, out: out ?? join(TESTS_DIR, `examples-part${part}-of-${parts}.json`), concurrency, only };
}
const { part: PART, parts: PARTS, out: OUT, concurrency: CONCURRENCY, only: ONLY } = parseArgs(process.argv.slice(2));

// ---- static hints: USB/mic blocks this computer cannot exercise -----------
// Found by grepping every full-variant .grc for its block ids.
// Used only to name *why* in the needs-usb/needs-other section --
// the pass/fail decision itself always comes from actually running the page.
const USB_BLOCKS = {
  wasm_rtlsdr_source: 'RTL-SDR', wasm_hackrf_source: 'HackRF',
  wasm_plutosdr_source: 'PlutoSDR', wasm_usrp_b2xx_source: 'USRP',
  wasm_uhd_usrp_source: 'USRP', wasm_bb60_source: 'SignalHound',
};
// audio_source reads the system microphone (audio_sink only writes to
// speakers, so it is not included here -- audio_tone.grc etc. use audio_sink
// alone and need no permission at all).
const MIC_BLOCKS = new Set(['wasm_mic_source', 'wasm_audio_mic_source', 'audio_source']);

function usbReasonFor(grcText) {
  const found = new Set();
  for (const [id, name] of Object.entries(USB_BLOCKS)) if (grcText.includes(`id: ${id}`)) found.add(name);
  return [...found];
}
function isMicExample(grcText) {
  for (const id of MIC_BLOCKS) if (grcText.includes(`id: ${id}`)) return true;
  return grcText.toLowerCase().includes('microphone');
}

// ---- 1. small server (same headers/range handling as site.mjs) ------------
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css',
  '.json': 'application/json', '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.webp': 'image/webp', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.ttf': 'font/ttf', '.woff': 'font/woff', '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8', '.sigmf-data': 'application/octet-stream',
  '.sigmf-meta': 'application/json', '.map': 'application/json',
};
function contentTypeFor(path) {
  for (const suffix of ['.sigmf-data', '.sigmf-meta']) if (path.endsWith(suffix)) return MIME[suffix];
  return MIME[extname(path)] || 'application/octet-stream';
}
function setHeaders(res) {
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Document-Isolation-Policy', 'isolate-and-require-corp');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-cache');
}
function startServer() {
  const server = createServer(async (req, res) => {
    setHeaders(res);
    let path;
    try { path = decodeURIComponent(new URL(req.url, ORIGIN).pathname); } catch { res.writeHead(400).end(); return; }
    if (path.includes('\0') || path.includes('\\') || path.split('/').includes('..')) { res.writeHead(400).end(); return; }
    if (path === '/example_flowgraphs') path = '/example_flowgraphs/index.json';
    if (path === '/' || path.endsWith('/')) path += 'index.html';
    const filePath = join(SITE, path);
    const { stat } = await import('node:fs/promises');
    let st;
    try { st = await stat(filePath); } catch { res.writeHead(404).end('not found'); return; }
    if (st.isDirectory()) { res.writeHead(404).end('not found'); return; }
    res.setHeader('Content-Type', contentTypeFor(filePath));
    res.setHeader('Accept-Ranges', 'bytes');
    const range = req.headers.range;
    if (range) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (!m || (!m[1] && !m[2])) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }).end(); return; }
      let start, end;
      if (m[1] === '') { start = st.size - Number(m[2]); end = st.size - 1; }
      else if (m[2] === '') { start = Number(m[1]); end = st.size - 1; }
      else { start = Number(m[1]); end = Number(m[2]); }
      if (start >= st.size || start > end) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }).end(); return; }
      end = Math.min(end, st.size - 1);
      res.writeHead(206, { 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Content-Length': end - start + 1 });
      if (req.method === 'HEAD') { res.end(); return; }
      createReadStream(filePath, { start, end }).pipe(res);
      return;
    }
    res.setHeader('Content-Length', st.size);
    if (req.method === 'HEAD') { res.writeHead(200); res.end(); return; }
    res.writeHead(200);
    createReadStream(filePath).pipe(res);
  });
  return new Promise((resolve, reject) => { server.once('error', reject); server.listen(PORT, '127.0.0.1', () => resolve(server)); });
}

// ---- 2. one example, 8-10s --------------------------------------------------
const SETTLE_MS = 2_000, RUN_MS = 7_000; // ~9s total page time, inside the 8-10s asked for

// A phone ends a page that takes too much memory. 2 GB still ran on the
// emulator (4 GB in all), 2.5 GB did not. Growing means it never stops: a
// flowgraph that records to a file, for one.
const MOST_MB = 2_300, MOST_GROWTH_MB = 250;

/** What the start page says about an example. */
const describe = name => JSON.parse(readFileSync(join(ROOT, 'web/examples-curated.json'), 'utf8')).find(e => e.name === name)?.description ?? '';

/** MB of the browser's biggest page process; each example has a browser of its own, so that is the example. */
async function pageMemory(browser) {
  const cdp = await browser.newBrowserCDPSession(), { processInfo } = await cdp.send('SystemInfo.getProcessInfo'); await cdp.detach();
  return Math.max(...processInfo.filter(p => p.type === 'renderer').map(p => {
    try { return Math.round(+/VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${p.id}/status`, 'utf8'))[1] / 1024); } catch { return 0; } }));
}

async function runOne(browser, flowgraph, grcText) {
  const context = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT }, hasTouch: true, isMobile: true });
  // Many of the 125 (any recording/file source with no Throttle block) trip
  // "Run without a rate limit?" (upstream's askToRunUnpacedFlowgraph(),
  // run-pacing.ts) -- a modal a real person taps through once. #embedRun's
  // own auto-run (run=1) does not click through it, so an unattended run has
  // to pre-answer the same question a human would, the same way: the app's
  // own start page does this too (see web/start.html) so a first tap on any
  // example is not silently stuck behind this dialog.
  await context.addInitScript(() => {
    try { localStorage.setItem('gnuradio-world.unpaced-run-warning-dismissed', 'yes'); } catch {}
  });
  const page = await context.newPage();
  const otherHostRequests = [], consoleErrors = [], pageErrors = [];
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === '127.0.0.1' && String(url.port) === String(PORT)) return route.continue();
    otherHostRequests.push(url.hostname);
    route.abort();
  });
  page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 200)); });
  page.on('pageerror', e => pageErrors.push(String(e.message ?? e).slice(0, 200)));

  const result = { flowgraph, started: false, state: 'broken', reason: '', otherHostRequests: [],
    consoleErrors: 0, pageErrors: 0, screenshot: null };

  try {
    await page.goto(`${ORIGIN}/?embed=1&run=1&zoom=fit#example=${flowgraph}`, { waitUntil: 'load', timeout: 20_000 });
    try {
      await page.waitForFunction(
        () => document.querySelector('#embedRun, #embedPlayBlock')?.classList.contains('running'),
        { timeout: 15_000 });
      result.started = true;
    } catch { result.started = false; }

    if (result.started) {
      await page.waitForTimeout(SETTLE_MS);
      const before = await page.screenshot(), memoryBefore = await pageMemory(browser);
      await page.waitForTimeout(RUN_MS);
      const after = await page.screenshot();
      result.mb = await pageMemory(browser); result.grew = result.mb - memoryBefore;
      if (result.grew > MOST_GROWTH_MB) { // still filling its buffers, or never stopping?
        await page.waitForTimeout(12_000); const then = result.mb;
        result.mb = await pageMemory(browser); result.grew = result.mb - then;
      }
      // The editor's own log: what was loaded, what went wrong, and what the flowgraph printed.
      const log = (await page.evaluate(() => document.getElementById('log').textContent)).split('\n');
      const started = log.findLastIndex(l => l.startsWith('workers: '));
      result.rightOne = started < 0 || log.some(l => l.startsWith('loaded example ')); // a long output pushes the first lines out
      if (log.some(l => l.startsWith('could not load example'))) result.rightOne = false;
      result.failed = log.find(l => l.startsWith('run failed')) ?? '';
      result.printed = log.slice(started + 1).filter(l => l.trim() && !l.startsWith('\u25a0')).length;

      // Everything but sliders, buttons and the like needs room, or nothing of it is left to see.
      result.low = await page.evaluate(() => (document.getElementById('runFrame').contentWindow.__grGuiLayout?.widgets ?? [])
        .filter(w => w.visible && w.rect.height < 150 && !/range|label|button|check|chooser|entry|switch|edit|led|number|rate_sink|recording|sigmf|dial|text_sink/.test(w.id))
        .map(w => `${w.id} is only ${Math.round(w.rect.height)} px high`).join(', '));

      const beforeImg = decode(before), afterImg = decode(after);
      const pixelsChanged = changed(beforeImg, afterImg, 0, 60, WIDTH, HEIGHT - 60 - 29);
      const anyDrawn = (await import('./visible.mjs')).drawn(afterImg, 0, 60, WIDTH, HEIGHT - 60 - 29);

      result.screenshotBuffer = after;
      result.pixelsChanged = pixelsChanged;
      result.drawnFraction = anyDrawn;
      result.visible = anyDrawn >= 0.02; // some examples are console/text-only -- see below
    }
  } catch (e) {
    result.reason = String(e.message ?? e).slice(0, 300);
  }

  result.otherHostRequests = [...new Set(otherHostRequests)];
  result.consoleErrors = consoleErrors.length;
  result.pageErrors = pageErrors.length;
  result.pageErrorText = pageErrors.slice(0, 2).join(' | ');

  // ---- classify ----
  const usbReason = usbReasonFor(grcText);
  const mic = isMicExample(grcText);
  if (result.otherHostRequests.length) {
    result.state = 'needs-other';
    result.reason = `asks the internet: ${result.otherHostRequests.join(', ')}`;
  } else if (!result.started) {
    if (usbReason.length) { result.state = 'needs-usb'; result.reason = usbReason.join('/'); }
    else if (mic) { result.state = 'needs-other'; result.reason = 'Uses the microphone'; }
    else { result.state = 'broken'; result.reason = result.reason || result.pageErrorText || 'did not start within 15s'; }
  } else if (result.pageErrors > 0) {
    result.state = 'broken';
    result.reason = result.pageErrorText || `${result.pageErrors} page error(s)`;
  } else if (!result.rightOne || result.failed) {
    result.state = 'broken';
    result.reason = result.failed || 'another flowgraph is running (the welcome example comes up when one cannot be loaded)';
  } else if ((result.mb > MOST_MB && !/GB of free memory/.test(describe(flowgraph))) || result.grew > MOST_GROWTH_MB) {
    result.state = 'broken';
    result.reason = `too much memory for a phone: ${result.mb} MB, ${result.grew} MB more than a few seconds before. If it only starts big, say so in web/examples-curated.json`;
  } else if (result.low) {
    result.state = 'broken';
    result.reason = result.low;
  } else if (!result.visible && result.printed && !textKind(grcText)) {
    result.state = 'broken';
    result.reason = 'it prints its result, and the page does not show it (tools/patches/text-output.mjs)';
  } else if (textKind(grcText) === 'only' && !result.printed) {
    result.state = 'broken';
    result.reason = 'its result is text, and it printed none';
  } else if (!(result.pixelsChanged > 0.0005 || result.printed || result.visible)) { // a drawn plot may stand still: some signals repeat exactly
    if (usbReason.length) { result.state = 'needs-usb'; result.reason = usbReason.join('/'); }
    else if (mic) { result.state = 'needs-other'; result.reason = 'Uses the microphone'; }
    else { result.state = 'broken'; result.reason = 'nothing is drawn and nothing is printed'; }
  } else if (!result.visible && !result.printed) {
    result.state = 'broken';
    result.reason = 'nothing drawn (blank/grey stage)';
  } else {
    result.state = 'runs';
    result.reason = mic ? 'Uses the microphone' : '';
  }

  await mkdir(SHOTS, { recursive: true });
  if (result.screenshotBuffer) {
    const safe = flowgraph.replace(/\//g, '_');
    const path = join(SHOTS, `${safe}.png`);
    await writeFile(path, result.screenshotBuffer);
    result.screenshotPath = path;
    delete result.screenshotBuffer;
  }
  await context.close();
  return result;
}

// ---- 3. pool + main ---------------------------------------------------------
async function pool(items, limit, worker) {
  const results = new Array(items.length);
  let i = 0;
  async function next() { while (i < items.length) { const idx = i++; results[idx] = await worker(items[idx], idx); } }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, next));
  return results;
}

async function main() {
  const server = await startServer();
  const all = JSON.parse(await readFile(join(SITE, 'example_flowgraphs', 'index.json'), 'utf8'))
    .map(f => f.replace(/\.grc$/, '')).filter(f => ONLY.test(f)).sort();
  const mine = all.filter((_, i) => i % PARTS === PART - 1);
  console.log(`part ${PART}/${PARTS}: ${mine.length} of ${all.length} examples, site=${SITE}, port=${PORT}`);

  const UPSTREAM_EXAMPLES = join(ROOT, 'upstream', 'example_flowgraphs');
  const results = await pool(mine, CONCURRENCY, async (flowgraph) => {
    let grcText = '';
    try { grcText = readFileSync(join(UPSTREAM_EXAMPLES, `${flowgraph}.grc`), 'utf8'); } catch {}
    console.log(`  running ${flowgraph}...`);
    const browser = await chromium.launch({ executablePath: CHROME_PATH, headless: true });
    const r = await runOne(browser, flowgraph, grcText);
    await browser.close();
    console.log(`    ${r.state.toUpperCase().padEnd(11)} ${flowgraph} :: ${r.reason} [${((r.pixelsChanged ?? 0) * 100).toFixed(1)}% moves, ${r.mb ?? 0} MB (${r.grew ?? 0} more), ${r.printed ?? 0} lines printed${r.printed > 2 && !textKind(grcText) ? ', not shown' : ''}]`);
    return r;
  });
  await new Promise(r => server.close(r));

  const counts = {};
  for (const r of results) counts[r.state] = (counts[r.state] ?? 0) + 1;
  console.log('\ncounts:', JSON.stringify(counts));
  await writeFile(OUT, JSON.stringify(results, null, 2));
  console.log(`wrote ${OUT}`);
}

main().catch(e => { console.error(e); process.exit(1); });

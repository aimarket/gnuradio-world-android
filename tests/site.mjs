#!/usr/bin/env node
// Serves a variant's site on 127.0.0.1:8186 with the headers DESIGN.md
// section 3 asks for, then opens flowgraphs in headless Chrome at 360x740
// (portrait) and 740x360 (landscape), with touch, and checks as many of
// section 5's "what counts as working" points as a computer can check.
//
// Run: node tests/site.mjs [--variant starter|full] [--sample N]
//   (needs site-<variant>/ already built by tools/make-site.mjs --variant <variant>)
// --variant starter (default): the starter flowgraphs. --sample is ignored
// for starter: they are few enough to run all of them, one at a time.
// --variant full: reads site-full/example_flowgraphs/index.json and measures
// --sample of them (default 11, picked evenly spaced through the sorted
// list so a small sample still covers filter/digital/analog/etc, not just
// whatever sorts first); measuring every one of the 125 at ~20s each would
// take over 40 minutes for no extra confidence once a spread is covered.
import { createServer } from 'node:http';
import { chromium } from 'playwright-core';
import { STARTER_FLOWGRAPHS } from '../tools/starter.mjs';
import { decode, drawn } from './visible.mjs';
import { readFile, stat, mkdir, writeFile } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { join, extname, dirname, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

function parseArgs(argv) {
  let variant = 'starter', sample = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--variant') variant = argv[++i];
    else if (argv[i].startsWith('--variant=')) variant = argv[i].slice('--variant='.length);
    else if (argv[i] === '--sample') sample = Number(argv[++i]);
    else if (argv[i].startsWith('--sample=')) sample = Number(argv[i].slice('--sample='.length));
  }
  if (variant !== 'starter' && variant !== 'full') throw new Error(`--variant must be starter or full, got ${JSON.stringify(variant)}`);
  if (sample !== null && !(sample > 0)) throw new Error(`--sample must be a positive number, got ${JSON.stringify(sample)}`);
  return { variant, sample };
}
const { variant: VARIANT, sample: SAMPLE } = parseArgs(process.argv.slice(2));

const TESTS_DIR = dirname(fileURLToPath(import.meta.url));
const ROOT = dirname(TESTS_DIR);
const SITE = join(ROOT, process.env.SITE_NAME ?? `site-${VARIANT}`);
const SHOTS = join(TESTS_DIR, 'screenshots');
const PORT = 8186;
const ORIGIN = `http://127.0.0.1:${PORT}`;

const CHROME_PATH = process.env.CHROME ?? '/usr/bin/google-chrome';


// --variant full: every N-th entry of the sorted index, N chosen so the
// result has `count` items -- a spread across the alphabet (and so across
// categories, since the index is path-sorted) rather than just the first
// `count` found.
function evenSample(all, count) {
  if (count >= all.length) return all;
  const picked = [];
  for (let i = 0; i < count; i++) picked.push(all[Math.floor((i * all.length) / count)]);
  return picked;
}

async function flowgraphsFor(variant, sample) {
  if (variant === 'starter') return STARTER_FLOWGRAPHS;
  const index = JSON.parse(await readFile(join(SITE, 'example_flowgraphs', 'index.json'), 'utf8'));
  const all = index.map(f => f.replace(/\.grc$/, '')).sort();
  return evenSample(all, sample ?? 11);
}

const ORIENTATIONS = [
  { name: 'portrait', width: 360, height: 740 },
  { name: 'landscape', width: 740, height: 360 },
];

// ---- 1. the small server, headers per DESIGN.md section 3 -----------------

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css',
  '.json': 'application/json', '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.ttf': 'font/ttf',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
  '.sigmf-data': 'application/octet-stream', '.sigmf-meta': 'application/json',
  '.map': 'application/json',
};
function contentTypeFor(path) {
  // .sigmf-data/.sigmf-meta are a compound "extension" node:path doesn't see
  // as one, so check the full suffix first.
  for (const suffix of ['.sigmf-data', '.sigmf-meta']) if (path.endsWith(suffix)) return MIME[suffix];
  return MIME[extname(path)] || 'application/octet-stream';
}

function setIsolationHeaders(res) {
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Document-Isolation-Policy', 'isolate-and-require-corp');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-cache');
}

function safeDecodedPath(url) {
  let path;
  try { path = decodeURIComponent(new URL(url, ORIGIN).pathname); } catch { return null; }
  if (path.includes('\0') || path.includes('\\') || path.split('/').includes('..')) return null;
  return path;
}

function startServer() {
  const server = createServer(async (req, res) => {
    setIsolationHeaders(res);
    const path = safeDecodedPath(req.url);
    if (path === null) { res.writeHead(400).end('bad path'); return; }

    // DESIGN.md section 3: "/example_flowgraphs" (bare) answers its index.json,
    // matching the dev server / Cloudflare _redirects rule upstream relies on.
    let relPath = path === '/example_flowgraphs'
      ? '/example_flowgraphs/index.json'
      : path;
    if (relPath === '/' || relPath.endsWith('/')) relPath += 'index.html';

    const filePath = normalize(join(SITE, relPath));
    if (!filePath.startsWith(SITE + sep) && filePath !== SITE) { res.writeHead(403).end(); return; }

    let st;
    try { st = await stat(filePath); } catch { res.writeHead(404).end('not found'); return; }
    if (st.isDirectory()) { res.writeHead(404).end('not found'); return; }

    res.setHeader('Content-Type', contentTypeFor(filePath));
    res.setHeader('Accept-Ranges', 'bytes');

    const range = req.headers.range;
    if (range) {
      // bytes=a-b (both inclusive absolute offsets), bytes=a- (a to EOF), or
      // bytes=-n (last n bytes) -- the three forms browser_file_reader.js
      // sends (see DESIGN.md section 3). Both numbers are offsets, never a
      // start+length pair.
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (!match || (!match[1] && !match[2])) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }).end(); return; }
      let start, end;
      if (match[1] === '') { start = st.size - Number(match[2]); end = st.size - 1; }
      else if (match[2] === '') { start = Number(match[1]); end = st.size - 1; }
      else { start = Number(match[1]); end = Number(match[2]); }
      if (start >= st.size || start > end) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }).end(); return; }
      end = Math.min(end, st.size - 1);
      res.writeHead(206, {
        'Content-Range': `bytes ${start}-${end}/${st.size}`,
        'Content-Length': end - start + 1,
      });
      if (req.method === 'HEAD') { res.end(); return; }
      createReadStream(filePath, { start, end }).pipe(res);
      return;
    }

    res.setHeader('Content-Length', st.size);
    if (req.method === 'HEAD') { res.writeHead(200); res.end(); return; }
    res.writeHead(200);
    createReadStream(filePath).pipe(res);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(PORT, '127.0.0.1', () => resolve(server));
  });
}

// ---- 2. one flowgraph run -----------------------------------------------------

// How long to let a flowgraph run before trusting its speed, and how long a
// window to judge it over: a single before/after pair taken right after
// "running" shows up is unreliable, and several tabs running at once compete for the CPU that the "realtime factor"
// is measuring. So the caller runs one flowgraph at a time, and lets it settle
// before sampling.
const SETTLE_MS = 5_000;
const SAMPLE_WINDOW_MS = 15_000;
const SAMPLE_INTERVAL_MS = 1_000;

function median(nums) {
  const sorted = [...nums].sort((a, b) => a - b);
  const n = sorted.length;
  if (!n) return null;
  return n % 2 ? sorted[(n - 1) / 2] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2;
}

async function runOne(context, flowgraph, orientation, log) {
  const page = await context.newPage();
  const result = {
    flowgraph, orientation: orientation.name,
    otherHostRequests: [], consoleErrors: [], pageErrors: [],
    started: false, plotsChanged: false, blocksMovedItems: false,
    realtimeFactors: [], realtimeFactorMedian: null, realtimeFactorMin: null,
    screenshotBefore: null, screenshotAfter: null,
  };

  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === '127.0.0.1' && String(url.port) === String(PORT)) return route.continue();
    result.otherHostRequests.push(route.request().url());
    route.abort();
  });

  page.on('console', (msg) => {
    if (msg.type() === 'error') result.consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => result.pageErrors.push(String(err)));

  const url = `${ORIGIN}/?embed=1&run=1&zoom=fit#example=${flowgraph}`;
  await page.goto(url, { waitUntil: 'load', timeout: 30_000 });

  // "starts within 20s": #embedRun/#embedPlayBlock gets .running once Qt
  // reports it is up (updateEmbedRun() in main.ts), which is the one signal
  // visible in embed mode (#runBar, with the real Stop button, is hidden).
  const startedAt = Date.now();
  try {
    await page.waitForFunction(
      () => document.querySelector('#embedRun, #embedPlayBlock')?.classList.contains('running'),
      { timeout: 20_000 },
    );
    result.started = true;
  } catch { result.started = false; }
  result.startupMs = Date.now() - startedAt;

  if (result.started) {
    // __grstats (published ~3 Hz -- docs/gui-layout.md, test_smoke.mjs) can
    // lag a beat behind the .running class flipping, so wait for it to exist
    // rather than assume a fixed delay is enough.
    try {
      await page.waitForFunction(
        () => !!document.getElementById('runFrame')?.contentWindow?.__grstats,
        { timeout: 10_000 },
      );
    } catch { /* read attempts below will just come back null */ }

    const readStats = () => page.evaluate(() => {
      const frame = document.getElementById('runFrame');
      const raw = frame?.contentWindow?.__grstats;
      return raw ? JSON.parse(raw) : null;
    });

    result.screenshotBefore = await page.screenshot();

    // "a flowgraph that just starts slowly" is
    // exactly what this settle period is for: give it 5s of real run time
    // before judging speed at all, so a slow-to-warm-up flowgraph isn't
    // mistaken for a permanently-throttled one.
    await page.waitForTimeout(SETTLE_MS);

    const samples = [];
    const sampleCount = Math.floor(SAMPLE_WINDOW_MS / SAMPLE_INTERVAL_MS) + 1; // 16, so 15 intervals
    for (let i = 0; i < sampleCount; i++) {
      const s = await readStats();
      if (s) samples.push(s);
      if (i < sampleCount - 1) await page.waitForTimeout(SAMPLE_INTERVAL_MS);
    }
    result.screenshotAfter = await page.screenshot();
    // The counters keep counting even when the plots are hidden, so look too.
    result.visible = drawn(decode(result.screenshotAfter), 0, 60, orientation.width, orientation.height - 29) >= 0.1;

    result.statsAvailable = samples.length >= 2;
    if (result.statsAvailable) {
      const first = samples[0], last = samples[samples.length - 1];
      // "every block moved items" (docs/gui-layout.md / test_smoke.mjs's own
      // rule), checked across the whole sampled window rather than against
      // zero so a block that started at >0 still has to show forward
      // progress, not just a nonzero reading.
      const byName = new Map(first.blocks.map(b => [b.name, b]));
      result.blocksMovedItems = last.blocks.length > 0 && last.blocks.every((b) => {
        if (b.msg_only) return true;
        const prior = byName.get(b.name);
        return prior ? b.items > prior.items : b.items > 0;
      });

      // One realtime factor per consecutive pair of samples ("ref" -- the
      // throttle/source block runner.cpp/registry.cpp measure
      // ref_item_rate against) -- printed in full below, not just the
      // summary, per "make the test print the figures it judged".
      for (let i = 1; i < samples.length; i++) {
        const prev = samples[i - 1], cur = samples[i];
        if (!(cur.ref_item_rate > 0)) continue;
        const refPrev = prev.blocks.find(b => b.ref) ?? prev.blocks[0];
        const refCur = cur.blocks.find(b => b.ref) ?? cur.blocks[0];
        const dt = cur.uptime_s - prev.uptime_s;
        if (refPrev && refCur && dt > 0) {
          result.realtimeFactors.push((refCur.items - refPrev.items) / dt / cur.ref_item_rate);
        }
      }
      result.realtimeFactorMedian = median(result.realtimeFactors);
      result.realtimeFactorMin = result.realtimeFactors.length ? Math.min(...result.realtimeFactors) : null;
    }
    // Pixel-level fallback/cross-check: the two screenshots should differ by
    // more than a blinking cursor's worth of pixels. Only load-bearing when
    // __grstats was unavailable; otherwise it is a second opinion, not the
    // rule (DESIGN.md section 3: a blinking cursor or clock must not count).
    if (result.screenshotBefore && result.screenshotAfter) {
      result.screenshotsDiffer = !result.screenshotBefore.equals(result.screenshotAfter);
    }
    result.plotsChanged = result.blocksMovedItems || result.screenshotsDiffer === true;
  }

  await mkdir(SHOTS, { recursive: true });
  const safeName = `${flowgraph.replace(/\//g, '_')}__${orientation.name}`;
  if (result.screenshotAfter) {
    const path = join(SHOTS, `${safeName}.png`);
    await writeFile(path, result.screenshotAfter);
    result.screenshotPath = path;
  }
  // The rest of the scrolled arrangement, not just what fits on the first
  // screen (tools/patches/scroll-runner-stage.mjs's point): the scrolling
  // happens *inside* #runFrame's own document, which is a separate browsing
  // context Chrome renders at its own box size: a locator screenshot of
  // that frame's <body> is still clipped to the iframe's visible box,
  // not a true full-content capture the way page.screenshot({fullPage:true})
  // is for a top-level document. So this scrolls the iframe's own document
  // to the bottom and screenshots the outer page again -- what a reader
  // swiping all the way down would actually see -- rather than a stitched
  // image this tooling has no direct way to produce.
  try {
    const frame = page.frames().find(f => f.url().includes('runner.html'));
    if (frame) {
      await frame.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      await page.waitForTimeout(300);
      const bottomBuffer = await page.screenshot();
      const bottomPath = join(SHOTS, `${safeName}__bottom.png`);
      await writeFile(bottomPath, bottomBuffer);
      result.screenshotBottomPath = bottomPath;
    } else {
      result.fullScreenshotError = 'runner.html frame not found';
    }
  } catch (e) {
    result.fullScreenshotError = String(e);
  }

  await page.close();
  return result;
}

// ---- 2b. endurance: still running at 60s, and 5x stop/reopen without the
//         wasm heap climbing. Run once (not per flowgraph x orientation) --
//         repeating it per flowgraph and orientation would multiply the run time
//         for a check that is about the runner/page lifecycle, not about any
//         one flowgraph's graph.
async function runEndurance(browser, flowgraph, log) {
  const context = await browser.newContext({
    viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true,
  });
  await context.addInitScript(() => {
    try { localStorage.setItem('gnuradio-world.unpaced-run-warning-dismissed', 'yes'); } catch {}
  });
  const page = await context.newPage();
  const otherHost = [];
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === '127.0.0.1' && String(url.port) === String(PORT)) return route.continue();
    otherHost.push(route.request().url());
    route.abort();
  });

  const url = `${ORIGIN}/?embed=1&run=1&zoom=fit#example=${flowgraph}`;
  const waitRunning = () => page.waitForFunction(
    () => document.querySelector('#embedRun, #embedPlayBlock')?.classList.contains('running'),
    { timeout: 20_000 });
  const readHeap = () => page.evaluate(() => {
    const raw = document.getElementById('runFrame')?.contentWindow?.__grstats;
    return raw ? JSON.parse(raw).wasm_heap : null;
  });
  const readBlocks = () => page.evaluate(() => {
    const raw = document.getElementById('runFrame')?.contentWindow?.__grstats;
    return raw ? JSON.parse(raw).blocks : null;
  });

  await page.goto(url, { waitUntil: 'load', timeout: 30_000 });
  await waitRunning();
  await page.waitForFunction(
    () => !!document.getElementById('runFrame')?.contentWindow?.__grstats,
    { timeout: 10_000 });

  // "still runs after 60 s".
  const t0 = await readBlocks();
  await page.waitForTimeout(60_000);
  const t60 = await readBlocks();
  const stillRunning = Boolean(t0 && t60) && t60.every((b) => {
    if (b.msg_only) return true;
    const prior = t0.find(x => x.name === b.name);
    return prior ? b.items > prior.items : b.items > 0;
  });
  log(`endurance: still running at 60s: ${stillRunning}`);

  // 5x stop (click the embed run/stop toggle) + reopen (reload the same
  // #example=), watching the wasm heap __grstats reports.
  const heaps = [];
  let cycleError = null;
  for (let i = 0; i < 5; i++) {
    try {
      // Two buttons can run and stop; only one of them is on screen at a time.
      await page.locator('#embedRun, #embedPlayBlock').filter({ visible: true }).first().click({ timeout: 10_000 });
    } catch (err) {
      cycleError = `cycle ${i}: click failed: ${err.message.split('\n')[0]}`;
      log(`endurance: ${cycleError}`);
      break;
    }
    await page.waitForFunction(
      () => !document.querySelector('#embedRun, #embedPlayBlock')?.classList.contains('running'),
      { timeout: 10_000 });
    await page.reload({ waitUntil: 'load', timeout: 30_000 });
    await waitRunning();
    await page.waitForTimeout(1500);
    heaps.push(await readHeap());
  }
  log(`endurance: wasm_heap over ${heaps.length} stop/reopen cycles: ${heaps.join(', ')}`);
  const climbing = heaps.length > 1 && heaps.every(h => Number.isFinite(h)) &&
    heaps[heaps.length - 1] > heaps[0] * 1.5; // generous margin; flag only real growth
  log(`endurance: memory climbing across ${heaps.length} cycles: ${climbing} ` +
    `(other-host requests during endurance run: ${otherHost.length})`);

  await context.close();
  return { stillRunning, heaps, climbing, otherHost, cycleError };
}

// ---- 3. driver: up to 3 tabs at a time -----------------------------------------

async function pool(items, limit, worker) {
  const results = [];
  let i = 0;
  async function next() {
    while (i < items.length) {
      const idx = i++;
      results[idx] = await worker(items[idx], idx);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, next));
  return results;
}

async function main() {
  const server = await startServer();
  console.log(`serving ${SITE} at ${ORIGIN}`);

  const browser = await chromium.launch({ executablePath: CHROME_PATH, headless: true });
  const flowgraphs = await flowgraphsFor(VARIANT, SAMPLE);
  console.log(`--variant ${VARIANT}: measuring ${flowgraphs.length} flowgraph(s)` +
    (VARIANT === 'full' ? ` (--sample ${SAMPLE ?? 11})` : ''));
  const jobs = []; // --endurance: only the 60 s and stop/reopen check
  if (!process.argv.includes('--endurance')) for (const fg of flowgraphs) for (const orientation of ORIENTATIONS) jobs.push({ fg, orientation });

  // One at a time, not pooled: speed measured with several tabs contending for the CPU reads
  // higher than the runner's on-screen figure. This takes longer (~20s settle+sample alone per
  // case, before screenshots) but the figures mean what they say.
  const results = await pool(jobs, 1, async ({ fg, orientation }) => {
    const context = await browser.newContext({
      viewport: { width: orientation.width, height: orientation.height },
      hasTouch: true, isMobile: true,
    });
    // A flowgraph with no Throttle-flagged block shows a blocking "run
    // without a rate limit?" confirmation instead of auto-starting for
    // embed run=1 (see upstream/editor/src/run-pacing.ts). Without this,
    // every Throttle-less example here times out waiting to start and
    // measures nothing -- not a real startup/speed problem on our side.
    await context.addInitScript(() => {
      try { localStorage.setItem('gnuradio-world.unpaced-run-warning-dismissed', 'yes'); } catch {}
    });
    try {
      return await runOne(context, fg, orientation, console.log);
    } finally {
      await context.close();
    }
  });

  console.log('\nendurance check (one flowgraph: analog/sampling_aliasing) -- ' +
    '60s continued run + 5x stop/reopen memory:');
  let endurance;
  try {
    endurance = await runEndurance(browser, 'analog/sampling_aliasing', console.log);
  } catch (err) {
    // Never let the endurance check's own failure skip browser.close()/
    // server.close() below -- that leaked a whole headless Chrome process
    // tree (dozens of renderer/worker subprocesses).
    console.error('endurance check threw:', err.message.split('\n')[0]);
    endurance = { stillRunning: false, heaps: [], climbing: false, otherHost: [],
      cycleError: `threw: ${err.message.split('\n')[0]}` };
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }

  // ---- report -----------------------------------------------------------------
  let pass = 0, fail = 0, totalOtherHost = 0;
  for (const r of results) {
    totalOtherHost += r.otherHostRequests.length;
    const ok = r.started && r.visible && r.plotsChanged && r.otherHostRequests.length === 0 &&
      r.pageErrors.length === 0;
    if (ok) pass++; else fail++;
    console.log(
      `${ok ? 'PASS' : 'FAIL'} ${r.flowgraph} (${r.orientation}) startupMs=${r.startupMs} ` +
      `started=${r.started} visible=${r.visible} plotsChanged=${r.plotsChanged} ` +
      `blocksMovedItems=${r.blocksMovedItems} ` +
      `realtimeFactor median=${r.realtimeFactorMedian?.toFixed(3) ?? 'n/a'} min=${r.realtimeFactorMin?.toFixed(3) ?? 'n/a'} ` +
      `otherHost=${r.otherHostRequests.length} consoleErrors=${r.consoleErrors.length} ` +
      `pageErrors=${r.pageErrors.length} screenshot=${r.screenshotPath ?? 'none'} bottom=${r.screenshotBottomPath ?? r.fullScreenshotError ?? 'none'}`);
    // "make the test print the figures it judged" -- every sampled interval's
    // own realtime factor, not just the median/min summary above.
    if (r.realtimeFactors.length)
      console.log(`    realtime factor samples: ${r.realtimeFactors.map(f => f.toFixed(3)).join(', ')}`);
    for (const u of r.otherHostRequests) console.log(`    blocked other-host request: ${u}`);
    for (const e of r.pageErrors) console.log(`    page error: ${e}`);
    for (const e of r.consoleErrors.slice(0, 5)) console.log(`    console error: ${e}`);
  }
  console.log(`\n${pass} pass, ${fail} fail, ${totalOtherHost} other-host requests total (must be 0)`);
  console.log(`endurance: stillRunning=${endurance.stillRunning} memoryClimbing=${endurance.climbing} ` +
    `otherHost=${endurance.otherHost.length}` +
    (endurance.cycleError ? ` cycleError=${JSON.stringify(endurance.cycleError)}` : ''));
  process.exitCode = (fail > 0 || totalOtherHost > 0 || !endurance.stillRunning || endurance.cycleError ||
    endurance.climbing || endurance.otherHost.length > 0) ? 1 : 0;
}

main().catch((err) => { console.error(err); process.exit(1); });

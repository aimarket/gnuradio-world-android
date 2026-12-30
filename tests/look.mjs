// Can the plots be seen, and do touches work? All starter flowgraphs,
// upright and sideways, judged on real screenshots and with real touch events. Speed is
// measured separately, one flowgraph at a time, by site.mjs.
//   node tests/look.mjs [part of a name]
//   LIVE=1 node tests/look.mjs [part of a name]
// LIVE=1 serves SITE (still the finished site-starter build: index.json,
// posters, everything make-site.mjs stamped in) through tests/phone.mjs's own
// server instead of this file's plain static one, so runner.html/runner.js/
// adsb_map.js/ais_map.js are patched from the current tools/patches/ source
// rather than from what was there when SITE was built: patches can be checked
// without a fresh make-site.mjs build.
import { createServer } from 'node:http';
import { createReadStream, mkdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
import { chromium } from 'playwright-core';
import { changed, decode, drawn } from './visible.mjs';
import { start as startLive } from './phone.mjs';

const LIVE = !!process.env.LIVE;
const ROOT = join(import.meta.dirname, '..'), SITE = realpathSync(process.env.SITE ?? join(ROOT, 'site-starter')), SHOTS = join(ROOT, 'tests/screenshots/look'), PORT = +(process.env.LOOK_PORT ?? 8187);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.wasm': 'application/wasm', '.json': 'application/json', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png' };
const TOP = 56, GESTURE = 24, BAR = 29 + GESTURE; // px: our top bar (tools/patches/embed-topbar.mjs), the phone's gesture bar, and above that the runner's status bar

const server = createServer((req, res) => {
  let path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (/^\/example_flowgraphs\/?$/.test(path)) path = '/example_flowgraphs/index.json';
  if (path.endsWith('/')) path += 'index.html';
  const headers = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cross-Origin-Resource-Policy': 'same-origin', 'Cache-Control': 'no-cache', 'Content-Type': TYPES[extname(path)] ?? 'application/octet-stream' };
  let size; try { const s = statSync(join(SITE, path)); if (!s.isFile()) throw 0; size = s.size; } catch { res.writeHead(404, headers); return res.end(); }
  const range = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? ''), from = range ? +range[1] : 0, to = range?.[2] ? Math.min(+range[2], size - 1) : size - 1;
  if (range) headers['Content-Range'] = `bytes ${from}-${to}/${size}`;
  headers['Content-Length'] = to - from + 1; res.writeHead(range ? 206 : 200, headers);
  if (req.method === 'HEAD') return res.end();
  createReadStream(join(SITE, path), { start: from, end: to }).pipe(res);
});

async function look(browser, flowgraph, name, width, height) {
  const context = await browser.newContext({ viewport: { width, height }, isMobile: true, hasTouch: true }), page = await context.newPage(), bad = [], note = [];
  await context.route('**/*', r => { const u = new URL(r.request().url()); if (u.host === `127.0.0.1:${PORT}`) return r.continue(); bad.push('asked for ' + u.host); return r.abort(); });
  page.on('console', m => m.type() === 'error' && bad.push('console: ' + m.text().slice(0, 120))); page.on('pageerror', e => bad.push('error: ' + e.message.slice(0, 120)));
  const cdp = await context.newCDPSession(page), bottom = height - BAR;
  await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 0, left: 0, right: 0, bottom: GESTURE } });
  const picture = async what => { const png = await page.screenshot({ path: join(SHOTS, `${flowgraph.replace('/', '_')}__${name}__${what}.png`) }); return decode(png); };
  const swipe = async (x0, y0, x1, y1) => {
    const point = (x, y) => ({ touchPoints: [{ x, y }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', ...point(x0, y0) });
    for (let i = 1; i <= 12; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', ...point(x0 + (x1 - x0) * i / 12, y0 + (y1 - y0) * i / 12) }); await page.waitForTimeout(25); }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await page.waitForTimeout(900);
  };
  // A finger held still, the way tools/patches/scroll-runner-stage.mjs expects for its hold-opens-menu check.
  const hold = async (x, y, ms) => {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await page.waitForTimeout(ms);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForTimeout(300);
  };
  try {
    await page.goto(`${BASE}/?embed=1&run=1&zoom=fit#example=${flowgraph}`);
    await page.waitForFunction(() => document.getElementById('runFrame')?.contentWindow?.__grstats, null, { timeout: 20000 }); await page.waitForTimeout(3000);
    const frame = page.frames().find(f => f.url().includes('runner.html')), scroll = () => frame.evaluate(() => { const e = document.scrollingElement; return [Math.round(e.scrollTop), e.scrollHeight - e.clientHeight]; });
    const toTop = async () => { await frame.evaluate(() => scrollTo(0, 0)); await page.waitForTimeout(400); };
    const extraMenus = () => frame.evaluate(() => {
      const host = document.getElementById('qt-shadow-container');
      if (!host?.shadowRoot) return -1;
      return [...host.shadowRoot.querySelectorAll('.qt-decorated-window')].filter(w => !w.classList.contains('frameless') && w.style.display !== 'none').length;
    });
    // Checked here, right after the wait above, before the hint's own few seconds run out.
    // Text and key both come from tools/patches/scroll-runner-stage.mjs's
    // pinch/double-tap/hold hint.
    if (!(await frame.evaluate(() => document.body.innerText.includes('Pinch to zoom, double-tap to enlarge, hold for options'))))
      bad.push('the pinch/double-tap/hold hint did not show');

    const first = await picture('top'); await page.waitForTimeout(1500); const second = await picture('top');
    const seen = drawn(first, 0, TOP, width, bottom), moves = changed(first, second, 0, TOP, width, bottom); let moving = moves >= 0.001;
    note.push(`drawn ${(seen * 100).toFixed(0)}%`, `moving ${(moves * 100).toFixed(1)}%`);
    if (seen < 0.1) bad.push('plots are not visible'); 

    // The slider's filled part is the only thing in this blue; its handle sits at the right end.
    let handle; for (let y = TOP + 5; y < TOP + 110 && !handle; y++) { let x = 0, run = 0; for (let i = 0; i < width - 90; i++) { const c = second.at(i, y), r = c >> 16, g = (c >> 8) & 255, b = c & 255; if (b > 190 && g > 110 && g < 200 && r < 100) { run++; x = i; } } if (run >= 1) handle = [x + 6, y + 2]; }
    // From the second digit on: the text cursor blinks at the left edge.
    const number = [width - 68, handle ? handle[1] - 12 : 0, width - 22, handle ? handle[1] + 12 : 0];
    if (!handle) bad.push('slider not found');
    else {
      await swipe(handle[0], handle[1], handle[0] + 45, handle[1]); const slid = await picture('slid');
      const by = changed(second, slid, width - 80, ...number.slice(1)); note.push(`slider ${(by * 100).toFixed(0)}%`); if (by < 0.01) bad.push('sideways drag did not move the slider');
    }
    // A touch on a plot must not zoom it: the numbers on its left axis stay as they are.
    const plot = await frame.evaluate(() => window.__grGuiLayout?.widgets.find(w => /^qtgui_(freq|const|time)_sink/.test(w.id))?.rect);
    let mid; // the plot's own vertical center, reused below by the exercise checks
    if (!plot) bad.push('the runner reports no plot'); else {
      const y0 = Math.max(TOP, Math.round(plot.y + TOP)), y1 = Math.min(bottom, Math.round(plot.y + plot.height + TOP)), axis = [0, y0, 62, y1];
      mid = Math.round((y0 + y1) / 2);
      const before = await picture('top'); await swipe(150, mid + 25, 230, mid - 15); await swipe(150, mid, 150, mid - 60); await toTop();
      const by = changed(before, await picture('top'), ...axis); if (by > 0.003) bad.push(`a touch on the plot changed its axis (${(by * 100).toFixed(1)}%)`);

      // Press and hold the plot: Qt's own menu (FFT Average, FFT Window, Control Panel, ...) must open.
      const midX = Math.round(plot.x + plot.width / 2);
      const beforeMenu = await picture('top'); await hold(midX, mid, 600);
      if ((await extraMenus()) < 1) bad.push('press-and-hold on a plot did not open its menu');
      const withMenu = await picture('menu-open');
      if (changed(beforeMenu, withMenu, 0, TOP, width, bottom) < 0.01) bad.push('the menu is not visible on screen');
      // A tap away from it must close it again. Qt opens the menu growing down
      // from close to the press point, so a point near the very top of the
      // stage, well above it, is reliably outside it regardless of flowgraph.
      if (name === 'sideways') { // the menu is higher than the screen: a swipe over it must scroll, not pick a row
        const from = await frame.evaluate(() => document.scrollingElement.scrollTop);
        await swipe(midX + 40, bottom - 40, midX + 40, TOP + 40);
        const to = await frame.evaluate(() => document.scrollingElement.scrollTop);
        if (to <= from) bad.push('a swipe over the menu did not scroll'); if ((await extraMenus()) < 1) bad.push('a swipe over the menu closed it');
      }
      await hold(8, TOP + 5, 80);
      if ((await extraMenus()) > 0) bad.push('a tap outside the menu did not close it');
      await toTop();
    }
    // A tap on the number field's upper arrow must still count.
    if (handle) { const before = await picture('top'); await swipe(width - 12, handle[1] - 6, width - 12, handle[1] - 6); await page.waitForTimeout(300); if (changed(before, await picture('top'), ...number) < 0.005) bad.push('a tap on the arrow did not change the number'); }
    const [, room] = await scroll(); note.push(`can scroll ${room}px`);
    const wanted = JSON.parse(readFileSync(join(SITE, 'example_flowgraphs/gui-heights.json')))[flowgraph] + BAR - (height - TOP);
    if (Math.abs(room - Math.max(0, wanted)) > 3) bad.push(`should be able to scroll ${Math.max(0, wanted)}px`);
    if (room > 40) {
      await swipe(width / 2, bottom - 30, width / 2, TOP + 60); const [down] = await scroll(); note.push(`swiped to ${down}`); if (down < Math.min(room, 80) * 0.8) bad.push('upward swipe on a plot did not scroll');
      await frame.evaluate(() => scrollTo(0, 1e6)); await page.waitForTimeout(700); const end = await picture('bottom'); await page.waitForTimeout(1000); if (changed(end, await picture('bottom'), 0, TOP, width, bottom) >= 0.001) moving = true; const low = drawn(end, 0, TOP, width, bottom); if (low < 0.1) bad.push('nothing visible at the bottom');
      if (handle) {
        await toTop(); const before = await picture('swipe-before'); await swipe(handle[0] + 45, handle[1], handle[0] + 45, TOP + 2 - 58); await toTop();
        const by = changed(before, await picture('swipe-after'), ...number); if (by > 0.01) bad.push(`upward swipe on a slider changed its value (${(by * 100).toFixed(1)}%)`);
      }
    }
    // Real-touch checks for four things one does with a starter flowgraph,
    // judged on screenshots -- DESIGN.md 8.3. Upright only (360x740).
    // The plot menu always opens with its top row at the top of the
    // stage and its right edge at the right of the screen here, 40 px a row,
    // so the places below are the same for both flowgraphs that use it.
    if (name === 'upright') {
      const tap = async (x, y) => {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
        await page.waitForTimeout(60);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await page.waitForTimeout(400);
      };
      const closeMenu = async () => { await hold(8, TOP + 5, 80); await toTop(); };

      if (flowgraph === 'analog/frequency_domain_windowing' && plot && mid) {
        // Switching the FFT Window to Blackman in the plot's menu makes the
        // weak tone stand out.
        const midX = Math.round(plot.x + plot.width / 2);
        const y0 = Math.max(TOP, Math.round(plot.y + TOP)), y1 = Math.min(bottom, Math.round(plot.y + plot.height + TOP));
        const still = await picture('exercise-windowing-before'); await page.waitForTimeout(700);
        const before = await picture('exercise-windowing-before'), itself = changed(still, before, 0, y0, width, y1); // what the noise alone changes
        await hold(midX, mid, 600);
        await tap(270, 396); // "FFT Window": the menu is as high as the screen, so its rows always stand at the same place
        await page.waitForTimeout(700); // the flyout takes a moment to open
        await tap(236, 516); // "Blackman" in its flyout
        await page.waitForTimeout(800);
        const by = changed(before, await picture('exercise-windowing-after'), 0, y0, width, y1);
        note.push(`windowing ${(by * 100).toFixed(1)}%, by itself ${(itself * 100).toFixed(1)}%`);
        if (by < 0.01 || by < itself * 1.5) bad.push('FFT Window -> Blackman did not visibly change the spectrum (windowing)');
        await closeMenu();
      }

      if (flowgraph === 'analog/noise_awgn_psd' && plot && mid) {
        // Turning on averaging in the plot's menu flattens the spectrum. Judged
        // by frame-to-frame variance of the plot, off vs on, rather than by
        // reading the trace's shape: averaging "on" still shows real motion
        // (it is live noise, just smoothed), so "flat" means "far less
        // change between two frames close together", not "unchanging".
        const midX = Math.round(plot.x + plot.width / 2);
        const y0 = Math.max(TOP, Math.round(plot.y + TOP)), y1 = Math.min(bottom, Math.round(plot.y + plot.height + TOP));
        const setAverage = async dy => { await hold(midX, mid, 600); await tap(270, 356); /* "FFT Average" row */ await page.waitForTimeout(700); await tap(100, dy); await page.waitForTimeout(300); };
        await setAverage(356); await page.waitForTimeout(700); // "Off"
        const off1 = await picture('exercise-averaging-off-1'); await page.waitForTimeout(700);
        const offVariance = changed(off1, await picture('exercise-averaging-off-2'), 0, y0, width, y1);
        await setAverage(396); await page.waitForTimeout(2000); // "High" -- give it time to converge
        const on1 = await picture('exercise-averaging-on-1'); await page.waitForTimeout(700);
        const onVariance = changed(on1, await picture('exercise-averaging-on-2'), 0, y0, width, y1);
        note.push(`averaging off=${(offVariance * 100).toFixed(1)}% on=${(onVariance * 100).toFixed(1)}%`);
        if (!(offVariance > 0.01 && onVariance < offVariance * 0.6))
          bad.push(`turning FFT averaging on did not flatten the PSD line (averaging): off ${(offVariance * 100).toFixed(1)}%, on ${(onVariance * 100).toFixed(1)}%`);
        await closeMenu();
      }

      if (flowgraph === 'filter/filters_lowpass_interference') {
        // A change of the transition width shows in the tap count next to the
        // sliders.
        const transition = (await frame.evaluate(() => window.__grGuiLayout?.widgets))?.find(w => w.id === 'variable_qtgui_range' && w.name === 'transition');
        if (!transition) bad.push('tap-count exercise (filters): no "transition" slider found');
        else {
          const y = Math.round(transition.rect.y + transition.rect.height / 2 + TOP);
          const taps = (await frame.evaluate(() => window.__grGuiLayout?.widgets))?.find(w => w.name === 'tap_count')?.rect; // tools/patches/tap-count.mjs
          const area = taps ? [Math.round(width / 3), Math.round(taps.y + TOP), Math.round(width * 2 / 3), Math.round(taps.y + taps.height + TOP)] : [0, 0, 1, 1];
          const before = await picture('exercise-tapcount-before');
          await swipe(144, y - 4, 200, y - 4); // the slider's handle at 1000 Hz, to about 5500 Hz
          await page.waitForTimeout(400);
          const by = changed(before, await picture('exercise-tapcount-after'), ...area);
          note.push(`tap count area changed ${(by * 100).toFixed(1)}%`);
          if (by < 0.005) bad.push('the tap count next to the sliders did not change (filters)');
        }
      }

      if (flowgraph === 'analog/sampling_aliasing' && handle && plot) {
        // Dragging the tone frequency slider upward moves the peak to the right
        // below 50 kHz; above it the peak folds back down (aliasing). Each drag
        // starts beside the handle (tools/patches/cpp/apply.mjs, 3.), as a
        // finger does.
        await toTop();
        const top = Math.round(plot.y + TOP), low = Math.round(plot.y + plot.height + TOP), y = 93;
        const peak = async name => { // the column in which the blue line reaches highest
          await page.waitForTimeout(700); const png = await picture(name);
          for (let row = top; row < low; row++) for (let x = 60; x < 330; x++) if (png.at(x, row) === 0x0000ff) return x;
          return 0;
        };
        await swipe(110, y, 130, y); const first = await peak('exercise-aliasing-before');
        await swipe(145, y, 165, y); const second = await peak('exercise-aliasing-mid');
        await swipe(180, y, 225, y); const third = await peak('exercise-aliasing-after');
        note.push(`aliasing: peak at x=${first}, ${second}, then back at ${third}`);
        if (!(first > 0 && second > first + 20 && third > 0 && third < second - 20)) bad.push('the peak does not move right and then fold back (aliasing)');
        await toTop();
      }
    }

    if (!moving) bad.push('plots do not move');
  } catch (e) { bad.push(String(e.message).slice(0, 200)); }
  await context.close(); console.log(`${bad.length ? 'FAIL' : 'ok  '} ${flowgraph} ${name}: ${note.join(', ')}${bad.map(b => '\n       ' + b).join('')}`); return bad.length === 0;
}

mkdirSync(SHOTS, { recursive: true });
let BASE, stopServer;
if (LIVE) {
  const live = await startLive({ port: PORT, site: SITE, editor: false });
  BASE = live.base; stopServer = live.stop;
} else {
  await new Promise(r => server.listen(PORT, '127.0.0.1', r));
  BASE = `http://127.0.0.1:${PORT}`; stopServer = async () => server.close();
}
// A comma-separated list of parts of a name runs the union of all of them, so
// the flowgraphs can be split into halves that run at the same time.
const terms = (process.argv[2] ?? '').split(',').filter(Boolean);
const all = JSON.parse(readFileSync(join(SITE, 'example_flowgraphs/index.json'))).map(f => f.replace(/\.grc$/, '')).filter(f => !terms.length || terms.some(t => f.includes(t)));
const jobs = all.flatMap(f => [[f, 'upright', 360, 740], [f, 'sideways', 740, 360]]), browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', headless: true });
const PAGES = +(process.env.LOOK_PAGES ?? 3); // memory: at most this many browser pages open at once
let good = 0, next = 0; await Promise.all(Array.from({ length: PAGES }, async () => { while (next < jobs.length) if (await look(browser, ...jobs[next++])) good++; }));
await browser.close(); await stopServer(); console.log(`${good} of ${jobs.length} ok`); process.exit(good === jobs.length ? 0 : 1);

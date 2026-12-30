// A phone in desktop Chrome: 360 x 792, real touch events (also with two
// fingers), and the site put together from its sources on every request, so a
// changed patch or a new build of editor/ shows without make-site.mjs.
//
//   const { browser, base, stop } = await start({ port: 8301, editor: 'editor/dist' });
//   const page = await phone(browser, { shots: 'some/folder' });
//   await page.goto(base + '/?embed=1&run=1&zoom=fit#example=analog/noise_power');
//
// Everything that is not the editor or a patched runner file comes from site-full/.
import { createServer } from 'node:http';
import { createReadStream, existsSync, mkdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { chromium } from 'playwright-core';

export const ROOT = join(import.meta.dirname, '..');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.json': 'application/json', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png' };
const RUNNER = join(ROOT, 'upstream/runner/build');

export async function start({ port, editor = process.env.EDITOR_OUT ?? 'editor/dist', site = 'site-full', headless = true } = {}) {
  const EDITOR = editor && resolve(ROOT, editor), SITE = realpathSync(resolve(ROOT, site));
  // Imported again after every change of a patch file, with everything it imports.
  const patches = async () => {
    const { mtimeMs } = [...['index', 'scroll-runner-stage', 'embed-topbar', 'offline-editor-ui', 'text-output', 'offline-maps', 'phone-diag']].map(n => statSync(join(ROOT, `tools/patches/${n}.mjs`))).reduce((a, b) => a.mtimeMs > b.mtimeMs ? a : b);
    if (patches.at !== mtimeMs) { patches.at = mtimeMs; patches.all = await import(join(ROOT, 'tools/patches/index.mjs') + (patches.all ? '?' + mtimeMs : '')); }
    return patches.all;
  };
  const made = async path => { // text made on the fly, or null
    if (EDITOR && path === '/index.html') return (await patches()).editorPage(readFileSync(join(EDITOR, 'index.html'), 'utf8'));
    if (path === '/runner/build/runner.html') return (await patches()).runnerPage(readFileSync(join(RUNNER, 'runner.html'), 'utf8')).replace('</head>', '<script>window.__grBuildStamp = "dev";</script></head>');
    const name = /^\/runner\/build\/([^/]+)$/.exec(path)?.[1], fix = name && (await patches()).runnerFiles[name];
    return fix ? fix(readFileSync(join(RUNNER, name), 'utf8')) : null;
  };
  const server = createServer(async (req, res) => {
    let path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (/^\/example_flowgraphs\/?$/.test(path)) path = '/example_flowgraphs/index.json';
    if (path.endsWith('/')) path += 'index.html';
    const headers = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cross-Origin-Resource-Policy': 'same-origin', 'Cache-Control': 'no-store', 'Content-Type': TYPES[extname(path)] ?? 'application/octet-stream' };
    try { const text = await made(path); if (text !== null) { res.writeHead(200, headers); return res.end(text); } } catch (e) { console.error('patch:', e.message); res.writeHead(500, headers); return res.end(e.message); }
    const file = [EDITOR && join(EDITOR, path), path.startsWith('/app/') && join(ROOT, 'web', path.slice(5)), join(SITE, path)].find(f => f && existsSync(f) && statSync(f).isFile());
    if (!file) { res.writeHead(404, headers); return res.end(); }
    const size = statSync(file).size, range = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? ''), from = range ? +range[1] : 0, to = range?.[2] ? Math.min(+range[2], size - 1) : size - 1;
    if (range) headers['Content-Range'] = `bytes ${from}-${to}/${size}`;
    headers['Content-Length'] = to - from + 1; res.writeHead(range ? 206 : 200, headers);
    if (req.method === 'HEAD') return res.end();
    createReadStream(file, { start: from, end: to }).pipe(res);
  });
  await new Promise(r => server.listen(port, '127.0.0.1', r));
  const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', headless, args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'] });
  return { browser, base: `http://127.0.0.1:${port}`, stop: async () => { await browser.close(); server.close(); server.closeAllConnections(); } };
}

/** A page of a phone. Upright by default; sideways: { width: 792, height: 360, insets: { left: 32, right: 0, top: 0, bottom: 16 } }. */
export async function phone(browser, { width = 360, height = 792, scale = 2, shots, insets = { top: 32, left: 0, right: 0, bottom: 16 } } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: scale, isMobile: true, hasTouch: true });
  const page = await context.newPage(), cdp = await context.newCDPSession(page);
  page.problems = [];
  page.on('pageerror', e => page.problems.push(e.message)); page.on('console', m => m.type() === 'error' && page.problems.push('console: ' + m.text().slice(0, 200)));
  await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets });
  if (shots) mkdirSync(shots, { recursive: true });
  const wait = ms => page.waitForTimeout(ms);
  const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
  const lerp = (a, b, i, n) => a + (b - a) * i / n;
  return Object.assign(page, {
    cdp, touch,
    shot: name => page.screenshot({ path: join(shots, name + '.png') }),
    tapAt: async (x, y) => { await touch('touchStart', [[x, y]]); await wait(40); await touch('touchEnd', []); await wait(60); },
    doubleTap: async (x, y) => { for (let i = 0; i < 2; i++) { await touch('touchStart', [[x, y]]); await wait(30); await touch('touchEnd', []); await wait(70); } },
    hold: async (x, y, ms = 750) => { await touch('touchStart', [[x, y]]); await wait(ms); await touch('touchEnd', []); await wait(150); },
    swipe: async (x0, y0, x1, y1, steps = 12) => {
      await touch('touchStart', [[x0, y0]]);
      for (let i = 1; i <= steps; i++) { await touch('touchMove', [[lerp(x0, x1, i, steps), lerp(y0, y1, i, steps)]]); await wait(16); }
      await touch('touchEnd', []); await wait(100);
    },
    /** Two fingers side by side, `from` px apart, then `to` px, while their middle moves by (dx, dy). */
    pinch: async (x, y, from, to, dx = 0, dy = 0, steps = 15) => {
      const at = i => { const half = lerp(from, to, i, steps) / 2, cx = lerp(x, x + dx, i, steps), cy = lerp(y, y + dy, i, steps); return [[cx - half, cy], [cx + half, cy]]; };
      await touch('touchStart', [at(0)[0]]); await touch('touchStart', at(0));
      for (let i = 1; i <= steps; i++) { await touch('touchMove', at(i)); await wait(16); }
      await touch('touchEnd', []); await wait(100);
    },
    /** What one can tap but only with thin fingers: smaller than `min` px and on the screen. */
    small: (min = 40) => page.evaluate(min => [...document.querySelectorAll('button,a,input,select,textarea,summary,[role=button],[role=tab],[role=menuitem],[onclick]')]
      .map(e => { const r = e.getBoundingClientRect(); return { what: e.id ? '#' + e.id : e.tagName.toLowerCase() + '.' + e.className, text: (e.textContent || e.title || '').trim().slice(0, 25), w: Math.round(r.width), h: Math.round(r.height), x: Math.round(r.x), y: Math.round(r.y) }; })
      .filter(o => o.w && o.h && (o.w < min || o.h < min) && o.y < innerHeight && o.x < innerWidth && o.x + o.w > 0 && o.y + o.h > 0), min),
    /** Does the page itself scroll sideways, and what sticks out? */
    sideways: () => page.evaluate(() => ({ by: document.scrollingElement.scrollWidth - innerWidth, what: [...document.querySelectorAll('body *')].filter(e => { const r = e.getBoundingClientRect(); return r.width && r.right > innerWidth + 1 && getComputedStyle(e).visibility !== 'hidden'; }).slice(0, 8).map(e => e.tagName + '#' + e.id + '.' + (e.className?.baseVal ?? e.className)) })),
  });
}

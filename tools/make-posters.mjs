#!/usr/bin/env node
// Runs the starter flowgraphs headless and writes dist/library/flowgraphs.json
// + dist/library/posters/*.webp (DESIGN.md 8.4): titles and pictures for an app
// that embeds the library.
//
// Needs site-starter/ already built: node tools/make-site.mjs --variant starter
// Run: node tools/make-posters.mjs
//
// The crop: each flowgraph exposes window.__grGuiLayout on its runner iframe
// (scroll-runner-stage.mjs's own touch-routing code already reads this) --
// real pixel rects for every GUI widget, by id. The union of its plot widgets
// (id matching qtgui_*_sink) is what a person actually looks at; sliders
// above them are cropped out, and so is the floating run/stop bar (never
// below the first plot). No separate "without bars" step is needed: the crop
// starts at the first plot's top edge.
import { createServer } from 'node:http';
import { readFile, stat, mkdir, writeFile, readdir } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { join, extname, dirname, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { STARTER_FLOWGRAPHS } from './starter.mjs';

const TOOLS_DIR = dirname(fileURLToPath(import.meta.url));
const ROOT = dirname(TOOLS_DIR);
const SITE = join(ROOT, process.env.SITE_NAME ?? 'site-starter');
const OUT = join(ROOT, 'dist', 'library');
const PORT = 8187;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const MAX_POSTER_BYTES = 40_000;
const SETTLE_MS = 8000; // "the plots after some seconds" -- long enough for averaging/FFT sinks to fill in real data

const CHROME_PATH = process.env.CHROME ?? '/usr/bin/google-chrome';


function must(cond, msg) { if (!cond) throw new Error(msg); }

// ---- 1. a small static server, same headers as tests/site.mjs's (DESIGN.md section 3) ----

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css',
  '.json': 'application/json', '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
};
function contentTypeFor(p) {
  for (const suffix of ['.sigmf-data', '.sigmf-meta']) if (p.endsWith(suffix)) return 'application/octet-stream';
  return MIME[extname(p)] || 'application/octet-stream';
}
function startServer() {
  const server = createServer(async (req, res) => {
    let p;
    try { p = decodeURIComponent(new URL(req.url, ORIGIN).pathname); } catch { res.writeHead(400).end(); return; }
    if (p.includes('..') || p.includes('\0') || p.includes('\\')) { res.writeHead(400).end(); return; }
    if (p.endsWith('/')) p += 'index.html';
    const filePath = normalize(join(SITE, p));
    if (!filePath.startsWith(SITE + sep) && filePath !== SITE) { res.writeHead(403).end(); return; }
    try {
      const s = await stat(filePath);
      if (s.isDirectory()) { res.writeHead(404).end('not found'); return; }
      res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
      res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
      res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
      res.setHeader('Content-Type', contentTypeFor(filePath));
      res.writeHead(200);
      createReadStream(filePath).pipe(res);
    } catch { res.writeHead(404).end('not found'); }
  });
  return new Promise((resolve, reject) => {
    server.listen(PORT, '127.0.0.1', () => resolve(server));
    server.on('error', reject);
  });
}

// The window is exactly as high as the flowgraph needs: the top bar, its own height, the status line.
// The stage always fills the window, so in a higher one the plots would be stretched.
const TOP_BAR = 56, STATUS_LINE = 29;
const heights = JSON.parse(await readFile(join(SITE, 'example_flowgraphs', 'gui-heights.json'), 'utf8'));
const viewHeight = name => { must(heights[name], `${name}: not in gui-heights.json`); return TOP_BAR + heights[name] + STATUS_LINE; };

// ---- 2. one flowgraph: real plot pixels, cropped to its plot widgets --------------------

async function captureCrop(context, name) {
  const page = await context.newPage();
  await page.setViewportSize({ width: page.viewportSize().width, height: viewHeight(name) });
  const consoleErrors = [];
  page.on('pageerror', e => consoleErrors.push(String(e)));
  await page.goto(`${ORIGIN}/?embed=1&run=1&zoom=fit#example=${encodeURIComponent(name)}`, { waitUntil: 'load', timeout: 30000 });
  await page.waitForTimeout(SETTLE_MS);

  const frame = page.frames().find(f => f.url().includes('runner/build/runner.html'));
  must(frame, `${name}: no runner.html iframe found -- did it fail to start?`);
  const layout = await frame.evaluate(() => window.__grGuiLayout || null);
  must(layout, `${name}: window.__grGuiLayout is not set on the runner iframe -- ` +
    'scroll-runner-stage.mjs may have changed shape (DESIGN.md 8.3)');

  const plots = layout.widgets.filter(w => w.visible && /^qtgui_.*_sink/.test(w.id));
  must(plots.length, `${name}: no qtgui_*_sink widgets in __grGuiLayout -- nothing to show a poster of`);
  let x0 = Math.min(...plots.map(w => w.rect.x)), y0 = Math.min(...plots.map(w => w.rect.y));
  let x1 = Math.max(...plots.map(w => w.rect.x + w.rect.width)), y1 = Math.max(...plots.map(w => w.rect.y + w.rect.height));

  // The <iframe>, not #runStage: the widget rects are relative to the iframe's
  // own page, and the iframe need not start at #runStage's corner.
  const iframeBox = await page.locator('#runStage iframe').boundingBox();
  must(iframeBox, `${name}: #runStage iframe has no box (not visible?)`);
  const clip = { x: iframeBox.x + x0, y: iframeBox.y + y0, width: x1 - x0, height: y1 - y0 };
  must(clip.width > 0 && clip.height > 0, `${name}: computed an empty crop ${JSON.stringify(clip)}`);
  must(clip.y + clip.height <= viewHeight(name) - STATUS_LINE + 1, `${name}: its plots reach under the status line`);

  const png = await page.screenshot({ clip });
  await page.close();
  return { png, consoleErrors, widgetCount: plots.length };
}

// ---- 3. PNG -> webp under MAX_POSTER_BYTES, via a canvas (Chrome encodes it, not Node) ----

async function toWebp(browser, pngBuffer) {
  const page = await browser.newPage();
  const dataUrl = 'data:image/png;base64,' + pngBuffer.toString('base64');
  const result = await page.evaluate(async ({ dataUrl, maxBytes }) => {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = reject;
      el.src = dataUrl;
    });
    async function encode(scale, quality) {
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(img.naturalWidth * scale);
      canvas.height = Math.round(img.naturalHeight * scale);
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/webp', quality));
      const buf = await blob.arrayBuffer();
      return { bytes: new Uint8Array(buf), width: canvas.width, height: canvas.height };
    }
    // Quality alone isn't always enough for a tall image (several stacked
    // plots): once the lowest quality tried is still over budget, shrink the
    // canvas itself and try the quality ladder again at the smaller size.
    let best = null;
    for (const scale of [1, 0.85, 0.7, 0.55, 0.4]) {
      for (const q of [0.85, 0.7, 0.55, 0.4, 0.25]) {
        best = await encode(scale, q);
        if (best.bytes.length <= maxBytes) return { bytes: Array.from(best.bytes), width: best.width, height: best.height };
      }
    }
    return { bytes: Array.from(best.bytes), width: best.width, height: best.height };
  }, { dataUrl, maxBytes: MAX_POSTER_BYTES });
  await page.close();
  return { buffer: Buffer.from(result.bytes), width: result.width, height: result.height };
}

// ---- 4. titles (same Options-block convention as tools/make-site.mjs) --------------------

async function titleFor(name) {
  const titles = JSON.parse(await readFile(join(SITE, 'example_flowgraphs', 'titles.json'), 'utf8'));
  must(name in titles, `${name}: no entry in example_flowgraphs/titles.json -- rebuild site-starter first`);
  return titles[name];
}

async function main() {
  must(await stat(SITE).then(s => s.isDirectory()).catch(() => false),
    `missing ${SITE} -- run: node tools/make-site.mjs --variant starter`);

  // Both are torn down in the finally below, also after a failed must(): an open
  // server keeps node's event loop alive, and the next run gets EADDRINUSE.
  const server = await startServer();
  console.log(`serving ${SITE} at ${ORIGIN}`);
  const browser = await chromium.launch({ executablePath: CHROME_PATH, headless: true });

  try {
    const context = await browser.newContext({ viewport: { width: 360, height: 740 }, deviceScaleFactor: 2 });

    await mkdir(join(OUT, 'posters'), { recursive: true });
    const flowgraphs = {};
    for (const name of STARTER_FLOWGRAPHS) {
      process.stdout.write(`${name} ... `);
      const { png, consoleErrors, widgetCount } = await captureCrop(context, name);
      must(!consoleErrors.length, `${name}: page error(s) while capturing: ${consoleErrors.join('; ')}`);
      const { buffer, width, height } = await toWebp(browser, png);
      must(buffer.length <= MAX_POSTER_BYTES,
        `${name}: poster is ${buffer.length} bytes even at the lowest quality tried (limit ${MAX_POSTER_BYTES})`);
      const posterFile = name.replace(/\//g, '_') + '.webp';
      await writeFile(join(OUT, 'posters', posterFile), buffer);
      flowgraphs[name] = { title: await titleFor(name), poster: posterFile, width, height };
      console.log(`${widgetCount} plot(s), ${(buffer.length / 1000).toFixed(1)} KB, ${width}x${height}`);
    }

    await writeFile(join(OUT, 'flowgraphs.json'), JSON.stringify(flowgraphs, null, 2));
    console.log(`\n${OUT}/flowgraphs.json: ${Object.keys(flowgraphs).length} flowgraphs`);
    console.log(`${OUT}/posters/: ${(await readdir(join(OUT, 'posters'))).length} files`);
  } finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
}

main().then(
  () => process.exit(0),
  err => { console.error(err); process.exit(1); },
);

// Plots on a phone: picture layers (fosphor/spectrum/map overlays) scroll with
// the page instead of staying glued to the viewport, and pinch-to-zoom/double-
// tap-to-enlarge work on the Qt plots. Runs against tests/phone.mjs's live-
// patching server, so it always sees the current source, not a build.
//
//   node tests/plots-touch.mjs
//
// Takes about a minute: one flowgraph with a picture layer and a Qt plot
// (digital/welcome_example -- the editor's own default), one with a map
// (gr-adsb).
import { start, phone } from './phone.mjs';

const PORT = +(process.env.PLOTS_TOUCH_PORT ?? 8331);
let failed = 0;
function check(name, ok, detail) {
  console.log((ok ? 'ok  ' : 'FAIL') + ' - ' + name + (detail !== undefined ? ': ' + JSON.stringify(detail) : ''));
  if (!ok) failed++;
}
// The one console message that is unrelated to any of these patches: headless
// Chrome's software WebGPU losing its device under load. Any other page error
// or console error fails the run.
const BENIGN = /WebGPU device lost/;

async function run() {
  const { browser, base, stop } = await start({ port: PORT });
  try {
    // ---- digital/welcome_example: fosphor picture layer + Qt plots ----
    const page = await phone(browser, {});
    await page.goto(base + '/?embed=1&run=1&zoom=fit#example=digital/welcome_example');
    await page.waitForFunction(() => document.getElementById('runFrame')?.contentWindow?.__grstats, null, { timeout: 25000 });
    await page.waitForTimeout(2500);
    const frame = page.frames().find(f => f.url().includes('runner.html'));
    const frameBox = await (await page.$('#runFrame')).boundingBox();

    // The hint mentions all three gestures, under its storage key.
    const hintText = await frame.evaluate(() => document.body.innerText);
    check('hint text updated', hintText.includes('Pinch to zoom, double-tap to enlarge, hold for options'));
    const hintKey = await frame.evaluate(() => ({ old: localStorage.getItem('grHoldHintShown'), now: localStorage.getItem('grTouchHintShown') }));
    check('hint uses a new localStorage key', hintKey.now === '1');

    // The fosphor overlay is position:absolute (scrolls with the page), not
    // fixed (glued to the viewport).
    const fosphorPos = await frame.evaluate(() => { const el = document.querySelector('.gr-fosphor-webgpu'); return el && getComputedStyle(el).position; });
    check('fosphor canvas is position:absolute', fosphorPos === 'absolute', fosphorPos);

    // A one-finger swipe starting on the fosphor canvas scrolls the page.
    const before = await frame.evaluate(() => document.scrollingElement.scrollTop);
    await page.swipe(frameBox.x + 180, frameBox.y + 300, frameBox.x + 180, frameBox.y + 100);
    await page.waitForTimeout(300);
    const after = await frame.evaluate(() => document.scrollingElement.scrollTop);
    check('one-finger swipe on the picture layer scrolls the page', after > before, { before, after });
    // And the overlay itself stayed where the page put it (no longer glued).
    const fosphorRectAfter = await frame.evaluate(() => { const el = document.querySelector('.gr-fosphor-webgpu'); const r = el.getBoundingClientRect(); return { top: Math.round(r.top) }; });
    check('fosphor canvas moved with the scroll, not stuck in place', fosphorRectAfter.top < 0, fosphorRectAfter);

    await frame.evaluate(() => scrollTo(0, 0));
    await page.waitForTimeout(300);

    // Pinch-to-zoom on the constellation plot really changes the
    // zoom (checked by a real pixel change over the plot's own area, which only
    // a real zoom, not a no-op gesture, produces).
    await frame.evaluate(() => scrollTo(0, 376));
    await page.waitForTimeout(300);
    const rect = await frame.evaluate(() => (window.__grGuiLayout.widgets.find(w => w.name === 'constellation')).rect);
    const scrollTop = await frame.evaluate(() => document.scrollingElement.scrollTop);
    const cx = frameBox.x + rect.x + rect.width / 2, cy = frameBox.y + (rect.y - scrollTop) + rect.height / 2;
    const before1 = await page.screenshot({ clip: { x: cx - 80, y: cy - 80, width: 160, height: 160 } });
    await diagPinch(page, cx, cy, 20, 110);
    await page.waitForTimeout(400);
    const after1 = await page.screenshot({ clip: { x: cx - 80, y: cy - 80, width: 160, height: 160 } });
    check('pinch open changed the plot (zoomed in)', !before1.equals(after1));
    await diagPinch(page, cx, cy, 110, 20);
    await page.waitForTimeout(400);

    // Double-tap enlarges a plot to the visible area, and a second
    // double-tap on it restores the exact previous layout and scroll spot.
    const heightBefore = rect.height;
    await page.doubleTap(cx, cy);
    await page.waitForTimeout(500);
    const heightEnlarged = await frame.evaluate(() => (window.__grGuiLayout.widgets.find(w => w.name === 'constellation')).rect.height);
    check('double-tap enlarges the plot', heightEnlarged > heightBefore, { heightBefore, heightEnlarged });
    await page.doubleTap(frameBox.x + 180, frameBox.y + 60);
    await page.waitForTimeout(500);
    const heightRestored = await frame.evaluate(() => (window.__grGuiLayout.widgets.find(w => w.name === 'constellation')).rect.height);
    const scrollRestored = await frame.evaluate(() => document.scrollingElement.scrollTop);
    check('a second double-tap restores the plot', heightRestored === heightBefore, { heightBefore, heightRestored });
    check('...and the scroll position it had', scrollRestored === scrollTop, { scrollTop, scrollRestored });

    const problems1 = page.problems.filter(p => !BENIGN.test(p));
    check('no unexpected page errors (welcome_example)', problems1.length === 0, problems1);
    await page.close();

    // ---- gr-adsb/adsb_recording: the map picture layer ----
    const page2 = await phone(browser, {});
    await page2.goto(base + '/?embed=1&run=1&zoom=fit#example=gr-adsb/adsb_recording');
    await page2.waitForFunction(() => document.getElementById('runFrame')?.contentWindow?.__grstats, null, { timeout: 25000 });
    await page2.waitForTimeout(2500);
    const frame2 = page2.frames().find(f => f.url().includes('runner.html'));
    const frameBox2 = await (await page2.$('#runFrame')).boundingBox();

    const mapPos = await frame2.evaluate(() => { const el = document.querySelector('.gr-adsb-map'); return el && getComputedStyle(el).position; });
    check('map overlay is position:absolute', mapPos === 'absolute', mapPos);

    const sideways = await frame2.evaluate(() => document.scrollingElement.scrollWidth <= innerWidth);
    check('no sideways scroll at 360px', sideways);

    const scrollBefore2 = await frame2.evaluate(() => document.scrollingElement.scrollTop);
    await page2.swipe(frameBox2.x + 180, frameBox2.y + 300, frameBox2.x + 180, frameBox2.y + 120);
    await page2.waitForTimeout(300);
    const scrollAfter2 = await frame2.evaluate(() => document.scrollingElement.scrollTop);
    check('one-finger swipe on the map scrolls the page', scrollAfter2 > scrollBefore2, { scrollBefore2, scrollAfter2 });

    const problems2 = page2.problems.filter(p => !BENIGN.test(p));
    check('no unexpected page errors (adsb_recording)', problems2.length === 0, problems2);
    await page2.close();
  } finally {
    await stop();
  }
}

/** Two fingers moving apart (or together) along a diagonal, the way real fingers pinch. */
async function diagPinch(page, x, y, fromHalf, toHalf) {
  const d = Math.SQRT1_2;
  const at = half => [[x - half * d, y - half * d], [x + half * d, y + half * d]];
  await page.touch('touchStart', [at(fromHalf)[0]]);
  await page.touch('touchStart', at(fromHalf));
  for (let i = 1; i <= 15; i++) {
    await page.touch('touchMove', at(fromHalf + (toHalf - fromHalf) * i / 15));
    await page.waitForTimeout(16);
  }
  await page.touch('touchEnd', []);
  await page.waitForTimeout(100);
}

await run();
console.log(failed ? `\n${failed} check(s) FAILED` : '\nall checks passed');
process.exitCode = failed ? 1 : 0;

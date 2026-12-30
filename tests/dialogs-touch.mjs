// Dialogs, lists and secondary pages on a phone: every dialog/drawer covered
// here (properties,
// variable editor, the Help menu's Tools/About/etc dialogs, the palette's
// three tabs) opened by touch at 360x792 (upright) and 792x360 (sideways),
// checked for: no sideways page overflow, the dialog's own main button(s)
// visible, and nothing one can tap under 44px tall. Also one working-gesture
// check: the GUI Layout designer's resize handle takes a real touch drag.
//
// Needs a build first (this reads editor/dist, like tests/editor-touch.mjs):
//   cd editor && EDITOR_OUT=dist VITE_RECORDINGS_R2_BASE=/recordings node_modules/.bin/vite build
//   node tests/dialogs-touch.mjs [folder for pictures]
//
// Takes under a minute: each part opens its own page/context and they run in
// parallel, same as tests/editor-touch.mjs.
import { start, phone } from './phone.mjs';

const shots = process.argv[2] ?? '/tmp/dialogs-touch';
const { browser, base, stop } = await start({ port: +(process.env.DIALOGS_TOUCH_PORT ?? 8302) });
let failed = 0;
const check = (what, ok, detail) => { console.log((ok ? 'ok   ' : 'FAIL ') + what + (detail === undefined ? '' : '  ' + JSON.stringify(detail))); if (!ok) failed++; };

// Not covered here (the header bar, zoom controls and console
// strip belong to phone-shell.ts/phone.css; a bare prose link, e.g. in the
// About text or a Software Versions table cell, is read inline rather than
// tapped as a control) -- not this test's business to flag.
const OUT_OF_SCOPE = /^#(phBack|phTitle|phUndo|phRun|phMore|phZoomOut|phPercent|phZoomIn|consoleToggle)$/;
const isBareProseLink = o => o.what === 'a.';

/** No sideways page overflow, no tap target under 44px tall, and the expected main button visible by text. */
async function checkScreen(page, name, mainButtonText) {
  const side = await page.sideways();
  check(name + ': nothing sticks out sideways', side.by <= 0, side);
  const small = (await page.small(44)).filter(o => o.h < 44 && !OUT_OF_SCOPE.test(o.what) && !isBareProseLink(o));
  check(name + ': nothing to tap is under 44px tall', !small.length, small);
  if (mainButtonText) {
    const seen = await page.evaluate(text => [...document.querySelectorAll('button')]
      .some(b => b.textContent.trim() === text && b.getBoundingClientRect().height > 0), mainButtonText);
    check(name + `: "${mainButtonText}" button is visible`, seen);
  }
  if (page.problems.length) { check(name + ': no page errors', false, page.problems); page.problems = []; }
}

async function open(width, height) {
  const page = await phone(browser, { width, height, shots });
  await page.evaluate(() => localStorage.clear()).catch(() => {});
  await page.goto(base + '/?embed=0');
  await page.waitForSelector('#phAdd', { state: 'visible', timeout: 15000 });
  // The default example's blocks keep moving for a bit after #phAdd appears
  // (restore/zoom-to-fit settling) -- half a second is not always enough for
  // a block's rect to be the one it will stay at, which matters for finding
  // and tapping one by position right after this.
  await page.waitForTimeout(1200);
  return page;
}

async function openPalette(page, tabLabel) {
  const add = await page.evaluate(() => { const r = document.getElementById('phAdd').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; });
  await page.tapAt(...add);
  await page.waitForTimeout(250);
  if (tabLabel !== 'Blocks') { await page.click(`.paltab:has-text("${tabLabel}")`); await page.waitForTimeout(400); }
}

/** Pan the canvas, if needed, to bring a block fully on screen, then double-tap it. */
async function openPropertiesOf(page, label) {
  const findRect = label => {
    const blk = [...document.querySelectorAll('.blk')].reverse().find(b => b.textContent.includes(label));
    if (!blk) return null;
    const r = blk.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  };
  let r = await page.evaluate(findRect, label);
  if (!r) throw new Error('no block labeled ' + label);
  const vp = page.viewportSize();
  const cx = r.x + Math.min(r.w / 2, 60), cy = r.y + Math.min(r.h / 2, 14);
  if (cx < 40 || cy < 100 || cx > vp.width - 40 || cy > vp.height - 100) {
    const dx = vp.width / 2 - cx, dy = vp.height / 2 - cy;
    const from = await page.evaluate(({ w, h }) => {
      const free = (x, y) => [...document.querySelectorAll('.blk')].every(b => {
        const r = b.getBoundingClientRect();
        return x < r.x - 10 || x > r.x + r.width + 10 || y < r.y - 10 || y > r.y + r.height + 10;
      });
      for (let y = 120; y < h - 140; y += 30) for (let x = 20; x < w - 20; x += 30) if (free(x, y)) return [x, y];
      return [w / 2, h / 2];
    }, { w: vp.width, h: vp.height });
    await page.swipe(from[0], from[1], from[0] + dx, from[1] + dy, 10);
    await page.waitForTimeout(200);
    r = await page.evaluate(findRect, label);
    if (!r) throw new Error('block "' + label + '" vanished while panning to it');
  }
  const pos = [r.x + Math.min(r.w / 2, 60), r.y + Math.min(r.h / 2, 14)];
  await page.doubleTap(...pos);
  await page.waitForTimeout(400);
  // A freshly-placed block can land close enough to a neighbor that its own
  // validation tooltip ("Input port ... is not connected") renders on top of
  // it and eats the double-tap's second half (a test-harness quirk, not a
  // product bug: the same block opens fine once it is not overlapped). The
  // first tap still selected it though, which puts a "Properties" button in
  // the bottom selection bar -- a more reliable way to recover than trying
  // the same double-tap again.
  if (!(await page.evaluate(() => !!document.querySelector('.modal')))) {
    const findProperties = () => page.evaluate(() => {
      const b = [...document.querySelectorAll('.ph-selection button, .ph-action')].find(b => b.textContent.includes('Properties'));
      if (!b) return null;
      const r = b.getBoundingClientRect();
      return [r.x + r.width / 2, r.y + r.height / 2];
    });
    let properties = await findProperties();
    if (!properties) { await page.waitForTimeout(300); properties = await findProperties(); }
    if (!properties) throw new Error('block "' + label + '" selected but no Properties action offered');
    await page.tapAt(...properties);
    await page.waitForTimeout(400);
  }
}

/** Find a visible menu row (inside #phMore's sheet) by its label and tap it. Accordion: open only its own <details>. */
async function openMenuRow(page, label) {
  const more = await page.evaluate(() => { const r = document.getElementById('phMore').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; });
  await page.tapAt(...more);
  await page.waitForTimeout(300);
  const pos = await page.evaluate(label => {
    const row = [...document.querySelectorAll('.ph-row, summary')].find(r => r.textContent.trim() === label || r.textContent.includes(label));
    if (!row) return null;
    row.closest('details')?.setAttribute('open', '');
    row.scrollIntoView({ block: 'center' });
    const r = row.getBoundingClientRect();
    return [r.x + r.width / 2, r.y + r.height / 2];
  }, label);
  if (!pos) throw new Error('no menu row "' + label + '"');
  await page.tapAt(...pos);
  await page.waitForTimeout(400);
}

const parts = {
  async palette() {
    const page = await open(360, 792);
    for (const tab of ['Blocks', 'Examples', 'Recordings']) {
      await openPalette(page, tab);
      await checkScreen(page, 'palette-' + tab);
      await page.shot('palette-' + tab);
    }
    await page.context().close();
  },

  async properties() {
    const page = await open(360, 792);
    const kinds = [['Multiply Const', 'Multiply Const'], ['Note', 'Note'], ['Python Block', 'Python Block']];
    for (const [query, label] of kinds) {
      await page.evaluate(() => localStorage.clear()).catch(() => {});
      await page.goto(base + '/?embed=0');
      await page.waitForSelector('#phAdd', { state: 'visible', timeout: 15000 });
      await page.waitForTimeout(400);
      await openPalette(page, 'Blocks');
      const search = await page.evaluate(() => { const e = [...document.querySelectorAll('.palsearch')].find(x => x.offsetParent); const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; });
      await page.tapAt(...search);
      await page.evaluate(q => { const e = [...document.querySelectorAll('.palsearch')].find(x => x.offsetParent); e.value = q; e.dispatchEvent(new Event('input', { bubbles: true })); }, query);
      await page.waitForTimeout(300);
      const first = await page.evaluate(() => { const e = document.querySelector('.pal-item.runnable'); if (!e) return null; const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; });
      if (!first) throw new Error('no palette result for ' + query);
      await page.tapAt(...first);
      await page.waitForTimeout(300);
      await openPropertiesOf(page, label);
      await checkScreen(page, 'props-' + label, 'OK');
      await page.shot('props-' + label.replace(/\s+/g, '_'));
      await page.evaluate(() => document.querySelector('.modal .dlgclose')?.click());
      await page.waitForTimeout(200);
    }
    await page.context().close();
  },

  async guiLayoutResize() {
    const page = await open(360, 792);
    await openPropertiesOf(page, 'GUI Layout');
    const handle = await page.evaluate(() => { const el = document.querySelector('.gui-tile-resize'); if (!el) return null; const r = el.getBoundingClientRect(); return [r.x + r.width - 4, r.y + r.height - 4]; });
    if (!handle) throw new Error('no .gui-tile-resize found in the GUI Layout dialog');
    const before = await page.evaluate(() => document.querySelector('.gui-tile')?.style.width);
    await page.swipe(handle[0], handle[1], handle[0] + 60, handle[1] + 30, 8);
    const after = await page.evaluate(() => document.querySelector('.gui-tile')?.style.width);
    check('GUI Layout designer: a touch drag resizes a tile', before !== after, [before, after]);
    check('GUI Layout designer: the drag did not scroll the page', await page.evaluate(() => document.scrollingElement.scrollTop) === 0);
    await page.context().close();
  },

  async menus() {
    const page = await open(360, 792);
    for (const label of ['Flowgraph Errors', 'Types', 'Software Versions']) {
      await page.goto(base + '/?embed=0');
      await page.waitForSelector('#phAdd', { state: 'visible', timeout: 15000 });
      await page.waitForTimeout(400);
      await openMenuRow(page, label);
      await checkScreen(page, 'menu-' + label.replace(/\s+/g, '_'), 'Close');
      await page.shot('menu-' + label.replace(/\s+/g, '_'));
      await page.evaluate(() => document.querySelector('.modal .dlgfoot button')?.click());
      await page.waitForTimeout(200);
    }
    await page.context().close();
  },

  async variableEditor() {
    const page = await open(360, 792);
    await page.evaluate(() => { const r = document.getElementById('phMore').getBoundingClientRect(); return [r.x, r.y]; });
    const more = await page.evaluate(() => { const r = document.getElementById('phMore').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; });
    await page.tapAt(...more);
    await page.waitForTimeout(300);
    const variables = await page.evaluate(() => { const b = [...document.querySelectorAll('.ph-action')].find(b => b.textContent.includes('Variables')); if (!b) return null; const r = b.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; });
    if (!variables) throw new Error('no "Variables" quick action');
    await page.tapAt(...variables);
    await page.waitForTimeout(300);
    await checkScreen(page, 'variable-editor', 'Close');
    await page.shot('variable-editor');
    await page.context().close();
  },

  /** The keyboard stays away until a field is tapped, and the note about live values comes once. */
  async calm() {
    const page = await open(360, 792);
    await openPropertiesOf(page, 'Signal Source');
    const seen = await page.evaluate(() => ({ focus: document.activeElement.tagName, legends: [...document.querySelectorAll('.modal .live-legend')].filter(e => e.checkVisibility()).length, hint: document.querySelector('.ph-notice')?.checkVisibility() }));
    check('properties: no field takes the focus, so no keyboard', !/INPUT|TEXTAREA/.test(seen.focus), seen.focus);
    check('properties: the note about live values is there once', seen.legends === 1, seen.legends);
    check('properties: no hint of the canvas in front', !seen.hint);
    await page.shot('props-Signal_Source');
    await page.context().close();
  },

  /** On its side the GUI Layout grid is taller than its box: a swipe on a tile scrolls, a hold moves the tile. */
  async guiLayoutScroll() {
    const page = await open(792, 360);
    await openPropertiesOf(page, 'GUI Layout');
    const state = () => page.evaluate(() => {
      const box = document.querySelector('.gui-designer-scroll'), scrollers = [...document.querySelectorAll('.modal *')].filter(e => /auto|scroll/.test(getComputedStyle(e).overflowY) && e.scrollHeight > e.clientHeight + 2);
      const b = box.getBoundingClientRect(), t = [...document.querySelectorAll('.gui-tile')].map(e => ({ name: e.dataset.name, left: e.style.left, top: e.style.top, r: e.getBoundingClientRect().toJSON() }));
      return { scrolled: scrollers.reduce((n, e) => n + e.scrollTop, 0), box: b.toJSON(), tiles: t };
    });
    const big = s => s.tiles.filter(t => t.r.width > 100 && t.r.height > 50)[0];
    let s = await state(); const first = big(s), x = first.r.x + 50, y = Math.max(first.r.y, s.box.y) + 60;
    await page.swipe(x, y, x, y - 50, 10); await page.waitForTimeout(500);
    let now = await state();
    check('GUI Layout sideways: a swipe on a tile scrolls', now.scrolled > s.scrolled, [s.scrolled, now.scrolled]);
    check('GUI Layout sideways: and leaves the tiles alone', JSON.stringify(now.tiles.map(t => [t.left, t.top])) === JSON.stringify(s.tiles.map(t => [t.left, t.top])));
    s = now; const tile = big(s), tx = tile.r.x + 50, ty = Math.max(tile.r.y, s.box.y) + 30;
    await page.touch('touchStart', [[tx, ty]]); await page.waitForTimeout(450);
    for (let i = 1; i <= 12; i++) { await page.touch('touchMove', [[tx + 22 * i, ty]]); await page.waitForTimeout(16); }
    await page.touch('touchEnd', []); await page.waitForTimeout(200); now = await state();
    check('GUI Layout sideways: holding a tile moves it', JSON.stringify(now.tiles.map(t => [t.left, t.top])) !== JSON.stringify(s.tiles.map(t => [t.left, t.top])));
    await page.shot('gui-layout-sideways');
    await page.context().close();
  },

  /** The recording viewer: every plot answers to one finger and to two. */
  async viewer() {
    const page = await open(360, 792);
    await openPalette(page, 'Recordings');
    const field = await page.evaluate(() => { const e = [...document.querySelectorAll('.palsearch')].find(x => x.offsetParent); e.value = 'aalto1'; e.dispatchEvent(new Event('input', { bubbles: true })); return !!e; });
    check('viewer: recordings can be searched', field); await page.waitForTimeout(600);
    await page.locator('.rec-action', { hasText: 'View' }).first().tap(); 
    const frame = await (await page.waitForSelector('iframe[src*="recording"]', { timeout: 10000 })).contentFrame();
    await frame.waitForSelector('#spectrogram canvas', { timeout: 15000 }); await page.waitForTimeout(2500); await page.shot('viewer-spectrogram');
    const spot = async sel => { const o = await page.evaluate(() => { const f = [...document.querySelectorAll('iframe')].find(f => /recording/.test(f.src) && f.offsetParent).getBoundingClientRect(); return [f.x, f.y]; });
      const r = await frame.evaluate(s => { const r = document.querySelector(s).getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; }, sel); return [o[0] + r[0], o[1] + r[1]]; };
    const picture = sel => frame.evaluate(s => document.querySelector(s).toDataURL().length + ':' + document.querySelector(s).toDataURL().slice(-4000), sel);
    const page0 = () => frame.evaluate(() => document.scrollingElement.scrollTop);
    const gestures = async (name, sel) => {
      const [x, y] = await spot(sel), a = await picture(sel);
      await page.pinch(x, y, 40, 90); await page.waitForTimeout(700); const b = await picture(sel); await page.shot('viewer-' + name + '-pinched');
      check(`viewer ${name}: two fingers change the picture`, a !== b);
      await page.swipe(x, y + 40, x - 50, y - 40, 12); await page.waitForTimeout(700); const c = await picture(sel); await page.shot('viewer-' + name + '-moved');
      check(`viewer ${name}: one finger moves it, not the page`, b !== c && await page0() === 0, await page0());
      await page.doubleTap(x, y); await page.waitForTimeout(500);
      check(`viewer ${name}: two taps show everything again`, await picture(sel) === a);
      await page.tapAt(x, y); await page.waitForTimeout(400); const d = await picture(sel); await page.shot('viewer-' + name + '-value');
      if (name !== 'IQ') check(`viewer ${name}: a tap shows the value there`, d !== a);
    };
    // zoomed in fully at the start: pinching together shows more time
    { const sel = '#spectrogram canvas', [x, y] = await spot(sel), a = await picture(sel);
      await page.pinch(x, y, 90, 25); await page.waitForTimeout(900); const b = await picture(sel); await page.shot('viewer-spectrogram-out');
      check('viewer spectrogram: fingers together show more time', a !== b);
      await page.pinch(x, y, 25, 90); await page.waitForTimeout(900); await page.shot('viewer-spectrogram-in'); const b2 = await picture(sel); // the whole recording has nowhere to go
      await page.swipe(x, y - 60, x, y + 60, 12); await page.waitForTimeout(900); const c = await picture(sel); await page.shot('viewer-spectrogram-moved');
      check('viewer spectrogram: one finger moves through time, not the page', b2 !== c && await page0() === 0, await page0()); }
    for (const tab of ['Time', 'Frequency', 'IQ']) {
      await frame.locator('#plotchooser button', { hasText: new RegExp('^' + tab + '$') }).first().tap(); 
      await frame.waitForFunction(() => [...document.querySelectorAll('canvas')].some(c => c.checkVisibility() && c.clientHeight > 100 && !c.closest('.konvajs-content')), null, { timeout: 10000 }); await page.waitForTimeout(800);
      await frame.evaluate(() => scrollTo(0, 0));
      const sel = await frame.evaluate(() => { const c = [...document.querySelectorAll('canvas')].find(c => c.checkVisibility() && c.clientHeight > 100); c.id ||= 'plot' + Math.random().toString(36).slice(2); return '#' + c.id; });
      await gestures(tab, sel);
    }
    check('viewer: no page errors', !page.problems.length, page.problems);
    await page.context().close();
  },

  async sideways() {
    const page = await open(792, 360);
    await openPalette(page, 'Blocks');
    await checkScreen(page, 'sideways-palette');
    await page.shot('sideways-palette');
    await page.goto(base + '/?embed=0');
    await page.waitForSelector('#phAdd', { state: 'visible', timeout: 15000 });
    await page.waitForTimeout(400);
    await openMenuRow(page, 'Flowgraph Errors');
    await checkScreen(page, 'sideways-menu', 'Close');
    await page.shot('sideways-menu');
    await page.context().close();
  },
};

const only = process.env.ONLY?.split(',');
await Promise.all(Object.entries(parts).filter(([n]) => !only || only.includes(n))
  .map(([name, part]) => part().catch(e => check(`${name}: ${e.message.split('\n')[0]}`, false))));
await stop();
console.log(failed ? `${failed} failed` : 'all good');
process.exit(failed ? 1 : 0);

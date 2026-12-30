// Fingers on the full editor, on a phone of 360 x 792 in desktop Chrome: pinch,
// pan, wires, moving, selecting, the menu, Run, full screen and Back.
//   node tests/editor-touch.mjs [folder for pictures]      (EDITOR_OUT=editor/dist)
import { start, phone } from './phone.mjs';
const shots = process.argv[2] ?? '/tmp/editor-touch', { browser, base, stop } = await start({ port: +(process.env.PORT ?? 8301) });
let failed = 0;
const check = (what, ok, detail = '') => { console.log((ok ? 'ok   ' : 'FAIL ') + what + (ok && !process.env.VERBOSE ? '' : '  ' + JSON.stringify(detail))); if (!ok) failed++; };
const near = (a, b, by) => Math.abs(a - b) <= by;

/** Blocks, ports and wires as they are on the screen. */
const look = page => page.evaluate(() => {
  const box = e => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, cx: r.x + r.width / 2, cy: r.y + r.height / 2 }; };
  const pane = document.querySelector('#canvasScroll');
  return {
    zoom: parseInt(document.querySelector('#phPercent').textContent), left: pane.scrollLeft, top: pane.scrollTop, pane: box(pane),
    blocks: [...document.querySelectorAll('#nodes .blk')].map(b => ({ title: b.querySelector('.title')?.textContent, sel: b.classList.contains('sel'), disabled: b.classList.contains('disabled'),
      ...box(b.querySelector('rect.body')), out: [...b.querySelectorAll('.port-out')].map(box), in: [...b.querySelectorAll('.port-in')].map(box) })),
    wires: document.querySelectorAll('#wires .wire-group').length, wireSel: !!document.querySelector('#wires .wire.sel'), connecting: !!document.querySelector('svg.wire-from-out, svg.wire-from-in'),
    bar: !!document.querySelector('.ph-selection')?.checkVisibility() && document.querySelector('.ph-selection').innerText, modal: document.querySelector('.modal .dlghead')?.textContent ?? null,
    sheet: document.querySelector('.ph-sheet-title')?.textContent ?? null, hint: document.querySelector('.ph-hint.shown')?.textContent ?? null, menu: !!document.querySelector('.ctxmenu'),
  };
});
const named = (s, t) => s.blocks.find(b => b.title?.startsWith(t));

async function open(width = 360, height = 792, more = {}, path = '/#example=filter/pulse_shaping_rrc_eye') {
  const page = await phone(browser, { width, height, shots, ...more });
  page.setDefaultTimeout(4000);
  await page.goto(base + path, { timeout: 20000 });
  await page.waitForFunction(() => !document.documentElement.classList.contains('app-bootstrapping') && document.querySelectorAll('#nodes .blk').length > 3);
  await page.waitForTimeout(1200);
  return page;
}

const parts = {
  async canvas() {
    const page = await open(), first = await look(page);
    await page.shot('01-open');
    check('a flowgraph opens small enough to read as a whole', first.zoom >= 45 && first.zoom < 100, first.zoom);
    const side = await page.sideways();
    check('nothing sticks out at the right', side.by <= 0 && !side.what.filter(w => !/svg|canvas|^g|rect|text|path|#nodes|#wires/i.test(w)).length, side);
    const small = await page.small(38);
    check('everything one can tap is big enough', !small.length, small);

    // Pinch: the place between the fingers stays between them.
    const near0 = named(first, 'Root') ?? first.blocks[2], at = { x: near0.cx, y: near0.cy };
    await page.pinch(at.x, at.y, 80, 200);
    const big = await look(page), near1 = big.blocks.find(b => b.title === near0.title);
    check('two fingers apart zoom in', near(big.zoom / first.zoom, 2.5, .15), [first.zoom, big.zoom]);
    check('and what is between them stays there', near(near1.cx, at.x, 3) && near(near1.cy, at.y, 3), [at, near1]);
    await page.shot('02-pinched');
    await page.pinch(180, 400, 240, 60);
    const less = await look(page);
    check('two fingers together zoom out', less.zoom < big.zoom / 2.5, [big.zoom, less.zoom]);
    await page.pinch(180, 400, 100, 180, -60, -80);
    const two = await look(page);
    check('two fingers also move it', two.zoom > less.zoom, two.zoom);
    await page.tapAt(...await page.evaluate(() => { const r = document.querySelector('#phPercent').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; }));
    const fit = await look(page);
    check('the percentage shows it all', fit.blocks.every(b => b.x + b.w < 361) && fit.left === 0, fit.zoom);

    // Pan, with a finger that starts on a block.
    await page.pinch(180, 400, 60, 180); await page.waitForTimeout(500);
    const before = await look(page), b = before.blocks.find(b => b.cx > 60 && b.cx < 300 && b.cy > 200 && b.cy < 650) ?? before.blocks[0];
    await page.swipe(b.cx, b.cy, b.cx - 50, b.cy - 90, 20); await page.waitForTimeout(700);
    const after = await look(page), moved = after.blocks.find(o => o.title === b.title);
    check('one finger pans, also from a block', (after.left > before.left || after.top > before.top) && after.blocks.every(o => !o.sel), [before.left, before.top, after.left, after.top]);
    check('and the block stays where it is in the flowgraph', near(moved.x + after.left, b.x + before.left, 1) && near(moved.y + after.top, b.y + before.top, 1), [b, moved]);
    check('no error on the page', !page.problems.length, page.problems);
    await page.context().close();
  },

  async blocks() {
    const page = await open();
    await page.pinch(120, 300, 80, 130); await page.waitForTimeout(300);
    let s = await look(page), b = s.blocks.find(b => b.out.length && b.cx > 40 && b.cx < 320 && b.cy > 130 && b.cy < 600), title = b.title;
    const now = async () => { s = await look(page); return s.blocks.find(o => o.title === title); };
    await page.tapAt(b.cx, b.cy); await page.waitForTimeout(300); b = await now();
    check('a tap selects a block and brings up its bar', b.sel && /Properties[^]*Duplicate[^]*Rotate[^]*Delete/.test(s.bar), s.bar);
    await page.shot('03-selected');
    const was = { x: b.x + s.left, y: b.y + s.top };
    await page.swipe(b.cx, b.cy, b.cx + 40, b.cy + 60, 20); b = await now();
    check('a finger on the selected block moves it', near(b.x + s.left - was.x, 40, 10) && near(b.y + s.top - was.y, 60, 10), [was, b]);
    await page.tapAt(...await middle(page, '#phUndo')); b = await now();
    check('Undo puts it back', near(b.x + s.left, was.x, 1) && near(b.y + s.top, was.y, 1), [was, b]);

    // Hold, then move, without selecting it first.
    const [x, y] = [b.cx, b.cy];
    await page.touch('touchStart', [[x, y]]); await page.waitForTimeout(600);
    for (let i = 1; i <= 10; i++) { await page.touch('touchMove', [[x + 3 * i, y + 5 * i]]); await page.waitForTimeout(16); }
    await page.touch('touchEnd', []); await page.waitForTimeout(150); b = await now();
    check('hold and move moves a block that was not selected', near(b.x + s.left - was.x, 30, 10) && near(b.y + s.top - was.y, 50, 10), [was, b]);
    await page.hold(b.cx, b.cy); await now();
    check('hold opens its menu', !!s.sheet && !s.menu, s.sheet); await page.shot('04-block-menu');
    check('Back closes the menu', await page.evaluate(() => __grBack()) && !(await look(page)).sheet);
    check('Back again lets go of the block', await page.evaluate(() => __grBack()) && !(await look(page)).bar);
    b = await now(); await page.doubleTap(b.cx, b.cy); await page.waitForTimeout(400); await now();
    check('a double tap opens the properties', !!s.modal, s.modal); await page.shot('05-properties');
    check('Back closes them', await page.evaluate(() => __grBack()) && !(await look(page)).modal);
    await page.evaluate(() => __grBack());
    check('and then Back is free to leave', await page.evaluate(() => __grBack()) === false);

    // Several.
    b = await now(); await page.tapAt(b.cx, b.cy); await page.waitForTimeout(100);
    await page.tap('.ph-selection-row button:last-child'); await page.waitForTimeout(200); await page.shot('06-more');
    await page.tap('.ph-row:has-text("Select several")'); await now();
    check('selecting several says what to do', /Tap blocks/.test(s.hint), s.hint);
    const other = s.blocks.find(o => o.title !== title && o.cx > 30 && o.cx < 330 && o.cy > 130 && o.cy < 560); await page.tapAt(other.cx, other.cy); await now();
    check('a tap adds a second block', s.blocks.filter(o => o.sel).length === 2 && /2 blocks/.test(s.bar), s.bar); await page.shot('07-several');
    const count = s.blocks.length;
    await page.tap('.ph-action:has-text("Duplicate")'); await now();
    check('Duplicate makes two more', s.blocks.length === count + 2, [count, s.blocks.length]);
    await page.tap('#phUndo'); await page.evaluate(() => __grBack()); await now();
    check('Back ends it', !s.hint && !s.bar, [s.hint, s.bar]);
    check('no error on the page', !page.problems.length, page.problems);
    await page.context().close();
  },

  async wires() {
    const page = await open();
    let s = await look(page);
    const wires = s.wires, from = s.blocks.find(b => b.out.length && b.x > 5 && b.x + b.w < 340 && b.cy > 130 && b.cy < 600), to = s.blocks.find(b => b.in.length && b !== from && b.title !== from.title && b.x > 5 && b.in[0].x > 60 && b.in[0].x < 290 && b.cy > 130 && b.cy < 620); // not at the edge, where the canvas moves along
    const wire = await page.evaluate(() => { for (const p of document.querySelectorAll('#wires .wire')) { const m = p.getPointAtLength(p.getTotalLength() / 2).matrixTransform(p.getScreenCTM()); if (m.x > 20 && m.x < 340 && m.y > 120 && m.y < 600 && !document.elementsFromPoint(m.x, m.y).some(e => e.closest('.blk'))) return [m.x, m.y]; } });
    await page.tapAt(wire[0], wire[1] + 6); s = await look(page);
    check('a tap beside a wire selects it, and nothing is deleted yet', s.wireSel && s.wires === wires && !s.menu && /Delete connection/.test(s.bar), s.bar); await page.shot('08-wire');
    await page.tap('.ph-action.danger'); s = await look(page);
    check('its bar deletes it', s.wires === wires - 1, [wires, s.wires]);
    await page.tap('#phUndo'); s = await look(page); check('Undo brings it back', s.wires === wires, s.wires);
    // Port to port, a finger's width beside both.
    const o = from.out[0], i = to.in[0];
    const count = await page.evaluate(() => document.querySelector('#log').textContent.split('→').length);
    await page.tapAt(o.cx, o.y - 9); s = await look(page);
    check('a tap beside a port starts a wire', s.connecting && /input/.test(s.hint), s.hint); await page.shot('09-connect');
    await page.tapAt(i.cx, i.y - 9); s = await look(page);
    check('a tap beside the other port ends it', !s.connecting && await page.evaluate(() => document.querySelector('#log').textContent.split('→').length) === count + 1, [s.connecting, i, count, await page.evaluate(() => document.querySelector('#log').textContent.slice(-300))]);
    await page.tap('#phUndo');
    await page.swipe(o.x + o.w + 5, o.cy + 3, i.x - 14, i.cy + 8, 20); s = await look(page);
    check('a finger draws a wire from port to port', !s.connecting && await page.evaluate(() => document.querySelector('#log').textContent.split('→').length) === count + 2);
    await page.tap('#phUndo');
    const o2 = (await look(page)).blocks.find(b => b.title === from.title).out[0]; // near the edge the canvas has moved along
    await page.tapAt(o2.cx, o2.cy); await page.tap('#phHintClose'); s = await look(page);
    check('the cross gives a wire up', !s.connecting && !s.hint, s.hint);
    // Empty canvas.
    const free = await page.evaluate(() => { for (let y = 620; y > 140; y -= 12) for (let x = 30; x < 330; x += 15) if (![[0, 0], [-22, 0], [22, 0], [0, -22], [0, 22]].some(([a, b]) => document.elementsFromPoint(x + a, y + b).some(e => e.closest('.blk, .wire-group, button')))) return [x, y]; });
    await page.hold(...free); s = await look(page);
    check('hold on empty canvas offers to add a block', s.sheet === 'Here on the canvas', [free, s.sheet, s.bar, s.hint, s.modal, s.connecting]); await page.shot('10-canvas-menu');
    await page.evaluate(() => __grBack());
    check('no error on the page', !page.problems.length, page.problems);
    await page.context().close();
  },

  async run() {
    const page = await open();
    await page.tap('#phMore'); await page.waitForTimeout(250); await page.shot('11-menu');
    await page.tap('.ph-sheet summary:has-text("View")'); await page.waitForTimeout(200); await page.shot('12-menu-view');
    const side = await page.sideways(); check('the menu fits the width', !side.what.some(w => /ph-/.test(w)), side);
    await page.evaluate(() => __grBack());
    await page.tap('#phAdd'); await page.waitForTimeout(400); await page.shot('13-blocks');
    await page.evaluate(() => __grBack());
    await page.tap('#phRun'); await page.waitForTimeout(500); await page.shot('14-run-question');
    const go = page.locator('.modal button:has-text("Run")'); if (await go.count()) await go.first().click();
    await page.waitForFunction(() => document.documentElement.classList.contains('ph-running'), null, { timeout: 30000 });
    await page.waitForTimeout(7000); await page.shot('15-plots');
    const at = await page.evaluate(() => { const r = document.querySelector('#runFrame').getBoundingClientRect(); return { top: r.top, height: r.height, share: r.height / innerHeight }; });
    check('the plots get almost the whole screen', at.share > .85, at);
    await page.tap('#phTab-editor'); await page.waitForTimeout(200); await page.shot('16-graph-while-running');
    check('Flowgraph shows the canvas while it runs', await page.evaluate(() => !document.querySelector('#editorPane').hidden && document.documentElement.classList.contains('ph-running')));
    await page.tap('#phTab-qtgui'); await page.tap('#phFull'); await page.waitForTimeout(600); await page.shot('17-full');
    check('full screen leaves nothing but the plots', await page.evaluate(() => document.querySelector('#runFrame').getBoundingClientRect().height >= innerHeight - 1), await page.evaluate(() => [document.querySelector('#runFrame').getBoundingClientRect().height, innerHeight]));
    check('Back leaves full screen, not the page', await page.evaluate(() => __grBack()) && await page.evaluate(() => !document.documentElement.classList.contains('ph-full')));
    check('Back goes from the plots to the flowgraph', await page.evaluate(() => __grBack()) && await page.evaluate(() => !document.querySelector('#editorPane').hidden));
    await page.tap('#phRun'); await page.waitForTimeout(500);
    check('Stop stops it', await page.evaluate(() => !document.documentElement.classList.contains('ph-running') && !document.querySelector('#editorPane').hidden));
    check('no error on the page', !page.problems.length, page.problems);
    await page.context().close();
  },

  async sideways() {
    const page = await open(792, 360, { insets: { left: 32, right: 0, top: 0, bottom: 16 } });
    await page.shot('18-sideways');
    const s = await look(page); check('sideways the canvas keeps most of the height', s.pane.h > 360 * .65, s.pane);
    const b = s.blocks.find(b => b.cx > 60 && b.cx < 700 && b.cy > 60 && b.cy < 260); await page.tapAt(b.cx, b.cy); await page.waitForTimeout(300); await page.shot('19-sideways-selected');
    await page.evaluate(() => __grBack()); await page.tap('#phMore'); await page.waitForTimeout(250); await page.shot('20-sideways-menu');
    check('no error on the page', !page.problems.length, page.problems);
    await page.context().close();
  },

  /** This example opens with the editor: its plots must not be a tiny window. */
  async welcome() {
    for (const [w, h, name] of [[360, 792, 'up'], [792, 360, 'side']]) {
      const page = await open(w, h, {}, '/#example=digital/welcome_example');
      await page.evaluate(() => localStorage.removeItem('gnuradio-offline.canvas-gestures-shown')); await page.reload(); await page.waitForTimeout(2500);
      const hint = () => page.evaluate(() => document.querySelector('.ph-notice').classList.contains('shown'));
      check(`${name}: the gestures are explained once`, await hint());
      await page.tap('#phRun'); await page.waitForTimeout(300); check(`${name}: Run takes the explanation away`, !await hint());
      await page.waitForTimeout(7000);
      const tiles = await page.evaluate(() => { const g = document.querySelector('#runFrame').contentWindow.__grGuiLayout; return g.widgets.map(t => ({ id: t.id, share: t.w / g.columns })); });
      const wide = tiles.filter(t => t.share * w >= (/range/.test(t.id) ? 280 : 240)).length;
      check(`${name}: every slider and plot is wide enough`, tiles.length === 6 && wide === 6 && tiles.some(t => /fosphor/.test(t.id)), tiles);
      const top = () => page.evaluate(() => document.querySelector('#runFrame').contentWindow.document.scrollingElement.scrollTop);
      await page.swipe(w * .3, h * .7, w * .3, h * .3, 15); await page.waitForTimeout(500);
      check(`${name}: a swipe on the spectrum scrolls the plots`, await top() > 60, await top()); await page.shot('30-welcome-' + name);
      await page.context().close();
    }
  },

  /** From nothing to a running flowgraph, with fingers only. */
  async build() {
    const page = await open();
    await page.tap('#phMore'); await page.tap('.ph-quick .ph-action:has-text("New")'); await page.waitForTimeout(300);
    const add = async (word, exact) => {
      await page.tap('#phAdd'); await page.waitForTimeout(300);
      await page.tap('#palette .palsearch'); await page.fill('#palette .palsearch', word); await page.waitForTimeout(300);
      if (word === 'Signal Source') await page.shot('24-search');
      await page.locator('#palette .pal-item', { hasText: exact }).first().tap(); await page.waitForTimeout(400);
      const s = await look(page), b = s.blocks.find(b => b.sel);
      check(`${word}: a tap in the list puts it on the canvas, in view and selected`, !!b && b.x > -1 && b.cy > 90 && b.cy < 640 && await page.evaluate(() => document.querySelector('#app').classList.contains('hide-palette')), [b, s.bar]);
      return b;
    };
    const move = async (b, x, y) => { await page.swipe(b.cx, b.cy, x, y, 20); await page.waitForTimeout(100); };
    await page.shot('25-new');
    await move(await add('Signal Source', /^\W*Signal Source\W*$/), 110, 260);
    await move(await add('Throttle', /^\W*Throttle\W*$/), 110, 420);
    await move(await add('QT GUI Time Sink', /^\W*QT GUI Time Sink\W*$/), 110, 560);
    await page.tap('#phPercent'); await page.waitForTimeout(200); await page.shot('26-three-blocks');
    let s = await look(page); const port = (t, k) => named(s, t)[k][0], end = p => [p.cx, p.cy];
    await page.tapAt(...end(port('Signal', 'out'))); await page.tapAt(...end(port('Throttle', 'in')));
    await page.swipe(...end(port('Throttle', 'out')), ...end(port('QT GUI Time', 'in')), 20); s = await look(page);
    check('both wires are there', s.wires === 2, s.wires); await page.shot('27-wired');
    const src = named(s, 'Signal'); await page.doubleTap(src.cx, src.cy); await page.waitForTimeout(400);
    const freq = page.locator('.dlgrow', { hasText: 'Frequency' }).locator('input').first();
    await freq.tap(); await freq.fill('2000'); await page.shot('28-frequency');
    await page.tap('.modal .dlgfoot button:has-text("OK")'); await page.waitForTimeout(200);
    check('a changed value stands on the block', await page.evaluate(() => /2k|2000/.test([...document.querySelectorAll('#nodes .blk')].find(b => /Signal/.test(b.textContent)).textContent)));
    await page.tap('#phRun'); await page.waitForFunction(() => document.documentElement.classList.contains('ph-running'), null, { timeout: 30000 });
    await page.waitForTimeout(6000); await page.shot('29-own-flowgraph-runs');
    check('no error on the page', !page.problems.length, page.problems);
    await page.context().close();
  },

  /** A wide window and a mouse: upstream's own editor, unchanged. */
  async mouse() {
    const page = await (await browser.newContext({ viewport: { width: 1600, height: 1100 } })).newPage(), problems = [];
    page.setDefaultTimeout(4000); page.on('pageerror', e => problems.push(e.message));
    await page.goto(base + '/#example=filter/pulse_shaping_rrc_eye', { timeout: 20000 });
    await page.waitForFunction(() => !document.documentElement.classList.contains('app-bootstrapping') && document.querySelectorAll('#nodes .blk').length > 3);
    await page.waitForTimeout(1200);
    check('a wide window shows nothing of the phone', await page.evaluate(() => ![...document.querySelectorAll('[class^="ph-"], [id^="ph"]')].some(e => e.checkVisibility()) && document.querySelector('#toolbar').checkVisibility()),
      await page.evaluate(() => [...document.querySelectorAll('[class^="ph-"], [id^="ph"]')].filter(e => e.checkVisibility()).map(e => e.id || e.className)));
    let s = await look(page); const p = s.pane, free = o => o.x > p.x && o.x + o.w < p.x + p.w - 60 && o.y > p.y && o.y + o.h < p.y + p.h - 70;
    const b = s.blocks.find(o => free(o) && o.out.length && s.blocks.filter(q => q.title === o.title).length === 1);
    const drag = async (x, y, X, Y) => { await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move((x + X) / 2, (y + Y) / 2, { steps: 4 }); await page.mouse.move(X, Y, { steps: 4 }); await page.mouse.up(); await page.waitForTimeout(100); };
    await drag(b.cx, b.cy, b.cx + 40, b.cy + 50); s = await look(page);
    const m = s.blocks.find(o => o.title === b.title); check('the mouse drags a block', near(m.x - b.x, 40, 10) && near(m.y - b.y, 50, 10) && m.sel, [b, m]);
    await page.keyboard.press('Control+z'); s = await look(page); check('Ctrl+Z undoes it', near(s.blocks.find(o => o.title === b.title).x, b.x, 1));
    const spot = await page.evaluate(({ x, y, w, h }) => { for (let Y = y + h - 40; Y > y; Y -= 10) for (let X = x + w - 40; X > x; X -= 10) if (document.elementFromPoint(X, Y)?.id === 'svg') return [X, Y]; }, p);
    await drag(...spot, p.x + 20, p.y + 20); s = await look(page);
    check('the mouse draws a selection box', s.blocks.filter(o => o.sel).length > 2, s.blocks.filter(o => o.sel).length);
    const seen = q => q.cx > p.x + 20 && q.cx < p.x + p.w - 20 && q.cy > p.y + 20 && q.cy < p.y + p.h - 70, arrows = () => page.evaluate(() => document.querySelector('#log').textContent.split('→').length), n = await arrows();
    const from = s.blocks.find(o => free(o) && o.out.some(seen)), to = s.blocks.flatMap(o => o === from ? [] : o.in).find(seen);
    await drag(from.out[0].cx, from.out[0].cy, to.cx, to.cy); check('the mouse draws a wire', await arrows() === n + 1, [n, await arrows(), from, to]);
    await page.mouse.dblclick(from.cx, from.cy); check('a double click opens the properties', !!(await look(page)).modal);
    check('no error on the page', !problems.length, problems);
    await page.screenshot({ path: shots + '/23-desktop.png' }); await page.context().close();
  },

  async embed() {
    const page = await open(360, 792, {}, '/?embed=1&zoom=fit#example=filter/pulse_shaping_rrc_eye'), s0 = await look(page);
    await page.shot('21-embed');
    await page.pinch(180, 300, 60, 150); const s = await look(page);
    check('the short view zooms with two fingers too', s.zoom > 2 * s0.zoom, [s0.zoom, s.zoom]);
    check('and Back leaves it at once', await page.evaluate(() => __grBack()) === false);
    await page.tap('#phPercent'); await page.waitForTimeout(200);
    const b = (await look(page)).blocks.find(b => b.cx > 30 && b.cx < 330 && b.cy > 100 && b.cy < 600); await page.doubleTap(b.cx, b.cy); await page.waitForTimeout(300);
    check('a double tap shows what a block is set to', !!(await look(page)).modal); await page.shot('22-embed-properties');
    check('Back closes that first', await page.evaluate(() => __grBack()) && !(await look(page)).modal);
    check('no error on the page', !page.problems.length, page.problems);
    await page.context().close();
  },
};
const middle = (page, sel) => page.evaluate(sel => { const r = document.querySelector(sel).getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; }, sel);

const only = process.env.ONLY?.split(',');
await Promise.all(Object.entries(parts).filter(([n]) => !only || only.includes(n)).map(([name, part]) => part().catch(e => check(`${name}: ${e.message.split('\n')[0]}`, false, e.stack?.split('\n').find(l => l.includes('editor-touch'))))));
await stop();
console.log(failed ? `${failed} failed` : 'all good');
process.exit(failed ? 1 : 0);

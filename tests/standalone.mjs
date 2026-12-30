#!/usr/bin/env node
// The standalone app as a person uses it, on an emulator with the network off: the start page, examples
// beyond the starter flowgraphs, the editor with saving and opening a file, turning the phone, dark mode, and what
// Android does when memory runs out. tests/emulator.mjs covers the starter flowgraphs in depth.
//
//   node tests/standalone.mjs --serial emulator-5582 [--apk dist/gnuradio-offline-debug.apk]
//        [--checks start,examples,...] [--examples name,name] [--shots FOLDER]
//
// Needs the debug build: only that one lets a computer look inside. Changes settings, so never for a real phone.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { changed, decode, drawn } from './visible.mjs';

const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i > 0 ? process.argv[i + 1] : d; };
const SERIAL = arg('serial'), SHOTS = arg('shots');
if (!/^emulator-\d+$/.test(SERIAL ?? '')) { console.error('needs --serial emulator-XXXX'); process.exit(2); }
const ADB = join(process.env.ANDROID_HOME ?? join(process.env.HOME, 'Android/Sdk'), 'platform-tools/adb');
const APP = 'local.gnuradioworld.debug', ACTIVITY = APP + '/local.gnuradioworld.RadioActivity', PORT = 9371;
const SITE = 'https://appassets.androidplatform.net/';

const adb = (...a) => execFileSync(ADB, ['-s', SERIAL, ...a], { encoding: 'utf8', maxBuffer: 64e6, timeout: 120000 });
const sh = (cmd) => { try { return adb('shell', cmd); } catch (e) { return e.stdout ?? ''; } };
const png = () => execFileSync(ADB, ['-s', SERIAL, 'exec-out', 'screencap', '-p'], { maxBuffer: 64e6 });
const shot = (name) => { if (SHOTS) { mkdirSync(SHOTS, { recursive: true }); writeFileSync(join(SHOTS, name.replaceAll('/', '_') + '.png'), png()); } };
const pid = () => sh(`pidof ${APP}`).trim();
// The page has a process of its own. (pgrep would also find the shell that runs it.)
const pagePid = () => new RegExp(`^\\s*Isolated #\\d+: ProcessRecord\\{\\S+ (\\d+):${APP}:com\\.google\\.android\\.webview`, 'm').exec(sh('dumpsys activity processes'))?.[1] ?? '';
const front = () => /topResumedActivity=ActivityRecord\{\S+ \S+ (\S+)/.exec(sh('dumpsys activity activities'))?.[1] ?? '';
const back = () => sh('input keyevent 4');
async function until(fn, ms = 15000, every = 250) {
  for (const end = Date.now() + ms; ;) {
    let v; try { v = await fn(); } catch { v = null; }
    if (v || Date.now() > end) return v || null;
    await sleep(every);
  }
}
let bad = 0, all = 0;
const record = (name, ok, note = '') => { all++; if (!ok) bad++; console.log((ok ? 'ok    ' : 'FAIL  ') + name + (note === '' ? '' : ': ' + note)); };

class Page {
  static async attach() {
    const id = await until(pid, 20000);
    if (!id) throw new Error('the app is not running');
    if (!await until(() => sh('cat /proc/net/unix').includes('webview_devtools_remote_' + id), 20000)) throw new Error('no DevTools socket (not a debug build?)');
    adb('forward', 'tcp:' + PORT, 'localabstract:webview_devtools_remote_' + id);
    for (let i = 0; i < 4; i++) { // a page that is just being replaced can stay silent
      const t = await until(async () => (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find((x) => x.type === 'page' && x.url.startsWith(SITE)), 20000);
      if (!t) break;
      const p = new Page(); p.n = 0; p.wait = new Map(); p.outside = []; p.errors = [];
      p.ws = new WebSocket(t.webSocketDebuggerUrl);
      await new Promise((ok, no) => { p.ws.onopen = ok; p.ws.onerror = () => no(new Error('DevTools refused')); });
      p.ws.onmessage = (m) => p.on(JSON.parse(m.data));
      try { await p.send('Runtime.enable', {}, 4000); await p.send('Network.enable', {}, 4000); await p.send('Page.enable', {}, 4000); return p; } catch { p.close(); }
    }
    throw new Error('no page in the app');
  }
  on(m) {
    if (m.id) { this.wait.get(m.id)?.(m); this.wait.delete(m.id); return; }
    if (m.method === 'Network.requestWillBeSent') { const u = m.params.request.url; if (/^(https?|wss?):/.test(u) && !u.startsWith(SITE)) this.outside.push(u); }
    if (m.method === 'Runtime.exceptionThrown') this.errors.push((m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text).split('\n')[0]);
  }
  send(method, params = {}, ms = 30000) {
    return new Promise((ok, no) => {
      const id = ++this.n, t = setTimeout(() => { this.wait.delete(id); no(new Error(method + ' timed out')); }, ms);
      this.wait.set(id, (m) => { clearTimeout(t); m.error ? no(new Error(m.error.message)) : ok(m.result); });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(fn, ...args) {
    const r = await this.send('Runtime.evaluate', { expression: `(${fn})(...${JSON.stringify(args)})`, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  }
  until(fn, ms, ...args) { return until(() => this.eval(fn, ...args), ms); }
  async tap(find, ...args) { // a real finger on the element that `find` returns
    const b = await this.until(`async (...a) => { const e = (${find})(...a); if (!e) return null; e.scrollIntoView({ block: 'center', behavior: 'instant' });
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); const q = e.getBoundingClientRect();
      return q.width ? { x: (q.left + q.width / 2) * devicePixelRatio, y: (q.top + q.height / 2) * devicePixelRatio, h: q.height } : null; }`, 8000, ...args);
    if (!b) throw new Error('nothing to tap: ' + find);
    sh(`input tap ${Math.round(b.x)} ${Math.round(b.y)}`); // the page starts at the top left of the screen (edge to edge)
    return b;
  }
  close() { try { this.ws.close(); } catch {} }
}

async function open(example) {
  sh(`am force-stop ${APP}`);
  adb('shell', 'am', 'start', '-W', '-n', ACTIVITY, ...(example ? ['--es', 'example', example, '--es', 'theme', 'dark'] : []));
  return Page.attach();
}
const UPTIME = () => JSON.parse(document.getElementById('runFrame')?.contentWindow?.__grstats || '{}').uptime_s || 0;
const running = (p, ms = 60000) => p.until(`() => (${UPTIME})() > 2`, ms);
const box = (i) => [0, Math.round(i.height * 0.14), i.width, Math.round(i.height * 0.93)];
async function movement(ms = 1500) { const a = decode(png()); await sleep(ms); const b = decode(png()); return { moves: changed(a, b, ...box(a)), seen: drawn(b, ...box(b)) }; }

// uiautomator: Android's own screens (saving, choosing a file) are no web page
async function tapText(pattern, ms = 15000) {
  const at = await until(() => {
    sh('uiautomator dump /sdcard/grw.xml');
    for (const [node] of sh('cat /sdcard/grw.xml').matchAll(/<node\b[^>]*>/g)) {
      const text = /\btext="([^"]*)"/.exec(node)?.[1] || /content-desc="([^"]*)"/.exec(node)?.[1] || '', b = /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(node);
      if (b && pattern.test(text)) return [(+b[1] + +b[3]) >> 1, (+b[2] + +b[4]) >> 1];
    }
  }, ms, 400);
  if (at) sh(`input tap ${at[0]} ${at[1]}`);
  return !!at;
}

const EXAMPLES = ['analog/am_modulation', 'audio/audio_tone', 'blocks/tag_propagation', 'channels/spectrum_analyzer', 'digital/qam_loopback', 'dtv/atsc_tx',
  'gr-fosphor/fosphor_spectrum_waterfall', 'gr-ham/psk31_receiver', 'gr-ieee802_11/wifi_receiver', 'gr-lora_sdr/lora_tx_rx_loopback', 'gr-lte/lte_pss_sync_recording',
  'gr-rds/rds_receiver', 'gr-satellites/satellites_telemetry_parser_gomx1', 'gr-tempest/tempest_vga_recording', 'gr-iridium/iridium_recording', 'gr-adsb/adsb_playback',
  'javascript/js_amplifier_model', 'python/epy_soft_limiter', 'qtgui/control_widgets', 'qtgui/number_sink', 'recordings/recording_waterfall', 'spectrum-analysis/mmo_style_spectrum_analyzer'];

const STILL = /control_widgets|samsonic_keyboard/; // only buttons, or silent until someone plays: nothing moves by itself

const CHECKS = {
  async start() {
    let p = await open();
    const list = await p.until(() => { const n = document.querySelectorAll('.gr-item').length; return n > 100 && n; }, 15000);
    record('the start page lists the examples', !!list, list); shot('start');
    await p.eval(() => { const s = document.getElementById('search'); s.focus(); s.value = 'lora'; s.dispatchEvent(new Event('input', { bubbles: true })); });
    await sleep(700); shot('start-search');
    const found = await p.eval(() => [...document.querySelectorAll('.gr-item')].filter((e) => e.checkVisibility()).map((e) => e.textContent.trim().slice(0, 40)));
    record('search narrows the list', found.length > 0 && found.length < 5, found.join(' | '));
    sh('input keyevent 111'); await sleep(600); // the keyboard away
    const y = await p.eval(() => Math.round(scrollY));
    await p.tap(() => { const e = [...document.querySelectorAll('.gr-item')].find((x) => x.checkVisibility()); return e?.querySelector('.gr-open'); });
    record('one tap on a row runs it', !!await running(p), await p.eval(() => location.hash));
    back();
    const again = await p.until(() => location.pathname === '/app/start.html' && document.querySelectorAll('.gr-item').length && { q: document.getElementById('search').value, y: Math.round(scrollY), n: [...document.querySelectorAll('.gr-item')].filter((e) => e.checkVisibility()).length }, 10000);
    record('Back returns to the list, still searched', again?.q === 'lora' && again.n === found.length, JSON.stringify([y, again]));
    await p.eval(() => { const s = document.getElementById('search'); s.value = ''; s.dispatchEvent(new Event('input', { bubbles: true })); });
    await p.tap(() => document.querySelector('.gr-cat[data-group="Satellites"] summary')); await sleep(500);
    await p.tap(() => document.querySelector('.gr-cat[data-group="Satellites"] .gr-more')); await sleep(700); shot('start-more');
    const sheet = await p.eval(() => document.getElementById('more').open); back(); await sleep(700);
    record('the dots open the sheet, Back closes only that', sheet && await p.eval(() => !document.getElementById('more').open && location.pathname === '/app/start.html') && front().startsWith(APP));
    const place = await p.eval(() => Math.round(scrollY));
    await p.tap(() => document.querySelector('.gr-cat[data-group="Satellites"] .gr-open')); await running(p); back();
    const kept = await p.until(() => document.querySelector('.gr-cat[data-group="Satellites"]')?.open && { y: Math.round(scrollY) }, 10000); await sleep(400);
    record('Back finds the opened group and the place in it', !!kept && Math.abs(await p.eval(() => Math.round(scrollY)) - place) < 400, JSON.stringify([place, kept]));
    record('nothing was asked of another computer', !p.outside.length, p.outside.slice(0, 3).join(' ')); p.close();
    const dark = () => [matchMedia('(prefers-color-scheme: dark)').matches, getComputedStyle(document.body).backgroundColor].join(' ');
    sh('cmd uimode night yes'); p = await open(); await sleep(1200); shot('start-dark'); const night = await p.eval(dark);
    sh('cmd uimode night no'); await sleep(1500); const day = await p.eval(dark); p.close();
    record('the start page follows dark mode, also while open', night.startsWith('true') && day.startsWith('false'), night + ' / ' + day);
  },

  async examples() {
    for (const name of arg('examples', EXAMPLES.join()).split(',')) {
      try {
        const p = await open(name), ran = await running(p);
        // Some need time before there is anything to see: a recording is read and synchronised first (TEMPEST about 10 s).
        const printed = () => p.eval(() => { const l = document.getElementById('log'); return document.documentElement.classList.contains('embed-text-only') && l.checkVisibility() ? l.textContent.split(/^workers: .*$/m).at(-1).trim().length : 0; });
        let m = { moves: 0, seen: 0 }; const from = Date.now();
        if (ran) do m = await movement(2500); while (!(m.moves > 0.001 || STILL.test(name) || await printed() > 40) && Date.now() - from < 20000);
        shot('example-' + name);
        const mb = Math.round((+/TOTAL PSS:\s+(\d+)/.exec(sh(`dumpsys meminfo ${pagePid()}`))?.[1] || 0) / 1024);
        const state = await p.eval(() => { // when an example can't be loaded, the welcome example runs instead: only the editor's log tells
          const log = document.getElementById('log'), text = log.textContent, after = text.split(/^workers: .*$/m).at(-1);
          return { iso: crossOriginIsolated, asks: document.querySelector('.modal .dlghead')?.textContent ?? '', wrong: /^could not load example|^run failed/m.exec(text)?.[0] ?? '',
            text: document.documentElement.classList.contains('embed-text-only'), printed: log.checkVisibility() ? after.trim().length : 0 }; });
        record(name, !!ran && state.iso && !state.wrong && m.seen > 0.01 && (state.text ? state.printed > 40 : m.moves > 0 || STILL.test(name)) && !p.outside.length,
          `${(m.moves * 100).toFixed(1)}% moves, ${mb} MB` + (state.text ? `, prints ${state.printed} characters` : '') + (state.wrong ? ', ' + state.wrong : '') + (state.asks ? ', asks "' + state.asks + '"' : '') + (p.outside.length ? ', asked ' + p.outside[0] : '') + (p.errors.length ? ', ' + p.errors[0].slice(0, 120) : ''));
        p.close();
      } catch (e) { record(name, false, e.message); }
    }
  },

  async editor() { // change a value, save, start again from nothing, open the file, run it
    const file = 'grw-check.grc', folder = '/sdcard/Download/';
    sh(`rm -f ${folder}${file}`);
    let p = await open(); await p.until(() => !!document.querySelector('.gr-item'), 15000);
    await p.eval(() => { location.href = '/#example=analog/noise_awgn_psd'; });
    const menu = async (label) => { await p.tap(() => document.querySelector('#phMore')); await sleep(400); await p.tap((l) => [...document.querySelectorAll('.ph-quick .ph-action')].find((b) => b.textContent === l), label); };
    if (!await p.until(() => document.querySelector('#phRun')?.checkVisibility() && document.querySelectorAll('#nodes > *').length > 5, 30000)) { record('the editor opens', false); return p.close(); }
    await sleep(1500); shot('editor');
    const covered = await p.eval(() => { const d = document.querySelector('.dlg'); if (d) localStorage.setItem('gnuradio_world_welcome_seen', '1'); return d?.textContent.trim().slice(0, 40) ?? ''; });
    record('the editor opens with the flowgraph, nothing in front of it', !covered, covered || await p.eval(() => document.querySelectorAll('#nodes > *').length + ' blocks'));
    if (covered) { await p.eval(() => [...document.querySelectorAll('.dlg button')].find((b) => /close/i.test(b.textContent)).click()); await sleep(500); }
    const node = await p.eval(() => { const g = [...document.querySelectorAll('#nodes > *')].find((n) => /noise_amp|Noise amplitude/.test(n.textContent)); if (!g) return null; g.scrollIntoView({ block: 'center', inline: 'center' }); const r = g.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + 14, dpr: devicePixelRatio }; });
    if (!node) { record('the block to change is there', false); return p.close(); }
    const at = `${Math.round(node.x * node.dpr)} ${Math.round(node.y * node.dpr)}`;
    sh(`input tap ${at} && input tap ${at}`);
    if (!await p.until(() => !!document.querySelector('.dlg input'), 2500)) { sh('input keyevent 66'); }
    const dialog = await p.until(() => !!document.querySelector('.dlg input'), 5000); await sleep(600); shot('editor-properties');
    record('a double tap on a block opens its properties', !!dialog);
    const set = dialog && await p.eval(() => { const i = [...document.querySelectorAll('.dlg input')].find((x) => x.value === '0.1' || x.value === '0.10'); if (!i) return [...document.querySelectorAll('.dlg input')].map((x) => x.value); i.focus(); i.value = '0.77'; i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); [...document.querySelectorAll('.dlg button')].find((b) => b.textContent.trim() === 'OK').click(); return true; });
    record('a value can be changed', set === true, set === true ? '' : JSON.stringify(set));
    await menu('Save');
    await sleep(2000); shot('editor-saving');
    const renamed = await until(() => { sh('uiautomator dump /sdcard/grw.xml'); return /text="[^"]*\.grc"/.test(sh('cat /sdcard/grw.xml')); }, 8000);
    if (renamed) { await tapText(/\.grc$/); sh('input keyevent 123'); sh('input keyevent ' + Array(60).fill(67).join(' ')); sh(`input text ${file}`); }
    await tapText(/^save$/i); await sleep(1500);
    const saved = sh(`cat ${folder}${file}`);
    record('Save writes the changed flowgraph where Android asks', /0\.77/.test(saved) && /^options:/m.test(saved), saved.length + ' characters');
    p.close();

    sh(`am force-stop ${APP}`); p = await open(); await p.eval(() => { location.href = '/'; });
    const kept = await p.until(() => /0\.77|770m/.test(document.getElementById('nodes')?.textContent || ''), 20000);
    record('the last work is still there after the app was closed', !!kept);
    await menu('New'); await sleep(800);
    await p.eval(() => { [...document.querySelectorAll('.dlg button, dialog button')].find((b) => /^(ok|yes|discard|clear|new)/i.test(b.textContent.trim()))?.click(); }); await sleep(600);
    const empty = await p.eval(() => !/0\.77|770m/.test(document.getElementById('nodes').textContent));
    await menu('Open'); await sleep(2500); shot('editor-opening');
    const picked = await tapText(new RegExp('^' + file.replace('.', '\\.')), 15000);
    const loaded = await p.until(() => /0\.77|770m/.test(document.getElementById('nodes')?.textContent || ''), 10000);
    record('Open finds the file again and loads it', empty && picked && !!loaded, JSON.stringify({ empty, picked, loaded: !!loaded }));
    if (!loaded && !front().startsWith(APP)) back();
    await p.tap(() => document.querySelector('#phRun'));
    record('and it runs', !!await running(p)); await sleep(1500); shot('editor-running');
    record('nothing was asked of another computer', !p.outside.length, p.outside.slice(0, 3).join(' '));
    sh(`rm -f ${folder}${file}`); p.close();
  },

  async fingers() { // the editor on a phone: DESIGN.md section 9. What desktop Chrome can't show: Back, the keyboard, full screen
    let p = await open(); await p.until(() => !!document.querySelector('.gr-item'), 15000); await p.eval(() => { location.href = '/#example=filter/pulse_shaping_rrc_eye'; });
    if (!await p.until(() => document.querySelector('#phRun')?.checkVisibility() && document.querySelectorAll('#nodes > *').length > 5, 30000)) { record('the editor opens', false); return p.close(); }
    await sleep(2000); shot('phone-editor');
    const zoom = () => p.eval(() => parseInt(document.querySelector('#phPercent').textContent)), before = await zoom();
    const two = (type, half) => p.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: 200 - half, y: 400, id: 0 }, { x: 200 + half, y: 400, id: 1 }] });
    await two('touchStart', 40); for (let i = 1; i <= 12; i++) { await two('touchMove', 40 + 6 * i); await sleep(16); } await two('touchEnd'); await sleep(400);
    const after = await zoom(); shot('phone-pinched'); record('two fingers zoom the flowgraph', after > before * 2, `${before} %, then ${after} %`);
    await p.tap(() => document.querySelector('#phPercent')); await sleep(300);

    await p.tap(() => document.querySelector('#phAdd')); await sleep(500); await p.tap(() => document.querySelector('#palette .palsearch'));
    const keyboard = () => /mInputShown=true/.test(sh('dumpsys input_method')), up = await until(keyboard, 6000); await sleep(1000); shot('phone-keyboard');
    const room = await p.eval(() => ({ page: innerHeight, screen: screen.height, field: document.activeElement.getBoundingClientRect().bottom, seen: visualViewport.height }));
    record('the keyboard makes room instead of covering the page', up && Math.min(room.page, room.seen) < room.screen * 0.75 && room.field < room.seen, JSON.stringify(room));
    back(); await sleep(700); if (keyboard()) back();
    if (await p.eval(() => !document.querySelector('#app').classList.contains('hide-palette'))) { back(); await sleep(500); }
    record('Back closes the keyboard, then the list', await p.eval(() => document.querySelector('#app').classList.contains('hide-palette')) && front().startsWith(APP), front());
    await p.tap(() => document.querySelector('#phMore')); await sleep(400); shot('phone-menu'); back(); await sleep(600);
    record('Back closes the menu', await p.eval(() => !document.querySelector('.ph-sheet')) && front().startsWith(APP));

    await p.tap(() => document.querySelector('#phRun')); await sleep(700); await p.eval(() => { [...document.querySelectorAll('.modal button')].find((b) => /^run/i.test(b.textContent.trim()))?.click(); });
    await running(p); await sleep(2500); shot('phone-plots');
    const share = await p.eval(() => document.querySelector('#runFrame').getBoundingClientRect().height / innerHeight); record('plots get more than 80 % of the screen', share > 0.8, Math.round(share * 100) + ' %');
    const bars = () => /^\s*InsetsSource id=\S+ type=statusBars[^\n]*visible=true/m.test(sh('dumpsys window')), shown = bars();
    await p.tap(() => document.querySelector('#phFull')); await sleep(1500); await tapText(/^got it$/i, 1500); await sleep(800); shot('phone-full'); // Android explains full screen once
    record('full screen hides the bars of Android too', shown && !bars() && await p.eval(() => document.querySelector('#runFrame').getBoundingClientRect().height >= innerHeight - 1), String([shown, bars()]));
    back(); await sleep(1200); record('Back ends full screen', bars() && front().startsWith(APP) && await p.eval(() => !document.documentElement.classList.contains('ph-full')));
    back(); await sleep(900); record('Back shows the flowgraph', await p.eval(() => !document.querySelector('#editorPane').hidden) && front().startsWith(APP));
    await p.tap(() => document.querySelector('#phRun')); await sleep(1500);
    back(); const home = await p.until(() => location.pathname === '/app/start.html', 6000);
    record('and then the start page, in one step', !!home, home ? '' : await p.eval(() => location.href)); shot('phone-home');
    record('no error on the page', !p.errors.length, p.errors.slice(0, 2).join(' | ')); p.close();
  },

  async welcome() { // the flowgraph the editor opens with: its spectrum lay still over the plots and swallowed every swipe
    let p = await open(); await p.until(() => !!document.querySelector('.gr-item'), 15000); await p.eval(() => { location.href = '/#example=digital/welcome_example'; });
    await p.until(() => document.querySelector('#phRun')?.checkVisibility() && document.querySelectorAll('#nodes > *').length > 5, 30000); await sleep(1500);
    await p.tap(() => document.querySelector('#phRun')); await running(p); await sleep(3000); shot('welcome-plots');
    const seen = drawn(decode(png()), 60, 330, 1020, 900);
    record('the spectrum draws', seen > 0.02, (seen * 100).toFixed(1) + ' % of it');
    const top = () => p.eval(() => { const w = document.getElementById('runFrame').contentWindow, c = w.document.querySelector('.gr-fosphor-webgpu, canvas.gr-fosphor'); return { page: Math.round(w.document.scrollingElement.scrollTop), spectrum: c && Math.round(c.getBoundingClientRect().top) }; });
    const before = await top(); sh('input swipe 540 1000 540 400 300'); await sleep(1500); const after = await top(); shot('welcome-swiped');
    record('a swipe that begins on it moves the plots, and it along with them', after.page > before.page + 100 && (before.spectrum === null || Math.abs((before.spectrum - after.spectrum) - (after.page - before.page)) < 4), before.spectrum === null ? 'no WebGPU here, so it is two ordinary plots' : JSON.stringify([before, after]));
    sh('input swipe 540 1900 540 400 200'); await sleep(1200); sh('input swipe 540 1900 540 400 200'); await sleep(1500); shot('welcome-end');
    const end = await p.eval(() => { const e = document.getElementById('runFrame').contentWindow.document.scrollingElement; return Math.round(e.scrollHeight - e.clientHeight - e.scrollTop); });
    record('the last plot can be reached', end < 3, end + ' px left'); record('no error on the page', !p.errors.length, p.errors.slice(0, 2).join(' | ')); p.close();
  },

  async turning() { // neither may start the flowgraph again
    const p = await open('channels/spectrum_analyzer'); await running(p);
    const one = await p.eval(UPTIME);
    sh('settings put system accelerometer_rotation 0; settings put system user_rotation 1'); await sleep(3000); shot('sideways');
    const wide = await p.eval(() => innerWidth > innerHeight), two = await p.eval(UPTIME), m = await movement();
    sh('settings put system user_rotation 0'); await sleep(2500);
    const three = await p.eval(UPTIME);
    record('turning the phone keeps the flowgraph running', wide && two > one && three > two && m.moves > 0.001, [one, two, three].join(' s, ') + ' s');
    sh('cmd uimode night yes'); await sleep(2500); const four = await p.eval(UPTIME); sh('cmd uimode night no'); await sleep(1500);
    record('so does a change to dark mode', four > three, four + ' s'); p.close();
  },

  async back() {
    const p = await open('analog/am_modulation'); await running(p);
    const top = await p.eval(() => { const b = [...document.querySelectorAll('button, a')].find((x) => x.getAttribute('aria-label') === 'Back' && x.checkVisibility()); const r = b?.getBoundingClientRect(); return r && { w: r.width, h: r.height, y: r.top }; });
    record('the bar has a Back button of at least 48 px, below the clock', top?.w >= 48 && top?.h >= 48 && top?.y > 20, JSON.stringify(top));
    await p.tap(() => [...document.querySelectorAll('[aria-label="Back"]')].find((b) => b.checkVisibility())); await sleep(1500);
    record('and it ends a flowgraph that was opened directly', !front().startsWith(APP), front()); p.close();
  },

  async second() { // another flowgraph is asked for while one is open: that one must come, and the same one must not restart
    const p = await open('analog/am_modulation'); await running(p);
    const ask = (name) => adb('shell', 'am', 'start', '-W', '-n', ACTIVITY, '--es', 'example', name, '--es', 'theme', 'dark');
    const uptime = () => p.eval(() => JSON.parse(document.getElementById('runFrame').contentWindow.__grstats).uptime_s);
    const before = await uptime(); ask('analog/am_modulation'); await sleep(2500);
    const after = await uptime(); record('asking for the same flowgraph again leaves it running', after > before + 1, `${before} s, then ${after} s`);
    ask('analog/fm_loopback');
    const other = await p.until(() => location.hash.includes('fm_loopback') && /loaded example "FM/i.test(document.getElementById('log')?.textContent ?? ''), 30000);
    record('asking for another one shows that one', !!other, await p.eval(() => location.hash)); p.close();
  },
  async lost() { // Android ends a flowgraph's page (too little memory): once is made good, twice is explained
    const lose = async (p) => { p.send('Page.crash').catch(() => {}); await sleep(3500); p.close(); };
    const where = () => location.pathname + location.hash;
    let p = await open(); await p.until(() => !!document.querySelector('.gr-item .gr-open'), 15000);
    await p.tap(() => document.querySelector('.gr-item .gr-open')); await running(p); const was = await p.eval(() => location.hash);
    await lose(p); p = await Page.attach();
    record('a flowgraph that Android ended starts again', !!await running(p) && await p.eval(() => location.hash) === was, await p.eval(where));
    await lose(p); shot('lost-twice'); p = await Page.attach();
    record('ended twice, the list comes back', !!await p.until(() => location.pathname === '/app/start.html' && !!document.querySelector('.gr-item'), 15000), await p.eval(where));
    await p.tap(() => document.querySelectorAll('.gr-item .gr-open')[1]);
    record('and another flowgraph can be opened', !!await running(p), await p.eval(where)); p.close();
    p = await open('analog/am_modulation'); await running(p); await lose(p); p = await Page.attach(); await running(p); await lose(p); await sleep(1500);
    record('opened from another app, ended twice: back to that app', !front().startsWith(APP), front());
  },
  async memory() { // Android ends the page behind Chrome: it must wait, and be back when the app is
    let p = await open('analog/am_modulation'); await running(p);
    const id = pid();
    p.send('Page.crash').catch(() => {}); await sleep(2500); p.close(); p = await Page.attach();
    record('a page lost on the screen comes back by itself', pid() === id && !!await running(p));
    sh('input keyevent 3'); await sleep(1500);
    p.send('Page.crash').catch(() => {}); await sleep(3000); p.close();
    const quiet = pid() === id && !pagePid();
    adb('shell', 'am', 'start', '-n', ACTIVITY); p = await Page.attach();
    record('one lost behind another app waits until it is needed', quiet && pid() === id && !!await running(p), quiet ? '' : 'it was rebuilt out of sight');
    p.close();
  },
};

sh('cmd connectivity airplane-mode enable'); await sleep(2500);
if (!/unreachable|100% packet loss/i.test(sh('ping -c1 -W3 1.1.1.1 2>&1'))) { console.error('the network is still on'); process.exit(2); }
if (arg('apk')) adb('install', '-r', arg('apk'));
for (const name of arg('checks', Object.keys(CHECKS).join()).split(',')) {
  try { await CHECKS[name](); } catch (e) { record(name, false, e.message); shot('failed-' + name); }
}
sh('settings put system user_rotation 0; cmd uimode night no'); sh(`am force-stop ${APP}`);
try { adb('forward', '--remove', 'tcp:' + PORT); } catch {}
console.log(`\n${all} checks, ${bad} failed`);
process.exit(bad ? 1 : 0);

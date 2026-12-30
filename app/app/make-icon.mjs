#!/usr/bin/env node
/* Builds src/main/res/mipmap-DENSITY/ic_launcher*.png from icon.svg: a headless
 * Chrome screenshot rasterises the SVG at each density into the adaptive-icon
 * foreground layer plus legacy square/round PNGs (background baked in, for
 * launchers that predate Android 8 -- unreachable at this app's minSdk 29, but
 * harmless). Run once, and again whenever icon.svg changes. */
import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdtempSync, rmSync, readFileSync, mkdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const RES = join(HERE, 'src/main/res');
const CHROME = process.env.CHROME_BIN || '/usr/bin/google-chrome';
const BACKGROUND = '#2a6ef0'; // the accent colour the packaged site's own start/check pages use

const DENSITY_SCALE = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };
const LEGACY_DP = 48;
const FOREGROUND_DP = 108; // adaptive-icon canvas; only its inner ~66dp circle is ever shown

if (!existsSync(CHROME)) {
  console.error('Chrome was not found at ' + CHROME + '. Set CHROME_BIN.');
  process.exit(1);
}

const svgSource = readFileSync(join(HERE, 'icon.svg'), 'utf8');

function htmlFor(px, mode) {
  const bg = mode === 'foreground' ? 'transparent' : BACKGROUND;
  const radius = mode === 'round' ? '50%' : '0';
  return '<!doctype html><html><head><meta charset="utf-8"><style>' +
    'html,body{margin:0;background:transparent}' +
    '.box{width:' + px + 'px;height:' + px + 'px;background:' + bg + ';border-radius:' + radius + ';overflow:hidden}' +
    'svg{display:block;width:' + px + 'px;height:' + px + 'px}' +
    '</style></head><body><div class="box">' + svgSource + '</div></body></html>';
}

function render(px, mode, outFile) {
  const dir = mkdtempSync(join(tmpdir(), 'grw-icon-'));
  const htmlFile = join(dir, 'icon.html');
  writeFileSync(htmlFile, htmlFor(px, mode));
  mkdirSync(dirname(outFile), { recursive: true });
  execFileSync(CHROME, [
    '--headless=new', '--disable-gpu', '--no-sandbox', '--hide-scrollbars',
    '--user-data-dir=' + join(dir, 'profile'),
    '--window-size=' + px + ',' + px,
    '--default-background-color=00000000',
    '--screenshot=' + outFile,
    'file://' + htmlFile,
  ], { stdio: 'pipe', timeout: 30000 });
  rmSync(dir, { recursive: true, force: true });
}

let made = 0;
for (const [density, scale] of Object.entries(DENSITY_SCALE)) {
  const dir = join(RES, 'mipmap-' + density);
  render(Math.round(LEGACY_DP * scale), 'square', join(dir, 'ic_launcher.png'));
  render(Math.round(LEGACY_DP * scale), 'round', join(dir, 'ic_launcher_round.png'));
  render(Math.round(FOREGROUND_DP * scale), 'foreground', join(dir, 'ic_launcher_foreground.png'));
  made += 3;
  console.log(density + ': ic_launcher.png, ic_launcher_round.png, ic_launcher_foreground.png');
}

mkdirSync(join(RES, 'values'), { recursive: true });
writeFileSync(join(RES, 'values/ic_launcher_background.xml'),
  '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">' +
  BACKGROUND + '</color>\n</resources>\n');

const anydpi = join(RES, 'mipmap-anydpi-v26');
mkdirSync(anydpi, { recursive: true });
for (const name of ['ic_launcher', 'ic_launcher_round']) {
  writeFileSync(join(anydpi, name + '.xml'),
    '<?xml version="1.0" encoding="utf-8"?>\n' +
    '<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">\n' +
    '    <background android:drawable="@color/ic_launcher_background" />\n' +
    '    <foreground android:drawable="@mipmap/ic_launcher_foreground" />\n' +
    '</adaptive-icon>\n');
}

console.log('Made ' + made + ' PNGs, the two mipmap-anydpi-v26 XMLs, and ic_launcher_background.xml.');

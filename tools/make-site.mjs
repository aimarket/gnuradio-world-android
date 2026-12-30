#!/usr/bin/env node
// Builds a site/ -- what a variant of the app needs to run with no network at
// all, from our editor (editor/dist) and upstream's runner (runner/build). See
// DESIGN.md section 4.
//
// --variant full (default): the app. Everything upstream's own
// scripts/assemble-site.mjs would ship, minus what only makes sense online
// (contribute-a-recording, the recording triage tool, SEO pages, the og:image,
// analytics). Recordings and Pyodide are fetched before
// (tools/fetch-recordings.mjs, upstream's deps/fetch-pyodide.sh).
// --variant starter: only the starter flowgraphs (starter.mjs) and what they
// need of the editor and the runner. For tools/export-library.sh.
// --public: the full variant for passing on. It leaves out the recordings whose
// authors state no licence, and the examples that need them.
//
// Strict on purpose: a file this script expects and does not find is a
// thrown Error with the path in it, never a silent skip. The alternative --
// assembling a site with a hole in it -- fails much later, inside a WebView
// on a phone in airplane mode, as a blank plot or a console error with no
// file name attached.
import { readFile, writeFile, mkdir, readdir, stat, lstat, cp, rm, symlink, rename, unlink, realpath } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { join, dirname, relative, extname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

import * as patches from './patches/index.mjs';
import { STARTER_FLOWGRAPHS } from './starter.mjs';
import { thirdPartyLicences } from './licenses.mjs';
import { findExampleFlowgraphs } from '../upstream/scripts/example-flowgraphs.mjs';

const TOOLS_DIR = dirname(fileURLToPath(import.meta.url));
const ROOT = dirname(TOOLS_DIR);                 // gnuradio-world-android/
const UPSTREAM = join(ROOT, 'upstream');
const EDITOR_DIST = join(ROOT, 'editor', 'dist'); // our changed copy, DESIGN.md section 9
const RUNNER_BUILD = join(UPSTREAM, 'runner', 'build');
const EXAMPLES_SRC = join(UPSTREAM, 'example_flowgraphs');
const WEB_DIR = join(ROOT, 'web');                // our own /app/ pages -- see DESIGN.md 8.5

// ---- variant --------------------------------------------------------------
function parseVariant(argv) {
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--variant') return argv[i + 1];
    if (a.startsWith('--variant=')) return a.slice('--variant='.length);
  }
  return 'full';
}
const VARIANT = parseVariant(process.argv.slice(2));
if (VARIANT !== 'starter' && VARIANT !== 'full')
  throw new Error(`--variant must be "starter" or "full", got ${JSON.stringify(VARIANT)}`);
const PUBLIC = process.argv.includes('--public');
if (PUBLIC && VARIANT !== 'full') throw new Error('--public is for the full variant');

// site/ itself ends up as a symlink to one of these, swapped atomically once
// a build finishes -- see main(). Never built into in place: a running
// build-apk.sh or test must never see a half-written one.
// SITE_NAME=site-x builds beside the others, for trying something out.
const SITE_NAME = process.env.SITE_NAME ?? (PUBLIC ? 'site-public' : `site-${VARIANT}`);
if (!/^site(-[a-zA-Z0-9]+)?$/.test(SITE_NAME)) throw new Error(`SITE_NAME: ${SITE_NAME}`);
const SITE_LINK = join(ROOT, SITE_NAME);          // what everyone else reads
let SITE = SITE_LINK;                             // the real build dir in progress; see main()
const SITE_LIVE_LINK_TMP = join(ROOT, `.${SITE_NAME}.tmp-link`);
const RECORDINGS_CACHE = join(ROOT, 'recordings'); // kept across runs; not in git

const STARTERS = STARTER_FLOWGRAPHS.map(name => `${name}.grc`);

// Every block id the starters use, looked up in editor/dist/blocks.json's
// "module" field, gives core, channels and digital. "core" (blocks/analog/fft/filter) is statically linked
// into runner.wasm itself, so only these two ever need to be dlopen'd. Only
// for --variant starter; --variant full ships every side module upstream built
// (discovered from runner/build itself -- see sideModulesFull() below), since
// any of the other 114 examples may need any of them.
const STARTER_SIDE_MODULES = ['digital', 'channels'];

// The one recording the starters need (audio/fm_receiver_recording.grc). Same
// origin, not recordings.gnuradioworld.com (see docs in copyRecording()).
// Bundled for both variants: it is small, and it is the only recording this
// script itself is responsible for -- the rest of the full site's recordings
// come from copyFullRecordings() (see DESIGN.md section 4).
const RECORDING = {
  name: 'fm_rds_250k_1Msamples',
  host: 'https://recordings.gnuradioworld.com',
  expectedDataBytes: 8_000_000,
};

// Files runner.html's own <script src> tags name (see runner/src/runner.html).
// assemble-site.mjs's version-stamp step requires every one of these to exist
// in the copy or it throws -- which is the right failure mode, so the starter
// variant keeps them even though spectrum_analyzer*/fosphor_webgpu/adsb_map/
// ais_map are for features no starter flowgraph uses (Spectrum Analyzer,
// fosphor, ADS-B/AIS maps). They are a few hundred KB together; patching the
// unneeded <script> tags out of runner.html would risk breaking runner.js's own
// expectations of what is on `window`, for little saving. --variant full ships
// the whole runner/build runtime tree, so this list is for the starter variant only.
const RUNNER_STATIC_SCRIPTS = [
  'gui_observation.js', 'adsb_map.js', 'ais_map.js', 'spectrum_analyzer_mmo.js',
  'spectrum_analyzer.js', 'fosphor_webgpu.js', 'runner.js', 'qtloader.js',
];
// Everything else runner.html / runner.js fetch by themselves at runtime,
// beyond the side modules above. For the starter variant only, as above.
const RUNNER_SUPPORT_FILES = [
  'audio_worklet.js', 'browser_file_reader.js', 'browser_file_writer.js',
  'js_runtime.js', 'gnuradio_world_logo.svg',
];

// editor/dist entries this app never navigates to (starter): the recording
// viewer (/recording/), the recording-review triage page (/recordings/triage/),
// the "contribute a recording" flow, the CGRAN catalog, the wiki mirror, the
// example gallery (we ship our own example_flowgraphs/index.json of the
// starters, not the browsable gallery page), and the legal/SEO static pages. All reachable
// only by following a link from the full editor chrome, which ?embed=1 hides.
// 'wiki' is handled separately below (only its index.json is kept): main.ts's
// wiki-docs.ts fetches /wiki/index.json unconditionally at startup -- "read
// once at startup", regardless of embed mode or which flowgraph is open -- to
// decide whether a Properties dialog gets a Wiki Docs tab. Leaving the
// manifest out is a same-origin 404 on every single load; the ~1.5 MB of
// actual per-block wiki/<id>.md pages behind it, however, is fetched only
// when that dialog is opened, which this app's embed+run flow never does.
const EDITOR_DIST_EXCLUDE_DIRS_STARTER = new Set([
  'recording', 'recordings', 'contribute-recording', 'cgran', 'wiki', 'examples',
]);
const EDITOR_DIST_EXCLUDE_FILES_STARTER = new Set([
  'cgran.css', 'cgran.js', 'examples.css', 'knowledge.json', 'sitemap.xml',
  'robots.txt', 'terms.html', 'privacy.html', 'legal.css',
  'blurry_flowgraph.png', // only fetched for ?click_to_load=1, which we never set
  'og-image.png',         // social-card unfurl image; nothing here unfurls it
  'favicon-16.png',       // favicon.ico already covers 32x32 + smaller
]);

// --variant full: "everything upstream's own assemble-site.mjs would ship,
// minus what only makes sense online" -- read as exactly these six things:
// the website's own privacy policy and terms, contribute-a-recording, the triage tool (both only reachable with a live
// backend to contribute/review against), SEO pages (sitemap/robots/the search
// knowledge panel), the social-card og:image, and analytics (handled by the
// strip-analytics patch on index.html, same as starter). Everything else in
// editor/dist -- cgran, the wiki (every page, not just the manifest), the
// example gallery, the recording viewer -- ships as-is.
// 'recordings' (plural) holds only triage/, so excluding the whole directory
// is excluding exactly triage, nothing more (checked by checkFullExclusions()).
const EDITOR_DIST_EXCLUDE_DIRS_FULL = new Set(['contribute-recording', 'recordings']);
const EDITOR_DIST_EXCLUDE_FILES_FULL = new Set(['sitemap.xml', 'robots.txt', 'knowledge.json', 'og-image.png',
  'privacy.html', 'terms.html', 'legal.css']);

// --variant full's runner/build copy: every runtime file, the same extension
// filter upstream's own assemble-site.mjs (walkRuntimeFiles) uses, so a file
// added to a future upstream build is picked up here too rather than needing
// a new name added to a list by hand. CMake/ninja scratch is never any of
// these extensions, so it is excluded by the filter alone; SKIP_DIR below is
// upstream's own extra guard against build-system directories that happen to
// contain a file with a matching extension anyway (none currently do, but see
// upstream's comment on this exact set).
const RUNTIME_EXT = new Set(['.html', '.js', '.mjs', '.wasm', '.svg', '.css', '.data',
                             '.mem', '.py', '.json']);
const SKIP_DIR = name => name === 'CMakeFiles' || name.endsWith('_autogen');

async function walkRuntimeFiles(dir, base = dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIR(entry.name)) continue;
      out.push(...await walkRuntimeFiles(p, base));
    } else if (RUNTIME_EXT.has(extname(entry.name)) && extname(entry.name) !== '.rsp') {
      out.push(relative(base, p));
    }
  }
  return out;
}

function must(cond, msg) { if (!cond) throw new Error(msg); }

async function exists(path) {
  try { await stat(path); return true; } catch { return false; }
}

async function sizeOf(path) {
  const s = await stat(path);
  if (s.isDirectory()) {
    let total = 0;
    for (const entry of await readdir(path, { withFileTypes: true }))
      total += await sizeOf(join(path, entry.name));
    return total;
  }
  return s.size;
}

function fmtBytes(n) {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)} MB`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)} KB`;
  return `${n} B`;
}

// ---- 1. preconditions --------------------------------------------------------

async function checkEditorBuiltWithLocalRecordings() {
  must(await exists(EDITOR_DIST), `missing ${EDITOR_DIST} -- run tools/build-editor.sh first`);
  const mainChunkDir = join(EDITOR_DIST, 'assets');
  const files = await readdir(mainChunkDir).catch(() => []);
  const jsFiles = files.filter(f => f.endsWith('.js'));
  must(jsFiles.length, `no .js chunks in ${mainChunkDir} -- editor/dist looks incomplete`);
  let found = false;
  for (const f of jsFiles) {
    const text = await readFile(join(mainChunkDir, f), 'utf8').catch(() => '');
    if (text.includes('/recordings')) { found = true; break; }
  }
  must(found,
    'editor/dist was not built with VITE_RECORDINGS_R2_BASE=/recordings -- ' +
    'the GR World Recording catalog fetch would hit recordings.gnuradioworld.com. ' +
    'Rebuild with: tools/build-wasm.sh editor (the env var is set in tools/build-wasm-inside.sh\'s editor step).');
}

// recordings/ (plural) must hold nothing but triage/, or excluding it for
// --variant full would silently drop something else too.
async function checkFullExclusions() {
  const recordingsDir = join(EDITOR_DIST, 'recordings');
  if (!(await exists(recordingsDir))) return;
  const entries = await readdir(recordingsDir);
  must(entries.length === 1 && entries[0] === 'triage',
    `editor/dist/recordings/ holds ${JSON.stringify(entries)}, not just "triage" -- ` +
    '--variant full would drop more than the triage tool; update EDITOR_DIST_EXCLUDE_DIRS_FULL');
}

// ---- 2. editor shell ----------------------------------------------------------

async function copyEditorShell() {
  const excludeDirs = VARIANT === 'full' ? EDITOR_DIST_EXCLUDE_DIRS_FULL : EDITOR_DIST_EXCLUDE_DIRS_STARTER;
  const excludeFiles = VARIANT === 'full' ? EDITOR_DIST_EXCLUDE_FILES_FULL : EDITOR_DIST_EXCLUDE_FILES_STARTER;
  const entries = await readdir(EDITOR_DIST, { withFileTypes: true });
  const excludedForReport = [];
  for (const entry of entries) {
    const name = entry.name;
    if (name === 'wiki') continue; // handled below, both variants
    if (entry.isDirectory() ? excludeDirs.has(name) : excludeFiles.has(name)) {
      excludedForReport.push([join(EDITOR_DIST, name), `editor/dist/${name}`]);
      continue;
    }
    await cp(join(EDITOR_DIST, name), join(SITE, name), { recursive: true });
  }

  // starter: the manifest only (see EDITOR_DIST_EXCLUDE_DIRS_STARTER comment on
  // 'wiki'). full: the whole wiki, every per-block page included -- assemble-
  // site.mjs ships it as-is and nothing here makes it online-only.
  const wikiSrc = join(EDITOR_DIST, 'wiki');
  must(await exists(join(wikiSrc, 'index.json')), `missing ${join(wikiSrc, 'index.json')}`);
  if (VARIANT === 'full') {
    await cp(wikiSrc, join(SITE, 'wiki'), { recursive: true });
  } else {
    await mkdir(join(SITE, 'wiki'), { recursive: true });
    await cp(join(wikiSrc, 'index.json'), join(SITE, 'wiki', 'index.json'));
    excludedForReport.push([wikiSrc, 'editor/dist/wiki']);
  }

  const indexPath = join(SITE, 'index.html');
  let html = await readFile(indexPath, 'utf8');
  html = patches.editorPage(html);
  await writeFile(indexPath, html);

  // The other pages (privacy, block modules, examples) carry the same analytics snippet as the editor.
  for (const entry of await readdir(SITE, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.html')) continue;
    const path = join(entry.parentPath, entry.name), text = await readFile(path, 'utf8');
    if (text.includes('googletagmanager.com')) await writeFile(path, patches.staticPage(text, relative(SITE, path)));
  }

  return excludedForReport;
}

// ---- 3. runner/build, filtered -------------------------------------------------

async function copyRunnerBuildStarter() {
  const dest = join(SITE, 'runner', 'build');
  await mkdir(dest, { recursive: true });

  const toCopy = [
    'runner.html',
    ...RUNNER_STATIC_SCRIPTS,
    ...RUNNER_SUPPORT_FILES,
    'runner.wasm',
    ...STARTER_SIDE_MODULES.map(m => `${m}.wasm`),
  ];
  const copiedFiles = [];
  for (const name of toCopy) {
    const src = join(RUNNER_BUILD, name);
    must(await exists(src), `missing ${src} -- expected runner/build file not found`);
    await cp(src, join(dest, name));
    copiedFiles.push(name);
  }
  return { dest, copiedFiles, sideModules: STARTER_SIDE_MODULES };
}

async function copyRunnerBuildFull() {
  const dest = join(SITE, 'runner', 'build');
  await mkdir(dest, { recursive: true });

  const relFiles = await walkRuntimeFiles(RUNNER_BUILD);
  must(relFiles.includes('runner.html'), `missing runner.html under ${RUNNER_BUILD}`);
  must(relFiles.includes('runner.wasm'), `missing runner.wasm under ${RUNNER_BUILD}`);
  for (const rel of relFiles) {
    const out = join(dest, rel);
    await mkdir(dirname(out), { recursive: true });
    await cp(join(RUNNER_BUILD, rel), out);
  }
  const sideModules = relFiles
    .filter(f => dirname(f) === '.' && extname(f) === '.wasm' && f !== 'runner.wasm')
    .map(f => basename(f, '.wasm'));
  must(sideModules.length, 'no side modules (*.wasm) found in runner/build for --variant full');
  return { dest, copiedFiles: relFiles, sideModules };
}

async function copyRunnerBuild() {
  const { dest, copiedFiles, sideModules } = VARIANT === 'full' ? await copyRunnerBuildFull() : await copyRunnerBuildStarter();

  // Before the hash below, so that the stamp covers the change.
  for (const [name, patch] of Object.entries(patches.runnerFiles)) {
    if (!copiedFiles.includes(name)) continue; // full always has it; the starter variant's list is fixed above
    await writeFile(join(dest, name), patch(await readFile(join(dest, name), 'utf8')));
  }

  // Version-lock runner.js/runner.wasm/side modules against each other, the
  // same way (and for the same reason) upstream's own assemble-site.mjs does:
  // a stale cached runner.js next to a freshly fetched runner.wasm from a
  // different build crashes main() on its first EM_ASM. Hash what we copied,
  // stamp every <script src>/<link href> in runner.html with it, and make
  // runner.wasm/the side modules fetchable only under that same stamp via the
  // locateFile hook runner.html already has.
  const hash = createHash('sha256');
  for (const name of [...copiedFiles].sort()) {
    hash.update(name + '\0');
    hash.update(await readFile(join(dest, name)));
  }
  const stamp = hash.digest('hex').slice(0, 12);

  const htmlPath = join(dest, 'runner.html');
  const rawHtml = await readFile(htmlPath, 'utf8');
  // Applied before stamping: it inserts its own <style>/<script> before
  // </head> too, and does so first so the single </head> left afterwards is
  // still there for the stamp step's own insertion right below.
  const html = patches.runnerPage(rawHtml);
  const stampedSrcs = [];
  let stamped = html.replace(/(<script[^>]*\ssrc=")([^"?]+\.js)(")/g, (_, pre, src, post) => {
    stampedSrcs.push(src);
    return `${pre}${src}?v=${stamp}${post}`;
  });
  stamped = stamped.replace(/(<link[^>]*\shref=")([^"?]+\.css)(")/g, (_, pre, src, post) => {
    stampedSrcs.push(src);
    return `${pre}${src}?v=${stamp}${post}`;
  });
  must(stampedSrcs.length, 'runner.html: no external scripts to stamp');
  for (const src of stampedSrcs)
    must(await exists(join(dest, src)), `runner.html stamped "${src}" but it was not copied`);
  must(stamped.includes('window.__grBuildStamp'),
    'runner.html: no locateFile hook found -- the stamp would not reach runner.wasm/side modules');
  must(stamped.includes('</head>'), 'runner.html: no </head> to insert the build stamp before');
  stamped = stamped.replace('</head>', `  <script>window.__grBuildStamp = ${JSON.stringify(stamp)};</script>\n  </head>`);
  await writeFile(htmlPath, stamped);

  console.log(`runner/build: copied ${copiedFiles.length} files (stamp ${stamp}), ` +
    `side modules: ${sideModules.join(', ')}`);
  return { copiedFiles };
}

// ---- 4. the flowgraphs + index.json -----------------------------------------------

async function copyExampleFlowgraphs() {
  const dest = join(SITE, 'example_flowgraphs');
  await mkdir(dest, { recursive: true });
  const leftOut = new Set(); // --public: examples whose recording is left out
  const allFlowgraphs = [];
  for (const rel of VARIANT === 'full' ? await findExampleFlowgraphs(EXAMPLES_SRC) : STARTERS) {
    const uses = PUBLIC ? [...(await readFile(join(EXAMPLES_SRC, rel), 'utf8')).matchAll(/^\s+recording: (['"]?)(.+?)\1$/gm)].map(m => m[2]) : [];
    if (uses.some(key => withoutLicence.has(key))) leftOut.add(rel.replace(/\.grc$/, '')); else allFlowgraphs.push(rel);
  }
  if (PUBLIC) console.log(`--public: without ${withoutLicence.size} recordings that state no licence, and ${leftOut.size} examples that need them: ${[...leftOut].join(', ')}`);
  const starterSet = new Set(STARTERS);
  // name the runner (scroll-runner-stage.mjs's injected script) can look up by
  // #example=<name> -- same string gui-heights.json is keyed by, below.
  const heights = {}, titles = {}, prints = {}; // titles.json is for the app's own start screen, prints: see text-output.mjs
  for (const rel of allFlowgraphs) {
    const src = join(EXAMPLES_SRC, rel);
    must(await exists(src), `missing ${src} -- a listed flowgraph is not in upstream/example_flowgraphs`);
    // Some titles begin with the name of the course they were made for: too long for a phone's top bar.
    const text = (await readFile(src, 'utf8')).replace(/^(\s+title: ['"]?)PySDR: /m, '$1');
    const isStarter = starterSet.has(rel);
    // Only the starters get the full stacking treatment (needs a shape the other
    // 114 aren't guaranteed to have -- see patches.exampleFlowgraph's doc).
    const patched = isStarter ? patches.starterFlowgraph(text, rel) : { text: patches.exampleFlowgraph(text, rel), height: 0 };
    const out = join(dest, rel);
    await mkdir(dirname(out), { recursive: true });
    await writeFile(out, patched.text);

    const exampleName = rel.replace(/\.grc$/, '');
    const titleMatch = /^\s+title: (['"]?)(.+?)\1$/m.exec(text)?.[2];
    must(!isStarter || titleMatch, `${rel}: no title in its Options block`);
    if (titleMatch) titles[exampleName] = titleMatch;
    if (patched.height > 0) heights[exampleName] = patched.height;
    if (patches.textKind(text)) prints[exampleName] = patches.textKind(text);
  }
  if (STARTERS.every(rel => allFlowgraphs.includes(rel))) patches.checkStarterFlowgraphs();
  await writeFile(join(dest, 'index.json'), JSON.stringify(allFlowgraphs.slice().sort()));
  await writeFile(join(dest, 'gui-heights.json'), JSON.stringify(heights));
  await writeFile(join(dest, 'titles.json'), JSON.stringify(titles));
  await writeFile(join(dest, 'text-output.json'), JSON.stringify(prints));
  console.log(`example_flowgraphs: ${allFlowgraphs.length} .grc (${VARIANT === 'full' ? `${starterSet.size} of them` : 'all'} full-width GUI layout + ctrlpanel patches applied)`);
  console.log(`gui-heights.json: ${Object.keys(heights).length} of ${allFlowgraphs.length} flowgraphs given an explicit stage height`);
  console.log(`text-output.json: ${Object.keys(prints).length} flowgraphs answer in text`);
  console.log(`titles.json: ${Object.keys(titles).length} of ${allFlowgraphs.length} flowgraphs have a title`);
  await tidyPages(leftOut);
  if (VARIANT === 'full') await copyCuratedExamples(dest, new Set(allFlowgraphs.map(f => f.replace(/\.grc$/, ''))), leftOut);
}

// The plain pages (/cgran/, /examples/<name>/): links to what is not in the app. The website makes its
// example lists (/examples/, /examples/<group>/) on the server; ours is the start page.
// With --public also the pages about the examples it leaves out, and the links to them.
async function tidyPages(leftOut) {
  if (VARIANT !== 'full') return;
  const urls = [...leftOut].map(name => `/examples/${name.toLowerCase().replaceAll('_', '-')}/`);
  for (const url of urls) {
    must(await exists(join(SITE, url, 'index.html')), `${url} is not a page: how upstream names them has changed`);
    await rm(join(SITE, url), { recursive: true });
  }
  const pages = [];
  for (const entry of await readdir(SITE, { recursive: true, withFileTypes: true }))
    if (entry.isFile() && entry.name === 'index.html' && /^(cgran|examples)\b/.test(relative(SITE, entry.parentPath))) pages.push(join(entry.parentPath, entry.name));
  must(pages.length > 100, `only ${pages.length} pages in cgran/ and examples/`);
  const there = new Set(pages.map(p => `/${relative(SITE, dirname(p))}/`));
  for (const path of pages) {
    let text = await readFile(path, 'utf8');
    for (const url of urls) text = text.replace(new RegExp(`\\s*<li><a href="${url}"[^]*?</li>`, 'g'), '').replace(new RegExp(`<a [^>]*href="${url}"[^]*?</a>`, 'g'), '');
    text = text.replace(/<ul[^>]*>\s*<\/ul>/g, '<p>Its examples are not in this version of the app: the authors of the recordings they play state no licence.</p>')
      .replace(/<a href="\/(privacy|terms)\.html">[^<]*<\/a>/g, '')
      .replace(/href="(\/examples\/[^"#?]*)"/g, (all, url) => there.has(url) ? all : 'href="/app/start.html"');
    must(!/(privacy|terms)\.html/.test(text), `${path}: still links to the website's legal pages`);
    await writeFile(path, text);
  }
}

// web/examples-curated.json: the result of tests/examples.mjs (every full-
// variant example opened in desktop Chrome, sorted into runs/needs-usb/
// needs-other/broken, then corrected by hand against its own screenshots),
// with a title/description/category read off each .grc's Options block.
// web/start.html reads this as /example_flowgraphs/
// examples.json and offers only "runs" on its main list, "needs-usb" in its
// own section, and leaves the rest out (falling back to titles.json alone,
// with no state filtering, if this file is ever missing or stale).
const CURATED_EXAMPLES = join(ROOT, 'web', 'examples-curated.json');
const EXAMPLE_STATES = new Set(['runs', 'needs-usb', 'needs-other', 'broken']);

async function copyCuratedExamples(dest, currentNames, leftOut) {
  if (!(await exists(CURATED_EXAMPLES))) {
    console.log(`examples.json: not written -- ${CURATED_EXAMPLES} is missing (run tests/examples.mjs first)`);
    return;
  }
  const list = JSON.parse(await readFile(CURATED_EXAMPLES, 'utf8'));
  must(Array.isArray(list), `${CURATED_EXAMPLES}: expected a JSON array`);
  const curated = list.filter(e => !leftOut.has(e.name));
  const seen = new Set();
  for (const e of curated) {
    must(typeof e.name === 'string' && typeof e.title === 'string' &&
      typeof e.description === 'string' && typeof e.category === 'string' && EXAMPLE_STATES.has(e.state),
      `${CURATED_EXAMPLES}: malformed entry ${JSON.stringify(e)}`);
    must(currentNames.has(e.name),
      `${CURATED_EXAMPLES}: "${e.name}" is not one of this build's example_flowgraphs -- ` +
      're-run tests/examples.mjs, upstream/example_flowgraphs has moved on since it last ran');
    must(!seen.has(e.name), `${CURATED_EXAMPLES}: "${e.name}" listed twice`);
    seen.add(e.name);
  }
  const missing = [...currentNames].filter(n => !seen.has(n));
  must(!missing.length,
    `${CURATED_EXAMPLES}: missing ${missing.length} of this build's examples (not tested yet): ${missing.slice(0, 5).join(', ')}${missing.length > 5 ? ', ...' : ''}`);
  await writeFile(join(dest, 'examples.json'), JSON.stringify(curated));
  const counts = {};
  for (const e of curated) counts[e.state] = (counts[e.state] ?? 0) + 1;
  console.log(`examples.json: ${curated.length} examples, ${JSON.stringify(counts)}`);
}

// ---- 5. the one recording this script owns -------------------------------------------------

async function fetchToFile(url, destPath) {
  const response = await fetch(url);
  must(response.ok, `GET ${url} -> ${response.status} ${response.statusText}`);
  const buffer = Buffer.from(await response.arrayBuffer());
  await mkdir(dirname(destPath), { recursive: true });
  await writeFile(destPath, buffer);
  return buffer;
}

async function copyRecording() {
  const dataCache = join(RECORDINGS_CACHE, `${RECORDING.name}.sigmf-data`);
  const metaCache = join(RECORDINGS_CACHE, `${RECORDING.name}.sigmf-meta`);

  if (!(await exists(dataCache)) || !(await exists(metaCache))) {
    console.log(`recordings: downloading ${RECORDING.name} from ${RECORDING.host} (once; cached in recordings/)`);
    await fetchToFile(`${RECORDING.host}/${RECORDING.name}.sigmf-data`, dataCache);
    await fetchToFile(`${RECORDING.host}/${RECORDING.name}.sigmf-meta`, metaCache);
  }

  const dataStat = await stat(dataCache);
  must(dataStat.size === RECORDING.expectedDataBytes,
    `recordings/${RECORDING.name}.sigmf-data is ${dataStat.size} bytes, expected ${RECORDING.expectedDataBytes}`);
  const meta = JSON.parse(await readFile(metaCache, 'utf8'));
  const g = meta.global ?? {};
  must(typeof g['core:datatype'] === 'string', 'recording .sigmf-meta: missing global.core:datatype');

  const dest = join(SITE, 'recordings');
  await mkdir(dest, { recursive: true });
  if (withoutLicence.has(RECORDING.name)) return writeFile(join(dest, 'index.json'), '[]');
  await cp(dataCache, join(dest, `${RECORDING.name}.sigmf-data`));
  await cp(metaCache, join(dest, `${RECORDING.name}.sigmf-meta`));

  // Minimal R2RecordingIndexEntry the editor's loadExampleRecordings() needs
  // (recording-catalog.ts: recordingFromR2Index) so the catalog fetch that
  // audio/fm_receiver_recording.grc triggers on load succeeds locally instead
  // of 404ing or (worse, pre-patch) reaching recordings.gnuradioworld.com.
  // --variant full's other recordings (DESIGN.md section 4) append to this
  // same index.json rather than overwrite it -- this script only ever writes
  // this one entry.
  const indexEntry = {
    base_filename: RECORDING.name,
    datatype: g['core:datatype'],
    sample_rate: g['core:sample_rate'] ?? null,
    author: g['core:author'] ?? null,
    description: g['core:description'] ?? null,
    byte_length: dataStat.size,
    category: g['grworld:category'] ?? null,
    tags: Array.isArray(g['grworld:tags']) ? g['grworld:tags'] : [],
  };
  await writeFile(join(dest, 'index.json'), JSON.stringify([indexEntry]));
  console.log(`recordings: ${RECORDING.name} (${fmtBytes(dataStat.size)} data + meta)`);
}

// ---- 5b. every other recording a full-variant example needs, plus the small
//          estevez/* set for the recording picker (DESIGN.md section 4) ------
//
// recordings/ (this repo's cache, kept across runs) holds one .sigmf-data +
// .sigmf-meta pair per recording, laid out exactly as recordingDataPath() in
// upstream/editor/src/recording-catalog.ts expects to find it under site/:
// a flat `<name>.sigmf-data` for a plain key, or `<collection>/<name>.sigmf-
// data` for a key with a collection prefix (estevez/..., sdrangel/...,
// lte/..., tempest/..., gr-iridium/...) -- the runner derives this same path
// from the .grc's own `recording:` parameter, so this is what makes those
// examples find their data with no catalog lookup involved at all. A
// recording too large to fit whole was range-fetched to a shortened cut
// (see tools/fetch-recordings.mjs); its cached .sigmf-meta says so in
// core:description and gives captures a single sample_start: 0 entry.
async function walkRecordingsCache(dir, base = dir) {
  const metas = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) metas.push(...await walkRecordingsCache(p, base));
    else if (entry.name.endsWith('.sigmf-meta')) metas.push(relative(base, p).replace(/\.sigmf-meta$/, ''));
  }
  return metas;
}

// --public: the recordings that may not be passed on, because nobody says that they may.
const withoutLicence = new Set();
async function findRecordingsWithoutLicence() {
  if (!PUBLIC) return;
  for (const key of await walkRecordingsCache(RECORDINGS_CACHE))
    if (!JSON.parse(await readFile(join(RECORDINGS_CACHE, `${key}.sigmf-meta`), 'utf8')).global?.['core:license']) withoutLicence.add(key);
}

async function copyFullRecordings() {
  if (VARIANT !== 'full') return;
  const dest = join(SITE, 'recordings');
  const indexPath = join(dest, 'index.json');
  const existing = JSON.parse(await readFile(indexPath, 'utf8'));
  const have = new Set(existing.map(e => e.base_filename));

  const keys = (await walkRecordingsCache(RECORDINGS_CACHE)).sort();
  let added = 0, totalBytes = 0;
  for (const key of keys) {
    if (withoutLicence.has(key)) continue;
    if (have.has(key)) continue; // the starters' recording -- copyRecording() above already placed it
    const dataSrc = join(RECORDINGS_CACHE, `${key}.sigmf-data`);
    const metaSrc = join(RECORDINGS_CACHE, `${key}.sigmf-meta`);
    must(await exists(dataSrc), `recordings/${key}.sigmf-data missing (its .sigmf-meta is there)`);
    const dataStat = await stat(dataSrc);
    const meta = JSON.parse(await readFile(metaSrc, 'utf8'));
    const g = meta.global ?? {};
    must(typeof g['core:datatype'] === 'string', `recordings/${key}.sigmf-meta: missing global.core:datatype`);

    const dataDst = join(dest, `${key}.sigmf-data`);
    await mkdir(dirname(dataDst), { recursive: true });
    await cp(dataSrc, dataDst);
    await cp(metaSrc, join(dest, `${key}.sigmf-meta`));

    existing.push({
      base_filename: key,
      datatype: g['core:datatype'],
      sample_rate: g['core:sample_rate'] ?? null,
      author: g['core:author'] ?? null,
      description: g['core:description'] ?? null,
      license: g['core:license'] ?? null,
      frequency: g['core:frequency'] ?? null,
      byte_length: dataStat.size,
      category: g['grworld:category'] ?? null,
      collection: key.includes('/') ? key.split('/')[0] : null,
      tags: Array.isArray(g['grworld:tags']) ? g['grworld:tags'] : [],
    });
    added++; totalBytes += dataStat.size;
  }
  await writeFile(indexPath, JSON.stringify(existing));
  console.log(`recordings (full): +${added} more from recordings/ (${fmtBytes(totalBytes)}), ` +
    `${existing.length} total in recordings/index.json`);
}

// ---- 6. Pyodide (full only; DESIGN.md section 4) ----------------------------------------

// PYODIDE_DIR, same env var name and meaning as upstream's deps/fetch-pyodide.sh
// (which writes it): where the already-fetched interpreter lives on disk.
// Defaults to pyodide-files/ next to recordings/ -- a sibling of this repo's
// git-ignored dirs, not upstream/pyodide (upstream's own default), so a
// fetch run for this project never collides with one for upstream's own site.
const PYODIDE_DIR = process.env.PYODIDE_DIR ?? join(ROOT, 'pyodide-files');

async function copyPyodide() {
  if (VARIANT !== 'full') return;
  const files = await readdir(PYODIDE_DIR).catch(() => null);
  if (!files) {
    console.log(`pyodide: absent (${PYODIDE_DIR}) -- run upstream/deps/fetch-pyodide.sh with ` +
      `PYODIDE_DIR=${PYODIDE_DIR} -- Python Blocks will not run in the full site`);
    return;
  }
  const dest = join(SITE, 'pyodide');
  await mkdir(dest, { recursive: true });
  for (const f of files.filter(f => !f.startsWith('.'))) await cp(join(PYODIDE_DIR, f), join(dest, f));
  console.log(`pyodide: ${files.length} files from ${PYODIDE_DIR}`);
}

// ---- 7. our own /app/ pages (DESIGN.md 8.5) -------------------------------------------

async function copyOwnPages() {
  if (!(await exists(WEB_DIR))) {
    console.log('web/: not present yet -- skipping /app/ (start/check/fallback pages)');
    return;
  }
  const dest = join(SITE, 'app');
  await cp(WEB_DIR, dest, { recursive: true, filter: f => f !== CURATED_EXAMPLES }); // that one becomes examples.json
  const n = (await readdir(dest)).length;
  console.log(`app/: copied web/ (${n} top-level entries) -> served as /app/`);
}

// ---- 8. licence + provenance ------------------------------------------------------

async function copyLicence() {
  const src = join(UPSTREAM, 'LICENSE');
  must(await exists(src), `missing ${src}`);
  await cp(src, join(SITE, 'LICENSE'));
  const { repository } = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8'));
  await writeFile(join(SITE, 'UPSTREAM-SOURCE.txt'),
    'GNU Radio World\n' +
    'https://github.com/777arc/gnuradio-world\n' +
    'commit 510eeab\n' +
    'Licence: GPL-3.0-or-later (see LICENSE)\n' +
    '\n' +
    'Changed for this app: the editor (its frame and gestures on a phone, folder editor/) and the\n' +
    'pages of the runner (tools/patches/). The rest is the above build. The changes, and how to\n' +
    'build the app from its source:\n' +
    `${repository.url}\n` +
    `version ${sourceVersion()}\n`);

  const recordings = [];
  for (const key of (await walkRecordingsCache(join(SITE, 'recordings'))).sort()) {
    const g = JSON.parse(await readFile(join(SITE, 'recordings', `${key}.sigmf-meta`), 'utf8')).global;
    recordings.push({ name: key, author: g['core:author'], licence: g['core:license'] });
  }
  const text = thirdPartyLicences({ root: ROOT, pyodide: await exists(join(SITE, 'pyodide')) ? PYODIDE_DIR : null, recordings });
  await writeFile(join(SITE, 'THIRD-PARTY-LICENSES.txt'), text);
  console.log(`THIRD-PARTY-LICENSES.txt: ${fmtBytes(Buffer.byteLength(text))}`);
}

// The commit this build was made from. A build for passing on has to be one that others can get.
function sourceVersion() {
  const git = (...args) => { try { return execFileSync('git', ['-C', ROOT, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return null; } };
  const commit = git('rev-parse', '--short=10', 'HEAD'), changed = git('status', '--porcelain');
  if (PUBLIC && (!commit || changed)) console.warn('WARNING: not everything is committed, so this build does not match a published source.');
  return commit ? commit + (changed ? ' with changes' : '') : 'unknown';
}

// ---- 9. report what was left out, largest first ------------------------------------

async function reportExcluded(editorExcluded, runnerCopiedFiles) {
  const items = [...editorExcluded];
  if (VARIANT === 'starter') {
    const kept = new Set(runnerCopiedFiles);
    for (const name of await readdir(RUNNER_BUILD)) {
      const full = join(RUNNER_BUILD, name);
      if (!kept.has(name)) items.push([full, `runner/build/${name}`]);
    }
  }
  const sized = [];
  for (let [full, label] of items) {
    let size = await sizeOf(full).catch(() => 0);
    if (label === 'editor/dist/wiki') {
      size -= await stat(join(full, 'index.json')).then(s => s.size).catch(() => 0);
      label = 'editor/dist/wiki (pages only -- index.json is kept)';
    }
    sized.push([label, size]);
  }
  sized.sort((a, b) => b[1] - a[1]);
  console.log('\nLeft out of site/ (largest first):');
  let total = 0;
  for (const [label, size] of sized) { total += size; console.log(`  ${fmtBytes(size).padStart(9)}  ${label}`); }
  console.log(`  (${fmtBytes(total)} excluded in total)`);
  if (VARIANT === 'starter') {
    console.log('Pyodide: not included -- no starter flowgraph uses a Python Block.');
  } else if (!(await exists(join(SITE, 'pyodide')))) {
    console.log('Pyodide: not included -- see upstream/deps/fetch-pyodide.sh (DESIGN.md section 4).');
  }
}

// site/ is a symlink to one of these, swapped in only once a build is fully
// done (see main()) -- so another program (build-apk.sh, a test) reading site/
// while this script runs only ever sees either a complete previous build or a
// complete new one, never a half-written one.
function freshBuildDirName() {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, 'Z');
  return `${SITE_NAME}-${stamp}`;
}

async function swapInNewSite(buildDirName) {
  // A plain (non-symlink) site/ left over from before this build/swap
  // mechanism existed. One-time cleanup so the rename below -- which only
  // replaces a file or a symlink, never a non-empty directory -- has
  // somewhere to land. Only happens the first time this runs after the
  // change; every run after that, site/ is already a symlink.
  const priorIsPlainDir = await lstat(SITE_LINK).then(s => s.isDirectory() && !s.isSymbolicLink()).catch(() => false);
  if (priorIsPlainDir) await rm(SITE_LINK, { recursive: true, force: true });

  // Relative target (both are siblings directly under ROOT) so the link
  // keeps working if this whole project directory is ever moved/copied.
  await unlink(SITE_LIVE_LINK_TMP).catch(() => {}); // stale leftover from an interrupted run
  await symlink(buildDirName, SITE_LIVE_LINK_TMP);
  // Atomic: rename() replaces whatever is currently at SITE_LINK (old
  // symlink or, after the one-time cleanup above, nothing) with the new
  // symlink in a single syscall -- no window where site/ is missing or half
  // one build, half the other.
  await rename(SITE_LIVE_LINK_TMP, SITE_LINK);
}

async function cleanOldBuildDirs(keepDirName) {
  for (const entry of await readdir(ROOT, { withFileTypes: true })) {
    if (entry.isDirectory() && entry.name.startsWith(`${SITE_NAME}-2`) && entry.name !== keepDirName)
      await rm(join(ROOT, entry.name), { recursive: true, force: true });
  }
}

async function main() {
  await checkEditorBuiltWithLocalRecordings();
  if (VARIANT === 'full') await checkFullExclusions();

  const buildDirName = freshBuildDirName();
  SITE = join(ROOT, buildDirName);
  await mkdir(SITE, { recursive: true });

  await findRecordingsWithoutLicence();
  const editorExcluded = await copyEditorShell();
  const { copiedFiles: runnerCopiedFiles } = await copyRunnerBuild();
  await copyExampleFlowgraphs();
  await copyRecording();
  await copyFullRecordings();
  await copyPyodide();
  await copyOwnPages();
  await copyLicence();

  const totalSize = await sizeOf(SITE);
  console.log(`\n${buildDirName}/ (--variant ${VARIANT}${PUBLIC ? ' --public' : ''}) total: ${fmtBytes(totalSize)}`);
  await reportExcluded(editorExcluded, runnerCopiedFiles);

  // Only now, with the build fully written and verified (every must() above
  // already would have thrown otherwise), make it the one site/ points to.
  await swapInNewSite(buildDirName);
  console.log(`${SITE_NAME}/ -> ${buildDirName}/ (swapped in atomically)`);
  await cleanOldBuildDirs(buildDirName);
}

main().catch(async err => {
  console.error(err);
  // The half-finished folder: site/ still points to the last good one.
  if (SITE !== SITE_LINK && await realpath(SITE_LINK).catch(() => null) !== SITE) await rm(SITE, { recursive: true, force: true });
  process.exit(1);
});

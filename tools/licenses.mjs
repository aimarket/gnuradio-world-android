// Collects the licence of every part inside the app into one text, which make-site.mjs
// writes to THIRD-PARTY-LICENSES.txt. Read from the sources the app was built from,
// so a part that is added or updated upstream brings its own text along.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const IS_TEXT = /^(licen[sc]e|copying|copyright|notice)([._-].*)?$/i;
const read = path => readFileSync(path, 'utf8').replace(/\r/g, '').trimEnd();

/** The npm packages that `folder`/package.json brings along, with everything they need themselves. */
function npmPackages(folder) {
  const found = new Map(), root = join(folder, 'node_modules');
  const visit = (name, from) => {
    let dir = from; // the nearest node_modules counts, as in Node
    while (!existsSync(join(dir, 'node_modules', name, 'package.json'))) { if (dir === folder) return; dir = dir.slice(0, dir.lastIndexOf('/node_modules/')); }
    const path = join(dir, 'node_modules', name), info = JSON.parse(read(join(path, 'package.json'))), id = `${name} ${info.version}`;
    if (found.has(id)) return;
    found.set(id, { path, licence: info.license ?? '' });
    for (const next of Object.keys(info.dependencies ?? {})) if (!next.startsWith('@types/')) visit(next, path);
  };
  if (!existsSync(root)) throw new Error(`missing ${root}: the licences of its packages are read from there`);
  for (const name of Object.keys(JSON.parse(read(join(folder, 'package.json'))).dependencies ?? {})) visit(name, folder);
  return found;
}

/**
 * @param root the project folder
 * @param pyodide folder with the Python files, or null if they are not in this build
 * @param recordings [{ name, author, licence }] of this build
 */
export function thirdPartyLicences({ root, pyodide, recordings }) {
  const upstream = join(root, 'upstream'), own = name => read(join(root, 'tools/license-texts', name));
  const gpl = read(join(upstream, 'LICENSE')), parts = []; // [name, text]
  const add = (name, text) => parts.push([name, text]);
  const folder = (name, path, otherwise) => {
    const files = readdirSync(path).filter(f => IS_TEXT.test(f)).sort();
    if (!files.length && !otherwise) throw new Error(`no licence found for ${name} in ${path}`);
    for (const f of files) add(files.length > 1 ? `${name} (${f})` : name, read(join(path, f)));
    if (!files.length) add(name, otherwise);
  };

  // GNU Radio and its add-on modules. A few carry their licence only at the top of their source files: GPL-3.0-or-later.
  add('GNU Radio World', gpl);
  for (const [, name] of read(join(upstream, '.gitmodules')).matchAll(/^\s*path = (.+)$/gm)) folder(name === 'gnuradio' ? 'GNU Radio' : name, join(upstream, name), gpl);
  // Libraries compiled in
  const deps = join(upstream, 'deps/src');
  for (const d of readdirSync(deps, { withFileTypes: true })) if (d.isDirectory()) folder(d.name, join(deps, d.name));
  add('Qt 6.9.1 for WebAssembly (GPL-3.0; source: https://download.qt.io/official_releases/qt/6.9/6.9.1/)', gpl);
  const em = join(root, 'toolchain/home/emsdk/upstream/emscripten');
  folder('Emscripten', em);
  add('musl', read(join(em, 'system/lib/libc/musl/COPYRIGHT')));
  for (const d of ['libcxx', 'libcxxabi', 'compiler-rt']) folder(d, join(em, 'system/lib', d));
  // JavaScript
  for (const [name, { path, licence }] of [...npmPackages(join(upstream, 'editor')), ...npmPackages(join(upstream, 'runner'))]) folder(name, path, `${licence || 'see its page on npmjs.com'} (its package has no licence text)`);
  // Python
  if (pyodide) {
    add('Pyodide (source: https://github.com/pyodide/pyodide)', own('MPL-2.0.txt'));
    add('Python', own('Python.txt'));
    for (const wheel of readdirSync(pyodide).filter(f => f.endsWith('.whl'))) {
      const path = join(pyodide, wheel), name = wheel.split('-').slice(0, 2).join(' ');
      const files = execFileSync('unzip', ['-Z1', path], { encoding: 'utf8' }).split('\n').filter(f => /(^|[/_])(licen[sc]e|copying)[^/]*$/i.test(f));
      if (!files.length) throw new Error(`no licence found in ${path}`);
      for (const f of files) add(`${name} (${f})`, execFileSync('unzip', ['-p', path, f], { encoding: 'utf8' }).replace(/\r/g, '').trimEnd());
    }
  }
  // The Android side
  add('AndroidX libraries', own('Apache-2.0.txt'));

  // The same text only once, with everything it belongs to above it.
  const texts = new Map();
  for (const [name, text] of parts) { const key = text.replace(/\s+/g, ' ').trim(); if (!texts.has(key)) texts.set(key, { names: [], text }); if (!texts.get(key).names.includes(name)) texts.get(key).names.push(name); }
  const line = '='.repeat(78);
  const by = recordings.map(r => `  ${r.name}\n      ${r.author || 'author not stated'}; ${r.licence || 'licence not stated'}`);
  return ['Licences of the parts inside GNU Radio Offline', '',
    'The app as a whole: GPL-3.0-or-later. Its source is named in UPSTREAM-SOURCE.txt.', '',
    `The recordings (${recordings.length}; long ones are shortened):`, ...by, '',
    'The block descriptions ("Wiki Docs") are from the GNU Radio wiki, https://wiki.gnuradio.org,',
    'CC BY-SA 4.0 (https://creativecommons.org/licenses/by-sa/4.0/). Each names its page.', '',
    ...[...texts.values()].flatMap(({ names, text }) => [line, ...names, line, '', text, ''])].join('\n') + '\n';
}

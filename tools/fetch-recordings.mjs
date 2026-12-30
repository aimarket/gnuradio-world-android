#!/usr/bin/env node
// Fetches the radio recordings for the app into recordings/, about 195 MB, from
// GNU Radio World's own storage. What is there already and right is kept.
//
//   node tools/fetch-recordings.mjs        (OUT=folder writes somewhere else)
//
// tools/recordings/ says what belongs in the app: list.json has the size and
// the checksum of each, the .sigmf-meta files its author, description and
// licence. Six are too long for a phone: of those only a part is fetched, from
// the byte "from" on, and their description says "shortened".
import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

const ROOT = join(import.meta.dirname, '..'), LIST = join(ROOT, 'tools/recordings'), OUT = process.env.OUT ?? join(ROOT, 'recordings');
const HOST = 'https://recordings.gnuradioworld.com/';
const list = Object.entries(JSON.parse(await readFile(join(LIST, 'list.json'), 'utf8')));
const right = (data, { bytes, sha256 }) => data?.length === bytes && createHash('sha256').update(data).digest('hex') === sha256;

let fetched = 0, kept = 0;
async function one([name, want]) {
  const path = join(OUT, name + '.sigmf-data');
  await mkdir(dirname(path), { recursive: true });
  if (right(await readFile(path).catch(() => null), want)) kept++;
  else {
    const range = want.from === undefined ? {} : { Range: `bytes=${want.from}-${want.from + want.bytes - 1}` };
    const answer = await fetch(HOST + name.split('/').map(encodeURIComponent).join('/') + '.sigmf-data', { headers: range });
    if (answer.status !== (range.Range ? 206 : 200)) throw new Error(`${name}: the server answered ${answer.status}`);
    const data = Buffer.from(await answer.arrayBuffer());
    if (!right(data, want)) throw new Error(`${name}: not the expected recording (${data.length} bytes), it may have been replaced`);
    await writeFile(path + '.part', data);
    await rename(path + '.part', path);
    fetched++;
    console.log(`${(data.length / 1e6).toFixed(1).padStart(6)} MB  ${name}`);
  }
  await cp(join(LIST, name + '.sigmf-meta'), join(OUT, name + '.sigmf-meta'));
}
const todo = [...list];
await Promise.all(Array.from({ length: 4 }, async () => { while (todo.length) await one(todo.shift()); }));
console.log(`${list.length} recordings in ${OUT}: ${fetched} fetched, ${kept} were there`);

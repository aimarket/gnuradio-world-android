// Loads a recording into memory once instead of asking for piece after piece
// while it plays. The FM recording made about 11 requests a second that way,
// and inside an Android WebView each one goes through the app's Java code. The
// recording is 8 MB and comes from the app itself, so streaming gains nothing.
// It costs about 20 ms more silence in the first second, while the recording
// loads. After that desktop Chrome has no sound gaps with or without it.
// Larger files still stream as upstream wrote it.
//
// Only ever applied to the copy in site/runner/build/.

const MARKER = "  if (!source || !Number.isSafeInteger(source.size))\n    throw new Error('invalid browser input descriptor');\n";
const LIMIT = 32 * 1024 * 1024;

export function apply(js, pathForErrors = 'browser_file_reader.js') {
  if (js.split(MARKER).length !== 2) throw new Error(`recording-in-memory patch: ${pathForErrors}: marker not found exactly once`);
  if (!js.includes("source.file.slice(start, end)")) throw new Error(`recording-in-memory patch: ${pathForErrors}: the reader for local files has changed`);
  return js.replace(MARKER, MARKER + `  // Added by tools/patches/recording-in-memory.mjs.
  if (source.kind !== 'local' && source.size <= ${LIMIT}) {
    const response = await fetch(source.url);
    if (!response.ok) throw new Error(\`could not load the recording (HTTP \${response.status})\`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength !== source.size)
      throw new Error(\`the recording has \${bytes.byteLength} bytes instead of \${source.size}\`);
    source.file = { slice: (start, end) => ({ arrayBuffer: async () => bytes.slice(start, end).buffer }) };
    source.kind = 'local';
  }
`);
}

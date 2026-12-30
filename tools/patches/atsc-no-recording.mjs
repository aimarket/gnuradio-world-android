// The ATSC transmitter also records what it sends, to atsc.cfile: 86 MB per
// second. Files live in memory here, so the page grew from 1.5 to 12 GB in a
// minute; a phone ends it long before. The plot shows the same signal.
export function apply(grcText, rel) {
  if (rel !== 'dtv/atsc_tx.grc') return grcText;
  const sink = /(\n +id: blocks_file_sink\n(?:(?!- +name:).*\n)*? +state: )enabled\n/;
  if (!sink.test(grcText)) throw new Error(`atsc-no-recording patch: ${rel}: no enabled blocks_file_sink there any more`);
  return grcText.replace(sink, '$1disabled\n');
}

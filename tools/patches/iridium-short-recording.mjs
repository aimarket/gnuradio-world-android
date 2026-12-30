// The Iridium recording in the app is 0.17 s long, cut from 1.3 s to save
// 100 MB. The burst tagger first listens for history_size transforms to learn
// the noise level, 0.35 s with upstream's 512, so it found nothing at all.
// With 64 it decodes 21 frames of the short recording.
//
// And memory: every burst being followed gets room for max_burst_len samples,
// 90 ms with upstream's number, and up to 500 finished ones may wait for the
// decoder. That came to 2.9 GB, and a phone with 4 GB ended the page. Iridium's
// bursts last 20 ms at most: 30 ms is enough, and with 8 allowed to wait the
// tagger waits too (it drops nothing). Same frames, same bits, 0.9 GB.
const CHANGES = [["history_size: '512'", "history_size: '64'"], ["value: '1080000'", "value: '360000'"], ["max_outstanding: '500'", "max_outstanding: '8'"]];

export function apply(grcText, rel) {
  if (rel !== 'gr-iridium/iridium_recording.grc') return grcText;
  return CHANGES.reduce((text, [from, to]) => {
    if (text.split(from).length !== 2) throw new Error(`iridium-short-recording patch: ${rel}: ${from} is not there exactly once`);
    return text.replace(from, to);
  }, grcText);
}

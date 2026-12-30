// Turns off a QT GUI plot's built-in control panel (Trace Options, Axis
// Options, FFT, ...) when it is on: that panel is a fixed-width strip taken
// out of the plot itself, and at the widths stack-gui-layout.mjs now gives
// these plots (full screen width, ~360px on a phone), a panel eating roughly
// half of that leaves well under the ~250px a plot needs to read. Of the
// starter flowgraphs, only analog/noise_awgn_psd's freq_sink has it on; this is
// written generally (any `ctrlpanel: 'True'`) rather than special-cased to that
// one flowgraph, so a new starter is covered automatically.
//
// Only ever applied to the copy written into site/example_flowgraphs/.

export function apply(grcText, pathForErrors) {
  let count = 0;
  const text = grcText.replace(/ctrlpanel:\s*'True'/g, () => { count++; return "ctrlpanel: 'False'"; });
  if (count) console.log(`ctrlpanel-off patch: ${pathForErrors}: turned off ${count} control panel(s)`);
  return text;
}

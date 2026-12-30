// Shows the filter's number of taps next to the sliders, so that the effect of
// the transition width is visible. Upstream's flowgraph shows no tap count; this
// adds one with a label block. The formula is GNU Radio's own
// (firdes::compute_ntaps, Hamming window: 53 dB).
const FILE = 'filter/filters_lowpass_interference.grc';
const BEFORE = '-   name: samp_rate\n    id: variable\n';
const LAYOUT = `"transition":[7,0,5,1]}'`;

export function apply(grcText, rel) {
  if (rel !== FILE) return grcText;
  for (const need of [BEFORE, LAYOUT, 'win: window.WIN_HAMMING\n', 'width: transition\n'])
    if (!grcText.includes(need)) throw new Error(`tap-count patch: ${rel}: ${JSON.stringify(need)} is gone, check the formula and the place`);
  if (grcText.includes('variable_qtgui_label')) throw new Error(`tap-count patch: ${rel}: upstream shows a label now, this patch may be unnecessary`);
  return grcText.replace(BEFORE, `-   name: tap_count
    id: variable_qtgui_label
    parameters:
        comment: ''
        formatter: None
        gui_hint: ''
        label: Filter taps
        type: int
        value: int(53 * samp_rate / (22 * transition)) // 2 * 2 + 1
    states:
        coordinate: [760, 190]
        rotation: 0
        state: enabled
${BEFORE}`).replace(LAYOUT, `"transition":[7,0,4,1],"tap_count":[11,0,1,1]}'`);
}

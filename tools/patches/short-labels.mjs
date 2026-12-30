// Shortens slider labels that are too long for a phone. Label, slider and
// number share one line of 360 px; with "Noise voltage (same channel for all
// three)" the slider itself was left 15 px wide. Only the copy in site/ changes.

const SHORT = {
  'Noise voltage (same channel for all three)': 'Noise voltage',
  'Frequency spacing, delta f (Hz)': 'Spacing (Hz)',
  'Normalized max Doppler, fD*Ts': 'Doppler, fD*Ts',
  'Frequency offset (cycles/sample)': 'Freq. offset',
  'Timing offset (epsilon)': 'Timing offset',
  'Sampling instant (samples)': 'Sampling instant',
  'Tone frequency (Hz)': 'Tone (Hz)',
  'DC offset amplitude': 'DC offset',
  'Low-pass cutoff (Hz)': 'Cutoff (Hz)',
  'Transition width (Hz)': 'Transition (Hz)',
};

const used = new Set();

export function apply(grcText) {
  return grcText.replace(/^(\s+label: )(['"]*)(.+?)\2$/gm, (line, key, quote, label) => {
    if (!(label in SHORT)) return line;
    used.add(label);
    return `${key}${quote}${SHORT[label]}${quote}`;
  });
}

// Call after all flowgraphs: a label that no longer exists means upstream changed it.
export function checkAllUsed() {
  const missing = Object.keys(SHORT).filter(l => !used.has(l));
  if (missing.length) throw new Error(`short-labels patch: not found in any flowgraph: ${missing.join('; ')}`);
}

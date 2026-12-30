import { NARROW_LAYOUT_WIDTH } from './constants';

/**
 * Width of the Time, Frequency and IQ plots. On a phone the spectrogram leaves
 * 147px for its ruler and minimap, which these plots don't have.
 */
export const plotWidth = (spectrogramWidth: number): number =>
  window.innerWidth < NARROW_LAYOUT_WIDTH ? window.innerWidth - 24 : spectrogramWidth;

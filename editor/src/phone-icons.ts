// Line icons, 24 x 24, drawn with the text colour.
const PATHS = {
  back: 'M19 12H5M12 19l-7-7 7-7',
  more: 'M12 5v.01M12 12v.01M12 19v.01',
  undo: 'M9 14L4 9l5-5M4 9h10a6 6 0 010 12h-3',
  redo: 'M15 14l5-5-5-5M20 9H10a6 6 0 000 12h3',
  add: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  fill: 'M8 3H5a2 2 0 00-2 2v3M21 8V5a2 2 0 00-2-2h-3M3 16v3a2 2 0 002 2h3M16 21h3a2 2 0 002-2v-3',
  shrink: 'M8 3v3a2 2 0 01-2 2H3M21 8h-3a2 2 0 01-2-2V3M3 16h3a2 2 0 012 2v3M16 21v-3a2 2 0 012-2h3',
  close: 'M18 6L6 18M6 6l12 12',
  file: 'M14 3H7a2 2 0 00-2 2v14a2 2 0 002 2h10a2 2 0 002-2V8zM14 3v5h5',
  open: 'M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2z',
  save: 'M12 4v11M7 11l5 5 5-5M5 20h14',
  paste: 'M9 4h6v3H9zM9 5H6a1 1 0 00-1 1v14a1 1 0 001 1h12a1 1 0 001-1V6a1 1 0 00-1-1h-3',
  copy: 'M9 9h10a1 1 0 011 1v10a1 1 0 01-1 1H9a1 1 0 01-1-1V10a1 1 0 011-1zM5 15H4a1 1 0 01-1-1V4a1 1 0 011-1h10a1 1 0 011 1v1',
  edit: 'M4 6h16M4 12h16M4 18h16M9 4v4M15 10v4M8 16v4',
  rotate: 'M20 11a8 8 0 10-2.3 6.3M20 4v7h-7',
  power: 'M12 3v9M17.7 6.3a8 8 0 11-11.4 0',
  trash: 'M4 7h16M10 11v6M14 11v6M6 7l1 13a1 1 0 001 1h8a1 1 0 001-1l1-13M9 7V4h6v3',
  several: 'M4 4h9v9H4zM11 16v3a1 1 0 001 1h7a1 1 0 001-1v-7a1 1 0 00-1-1h-3',
  examples: 'M4 5h6v5H4zM14 14h6v5h-6zM10 7.500h4a2 2 0 012 2V14M4 14h6v5H4z',
  check: 'M5 13l4 4L19 7',
  chevron: 'M6 9l6 6 6-6',
} as const;

export type IconName = keyof typeof PATHS;

export function icon(name: IconName, size = 22): string {
  const width = name === 'more' ? 3.2 : 1.8;
  return `<svg class="ph-icon" viewBox="0 0 24 24" style="width:${size}px;height:${size}px" fill="none" stroke="currentColor" ` +
    `stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${PATHS[name]}"/></svg>`;
}

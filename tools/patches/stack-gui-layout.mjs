// Rewrites a flowgraph's GUI Layout block so every widget is one full-width
// row, top to bottom in its original row order, with a height picked for what
// kind of widget it is rather than whatever it had in the desktop-sized
// original.
//
// Why full width at all: on a 360px-wide phone, a tile that is e.g. 4 of 12
// columns wide is 120px -- a plot squeezed into that is unreadable, and a
// strip that narrow is what several of the starter flowgraphs' .grc files
// ask for (they were laid out for a desktop-sized window). gui-layout.ts/.hpp
// have no "narrow screen" mode of their own (docs/gui-layout.md): the grid is
// a fixed columns x rows spec baked into the .grc, so the only lever here is
// the spec itself.
//
// Why by widget kind rather than keeping the original height: widgets that
// share a row on a desktop (3 constellation plots side by side, each sized to
// fill a third of the width) would, stacked with their original row-span, make
// the column far too high. On a screen that can't scroll,
// apply_gui_layout() (runner.cpp) then scales row_height down to whatever fits,
// and plot titles overlap their own canvas. So the runner's page scrolls
// instead of shrinking (tools/patches/scroll-runner-stage.mjs), and each widget
// is sized here for what it needs at full width: a constellation reads best
// close to square, a spectrum/time/eye/histogram plot is wide and short, a
// slider is one row. See HEIGHT_ROWS below for the exact numbers.
//
// This only ever touches the copy written into site/example_flowgraphs/; the
// .grc files under upstream/example_flowgraphs/ are never written to.

// One row is this many px: a slider is one row.
export const ROW_HEIGHT_PX = 45;

// Rows per widget kind, at ROW_HEIGHT_PX. Picked so that, multiplied out:
//  - a control (slider) is one ~45px row -- just enough to hold it.
//  - a constellation plot is 6 rows (270px) -- "about as high as its own
//    drawing area is wide" once margins/axes eat into the full 360px width.
//  - every other plot kind (spectrum, waterfall, time-domain, eye diagram,
//    histogram) is wide and short, not square: 5 rows (225px).
//  - a progress widget (the one wasm_gr_world_recording/wasm_sigmf_source can
//    carry) is a thin bar, one row.
// A block id not in this table falls back to CONTROL rows with a logged
// warning rather than failing the build -- better a slightly-off height than
// a broken site/, and it is something to come back and add here.
const HEIGHT_ROWS = {
  variable_qtgui_range: 1,
  variable_qtgui_label: 1,
  qtgui_const_sink_x: 6,
  qtgui_freq_sink_x: 5,
  qtgui_waterfall_sink_x: 5,
  qtgui_time_sink_x: 5,
  qtgui_eye_sink_x: 5,
  qtgui_histogram_sink_x: 5,
  wasm_gr_world_recording: 1,
  wasm_sigmf_source: 1,
};
const FALLBACK_ROWS = 1;

const BLOCK_MARKER = 'id: wasm_gui_layout';

// name -> block id, by scanning every top-level `-   name: X` / `id: Y` pair
// in the .grc (the same shape every block entry has, GUI Layout included).
function blockIdsByName(grcText) {
  const byName = new Map();
  const re = /^-   name: (\S+)\n\s+id: (\S+)/gm;
  let m;
  while ((m = re.exec(grcText))) byName.set(m[1], m[2]);
  return byName;
}

export function apply(grcText, pathForErrors) {
  const blockAt = grcText.indexOf(BLOCK_MARKER);
  if (blockAt === -1)
    throw new Error(`stack-gui-layout patch: ${pathForErrors} has no wasm_gui_layout block -- ` +
      'every flowgraph should have one (docs/gui-layout.md: "a singleton, like Options")');

  // The block is a handful of `key: value` lines; `layout:`, `columns:` and
  // `row_height:` are single-line scalars quoted with '. Scan only within
  // this block (up to the next top-level `-   name:` or `connections:`) so a
  // coincidental match elsewhere in the file can't be mistaken for it.
  const blockEnd = (() => {
    const next = grcText.slice(blockAt).search(/\n-   name:|\nconnections:/);
    return next === -1 ? grcText.length : blockAt + next;
  })();
  const block = grcText.slice(blockAt, blockEnd);

  const layoutMatch = block.match(/layout:\s*'((?:[^'\\]|\\.)*)'/);
  if (!layoutMatch)
    throw new Error(`stack-gui-layout patch: ${pathForErrors}: no quoted layout: '...' found ` +
      'in the wasm_gui_layout block');
  const columnsMatch = block.match(/columns:\s*'(\d+)'/);
  if (!columnsMatch)
    throw new Error(`stack-gui-layout patch: ${pathForErrors}: no quoted columns: '...' found`);
  const columns = Number(columnsMatch[1]);
  if (!block.match(/row_height:\s*'\d+'/))
    throw new Error(`stack-gui-layout patch: ${pathForErrors}: no quoted row_height: '...' found`);

  const rawLayout = layoutMatch[1];
  if (rawLayout === '{}') {
    // Already a full-width stack (docs/gui-layout.md), so the text stays as it
    // is. The rows are still counted, because the page needs a height to scroll
    // when the phone is held sideways.
    const totalRows = [...blockIdsByName(grcText).values()].reduce((sum, id) => sum + (HEIGHT_ROWS[id] ?? 0), 0);
    return { text: grcText, totalRows, rowHeightPx: ROW_HEIGHT_PX };
  }

  let tiles;
  try { tiles = JSON.parse(rawLayout); }
  catch (error) {
    throw new Error(`stack-gui-layout patch: ${pathForErrors}: layout is not valid JSON: ${error.message}`);
  }
  const names = Object.keys(tiles);
  if (!names.length)
    throw new Error(`stack-gui-layout patch: ${pathForErrors}: layout parsed but named no widgets`);

  // [col, row, w, h] per gui-layout.ts. Sort by original (row, col) so the
  // stack reads top to bottom, left to right -- the same order a reader
  // scanning the original desktop arrangement would see.
  const ordered = names.slice().sort((a, b) => {
    const [, rowA] = tiles[a];
    const [, rowB] = tiles[b];
    if (rowA !== rowB) return rowA - rowB;
    return tiles[a][0] - tiles[b][0];
  });

  const idsByName = blockIdsByName(grcText);
  let row = 0;
  const stacked = {};
  for (const name of ordered) {
    const id = idsByName.get(name);
    let h = HEIGHT_ROWS[id];
    if (h === undefined) {
      console.warn(`stack-gui-layout patch: ${pathForErrors}: widget "${name}" ` +
        `(block id "${id ?? '(not found)'}") has no entry in HEIGHT_ROWS -- ` +
        `using the ${FALLBACK_ROWS}-row fallback`);
      h = FALLBACK_ROWS;
    }
    stacked[name] = [0, row, columns, h];
    row += h;
  }

  const newLayoutJson = JSON.stringify(stacked);
  let newBlock = block.replace(/layout:\s*'(?:[^'\\]|\\.)*'/, `layout: '${newLayoutJson}'`);
  newBlock = newBlock.replace(/row_height:\s*'\d+'/, `row_height: '${ROW_HEIGHT_PX}'`);

  // Confirm both substitutions actually took, by re-parsing rather than by
  // string inequality -- an input that already happened to match the target
  // (round_height already 45, say) is a legitimate outcome, not a failure.
  const confirmLayout = newBlock.match(/layout:\s*'((?:[^'\\]|\\.)*)'/);
  if (!confirmLayout || confirmLayout[1] !== newLayoutJson)
    throw new Error(`stack-gui-layout patch: ${pathForErrors}: layout replacement did not take`);
  const confirmRowHeight = newBlock.match(/row_height:\s*'(\d+)'/);
  if (!confirmRowHeight || Number(confirmRowHeight[1]) !== ROW_HEIGHT_PX)
    throw new Error(`stack-gui-layout patch: ${pathForErrors}: row_height replacement did not take`);

  const text = grcText.slice(0, blockAt) + newBlock + grcText.slice(blockEnd);
  return { text, totalRows: row, rowHeightPx: ROW_HEIGHT_PX };
}

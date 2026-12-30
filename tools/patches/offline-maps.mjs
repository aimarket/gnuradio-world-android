// The maps with aircraft and ships (runner/build/adsb_map.js, ais_map.js) take
// their background from tiles.openfreemap.org, and only draw their own plain
// one with a grid after that has failed. Here they always use the plain one:
// nothing is asked of another computer, and nobody waits for a timeout.
const FROM = `['light', 'dark', 'none'].includes(options.basemap)
        ? options.basemap : 'light';`;

// MapLibre's own one-finger-scrolls-the-page, two-fingers-move-or-zoom-the-
// map mode (phone touch). Both files pass the
// same options up to this line, so one anchor finds both; neither sets
// cooperativeGestures today (confirmed against the vendored MapLibre GL JS
// 6.8.0 bundle, which has supported it since well before that release).
const GESTURES = `attributionControl: true,
          preserveDrawingBuffer: true,`;

export function apply(js, name) {
  if (js.split(FROM).length !== 2) throw new Error(`offline-maps patch: ${name}: the choice of the background is not found exactly once`);
  if (!js.includes('localStyle(true)')) throw new Error(`offline-maps patch: ${name}: there is no plain background any more`);
  if (js.split(GESTURES).length !== 2) throw new Error(`offline-maps patch: ${name}: the maplibregl.Map options are not found exactly once`);
  if (js.includes('cooperativeGestures')) throw new Error(`offline-maps patch: ${name}: cooperativeGestures is already set upstream, this patch is now redundant`);
  return js.replace(FROM, `'none'; // tools/patches/offline-maps.mjs`)
    .replace(GESTURES, `cooperativeGestures: true, // tools/patches/offline-maps.mjs: one finger scrolls the page, two move the map\n          ${GESTURES}`);
}

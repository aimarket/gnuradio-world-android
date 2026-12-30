// Removes the inline Google tag (gtag.js) loader from editor/dist/index.html.
//
// Upstream injects it with a script tag that appends
// https://www.googletagmanager.com/gtag/js to <head> on every load that isn't
// framed by gnuradio.org (see the comment above it in index.html). This app
// runs with no network at all, so that request would just fail -- except our
// own test (tests/site.mjs) blocks every non-origin host and *counts* the
// attempts, and an offline phone has no DNS either, so letting it fire is
// both a wasted request and, in the test, a hard failure (count must be 0).
// Cut it at the source instead of trying to make it fail silently.
//
// Matched by a unique marker comment rather than the whole block text, so a
// harmless reflow of the surrounding HTML does not break the patch -- but the
// absence of the marker (upstream removed or renamed the feature) must still
// be a loud error, not a silent no-op that ships analytics into an offline app.
const START_MARKER = '<!-- Google tag (gtag.js).';

export function apply(html) {
  const start = html.indexOf(START_MARKER);
  if (start === -1)
    throw new Error(
      'strip-analytics patch: "' + START_MARKER + '" not found in index.html -- ' +
      'upstream\'s analytics snippet may have moved or been renamed; update this patch.');
  const scriptOpen = html.indexOf('<script>', start);
  if (scriptOpen === -1)
    throw new Error('strip-analytics patch: no <script> after the gtag comment');
  const scriptClose = html.indexOf('</script>', scriptOpen);
  if (scriptClose === -1)
    throw new Error('strip-analytics patch: no closing </script> for the gtag block');
  const end = scriptClose + '</script>'.length;
  const removed = html.slice(start, end);
  if (!removed.includes('googletagmanager.com'))
    throw new Error('strip-analytics patch: the block found does not mention ' +
      'googletagmanager.com -- refusing to cut what might be the wrong script');
  // Eat one trailing newline so the patch does not leave a blank line behind.
  const after = html.slice(end).replace(/^\n/, '');
  return html.slice(0, start) + after;
}

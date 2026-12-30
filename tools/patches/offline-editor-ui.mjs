// DESIGN.md 8.3: "In the full editor (no ?embed=1) keep upstream's
// interface, but hide what can't work offline." Five things, each either
// pure online-content (always inert with no network -- nothing to patch,
// listed here for the record) or a real offline-incompatible control this
// file removes from the DOM:
//
// - Graham, the AI assistant panel: its dock, the button that opens it and
//   the splitter beside it are always `.ai-dock`/`.ai-toggle`/`.ai-splitter`
//   (editor.css already names exactly these three classes to hide for
//   ?embed=1 -- this just hides them always instead). Graham needs a model
//   API over the network; there is no offline stand-in, so the whole panel
//   goes rather than opening onto an error.
// - Contributing a flowgraph or a recording (File > Contribute Example…,
//   Contribute Recording…): both hand off to github.com or
//   /contribute-recording/ (excluded from the site in both variants --
//   make-site.mjs's EDITOR_DIST_EXCLUDE_DIRS_*). Hidden so the menu entry
//   does not lead to a 404/blocked request instead of just not being there.
// - File > Open URL…: fetchRemoteFlowgraph() is a network GET with no
//   offline fallback. File > Open… (a local file) and Copy URL (which only
//   builds a string, no request) both stay -- neither needs the network.
// - The header's GitHub/Discord icons (`.header-link`, index.html): two
//   links to the public internet, same reasoning as Open URL.
// - Menu keyboard-shortcut hints (`.mi-key`, e.g. "Ctrl+Shift+..."): nobody
//   touching the screen has a keyboard, and on a phone-width menu they get
//   cut off at the right edge. Hidden only when the primary pointer is
//   coarse (a finger, not a mouse), so a desktop/mouse session (route B,
//   DESIGN.md) still sees them.
//
// showWelcomePopup() (main.ts) is full of website links that do not work
// offline, is cut off at phone width, and would otherwise cover the
// flowgraph on every first visit to a fresh WebView profile (this app's own
// profile, or a person's first run) -- it only skips itself when
// localStorage already has WELCOME_KEY ('gnuradio_world_welcome_seen', set
// by main.ts to '1' the first time it runs). This script sets that same key
// before main.ts's own startup code runs, so the popup never opens by
// itself at all; Help > About still opens the identical dialog on request
// (main.ts: "One dialog owns the former Welcome, Help and About content").
//
// The menu is built by JS at runtime with no stable id/class per item, so
// the three menu entries above are found by their exact label text instead
// -- the same thing a person reads to find them. A MutationObserver rather
// than a one-time scan, because `nav#menus` only gets its children once a
// menu is opened (DESIGN.md: menus are built from menu-config arrays in
// main.ts, not static markup), which can be after this script has already
// run once.

const HEAD_MARKER = '</head>';
const BODY_MARKER = '</body>';
const HIDDEN_LABELS = ['Contribute Example…', 'Contribute Recording…', 'Open URL…'];
const WELCOME_KEY = 'gnuradio_world_welcome_seen';

export function apply(html) {
  if (!html.includes(HEAD_MARKER)) throw new Error('offline-editor-ui patch: no </head> in index.html');
  if (!html.includes(BODY_MARKER)) throw new Error('offline-editor-ui patch: no </body> in index.html');

  const style = `<style>
/* tools/patches/offline-editor-ui.mjs */
.header-link, .ai-dock, .ai-toggle, .ai-splitter { display: none !important; }
@media (pointer: coarse) { .mi-key { display: none !important; } }
</style>
<script>
// In the head, so this runs before main.ts's own module script (deferred
// till after the document has parsed, i.e. after this) calls
// showWelcomePopup() -- see the long comment above.
try { localStorage.setItem(${JSON.stringify(WELCOME_KEY)}, '1'); } catch (e) { /* no storage (rare, e.g. file://) -- the popup just shows once */ }
</script>
`;

  const script = `<script>
(function () {
  // On a phone (narrow, or low and sideways) the console starts folded to
  // its bar: unfolded, it takes a third of the screen (main.ts's own
  // #workspace/.console-hidden class and toggleConsole()/#consoleToggle).
  // Only a one-time default at load -- no resize listener here re-folds or
  // re-unfolds it, so a reader's own choice holds for the rest of the visit
  // regardless of rotation after that. main.ts calls syncConsoleToggle()
  // itself during its own init (after this script -- both are deferred
  // past the parsed document, see the head script above) and reads
  // whatever class is already on #workspace, so adding the class here is
  // all this needs; nothing else (aria-expanded, the caret) has to be set
  // by hand.
  if (innerWidth < 600 || (innerHeight < 450 && innerWidth > innerHeight)) {
    var workspace = document.getElementById('workspace');
    if (workspace) workspace.classList.add('console-hidden');
  }

  var hiddenLabels = ${JSON.stringify(HIDDEN_LABELS)};
  function sweep(root) {
    var items = root.querySelectorAll('[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"]');
    for (var i = 0; i < items.length; i++) {
      var text = (items[i].textContent || '').trim();
      for (var j = 0; j < hiddenLabels.length; j++) {
        // style.display, not the hidden attribute: editor.css's own
        // ".menuitem { display:flex }" is an author rule with no !important,
        // so it beats the UA default "[hidden] { display:none }" regardless
        // of attribute-vs-class specificity (author origin always wins over
        // user-agent) -- hidden alone would not actually hide the row.
        if (text === hiddenLabels[j] || text.indexOf(hiddenLabels[j]) === 0) { items[i].style.display = 'none'; break; }
      }
    }
  }
  var menus = document.getElementById('menus');
  if (!menus) return;
  sweep(menus);
  new MutationObserver(function () { sweep(menus); })
    .observe(menus, { childList: true, subtree: true });
})();
</script>
`;

  return html.replace(HEAD_MARKER, style + HEAD_MARKER).replace(BODY_MARKER, script + BODY_MARKER);
}

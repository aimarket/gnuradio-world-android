// Shared by every page in web/ (served as /app/). Plain script, no module
// system: these pages must also work opened in an ordinary desktop browser
// (DESIGN.md 8.5), where there is no bundler and no window.GnuRadioApp.
'use strict';

// window.GnuRadioApp exists only inside RadioActivity's WebView (DESIGN.md
// 8.2). Everywhere else -- desktop Chrome, "Open in Chrome" itself -- it is
// undefined, and every page here has to keep working without it.
function grApp() { return window.GnuRadioApp || null; }

function grInfo() {
  const app = grApp();
  if (!app) return null;
  try { return JSON.parse(app.info()); } catch (e) { return null; }
}

// The path of a flowgraph, for this page's own links and for an app that
// embeds the library (DESIGN.md 8.2/8.4): /?embed=1&run=1&zoom=fit#example=<name>.
function grExampleUrl(name) {
  return '/?embed=1&run=1&zoom=fit#example=' + encodeURIComponent(name);
}

function grOpenHere(name) { location.href = grExampleUrl(name); }

function grOpenInChrome(name) {
  const app = grApp();
  if (app) app.openInChrome(grExampleUrl(name));
}

// self.crossOriginIsolated here is the same headers check the flowgraph
// screen itself gets (same SiteFiles/LocalServer code, DESIGN.md section 3):
// if this is false, nothing that needs SharedArrayBuffer will run here.
function grIsolated() { return self.crossOriginIsolated === true; }

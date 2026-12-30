// Phone-usability fixes for the plain, generated-upstream pages (not the
// editor): /cgran/, /examples/, /wiki/, privacy.html, terms.html. One
// exported function per page kind, each taking that page's HTML string and
// returning the patched string; staticPage() in index.mjs calls them.
//
// Most of these pages already pass a touch sweep (no sideways overflow, no
// small controls) -- /examples/, privacy.html and terms.html needed nothing
// here. Only /cgran/ had a real touch-target problem, fixed below. wiki/*.md
// is not a page of its own: it is fetched and rendered inside the editor's
// Wiki Docs tab (src/wiki-docs.ts), already covered by the editor's own CSS.

// cgran/index.html: each project card (<li class="oot-card">) only has its
// <h2> wrapped in the <a class="oot-card-link">, so only that one line of
// text -- not the card's image, description or fact table below it -- opens
// the project page. On a touch sweep that line measures 290x25px, well under
// a comfortable tap target, for what reads like a tappable card on a phone.
//
// Fixed with a "stretched link": the <a> itself (and its H2 text) is left
// exactly where it is, so nothing about the page's look changes; a ::after
// pseudo-element on the link is stretched over the whole card instead, which
// is what actually receives the tap. cgran.css doesn't already set
// `position: relative` on .oot-card, so that is added too -- it is what gives
// the pseudo-element's `position: absolute` something to measure `inset: 0`
// against.
export function cgranPage(html) {
  const marker = 'class="oot-card-link"';
  if (!html.includes(marker))
    throw new Error('phone-pages cgranPage: ' + marker + ' not found -- the card ' +
      'markup moved, update this patch\'s marker');
  if (!html.includes('</head>'))
    throw new Error('phone-pages cgranPage: no </head> to insert the fix before');
  const style =
    '<style>\n' +
    '  /* Phone fit: the whole card is tappable, not just its title line\n' +
    '     (tools/patches/phone-pages.mjs). */\n' +
    '  .oot-card { position: relative; }\n' +
    '  .oot-card-link::after { content: ""; position: absolute; inset: 0; }\n' +
    '</style>\n';
  return html.replace('</head>', style + '</head>');
}

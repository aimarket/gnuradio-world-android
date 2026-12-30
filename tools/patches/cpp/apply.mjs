#!/usr/bin/env node
// Four upstream C++ files, patched the same way the JS patches in tools/patches/
// are: find an exact anchor, replace it, throw if it is not there any more.
// Upstream (DESIGN.md section 7/8) is never edited in place -- tools/build-wasm.sh
// runs this on the host, writes the patched copies below ROOT/tools/patches/cpp/.out/,
// and bind-mounts each one, read-only, over its original path inside the build
// container, so the container's own checkout of upstream/ never changes.
//
// What each one does, and why it has to be C++ (DESIGN.md 8.3):
//
// 1. Qt's default QMenu row height is sized for a mouse pointer, not a finger --
//    about 22px, against the 40px floor a thumb needs. This is a style sheet on
//    the QApplication (so it reaches every plot's context menu, and the
//    submenus a long press opens, see scroll-runner-stage.mjs), added only when
//    the window is phone-narrow so a wide/desktop view of the same build keeps Qt's own
//    defaults.
// 2. A long plot title (e.g. "Frequency Domain, Windowing and FFT size")
//    drawn by blocks/src/qtgui_plot_title.hpp's CanvasTitle is simply clipped at
//    the canvas edge by Qt's own text painter -- there is no wrapping or
//    ellipsis involved anywhere upstream. CanvasTitle::draw() now elides it
//    with "..." to whatever the canvas is actually wide enough for, recomputed
//    every time that width changes (rotation, a narrower/wider tile).
// 3. A slider's handle is 14 px wide. A finger that landed beside it moved the
//    value by one small page step instead of taking hold of the handle, so the
//    sliders seemed stuck. RangeSlider now uses Qt's own
//    switch for this (SH_Slider_AbsoluteSetButtons): a press anywhere on the
//    line brings the handle there, and the drag goes on from that point.
// 4. The number displays (blocks/src/qtgui_sinks.hpp) write "label: value" in
//    28 px and want 360 px: a phone cut the text off left and right. On a
//    narrow screen they now use 18 px and may break the line.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';

function patch(text, anchor, replacement, label) {
  if (!text.includes(anchor)) throw new Error(`cpp patch (${label}): anchor not found: ${JSON.stringify(anchor.slice(0, 80))}`);
  return text.replace(anchor, replacement);
}

const RUNNER_ANCHOR = '    QApplication app(argc, argv);';
const RUNNER_REPLACEMENT = `    QApplication app(argc, argv);

    // Added by tools/patches/cpp/apply.mjs (menu-row-height). See that file's
    // own comment for why this exists and why it is conditional on width.
    // 40 px a row in all: with 44 the plot menu (15 rows) was just too high for a phone, so Qt broke it
    // into two columns over the full width, and no place was left to tap beside it.
    const QSize screenSize = app.primaryScreen() ? app.primaryScreen()->geometry().size() : QSize(9999, 9999);
    if (qMin(screenSize.width(), screenSize.height()) < 600) {
        app.setStyleSheet(app.styleSheet() + QStringLiteral(
            "QMenu::item { min-height: 36px; padding: 2px 28px; }"
            "QMenu::item:disabled { min-height: 36px; }"
            "QMenu::separator { height: 1px; }"));
    }`;

const TITLE_CLASS_ANCHOR = `class CanvasTitle : public QwtPlotTextLabel
{
public:
    /*!
     * Skip the title entirely on a canvas with no room for it.
     *
     * A sink packed into a small tile of the runner's grid can end up a handful
     * of pixels tall — 584x4 is one the QT GUI sinks fixture produces. Taking
     * margin() off each side then leaves a rectangle of *negative* height, and
     * QwtPlotTextLabel::draw() does not check: it sizes the QPixmap it caches
     * the rendered text in from that rectangle, gets a null pixmap, and paints
     * the title through a QPainter that never begins. Every call then warns —
     * "Paint device returned engine == 0", "Painter not active", "Unbalanced
     * save/restore" — and in the runner those reach the editor's console pane,
     * where they read as a flowgraph problem rather than a tile too short to
     * hold a caption. There is nothing to draw at this size either way.
     */
    void draw(QPainter* painter, const QwtScaleMap& xMap, const QwtScaleMap& yMap,
              const QRectF& canvasRect) const override
    {
        const QRectF inner =
            canvasRect.adjusted(margin(), margin(), -margin(), -margin());
        if (inner.width() <= 0.0 || inner.height() <= 0.0)
            return;
        QwtPlotTextLabel::draw(painter, xMap, yMap, canvasRect);
    }

    QRectF textRect(const QRectF& rect, const QSizeF& textSize) const override
    {
        const double w = qMin(textSize.width() + 2 * title_padding, rect.width());
        const double h = qMin(textSize.height() + 2 * title_padding, rect.height());
        return QRectF(rect.center().x() - w / 2.0, rect.top(), w, h);
    }
};`;

const TITLE_CLASS_REPLACEMENT = `class CanvasTitle : public QwtPlotTextLabel
{
public:
    /*!
     * Skip the title entirely on a canvas with no room for it.
     *
     * A sink packed into a small tile of the runner's grid can end up a handful
     * of pixels tall — 584x4 is one the QT GUI sinks fixture produces. Taking
     * margin() off each side then leaves a rectangle of *negative* height, and
     * QwtPlotTextLabel::draw() does not check: it sizes the QPixmap it caches
     * the rendered text in from that rectangle, gets a null pixmap, and paints
     * the title through a QPainter that never begins. Every call then warns —
     * "Paint device returned engine == 0", "Painter not active", "Unbalanced
     * save/restore" — and in the runner those reach the editor's console pane,
     * where they read as a flowgraph problem rather than a tile too short to
     * hold a caption. There is nothing to draw at this size either way.
     */
    void draw(QPainter* painter, const QwtScaleMap& xMap, const QwtScaleMap& yMap,
              const QRectF& canvasRect) const override
    {
        const QRectF inner =
            canvasRect.adjusted(margin(), margin(), -margin(), -margin());
        if (inner.width() <= 0.0 || inner.height() <= 0.0)
            return;
        // Added by tools/patches/cpp/apply.mjs (plot-title-ellipsis): the full
        // title is kept in d_full, untouched; only what text() returns (what
        // the base class actually paints) is replaced, with "..." standing in
        // for whatever does not fit this canvas today. Recomputed on every
        // draw so a rotation or a resize re-measures it, not just the first
        // paint; cheap, since a plot repaints at a few Hz at most.
        if (!d_full.text().isEmpty()) {
            const double maxWidth = qMax(0.0, inner.width() - 2 * title_padding);
            const QFontMetricsF metrics(d_full.font());
            const QString elided = metrics.elidedText(d_full.text(), Qt::ElideRight, maxWidth);
            if (elided != text().text()) {
                QwtText shown = d_full;
                shown.setText(elided);
                const_cast<CanvasTitle*>(this)->setText(shown);
            }
        }
        QwtPlotTextLabel::draw(painter, xMap, yMap, canvasRect);
    }

    QRectF textRect(const QRectF& rect, const QSizeF& textSize) const override
    {
        const double w = qMin(textSize.width() + 2 * title_padding, rect.width());
        const double h = qMin(textSize.height() + 2 * title_padding, rect.height());
        return QRectF(rect.center().x() - w / 2.0, rect.top(), w, h);
    }

    //! The real title, before any eliding. setText() (base class) keeps getting
    //! called with a possibly-shortened stand-in; this is what that stand-in is
    //! measured against.
    void setFullTitle(const QwtText& title) { d_full = title; }

private:
    QwtText d_full;
};`;

const INCLUDES_ANCHOR = '#include <qwt_text.h>';
const INCLUDES_REPLACEMENT = '#include <qwt_text.h>\n#include <QFontMetricsF>';

const SET_TITLE_ANCHOR = `    auto* label = new CanvasTitle();
    label->setText(text);`;
const SET_TITLE_REPLACEMENT = `    auto* label = new CanvasTitle();
    label->setFullTitle(text);
    label->setText(text);`;

const SLIDER_INCLUDES_ANCHOR = '#include <QPushButton>\n';
const SLIDER_CLASS_ANCHOR = 'class RangeSlider final : public QSlider\n';
const SLIDER_CLASS_REPLACEMENT = `// Added by tools/patches/cpp/apply.mjs, see there: a press on the line takes the handle along.
class PressAnywhereStyle final : public QProxyStyle
{
public:
    int styleHint(StyleHint hint, const QStyleOption* option, const QWidget* widget, QStyleHintReturn* data) const override
    {
        return hint == SH_Slider_AbsoluteSetButtons ? int(Qt::LeftButton) : QProxyStyle::styleHint(hint, option, widget, data);
    }
};

class RangeSlider final : public QSlider
`;
const SLIDER_BODY_ANCHOR = `        : QSlider(orientation, parent), d_preferred_length(preferred_length)
    {
`;
const SLIDER_BODY_REPLACEMENT = `${SLIDER_BODY_ANCHOR}        auto* style = new PressAnywhereStyle;
        style->setParent(this); // setStyle() does not take ownership
        setStyle(style);
`;

const NUMBER_ANCHOR = 'class NumberSinkWasm : public gr::sync_block\n';
const NUMBER_HELPER = `// Added by tools/patches/cpp/apply.mjs, see there.
inline bool narrow_screen()
{
    return QGuiApplication::primaryScreen() && QGuiApplication::primaryScreen()->geometry().width() < 600;
}
inline QString number_style()
{
    return narrow_screen() ? QStringLiteral("font-size:18px; font-weight:600; padding:3px;")
                           : QStringLiteral("font-size:28px; font-weight:600; padding:12px;");
}

`;
const NUMBER_STYLE = /([\w.]+)->setStyleSheet\(\s*QStringLiteral\("font-size:28px; font-weight:600; padding:12px;"\)\);/;

export async function stage(upstreamRoot, outDir) {
  await mkdir(outDir, { recursive: true });

  const runnerSrc = join(upstreamRoot, 'runner', 'src', 'runner.cpp');
  const runnerText = patch(await readFile(runnerSrc, 'utf8'), RUNNER_ANCHOR, RUNNER_REPLACEMENT, 'runner.cpp: QApplication');
  await writeFile(join(outDir, 'runner.cpp'), runnerText);

  const titleSrc = join(upstreamRoot, 'blocks', 'src', 'qtgui_plot_title.hpp');
  let titleText = await readFile(titleSrc, 'utf8');
  titleText = patch(titleText, INCLUDES_ANCHOR, INCLUDES_REPLACEMENT, 'qtgui_plot_title.hpp: includes');
  titleText = patch(titleText, TITLE_CLASS_ANCHOR, TITLE_CLASS_REPLACEMENT, 'qtgui_plot_title.hpp: CanvasTitle');
  titleText = patch(titleText, SET_TITLE_ANCHOR, SET_TITLE_REPLACEMENT, 'qtgui_plot_title.hpp: set_canvas_title');
  await writeFile(join(outDir, 'qtgui_plot_title.hpp'), titleText);

  const slidersSrc = join(upstreamRoot, 'runner', 'src', 'registry.cpp');
  let sliders = await readFile(slidersSrc, 'utf8');
  sliders = patch(sliders, SLIDER_INCLUDES_ANCHOR, `#include <QProxyStyle>\n${SLIDER_INCLUDES_ANCHOR}`, 'registry.cpp: includes');
  sliders = patch(sliders, SLIDER_CLASS_ANCHOR, SLIDER_CLASS_REPLACEMENT, 'registry.cpp: RangeSlider');
  sliders = patch(sliders, SLIDER_BODY_ANCHOR, SLIDER_BODY_REPLACEMENT, 'registry.cpp: RangeSlider constructor');
  await writeFile(join(outDir, 'registry.cpp'), sliders);

  const numbersSrc = join(upstreamRoot, 'blocks', 'src', 'qtgui_sinks.hpp');
  let numbers = await readFile(numbersSrc, 'utf8');
  numbers = patch(numbers, '#include <QGroupBox>\n', '#include <QGroupBox>\n#include <QGuiApplication>\n#include <QScreen>\n', 'qtgui_sinks.hpp: includes');
  numbers = patch(numbers, NUMBER_ANCHOR, NUMBER_HELPER + NUMBER_ANCHOR, 'qtgui_sinks.hpp: NumberSinkWasm');
  if (!NUMBER_STYLE.test(numbers) || !numbers.includes('d_widget->setMinimumWidth(360);')) throw new Error('cpp patch (qtgui_sinks.hpp): the number style is not there any more');
  numbers = numbers.replace(new RegExp(NUMBER_STYLE, 'g'), '$1->setWordWrap(narrow_screen());\n            $1->setStyleSheet(number_style());')
    .replaceAll('d_widget->setMinimumWidth(360);', 'd_widget->setMinimumWidth(narrow_screen() ? 0 : 360);');
  await writeFile(join(outDir, 'qtgui_sinks.hpp'), numbers);

  return {
    'blocks/src/qtgui_sinks.hpp': join(outDir, 'qtgui_sinks.hpp'),
    'runner/src/registry.cpp': join(outDir, 'registry.cpp'),
    'runner/src/runner.cpp': join(outDir, 'runner.cpp'),
    'blocks/src/qtgui_plot_title.hpp': join(outDir, 'qtgui_plot_title.hpp'),
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [, , upstreamRoot, outDir] = process.argv;
  if (!upstreamRoot || !outDir) { console.error('usage: apply.mjs <upstreamRoot> <outDir>'); process.exit(1); }
  const staged = await stage(upstreamRoot, outDir);
  for (const [rel, path] of Object.entries(staged)) console.log(`staged ${rel} -> ${path}`);
}

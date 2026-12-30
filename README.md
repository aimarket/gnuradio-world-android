<h1 align="center">GNU Radio Offline</h1>

<p align="center"><b>Real GNU Radio on an Android phone. No computer, no server, no internet.</b></p>

<p align="center">
  <img src="docs/images/overview.png" width="880" alt="Three phone screens: the list of examples, a flowgraph in the editor, and its plots while it runs">
</p>

[GNU Radio](https://www.gnuradio.org) is the free toolkit for building radios in software. You connect blocks to a flowgraph, and it filters, demodulates and decodes a signal while you watch. This app runs it on a phone: it packs [GNU Radio World](https://github.com/777arc/gnuradio-world) by Marc Lichtman, which is GNU Radio compiled to WebAssembly, and fits its editor and plots to a small touch screen.

- **The whole editor.** Open, change, build, save and run flowgraphs, with the blocks of GNU Radio and more than 20 add-on modules: satellites, LoRa, ADS-B, RDS, Wi-Fi, DVB-S2 and others.
- **More than 100 examples** that run in airplane mode, from a first sine wave to decoding Wi-Fi, aircraft and satellites.
- **80 real recordings** inside the app, so there is something to receive without a radio.
- **Made for fingers.** Pinch and move the flowgraph and the plots, press and hold for more, full screen, upright and sideways, light and dark.
- **Private.** The app never asks another computer for anything. No account, no tracking.

## What it looks like

<table>
  <tr>
    <td width="42%"><img src="docs/images/gestures.gif" alt="Zooming into a flowgraph with two fingers, moving it, starting it and scrolling through its plots"></td>
    <td valign="top">
      <h3>The flowgraph</h3>
      <table>
        <tr><td>Two fingers</td><td>zoom and move</td></tr>
        <tr><td>Tap a block</td><td>what you can do with it</td></tr>
        <tr><td>Tap it twice</td><td>its settings</td></tr>
        <tr><td>Hold it</td><td>move it</td></tr>
        <tr><td>Tap two ports</td><td>connect them</td></tr>
      </table>
      <h3>The plots</h3>
      <table>
        <tr><td>Swipe</td><td>scroll through them</td></tr>
        <tr><td>Pinch</td><td>zoom into one</td></tr>
        <tr><td>Tap twice</td><td>as large as the screen</td></tr>
        <tr><td>Hold</td><td>averaging, FFT size, window and more</td></tr>
      </table>
    </td>
  </tr>
</table>

<p align="center">
  <img src="docs/images/examples.png" width="880" alt="Four running examples: a monitor picture recovered from its radio emissions, decoded Wi-Fi packets, a picture painted into a waterfall, and the spectrum of a cell tower">
</p>

<p align="center"><i>A monitor's picture, recovered from the radio waves it gives off. Decoded Wi-Fi packets. A picture painted into the spectrum. A cell tower at 880 MHz.</i></p>

<p align="center">
  <img src="docs/images/sideways.png" width="720" alt="A phone held sideways, with an eye diagram across the whole screen">
</p>

## What you need

- Android 10 or newer, with an up-to-date Android System WebView. On older ones the app opens flowgraphs in Chrome instead, still without internet.
- About 200 MB of storage. A phone with 4 GB of memory runs nearly all examples; a few large ones need more.

**What works so far.** 105 examples run without internet. Six more need a radio on the USB port and open in Chrome (not tested with a real radio), two need the microphone, two download a file. Everything was tested on the Android emulator and in desktop Chrome at phone size. How fast it runs depends on your phone.

## Build it

You need Linux, Podman, Node 22, JDK 21 (`JAVA_HOME`), the Android SDK (`ANDROID_HOME`) and about 10 GB of disk space. The compilers for WebAssembly run in a container; nothing is installed on your computer.

```bash
# GNU Radio World and the parts it is made of
git clone --recurse-submodules https://github.com/777arc/gnuradio-world upstream
git -C upstream checkout 510eeab && git -C upstream submodule update --init --recursive

npm install
tools/build-wasm.sh                      # GNU Radio to WebAssembly. Takes long, but only once.
                                         # Node not from nvm? Set NODE_DIR to its folder
PYODIDE_DIR=$PWD/pyodide-files upstream/deps/fetch-pyodide.sh    # Python, for flowgraphs with Python blocks
node tools/fetch-recordings.mjs          # the recordings, 195 MB

tools/build-editor.sh                    # our editor
node tools/make-site.mjs --public        # puts everything together
tools/build-apk.sh --public --debug      # dist/gnuradio-offline-public-debug.apk
```

Install it with `adb install dist/gnuradio-offline-public-debug.apk`. For a release version, make your own signing key once with `tools/new-key.sh` and leave out `--debug`.

**For your own phone you can have more.** Eight recordings state no licence, so they must not be passed on, and `--public` leaves them out together with the ten examples that play them: FM radio with RDS, aircraft, ships, a drone, ham radio. Leave out `--public` in both commands and they are in: 115 examples and 88 recordings. Keep that version to yourself.

After a change in `editor/` or `tools/patches/`, only the last three steps are needed. They take a minute or two.

## Use it in your own app

`tools/export-library.sh` makes an Android library (`gnuradio.aar`) with eleven short example flowgraphs that your app can open with an intent. [DESIGN.md](DESIGN.md#84-the-library-distlibrary), section 8.4, says how.

## How it works

GNU Radio needs threads, and a web page only gets them under strict conditions that Android's WebView doesn't meet by itself. The app serves all files from its own package with the right headers, and draws the flowgraph's plots with Qt, compiled to WebAssembly as well. [DESIGN.md](DESIGN.md) tells the rest, including the traps we fell into.

| Folder | |
|---|---|
| `app/` | the Android app and library, plain Java |
| `editor/` | GNU Radio World's editor with our changes for phones, TypeScript |
| `tools/` | the build, and the patches for everything outside the editor |
| `tests/` | tests in desktop Chrome and on the Android emulator |
| `web/` | the start page and other pages of our own |

## Tests

```bash
node tests/editor-touch.mjs              # every gesture, menu and button of the editor
node tests/plots-touch.mjs               # scrolling, zooming and enlarging plots
node tests/dialogs-touch.mjs             # dialogs, lists and the recording viewer
tests/upstream-editor.sh                 # GNU Radio World's own editor tests, against our copy
node tests/look.mjs                      # are the plots there, do touches work (needs make-site.mjs --variant starter)
node tests/examples.mjs                  # which examples run without internet, and in how much memory
node tests/standalone.mjs --serial emulator-5554     # the app itself, on an emulator without network
```

All but the last run in desktop Chrome at the size of a phone, with real touch events. If Chrome fails with "disk I/O error", `/tmp` is full: set `TMPDIR` to a short path elsewhere.

## Credits and licence

- [GNU Radio World](https://github.com/777arc/gnuradio-world) by Marc Lichtman and contributors: the editor, the runner and most examples. This project would not exist without it.
- [GNU Radio](https://www.gnuradio.org) and the authors of its add-on modules.
- The recordings belong to their authors, most of them to [Daniel Estévez](https://github.com/daniestevez/satellite-recordings). The editor shows author, description and licence of each; they are also in [`tools/recordings/`](tools/recordings).
- The app holds the licence texts of every part it is made of: start page, "About this app".

Licensed under the [GPL-3.0-or-later](LICENSE), like GNU Radio World. If you pass the app on, pass on the source too.

This is an unofficial project. It is not made or endorsed by the GNU Radio project or by GNU Radio World.

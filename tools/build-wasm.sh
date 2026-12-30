#!/usr/bin/env bash
# Builds GNU Radio World (upstream/) to WebAssembly inside a container. Nothing is installed on this computer:
# the compilers go to toolchain/, the results stay in upstream/. Safe to run again: finished steps are quick.
#   tools/build-wasm.sh            everything
#   tools/build-wasm.sh editor     one step: toolchain | deps | gnuradio | runner | editor
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT=$PWD
NODE_DIR=${NODE_DIR:-$(dirname "$(dirname "$(ls -d ~/.nvm/versions/node/v22*/bin/node | tail -1)")")}
podman build -q -t gnuradio-world-build -f tools/Containerfile tools
mkdir -p toolchain/home

# tools/patches/cpp/apply.mjs's files (DESIGN.md 8.3: menu rows, title ellipsis,
# sliders, number displays), staged here and bind-mounted read-only over their own upstream/
# path below -- upstream/ itself is never written to. A more specific mount
# path shadows just that one file inside the broader -v "$ROOT:/work" mount.
"$NODE_DIR/bin/node" tools/patches/cpp/apply.mjs "$ROOT/upstream" "$ROOT/tools/patches/cpp/.out"

# Ten of the processors and a memory limit, so the computer stays usable meanwhile.
exec taskset -c "${CPUS:-0-9}" nice -n 10 podman run --rm --name gnuradio-world-build --security-opt label=disable --memory 16g \
  -v "$ROOT:/work" -v "$NODE_DIR:/opt/node:ro" \
  -v "$ROOT/tools/patches/cpp/.out/qtgui_sinks.hpp:/work/upstream/blocks/src/qtgui_sinks.hpp:ro" \
  -v "$ROOT/tools/patches/cpp/.out/registry.cpp:/work/upstream/runner/src/registry.cpp:ro" \
  -v "$ROOT/tools/patches/cpp/.out/runner.cpp:/work/upstream/runner/src/runner.cpp:ro" \
  -v "$ROOT/tools/patches/cpp/.out/qtgui_plot_title.hpp:/work/upstream/blocks/src/qtgui_plot_title.hpp:ro" \
  -e HOME=/work/toolchain/home -e STEP="${1:-all}" \
  -e PATH=/opt/node/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
  -w /work/upstream gnuradio-world-build bash /work/tools/build-wasm-inside.sh

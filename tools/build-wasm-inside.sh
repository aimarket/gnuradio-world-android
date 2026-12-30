#!/usr/bin/env bash
# Runs inside the container (see build-wasm.sh). The steps of upstream's README, sections 2 to 5.
set -euo pipefail
want() { [ "$STEP" = all ] || [ "$STEP" = "$1" ]; }
say() { echo; echo "=== $(date +%H:%M:%S) $*"; }
git config --global --add safe.directory '*'

if want toolchain || [ ! -d ~/emsdk/upstream ] || [ ! -d ~/Qt/6.9.1/wasm_multithread ]; then
  say "Emscripten 3.1.70"
  [ -d ~/emsdk ] || git clone -q https://github.com/emscripten-core/emsdk.git ~/emsdk
  ~/emsdk/emsdk install 3.1.70 >/dev/null && ~/emsdk/emsdk activate 3.1.70 >/dev/null
  say "Qt 6.9.1"
  [ -x ~/aqt/bin/aqt ] || { python3 -m venv ~/aqt && ~/aqt/bin/pip install -q aqtinstall; }
  [ -d ~/Qt/6.9.1/gcc_64 ] || ~/aqt/bin/aqt install-qt linux desktop 6.9.1 linux_gcc_64 -O ~/Qt
  [ -d ~/Qt/6.9.1/wasm_multithread ] || ~/aqt/bin/aqt install-qt all_os wasm 6.9.1 wasm_multithread -O ~/Qt
fi
set +u; source deps/env.sh; set -u
# The runner's build links the position-independent C++ library by its path, but Emscripten only makes it on request.
PIC=~/emsdk/upstream/emscripten/cache/sysroot/lib/wasm32-emscripten/pic
[ -f $PIC/libc++-mt.a ] || { say "position-independent C++ library"; embuilder --pic build libc++-mt; }
export GR="$PWD/gnuradio" QT_HOST=~/Qt/6.9.1/gcc_64 QT_WASM=~/Qt/6.9.1/wasm_multithread

if want deps; then
  say "libraries: download"; bash deps/fetch-deps.sh
  say "libraries: build"; bash deps/build-deps.sh
fi
if want gnuradio; then
  say "GNU Radio"
  emcmake cmake -S "$GR" -B gr/build-gr -GNinja -DCMAKE_BUILD_TYPE=Release \
    -DCMAKE_CXX_FLAGS="-pthread -fPIC -fexceptions" -DCMAKE_C_FLAGS="-pthread -fPIC" \
    -DCMAKE_INSTALL_PREFIX="$SYSROOT" -DCMAKE_PREFIX_PATH="$SYSROOT" -DCMAKE_FIND_ROOT_PATH="$SYSROOT" \
    -DENABLE_DEFAULT=OFF -DENABLE_PYTHON=OFF -DENABLE_GR_QTGUI=OFF -DENABLE_GR_AUDIO=OFF -DENABLE_GNURADIO_RUNTIME=ON \
    -DENABLE_GR_ANALOG=ON -DENABLE_GR_BLOCKS=ON -DENABLE_GR_DIGITAL=ON -DENABLE_GR_FFT=ON -DENABLE_GR_FILTER=ON \
    -DENABLE_GR_FEC=ON -DENABLE_GR_DTV=ON -DENABLE_GR_NETWORK=ON -DENABLE_GR_PDU=ON -DENABLE_GR_VOCODER=ON -DENABLE_GR_CHANNELS=ON \
    -DCMAKE_DISABLE_FIND_PACKAGE_libunwind=ON
  cmake --build gr/build-gr
fi
if want runner; then
  say "block lists"; python3 runner/gen_registry.py; python3 editor/gen/gen_blocklib.py editor/public/blocks.json
  (cd runner && npm ci --no-audit --no-fund)
  say "plots (gr-qtgui)"
  (cd qtgui && "$QT_WASM/bin/qt-cmake" -S . -B build -GNinja -DQT_HOST_PATH="$QT_HOST" -DCMAKE_CXX_FLAGS="-pthread -fPIC" && cmake --build build)
  say "runner"
  (cd runner && "$QT_WASM/bin/qt-cmake" -S . -B build -GNinja -DQT_HOST_PATH="$QT_HOST" -DCMAKE_BUILD_TYPE=Release && cmake --build build)
fi
if want editor; then
  # VITE_RECORDINGS_R2_BASE: point the editor's recording catalog (index.json,
  # the GR World Recording block's data/meta URLs) at this site's own
  # /recordings/ path instead of recordings.gnuradioworld.com. That path is the
  # same one registry.cpp already derives for playback
  # ("/recordings/" + key + ".sigmf-data"), so both the catalog fetch
  # (bindFlowgraphRecordings -> loadExampleRecordings) and the runtime stream
  # agree on one same-origin location. Without this, loading
  # audio/fm_receiver_recording.grc fetches recordings.gnuradioworld.com/index.json
  # on open, which the offline app (and the no-other-host test) must not do.
  say "editor"; (cd editor && npm ci --no-audit --no-fund && VITE_RECORDINGS_R2_BASE=/recordings npm run build)
fi
say "done"; ls -la runner/build/*.wasm 2>/dev/null | awk '{print $5, $9}'

#!/usr/bin/env bash
# Builds our copy of the editor (editor/, DESIGN.md section 9) into editor/dist,
# which make-site.mjs packs. Takes a few seconds.
#
# Needs from upstream: editor/node_modules and the generated files in
# editor/public, both made once by `tools/build-wasm.sh editor`.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT/editor"
[ -d ../upstream/editor/node_modules ] && [ -f ../upstream/editor/public/blocks.json ] ||
  { echo "error: run tools/build-wasm.sh editor once first" >&2; exit 1; }
[ -e node_modules ] || ln -s ../upstream/editor/node_modules node_modules
unset EDITOR_OUT # a test build goes elsewhere and leaves files out
node_modules/.bin/tsc --noEmit -p tsconfig.json
VITE_RECORDINGS_R2_BASE=/recordings node_modules/.bin/vite build

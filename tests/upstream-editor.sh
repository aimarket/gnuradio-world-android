#!/usr/bin/env bash
# Upstream's own tests of the editor (upstream/editor/test/), run against our
# changed copy in editor/. They find the source next to themselves, so a folder
# of links is put together in which editor/src and index.html are ours. The same
# tests then run against upstream's source; only what fails with ours and not
# with theirs is our doing.
#   tests/upstream-editor.sh
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DIR="$(mktemp -d)"; trap 'rm -rf "$DIR"' EXIT
mirror() { # name, folder with src/ and index.html
  mkdir -p "$DIR/$1/editor"
  for f in "$ROOT"/upstream/* ; do [ "$(basename "$f")" = editor ] || ln -s "$f" "$DIR/$1/"; done
  for f in "$ROOT"/upstream/editor/*; do case "$(basename "$f")" in src|index.html|test|dist) ;; *) ln -s "$f" "$DIR/$1/editor/" ;; esac; done
  cp -r "$ROOT/upstream/editor/test" "$DIR/$1/editor/test"
  cp -r "$2/src" "$2/index.html" "$DIR/$1/editor/"
}
mirror ours "$ROOT/editor"; mirror theirs "$ROOT/upstream/editor"
run() { # name/test
  local log="$DIR/${1//\//_}.log"
  (cd "$DIR/${1%%/*}/editor" && timeout 100 node "test/${1#*/}") > "$log" 2>&1 && echo "pass $1" || echo "fail $1"
}
export -f run; export DIR
ls "$ROOT/upstream/editor/test" | grep '\.test\.mjs$' | sed 's|^|ours/|;p;s|^ours/|theirs/|' | xargs -P 8 -I{} bash -c 'run {}' | sort > "$DIR/result"
echo "$(grep -c '^pass ours/' "$DIR/result") of $(grep -c ' ours/' "$DIR/result") pass"
bad=0
for t in $(sed -n 's|^fail ours/||p' "$DIR/result"); do
  if grep -q "^fail theirs/$t" "$DIR/result"; then echo "also fails for upstream: $t"
  else bad=1; echo "BROKEN BY US: $t"; tail -25 "$DIR/ours_$t.log"; fi
done
exit $bad

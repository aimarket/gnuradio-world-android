#!/usr/bin/env bash
# Packs GNU Radio with the starter flowgraphs as a library for another Android
# app (DESIGN.md section 8.4), into dist/library/: gnuradio.aar, LICENSE and
# UPSTREAM-SOURCE.txt. The pictures and titles beside them (flowgraphs.json,
# posters/) come from tools/make-posters.mjs.
#
# Usage: tools/export-library.sh
# Needs: site-starter/ (node tools/make-site.mjs --variant starter), JDK 21,
#        the Android SDK.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_DIR="$ROOT/app"
ASSETS_SITE="$APP_DIR/radio/src/main/assets/site"
SITE_SRC="$ROOT/site-starter"
OUT_DIR="$ROOT/dist/library"

: "${JAVA_HOME:=/usr/lib/jvm/java-21-zulu-openjdk}"
: "${ANDROID_HOME:=$HOME/Android/Sdk}"
export JAVA_HOME ANDROID_HOME
export PATH="$JAVA_HOME/bin:$PATH"

if [ ! -d "$SITE_SRC" ] || [ -z "$(ls -A "$SITE_SRC" 2>/dev/null)" ]; then
  echo "error: $SITE_SRC is missing or empty. Make it first: node tools/make-site.mjs --variant starter" >&2
  exit 1
fi

echo "=== copying $SITE_SRC -> $ASSETS_SITE ==="
rm -rf "$ASSETS_SITE"
mkdir -p "$ASSETS_SITE"
rsync -a "$SITE_SRC"/ "$ASSETS_SITE"/
echo "site bytes: $(du -sh "$ASSETS_SITE" | cut -f1)"

echo "=== gradlew :radio:assembleRelease ==="
cd "$APP_DIR"
./gradlew --no-daemon -q :radio:assembleRelease

AAR="$APP_DIR/radio/build/outputs/aar/radio-release.aar"
[ -f "$AAR" ] || { echo "error: expected AAR not found at $AAR" >&2; exit 1; }

mkdir -p "$OUT_DIR"
cp "$AAR" "$OUT_DIR/gnuradio.aar"
cp "$SITE_SRC/LICENSE" "$OUT_DIR/LICENSE"
cp "$SITE_SRC/UPSTREAM-SOURCE.txt" "$OUT_DIR/UPSTREAM-SOURCE.txt"

echo
echo "=== $OUT_DIR ==="
ls -l "$OUT_DIR"
if [ ! -f "$OUT_DIR/flowgraphs.json" ] || [ ! -d "$OUT_DIR/posters" ]; then
  echo "note: no pictures yet, make them with: node tools/make-posters.mjs" >&2
fi

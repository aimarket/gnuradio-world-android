#!/usr/bin/env bash
# Builds the standalone app (DESIGN.md section 8.1/8.4): packs site-full into
# app/radio's assets, then builds dist/gnuradio-offline.apk (release, signed)
# or, with --debug, dist/gnuradio-offline-debug.apk (debuggable, id suffix
# ".debug", installs next to a release build).
#
# Usage: tools/build-apk.sh [--debug]
# Needs: site-full/ already built (tools/make-site.mjs --variant full), JDK 21,
#        the Android SDK.
# A release is signed with your own key, which tools/new-key.sh makes once.
# Without a key, --debug works at once.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_DIR="$ROOT/app"
ASSETS_SITE="$APP_DIR/radio/src/main/assets/site"
DIST_DIR="$ROOT/dist"

DEBUG=0
for a in "$@"; do [ "$a" = "--debug" ] && DEBUG=1; done

: "${JAVA_HOME:=/usr/lib/jvm/java-21-zulu-openjdk}"
: "${ANDROID_HOME:=$HOME/Android/Sdk}"
export JAVA_HOME ANDROID_HOME
export PATH="$JAVA_HOME/bin:$PATH"

SITE_SRC="$ROOT/site-full"
if [ ! -d "$SITE_SRC" ] || [ -z "$(ls -A "$SITE_SRC" 2>/dev/null)" ]; then
  echo "error: $SITE_SRC is missing. Make it first: node tools/make-site.mjs --variant full" >&2
  exit 1
fi

echo "=== copying $SITE_SRC -> $ASSETS_SITE ==="
rm -rf "$ASSETS_SITE"
mkdir -p "$ASSETS_SITE"
rsync -a "$SITE_SRC"/ "$ASSETS_SITE"/
echo "site bytes: $(du -sh "$ASSETS_SITE" | cut -f1)"

code=$(( $(date -u +%s) / 60 - 29453760 )) # minutes since 2026: only ever grows
echo "version code $code"

cd "$APP_DIR"
mkdir -p "$DIST_DIR"
if [ "$DEBUG" = 1 ]; then
  echo "=== gradlew :app:assembleDebug ==="
  APP_CODE="$code" ./gradlew --no-daemon -q :app:assembleDebug
  APK="$APP_DIR/app/build/outputs/apk/debug/app-debug.apk"
  [ -f "$APK" ] || { echo "error: expected APK not found at $APK" >&2; exit 1; }
  cp "$APK" "$DIST_DIR/gnuradio-offline-debug.apk"
  echo "built $DIST_DIR/gnuradio-offline-debug.apk (debug, local.gnuradioworld.debug, version code $code)"
else
  # local.env (not in Git) can say where your key is: KEYS=/some/folder
  # shellcheck disable=SC1091
  [ -f "$ROOT/local.env" ] && . "$ROOT/local.env"
  KEYS="${KEYS:-$HOME/.config/gnuradio-offline}"
  if [ ! -f "$KEYS/release.jks" ] || [ ! -f "$KEYS/keystore.env" ]; then
    echo "error: no signing key at $KEYS -- run tools/new-key.sh once first, or use --debug." >&2
    exit 1
  fi
  # shellcheck disable=SC1091
  . "$KEYS/keystore.env"
  echo "=== gradlew :app:assembleRelease ==="
  APP_CODE="$code" APP_KEYSTORE="$KEYS/release.jks" APP_STORE_PASSWORD="$APP_STORE_PASSWORD" \
    ./gradlew --no-daemon -q :app:assembleRelease
  APK="$APP_DIR/app/build/outputs/apk/release/app-release.apk"
  [ -f "$APK" ] || { echo "error: expected APK not found at $APK" >&2; exit 1; }
  BT="$ANDROID_HOME/build-tools"
  APKSIGNER="$(ls -d "$BT"/*/ | sort -V | tail -1)apksigner"
  "$APKSIGNER" verify "$APK"
  cp "$APK" "$DIST_DIR/gnuradio-offline.apk"
  echo "built $DIST_DIR/gnuradio-offline.apk (release, signed, local.gnuradioworld, version code $code)"
fi
ls -l "$DIST_DIR"

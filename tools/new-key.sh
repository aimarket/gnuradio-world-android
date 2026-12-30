#!/usr/bin/env bash
# Run once: makes your Android signing key, outside the repository. Never overwrites a key that is already there. Never prints the password.
set -euo pipefail
umask 077
KEYS="${KEYS:-$HOME/.config/gnuradio-offline}"
mkdir -p "$KEYS"

JAVA_HOME="${JAVA_HOME:-/usr/lib/jvm/java-21-zulu-openjdk}"
KEYTOOL="$JAVA_HOME/bin/keytool"
if [ ! -x "$KEYTOOL" ]; then
  echo "keytool not found at $KEYTOOL. Set JAVA_HOME to a JDK 21." >&2
  exit 1
fi

if [ -f "$KEYS/release.jks" ]; then
  echo "A signing key is already at $KEYS/release.jks. Leaving it alone."
  echo "(Lose it and every future build must be a fresh install: Android only accepts an update signed with the same key.)"
else
  echo "APP_STORE_PASSWORD=$(openssl rand -hex 24)" > "$KEYS/keystore.env"
  chmod 600 "$KEYS/keystore.env"
  set +x
  (
    set -a
    # shellcheck disable=SC1090,SC1091
    . "$KEYS/keystore.env"
    set +a
    "$KEYTOOL" -genkeypair -keystore "$KEYS/release.jks" -alias app -keyalg RSA -keysize 4096 \
      -validity 10000 -dname "CN=GNU Radio Offline, OU=unofficial, O=personal" \
      -storepass:env APP_STORE_PASSWORD >/dev/null
  )
  chmod 600 "$KEYS/release.jks"
  echo "Made a new signing key: $KEYS/release.jks"
  echo "Its password is in $KEYS/keystore.env (not shown here). Back up this whole folder somewhere else."
fi
ls -l "$KEYS"

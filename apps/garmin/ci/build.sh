#!/usr/bin/env bash
# `build.sh <where the app goes> [-t for the one with the tests]`, with Garmin's tools.
set -euo pipefail
cd "$(dirname "$0")/.."
# Garmin wants a key, but the watch takes an app that is copied onto it with any.
[ -f /tmp/key.der ] || openssl genrsa 4096 2> /dev/null | openssl pkcs8 -topk8 -inform PEM -outform DER -nocrypt -out /tmp/key.der
monkeyc -f monkey.jungle -d fenixe -o "$1" -y /tmp/key.der -l 3 "${2:--r}"

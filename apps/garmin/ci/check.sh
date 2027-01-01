#!/usr/bin/env bash
# Builds Bard's app for the watch and tries it in Garmin's simulator: `check.sh <folder for what comes out>`. Runs inside
# the image that `.github/workflows/garmin.yml` names, which has Garmin's tools.
set -uo pipefail
cd "$(dirname "$0")/.."
out=$1
mkdir -p "$out"
device=fenixe
ls /root/.Garmin/ConnectIQ/Devices | tr '\n' ' '
echo; which monkeyc monkeydo simulator connectiq Xvfb python3 import xdotool openssl; cat /root/.Garmin/ConnectIQ/Devices/$device/compiler.json | head -60
find / -name "simulator*.ini" -o -name "*.Garmin" -maxdepth 4 2>/dev/null | head; ls -la /root/.Garmin/ConnectIQ
# The watch takes an app that is copied onto it with any key.
openssl genrsa 4096 2>/dev/null | openssl pkcs8 -topk8 -inform PEM -outform DER -nocrypt -out /tmp/key.der
monkeyc -f monkey.jungle -d $device -o "$out/Bard-garmin.prg" -y /tmp/key.der -r -l 3 || exit 1
monkeyc -f monkey.jungle -d $device -o /tmp/tests.prg -y /tmp/key.der -t -l 3 || exit 1
ls -la "$out"

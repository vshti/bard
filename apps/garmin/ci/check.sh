#!/usr/bin/env bash
# Builds Bard's app for the watch and tries it in Garmin's simulator: `check.sh <folder for what comes out>`. Runs inside
# the image that `.github/workflows/garmin.yml` names, which has Garmin's tools.
set -uo pipefail
cd "$(dirname "$0")/.."
out=$1
device=fenixe
mkdir -p "$out"

bash ci/build.sh "$out/Bard-garmin.prg" || exit 1
bash ci/build.sh /tmp/tests.prg -t || exit 1

export DISPLAY=:1
Xvfb :1 -screen 0 1280x1024x24 > /dev/null 2>&1 &
(apt-get update && apt-get install -y imagemagick xdotool) > /tmp/apt.log 2>&1 || { tail /tmp/apt.log; exit 1; }
simulator > /tmp/simulator.log 2>&1 &
sleep 5
timeout 60 monkeydo /tmp/tests.prg $device -t | tee /tmp/tests.log
tail -n 1 /tmp/tests.log | grep -q '^PASSED' || { echo '::error::the tests of the watch app failed'; exit 1; }

says() { echo "$1" > /tmp/says.json; }
book='"v":1,"b":"The Fellowship of the Ring","c":"Chapter 4: A Short Cut to Mushrooms","p":610,"l":2400,"r":61300,"x":100,"kb":10,"kf":30'
says '{"v":1,"ask":"4821"}'
touch /tmp/asked.log
python3 ci/phone.py /tmp/says.json /tmp/asked.log &
bard=$!
(timeout 150 monkeydo "$out/Bard-garmin.prg" $device > /tmp/app.log 2>&1) &
sleep 3
window=$(xdotool search --name 'CIQ Simulator' | tail -1)
# The places are those of the simulator's window with this watch in it.
click() { xdotool mousemove --window "$window" "$1" "$2"; sleep 0.3; xdotool mousedown 1; sleep "${3:-0.1}"; xdotool mouseup 1; sleep 1; }
picture() { import -window "$window" -crop 440x440+111+275 +repage "$out/$1.png"; }
start='608 345' up='28 497' down='66 645'
# Settings > Use Device HTTPS Requirements. Garmin Connect makes an exception for the phone itself, the simulator doesn't.
click 73 12; click 170 608
sleep 5; picture 1-code
says "{$book,\"g\":0,\"n\":0}"; sleep 4; picture 2-paused
says "{$book,\"g\":1,\"n\":1,\"z\":1260}"
click $start; sleep 1; picture 3-playing
click $down; click $down; click $up
says "{$book,\"g\":1,\"n\":1,\"m\":1}"
click $up 2; picture 4-menu
click 331 440; sleep 1; picture 5-bookmarked
click 377 648; picture 6-sleep # the moon
click 331 440; click 331 440; sleep 1; picture 7-after
click 443 507; click 219 507 # forward and back with a finger
says "{$book,\"g\":1,\"n\":0,\"t\":\"No connection to Google Drive\"}"; click 331 507; sleep 1; picture 8-trouble
says "{$book,\"g\":0,\"n\":0,\"o\":1}"; click $start; sleep 1; picture 9-refused
kill $bard; click $start; sleep 2; picture 10-no-answer
python3 -c 'import json; [print(json.dumps(json.loads(line)["ask"])) for line in open("/tmp/asked.log")]' | uniq -c
head -1 /tmp/asked.log; cat /tmp/app.log
montage $(ls -v "$out"/*.png) -tile 3x -geometry +4+4 "$out/all.png"
echo "PICTURE all.png $(base64 -w0 "$out/all.png")"

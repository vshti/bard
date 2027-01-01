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

echo '{"v":1,"ask":"4821"}' > /tmp/says.json
touch /tmp/asked.log
python3 ci/phone.py /tmp/says.json /tmp/asked.log &
find / -name "simulator*" -not -path "/proc/*" 2>/dev/null | head
(timeout 100 monkeydo "$out/Bard-garmin.prg" $device > /tmp/app.log 2>&1) &
picture() { import -window root "/tmp/$1.png"; convert "/tmp/$1.png" -trim +repage "$out/$1.png"; }
sleep 8; picture code
echo '{"v":1,"b":"The Fellowship of the Ring","c":"Chapter 4: A Short Cut to Mushrooms","p":610,"l":2400,"r":61300,"x":100,"g":1,"n":1,"kb":10,"kf":30,"z":1260}' > /tmp/says.json
sleep 5; picture playing
window=$(xdotool search --name . | tail -1); xdotool search --name . | while read -r w; do echo "$w $(xdotool getwindowname "$w")"; done
xdotool mousemove 640 500 click 1; xdotool key Return; sleep 2; picture pressed
cat /tmp/asked.log /tmp/app.log; tail -20 /tmp/simulator.log
find / -newer /tmp/says.json -name "*.ini" -not -path "/proc/*" 2>/dev/null
for f in "$out"/*.png; do echo "PICTURE $(basename "$f") $(base64 -w0 "$f")"; done

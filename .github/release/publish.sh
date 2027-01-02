#!/usr/bin/env bash
# Signs the two apps and publishes them as one release: `publish.sh <folder with the APK and the installer>`.
# It runs beside the key, so it uses only what GitHub's machine brings, Android's own tools and the scripts next to it.
# From the environment: KEY_FILE and ANDROID_KEY_PASSWORD, GH_TOKEN, GITHUB_REPOSITORY and GITHUB_SHA.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
cd "$1"

version=$(node "$here/version.mjs")
tag="v$version"
echo "Bard $version"

# Later than the one that is out? Not when an old run is started again.
latest=$(gh release list --exclude-drafts --limit 1000 --json tagName -q '.[].tagName' | grep -E '^v[0-9]{2}\.[0-9]{3,4}\.[0-9]{1,4}$' | sort -V | tail -1 || true)
if [ -n "$latest" ] && [ "$(printf '%s\n' "$latest" "$tag" | sort -V | tail -1)" = "$latest" ]; then
  echo "::notice title=Nothing to publish::$latest is out already"
  exit 0
fi

tools=$(ls -d "$ANDROID_HOME"/build-tools/* | sort -V | tail -1)
"$tools/zipalign" -c -P 16 4 app-normal-release.apk
"$tools/apksigner" sign --ks "$KEY_FILE" --ks-pass env:ANDROID_KEY_PASSWORD --out Bard.apk app-normal-release.apk
"$tools/apksigner" verify --print-certs Bard.apk | tee certs.txt
if grep -q 'CN=Android Debug' certs.txt; then echo '::error::Bard.apk still has a debug key'; exit 1; fi
node "$here/android.mjs" Bard.apk > android.json

mv ./*-setup.exe Bard-setup.exe
node "$here/sign.mjs" "$KEY_FILE" "$version" Bard-setup.exe
node -e '
  const [version, url] = process.argv.slice(1);
  const signature = require("fs").readFileSync("Bard-setup.exe.sig", "utf8");
  console.log(JSON.stringify({ version, platforms: { "windows-x86_64": { url, signature } } }));
' "$version" "https://github.com/$GITHUB_REPOSITORY/releases/download/$tag/Bard-setup.exe" > windows.json

[ "$(node -p 'JSON.parse(require("fs").readFileSync("android.json", "utf8")).version')" = "$version" ] || { echo '::error::the APK has another version'; exit 1; }

# Whole or not at all: the apps see a release only once it is no draft any more.
old=$(gh release list --limit 1000 --json tagName,isDraft -q ".[] | select(.isDraft and .tagName == \"$tag\") | .tagName")
[ -z "$old" ] || gh release delete "$tag" --yes # half of it, from a run that failed
# What it is called and what it says. A release without that is better than none.
node "$here/notes.mjs" "$latest" "$tag" "$GITHUB_SHA" > notes.json || {
  echo '::warning title=No text::The release only says its version'
  echo "{\"title\":\"Bard $version\",\"text\":\"Bard for Android (\`Bard.apk\`) and Windows (\`Bard-setup.exe\`).\"}" > notes.json
}
title=$(node -p 'JSON.parse(require("fs").readFileSync("notes.json", "utf8")).title')
node -p 'JSON.parse(require("fs").readFileSync("notes.json", "utf8")).text' > notes.md
watch=()
if [ -f Bard-garmin.prg ]; then watch=(Bard-garmin.prg)
else echo '::warning title=Without the watch::Bard-garmin.prg is not there, so this release goes out without it'; fi
gh release create "$tag" --draft --target "$GITHUB_SHA" --title "$title" --notes-file notes.md \
  Bard.apk android.json Bard-setup.exe windows.json "${watch[@]}"
gh release edit "$tag" --draft=false --latest

# Every release keeps its page, but only the newest ten keep their files. Only those named as above: another release is
# somebody's own.
gh api --paginate "repos/$GITHUB_REPOSITORY/releases?per_page=100" --jq '.[] | select((.draft | not) and (.assets | length > 0)) | .tag_name' |
  { grep -E '^v[0-9]{2}\.[0-9]{3,4}\.[0-9]{1,4}$' || true; } | sort -rV | tail -n +11 |
  while read -r one; do
    gh release view "$one" --json assets -q '.assets[].name' < /dev/null |
      while read -r file; do gh release delete-asset "$one" "$file" --yes < /dev/null; done
  done

/**
 * `node android.mjs <apk>`: tells what the app needs to know of this APK before it loads it (`Updates.kt`), as
 * `android.json`. It is read from the APK itself. `ANDROID_HOME` says where Android's tools are.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** Where the newest of Android's build tools are. */
export function buildTools() {
  const all = join(process.env.ANDROID_HOME || join(process.env.LOCALAPPDATA ?? '', 'Android', 'Sdk'), 'build-tools');
  return join(all, readdirSync(all).sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).at(-1));
}

export function toldOf(apk) {
  const badging = execFileSync(join(buildTools(), process.platform === 'win32' ? 'aapt2.exe' : 'aapt2'), ['dump', 'badging', apk], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  const [, code, version] = /^package: name='[^']+' versionCode='(\d+)' versionName='([^']+)'/.exec(badging) ?? [];
  if (!code) throw new Error('the APK does not say its version');
  const file = readFileSync(apk);
  return { version, code: Number(code), size: file.length, sha256: createHash('sha256').update(file).digest('hex') };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) console.log(JSON.stringify(toldOf(process.argv[2])));

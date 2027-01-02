/**
 * `node apk.mjs normal|demo [--install] [gradle flags]`: builds that debug APK, then looks
 * into it, and with `--install` (normal only) puts that very file on the phone once it has
 * passed. The normal app may allow no plain HTTP and may not know the fake Drive's address;
 * the demo app must do both, which also shows that the looking works. It looks at what
 * was built: the merged manifest and every file in the APK, code and screens included.
 * With more than one device connected, `ANDROID_SERIAL` says which gets it.
 * `--release` builds the one that GitHub publishes instead. `--newer` (demo only) builds a version an hour later than
 * this one and keeps it in `app/build/newer/`, for the check that updates to it.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateRawSync } from 'node:zlib';
import { buildTools, toldOf } from '../../../.github/release/android.mjs';

const [flavour, ...rest] = process.argv.slice(2);
if (flavour !== 'normal' && flavour !== 'demo') throw new Error('apk.mjs: say normal or demo');
const demo = flavour === 'demo';
const install = rest.includes('--install');
if (install && demo) throw new Error('apk.mjs: only the normal app goes on the phone');
const type = rest.includes('--release') ? 'release' : 'debug';
const newer = rest.includes('--newer');
if (newer && !demo) throw new Error('apk.mjs: only the demo app has a newer one');
const flags = rest.filter((flag) => !['--install', '--release', '--newer'].includes(flag));
if (newer) flags.push(`-Pbard.seconds=${Number(execFileSync('git', ['log', '-1', '--format=%ct'], { encoding: 'utf8' })) + 3_600}`);
const task = `assemble${demo ? 'Demo' : 'Normal'}${type === 'release' ? 'Release' : 'Debug'}`;

const apk = fileURLToPath(new URL(`../app/build/outputs/apk/${flavour}/${type}/app-${flavour}-${type}.apk`, import.meta.url));
// So that what is looked into is what was built now.
rmSync(apk, { force: true });
const gradle = fileURLToPath(new URL('gradle.mjs', import.meta.url));
const built = spawnSync(process.execPath, [gradle, task, ...flags], { stdio: 'inherit' });
if (built.status !== 0) process.exit(built.status ?? 1);
if (!existsSync(apk)) fail(`there is no APK at ${apk}`);

function fail(why) {
  console.error(`apk.mjs: ${why}`);
  process.exit(1);
}

/** The files of a ZIP, unpacked. */
function filesOf(zip) {
  let end = zip.length - 22;
  while (end >= 0 && zip.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) fail('the APK is no ZIP file');
  const files = new Map();
  let at = zip.readUInt32LE(end + 16);
  for (let i = zip.readUInt16LE(end + 10); i > 0; i--) {
    const packed = zip.readUInt32LE(at + 20);
    const nameLength = zip.readUInt16LE(at + 28);
    const local = zip.readUInt32LE(at + 42);
    const file = zip.toString('utf8', at + 46, at + 46 + nameLength);
    const from = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const data = zip.subarray(from, from + packed);
    files.set(file, zip.readUInt16LE(at + 10) === 0 ? data : inflateRawSync(data));
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  return files;
}

const files = filesOf(readFileSync(apk));
const needed = ['AndroidManifest.xml', 'classes.dex', 'resources.arsc', 'assets/capacitor.config.json', 'assets/public/index.html'];
for (const file of needed) if (!files.has(file)) fail(`the APK has no ${file}`);

const sdk = process.env.ANDROID_HOME || join(process.env.LOCALAPPDATA ?? '', 'Android', 'Sdk');
if (!existsSync(join(sdk, 'build-tools'))) fail(`there are no build tools in ${sdk}`);
const manifest = execFileSync(join(buildTools(), process.platform === 'win32' ? 'aapt2.exe' : 'aapt2'), [
  'dump', 'xmltree', '--file', 'AndroidManifest.xml', apk,
]).toString();
if (!manifest.includes('E: application')) fail('the manifest could not be read');

/** The fake Drive's addresses: from the emulator, and on the PC itself. */
const ADDRESSES = ['10.0.2.2', '127.0.0.1:5190', 'localhost:5190'];
const holding = [...files].filter(([, data]) =>
  ADDRESSES.some((a) => data.includes(a, 0, 'utf8') || data.includes(a, 0, 'utf16le')),
);
const names = holding.map(([file]) => file);
const settings = JSON.parse(files.get('assets/capacitor.config.json').toString());

// Only a literal false, or nothing at all from Android 9 (API 28) on, rules plain HTTP out: a
// reference to a resource could mean anything.
const cleartext = [...manifest.matchAll(/:usesCleartextTraffic\([^)]*\)=(.*)/g)].map((found) => found[1].trim());
const target = Number(/:targetSdkVersion\([^)]*\)=(\d+)/.exec(manifest)?.[1]);

const plainHttp = {
  'a network security config': manifest.includes(':networkSecurityConfig('),
  'leave for cleartext traffic': cleartext.length ? cleartext.some((value) => value !== 'false') : !(target >= 28),
  'mixed content in the screens': settings.android?.allowMixedContent === true,
};

// Linked devices need it in the normal app, and the fake Drive on the PC in the demo app.
if (!manifest.includes('android.permission.ACCESS_LOCAL_NETWORK')) fail(`the ${flavour} app lacks the local network permission`);

if (demo) {
  for (const what of ['a network security config', 'mixed content in the screens']) {
    if (!plainHttp[what]) fail(`the demo app lacks ${what}`);
  }
  if (!names.some((f) => f.endsWith('.dex'))) fail("the demo app's code does not name the fake Drive");
  if (!names.some((f) => f.startsWith('assets/public/'))) fail("the demo app's screens do not name the fake Drive");
} else {
  for (const [what, there] of Object.entries(plainHttp)) if (there) fail(`the normal app has ${what}`);
  if (names.length) fail(`the normal app names the fake Drive in ${names.join(', ')}`);
}
console.log(`apk.mjs: looked into ${files.size} files of the ${flavour} APK: ${demo ? 'the fake Drive is there' : 'no plain HTTP, no fake Drive'}`);

if (newer) {
  const folder = fileURLToPath(new URL('../app/build/newer/', import.meta.url));
  mkdirSync(folder, { recursive: true });
  copyFileSync(apk, join(folder, 'Bard.apk'));
  writeFileSync(join(folder, 'android.json'), JSON.stringify(toldOf(apk)));
}

if (install) {
  const adb = join(sdk, 'platform-tools', process.platform === 'win32' ? 'adb.exe' : 'adb');
  const { status, error } = spawnSync(adb, ['install', '-r', apk], { stdio: 'inherit' });
  if (error) fail(`adb could not be started: ${error.message}`);
  process.exit(status ?? 1);
}

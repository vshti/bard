/**
 * `node version.mjs`: the version of what is checked out, which is the time of its last change in UTC: year, month and
 * day, hour and minute. So a later one is always higher, and nobody has to count. `apps/android/app/build.gradle` makes
 * the same name.
 */
import { execFileSync } from 'node:child_process';
import { dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export function versionOf(seconds) {
  const at = new Date(seconds * 1_000);
  return [at.getUTCFullYear() % 100, (at.getUTCMonth() + 1) * 100 + at.getUTCDate(), at.getUTCHours() * 100 + at.getUTCMinutes()].join('.');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  console.log(versionOf(Number(execFileSync('git', ['log', '-1', '--format=%ct'], { cwd: dirname(fileURLToPath(import.meta.url)), encoding: 'utf8' }))));
}

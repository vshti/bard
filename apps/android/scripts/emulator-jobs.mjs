/**
 * `node emulator-jobs.mjs [names…]`: shares the checks of `emulator-check.mjs` out over GitHub's machines, and prints
 * them as JSON, one line of names for each machine. Without names it takes every check; `quick` leaves the long waits
 * out. A new check is found by itself, and counts as `USUAL` minutes until it has a line here.
 */
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** About how long the checks take that take longer than the others. */
const MINUTES = { 'play-later': 17, 'kill-later': 17, sleep: 17, lock: 12, offline: 7, 'widget-look': 5, 'widget-restart': 4, restart: 5, forget: 3.5, speed: 3, 'widget-empty': 2.7, 'from-drive': 2.8, doze: 3, download: 4, 'download-killed': 4, 'download-wifi': 4, 'download-itself': 3, 'find-cover': 3, 'ebook-listen': 5, 'ebook-page': 3, 'ebook-download': 4, 'ebook-paired': 6, 'phone-writes': 9, 'e-ink-keys': 3, tile: 3, 'icon-books': 3, voice: 3, 'voice-book': 4, update: 6, share: 3, 'own-key': 4, link: 4 };
const USUAL = 1.8;
/** From here on, a check is one that `quick` leaves out. */
const LONG = 10;
/** No machine need be done before the longest check is. */
const MOST = 18;

const minutes = (name) => (Object.hasOwn(MINUTES, name) ? MINUTES[name] : USUAL);

export function jobsOf(all, asked = []) {
  const isQuick = asked.includes('quick');
  const names = asked.filter((name) => name !== 'quick');
  const strange = names.filter((name) => !all.includes(name));
  if (strange.length) throw new Error(`no check called ${strange.join(', ')}. There are: ${all.join(', ')}`);
  const chosen = [...new Set(names.length ? names : all)].filter((name) => !isQuick || minutes(name) < LONG);
  if (!chosen.length) throw new Error('that leaves no check to run');
  const jobs = [];
  for (const name of chosen.toSorted((a, b) => minutes(b) - minutes(a))) {
    let job = jobs.find((one) => one.minutes + minutes(name) <= MOST);
    if (!job) jobs.push((job = { minutes: 0, names: [] }));
    job.names.push(name);
    job.minutes += minutes(name);
  }
  return jobs.map((job) => job.names.join(' '));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const check = fileURLToPath(new URL('emulator-check.mjs', import.meta.url));
  const all = execFileSync(process.execPath, [check, '--list'], { encoding: 'utf8' }).trim().split('\n').map((line) => line.split(' ')[0]);
  console.log(JSON.stringify(jobsOf(all, process.argv.slice(2).flatMap((names) => names.split(/[\s,]+/)).filter(Boolean))));
}

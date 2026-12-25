/**
 * `node emulator-check.mjs [--install] [names…]`: drives the demo app on the emulator the way a listener
 * would, and looks at what reaches the fake Drive. Without names it runs every check; `--list` shows them.
 * `--install` puts the demo APK on the emulator first (`pnpm run demo-apk` builds it).
 *
 * Only ever an emulator: the owner's phone may be plugged in, and every command names the emulator it is for.
 * An emulator and a fake Drive that run already are used and left running; what this starts, it stops.
 *
 * The app starts empty for each check. While one runs, this notes what Android's media session says is playing
 * and every version of every place in the fake Drive. After each check: the phone's places in Drive are places
 * that were heard, none is older than the one before it, no library file has changed, and the phone's log holds
 * no token, title, file id or email address. The logs are in `.superpowers/logs/emulator-check/`.
 */
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { constants, setPriority } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const APP = 'io.github.vshti.bard.demo';
const DRIVE = 'http://127.0.0.1:5190';
const TOKEN = 'demo-token';
const AVD = process.env.BARD_AVD || 'bard37';
const SECOND = 1_000;
const MINUTE = 60 * SECOND;
/** How far a place may be from what was heard. */
const NEAR_MS = 2 * SECOND;

const at = (path) => fileURLToPath(new URL(path, import.meta.url));
const LOGS = at('../../../.superpowers/logs/emulator-check/');
const SDK = process.env.ANDROID_HOME || join(process.env.LOCALAPPDATA ?? '', 'Android', 'Sdk');
const exe = process.platform === 'win32' ? '.exe' : '';
const ADB = join(SDK, 'platform-tools', `adb${exe}`);

/** Books whose files have no chapters, so that the session's time is the time in the file. */
const LONG = { id: 'demo-ember-1', title: 'Book 1 - Kindling', series: 'The Ember Trilogy' };
const SHORT = { id: 'demo-ember-3', title: 'Book 3 - Ash', series: 'The Ember Trilogy' };
const FROST = { id: 'demo-frost', title: 'Book 1 - Frost', series: 'Winter Cycle' };
/** This one has chapters. */
const LANTERN = { id: 'demo-lantern-m4b', title: 'The Lantern Road' };
/** Of the three minutes of the demo file: longer than every wait here. */
const LONG_COPIES = 8;

class NotRun extends Error {}

function expect(good, what) {
  if (!good) throw new Error(what);
}

const clock = (ms) => `${(ms / SECOND).toFixed(1)} s`;

/** Asks until the answer is something, and fails after `ms`. */
async function until(what, ms, ask, every = 500) {
  const end = Date.now() + ms;
  for (;;) {
    const answer = await ask();
    if (answer) return answer;
    if (Date.now() > end) throw new Error(`${what}: not within ${clock(ms)}`);
    await sleep(every);
  }
}

// ---- the emulator

let serial = '';

function run(file, args, ms = 60 * SECOND) {
  return new Promise((done, failed) => {
    execFile(file, args, { timeout: ms, maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) =>
      error ? failed(new Error(`${args.slice(0, 5).join(' ')}: ${(stderr || error.message).trim()}`)) : done(stdout.replaceAll('\r', '')),
    );
  });
}
const adb = (...args) => {
  if (!/^emulator-\d+$/.test(serial)) throw new Error('no emulator chosen');
  return run(ADB, ['-s', serial, ...args]);
};
const shell = (command) => adb('shell', command);
/** Some commands say what they have to say with an exit code of 1. */
const ask = (command) => shell(`${command}; true`);
const key = (name) => shell(`input keyevent KEYCODE_${name}`);

async function emulators() {
  const lines = (await run(ADB, ['devices'])).split('\n').map((line) => line.split('\t'));
  return lines.filter(([name, state]) => /^emulator-\d+$/.test(name) && state === 'device').map(([name]) => name);
}

/** Returns how to stop it, or null for one that ran already. */
async function findEmulator() {
  let stop = null;
  let running = await emulators();
  if (running.length === 0) {
    console.log(`Starting the emulator ${AVD}`);
    const args = ['-avd', AVD, '-no-window', '-cores', '2', '-no-boot-anim', '-no-snapshot-save'];
    const child = spawn(join(SDK, 'emulator', `emulator${exe}`), args, { stdio: 'ignore', windowsHide: true });
    child.on('error', (error) => console.error(`The emulator: ${error.message}`));
    if (child.pid) setPriority(child.pid, constants.priority.PRIORITY_BELOW_NORMAL);
    stop = () => adb('emu', 'kill');
    running = await until('the emulator', 5 * MINUTE, async () => ((await emulators()).length ? emulators() : null), 2 * SECOND);
  }
  const wanted = process.env.ANDROID_SERIAL;
  if (wanted && !running.includes(wanted)) throw new Error(`ANDROID_SERIAL is no running emulator: ${running.join(', ')}`);
  if (!wanted && running.length > 1) throw new Error(`More than one emulator: set ANDROID_SERIAL to one of ${running.join(', ')}`);
  serial = wanted || running[0];
  if ((await shell('getprop ro.boot.qemu')).trim() !== '1') throw new Error(`${serial} is no emulator`);
  await until('Android on the emulator', 5 * MINUTE, async () => (await ask('getprop sys.boot_completed')).trim() === '1', 2 * SECOND);
  return stop;
}

/** What Android's media session says of Bard; null without one. It doesn't wake or ask the app. */
async function session() {
  const out = await ask(`cat /proc/uptime; dumpsys media_session`);
  const now = Number(out.split(' ')[0]) * SECOND;
  const block = out.split(/\n(?= {4}\S)/).find((part) => part.includes(`package=${APP}\n`));
  const state = /state=PlaybackState \{state=(\w+)\(\d+\), position=(-?\d+), .*? speed=([\d.]+), updated=(\d+)/.exec(block ?? '');
  if (!state) return null;
  const [, name, position, speed, updated] = state;
  const from = Number(position);
  // Bard may tell the session anew between the clock and the session: then no time has passed since.
  const moves = name === 'PLAYING' && Number(speed) > 0;
  const since = moves ? Math.max(0, now - Number(updated)) * Number(speed) : 0;
  return { state: name, from, ms: Math.round(from + since), moves, title: /description=(.*?), /.exec(block)?.[1] };
}

const isPlaying = (s) => s?.state === 'PLAYING' && s.moves;
const untilPlaying = (ms = 20 * SECOND) => until('sound', ms, async () => { const s = await session(); return isPlaying(s) ? s : null; });
const untilPaused = (ms = 15 * SECOND) => until('a pause', ms, async () => { const s = await session(); return s?.state === 'PAUSED' ? s : null; });

/** What the native part itself says. This does ask the app, and starts it when it isn't running. */
async function native() {
  const out = await shell(`am broadcast -f 0x10000000 -n ${APP}/io.github.vshti.bard.play.DemoDoor --es do status`);
  const data = /data="(.*)"/.exec(out)?.[1];
  if (!data?.startsWith('{')) throw new Error('the demo door gave no answer');
  return JSON.parse(data);
}

const pid = async () => (await ask(`pidof ${APP}`)).trim();
const isAsleep = async () => /mWakefulness=(?!Awake)/.test(await shell('dumpsys power'));

async function screenOff() {
  await key('SLEEP');
  await until('the screen off', 10 * SECOND, isAsleep);
}
async function wake() {
  await key('WAKEUP');
  await sleep(SECOND);
}
/** Wakes the phone and brings Bard up, as unlocking it over Bard does. */
async function show() {
  await wake();
  await shell('wm dismiss-keyguard');
  await openBard();
}
async function openBard() {
  await shell(`am start -n ${APP}/io.github.vshti.bard.bridge.MainActivity`);
  await until('the page', 30 * SECOND, () => page('document.querySelector("main") ? 1 : 0').catch(() => 0));
}
const airplane = (on) => shell(`cmd connectivity airplane-mode ${on ? 'enable' : 'disable'}`);

/** Taps what the screen itself calls `name`: on the lock screen, that is Android's own player. */
async function tapOnScreen(name) {
  const spot = await until(`"${name}" on the screen`, 30 * SECOND, async () => {
    const xml = await ask('uiautomator dump /sdcard/bard-check.xml >/dev/null 2>&1 && cat /sdcard/bard-check.xml; rm -f /sdcard/bard-check.xml');
    const node = xml.split('<node').find((n) => n.includes(`content-desc="${name}"`) && n.includes('com.android.systemui'));
    return /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(node ?? '');
  });
  const [x1, y1, x2, y2] = spot.slice(1).map(Number);
  await shell(`input tap ${(x1 + x2) >> 1} ${(y1 + y2) >> 1}`);
}

/** As a listener does in the list of recent apps. */
async function swipeAway() {
  await until('Bard gone from the recent apps', 30 * SECOND, async () => {
    await key('APP_SWITCH');
    await sleep(3 * SECOND);
    await shell('input swipe 540 1200 540 100 150');
    await sleep(SECOND);
    if (!new RegExp(`Recent #.*${APP}`).test(await shell('dumpsys activity recents'))) return true;
    await key('HOME'); // the emulator was too slow to show the list
    await sleep(2 * SECOND);
    return false;
  });
}

async function shot(name) {
  const file = join(LOGS, `${name}.png`);
  await shell('screencap -p /sdcard/bard-check.png');
  await adb('pull', '/sdcard/bard-check.png', file);
  await shell('rm -f /sdcard/bard-check.png');
}

// ---- Bard's page, over the WebView's debugging port

let forwarded = { pid: '', port: '' };

async function page(expression) {
  const now = await pid();
  if (!now) throw new Error('Bard is not running');
  if (forwarded.pid !== now) {
    if (forwarded.port) await adb('forward', '--remove', `tcp:${forwarded.port}`).catch(() => {});
    forwarded = { pid: now, port: (await adb('forward', 'tcp:0', `localabstract:webview_devtools_remote_${now}`)).trim() };
  }
  const list = await (await fetch(`http://127.0.0.1:${forwarded.port}/json`)).json();
  const target = list.find((p) => p.type === 'page' && p.url.startsWith('https://localhost'));
  if (!target) throw new Error('Bard shows no page');
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  try {
    return await new Promise((done, failed) => {
      const timer = setTimeout(() => failed(new Error('the page gives no answer')), 8 * SECOND);
      timer.unref();
      socket.onerror = () => failed(new Error('the page is gone'));
      socket.onopen = () =>
        socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true, userGesture: true } }));
      socket.onmessage = ({ data }) => {
        const { id, result } = JSON.parse(data);
        if (id !== 1) return;
        clearTimeout(timer);
        if (result.exceptionDetails) failed(new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text));
        else done(result.result.value);
      };
    });
  } finally {
    socket.close();
  }
}

/** Presses what is called `name`, or begins with it, and can be reached. */
async function press(name, ms = 15 * SECOND) {
  const press = `(() => {
    const name = ${JSON.stringify(name)};
    const all = [...document.querySelectorAll('button, a, [role=button]')].filter((b) => b.getClientRects().length && !b.closest('[inert]') && !b.disabled);
    const called = (b) => [b.getAttribute('aria-label'), b.innerText.trim()].filter(Boolean);
    const found = all.find((b) => called(b).includes(name)) ?? all.find((b) => called(b).some((c) => c.startsWith(name)));
    found?.click();
    return !!found;
  })()`;
  await until(`"${name}" in Bard`, ms, () => page(press));
}
const go = (hash) => page(`location.hash = ${JSON.stringify(hash)}; 1`);
const text = () => page(`document.body.innerText.replace(/\\s+/g, ' ')`);

/** Where the player on the page stands; null without one. */
const shownMs = () =>
  page(`(() => {
    const text = document.querySelector('.cp-elapsed')?.textContent.trim();
    return text ? text.split(':').reduce((sum, n) => sum * 60 + Number(n), 0) * 1000 : null;
  })()`);

async function open(book) {
  await go('#/library');
  if (book === FROST) await press('Open series Tales of the North');
  if (book.series && book !== FROST) await press(`Open series ${book.series}`);
  if (book === FROST) await press(book.series);
  await press(book.title);
  const settled = `!!document.querySelector('.app-shell.player-open') && document.querySelector('.player').innerText.includes(${JSON.stringify(book.title)})`;
  await until(`${book.title} in the player`, 15 * SECOND, () => page(settled));
  await sleep(SECOND); // the player takes no press before it has the book's place
}

/** Opens Settings, sets one of its switches, and leaves again. */
async function setSwitch(label, on) {
  await go('#/settings');
  const set = `(() => {
    const row = [...document.querySelectorAll('label')].find((l) => l.innerText.includes(${JSON.stringify(label)}));
    const box = row?.querySelector('input');
    if (!box) return 'none';
    if (box.checked !== ${on}) box.click();
    return box.checked === ${on} ? 'set' : 'not set';
  })()`;
  await until(`the setting "${label}"`, 10 * SECOND, async () => (await page(set)) === 'set');
}

// ---- the fake Drive

async function drive(path, init = {}) {
  const answer = await fetch(`${DRIVE}/drive/v3/files${path}`, { ...init, headers: { Authorization: 'Bearer check' } });
  if (!answer.ok) throw new Error(`the fake Drive answers ${answer.status}`);
  return answer;
}
const listing = async (query) => (await (await drive(`?${query}&pageSize=1000&fields=files(id,name,size,mimeType,modifiedTime)`)).json()).files;
const appFiles = () => listing('spaces=appDataFolder');
const textOf = async (id) => (await drive(`/${id}?alt=media`)).text();

/** Tells the fake Drive how to be; see `fakeDriveServer.ts`. */
async function fake(route, input) {
  const answer = await fetch(`${DRIVE}/__test/${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
  if (!answer.ok) throw new Error(`the fake Drive refuses ${route}: ${answer.status}`);
}

async function placeOf(book) {
  const file = (await appFiles()).find((f) => f.name === `progress/${book.id}.json`);
  return file ? JSON.parse(await textOf(file.id)) : null;
}

/** All of the library, with what its files hold. */
async function library() {
  const found = [];
  const walk = async (id) => {
    for (const file of await listing(`q=${encodeURIComponent(`'${id}' in parents and trashed=false`)}`)) {
      const isFolder = file.mimeType.endsWith('.folder');
      const bytes = isFolder ? null : Buffer.from(await (await drive(`/${file.id}?alt=media`)).arrayBuffer());
      found.push({ id: file.id, name: file.name, is: JSON.stringify(file) + (bytes ? createHash('sha256').update(bytes).digest('hex') : '') });
      if (isFolder) await walk(file.id);
    }
  };
  await walk('root');
  return found;
}

/** Writes a place as an iPad would that was listening just now. */
async function onIpad(book, ms) {
  const now = new Date().toISOString();
  await fake('write-progress', {
    schemaVersion: 1, bookId: book.id, partFileId: `${book.id}-audio`, partOffsetMs: ms, bookPositionMs: ms, speed: 1, finished: false,
    updatedAt: now, listenedAt: now, deviceId: 'ipad', deviceName: 'iPad',
  });
}

/** Returns how to stop it, or null for one that ran already. */
async function findFakeDrive() {
  const isThere = () => appFiles().then(() => true, () => false);
  if (await isThere()) return null;
  const web = at('../../web/');
  const log = openSync(join(LOGS, 'fake-drive.log'), 'w');
  const child = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--mode', 'fake-drive'], { cwd: web, stdio: ['ignore', log, log], windowsHide: true });
  closeSync(log);
  await until('the fake Drive', 60 * SECOND, async () => {
    if (child.exitCode !== null) throw new Error('the fake Drive has ended: see fake-drive.log');
    return isThere();
  });
  return () => child.kill();
}

// ---- what was heard, and what came to Drive

/** Follows the session and the places in Drive while a check runs. */
class Watch {
  heard = [];
  samples = [];
  places = [];
  faults = 0;
  every = 2 * SECOND;
  /** Set for a book with chapters, whose times the session doesn't tell. */
  asksBard = false;
  #seen = new Map();
  #stopped = false;

  start() {
    const loop = async (look) => {
      while (!this.#stopped) {
        // An emulator that is changing its network can miss an answer.
        await look().catch(() => this.faults++);
        await sleep(this.every);
      }
    };
    this.running = Promise.all([loop(() => this.listen()), loop(() => this.readDrive())]);
  }
  async stop() {
    this.#stopped = true;
    await this.running;
    // The end may have come between two looks.
    await this.listen().catch(() => this.faults++);
    await this.readDrive();
  }

  async listen() {
    const s = await session();
    const before = this.samples.at(-1);
    const now = { atMs: Date.now(), state: s?.state ?? 'none', ms: s?.ms ?? null, title: s?.title, plays: !!isPlaying(s) };
    this.samples.push(now);
    if (this.asksBard) {
      if (!s) return;
      const { offsetMs, sound } = await native();
      const last = this.heard.at(-1);
      if (sound && last?.live && offsetMs >= last.to) last.to = offsetMs;
      else this.heard.push({ from: offsetMs, to: offsetMs, live: sound });
    } else if (s) {
      // The session tells since when it has played on. Two looks that lie as far apart in the book as by the
      // clock had sound all the way between them.
      const joins = before?.plays && now.plays && before.title === now.title && Math.abs(now.ms - before.ms - (now.atMs - before.atMs)) < SECOND;
      this.heard.push({ title: s.title, from: joins ? Math.min(before.ms, s.from) : s.from, to: s.ms });
    }
  }

  async readDrive() {
    for (const file of await appFiles()) {
      if (!file.name.startsWith('progress/') || this.#seen.get(file.id) === file.modifiedTime) continue;
      this.#seen.set(file.id, file.modifiedTime);
      this.places.push(JSON.parse(await textOf(file.id)));
    }
  }

  wasHeard(place) {
    const title = [LONG, SHORT, FROST].find((b) => b.id === place.bookId)?.title;
    return this.heard.some((h) => (h.title === undefined || h.title === title) && place.partOffsetMs >= h.from - NEAR_MS && place.partOffsetMs <= h.to + NEAR_MS);
  }

  /** What is wrong with the places that came to Drive. */
  wrong() {
    const wrong = [];
    const last = new Map();
    for (const place of this.places) {
      if (place.deviceId !== 'ipad' && !this.wasHeard(place)) wrong.push(`Drive got ${clock(place.partOffsetMs)}, which nobody heard`);
      const before = last.get(place.bookId);
      if (before && Date.parse(place.listenedAt) < Date.parse(before.listenedAt)) {
        wrong.push(`the older place ${clock(place.partOffsetMs)} replaced the newer ${clock(before.partOffsetMs)}`);
      }
      last.set(place.bookId, place);
    }
    return wrong;
  }
}

/** Waits until Drive has the place where it stopped, and says both. */
async function inDrive(book, ms, wait = 20 * SECOND) {
  let place = null;
  const near = async () => {
    place = await placeOf(book);
    return place && place.deviceId !== 'ipad' && Math.abs(place.partOffsetMs - ms) <= NEAR_MS;
  };
  await until('', wait, near, SECOND).catch(() => {
    throw new Error(`heard up to ${clock(ms)}, but Drive has ${place ? clock(place.partOffsetMs) : 'nothing'}`);
  });
  return `heard up to ${clock(ms)}, Drive has ${clock(place.partOffsetMs)}`;
}

/** Waits, and fails when it was silent meanwhile. */
async function playsFor(ms, every = 2 * SECOND) {
  const first = await untilPlaying();
  const began = Date.now();
  while (Date.now() - began < ms) {
    await sleep(Math.min(every, ms - (Date.now() - began)) + 1);
    const s = await session();
    expect(isPlaying(s), `silent after ${clock(Date.now() - began)}: ${s?.state ?? 'no session'}`);
  }
  const last = await session();
  const [heard, passed] = [last.ms - first.ms, Date.now() - began];
  expect(Math.abs(heard - passed) < 3 * SECOND, `${clock(heard)} heard in ${clock(passed)}`);
  return last.ms;
}

/** Bard's page shows this place, once it has it back. */
async function onPage(ms) {
  let shown = null;
  await until('', 20 * SECOND, async () => Math.abs((shown = await shownMs()) - ms) <= NEAR_MS).catch(() => {
    throw new Error(`the page shows ${shown === null ? 'no place' : clock(shown)} instead of ${clock(ms)}`);
  });
  return `the page shows ${clock(shown)}`;
}

/** The book plays, with Bard on screen. */
async function start(book) {
  await open(book);
  await press('Play');
  await untilPlaying();
}

// ---- the checks

/** Each gets the watch and `note`, for what is worth reading in the result. */
const CHECKS = {
  lock: {
    title: 'Locked for 10 minutes while it plays',
    async run(note, watch) {
      await start(LONG);
      await sleep(5 * SECOND);
      await screenOff();
      watch.every = 10 * SECOND;
      const before = watch.places.length;
      await playsFor(10 * MINUTE, 10 * SECOND);
      expect(await isAsleep(), 'the screen came on');
      const sent = watch.places.length - before;
      expect(sent >= 4, `only ${sent} places came to Drive in 10 minutes`);
      note(`10 min without a gap, ${sent} places sent meanwhile`);
      await key('HEADSETHOOK');
      const { ms } = await untilPaused();
      note(await inDrive(LONG, ms));
      await show();
      note(await onPage(ms));
    },
  },

  'swipe-playing': {
    title: 'Swiped away while it plays',
    async run(note) {
      await start(LONG);
      await sleep(8 * SECOND);
      await swipeAway();
      note(`plays on, ${clock(await playsFor(35 * SECOND))} after 35 s more`);
      await key('MEDIA_PAUSE');
      const { ms } = await untilPaused();
      note(await inDrive(LONG, ms));
      await openBard();
      await open(LONG);
      note(await onPage(ms));
    },
  },

  'swipe-paused': {
    title: 'Swiped away while it is paused',
    async run(note) {
      await start(LONG);
      await sleep(12 * SECOND);
      await press('Pause');
      const { ms } = await untilPaused();
      await swipeAway();
      await until('the end of the service', 20 * SECOND, async () => !(await session()));
      note('service and notification gone');
      note(await inDrive(LONG, ms));
      await openBard();
      await open(LONG);
      note(await onPage(ms));
    },
  },

  'kill-playing': {
    title: 'The process killed while it plays, then a headset key',
    async run(note) {
      await start(LONG);
      await screenOff();
      const heard = await playsFor(40 * SECOND);
      await shell(`run-as ${APP} kill -9 ${await pid()}`);
      await until('the end of the process', 5 * SECOND, async () => !(await pid()));
      await sleep(2 * SECOND);
      await key('HEADSETHOOK');
      const again = await untilPlaying();
      note(`killed at about ${clock(heard)}, the key plays from ${clock(again.from)}`);
      expect(again.from >= heard - 17 * SECOND && again.from <= heard + NEAR_MS, 'more than the 15 s between two saves is lost');
      await sleep(8 * SECOND);
      await key('HEADSETHOOK');
      note(await inDrive(LONG, (await untilPaused()).ms));
    },
  },

  'kill-later': {
    title: 'Ended by Android (am kill) 15 minutes after a pause, then Play',
    async run(note, watch) {
      await start(LONG);
      await key('HOME'); // `am kill` leaves the app on the screen alone, also under the lock
      await screenOff();
      await playsFor(25 * SECOND);
      await key('HEADSETHOOK');
      const { ms } = await untilPaused();
      watch.every = 20 * SECOND;
      note(await inDrive(LONG, ms));
      await sleep(15 * MINUTE);
      note(`after 15 min: ${(await session()) ? 'the service is still there' : 'the service has gone by itself'}`);
      await shell(`am kill ${APP}`);
      await until('the end of the process', 10 * SECOND, async () => !(await pid()));
      watch.every = 2 * SECOND;
      await key('MEDIA_PLAY');
      const again = await untilPlaying();
      note(`Play goes on from ${clock(again.from)}`);
      expect(Math.abs(again.from - (ms - 2 * SECOND)) <= NEAR_MS, `it should be 2 s before ${clock(ms)}`);
      await sleep(8 * SECOND);
      await key('MEDIA_PAUSE');
      note(await inDrive(LONG, (await untilPaused()).ms));
    },
  },

  'call-on': { title: 'A call, with "Resume after a call" on', run: (note) => call(note, true) },
  'call-off': { title: 'A call, with "Resume after a call" off', run: (note) => call(note, false) },

  notifications: {
    title: 'Two notification sounds in a row',
    async run(note) {
      await start(LONG);
      await screenOff();
      const before = await playsFor(6 * SECOND);
      // Text messages, as a notification of adb's own makes no sound. Android quietens the
      // later ones of many, which is off for this.
      const beeps = async () => (await adb('logcat', '-d', '-b', 'events', '-s', 'notification_alert')).match(/apps\.messaging.*,\d,1,\d,\d+,\d+\]/g)?.length ?? 0;
      const sender = 5_550_000 + (Date.now() % 9_000);
      await keepSetting('system', 'notification_cooldown_enabled');
      await shell('settings put system notification_cooldown_enabled 0');
      let silent = 0;
      for (const n of [1, 2]) {
        await adb('emu', 'sms', 'send', String(sender + n), 'check');
        await until(`sound ${n}`, 20 * SECOND, async () => (await beeps()) >= n, 100).catch(() => {
          throw new NotRun(`the emulator made no sound for text message ${n}`);
        });
        await until('silence for it', 3 * SECOND, async () => (await native()).suspended, 100);
        silent++;
      }
      await until('the sound after it', 10 * SECOND, async () => (await native()).sound, 250);
      note(`silent for ${silent} sounds, then it goes on: ${clock(before)} before, ${clock(await playsFor(10 * SECOND))} after`);
      await key('MEDIA_PAUSE');
      note(await inDrive(LONG, (await untilPaused()).ms));
    },
  },

  'unplug-on': { title: 'Headphones pulled, with "Pause when headphones disconnect" on', run: (note) => unplug(note, true) },
  'unplug-off': { title: 'Headphones pulled, with "Pause when headphones disconnect" off', run: (note) => unplug(note, false) },

  offline: {
    title: 'Offline while it plays, and back',
    async run(note, watch) {
      await start(LONG);
      await screenOff();
      await playsFor(20 * SECOND);
      await airplane(true);
      await playsFor(20 * SECOND);
      await airplane(false);
      note(`20 s offline are not heard, ${clock(await playsFor(20 * SECOND))}`);
      await airplane(true);
      const off = Date.now();
      const { ms } = await untilPaused(8 * MINUTE);
      note(`offline for good: paused after ${clock(Date.now() - off)}`);
      expect((await native()).trouble === 'NoConnection', 'it does not say that there is no connection');
      await airplane(false);
      const back = Date.now();
      note(`${await inDrive(LONG, ms, 4 * MINUTE)}, ${clock(Date.now() - back)} after the connection was back`);
      await sleep(5 * SECOND);
      expect((await session())?.state !== 'PLAYING', 'it plays by itself');
      await key('MEDIA_PLAY');
      const again = await untilPlaying();
      expect(Math.abs(again.from - ms) <= 3 * SECOND, `Play goes on from ${clock(again.from)}`);
      note(`Play goes on from ${clock(again.from)}`);
      await sleep(5 * SECOND);
      await key('MEDIA_PAUSE');
      note(await inDrive(LONG, (await untilPaused()).ms));
      expect(watch.places.length > 0, 'nothing came to Drive');
    },
  },

  sleep: {
    title: 'Sleep timer of 15 minutes with the screen off',
    async run(note, watch) {
      await start(LONG);
      await press('Sleep timer');
      await press('15 min');
      const set = Date.now();
      await screenOff();
      watch.every = 10 * SECOND;
      await playsFor(14 * MINUTE + 45 * SECOND, 10 * SECOND);
      const { ms } = await untilPaused(30 * SECOND);
      const after = Date.now() - set;
      note(`paused ${clock(after)} after it was set`);
      expect(Math.abs(after - 15 * MINUTE) < 5 * SECOND, 'that is not 15 minutes');
      note(await inDrive(LONG, ms));
      await show();
      note(await onPage(ms));
    },
  },

  'sleep-chapter': {
    title: 'Sleep timer to the end of the chapter with the screen off',
    async run(note, watch) {
      watch.asksBard = true;
      await start(LANTERN);
      await press('Sleep timer');
      await press('End of chapter');
      await screenOff();
      await untilPaused(3 * MINUTE);
      const { offsetMs } = await native();
      note(`paused at ${clock(offsetMs)}`);
      note(await inDrive(LANTERN, offsetMs));
    },
  },

  back: {
    title: 'Back from every depth, while it plays',
    async run(note) {
      await start(LONG);
      await page('window.checkMark = 1');
      await press('Sleep timer');
      const where = () => page(`[location.hash, !!document.querySelector('[role=dialog]:not([inert])') ? 'sheet' : ''].join(' ').trim()`);
      await until('the sheet', 5 * SECOND, async () => (await where()).endsWith('sheet'));
      const seen = [await where()];
      const step = async (wanted) => {
        await key('BACK');
        await until(`${wanted} after Back from ${seen.at(-1)}`, 6 * SECOND, async () => (await where()) === wanted, 250);
        seen.push(wanted);
        await sleep(SECOND);
      };
      await step('#/player');
      await step('#/series/demo-ember');
      await step('#/');
      await key('BACK');
      await until('the background', 6 * SECOND, async () => !new RegExp(`topResumedActivity=.*${APP}`).test(await shell('dumpsys activity activities')));
      note([...seen, 'background'].join(' > '));
      await playsFor(10 * SECOND);
      await openBard();
      expect((await page('window.checkMark')) === 1, 'the page was loaded again');
      note('the sound and the page live on');
      await key('MEDIA_PAUSE');
      note(await inDrive(LONG, (await untilPaused()).ms));
    },
  },

  turn: {
    title: 'The phone turned while it plays',
    async run(note) {
      await start(LONG);
      await page('window.checkMark = 1');
      const isWide = () => page('innerWidth > innerHeight');
      for (const wide of [true, false, true, false]) {
        await shell(`settings put system user_rotation ${wide ? 1 : 0}`);
        await until('the turned page', 10 * SECOND, async () => (await isWide()) === wide);
        await playsFor(4 * SECOND);
      }
      expect((await page('window.checkMark')) === 1, 'the page was loaded again');
      note('turned four times, without a gap and on the same page');
      await press('Pause');
      const { ms } = await untilPaused();
      note(`${await inDrive(LONG, ms)}, ${await onPage(ms)}`);
    },
  },

  'to-drive': {
    title: 'Played and paused locked: the place comes to Drive',
    async run(note) {
      await start(LONG);
      await screenOff();
      await playsFor(30 * SECOND);
      await key('MEDIA_PAUSE');
      const { ms } = await untilPaused();
      note(await inDrive(LONG, ms, 10 * SECOND));
      const place = await placeOf(LONG);
      expect(place.partFileId === `${LONG.id}-audio` && !place.finished, 'the record names another file, or a finished book');
    },
  },

  'from-drive': {
    title: 'The iPad was further on: Play on the lock screen goes there, with Undo',
    async run(note, watch) {
      await start(LONG);
      await sleep(12 * SECOND);
      await screenOff();
      await sleep(20 * SECOND);
      await key('MEDIA_PAUSE');
      const { ms } = await untilPaused();
      const paused = Date.now();
      note(await inDrive(LONG, ms));
      await sleep(5 * SECOND);
      await onIpad(LONG, 300 * SECOND);
      await sleep(paused + 61 * SECOND - Date.now());
      await wake();
      await tapOnScreen('Play');
      const there = await untilPlaying();
      note(`the iPad was at 300.0 s; Play on the lock screen plays from ${clock(there.from)}`);
      expect(there.from >= 289 * SECOND && there.from <= 301 * SECOND, 'that is not where the iPad was');
      expect((await placeOf(LONG)).deviceId === 'ipad', "the iPad's place was replaced before anything was heard there");
      await sleep(5 * SECOND);
      await show();
      const bar = await until('the bar', 10 * SECOND, async () => /Moved to \S+ from iPad/.exec(await text())?.[0]);
      await shot('from-drive-bar');
      note(`the bar says "${bar}"`);
      await press('Undo');
      await until('the place before', 10 * SECOND, async () => { const s = await session(); return s && Math.abs(s.ms - ms) <= 15 * SECOND; });
      const s = await session();
      if (!isPlaying(s)) await press('Play');
      await untilPlaying();
      await sleep(5 * SECOND);
      await press('Pause');
      const after = await untilPaused();
      expect(after.ms >= ms - 12 * SECOND && after.ms <= ms + 30 * SECOND, `Undo leads to ${clock(after.ms)}`);
      note(`Undo leads back: ${await inDrive(LONG, after.ms)}`);
      expect(watch.places.some((p) => p.deviceId === 'ipad'), "the iPad's place was never seen in Drive");
    },
  },

  switch: {
    title: 'Another book opened while one plays',
    async run(note) {
      await start(LONG);
      await sleep(12 * SECOND);
      const before = (await session()).ms;
      await open(SHORT);
      const one = await until('the first place', 15 * SECOND, async () => { const p = await placeOf(LONG); return p && Math.abs(p.partOffsetMs - before) < 8 * SECOND ? p : null; });
      note(`the first book: playing at ${clock(before)} before the tap, Drive has ${clock(one.partOffsetMs)}`);
      expect((await shownMs()) === 0, 'the second book does not begin at 0');
      expect(!isPlaying(await session()) || (await session()).title === SHORT.title, 'the first book plays on');
      if (!isPlaying(await session())) await press('Play');
      await untilPlaying();
      await screenOff();
      await playsFor(20 * SECOND);
      await key('MEDIA_PAUSE');
      const { ms } = await untilPaused();
      note(`the second book: ${await inDrive(SHORT, ms)}`);
      expect((await placeOf(LONG)).partOffsetMs === one.partOffsetMs, 'the first place has changed');
      await show();
      await open(LONG);
      note(`the first book again: ${await onPage(one.partOffsetMs)}`);
    },
  },

  doze: {
    title: 'A place that could not be sent, and the retry job in forced Doze',
    async run(note, watch) {
      await start(LONG);
      await screenOff();
      await playsFor(20 * SECOND);
      await airplane(true);
      await sleep(3 * SECOND);
      await key('MEDIA_PAUSE');
      const { ms } = await untilPaused();
      await sleep(12 * SECOND);
      const had = await placeOf(LONG);
      expect(!had || Math.abs(had.partOffsetMs - ms) > NEAR_MS, 'it was sent already');
      expect(/RetryJob/.test(await shell(`dumpsys jobscheduler ${APP}`)), 'there is no retry job');
      await shell(`run-as ${APP} kill -9 ${await pid()}`);
      await shell('dumpsys battery unplug');
      const idle = await shell('dumpsys deviceidle force-idle');
      expect(/idle/i.test(idle), `no forced Doze: ${idle.trim()}`);
      await airplane(false);
      await sleep(90 * SECOND);
      const early = await placeOf(LONG);
      const inIdle = !!early && Math.abs(early.partOffsetMs - ms) <= NEAR_MS;
      note(`90 s of Doze with a connection and Bard's process gone: ${inIdle ? 'sent' : 'not sent'}`);
      await shell('dumpsys deviceidle unforce; dumpsys battery reset');
      const out = Date.now();
      note(`${await inDrive(LONG, ms, 5 * MINUTE)}, ${inIdle ? 'still' : `${clock(Date.now() - out)} after Doze`}`);
      expect(watch.places.length > 0, 'nothing came to Drive');
    },
  },

  forget: {
    title: 'A forgotten book stays forgotten, locked for longer than the retry job waits',
    /** Takes the book out of the fake Drive, so it goes last. */
    removes: FROST.id,
    async run(note) {
      await start(FROST);
      await screenOff();
      await playsFor(10 * SECOND);
      await airplane(true);
      await sleep(3 * SECOND);
      await key('MEDIA_PAUSE');
      const { ms } = await untilPaused();
      await until('the retry job', 15 * SECOND, async () => /RetryJob/.test(await shell(`dumpsys jobscheduler ${APP}`)));
      await airplane(false);
      await show();
      note(`paused offline, with a retry job set, then opened online: ${await inDrive(FROST, ms, 40 * SECOND)}`);
      await sleep(3 * SECOND);
      for (const id of [`${FROST.id}-audio`, `${FROST.id}-cover`, FROST.id]) await drive(`/${id}`, { method: 'DELETE' });
      await go('#/library');
      await press('Refresh library');
      await page('window.confirm = () => true; 1');
      await press('Forget', 30 * SECOND);
      await until('the place gone from Drive', 15 * SECOND, async () => !(await placeOf(FROST)));
      await screenOff();
      for (const end = Date.now() + 2 * MINUTE; Date.now() < end; await sleep(5 * SECOND)) {
        expect(!(await placeOf(FROST)), 'the forgotten place is in Drive again');
      }
      await show();
      await sleep(5 * SECOND);
      expect(!(await placeOf(FROST)), 'the forgotten place is in Drive again after waking');
      expect(!(await text()).includes('Unavailable'), 'the page shows the forgotten book again');
      note('forgotten, locked for 2 min, woken: no place in Drive or on the page');
    },
  },
};

async function call(note, resumes) {
  await setSwitch('Resume after a call', resumes);
  await start(LONG);
  await screenOff();
  await playsFor(10 * SECOND);
  const number = '5551234';
  await adb('emu', 'gsm', 'call', number);
  try {
    await until('silence while it rings', 10 * SECOND, async () => !(await native()).sound);
    const rang = await native();
    await sleep(3 * SECOND);
    await adb('emu', 'gsm', 'accept', number);
    await sleep(8 * SECOND);
    const during = await native();
    expect(!during.sound, 'it plays during the call');
    expect(Math.abs(during.offsetMs - rang.offsetMs) <= 500, 'the place moved during the call');
    note(`silent at ${clock(rang.offsetMs)} while it rings and during the call`);
  } finally {
    await adb('emu', 'gsm', 'cancel', number);
  }
  if (resumes) {
    const again = await untilPlaying();
    note(`goes on by itself at ${clock(again.from)}`);
    await playsFor(6 * SECOND);
    await key('MEDIA_PAUSE');
  } else {
    await sleep(8 * SECOND);
    expect((await session())?.state === 'PAUSED', 'it goes on after the call');
    note('stays paused after the call');
  }
  note(await inDrive(LONG, (await untilPaused()).ms));
  if (!resumes) {
    await key('MEDIA_PLAY');
    await untilPlaying();
    await sleep(5 * SECOND);
    await key('MEDIA_PAUSE');
    note(`Play goes on: ${await inDrive(LONG, (await untilPaused()).ms)}`);
  }
}

async function unplug(note, pauses) {
  await setSwitch('Pause when headphones disconnect', pauses);
  await start(LONG);
  await screenOff();
  await playsFor(10 * SECOND);
  // What Android itself sends when headphones are pulled. Only the system may, so this asks as root.
  await shell('su 0 am broadcast -a android.media.AUDIO_BECOMING_NOISY');
  if (!pauses) {
    note(`plays on, ${clock(await playsFor(10 * SECOND))}`);
    await key('MEDIA_PAUSE');
  }
  const { ms } = await untilPaused(5 * SECOND);
  if (pauses) note('paused');
  note(await inDrive(LONG, ms));
}

// ---- running them

const undo = [];

/** Keeps a setting of the phone as it is now, to be put back at the end. */
async function keepSetting(space, name) {
  const was = (await shell(`settings get ${space} ${name}`)).trim();
  undo.push(() => shell(was === 'null' ? `settings delete ${space} ${name}` : `settings put ${space} ${name} ${was}`));
}

async function preparePhone() {
  await keepSetting('system', 'accelerometer_rotation');
  await keepSetting('system', 'user_rotation');
  await keepSetting('secure', 'lock_screen_lock_after_timeout');
  const noLock = (await shell('locksettings get-disabled')).trim() === 'true';
  if (noLock) undo.push(() => shell('locksettings set-disabled true'));
  await shell('settings put system accelerometer_rotation 0; settings put secure lock_screen_lock_after_timeout 0; locksettings set-disabled false');
}

/** An empty app, an empty place list, a connection, and the first start gone through. */
async function fresh() {
  if (!(await library()).some((f) => f.id === FROST.id)) throw new Error('"forget" has taken a book out of this fake Drive: stop it, and run this again');
  await calm();
  await shell(`pm clear ${APP}; pm grant ${APP} android.permission.ACCESS_LOCAL_NETWORK; pm grant ${APP} android.permission.POST_NOTIFICATIONS`);
  for (const file of await appFiles()) await drive(`/${file.id}`, { method: 'DELETE' });
  await fake('replace-file', { fileId: `${LONG.id}-audio`, from: 'demo-frost-audio', times: LONG_COPIES });
  await show();
  await press('Sign in with Google');
  await press('Audiobooks', 30 * SECOND);
  await press('Use “Audiobooks”');
  await press('Go to library', 60 * SECOND);
  await until('the library', 15 * SECOND, () => page(`location.hash === '#/library'`));
}

/** Whatever a check left behind on the phone or in the fake Drive. */
async function calm() {
  await fake('offline', { offline: false });
  await fake('latency', { ms: 0 });
  await airplane(false);
  await shell('dumpsys deviceidle unforce; dumpsys battery reset; settings put system user_rotation 0');
}

/** What the log must not hold. */
function secretsOf(files) {
  const names = files.filter((f) => f.name !== 'cover.png').map((f) => f.name.replace(/\.(m4b|mp3)$/, ''));
  const words = new Set([TOKEN, 'progress/', ...files.map((f) => f.id), ...names, ...names.map((n) => n.replace(/^Book \d+ - /, ''))]);
  return [...words].filter((w) => w.length > 3);
}
const EMAIL = /[\w.+-]+@[a-z\d-]+(?:\.[a-z\d-]+)*\.(?:com|org|net|io|dev|edu)\b/i;

/**
 * Lines of the log that hold one of them, whoever wrote them. An email address counts in the lines of Bard's own
 * processes and in those about Bard: Android's phone service logs addresses of the network.
 */
function leaks(log, secrets) {
  const escaped = secrets.map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const any = new RegExp(`(?<![\\w-])(?:${escaped.join('|')})(?![\\w])`);
  const lines = log.split('\n');
  const own = new Set(lines.flatMap((line) => /Start proc (\d+):(?:io\.github\.vshti|com\.google\.android\.webview)/.exec(line)?.[1] ?? []));
  const isOurs = (line) => own.has(line.split(/\s+/)[2]) || line.includes(APP);
  return lines.filter((line) => any.test(line) || (isOurs(line) && EMAIL.test(line)));
}

async function runCheck(name, check) {
  const lines = [];
  const note = (line) => lines.push(line);
  const logFile = join(LOGS, `${name}.logcat.txt`);
  const watch = new Watch();
  let result = 'PASS';
  let reason = '';
  const fail = (why) => {
    if (result === 'PASS') result = 'FAIL';
    reason = [reason, why].filter(Boolean).join('; ');
  };

  await adb('logcat', '-b', 'all', '-c').catch(() => {});
  const out = openSync(logFile, 'w');
  const logcat = spawn(ADB, ['-s', serial, 'logcat', '-b', 'all', '-v', 'threadtime'], { stdio: ['ignore', out, 'ignore'], windowsHide: true });
  let before = [];
  try {
    await fresh();
    before = await library();
    watch.start();
    await check.run(note, watch);
  } catch (error) {
    if (error instanceof NotRun) [result, reason] = ['NOT RUN', error.message];
    else fail(error.message);
  }
  await calm().catch((error) => fail(`cleaning up: ${error.message}`));
  await watch.stop().catch((error) => fail(`the fake Drive: ${error.message}`));
  await sleep(SECOND);
  logcat.kill();
  closeSync(out);

  for (const wrong of watch.wrong()) fail(wrong);
  const gone = check.removes;
  const kept = (files) => files.filter((f) => !gone || !f.id.startsWith(gone)).map((f) => f.is).join('\n');
  const isSame = kept(before) === kept(await library().catch(() => []));
  if (!isSame) fail('a library file has changed');

  const log = readFileSync(logFile, 'utf8');
  const secrets = secretsOf(before);
  const found = leaks(log, secrets);
  writeFileSync(join(LOGS, `${name}.leaks.txt`), found.join('\n'));
  if (found.length) fail(`the log names a token, title, file id or address in ${found.length} lines (${name}.leaks.txt)`);
  if (log.length < 10_000) fail('the log is nearly empty, so it shows nothing');
  const crashes = log.split('\n').filter((l) => /FATAL EXCEPTION|ANR in/.test(l) && l.includes(APP)).length
    + (new RegExp(`Process: ${APP}`).test(log) ? 1 : 0);
  if (crashes) fail(`Bard crashed or hung (${name}.logcat.txt)`);

  lines.push(
    `${watch.places.length} versions of places came to Drive, the phone's all heard: ${watch.wrong().length ? 'NO' : 'yes'}; library ${isSame ? 'unchanged' : 'CHANGED'}; `
    + `log of ${log.split('\n').length} lines searched for ${secrets.length} words and email addresses: ${found.length} found`,
  );
  writeFileSync(join(LOGS, `${name}.json`), JSON.stringify({ name, result, reason, lines, places: watch.places, samples: watch.samples, heard: watch.heard }, null, 1));
  return { name, title: check.title, result, reason, lines };
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--list')) return Object.entries(CHECKS).forEach(([name, { title }]) => console.log(`${name.padEnd(15)}${title}`));
  const names = args.filter((a) => !a.startsWith('--'));
  const strange = [...names.filter((n) => !Object.hasOwn(CHECKS, n)), ...args.filter((a) => a.startsWith('--') && a !== '--install')];
  if (strange.length) throw new Error(`emulator-check.mjs: no check called ${strange.join(', ')}; --list shows them`);
  mkdirSync(LOGS, { recursive: true });

  const last = (name) => (CHECKS[name].removes ? 1 : 0);
  const chosen = (names.length ? names : Object.keys(CHECKS)).toSorted((a, b) => last(a) - last(b));
  const results = [];
  try {
    const stopDrive = await findFakeDrive();
    if (stopDrive) undo.push(stopDrive);
    const stopEmulator = await findEmulator();
    if (stopEmulator) undo.push(stopEmulator);
    if (args.includes('--install')) {
      const apk = at('../app/build/outputs/apk/demo/debug/app-demo-debug.apk');
      if (!existsSync(apk)) throw new Error('there is no demo APK: run `pnpm run demo-apk` first');
      await adb('install', '-r', '-g', apk);
    }
    if (!(await ask(`pm path ${APP}`)).trim()) throw new Error('the demo app is not on the emulator: use --install');
    await preparePhone();
    for (const name of chosen) {
      const began = Date.now();
      const done = await runCheck(name, CHECKS[name]);
      results.push(done);
      console.log(`${done.result.padEnd(8)}${name}: ${done.title} (${Math.round((Date.now() - began) / SECOND)} s)`);
      if (done.reason) console.log(`        ${done.result === 'FAIL' ? 'because' : 'as'} ${done.reason}`);
      for (const line of done.lines) console.log(`        ${line}`);
    }
  } finally {
    if (forwarded.port) await adb('forward', '--remove', `tcp:${forwarded.port}`).catch(() => {});
    for (const back of undo.reverse()) await Promise.resolve().then(back).catch((error) => console.error(`Not put back: ${error.message}`));
  }
  const count = (result) => results.filter((r) => r.result === result).length;
  console.log(`${count('PASS')} passed, ${count('FAIL')} failed, ${count('NOT RUN')} not run`);
  process.exitCode = count('FAIL') ? 1 : 0;
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});

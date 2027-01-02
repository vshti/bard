/**
 * `node emulator-check.mjs [--install] [--film] [--quick] [--emulators N] [names…]`: drives the demo app on the emulator the way a listener
 * would, and looks at what reaches the fake Drive. Without names it runs every check; `--list` shows them.
 * `--film` records the screen; the film of a check that fails is kept with its log. A picture of that moment always is.
 * `--install` puts the demo APK on the emulator first (`pnpm run demo-apk` builds it). An emulator that this starts
 * itself always gets it: it comes up as it was once saved, with the Bard of that day. `--quick` leaves out the checks
 * that wait for ten minutes or more, and says so at the end.
 *
 * `--emulators N` runs the checks on N emulators at once, each with a fake Drive and a process of this script of its
 * own. A free one takes the next check. The first may use an emulator and a fake Drive that run already, the others
 * never do. With too little free memory there are fewer of them, and it says so. The app has one address for its fake
 * Drive, so each other emulator leads that address to its own.
 *
 * Only ever an emulator: the owner's phone may be plugged in, and every command names the emulator it is for.
 * An emulator and a fake Drive that run already are used and left running; what this starts, it stops. Ctrl-C
 * stops it and puts the phone's settings and home screen back; a second one leaves everything as it is.
 *
 * The app starts empty for each check. Those of the widget put it on the emulator's own home screen, press it there as
 * a finger does, and take it away again, with every other widget of the demo app that is there. While a check runs,
 * this notes where Bard stands, by Android's media session or by Bard itself, and every version of every place in the
 * fake Drive. `emulator-watch.mjs` has the rules for them. Each check ends with Bard on the screen again, as that is
 * when an older place could be written over the last one. After each check: the places are right, no library file has
 * changed, and the phone's log holds no token, title, file id or email address. Every run has a folder in
 * `.superpowers/logs/emulator-check/`.
 */
import { execFile, fork, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { connect, createServer as createPort } from 'node:net';
import { availableParallelism, constants, freemem, homedir, setPriority } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as timer } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { carried, inOrder, optionsOf, Shared } from './emulator-lanes.mjs';
import { bookMsAt, bookMsOf, clock, NEAR_MS, Watch } from './emulator-watch.mjs';

const APP = 'io.github.vshti.bard.demo';
/** The emulator's own home screen. */
const LAUNCHER = 'com.google.android.apps.nexuslauncher';
/** Where the demo app looks for its fake Drive: on the PC, at this port. */
const APP_PORT = 5190;
/** Where it looks for new versions of itself. Nobody is there but in the check of it. */
const UPDATE_PORT = 5191;
/**
 * One of several emulators at once: its `number`, the `port` to start it at (none: it runs already), its fake Drive's
 * `drivePort` and its folder for `logs`. Null in the process that you start.
 */
const LANE = process.env.BARD_EMULATOR_LANE ? JSON.parse(process.env.BARD_EMULATOR_LANE) : null;
const DRIVE_PORT = LANE?.drivePort ?? APP_PORT;
const DRIVE = `http://127.0.0.1:${DRIVE_PORT}`;
const TOKEN = 'demo-token';
/** A key that the fake Drive takes, as it takes any. */
const KEY = { id: '1234-demo.apps.googleusercontent.com', secret: 'GOCSPX-of-the-checks' };
const AVD = process.env.BARD_AVD || 'bard37';
const TILE = `${APP}/io.github.vshti.bard.quick.PlayTile`;
const SECOND = 1_000;
const MINUTE = 60 * SECOND;

const at = (path) => fileURLToPath(new URL(path, import.meta.url));
/** One for each run, so that a second run leaves the logs of a failure alone. */
const LOGS = LANE?.logs ?? join(at('../../../.superpowers/logs/emulator-check/'), new Date().toLocaleString('sv').replace(' ', 'T').replaceAll(':', '-'));
const SDK = process.env.ANDROID_HOME || join(process.env.LOCALAPPDATA ?? '', 'Android', 'Sdk');
const exe = process.platform === 'win32' ? '.exe' : '';
const ADB = join(SDK, 'platform-tools', `adb${exe}`);

/** One file without chapters: the session's title is the book's, and its time is the time in the book. */
const oneFile = (id, title, series) => ({ id, title, series, files: [`${id}-audio`], lengths: [0] });
const LONG = oneFile('demo-ember-1', 'Book 1 - Kindling', 'The Ember Trilogy');
const SHORT = oneFile('demo-ember-3', 'Book 3 - Ash', 'The Ember Trilogy');
const FROST = oneFile('demo-frost', 'Book 1 - Frost', 'Winter Cycle');
const QUIET = oneFile('demo-quiet', 'The Quiet Engine');
/** Of these the session tells only the time in the chapter, so Bard itself is asked. */
const LANTERN = { id: 'demo-lantern-m4b', title: 'The Lantern Road', files: ['demo-lantern-m4b'], lengths: [0], asks: true };
const HARBOUR = { id: 'demo-harbour', title: 'Far Harbour', files: ['demo-harbour-1', 'demo-harbour-2'], lengths: [MINUTE, 3 * MINUTE], asks: true };
/** An ebook with narration. `readTide` fills in the rest, from what Bard has read of it. */
const TIDE = { id: 'demo-tidewater', title: 'Tidewater', files: [], lengths: [], texts: [], spoken: [], asks: true };
/** An ebook without a voice, until a check pairs it with Far Harbour. Then `readTide` fills in the rest. */
const COMPASS = { id: 'demo-paper-compass', title: 'The Paper Compass', files: [], lengths: [], texts: [], spoken: [], asks: true };
const BOOKS = [LONG, SHORT, FROST, QUIET, LANTERN, HARBOUR, TIDE, COMPASS];
/** Where the first chapter of the Lantern book ends. */
const CHAPTER_ENDS_MS = MINUTE;
/** Of the three minutes of the demo file: longer than every wait here. */
const LONG_COPIES = 8;
const LONG_MS = LONG_COPIES * 3 * MINUTE;

class NotRun extends Error {}

function expect(good, what) {
  if (!good) throw new Error(what);
}

/** Ctrl-C ends every wait and every command. */
let halt = new AbortController();
const sleep = (ms) => timer(ms, undefined, { signal: halt.signal });

/** What puts the phone and this PC back as they were, the last thing first. */
const undo = [];
/** The same for what one check has changed. */
const undoCheck = [];

/** Tells what failed. That stays on the list for the next time, so each must be harmless when it is done twice. */
async function putBack(list) {
  const failed = [];
  for (const back of [...list].reverse()) {
    try {
      await back();
      list.splice(list.lastIndexOf(back), 1);
    } catch (error) {
      failed.push(`not put back: ${error.message}`);
    }
  }
  return failed;
}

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
    execFile(file, args, { signal: halt.signal, timeout: ms, maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) =>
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
const key = (name, isHeld = false) => shell(`input keyevent ${isHeld ? '--longpress ' : ''}KEYCODE_${name}`);

async function emulators() {
  const lines = (await run(ADB, ['devices'])).split('\n').map((line) => line.split('\t'));
  return lines.filter(([name, state]) => /^emulator-\d+$/.test(name) && state === 'device').map(([name]) => name);
}

let startedHere = false;
async function findEmulator() {
  // With several, each looks only for its own.
  const mine = LANE?.port ? `emulator-${LANE.port}` : null;
  const known = async () => (await emulators()).filter((name) => !mine || name === mine);
  let running = await known();
  if (mine && running.length) throw new Error(`${mine} runs already`);
  if (running.length === 0) {
    startedHere = true;
    console.log(`Starting the emulator ${AVD}`);
    const args = ['-avd', AVD, '-no-window', '-cores', '2', '-no-boot-anim', '-no-snapshot-save'];
    // Only so can one AVD run more than once. With the Wi-Fi address of another one, it would get no Wi-Fi.
    if (mine) args.push('-read-only', '-port', String(LANE.port), '-wifi-mac-address', `02:15:b2:00:01:${String(LANE.number).padStart(2, '0')}`);
    const child = spawn(join(SDK, 'emulator', `emulator${exe}`), args, { stdio: 'ignore', windowsHide: true });
    child.on('error', (error) => console.error(`The emulator: ${error.message}`));
    undo.push(() => stopEmulator(child));
    if (child.pid) setPriority(child.pid, constants.priority.PRIORITY_BELOW_NORMAL);
    running = await until('the emulator', 5 * MINUTE, async () => {
      if (mine && child.exitCode !== null) throw new Error(`the emulator has ended by itself: does another one of ${AVD} run without -read-only?`);
      const found = await known();
      return found.length ? found : null;
    }, 2 * SECOND);
  }
  const wanted = mine ?? process.env.ANDROID_SERIAL;
  if (wanted && !running.includes(wanted)) throw new Error(`ANDROID_SERIAL is no running emulator: ${running.join(', ')}`);
  if (!wanted && running.length > 1) throw new Error(`More than one emulator: set ANDROID_SERIAL to one of ${running.join(', ')}`);
  const found = wanted || running[0];
  // A phone that is forwarded to a port of this PC can have an emulator's name. It is never chosen, so nothing changes it.
  if ((await run(ADB, ['-s', found, 'shell', 'getprop ro.boot.qemu'])).trim() !== '1') throw new Error(`${found} is no emulator`);
  serial = found;
  await leadToDrive(); // first of all: until then, the address leads to the first emulator's fake Drive
  await untilReady();
  if (DRIVE_PORT !== APP_PORT) await shell(`am force-stop ${APP}`); // the Bard of the saved phone may have asked there
  // The saved phone finds its Wi-Fi anew, and what Bard asks for before that gets no answer.
  if (mine) await until('Wi-Fi on the emulator', MINUTE, async () => (await ask('cmd wifi status')).includes('Wifi is connected to'));
}

/**
 * The app's one address for its fake Drive leads to this lane's: a rule of this emulator's own, which Android forgets
 * when it restarts. The way there stays Android's network, so airplane mode cuts it.
 */
const RULE = `OUTPUT -p tcp -d 10.0.2.2 --dport ${APP_PORT} -j DNAT --to-destination 10.0.2.2:${DRIVE_PORT}`;
const hasRule = async () => DRIVE_PORT === APP_PORT || (await ask(`su 0 iptables -w 5 -t nat -C ${RULE} 2>/dev/null && echo there`)).trim() === 'there';
const NO_RULE = "Bard's address no longer leads to this emulator's own fake Drive";
async function leadToDrive() {
  await until("the way to this emulator's own fake Drive", 5 * MINUTE, async () => {
    if (await hasRule().catch(() => false)) return true;
    await ask(`su 0 iptables -w 5 -t nat -A ${RULE}`).catch(() => {}); // Android may still be starting
    return false;
  });
}

/** It may not have come so far that adb knows it; then its processes are ended. */
async function stopEmulator(child) {
  const gone = () => child.exitCode !== null || child.signalCode !== null;
  if (serial) await adb('emu', 'kill').catch(() => {});
  await until('', 20 * SECOND, gone).catch(() =>
    process.platform === 'win32' ? run('taskkill', ['/PID', String(child.pid), '/T', '/F']) : child.kill());
}
const untilReady = () =>
  until('Android on the emulator', 5 * MINUTE, async () => {
    const out = await ask('getprop sys.boot_completed; dumpsys user').catch(() => '');
    return out.startsWith('1') && out.includes('RUNNING_UNLOCKED');
  }, 2 * SECOND);

/** The book that this opened last. */
let opened = null;

/** Where Bard stands, by Android's media session. For most books this doesn't wake or ask the app. */
async function look() {
  const out = await ask('echo $EPOCHREALTIME; cat /proc/uptime; dumpsys media_session');
  const [epoch, uptime] = out.split('\n', 2).map((line) => Number(line.split(' ')[0]) * SECOND);
  const nothing = { atMs: epoch, state: 'none' };
  const block = out.split(/\n(?= {4}\S)/).find((part) => part.includes(`package=${APP}\n`));
  const found = /state=PlaybackState \{state=(\w+)\(\d+\), position=(-?\d+), .*? speed=([\d.]+), updated=(\d+)/.exec(block ?? '');
  if (!found) return nothing;
  const [state, position, speed, updated] = [found[1], ...found.slice(2).map(Number)];
  const plays = state === 'PLAYING' && speed > 0;
  if (opened?.asks) {
    const { atMs, part, offsetMs, sound } = await native();
    return offsetMs === undefined ? nothing : { atMs, state, plays: plays && sound, speed, bookId: opened.id, ms: bookMsAt(opened, part, offsetMs), from: 0 };
  }
  const title = /description=(.*?), /.exec(block)?.[1];
  // Bard may tell the session anew between the clock and the session: then this look is of that moment, not of the clock's.
  const since = plays ? Math.max(0, uptime - updated) * speed : 0;
  return { atMs: epoch + (plays ? Math.max(0, updated - uptime) : 0), state, plays, speed, bookId: BOOKS.find((book) => book.title === title)?.id, ms: Math.round(position + since), from: position };
}
/** The same, or null when Bard has no session. */
const session = async () => { const s = await look(); return s.state === 'none' ? null : s; };

const isPlaying = (s) => !!s?.plays;
const untilPlaying = (ms = 20 * SECOND) => until('sound', ms, async () => { const s = await session(); return isPlaying(s) ? s : null; });
const untilPaused = (ms = 30 * SECOND) => until('a pause', ms, async () => { const s = await session(); return s?.state === 'PAUSED' ? s : null; });

/** What the native part itself says. This does ask the app, and starts it when it isn't running. */
const native = () => door('status');
/** `DemoDoor` does this, and answers how Bard is then. */
async function door(what) {
  const out = await shell(`echo $EPOCHREALTIME; am broadcast -f 0x10000000 -n ${APP}/io.github.vshti.bard.play.DemoDoor --es do ${what}`);
  const data = /data="(.*)"/.exec(out)?.[1];
  if (!data?.startsWith('{')) throw new Error('the demo door gave no answer');
  return { atMs: Number(out.split('\n', 1)[0]) * SECOND, ...JSON.parse(data) };
}

const pid = async () => (await ask(`pidof ${APP}`)).trim();
const isInFront = async () => new RegExp(`topResumedActivity=.* ${APP}/`).test(await shell('dumpsys activity activities'));
const hasService = async () => (await shell(`dumpsys activity services ${APP}`)).includes('.play.BardService');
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

/** All that the window in front shows, and whose it is; nothing while it moves. This never asks Bard itself. */
async function onScreen() {
  const xml = await ask('uiautomator dump /sdcard/bard-check.xml >/dev/null 2>&1 && cat /sdcard/bard-check.xml; rm -f /sdcard/bard-check.xml');
  return [...xml.matchAll(/<node [^>]*>/g)].map(([node]) => {
    const says = (name) => new RegExp(` ${name}="([^"]*)"`).exec(node)?.[1] ?? '';
    return {
      app: says('package'), id: says('resource-id').split('/').at(-1), text: says('text'), about: says('content-desc'),
      isChecked: says('checked') === 'true', box: says('bounds').match(/-?\d+/g).map(Number),
    };
  });
}
const middle = ([x1, y1, x2, y2]) => `${(x1 + x2) >> 1} ${(y1 + y2) >> 1}`;

async function tapWhere(what, isIt) {
  const { box } = await until(`${what} on the screen`, 30 * SECOND, async () => (await onScreen()).find(isIt));
  await shell(`input tap ${middle(box)}`);
}
/** Taps what the screen itself calls `name`: on the lock screen, that is Android's own player. */
const tapOnScreen = (name) => tapWhere(`"${name}"`, (n) => n.about === name && n.app === 'com.android.systemui');

/** As a listener does in the list of recent apps. */
async function swipeAway() {
  // A slow emulator draws too little of a quick swipe, and its card springs back: then a longer one, further up.
  const swipes = ['540 1200 540 100 150', '540 1700 540 60 500', '540 1700 540 60 1200'];
  let tries = 0;
  await until('Bard gone from the recent apps', MINUTE, async () => {
    await key('APP_SWITCH');
    await sleep(3 * SECOND);
    await shell(`input swipe ${swipes[tries++ % swipes.length]}`);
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

// ---- the widget on the home screen. All of this looks at the launcher, and taps there.

const widgetIds = async () =>
  (await shell('dumpsys appwidget')).split('\nWidgets:')[1].split('\nHosts:')[0].split(/\n(?= {2}\[)/)
    .filter((one) => one.includes(`pkg:${LAUNCHER}}`) && one.includes(`{${APP}/`)).map((one) => /id=(\d+)/.exec(one)[1]);

/** The parts of the widget. Nothing when another window is in front, Bard's own too. */
async function widgetParts() {
  const all = await onScreen();
  return all[0]?.app === LAUNCHER ? all.filter((n) => n.app === APP) : [];
}
/** By the name of its view, or by how what it says of itself begins. */
const partOf = (parts, name) => parts.find((n) => n.id === name) ?? parts.find((n) => n.about.startsWith(name));
/** All of them, once the launcher shows them. */
const untilParts = () =>
  until('the widget on the screen', 30 * SECOND, async () => { const all = await widgetParts(); return partOf(all, 'background') && all; });
const untilWidget = (name, ms = 30 * SECOND) => until(`"${name}" on the widget`, ms, async () => partOf(await widgetParts(), name));

/** The page of the home screen that has the widget: the launcher puts it on the first one with room for it. */
async function goToWidget() {
  await key('HOME');
  await until('the widget on the home screen', MINUTE, async () => {
    for (let page = 1; page <= 3; page++) {
      if ((await widgetParts()).length) return true;
      await shell('input swipe 900 1200 150 1200 200');
    }
    await key('HOME');
    return false;
  });
}

/** With `closed`, Bard's process must be gone at that moment: the same command asks for it, and then doesn't tap. */
async function tapWidget(name, closed = false) {
  const { box } = await untilWidget(name);
  const lives = await ask(`${closed ? `pidof ${APP} || ` : ''}input tap ${middle(box)}`);
  expect(!lives.trim(), `Bard was running before "${name}" on the widget was tapped`);
}

/** Puts one on the home screen: Bard asks for it, and the launcher's own button adds it. Bard is on the screen again then. */
async function placeWidget() {
  if (!undoCheck.includes(removeWidgets)) undoCheck.push(removeWidgets);
  await removeWidgets(); // of a run that was stopped twice
  await openBard(); // only then does the launcher ask
  await door('pin-widget');
  await tapWhere('"Add to home screen"', (n) => n.app === LAUNCHER && n.text === 'Add to home screen');
  await until('the widget', 20 * SECOND, async () => (await widgetIds()).length === 1);
  await openBard();
}
/** Holds the widget, and taps this in the launcher's menu for it. */
async function widgetMenu(name) {
  await goToWidget();
  const spot = middle((await untilWidget('background')).box);
  await shell(`input swipe ${spot} ${spot} 1200`);
  await tapWhere(`"${name}"`, (n) => n.app === LAUNCHER && n.text === name);
}
async function removeWidgets() {
  if (!(await widgetIds()).length) return;
  await wake();
  await shell('wm dismiss-keyguard');
  while ((await widgetIds()).length) {
    const had = (await widgetIds()).length;
    await widgetMenu('Remove');
    // The launcher offers Undo for a few seconds first.
    await until('the widget gone', 30 * SECOND, async () => (await widgetIds()).length < had);
  }
}

/**
 * Bard in the background, and its process ended as Android does it when memory runs out: by this signal, with Bard still
 * in the list of recent apps. `am kill` leaves a paused Bard alone for the ten minutes that its service stays in front.
 */
async function endBard(leave = goToWidget) {
  await leave();
  await until('Bard in the background', 10 * SECOND, async () => !(await isInFront()));
  const lives = await pid();
  if (lives) await ask(`run-as ${APP} kill -9 ${lives}`); // Android may be first
  await until('the end of the process', 10 * SECOND, async () => !(await pid()));
}

/** The last time that Bard asked Android for the sound. A sound too short for the looks shows here too. */
const lastSound = async () =>
  (await shell('dumpsys audio')).split('\n').findLast((line) => line.includes('requestAudioFocus()') && line.includes(`callingPack=${APP} `)) ?? '';

/** The pixels of a part of the screen, once it stands still. */
async function pixels([x1, y1, x2, y2]) {
  const file = join(LOGS, 'screen.raw');
  let last = null;
  return until('the screen at rest', 20 * SECOND, async () => {
    await shell('screencap /sdcard/bard-check.raw');
    await adb('pull', '/sdcard/bard-check.raw', file);
    await shell('rm -f /sdcard/bard-check.raw');
    const raw = readFileSync(file);
    rmSync(file);
    const width = raw.readUInt32LE(0);
    const from = raw.length - width * raw.readUInt32LE(4) * 4; // what comes before them is not the same on every Android
    const rows = [];
    for (let y = y1; y < y2; y++) rows.push(raw.subarray(from + (y * width + x1) * 4, from + (y * width + x2) * 4));
    const now = Buffer.concat(rows);
    const isSame = last?.equals(now);
    last = now;
    return isSame ? now : null;
  });
}

/** The pixels of a part of the widget, from those of the whole. */
function cut(whole, [left, top, right], [x1, y1, x2, y2]) {
  const rows = [];
  for (let y = y1; y < y2; y++) rows.push(whole.subarray(((y - top) * (right - left) + x1 - left) * 4, ((y - top) * (right - left) + x2 - left) * 4));
  return Buffer.concat(rows);
}

/**
 * How the widget looks: all of its pixels, its parts, the colour of the play button beside its icon, and how much of
 * the bar is full, 0 to 1. The bar has another colour from its end on.
 */
async function widgetLook() {
  await goToWidget();
  const { box } = partOf(await untilParts(), 'background');
  const picture = await pixels(box);
  const parts = await untilParts();
  const colours = ([x1, y1, x2, y2], from, to) => {
    const y = (y1 + y2) >> 1;
    return cut(picture, box, [Math.round(x1 + (x2 - x1) * from), y, Math.round(x1 + (x2 - x1) * to), y + 1]).toString('hex').match(/.{8}/g);
  };
  const bar = colours(partOf(parts, 'widget_track').box, 0.01, 1);
  const end = bar.findIndex((colour) => colour !== bar[0]);
  return {
    picture, box, parts, about: partOf(parts, 'background').about, bar: end < 0 ? 1 : end / bar.length,
    // Only the whole cover begins at the edge.
    isFull: partOf(parts, 'widget_cover').box[0] === box[0],
    hasCard: !!partOf(parts, 'widget_card'), hasCircle: !!partOf(parts, 'widget_play_circle'),
    button: colours(partOf(parts, 'widget_play').box, 0.12, 0.13)[0],
  };
}

/** The chapter's name and the top of the cover are left out: the launcher shades what is under the status bar, not always alike. */
const COMPARED = ['widget_book', 'widget_track', 'widget_left', 'widget_back', 'widget_play', 'widget_forward'];
/** Of 255, in each colour: what is left of that shade further down. Another colour of the text or a button is far more. */
const SHADE = 2;

/** What of the widget has another colour in the second look, and by how much. */
const otherColours = (one, two) =>
  COMPARED.flatMap((id) => {
    const [x1, y1, x2, y2] = partOf(one.parts, id).box;
    const a = cut(one.picture, one.box, [x1, y1, x2, y2]);
    const by = [0, -1, 1].map((down) => {
      const b = cut(two.picture, two.box, [x1, y1 + down, x2, y2 + down]);
      return a.reduce((max, value, i) => Math.max(max, Math.abs(value - b[i])), 0);
    });
    const most = Math.min(...by);
    return most > SHADE ? [`${id} by ${most}`] : [];
  });
/** The launcher rounds a place anew after a restart, so that a part can stand a pixel higher. */
const isSamePart = (one, two) =>
  JSON.stringify({ ...one, box: 0 }) === JSON.stringify({ ...two, box: 0 }) && one.box.every((at, i) => Math.abs(at - two.box[i]) <= 1);

/** Opens the widget's settings as a listener does, and taps these there. */
async function setLook(...ids) {
  await widgetMenu('Settings');
  for (const id of ids) {
    await tapWhere(id, (n) => n.app === APP && n.id === id);
    await until(`${id} chosen`, 10 * SECOND, async () => (await onScreen()).some((n) => n.id === id && n.isChecked));
  }
}
const untilSettings = () =>
  until('the settings of the widget', 30 * SECOND, async () => { const all = await onScreen(); return all.some((n) => n.app === APP && n.id === 'widget_done') && all; });
const lookDone = () => tapWhere('Done', (n) => n.app === APP && n.id === 'widget_done');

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
/** The bar at the bottom shows a book's title too, and only opens the player: use its label for that. */
/** `within`: a name can be on the screen twice, as a book's in a sheet over the library. */
async function press(name, ms = 15 * SECOND, within = '') {
  const press = `(() => {
    const name = ${JSON.stringify(name)};
    const all = [...document.querySelectorAll('button, a, [role=button]')].filter((b) => b.getClientRects().length && !b.closest('[inert]') && !b.disabled && (!${JSON.stringify(within)} || b.closest(${JSON.stringify(within)})));
    const called = (b) => [b.getAttribute('aria-label'), !b.matches('.mini-open') && b.innerText.trim()].filter(Boolean);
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

const untilInPlayer = (book) =>
  until(`${book.title} in the player`, 15 * SECOND, () =>
    page(`!!document.querySelector('.app-shell.player-open') && document.querySelector('.player').innerText.includes(${JSON.stringify(book.title)})`));

async function open(book) {
  await go('#/library');
  if (book === FROST) await press('Open series Tales of the North');
  if (book.series && book !== FROST) await press(`Open series ${book.series}`);
  if (book === FROST) await press(book.series);
  await press(book.title);
  await until(`the page of ${book.title}`, 15 * SECOND, () => page(`location.hash === ${JSON.stringify(`#/book/${book.id}`)}`));
  // A finished one begins again by its large button.
  await until('the button that begins it', 15 * SECOND, () => page(`(() => { const b = document.querySelector('.book-start .book-open') ?? document.querySelector('.book-start .primary'); b?.click(); return !!b; })()`));
  opened = book;
  await untilInPlayer(book);
  await sleep(SECOND); // the player takes no press before it has the book's place
}

// ---- an ebook

/** What the page keeps under this key. */
const kept = (key, pick) => page(`new Promise((done, failed) => {
  const asked = indexedDB.open('earmark');
  asked.onerror = () => failed(asked.error);
  asked.onsuccess = () => {
    const db = asked.result;
    const got = db.transaction('kv').objectStore('kv').get(${JSON.stringify(key)});
    got.onerror = () => failed(got.error);
    got.onsuccess = () => { db.close(); done(got.result ? (${pick})(got.result) : null); };
  };
})`);
async function readTide(book = TIDE) {
  const { audio, texts, spoken } = await until('the narration read', 30 * SECOND, () => kept(`ebook/${book.id}/narration`, `(t) => ({
    audio: t.audio.map((a) => [a.path, a.durationMs]), texts: t.chapters.map((c) => c.path),
    spoken: [...t.chapter].map((chapter, i) => ({ chapter, to: t.to[i], file: t.file[i], begin: t.begin[i] })),
  })`));
  const inBook = (path) => `${book.id}!${path}`;
  Object.assign(book, { files: audio.map(([path]) => inBook(path)), lengths: audio.map(([, ms]) => ms), texts: texts.map(inBook), spoken });
}
const isNarrationKnown = () => page(`!!document.querySelector('.tile .ebook-kind svg:nth-of-type(2)')`);
const hasReader = () => page(`!!document.querySelector('.reader .reader-line') && !document.querySelector('.reader').innerText.includes('Opening')`);
/** `as`: Read or Listen, each with a button on its page. */
async function openTide(as) {
  await go('#/library');
  await until('the narration known', 30 * SECOND, isNarrationKnown); // until then there is only Read
  await press(TIDE.title);
  opened = TIDE;
  const isThere = as === 'Read' ? hasReader : () => page(`!!document.querySelector('.app-shell.player-open')`);
  await press(as, 15 * SECOND, '.book-start');
  await until(`${TIDE.title}, to ${as}`, 30 * SECOND, isThere);
  await sleep(SECOND);
  if (as === 'Listen') await readTide();
}
/** Where the page has the book, as a time in its sound. */
const tidePlace = async () => {
  const record = await tideRecord();
  return record && bookMsOf(TIDE, record);
};
/** The later of the stored place and a page that is held until Drive answers. */
async function tideRecord() {
  const pick = (of, at) => `(r) => ({ partFileId: ${of}.partFileId, partOffsetMs: ${of}.partOffsetMs, at: ${at} })`;
  const record = await kept(`progress/${TIDE.id}`, pick('r', 'r.listenedAt ?? r.updatedAt'));
  const held = await kept(`reading-held/${TIDE.id}`, pick('r.place', 'r.at'));
  return held && !(record && Date.parse(record.at) > Date.parse(held.at)) ? held : record;
}
const tidePage = async () => { const r = await tideRecord(); return JSON.stringify(r && [r.partFileId, r.partOffsetMs]); };
async function showTools() {
  if (!(await page(`!!document.querySelector('.reader-tools')?.getClientRects().length`))) await tapPage();
  await until("the reader's buttons", 10 * SECOND, () => page(`!!document.querySelector('.reader-tools')?.getClientRects().length`));
}
const tapPage = () => shell('input tap 540 1200');
/** Android tells once for each app how to leave the full screen, over the page, and takes every key until "Got it". */
async function acceptFullScreen() {
  await sleep(2 * SECOND);
  if (!/mCurrentFocus=.*ImmersiveModeConfirmation/.test(await shell('dumpsys window'))) return;
  // Where its button is differs between versions of Android's image.
  let button;
  await until('"Got it" on the note', 10 * SECOND, async () => (button = (await onScreen()).find(({ text }) => text === 'Got it')));
  await shell(`input tap ${middle(button.box)}`);
  await until('the note about the full screen gone', 6 * SECOND, async () => !/mCurrentFocus=.*ImmersiveModeConfirmation/.test(await shell('dumpsys window')));
}
/** Turns as an e-reader's button does, and gives where the book is then. */
async function turnPages(name, times = 1, isHeld = false) {
  // The first turn would take the buttons away, and Android's note the turns after it.
  if (await page(`!!document.querySelector('.reader-tools')?.getClientRects().length`)) await tapPage();
  await acceptFullScreen();
  const { atMs } = await native();
  const before = await tidePage();
  for (let i = 0; i < times; i++) {
    await key(name, isHeld);
    await sleep(1_500);
  }
  await until('another page', 10 * SECOND, async () => (await tidePage()) !== before);
  const ms = await tidePlace();
  watch.chose(TIDE.id, ms, atMs);
  return ms;
}
/** A chapter from the book's contents. */
async function goToChapter(name) {
  const { atMs } = await native();
  await showTools();
  await press('Contents');
  await press(name);
  await sleep(2 * SECOND);
  watch.chose(TIDE.id, await tidePlace(), atMs);
}
async function speak(ms) {
  await showTools();
  await press('Play narration');
  if (TIDE.files.length === 0) await readTide(); // it is read at the first Play
  const { from, ms: now } = await untilPlaying();
  if (ms !== undefined) expect(Math.abs(now - ms) <= 2 * NEAR_MS, `it speaks from ${clock(now)}, not from ${clock(ms)}`);
  return { from, ms: now };
}
/** The page has gone along with the voice. */
async function onTidePage(ms) {
  let has = null;
  await until('', 20 * SECOND, async () => { has = await tidePlace(); return has !== null && Math.abs(has - ms) <= NEAR_MS; }).catch(() => {
    throw new Error(`the page has ${has === null ? 'no place' : clock(has)}, not ${clock(ms)}`);
  });
  return `the page has ${clock(has)}`;
}

/** From the menu that a long press on its tile opens. */
async function pressInMenu(book, name) {
  await go('#/library');
  // What was pressed before may end only now, and close this menu, too: then it is opened again, as anyone would.
  await until(`"${name}" in its menu`, 20 * SECOND, async () => {
    const isThere = await page(`(() => {
      const tile = [...document.querySelectorAll('.tile')].find((t) => t.ariaLabel.startsWith(${JSON.stringify(book.title)}));
      tile?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      return !!tile;
    })()`);
    return isThere && press(name, 4 * SECOND).then(() => true, () => false);
  });
}

/** Opens Settings, or another page, and sets one of its switches. */
async function setSwitch(label, on, where = '#/settings') {
  await go(where);
  const set = `(() => {
    const row = [...document.querySelectorAll('label')].find((l) => l.innerText.includes(${JSON.stringify(label)}));
    const box = row?.querySelector('input');
    if (!box) return 'none';
    if (box.checked !== ${on}) box.click();
    return box.checked === ${on} ? 'set' : 'not set';
  })()`;
  await until(`the setting "${label}"`, 10 * SECOND, async () => (await page(set)) === 'set');
}

// ---- downloads

/** Loads slowly enough for the checks to act meanwhile. The long book has 23 MB. */
const SLOW = 400_000;
const LONG_BYTES = async () => Number((await library()).find((f) => f.id === `${LONG.id}-audio`).is.match(/"size":"(\d+)"/)[1]);

/** Bytes of the books on the phone, and whether one of them has a file that isn't whole. This doesn't ask Bard. */
async function onPhone() {
  const out = await ask(`run-as ${APP} find no_backup/books -type f -exec stat -c '%s %n' {} + 2>/dev/null`);
  const files = out.trim().split('\n').filter(Boolean).map((line) => line.split(' ')).filter(([, name]) => !name.endsWith('.json'));
  return { bytes: files.reduce((sum, [size]) => sum + Number(size), 0), files: files.length, isWhole: files.length > 0 && files.every(([, name]) => !name.endsWith('.part')) };
}
const untilOnPhone = (what, ms, isIt) => until(what, ms, async () => { const now = await onPhone(); return isIt(now) ? now : null; });
const mb = (bytes) => `${(bytes / 1e6).toFixed(1)} MB`;

/** Asks for the long book in the menu of the player, and waits for its first bytes. */
async function beginDownload(bytesPerSecond = SLOW) {
  await open(LONG);
  await playsFor(4 * SECOND);
  await press('Pause');
  await untilPaused();
  // What was loaded ahead for the sound is not in the way of this.
  // Every file is read from Drive when the check ends, which would take hours at the speed of some.
  undoCheck.push(() => fake('speed', { bytesPerSecond: 0 }));
  await fake('speed', { bytesPerSecond });
  await press('Book menu');
  await press('Download (');
  return untilOnPhone('the first bytes on the phone', 30 * SECOND, ({ bytes }) => bytes > 0);
}

/** Lines about the notification of the download. */
const downloadNotice = async () => (await shell('dumpsys notification --noredact')).split('\n').filter((line) => /android\.(title|text)=.*(Downloading|% *\)?$)/.test(line));

const wifi = (on) => shell(`svc wifi ${on ? 'enable' : 'disable'}`);

// ---- the phone in the hand

/**
 * Says to the emulator's console, one after the other, how the phone is pushed: `[x in m/s², for how long]`. Over adb each
 * would take too long for a shake.
 */
async function pushes(all) {
  const socket = connect(Number(serial.split('-')[1]), '127.0.0.1');
  await new Promise((done, failed) => socket.once('connect', done).once('error', failed));
  socket.on('error', () => {});
  socket.resume();
  const say = (line) => socket.write(`${line}\n`);
  try {
    const token = join(homedir(), '.emulator_console_auth_token');
    if (existsSync(token)) say(`auth ${readFileSync(token, 'utf8').trim()}`);
    await sleep(300);
    for (const [x, ms] of all) {
      say(`sensor set acceleration ${x}:0:9.8`);
      await sleep(ms);
    }
  } finally {
    say('sensor set acceleration 0:0:9.8');
    await sleep(200);
    socket.destroy();
  }
}
/** To and fro for most of a second. */
const shake = () => pushes(Array.from({ length: 6 }, () => [[35, 60], [0, 60]]).flat());

/**
 * How often the phone felt the start of a hard push lately, as Android's own list of the last events of its sensors has
 * it. A slow emulator passes some on in a bunch: as Bard does, this counts only those that are 80 ms apart, and 800 ms at most in all.
 */
async function felt() {
  const lists = (await shell('dumpsys sensorservice')).split(/\n(?=[^\n]*last \d+ events)/);
  writeFileSync(join(LOGS, 'shake.sensors.txt'), lists.slice(1).join('\n'));
  return Math.max(0, ...lists.map((list) => {
    const all = [...list.matchAll(/ts=([\d.]+)[^)]*\)\s*(-?[\d.]+),/g)].map(([, at, x]) => ({ ms: Number(at) * SECOND, hard: Number(x) > 25 }));
    const swings = [];
    for (const [n, { ms, hard }] of all.entries()) if (hard && !all[n - 1]?.hard && !(ms - swings.at(-1) < 80)) swings.push(ms);
    return Math.max(0, ...swings.map((from) => swings.filter((ms) => ms >= from && ms - from <= 800).length));
  }));
}

/**
 * A shake that comes to the phone. The emulator of a busy machine takes several pushes at once, and the phone feels
 * nothing of them: then once more. One that the phone felt and Bard did not is a fault.
 */
async function shakeWell(note) {
  const before = await sleepEnds();
  for (let tries = 1; ; tries++) {
    await shake();
    const swings = await felt();
    await sleep(SECOND);
    if ((await sleepEnds()) !== before) return;
    expect(swings < 4, `the phone felt ${swings} swings, and Bard did nothing`);
    expect(tries < 8, `the emulator passed on no shake in ${tries} tries (shake.sensors.txt)`);
    note(`the phone felt only ${swings} swings of a shake: once more`);
    await sleep(2 * SECOND);
  }
}

const sleepEnds = async () => (await native()).sleepEndsAtMs;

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

async function findFakeDrive() {
  const isThere = () => appFiles().then(() => true, () => false);
  if (await isThere()) {
    if (DRIVE_PORT !== APP_PORT) throw new Error(`something answers at port ${DRIVE_PORT} already`);
    return;
  }
  const web = at('../../web/');
  const log = openSync(join(LOGS, 'fake-drive.log'), 'w');
  const child = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--mode', 'fake-drive', '--port', String(DRIVE_PORT)], { cwd: web, stdio: ['ignore', log, log], windowsHide: true });
  undo.push(() => child.kill());
  closeSync(log);
  await until('the fake Drive', 60 * SECOND, async () => {
    if (child.exitCode !== null) throw new Error('the fake Drive has ended: see fake-drive.log');
    return isThere();
  });
}

/**
 * A PC with Bard: the demo website in a Chrome of this computer, which has books and places of its own, and meets the
 * phone in the phone's Drive.
 */
async function pcWithBard() {
  const web = at('../../web/');
  const site = `http://127.0.0.1:${DRIVE_PORT + 100}`;
  const log = openSync(join(LOGS, 'pc.log'), 'w');
  const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--mode', 'demo', '--host', '127.0.0.1', '--port', String(DRIVE_PORT + 100), '--strictPort'], { cwd: web, stdio: ['ignore', log, log], windowsHide: true });
  undoCheck.push(() => server.kill());
  closeSync(log);
  await until('the website', MINUTE, () => fetch(site).then((answer) => answer.ok, () => false));
  const { chromium } = createRequire(join(web, 'package.json'))('@playwright/test');
  // As the Windows app does: a browser hides the computer's address.
  const browser = await chromium.launch({ channel: 'chrome', args: ['--disable-features=WebRtcHideLocalIpsWithMdns,LocalNetworkAccessChecks,LocalNetworkAccessChecksWebRTC', '--autoplay-policy=no-user-gesture-required'] });
  undoCheck.push(() => browser.close());
  const context = await browser.newContext({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0', viewport: { width: 1280, height: 800 } });
  const cards = async () => (await appFiles()).filter((file) => file.name.startsWith('bardlink-'));
  const boundary = 'of-the-checks';
  await context.exposeFunction('meetAt', async (what, name, body) => {
    const all = await cards();
    if (what === 'list') return all.map((file) => ({ name: file.name, version: file.modifiedTime }));
    const file = all.find((one) => one.name === name);
    if (what === 'get') return file ? { text: await textOf(file.id), version: file.modifiedTime } : null;
    if (what === 'del') return null;
    const headers = { Authorization: 'Bearer check', 'Content-Type': file ? 'application/json' : `multipart/related; boundary=${boundary}` };
    const parts = `--${boundary}\r\nContent-Type: application/json\r\n\r\n${JSON.stringify({ name, parents: ['appDataFolder'] })}\r\n--${boundary}\r\nContent-Type: application/json\r\n\r\n${body}\r\n--${boundary}--`;
    const answer = await fetch(`${DRIVE}/upload/drive/v3/files${file ? `/${file.id}?uploadType=media` : '?uploadType=multipart'}&fields=id,modifiedTime`, { method: file ? 'PATCH' : 'POST', headers, body: file ? body : parts });
    if (!answer.ok) throw new Error(`the fake Drive answers ${answer.status}`);
    return { version: (await answer.json()).modifiedTime };
  });
  const pc = await context.newPage();
  await pc.goto(`${site}/?latency=0#/settings`);
  await pc.getByLabel('Link my devices').check();
  return pc;
}

// ---- what was heard, and what came to Drive

/** Of the check that runs. */
let watch = null;

/** Follows Bard and the places in Drive while a check runs. */
class Follower extends Watch {
  /** Between two looks at the phone. Drive is on this PC, and is always looked at every two seconds. */
  every = 2 * SECOND;
  /** While the phone restarts there is nothing to look at. */
  isAway = false;
  #seen = new Map();
  #stopped = false;

  async start() {
    this.begin(Number(await shell('echo $EPOCHREALTIME')) * SECOND);
    const loop = async (kind, once) => {
      while (!this.#stopped && !halt.signal.aborted) {
        if (!this.isAway) await once().catch(() => { if (!this.isAway) this.missed[kind]++; });
        // `every` can change during the wait.
        for (const from = Date.now(); Date.now() - from < (kind === 'looks' ? this.every : 2 * SECOND) && !this.#stopped;) {
          await sleep(SECOND / 4).catch(() => {});
          if (halt.signal.aborted) return;
        }
      }
    };
    this.running = Promise.all([loop('looks', () => this.lookNow()), loop('drive', () => this.readDrive())]);
  }
  /** The last look is at what is there when the check ends. */
  async stop() {
    this.#stopped = true;
    await this.running;
    await this.lookNow();
    await this.readDrive();
  }
  async lookNow() {
    const now = await look();
    this.look(now.bookId ? now : { atMs: now.atMs, state: 'none' });
  }
  async readDrive() {
    const files = (await appFiles()).filter((file) => file.name.startsWith('progress/'));
    for (const [id, { bookId }] of this.#seen) {
      if (files.some((file) => file.id === id)) continue;
      this.#seen.delete(id);
      this.gone(bookId);
    }
    for (const file of files) {
      if (this.#seen.get(file.id)?.modifiedTime === file.modifiedTime) continue;
      const place = JSON.parse(await textOf(file.id));
      this.#seen.set(file.id, { modifiedTime: file.modifiedTime, bookId: place.bookId });
      this.place(place);
    }
  }
}

/** The book stopped at `ms`. Waits until Drive has that very place, and says both. */
async function inDrive(book, ms, wait = 20 * SECOND) {
  watch.expects(book.id, ms);
  let has = null;
  const isWithin = async (near) => {
    const place = await placeOf(book);
    has = place && place.deviceId !== 'ipad' ? bookMsOf(book, place) : null;
    return has !== null && Math.abs(has - ms) <= near;
  };
  await until('', wait, () => isWithin(SECOND / 4), SECOND).catch(async (error) => {
    if (!halt.signal.aborted && (await isWithin(NEAR_MS))) return;
    throw halt.signal.aborted ? error : new Error(`heard up to ${clock(ms)}, but Drive has ${has === null ? 'nothing from this phone' : clock(has)}`);
  });
  return `heard up to ${clock(ms)}, Drive has ${clock(has)}`;
}

/**
 * How far what was heard may be from the clock. The emulator's sound device gets too little of GitHub's machines when
 * much is drawn: it starts up to a second off, and stops for as long when the home screen comes. Not so on a PC.
 */
const STRAY_MS = process.env.GITHUB_ACTIONS ? 2.5 * SECOND : SECOND;

/** Waits, and fails when it was silent meanwhile. */
async function playsFor(ms, every = 2 * SECOND) {
  const first = await untilPlaying();
  let last = first;
  for (const end = Date.now() + ms; Date.now() < end;) {
    await sleep(Math.min(every, Math.max(1, end - Date.now())));
    last = await session();
    expect(isPlaying(last), `silent after ${clock(ms - (end - Date.now()))}: ${last?.state ?? 'no session'}`);
  }
  const [heard, passed] = [last.ms - first.ms, (last.atMs - first.atMs) * last.speed];
  expect(Math.abs(heard - passed) < STRAY_MS, `${clock(heard)} heard, but there was time for ${clock(passed)}`);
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

/** The book plays, with Bard on screen: a tap on it does that. */
async function start(book) {
  await open(book);
  // The session tells of the book before for a moment longer.
  await until(`the session of ${book.title}`, 15 * SECOND, async () => (await session())?.bookId === book.id);
  return untilPlaying();
}

/** Tapped again after it was paused at `ms`, the book plays on from there, `back` earlier after a longer pause. */
async function tapAgain(book, ms, back = 0) {
  const began = Date.now();
  const { from } = await start(book);
  // The session tells its place anew every three seconds, so a slow look may meet a later one than the first.
  const most = process.env.GITHUB_ACTIONS ? Math.max(NEAR_MS, Date.now() - began) : NEAR_MS;
  expect(from - (ms - back) >= -NEAR_MS && from - (ms - back) <= most, `tapped again it plays from ${clock(from)}, not from ${clock(ms - back)}`);
  await sleep(3 * SECOND);
  await press('Pause');
  return `tapped again it plays from ${clock(from)}: ${await inDrive(book, (await untilPaused()).ms)}`;
}

// ---- the checks

/** Looks are close together again for so long before a pause, as a loss is only seen from the look before it. */
const LAST_MS = 30 * SECOND;

/** Each gets the watch and `note`, for what is worth reading in the result. */
const CHECKS = {
  lock: {
    waits: 10,
    title: 'Locked for 10 minutes while it plays',
    async run(note) {
      await start(LONG);
      await sleep(5 * SECOND);
      await screenOff();
      watch.every = 10 * SECOND;
      const before = watch.places.length;
      await playsFor(10 * MINUTE - LAST_MS, 10 * SECOND);
      watch.every = 2 * SECOND;
      await playsFor(LAST_MS);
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
      note(await tapAgain(LONG, ms));
    },
  },

  'covers-first': {
    title: 'Started anew, Bard shows its books and covers before Drive has answered',
    async run(note) {
      const seen = `(() => {
        const count = (which) => document.querySelectorAll(which).length;
        return { at: Math.round(performance.now()), books: count('.tile'), covers: count('.tile .cover[style*="blob:"], .tile .stack-front[style*="blob:"]') };
      })()`;
      const look = () => page(seen).catch(() => null);
      await until('the covers', MINUTE, async () => (await look())?.covers);
      await sleep(10 * SECOND); // all are there and stored by then; Far Harbour and Loomings have none
      const all = await look();
      expect(all.covers >= all.books - 2, `only ${all.covers} of ${all.books} covers`);
      /** From a cold start: when the page had all books, and when all covers. */
      const startAnew = async (latencyMs, limit) => {
        await fake('latency', { ms: latencyMs });
        await key('HOME');
        await until('Bard in the background', 10 * SECOND, async () => !(await isInFront()));
        await sleep(SECOND);
        await shell(`am force-stop ${APP}`);
        await until('the end of the process', 10 * SECOND, async () => !(await pid()));
        await shell(`am start -n ${APP}/io.github.vshti.bard.bridge.MainActivity`);
        let books = null;
        const covers = await until('all covers', limit, async () => {
          const s = await look();
          if (s?.books) books ??= s.at;
          return s?.covers >= all.covers && s.at;
        }, 50);
        return `books after ${(books / SECOND).toFixed(1)} s, covers after ${(covers / SECOND).toFixed(1)} s`;
      };
      for (const ms of [0, 300, 300, 1000]) note(`Drive takes ${ms} ms: ${await startAnew(ms, MINUTE)}`);
      try {
        note(`Drive takes 25 s: ${await startAnew(25 * SECOND, 20 * SECOND)}`);
      } finally {
        await fake('latency', { ms: 0 }); // what follows asks the fake Drive too
      }
    },
  },

  'find-cover': { title: 'A cover from Open Library, which needs the internet, and no way to paste one', run: findCover },

  'swipe-paused': {
    title: 'Swiped away while it is paused',
    async run(note) {
      await start(LONG);
      await sleep(12 * SECOND);
      await press('Pause');
      const { ms } = await untilPaused();
      await swipeAway();
      await until('the end of the service', 20 * SECOND, async () =>
        !(await session()) && !(await hasService()));
      await until('the end of the notification', 5 * SECOND, async () => !(await shell('dumpsys notification')).includes(`pkg=${APP} `));
      note('session, service and notification gone');
      note(await inDrive(LONG, ms));
      await openBard();
      note(await tapAgain(LONG, ms));
    },
  },

  'kill-playing': {
    title: 'The process killed while it plays, then a headset key',
    async run(note) {
      await start(LONG);
      await screenOff();
      const heard = await playsFor(40 * SECOND);
      watch.mayRepeat(17 * SECOND);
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

  'play-later': { waits: 15, title: 'Paused under the lock with Bard on top, and Play 15 minutes later', run: (note) => playLater(note, false) },
  'kill-later': { waits: 15, title: 'Ended by Android (am kill) 15 minutes after a pause, then Play', run: (note) => playLater(note, true) },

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
      const cooldown = (await shell('settings get system notification_cooldown_enabled')).trim();
      undoCheck.push(() => putSetting('system', 'notification_cooldown_enabled', cooldown));
      undoCheck.push(() => shell(`su 0 content delete --uri content://sms --where "body='check'"`));
      await shell('settings put system notification_cooldown_enabled 0');
      let silent = 0;
      for (const n of [1, 2]) {
        // The app for them may just be starting, and then tells of one without a sound.
        for (let i = 1; (await beeps()) < n; i++) {
          if (i > 3) throw new NotRun(`the emulator made no sound for text message ${n}`);
          await adb('emu', 'sms', 'send', String(sender + 10 * i + n), 'check');
          await until(`sound ${n}`, 20 * SECOND, async () => (await beeps()) >= n, 100).catch((error) => { if (halt.signal.aborted) throw error; });
        }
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
    async run(note) {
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
    waits: 15,
    title: 'Sleep timer of 15 minutes with the screen off',
    async run(note) {
      await start(LONG);
      await press('Sleep timer');
      await press('15 min');
      const set = Date.now();
      await screenOff();
      watch.every = 10 * SECOND;
      await playsFor(14 * MINUTE + 45 * SECOND - LAST_MS, 10 * SECOND);
      watch.every = 2 * SECOND;
      await playsFor(LAST_MS);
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
    async run(note) {
      await start(LANTERN);
      await press('Sleep timer');
      await press('End of chapter');
      await screenOff();
      // A slow emulator has used up some of the chapter by now.
      const { ms: begins } = await untilPlaying();
      await playsFor(CHAPTER_ENDS_MS - 10 * SECOND - begins);
      const { ms } = await untilPaused(30 * SECOND);
      note(`paused at ${clock(ms)}, the chapter ends at ${clock(CHAPTER_ENDS_MS)}`);
      expect(Math.abs(ms - CHAPTER_ENDS_MS) <= SECOND, "that is not the chapter's end");
      note(await inDrive(LANTERN, ms));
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
      await step(`#/book/${LONG.id}`);
      await step('#/series/demo-ember');
      await step('#/library'); // a series goes back to where it was opened
      await step('#/');
      await key('BACK');
      await until('the background', 6 * SECOND, async () => !(await isInFront()));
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

  files: {
    title: 'Locked, from the first file of a book into the second',
    async run(note) {
      await start(HARBOUR);
      await screenOff();
      await playsFor(75 * SECOND);
      await key('MEDIA_PAUSE');
      const { ms } = await untilPaused();
      note(await inDrive(HARBOUR, ms));
      const place = await placeOf(HARBOUR);
      expect(place.partFileId === HARBOUR.files[1], 'the record names the first file');
      expect(Math.abs(place.bookPositionMs - ms) <= NEAR_MS, `the record says ${clock(place.bookPositionMs)} of the book`);
      note(`the record names the second file, ${clock(place.partOffsetMs)} into it, and ${clock(place.bookPositionMs)} of the book`);
      await key('MEDIA_PLAY');
      await playsFor(8 * SECOND);
      await key('MEDIA_PAUSE');
      note(`Play goes on there: ${await inDrive(HARBOUR, (await untilPaused()).ms)}`);
    },
  },

  edges: {
    title: 'Loud scenes calmer, and a series without its opening and credits, with the screen off',
    async run(note) {
      const lengthMs = 3 * MINUTE;
      const goTo = async (ms) => {
        const { atMs } = await session();
        watch.chose(SHORT.id, ms, atMs);
        await page(`(() => {
          const line = document.querySelector('.bp-slider');
          line.value = ${ms / lengthMs};
          for (const type of ['input', 'change']) line.dispatchEvent(new Event(type, { bubbles: true }));
        })()`);
        await until(`the sound at ${clock(ms)}`, 10 * SECOND, async () => { const s = await session(); return isPlaying(s) && Math.abs(s.ms - ms) < 5 * SECOND; });
      };
      const say = async (what) => {
        await press('Book menu');
        await press('Skip opening and credits');
        await press(what);
        await sleep(SECOND);
        await key('BACK');
      };
      await start(SHORT);
      await press('Volume');
      await page(`[...document.querySelectorAll('.vol-boost')].find((l) => l.innerText.includes('Calm loud scenes')).querySelector('input').click()`);
      await sleep(SECOND);
      await key('BACK');
      await goTo(30 * SECOND);
      await say('The story starts here');
      await goTo(140 * SECOND);
      await say('The credits start here');
      await goTo(125 * SECOND);
      await screenOff();
      watch.chose(SHORT.id, lengthMs);
      await playsFor(8 * SECOND);
      await until('the end of the book', 40 * SECOND, async () => !isPlaying(await session()));
      const place = await until('a finished book in Drive', 20 * SECOND, async () => { const p = await placeOf(SHORT); return p?.finished && p; });
      note(`at the credits it goes to its end: Drive has it finished, at ${clock(place.partOffsetMs)}`);
      await show();
      watch.chose(LONG.id, 30 * SECOND);
      const { from } = await start(LONG);
      expect(from >= 28 * SECOND && from <= 45 * SECOND, `the next book begins at ${clock(from)}`);
      await screenOff();
      await playsFor(10 * SECOND);
      await key('MEDIA_PAUSE');
      note(`another book of the series begins at ${clock(from)}: ${await inDrive(LONG, (await untilPaused()).ms)}`);
    },
  },

  speed: {
    title: 'Two minutes locked at speed 1.5',
    async run(note) {
      await start(LONG);
      await press('Speed');
      await press('1.5×');
      await until('speed 1.5', 5 * SECOND, async () => (await session())?.speed === 1.5);
      await screenOff();
      const from = (await session()).ms;
      const to = await playsFor(2 * MINUTE);
      note(`${clock(to - from)} of the book in 2 min`);
      await key('MEDIA_PAUSE');
      const { ms } = await untilPaused();
      note(await inDrive(LONG, ms));
      const place = await placeOf(LONG);
      expect(place.speed === 1.5, `the record says speed ${place.speed}`);
      await show();
      note(await onPage(ms));
    },
  },

  'other-app': {
    title: 'Another app takes the sound for good',
    async run(note) {
      if (!(await ask('pm path com.android.chrome')).trim()) throw new NotRun('there is no Chrome on this emulator');
      const url = await otherSound();
      await start(LONG);
      await playsFor(10 * SECOND);
      await shell(`am start -n com.android.chrome/com.google.android.apps.chrome.Main -a android.intent.action.VIEW -d ${url}`);
      const { ms } = await untilPaused(40 * SECOND);
      const taken = (await shell('dumpsys audio')).match(/Audio Focus stack[^]*?\n\n/)?.[0] ?? '';
      expect(/com\.android\.chrome.*gain: GAIN /.test(taken), 'it was not Chrome that took the sound for good');
      note('Chrome plays, and Bard has paused');
      note(await inDrive(LONG, ms));
      const staysSilent = async (what) => {
        for (const end = Date.now() + 15 * SECOND; Date.now() < end; await sleep(SECOND)) {
          expect(!isPlaying(await session()), `Bard plays by itself ${what}`);
        }
      };
      await staysSilent('while Chrome does');
      await shell('am force-stop com.android.chrome');
      await staysSilent('after Chrome has ended');
      note('stays paused for 15 s beside it, and for 15 s after it has ended');
      await openBard();
      await press('Play');
      const again = await untilPlaying();
      expect(Math.abs(again.from - ms) <= NEAR_MS, `Play goes on from ${clock(again.from)}`);
      await playsFor(5 * SECOND);
      await press('Pause');
      note(`Play goes on from ${clock(again.from)}: ${await inDrive(LONG, (await untilPaused()).ms)}`);
    },
  },

  restart: {
    title: 'The phone restarted after a pause: Play from a headset key, and from Bard',
    async run(note) {
      await start(LONG);
      await screenOff();
      await playsFor(20 * SECOND);
      await key('MEDIA_PAUSE');
      let { ms } = await untilPaused();
      // Longer than the minute after which Play goes back 2 s.
      let rested = Date.now() + 65 * SECOND;
      note(await inDrive(LONG, ms));
      await restart();
      await sleep(Math.max(1, rested - Date.now()));
      // Android asks Bard for its last book, to offer it on the lock screen. That starts the process, and no sound.
      expect(!isPlaying(await session()), 'Bard plays by itself after the restart');
      await key('HEADSETHOOK');
      const again = await untilPlaying(30 * SECOND).catch((error) => { if (halt.signal.aborted) throw error; return null; });
      if (again) {
        expect(Math.abs(again.from - (ms - 2 * SECOND)) <= SECOND, `the key plays from ${clock(again.from)}, not from 2 s before ${clock(ms)}`);
        await playsFor(8 * SECOND);
        await key('HEADSETHOOK');
        ({ ms } = await untilPaused());
        rested = Date.now() + 65 * SECOND;
        note(`after a restart the key plays from ${clock(again.from)}: ${await inDrive(LONG, ms)}`);
        await restart();
      } else {
        note(`after a restart Android starts nothing for the key (${(await ask('settings get secure media_button_receiver')).trim()})`);
      }
      await show();
      await sleep(Math.max(1, rested - Date.now()));
      expect(!isPlaying(await session()), 'Bard plays by itself when it is opened');
      note(`Bard opened after a restart, ${await tapAgain(LONG, ms, 2 * SECOND)}`);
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
    async run(note) {
      await start(LONG);
      await sleep(12 * SECOND);
      await screenOff();
      await sleep(20 * SECOND);
      await key('MEDIA_PAUSE');
      const { ms } = await untilPaused();
      const paused = Date.now();
      note(await inDrive(LONG, ms));
      await sleep(5 * SECOND);
      watch.chose(LONG.id, 300 * SECOND);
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
      watch.chose(LONG.id, ms);
      await press('Undo');
      await until('the place before', 10 * SECOND, async () => { const s = await session(); return s && Math.abs(s.ms - ms) <= 15 * SECOND; });
      // It is silent for a moment while it goes there, and then plays on.
      await until('sound after Undo', 10 * SECOND, async () => isPlaying(await session())).catch(() => press('Play'));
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
      const second = await start(SHORT);
      const one = await until('the first place', 15 * SECOND, async () => { const p = await placeOf(LONG); return p && Math.abs(p.partOffsetMs - before) < 8 * SECOND ? p : null; });
      watch.expects(LONG.id, one.partOffsetMs);
      note(`the first book: playing at ${clock(before)} before the tap, Drive has ${clock(one.partOffsetMs)}`);
      expect(second.from <= SECOND, `the second book begins at ${clock(second.from)}`);
      await screenOff();
      await playsFor(20 * SECOND);
      await key('MEDIA_PAUSE');
      const { ms } = await untilPaused();
      note(`the second book: ${await inDrive(SHORT, ms)}`);
      expect((await placeOf(LONG)).partOffsetMs === one.partOffsetMs, 'the first place has changed');
      await show();
      note(`the first book, ${await tapAgain(LONG, one.partOffsetMs)}`);
    },
  },

  doze: {
    title: 'A place that could not be sent, and the retry job in forced Doze',
    async run(note) {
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

  'widget-closed': {
    title: 'Play and Pause on the widget, with Bard ended by Android',
    async run(note) {
      const { ms } = await pausedBesideWidget(note);
      // Its service stays for ten minutes after a pause, unless Bard is swiped away.
      await swipeAway();
      await until('the end of the service', 20 * SECOND, async () => !(await hasService()));
      await goToWidget();
      await shell(`am kill ${APP}`);
      await until('the end of the process', 10 * SECOND, async () => !(await pid()));
      note(await playsFromWidget(ms, true));
      await untilWidget('Pause');
      await playsFor(8 * SECOND);
      await tapWidget('Pause');
      const after = await untilPaused();
      await untilWidget('Play');
      note(`the button is Pause while it plays, and then Play again: ${await inDrive(LONG, after.ms)}`);
    },
  },

  'widget-back': {
    title: 'Back and Forward on the widget, with Bard ended by Android',
    async run(note) {
      let { ms } = await pausedBesideWidget(note);
      const before = await lastSound();
      for (const [name, seconds] of [['Back', -15], ['Forward', 30]]) {
        await endBard();
        const { about } = await untilWidget(name);
        expect(about === `${name} ${Math.abs(seconds)} seconds`, `the button says "${about}"`);
        ({ partOffsetMs: ms } = await placeOf(LONG));
        const to = ms + seconds * SECOND;
        watch.chose(LONG.id, to);
        await tapWidget(name, true);
        const has = await inDrive(LONG, to);
        const place = await placeOf(LONG);
        expect(Math.abs(place.partOffsetMs - to) <= SECOND / 4, `${about} leads from ${clock(ms)} to ${clock(place.partOffsetMs)}`);
        expect(!(await isInFront()), 'Bard has opened');
        note(`${about}, from ${clock(ms)}: ${has}`);
      }
      await sleep(5 * SECOND);
      expect((await lastSound()) === before && !isPlaying(await session()), 'there was sound');
      note('no sound, and Bard was not opened');
    },
  },

  'widget-late': {
    title: 'The iPad was further on: Back on the widget goes from there, with Bard ended by Android',
    async run(note) {
      const { ms } = await pausedBesideWidget(note);
      const paused = Date.now();
      const before = await lastSound();
      const minutesAt = (at) => `${Math.ceil((LONG_MS - at) / MINUTE)} min left in chapter`;
      await endBard(); // it must not hear of the iPad before the press
      const there = 300 * SECOND;
      watch.chose(LONG.id, there);
      await onIpad(LONG, there);
      await sleep(paused + 65 * SECOND - Date.now());
      const { about } = await untilWidget('background');
      expect(about.endsWith(minutesAt(ms)), `before the press the widget says "${about}"`);

      const to = there - 15 * SECOND;
      watch.chose(LONG.id, to);
      // Bard has 2 s for the look in Drive, and goes from its own place after that: a very slow emulator fails here too.
      await tapWidget('Back 15 seconds', true);
      note(`the iPad was at ${clock(there)}; after Back on the widget: ${await inDrive(LONG, to)}`);
      const { partOffsetMs } = await placeOf(LONG);
      expect(Math.abs(partOffsetMs - to) <= SECOND / 4, `Drive has ${clock(partOffsetMs)}`);
      const { savedMs } = await native();
      expect(Math.abs(savedMs - to) <= SECOND / 4, `the phone itself has ${clock(savedMs)}`);
      await until(`"${minutesAt(to)}" on the widget`, 10 * SECOND, async () => partOf(await widgetParts(), 'background')?.about.endsWith(minutesAt(to)));
      await sleep(5 * SECOND);
      expect((await lastSound()) === before && !isPlaying(await session()), 'there was sound');
      expect(!(await isInFront()), 'Bard has opened');
      note(`the phone has ${clock(savedMs)} too, and the widget "${minutesAt(to)}"; no sound, and Bard was not opened`);

      note(await playsFromWidget(to));
      await playsFor(8 * SECOND);
      await tapWidget('Pause');
      note(await inDrive(LONG, (await untilPaused()).ms));
    },
  },

  'widget-empty': {
    title: 'The widget without a book, and after signing out',
    async run(note) {
      await placeWidget();
      note(`nothing opened yet: ${await tapEmpty()}`);

      const { ms } = await pausedFor(LONG);
      note(await inDrive(LONG, ms));
      await goToWidget();
      const { about } = await until('the book on the widget', 30 * SECOND, async () => {
        const all = partOf(await widgetParts(), 'background');
        return all?.about.includes(LONG.title) && all;
      });
      await openBard();
      await go('#/settings');
      await page('window.confirm = () => true; 1');
      await press('Sign out');
      await until('the first start', 20 * SECOND, () => page(`location.hash.startsWith('#/setup')`));
      await goToWidget();
      await untilWidget('Nothing playing yet', 10 * SECOND);
      note(`"${about}" until signing out`);
      note(`signed out: ${await tapEmpty()}`);
    },
  },

  'own-key': {
    title: 'From the sign-in of before 2027 to a key of their own: books, place and downloads stay, and the key is locked',
    async run(note) {
      await beginDownload(0);
      const { bytes } = await untilOnPhone('the book on the phone', 2 * MINUTE, ({ isWhole }) => isWhole);
      const { ms } = await pausedFor(LONG);
      note(await inDrive(LONG, ms));
      await endBard(async () => { await key('HOME'); await sleep(3 * SECOND); });
      // As an older Bard has left the phone.
      await ask(`run-as ${APP} rm no_backup/google-key; run-as ${APP} sed -i '/name="own"/d' shared_prefs/sign-in.xml`);
      const signs = () => ask(`run-as ${APP} cat shared_prefs/sign-in.xml`);
      expect(/signedOut" value="false"/.test(await signs()) && !/own/.test(await signs()), `the phone isn't as before: ${await signs()}`);
      await show();
      await until('the question for the key', 30 * SECOND, async () => (await text()).includes('Bard now signs in with your own Google key'));
      await start(LONG);
      await playsFor(5 * SECOND);
      await key('MEDIA_PAUSE');
      const { ms: later } = await untilPaused();
      note(`without a key it goes on as before: ${await inDrive(LONG, later)}`);
      // As Bard's website hands it over, after the camera found the code of another device.
      await ask('am start -a android.intent.action.VIEW -d bard://setup/a.123456789012-handedover.GOCSPX-handed-over');
      await until('the key from the website', 15 * SECOND, async () => (await page(`document.querySelector('.setup-screen input')?.value`)) === '123456789012-handedover.apps.googleusercontent.com');
      expect(!(await page('location.href')).includes('handed'), 'the key stays in the address');
      note('a key that the website hands over is filled in');
      await go('#/');
      await press('Add key');
      await page(`document.querySelectorAll('.setup-screen input').forEach((i) => { i.value = ''; i.dispatchEvent(new Event('input')); })`);
      await signIn();
      await until('no more question', 15 * SECOND, async () => !(await text()).includes('with your own Google key'));
      expect((await page('location.hash')).replace('#/', '') === '', 'Bard asks for the folder again');
      const file = Buffer.from(await ask(`run-as ${APP} cat no_backup/google-key | base64`), 'base64');
      expect(file.length > KEY.secret.length && !file.includes(KEY.secret) && !file.includes('demo-refresh'), 'the key lies open on the phone');
      const has = await onPhone();
      expect(has.isWhole && has.bytes === bytes, `the download is not as it was: ${mb(has.bytes)} of ${mb(bytes)}`);
      const { from } = await start(LONG);
      expect(Math.abs(from - later) <= NEAR_MS, `it plays from ${clock(from)}, not from ${clock(later)}`);
      await playsFor(5 * SECOND);
      await key('MEDIA_PAUSE');
      const { ms: last } = await untilPaused();
      note(`with the key: ${await inDrive(LONG, last)}`);
      await endBard(async () => { await key('HOME'); await sleep(3 * SECOND); });
      await show();
      await until('still signed in', 20 * SECOND, async () => !(await page('location.hash')).includes('setup') && (await text()).includes(LONG.title));
      note(`${mb(bytes)} of downloads stayed, and a new start needs no sign-in`);
    },
  },

  link: {
    title: 'Linked with a PC: a book goes on at the phone, and with the phone locked at the PC again, at the same moment',
    async run(note) {
      await setSwitch('Link my devices', true);
      const pc = await pcWithBard();
      await until('the PC in the list', MINUTE, async () => (await text()).includes('Your PC'));
      note('the two found each other');
      await go('#/library');
      await pc.evaluate((id) => { location.hash = `#/book/${id}`; }, LONG.id);
      await pc.locator('.under').getByRole('button', { name: /^(Play|Continue|Resume|Listen|Start)/ }).first().click();
      await until('the offer on the phone', 30 * SECOND, async () => (await text()).includes(`Your PC is playing “${LONG.title}”`));
      await sleep(6 * SECOND);
      const { atMs } = watch.looks.at(-1); // nothing has played here yet
      await press('Carry on here');
      const { from } = await untilPlaying();
      const pcMs = () => pc.evaluate(() => window.__demo.player.where().offsetMs);
      const stopped = await pcMs();
      expect(Math.abs(from - stopped) <= NEAR_MS, `the phone plays from ${clock(from)}, but the PC was at ${clock(stopped)}`);
      watch.chose(LONG.id, stopped, atMs);
      await until('the PC paused', 5 * SECOND, async () => (await pc.locator('.carry-bar').count()) === 1);
      note(`the PC stopped at ${clock(stopped)}, and the phone plays from there`);
      await screenOff();
      const gone = await playsFor(45 * SECOND);
      await pc.locator('.carry-bar').getByRole('button', { name: 'Carry on here' }).click();
      const { ms } = await untilPaused(10 * SECOND);
      expect(ms >= gone - SECOND, `the phone paused at ${clock(ms)}, before ${clock(gone)}`);
      await until('sound on the PC', 20 * SECOND, async () => (await pcMs()) > ms + SECOND);
      const on = await pcMs();
      expect(on < ms + 20 * SECOND, `the PC plays at ${clock(on)}, but the phone stopped at ${clock(ms)}`);
      note(`with the phone locked, the PC goes on from ${clock(ms)}; ${await inDrive(LONG, ms)}`);
      await show();
      note(await onPage(ms));
    },
  },

  'widget-tap': {
    title: 'A tap on the widget opens the player, paused: Bard in the background, and ended by Android',
    async run(note) {
      const { ms } = await pausedBesideWidget(note);
      const before = await lastSound();
      for (const [closed, part] of [[false, 'widget_cover'], [true, 'widget_chapter']]) {
        await go('#/');
        await until('the player closed', 10 * SECOND, () => page(`!document.querySelector('.app-shell.player-open')`));
        if (closed) await endBard();
        else await goToWidget();
        await tapWidget(part, closed);
        await until('Bard on the screen', 30 * SECOND, isInFront);
        await until('the page', 30 * SECOND, () => page('document.querySelector("main") ? 1 : 0').catch(() => 0));
        await untilInPlayer(LONG);
        const shows = await onPage(ms);
        await sleep(5 * SECOND);
        expect((await lastSound()) === before && !isPlaying(await session()), 'the tap made it play');
        note(`${closed ? 'ended by Android' : 'in the background'}, a tap on ${part} opens the player, paused: ${shows}`);
      }
      note(await inDrive(LONG, ms));
    },
  },

  'widget-look': {
    title: "The widget's settings: the cover's colours, no background with each play button, and the whole cover again",
    async run(note) {
      await pausedBesideWidget(note);
      const first = await widgetLook();
      await shot('widget-look-first');
      expect(first.isFull && first.hasCircle, 'it has not the whole cover or no play button to begin with');
      await setLook('widget_background_none', 'widget_button_clear');
      await key('BACK');
      expect((await widgetLook()).picture.equals(first.picture), 'Back out of the settings has changed the widget');
      await widgetMenu('Settings');
      expect((await untilSettings()).some((n) => n.id === 'widget_background_full' && n.isChecked), 'Back out of the settings has kept the choice');
      await key('BACK');
      note('Back out of the settings changes nothing');

      let colour; // of the play button on the cover's colours
      const styles = [
        ['Colours from the cover', ['widget_background_cover'], (now) => now.hasCard && !now.isFull && now.hasCircle && (colour = now.button)],
        ['None, Coloured', ['widget_background_none', 'widget_button_cover'], (now) => !now.hasCard && now.hasCircle && now.button === colour],
        ['None, Muted', ['widget_background_none', 'widget_button_muted'], (now) => !now.hasCard && now.hasCircle && now.button !== colour],
        ['None, Icon only', ['widget_background_none', 'widget_button_clear'], (now) => !now.hasCard && !now.hasCircle],
        ['Whole cover', ['widget_background_full'], (now) => now.isFull && now.hasCircle && now.button === first.button],
      ];
      for (const [name, ids, isRight] of styles) {
        await setLook(...ids);
        await lookDone();
        await until(`"${name}" on the widget`, MINUTE, async () => isRight(await widgetLook()));
        await shot(`widget-look-${ids.at(-1)}`);
        await tapWidget('Play');
        await untilPlaying();
        await sleep(3 * SECOND);
        await tapWidget('Pause');
        note(`"${name}" is on the widget, and Play and Pause work: ${await inDrive(LONG, (await untilPaused()).ms)}`);
      }
    },
  },

  'widget-shapes': {
    title: 'A tall cover on the widget: whole at the side, filled from its top where it is behind the button, and a square for the lock screen',
    async run(note) {
      await pausedBesideWidget(note);
      const shapes = await door('widget-shapes');
      for (const size of ['179x196', '179x400', '364x196', '364x96', '179x96']) {
        const png = await ask(`run-as ${APP} base64 files/widget-${size}.png`);
        writeFileSync(join(LOGS, `widget-shapes-${size}.png`), Buffer.from(png, 'base64'));
      }
      const beside = 'green blue red other'; // top, bottom, just before its edge, just after it
      const expected = { own: '341x512', square: '512x512', '179x196': 'green green green', '179x400': 'green green red', '364x196': beside, '364x96': beside, '179x96': beside };
      for (const [what, right] of Object.entries(expected)) expect(shapes[what] === right, `${what}: "${shapes[what]}", not "${right}"`);
      await goToWidget();
      await until('the tall cover on the widget itself', MINUTE, async () => {
        const parts = await widgetParts();
        const [x1, y1, x2, y2] = partOf(parts, 'widget_cover')?.box ?? [0, 0, 1, 1];
        return Math.abs((x2 - x1) / (y2 - y1) - 2 / 3) < 0.03;
      });
      await shot('widget-shapes');
      note('4 x 2, 4 x 1 and 2 x 1 show it whole, 2 x 2 from its top; the lock screen gets it in a square');
    },
  },

  'widget-restart': {
    title: 'The phone restarted: the widget shows its book, place and look, and Play works',
    async run(note) {
      // Far enough in for the bar and the minutes to tell something.
      watch.chose(LONG.id, 600 * SECOND);
      await onIpad(LONG, 600 * SECOND);
      const { ms } = await pausedBesideWidget(note);
      await setLook('widget_background_cover');
      await lookDone();
      const { button } = await until('the colours of the cover', MINUTE, async () => { const now = await widgetLook(); return !now.isFull && now; });
      await setLook('widget_background_none', 'widget_button_muted');
      await lookDone();
      const isRight = (now) => {
        expect(!now.hasCard && now.hasCircle && now.button !== button, 'the widget has not the look that was chosen');
        expect(now.about === `${LONG.title}. ${LONG.title}. ${Math.ceil((LONG_MS - ms) / MINUTE)} min left in chapter`, `at ${clock(ms)} the widget says "${now.about}"`);
        expect(Math.abs(now.bar - ms / LONG_MS) < 0.02, `at ${clock(ms)} the bar is ${Math.round(now.bar * 100)} % full`);
        return `"${now.about}", with the bar ${Math.round(now.bar * 100)} % full`;
      };
      await until('no background', MINUTE, async () => !(await widgetLook()).hasCard);
      await shot('widget-restart-before');
      const before = await widgetLook();
      note(`before: ${isRight(before)}`);
      await restart();
      await wake();
      await shell('wm dismiss-keyguard');
      await goToWidget();
      // Until Bard has drawn it, the launcher shows how a new one begins.
      await untilWidget('widget_play', MINUTE);
      const after = await widgetLook();
      await shot('widget-restart-after');
      note(`after, with Bard not opened: ${isRight(after)}`);
      const changed = before.parts.flatMap((part, i) => (after.parts[i] && isSamePart(part, after.parts[i]) ? [] : [JSON.stringify([part, after.parts[i]])]));
      expect(!changed.length && after.parts.length === before.parts.length, `the widget has other parts after the restart: ${changed.join(', ')}`);
      const others = otherColours(before, after);
      expect(!others.length, `other colours after the restart: ${others.join(', ')}`);
      note(await playsFromWidget(ms));
      await sleep(8 * SECOND);
      await tapWidget('Pause');
      note(await inDrive(LONG, (await untilPaused()).ms));
    },
  },

  download: {
    title: 'A download with Bard swiped away, then played in airplane mode under the lock',
    async run(note) {
      await beginDownload(1_000_000);
      expect((await downloadNotice()).some((line) => line.includes(LONG.title)), 'there is no notification of the download');
      await swipeAway();
      const away = await onPhone();
      expect(!away.isWhole, 'it was there before Bard was swiped away: this shows nothing');
      const { bytes } = await untilOnPhone('the book on the phone', 2 * MINUTE, ({ isWhole }) => isWhole);
      expect(bytes === (await LONG_BYTES()), `${mb(bytes)} on the phone, not the whole book`);
      note(`${mb(away.bytes)} when Bard was swiped away, all ${mb(bytes)} later`);
      await until('the notification gone', 10 * SECOND, async () => !(await downloadNotice()).length);
      await until('the end of the job', 10 * SECOND, async () => !/DownloadJob/.test(await shell(`dumpsys jobscheduler ${APP} | grep -A3 'JOB #' || true`)));
      await shell(`am kill ${APP}`);
      await airplane(true);
      await show();
      await go('#/downloads');
      await until('the book on the Downloads screen', 15 * SECOND, async () => (await text()).includes(`${LONG.title} ${mb(bytes).replace('.0 ', ' ')}`));
      const { from } = await start(LONG);
      await screenOff();
      // More than the player loads ahead, and nothing of it can come from Drive.
      note(`offline it plays from ${clock(from)} to ${clock(await playsFor(MINUTE))}`);
      await key('HEADSETHOOK');
      const { ms } = await untilPaused();
      await airplane(false);
      note(`back online: ${await inDrive(LONG, ms, 5 * MINUTE)}`);
      await show();
      note(await onPage(ms));
    },
  },

  'download-killed': {
    title: 'The process killed in the middle of a download, which goes on from there',
    async run(note) {
      await beginDownload();
      await untilOnPhone('some of the book', MINUTE, ({ bytes }) => bytes > 4_000_000);
      // Android ends what was left a while ago, not what is still going off the screen.
      await endBard(async () => { await key('HOME'); await sleep(3 * SECOND); });
      const had = await onPhone();
      expect(had.bytes > 4_000_000 && !had.isWhole, `${mb(had.bytes)} on the phone after the kill`);
      const killed = Date.now();
      let least = had.bytes;
      await untilOnPhone('more of it', 4 * MINUTE, ({ bytes }) => { least = Math.min(least, bytes); return bytes > had.bytes; });
      note(`killed at ${mb(had.bytes)}; it goes on by itself ${clock(Date.now() - killed)} later`);
      const { bytes } = await untilOnPhone('the book on the phone', 2 * MINUTE, (now) => { least = Math.min(least, now.bytes); return now.isWhole; });
      expect(least === had.bytes, `it started over: ${mb(least)} at one time`);
      expect(bytes === (await LONG_BYTES()), `${mb(bytes)} on the phone, not the whole book`);
      await show();
      await go('#/downloads');
      await until('the book on the Downloads screen', 15 * SECOND, async () => (await text()).includes(`${LONG.title} ${mb(bytes).replace('.0 ', ' ')}`));
    },
  },

  'download-wifi': {
    title: 'Without Wi-Fi a download waits, until it is back or mobile data is allowed',
    async run(note) {
      await beginDownload();
      undoCheck.push(() => wifi(true));
      const stands = async () => {
        await go('#/downloads');
        await until('"Waiting for Wi-Fi"', 30 * SECOND, async () => (await text()).includes('Waiting for Wi-Fi'));
        await sleep(2 * SECOND);
        const { bytes } = await onPhone();
        await sleep(15 * SECOND);
        expect((await onPhone()).bytes === bytes, 'it loads over mobile data');
        return bytes;
      };
      await wifi(false);
      const { bytes: atOnce } = await onPhone();
      // Or this would only show that there is no connection at all.
      await until('mobile data that reaches Drive', MINUTE, () => page(`fetch('http://10.0.2.2:${APP_PORT}/drive/v3/files').then((r) => r.status === 401, () => false)`));
      const first = await stands();
      expect(first <= atOnce + SLOW, `${mb(first - atOnce)} came after Wi-Fi was gone`);
      note(`Wi-Fi off, mobile data on: it stands at ${mb(first)}, and says what it waits for`);
      await wifi(true);
      const back = Date.now();
      await untilOnPhone('more of it over Wi-Fi', 3 * MINUTE, ({ bytes }) => bytes > first);
      note(`Wi-Fi back: it goes on ${clock(Date.now() - back)} later`);
      await wifi(false);
      const second = await stands();
      await setSwitch('Download on Wi-Fi only', false);
      const { bytes } = await untilOnPhone('the book over mobile data', 3 * MINUTE, ({ isWhole }) => isWhole);
      note(`from ${mb(second)} to all ${mb(bytes)} over mobile data, once that is allowed`);
      await wifi(true);
    },
  },

  'download-itself': {
    title: 'The book under way downloads by itself, only over Wi-Fi, also where others may use mobile data',
    async run(note) {
      await open(LONG);
      await playsFor(25 * SECOND); // more than a hundredth of it: less counts as only tried
      await press('Pause');
      await untilPaused();
      await setSwitch('Download on Wi-Fi only', false);
      undoCheck.push(() => wifi(true));
      await wifi(false);
      await until('mobile data that reaches Drive', MINUTE, () => page(`fetch('http://10.0.2.2:${APP_PORT}/drive/v3/files').then((r) => r.status === 401, () => false)`));
      await setSwitch('in the middle of', true, '#/downloads');
      await until('"Waiting for Wi-Fi"', 30 * SECOND, async () => (await text()).includes('Waiting for Wi-Fi'));
      await sleep(10 * SECOND);
      const { bytes: before } = await onPhone();
      expect(before === 0, `${mb(before)} came over mobile data`);
      note('Wi-Fi off, mobile data allowed for downloads: it waits for Wi-Fi');
      await wifi(true);
      const { bytes } = await untilOnPhone('the book over Wi-Fi', 3 * MINUTE, ({ isWhole }) => isWhole);
      await until('the book on the Downloads screen', 15 * SECOND, async () => (await text()).includes(`${LONG.title} Added by Bard`));
      note(`Wi-Fi back: all ${mb(bytes)} are there, and it says that Bard added it`);
    },
  },

  'ebook-listen': {
    folder: 'Ebooks',
    title: 'An ebook heard under the lock, from one of its sounds into the next, then read',
    async run(note) {
      await openTide('Listen');
      await untilPlaying();
      await screenOff();
      await playsFor(20 * SECOND);
      await key('HEADSETHOOK');
      let { ms } = await untilPaused();
      note(await inDrive(TIDE, ms));
      await show();
      await press('Read');
      await until('the page', 20 * SECOND, hasReader);
      note(await onTidePage(ms));
      const again = await speak(ms);
      note(`on the page it speaks from ${clock(again.ms)}`);
      await sleep(4 * SECOND);
      await press('Pause narration');
      await untilPaused();
      // The last page before a chapter that is read aloud: its last words, and then the next sound.
      await goToChapter('Fog');
      ms = await turnPages('PAGE_UP');
      for (let i = 0; i < 2 && ms >= TIDE.lengths[0]; i++) ms = await turnPages('PAGE_UP');
      expect(ms < TIDE.lengths[0], `the page before the second chapter is at ${clock(ms)}`);
      await speak(ms);
      await screenOff();
      const heard = await playsFor(TIDE.lengths[0] - ms + 10 * SECOND);
      expect(heard > TIDE.lengths[0], `only up to ${clock(heard)}`);
      note(`from ${clock(ms)} into the second sound without a gap`);
      await key('HEADSETHOOK');
      ({ ms } = await untilPaused());
      note(await inDrive(TIDE, ms));
      await show();
      note(await onTidePage(ms));
    },
  },

  'ebook-said': {
    folder: 'Ebooks',
    title: 'A sentence said again, from a paused and a playing ebook, which stays where it is',
    async run(note) {
      await openTide('Listen');
      await untilPlaying();
      await sleep(15 * SECOND);
      await press('Pause');
      const { ms } = await untilPaused();
      await press('What did they just say?');
      const count = () => page(`document.querySelectorAll('.just-said .said').length`);
      await until('the sentences', 20 * SECOND, async () => (await count()) > 1);
      const isSaying = () => page(`!!document.querySelector('.just-said .saying')`);
      const tap = () => page(`document.querySelector('.just-said .said').click()`);
      const say = async (when) => {
        await tap();
        const began = Date.now();
        await until(`a sentence said while ${when}`, 5 * SECOND, isSaying);
        await until('its end', 30 * SECOND, async () => !(await isSaying()));
        expect(!(await text()).includes("can't be played"), 'Bard says that it could not be played');
        expect(Date.now() - began > 700, `it was over after ${Date.now() - began} ms`);
        return untilPaused();
      };
      const after = await say('paused');
      expect(Math.abs(after.ms - ms) < 50, `the book went from ${clock(ms)} to ${clock(after.ms)}`);
      note(`paused at ${clock(ms)}, and still there after a sentence`);
      await key('MEDIA_PLAY');
      await untilPlaying();
      await sleep(6 * SECOND);
      const stopped = await say('playing');
      expect(stopped.ms > ms, `the book is at ${clock(stopped.ms)}`);
      await sleep(3 * SECOND);
      expect(!isPlaying(await session()), 'the book plays again by itself');
      note(await inDrive(TIDE, (await untilPaused()).ms));
    },
  },

  'ebook-killed': {
    folder: 'Ebooks',
    title: 'The process killed while it reads an ebook aloud, then a headset key',
    async run(note) {
      await openTide('Read');
      await speak();
      await screenOff();
      const heard = await playsFor(25 * SECOND);
      watch.mayRepeat(17 * SECOND);
      await shell(`run-as ${APP} kill -9 ${await pid()}`);
      await until('the end of the process', 5 * SECOND, async () => !(await pid()));
      await sleep(2 * SECOND);
      await key('HEADSETHOOK');
      const again = await untilPlaying();
      note(`killed at about ${clock(heard)}, the key plays from ${clock(again.ms)}`);
      expect(again.ms >= heard - 17 * SECOND && again.ms <= heard + 2 * NEAR_MS, 'more than the 15 s between two saves is lost');
      await sleep(8 * SECOND);
      await key('HEADSETHOOK');
      const { ms } = await untilPaused();
      note(await inDrive(TIDE, ms));
      await show();
      await openTide('Read');
      note(await onTidePage(ms));
    },
  },

  'ebook-page': {
    folder: 'Ebooks',
    title: 'Pages turned after the voice, then a headset key: it speaks from the page',
    async run(note) {
      await openTide('Read');
      await speak();
      await sleep(5 * SECOND);
      await press('Pause narration');
      const { ms: spoken } = await untilPaused();
      const ms = await turnPages('PAGE_DOWN', 3);
      expect(ms > spoken + NEAR_MS, `three pages on from ${clock(spoken)} is ${clock(ms)}`);
      await key('HOME');
      note(`the page is Drive's place: ${await inDrive(TIDE, ms)}`);
      await sleep(3 * SECOND);
      note(`with Bard away still so: ${await inDrive(TIDE, ms)}`);
      await show();
      await sleep(5 * SECOND);
      await key('HOME');
      await sleep(5 * SECOND);
      await key('HEADSETHOOK');
      const { ms: from } = await untilPlaying();
      expect(Math.abs(from - ms) <= 2 * NEAR_MS, `it speaks from ${clock(from)}, not from the page at ${clock(ms)}`);
      note(`the key speaks from ${clock(from)}`);
      await playsFor(30 * SECOND);
      await key('HEADSETHOOK');
      const { ms: end } = await untilPaused();
      note(await inDrive(TIDE, end));
      await show();
      note(await onTidePage(end));
    },
  },

  'e-ink-keys': {
    folder: 'Ebooks',
    title: 'The e-ink mode: volume keys turn pages, one for each press and more while held, and set the volume in the player',
    async run(note) {
      const volume = async () => Number((await shell('cmd media_session volume --stream 3 --get')).match(/volume is (\d+)/)[1]);
      expect(!(await page(`document.documentElement.classList.contains('e-ink')`)), 'the mode is on, on a device that is no e-reader');
      await setSwitch('E-ink screen', true);
      try {
        // Android draws its clock and battery dark where Bard says that what lies under them is light.
        const darkIcons = async () => {
          const windows = (await shell('dumpsys window windows')).split(/\n(?=\s*Window #\d+ )/);
          const bard = windows.find((w) => w.split('\n')[0].includes(`${APP}/`));
          expect(bard, "no window of Bard in Android's list");
          return bard.includes('LIGHT_STATUS_BARS');
        };
        await until('dark icons over white', 5 * SECOND, darkIcons);
        await sleep(2 * SECOND);
        await shot('e-ink-black-on-white');
        await setSwitch('White on black', true);
        await until('light icons over black', 5 * SECOND, async () => !(await darkIcons()));
        await shot('e-ink-white-on-black');
        await setSwitch('White on black', false);
        await until('dark icons over white again', 5 * SECOND, darkIcons);
        await openTide('Read');
        await speak();
        await sleep(3 * SECOND);
        await press('Pause narration');
        await untilPaused();
        const loud = await volume();
        const start = await turnPages('VOLUME_DOWN');
        const on = await turnPages('VOLUME_DOWN');
        expect(on > start, `a page on from ${clock(start)} is ${clock(on)}`);
        const back = await turnPages('VOLUME_UP');
        expect(back === start, `a page back from ${clock(on)} is ${clock(back)}, not ${clock(start)}`);
        const held = await turnPages('VOLUME_DOWN', 1, true);
        expect(held === on, `a slow press goes to ${clock(held)}, not one page on to ${clock(on)}`);
        // Only a key of the machine itself repeats while it is down, as a button of a reader does.
        const inputs = (await shell('su 0 getevent -pl')).split(/add device \d+: /).filter((of) => of.includes('KEY_VOLUMEDOWN'));
        const [KEY, VOLUME_DOWN] = [1, 114];
        const keyboard = inputs[0]?.split('\n')[0].trim();
        expect(keyboard, 'no keyboard to hold a key of');
        note(`keyboards: ${inputs.map((of) => of.split('\n').slice(0, 2).join(' ').trim()).join('; ')}`);
        const keyIs = (value) => shell(`su 0 sh -c 'sendevent ${keyboard} ${KEY} ${VOLUME_DOWN} ${value}; sendevent ${keyboard} 0 0 0'`);
        await keyIs(1);
        await sleep(4 * SECOND);
        await keyIs(0);
        await until('the way back after a held key', 10 * SECOND, () => page(`[...document.querySelectorAll('button')].some((b) => /^Back to page/.test(b.textContent.trim()))`));
        const percent = () => page(`document.querySelector('.reader')?.textContent.match(/\\d+%/)?.[0]`);
        const flipped = await percent();
        await sleep(2 * SECOND);
        expect((await percent()) === flipped, 'pages went on after the key was let go');
        expect((await tidePlace()) === on, `a held key moved the place from ${clock(on)} to ${clock(await tidePlace())}`);
        await shot('e-ink-held');
        await page(`[...document.querySelectorAll('button')].find((b) => /^Back to page/.test(b.textContent.trim())).click()`);
        await until('the way back gone', 10 * SECOND, () => page(`![...document.querySelectorAll('button')].some((b) => /^Back to page/.test(b.textContent.trim()))`));
        expect((await tidePlace()) === on, `the way back leads to ${clock(await tidePlace())}, not ${clock(on)}`);
        expect((await volume()) === loud, `the volume went from ${loud} to ${await volume()}`);
        note(`pages at ${clock(start)} and ${clock(on)}; the volume stays at ${loud}`);
        await shot('e-ink-page');

        await showTools();
        await press('Listen');
        await until('the player', 10 * SECOND, () => page(`!!document.querySelector('.app-shell.player-open')`));
        await sleep(3 * SECOND);
        expect(!isPlaying(await session()), 'the narration was paused, and Listen started it');
        await shot('e-ink-player');
        // While nothing sounds, Android can take the first press for a look at the volume.
        await press('Play');
        await untilPlaying();
        await key('VOLUME_DOWN');
        await until('a lower volume', 5 * SECOND, async () => (await volume()) < loud);
        await key('VOLUME_UP');
        note('in the player they are for the volume');
      } finally {
        await setSwitch('E-ink screen', false);
      }
    },
  },

  'full-screen': {
    folder: 'Ebooks',
    title: "Bard to the edges of the screen, and Android's own bars away while a book is read",
    async run(note) {
      const edges = () => page(`(() => {
        const probe = document.body.appendChild(document.createElement('i'));
        probe.style.cssText = 'position:absolute;padding:env(safe-area-inset-top) 0 env(safe-area-inset-bottom)';
        const { paddingTop, paddingBottom } = getComputedStyle(probe);
        probe.remove();
        const pager = document.querySelector('.reader-pager')?.getBoundingClientRect();
        return { top: parseFloat(paddingTop), bottom: parseFloat(paddingBottom), page: Math.round(innerHeight * devicePixelRatio), pager: pager && [pager.top, pager.height].join() };
      })()`);
      await go('#/library');
      const screen = Number((await shell('wm size')).match(/x(\d+)\s*$/)[1]);
      const { top, bottom, page: tall } = await edges();
      expect(Math.abs(tall - screen) <= 3, `the page is ${tall} px high, the screen ${screen}`);
      expect(top > 0 && bottom > 0, `Android's bars take ${top} and ${bottom} px`);
      await openTide('Read');
      await goToChapter('Fog'); // the first page is a picture, and a tap opens it
      await showTools();
      await sleep(SECOND);
      const shown = await edges();
      expect(shown.bottom > 0, 'no bars beside the buttons');
      await tapPage();
      await until('the bars gone', 6 * SECOND, async () => (await edges()).bottom === 0);
      await acceptFullScreen();
      await sleep(SECOND);
      const { pager } = await edges();
      expect(pager === shown.pager, `the text moved from ${shown.pager} to ${pager}`);
      note(`bars of ${top} and ${bottom} px, away over the page, and the text stays where it is`);
      await shot('full-screen-reading');
      await key('BACK');
      await until('the bars back in the library', 10 * SECOND, async () => !(await hasReader()) && (await edges()).bottom > 0);
      await shot('full-screen-library');
    },
  },

  brightness: {
    folder: 'Ebooks',
    title: "A finger on the left of a book's page changes the screen's brightness, and Android's own comes back with the library",
    async run(note) {
      /** What Bard's window asks of the screen: -1, or nothing, is Android's own. */
      const asked = async () => {
        const mine = (await shell('dumpsys window windows')).split(/^\s*Window #/m).find((w) => /^\d+ Window\{[^}]*io\.github\.vshti\.bard[^}]*MainActivity/.test(w));
        return Number(mine?.match(/\bsbrt=([\d.-]+)/)?.[1] ?? -1);
      };
      const setting = () => shell('settings get system screen_brightness');
      await openTide('Read');
      await goToChapter('Fog');
      await showTools();
      await tapPage();
      await acceptFullScreen();
      const before = await setting();
      expect((await asked()) < 0, 'the screen is not its own at the start');
      const place = await tidePage();
      await shell('input swipe 90 1500 90 700 600');
      await until('a brighter screen', 6 * SECOND, async () => (await asked()) > 0);
      const bright = await asked();
      await shell('input swipe 90 800 90 1700 600');
      await until('a darker screen', 6 * SECOND, async () => (await asked()) < bright);
      const dark = await asked();
      expect(dark > 0, `the screen is at ${dark}`);
      expect((await tidePage()) === place, 'the page turned');
      await shot('brightness-dark');
      await key('BACK');
      await until("Android's own brightness", 10 * SECOND, async () => !(await hasReader()) && (await asked()) < 0);
      expect((await setting()) === before, "Android's own setting changed");
      note(`from ${bright} down to ${dark}, and back to Android's own in the library`);
    },
  },

  maps: {
    title: "The pictures and the PDF in an audiobook's folder, over the player while it plays",
    async run(note) {
      await open(QUIET);
      // A tap on a book plays it.
      await untilPlaying();
      await press('Maps and PDFs');
      const width = () => page(`document.querySelector('.maps-area img')?.naturalWidth ?? 0`);
      const shown = () => page(`document.querySelector('.maps-area img')?.src ?? ''`);
      await press('Map of the Works');
      await until('the map', 20 * SECOND, width);
      const map = await shown();
      await press('Booklet');
      await until('the booklet', 20 * SECOND, async () => (await text()).includes('Page 1 of 2') && (await shown()) !== map && (await width()));
      expect((await width()) === 2000, `a page is ${await width()} px wide`);
      const first = await shown();
      await shot('maps-page-1');
      await press('Next page');
      await until('page 2', 10 * SECOND, async () => (await text()).includes('Page 2 of 2') && (await shown()) !== first && (await width()));
      await shot('maps-page-2');
      expect(isPlaying(await session()), 'the sound stopped');
      await key('BACK');
      await until('the player again', 5 * SECOND, () => page(`!document.querySelector('.maps-panel') && !!document.querySelector('.app-shell.player-open')`));
      note('a map and both pages of a PDF, drawn by Android, and the book played on');
      await press('Pause');
      await untilPaused();
    },
  },

  'ebook-download': {
    folder: 'Ebooks',
    title: 'An ebook kept with its narration, then read and heard in airplane mode',
    async run(note) {
      const menu = (name) => pressInMenu(TIDE, name);
      await until('the narration known', 30 * SECOND, isNarrationKnown);
      await menu('Download text and narration');
      const { bytes } = await untilOnPhone('the EPUB on the phone', MINUTE, ({ isWhole }) => isWhole);
      await until('the text kept too', 30 * SECOND, () => page(`[...document.querySelectorAll('.tile')].some((t) => t.ariaLabel.startsWith(${JSON.stringify(TIDE.title)}) && t.ariaLabel.endsWith(', downloaded'))`));
      note(`${mb(bytes)} on the phone`);
      await endBard(async () => { await key('HOME'); await sleep(3 * SECOND); });
      await airplane(true);
      await show();
      await openTide('Listen');
      await untilPlaying();
      await screenOff();
      await playsFor(30 * SECOND);
      await show();
      await press('Pause');
      await untilPaused();
      await press('Read');
      await until('the page', 20 * SECOND, hasReader);
      await goToChapter('Slack Tide');
      let ms = await turnPages('PAGE_DOWN');
      await speak(ms);
      await playsFor(15 * SECOND);
      await press('Pause narration');
      ({ ms } = await untilPaused());
      note(`offline it was heard, read in another chapter, and heard there up to ${clock(ms)}`);
      await airplane(false);
      note(`back online: ${await inDrive(TIDE, ms, 5 * MINUTE)}`);
      await key('BACK');
      await menu('Remove download');
      await until('the EPUB gone', 15 * SECOND, async () => !(await onPhone()).files);
    },
  },

  'ebook-paired': {
    folder: 'Ebooks',
    title: 'An audiobook of two files as the voice of an ebook: under the lock, kept on the phone, and two books again',
    async run(note) {
      const isThere = (book) => page(`[...document.querySelectorAll('.tile')].some((t) => t.ariaLabel.startsWith(${JSON.stringify(book.title)}))`);
      await fake('read-aloud', { bookId: HARBOUR.id, parts: HARBOUR.files.map((fileId, i) => ({ fileId, seconds: HARBOUR.lengths[i] / SECOND })) });
      undoCheck.push(async () => {
        for (const { id, name } of await appFiles()) if (name === 'pairs.json' || name.startsWith('transcripts/')) await drive(`/${id}`, { method: 'DELETE' });
      });
      // The audiobook is in the other folder.
      await go('#/settings/folders');
      await press('Add a folder');
      await press('Audiobooks', 30 * SECOND);
      await press('Use “Audiobooks”');
      await until('both folders', 30 * SECOND, async () => { await go('#/library'); return isThere(HARBOUR); }, 2 * SECOND);
      await endBard(async () => { await key('HOME'); await sleep(3 * SECOND); });
      await show();
      await pressInMenu(HARBOUR, 'Pair with an ebook');
      await press(COMPASS.title, 15 * SECOND, '.pair-sheet');
      await until('one book of the two', MINUTE, async () => (await text()).includes('are one book now'));
      opened = COMPASS;
      await press('Listen', 15 * SECOND, '.pair-sheet');
      await until(`${COMPASS.title} in the player`, 30 * SECOND, () => page(`!!document.querySelector('.app-shell.player-open')`));
      await readTide(COMPASS);
      expect(COMPASS.files.length === 2, `${COMPASS.files.length} sounds`);
      await untilPlaying();
      await screenOff();
      const heard = await playsFor(HARBOUR.lengths[0] + 15 * SECOND);
      expect(heard > HARBOUR.lengths[0], `only up to ${clock(heard)}`);
      await key('HEADSETHOOK');
      let { ms } = await untilPaused();
      note(`from one file into the next: ${await inDrive(COMPASS, ms)}`);
      await show();
      await press('Read');
      await until('the page', 20 * SECOND, hasReader);
      await key('BACK');
      // Or Back comes only once the menu is open, and closes that.
      await until('the library', 10 * SECOND, async () => !(await page(`!!document.querySelector('.reader')`)));
      await pressInMenu(COMPASS, 'Download text and narration');
      const { bytes, files } = await untilOnPhone('the audiobook on the phone', MINUTE, (now) => now.isWhole && now.files === 2);
      note(`${files} files, ${mb(bytes)}, on the phone`);
      await endBard(async () => { await key('HOME'); await sleep(3 * SECOND); });
      await airplane(true);
      await show();
      await go('#/library');
      await until('its tile', 15 * SECOND, () => isThere(COMPASS));
      await pressInMenu(COMPASS, 'Ebook and audiobook');
      await press('Listen', 15 * SECOND, '.pair-sheet');
      await until(`${COMPASS.title} in the player`, 30 * SECOND, () => page(`!!document.querySelector('.app-shell.player-open')`));
      await untilPlaying();
      await screenOff();
      await playsFor(15 * SECOND);
      await key('HEADSETHOOK');
      ({ ms } = await untilPaused());
      await airplane(false);
      note(`without a connection too, and back online: ${await inDrive(COMPASS, ms, 5 * MINUTE)}`);
      await show();
      await pressInMenu(COMPASS, 'Remove download');
      await until('the files gone', 15 * SECOND, async () => !(await onPhone()).files);
      await pressInMenu(COMPASS, 'Ebook and audiobook');
      // The audiobook gets the place of the two.
      watch.chose(HARBOUR.id, ms, 0);
      watch.expects(HARBOUR.id, ms);
      await press('Make them two books again', 15 * SECOND, '.pair-sheet');
      await until('two books', 30 * SECOND, () => isThere(HARBOUR));
      const place = await until('the place of the audiobook', 30 * SECOND, () => placeOf(HARBOUR));
      const has = bookMsOf(HARBOUR, place);
      expect(Math.abs(has - ms) < 5 * SECOND, `the audiobook has ${clock(has)}, not ${clock(ms)}`);
      note(`two books again, the audiobook at ${clock(has)}`);
    },
  },

  'phone-writes': {
    title: 'The phone writes down what is said in an audiobook, with the screen off, and gives the memory back',
    async run(note) {
      const LOOMINGS = { id: 'demo-loomings', title: 'Loomings' };
      const ears = () => shell(`pidof ${APP}:ear || true`).then((out) => out.trim());
      undoCheck.push(async () => {
        for (const { id, name } of await appFiles()) if (name.startsWith('transcripts/')) await drive(`/${id}`, { method: 'DELETE' });
      });
      await show();
      await pressInMenu(LOOMINGS, 'Text of this audiobook');
      let began = Date.now();
      await press('Write down the text');
      await until('the loading of what listens', 30 * SECOND, async () => (await text()).includes('Loading what Bard needs for listening'));
      await screenOff();
      // Half a gigabyte, and unpacking it. By then Android has halted the page, which nobody may need.
      await until('the one that listens', 12 * MINUTE, ears, 2 * SECOND);
      note(`it listens after ${clock(Date.now() - began)}`);
      began = Date.now();
      let most = 0;
      await until('its memory given back', 6 * MINUTE, async () => {
        const memory = Number(/TOTAL PSS:\s+(\d+)/.exec(await shell(`dumpsys meminfo ${APP}:ear || true`))?.[1] ?? 0);
        most = Math.max(most, memory);
        return !(await ears());
      }, 2 * SECOND);
      note(`38 seconds of speech written in ${clock(Date.now() - began)}, with ${mb(most * 1024)} at most`);
      const services = await shell(`dumpsys activity services ${APP}`);
      expect(!services.includes('WriteService'), 'its notification is still there');
      await show();
      const written = await until('the text in Drive', MINUTE, async () => {
        const file = (await appFiles()).find(({ name }) => name === `transcripts/${LOOMINGS.id}.json`);
        const it = file && JSON.parse(await textOf(file.id));
        return it?.parts[0]?.whole ? it : null;
      });
      const said = written.parts[0].lines.map(([, , line]) => line).join(' ');
      expect(/call me ishmael/i.test(said) && /whenever it is a damp,? drizzly november in my soul/i.test(said), `it heard: ${said.slice(0, 200)}`);
      await until('the page saying so', 20 * SECOND, async () => (await text()).includes('This book is written down'));
      await key('BACK');
    },
  },

  'word-google': {
    folder: 'Ebooks',
    title: "Google's results for a held word lie over the lower part of the book",
    async run(note) {
      // Chrome's welcome would come first.
      await shell(`echo 'chrome --disable-fre --no-default-browser-check --no-first-run' > /data/local/tmp/chrome-command-line; am set-debug-app --persistent com.android.chrome`);
      undoCheck.push(() => shell('am clear-debug-app; rm -f /data/local/tmp/chrome-command-line; am force-stop com.android.chrome'));
      await openTide('Read');
      await goToChapter('Fog');
      await shell('input swipe 400 1200 400 1200 900');
      await press('Search Google');
      const panel = async () => /topResumedActivity=.* com\.android\.chrome\//.test(await shell('dumpsys activity activities'));
      await until("Google's panel", 30 * SECOND, panel);
      await sleep(5 * SECOND);
      expect((await page('document.visibilityState')) === 'visible', 'the panel hides the whole book');
      note('Google is in front, and the page is still seen behind it');
      await key('BACK');
      await until('Bard in front again', 10 * SECOND, isInFront);
      expect(await hasReader(), 'the book is closed');
    },
  },

  explain: {
    folder: 'Ebooks',
    title: 'A sentence is explained with a key that Android keeps locked, also after Bard was ended',
    async run(note) {
      const KEY = 'a-made-up-key-123';
      const hasKey = () => page(`document.body.innerText.includes('Your Gemini key is on this device')`);
      await go('#/settings');
      await until('the field for the key', 15 * SECOND, () => page(`(() => {
        const field = document.querySelector('.set-key input');
        if (!field) return false;
        field.value = ${JSON.stringify(KEY)};
        field.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()`));
      await press('Save');
      await until('the key kept', 15 * SECOND, hasKey);
      const file = await ask(`run-as ${APP} cat no_backup/gemini-key | base64`);
      const kept = Buffer.from(file, 'base64');
      expect(kept.length > KEY.length && !kept.includes(KEY), 'the key lies open on the phone');
      await endBard(async () => { await key('HOME'); await sleep(3 * SECOND); });
      await show();
      await go('#/settings');
      await until('the key after a new start', 15 * SECOND, hasKey);
      await openTide('Read');
      await goToChapter('Fog');
      await shell('input swipe 400 1200 400 1200 900');
      await press('Explain');
      await until('the answer', 30 * SECOND, () => page(`document.querySelector('.explain')?.innerText.includes('This is the demo') ?? false`));
      note(`the key is ${kept.length} locked bytes on the phone, and it still opens after a new start`);
      await key('BACK');
      expect(await hasReader(), 'Back closed the book, not only the answer');
      await key('BACK');
      await go('#/settings');
      await until('the button to remove it', 15 * SECOND, () => page(`(() => {
        const row = [...document.querySelectorAll('.set-dict')].find((r) => r.innerText.includes('Your Gemini key'));
        row?.querySelector('button').click();
        return !!row;
      })()`));
      await until('the key gone', 15 * SECOND, async () => !(await ask(`run-as ${APP} ls no_backup`)).includes('gemini-key'));
    },
  },

  'ebook-back': {
    folder: 'Ebooks',
    title: 'Back closes what lies over the page, then the book, while it reads aloud',
    async run(note) {
      await openTide('Read');
      await speak();
      const sheet = () => page(`!!document.querySelector('[role=dialog]:not([inert])')`);
      const over = async (what, open) => {
        await open();
        await until(what, 10 * SECOND, sheet);
        await sleep(SECOND);
        await key('BACK');
        await until(`${what} gone after Back`, 6 * SECOND, async () => !(await sheet()));
        expect(await hasReader(), `Back closed the book, not only ${what}`);
        await sleep(SECOND);
      };
      await showTools();
      await over('the look', () => press('How the page looks'));
      await showTools();
      await over('the contents', () => press('Contents'));
      await goToChapter('Fog');
      await over("a word's meaning", () => shell('input swipe 400 1200 400 1200 900'));
      note('Back closed the look, the contents and a word, and the book stayed');
      await key('BACK');
      await until('the book closed', 6 * SECOND, async () => !(await hasReader()));
      expect(await isInFront(), 'Bard has gone to the background');
      await playsFor(8 * SECOND);
      await key('MEDIA_PAUSE');
      note(`it speaks on: ${await inDrive(TIDE, (await untilPaused()).ms)}`);
    },
  },

  backup: {
    title: "A backup is saved where Android's file screen is told, and Back there saves nothing",
    async run(note) {
      const found = async () => (await ask('ls /sdcard/Download')).split('\n').map((l) => l.trim()).filter((l) => l.startsWith('Bard backup'));
      const clear = () => shell("rm -f '/sdcard/Download/Bard backup'*");
      await clear();
      undoCheck.push(clear);
      const saveButton = (n) => n.app.endsWith('documentsui') && /^save$/i.test(n.text);
      await go('#/settings');
      await press('Save a backup');
      await until("Android's file screen", 30 * SECOND, async () => (await onScreen()).some(saveButton));
      while (!(await isInFront())) {
        await key('BACK'); // the first one may only put the keyboard away
        await sleep(2 * SECOND);
      }
      await until('the page after Back', 10 * SECOND, async () => (await text()).includes('Not saved on this device yet'));
      expect((await found()).length === 0, 'Back has saved a file');
      await press('Save the file again');
      await tapWhere('Save', saveButton);
      await until('the page says so', 20 * SECOND, async () => (await text()).includes('is saved.'));
      const [name, ...more] = await until('the file', 10 * SECOND, async () => { const all = await found(); return all.length ? all : null; });
      expect(more.length === 0, `there are more: ${more.join(', ')}`);
      const backup = JSON.parse(await ask(`cat '/sdcard/Download/${name}'`));
      expect(backup.app === 'bard' && Object.keys(backup.files).length > 0, 'the file is no backup');
      expect(!(await ask(`run-as ${APP} ls cache/save 2>/dev/null`)).trim(), "a copy is left in Bard's own folder");
      note(`"${name}" holds ${Object.keys(backup.files).length} files`);
    },
  },

  share: {
    title: 'Another app shares an audio file with a Bard that is closed: it asks for the permission, and the book gets to Drive',
    adds: 'Winter Road.mp3',
    async run(note) {
      const NAME = 'Winter Road.mp3';
      const path = `/sdcard/Music/${NAME}`;
      await adb('push', at('../../web/demo/audio/cbr-no-xing.mp3'), path);
      undoCheck.push(() => shell(`rm -f '${path}'`));
      const id = await until('the file in Android\'s own list', MINUTE, async () => {
        await shell(`am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d 'file://${path.replace(' ', '%20')}'`);
        const rows = await shell('content query --uri content://media/external/audio/media --projection _id:_display_name');
        return /_id=(\d+)/.exec(rows.split('\n').find((row) => row.includes(NAME)) ?? '')?.[1];
      }, 2 * SECOND);
      const uri = `content://media/external/audio/media/${id}`;
      await endBard(async () => { await key('HOME'); await sleep(3 * SECOND); });
      await shell(`am start -n ${APP}/io.github.vshti.bard.bridge.MainActivity -a android.intent.action.SEND -t audio/mpeg -d ${uri} --grant-read-uri-permission --eu android.intent.extra.STREAM ${uri}`);
      const says = (words) => until(`"${words}"`, MINUTE, async () => (await text().catch(() => '')).includes(words));
      await says('Bard needs one more permission');
      await press('Allow adding books');
      await says('Winter Road');
      await press('Add to Drive', 30 * SECOND);
      await says('Added.');
      await key('BACK');
      await go('#/library');
      await until('the book in the library', MINUTE, () => page(`[...document.querySelectorAll('.tile')].some((t) => t.innerText.includes('Winter Road'))`));
      note('it asked for the permission first, kept the file meanwhile, and the book is in the library');
      // A path, or a file of Bard's own, is nothing to send out.
      await shell(`am start -n ${APP}/io.github.vshti.bard.bridge.MainActivity -a android.intent.action.SEND -t audio/mpeg --eu android.intent.extra.STREAM file:///data/data/${APP}/no_backup/book.mp3`);
      await sleep(5 * SECOND);
      expect(!(await page(`!!document.querySelector('.add-books-sheet')`)), 'it takes a path from another app');
    },
  },

  'download-cancel': {
    title: 'Cancel in the notification of a download',
    async run(note) {
      await beginDownload();
      // Android reads out no screen on which something moves all the time.
      await fake('speed', { bytesPerSecond: 10 });
      await key('HOME');
      await shell('cmd statusbar expand-notifications');
      undoCheck.push(() => shell('cmd statusbar collapse'));
      await until('Cancel in the notification', 30 * SECOND, async () => {
        const all = await onScreen();
        const cancel = all.find((n) => n.app === 'com.android.systemui' && /^cancel$/i.test(n.text));
        if (cancel) {
          await shell(`input tap ${middle(cancel.box)}`);
          return true;
        }
        const closed = all.find((n) => n.app === 'com.android.systemui' && n.about === 'Expand');
        if (closed) await shell(`input tap ${middle(closed.box)}`);
        return false;
      }, SECOND);
      await untilOnPhone('nothing of it on the phone', 15 * SECOND, ({ files }) => files === 0);
      await sleep(5 * SECOND);
      expect((await onPhone()).files === 0, 'it loads again');
      expect(!(await downloadNotice()).length, 'the notification is still there');
      await shell('cmd statusbar collapse');
      await show();
      await go('#/downloads');
      await until('an empty Downloads screen', 15 * SECOND, async () => (await text()).includes('No downloads yet'));
      note('nothing of the book is left on the phone, in the notifications or on the page');
    },
  },

  tile: {
    title: 'Play and Pause in Quick Settings, with Bard ended by Android',
    async run(note) {
      const { ms } = await pausedFor(LONG);
      note(await inDrive(LONG, ms));
      undoCheck.push(() => shell(`cmd statusbar remove-tile ${TILE}`), () => shell('cmd statusbar collapse'));
      await shell(`cmd statusbar add-tile ${TILE}`);
      const tile = (does) => until(`the tile, ${does}`, 30 * SECOND, async () =>
        (await onScreen()).find((n) => n.app === 'com.android.systemui' && n.about.includes(LONG.title) && n.about.includes(does)), SECOND);
      await endBard(() => key('HOME'));
      // Android asks Bard how the tile looks as soon as somebody sees it, which starts Bard, but not its sound.
      await shell('cmd statusbar expand-settings');
      const { box: play } = await tile('Paused');
      await shot('tile-paused');
      await shell(`input tap ${middle(play)}`);
      const { from } = await untilPlaying(30 * SECOND);
      expect(Math.abs(from - ms) <= NEAR_MS, `it plays from ${clock(from)}, not from ${clock(ms)}`);
      expect(!(await isInFront()), 'Bard has opened');
      await playsFor(8 * SECOND);
      // Android reads out no screen on which something moves, and its player's bar does now. The tile hasn't moved.
      await shot('tile-playing');
      await shell(`input tap ${middle(play)}`);
      const after = await untilPaused();
      await tile('Paused');
      expect(!(await isInFront()), 'Bard has opened');
      await shell('cmd statusbar collapse');
      note(`it plays from ${clock(from)} and pauses at ${clock(after.ms)}, and Bard was not opened: ${await inDrive(LONG, after.ms)}`);
    },
  },

  watch: {
    title: 'A Garmin watch as a remote: let in by its code, then it plays, skips, bookmarks and stops, with Bard off the screen',
    async run(note) {
      const { ms } = await pausedFor(LONG);
      note(await inDrive(LONG, ms));
      const asks = await watchAsks();
      const look = { do: 'look' };
      expect((await asks(look)) === '', 'it answers although the setting is off');
      await setSwitch('Garmin watch as a remote', true);
      await until('an answer', 15 * SECOND, () => asks(look));
      expect(String(await asks(look, 'X: y')).includes('403'), 'it answers who has no secret');
      expect(String(await asks(look, `Bard-Watch: ${WATCH_SECRET}\r\nOrigin: https://example.com`)).includes('403'), 'it answers a page in a browser');
      const stranger = await asks({ do: 'play' });
      expect(stranger.ask === '4821' && Object.keys(stranger).length === 2, 'a watch that was not let in is told more than its code');
      await until('the code in Bard', 10 * SECOND, async () => (await text()).includes('A watch shows 4821'));
      await shot('watch-code');
      await press('Allow');
      const first = await until('the book on the watch', 10 * SECOND, async () => { const said = await asks(look); return said.b && said; });
      expect(first.b === LONG.title && first.g === 0 && Math.abs(first.r + ms / SECOND - LONG_MS / SECOND) <= 3, `the watch shows ${JSON.stringify({ ...first, b: '', c: '' })}`);
      await shot('watch-in');

      /** What Android says of Bard's sound: muted or not. */
      const sound = async () => (await shell('dumpsys audio')).split('\n').filter((line) => /AudioPlaybackConfiguration/.test(line) && /state:started/.test(line)).join(' | ');
      const plays = async (when) => {
        const before = (await asks(look)).p;
        const began = Date.now();
        const said = await asks({ do: 'play' });
        expect(said.g === 1 && !said.o && !said.t, `${when}: Play did nothing: ${JSON.stringify({ ...said, b: '', c: '' })}`);
        await untilPlaying();
        note(`${when}: it plays ${((Date.now() - began) / SECOND).toFixed(1)} s after the button`);
        await playsFor(6 * SECOND);
        const heard = await sound();
        expect(/muted/i.test(heard) ? /mutedState:(none|0|\[\])|muted:false/i.test(heard) : heard !== '', `${when}: Android mutes it: ${heard}`);
        expect(!(await isInFront()), `${when}: Bard has opened`);
        const then = await asks({ do: 'pause' });
        expect(then.g === 0 && then.p > before, `${when}: Pause did nothing`);
        return (await untilPaused()).ms;
      };
      await key('HOME');
      await until('Bard in the background', 10 * SECOND, async () => !(await isInFront()));
      await screenOff();
      const asleep = await plays('locked');
      const skipped = await asks({ do: 'skip', n: 2 });
      watch.chose(LONG.id, asleep + 2 * skipped.kf * SECOND);
      await sleep(SECOND);
      const now = (await asks(look)).p * SECOND;
      expect(Math.abs(now - asleep % CHAPTER_ENDS_MS - 2 * skipped.kf * SECOND) % CHAPTER_ENDS_MS <= NEAR_MS, `skipped twice from ${clock(asleep)} it is at ${clock(now)} of the chapter`);
      expect((await asks({ do: 'sleep', min: 15 })).z > 890 && (await asks({ do: 'sleep', min: 0 })).z === undefined, 'the sleep timer is not set, or not taken away');
      expect((await asks({ do: 'mark' })).m === 1, 'no bookmark');
      // As ten minutes after a pause, when Bard's player has gone to sleep.
      await ask(`am stopservice -n ${APP}/io.github.vshti.bard.play.BardService`);
      await sleep(3 * SECOND);
      note(`its player ${(await hasService()) ? 'is still there' : 'is gone'}`);
      const last = await plays('after a long pause');

      await show();
      await go('#/player');
      note(await onPage(last));
      note(await inDrive(LONG, last));
      const marks = async () => (await appFiles()).find((f) => f.name === `bookmarks/${LONG.id}.json`);
      const file = await until('the bookmark in Drive', 30 * SECOND, marks);
      expect(JSON.parse(await textOf(file.id)).bookmarks.length === 1, 'not one bookmark');
      await key('HOME');
      const old = await pid();
      await ask(`run-as ${APP} kill -9 ${old}`);
      const again = await until('', 40 * SECOND, async () => (await asks(look).catch(() => '')) || null, SECOND).catch(() => null);
      note(again ? 'ended by Android, it is back by itself' : 'ended by Android, it stays away until Bard is opened');
      if (again) {
        note(`then Play says ${JSON.stringify({ ...(await asks({ do: 'play' })), b: '', c: '' })}; ${await sound()}`);
        await sleep(3 * SECOND);
        const end = await asks({ do: 'pause' });
        note(await inDrive(LONG, LONG_MS - end.r * SECOND));
      }
      await openBard();
      await setSwitch('Garmin watch as a remote', false);
      // The page hands the switch on to the phone's side, which takes a moment.
      const since = Date.now();
      await until('no more answer, turned off', 3 * SECOND, async () => (await asks(look).catch(() => '')) === '', 100);
      note(`turned off, it is silent after ${Date.now() - since} ms`);
    },
  },

  voice: {
    title: 'A press on a headset and a spoken command: a bookmark, back, a pause, with Bard off the screen and the phone locked',
    async run(note) {
      // The emulator has no speech recognition, so Bard is told what was said. The microphone and Android's rules for it are real.
      const says = (words) => door(`says --ei ms 1500 --es json '${words}'`);
      const { ms } = await pausedFor(LONG);
      note(await inDrive(LONG, ms));
      await says('bookmark');
      await setSwitch('Voice commands from glasses or headphones', true);
      await until('the wait for a press', 10 * SECOND, async () => (await text()).includes('Then make the press'));
      await native();
      await key('MEDIA_PLAY');
      await untilPlaying();
      const press = () => key('MEDIA_PREVIOUS');
      /** Presses, and waits until the book goes on. */
      const asks = async (words) => {
        await says(words);
        const before = await session();
        const began = Date.now();
        await press();
        await untilPaused(5 * SECOND);
        await sleep(SECOND);
        note(`${words}: ${(await shell('dumpsys audio')).split('\n').filter((l) => /session:.*(silenced|source client)/i.test(l) && l.includes(APP)).slice(0, 1).join('').trim().slice(0, 160) || 'no recording is listed'}`);
        const then = await untilPlaying();
        note(`${words}: it plays again after ${((Date.now() - began) / SECOND).toFixed(1)} s`);
        return { before, then };
      };
      await asks('bookmark');
      await until('what was heard', 10 * SECOND, async () => (await text()).includes('I heard “bookmark”. Bookmark set.'));
      await page(`[...document.querySelectorAll('p')].find((p) => p.textContent.includes('I heard')).scrollIntoView({ block: 'center', behavior: 'instant' })`);
      await sleep(SECOND);
      await shot('voice-heard');

      await key('HOME');
      await until('Bard in the background', 10 * SECOND, async () => !(await isInFront()));
      await screenOff();
      await playsFor(20 * SECOND);
      await asks('bookmark');
      const { before, then } = await asks('go back ten seconds');
      const back = before.ms - then.ms;
      expect(back > 3 * SECOND && back < 13 * SECOND, `"go back ten seconds" went from ${clock(before.ms)} to ${clock(then.ms)}`);
      watch.chose(LONG.id, then.ms, before.atMs);
      await says('pause');
      await press();
      await sleep(12 * SECOND);
      const end = await session();
      expect(end?.state === 'PAUSED', 'it does not stay paused');
      expect(!(await isInFront()), 'Bard has opened');

      await show();
      const file = await until('the bookmarks in Drive', 30 * SECOND, async () => (await appFiles()).find((f) => f.name === `bookmarks/${LONG.id}.json`));
      await until('both bookmarks', 30 * SECOND, async () => JSON.parse(await textOf(file.id)).bookmarks.length === 2);
      note(await inDrive(LONG, end.ms));
      await setSwitch('Voice commands from glasses or headphones', false);
      await key('MEDIA_PLAY');
      const plays = await untilPlaying();
      await press();
      await sleep(2 * SECOND);
      const skipped = await session();
      expect(isPlaying(skipped) && skipped.ms < plays.ms, 'turned off, the press does not skip back');
      watch.chose(LONG.id, skipped.ms, plays.atMs);
      await key('MEDIA_PAUSE');
      note(await inDrive(LONG, (await untilPaused()).ms));
    },
  },

  'voice-book': {
    title: 'A spoken command goes on with another book, with the phone locked and the page away: both places are right',
    async run(note) {
      const says = (words) => door(`says --ei ms 1500 --es json '${words}'`);
      const ash = await pausedFor(SHORT);
      note(await inDrive(SHORT, ash.ms));
      const { ms } = await pausedFor(LONG);
      note(await inDrive(LONG, ms));
      await says('never mind');
      await setSwitch('Voice commands from glasses or headphones', true);
      await key('MEDIA_PLAY');
      await untilPlaying();
      await key('MEDIA_PREVIOUS');
      await untilPaused(5 * SECOND);
      await untilPlaying();
      await key('HOME');
      await until('Bard in the background', 10 * SECOND, async () => !(await isInFront()));
      await screenOff();
      await playsFor(20 * SECOND);

      await says('continue ash');
      await key('MEDIA_PREVIOUS');
      const first = await untilPaused(5 * SECOND);
      const other = await until('the other book', 40 * SECOND, async () => { const s = await session(); return isPlaying(s) && s.bookId === SHORT.id ? s : null; });
      expect(other.from <= ash.ms + SECOND && other.from >= ash.ms - 12 * SECOND, `it goes on from ${clock(other.from)}, not from ${clock(ash.ms)}`);
      note(`"continue ash" goes on from ${clock(other.from)}; ${await inDrive(LONG, first.ms)}`);
      await playsFor(15 * SECOND);
      await key('MEDIA_PAUSE');
      const end = await untilPaused();
      note(await inDrive(SHORT, end.ms));
      expect(!(await isInFront()), 'Bard has opened');

      await show();
      await until('the other book on the page', 20 * SECOND, async () => (await text()).includes(SHORT.title));
      await sleep(5 * SECOND);
      const now = await session();
      expect(now?.bookId === SHORT.id && Math.abs(now.ms - end.ms) <= NEAR_MS, 'Bard opens with another book or place');
      await shot('voice-book');
      note(await inDrive(LONG, first.ms));
      await setSwitch('Voice commands from glasses or headphones', false);
    },
  },

  'watch-restart': {
    title: 'The phone restarted: the watch finds Bard without Bard being opened, and plays from the first Play that Android lets through',
    async run(note) {
      await setSwitch('Garmin watch as a remote', true);
      const look = { do: 'look' };
      const before = await watchAsks();
      await until('an answer', 15 * SECOND, () => before(look));
      await before({ do: 'play' });
      await until('the code in Bard', 10 * SECOND, async () => (await text()).includes('A watch shows 4821'));
      await press('Allow');
      const { ms } = await pausedFor(LONG);
      note(await inDrive(LONG, ms));
      await key('HOME');
      await restart();
      const asks = await watchAsks();
      const first = await until('the book on the watch', MINUTE, async () => { const said = await asks(look).catch(() => ''); return said?.b && said; }, SECOND);
      expect(first.b === LONG.title && first.g === 0, `the watch shows ${JSON.stringify({ ...first, b: '', c: '' })}`);
      expect(!(await isInFront()), 'Bard has opened');
      // Android 17 keeps the sound from an app that started by itself. The watch has to say so.
      const refused = await asks({ do: 'play' });
      note(`Play on the watch: ${refused.g ? 'it plays' : 'Android refuses it'}`);
      expect(refused.g === 1 || refused.o === 1, `Play did nothing, and the watch doesn't say why: ${JSON.stringify({ ...refused, b: '', c: '' })}`);
      if (!refused.g) await key('MEDIA_PLAY'); // as headphones do, and the watch's own music controls
      await untilPlaying();
      await playsFor(6 * SECOND);
      await asks({ do: 'pause' });
      note(await inDrive(LONG, (await untilPaused()).ms));
      const again = await asks({ do: 'play' });
      expect(again.g === 1 && !again.o, `after Play on headphones the watch still can't play: ${JSON.stringify({ ...again, b: '', c: '' })}`);
      await untilPlaying();
      await playsFor(6 * SECOND);
      await asks({ do: 'pause' });
      note(`then it plays from the watch: ${await inDrive(LONG, (await untilPaused()).ms)}`);
      await openBard();
      await setSwitch('Garmin watch as a remote', false);
    },
  },

  'icon-books': {
    title: "The last books on Bard's icon: one of them opens and plays, with Bard ended by Android",
    async run(note) {
      await pausedFor(SHORT);
      const { ms } = await pausedFor(LONG);
      note(await inDrive(LONG, ms));
      const given = async () => (await shell('dumpsys shortcut')).split(/\n(?= *Package: )/).filter((part) => part.trimStart().startsWith(`Package: ${APP} `)).join('\n');
      await until('both books on the icon', 20 * SECOND, async () => { const all = await given(); return all.includes(LONG.title) && all.includes(SHORT.title); });
      expect(!(await given()).includes(`id=${LONG.id}`), 'the launcher is told the id of a book');
      await endBard(() => key('HOME'));
      let opened = 0;
      const entry = await until('the book in the menu of the icon', 90 * SECOND, async () => {
        const icon = (await onScreen()).find((n) => n.app === LAUNCHER && n.text === 'Bard demo');
        // It is among all apps, unless the launcher has it on the home screen by itself.
        // A slow emulator draws too little of a quick swipe, and the list of apps springs back.
        if (!icon) return void (await shell(['input keyevent ALL_APPS', 'input swipe 540 1500 540 200 800', 'input swipe 540 1500 540 200 1500'][opened++ % 3]));
        await shell(`input swipe ${middle(icon.box)} ${middle(icon.box)} 1500`);
        await sleep(SECOND);
        return (await onScreen()).find((n) => n.app === LAUNCHER && n.text === LONG.title);
      }, SECOND);
      await shot('icon-books');
      expect(!(await pid()), 'Bard runs already');
      await shell(`input tap ${middle(entry.box)}`);
      await until('Bard on the screen', 30 * SECOND, isInFront);
      const { from } = await untilPlaying(MINUTE);
      await untilInPlayer(LONG);
      expect(Math.abs(from - ms) <= NEAR_MS, `it plays from ${clock(from)}, not from ${clock(ms)}`);
      await playsFor(5 * SECOND);
      await key('MEDIA_PAUSE');
      const after = await untilPaused();
      note(`plays from ${clock(from)}: ${await inDrive(LONG, after.ms)}`);
      await key('HOME');
      // Any app may start Bard's screen, but it can't have Bard play a book that it names itself.
      await shell(`am start -a io.github.vshti.bard.OPEN_BOOK -n ${APP}/io.github.vshti.bard.bridge.MainActivity --es book ${FROST.id.replace('-', '-""')}`); // or adb writes the id into the log
      await sleep(5 * SECOND);
      expect(!isPlaying(await session()), 'it plays a book that is not on the icon');
      await go('#/settings');
      await page('window.confirm = () => true; 1');
      await press('Sign out');
      await until('nothing on the icon', 20 * SECOND, async () => { const all = await given(); return !all.includes(LONG.title) && !all.includes(SHORT.title); });
      note('the menu is empty after signing out');
    },
  },

  update: {
    title: 'Bard updates itself, the second time without any question. The place stays',
    async run(note) {
      if (!existsSync(join(NEWER, 'android.json'))) throw new NotRun('there is no newer demo app: run `pnpm run newer-demo-apk`, and then `pnpm run demo-apk`');
      const newer = JSON.parse(readFileSync(join(NEWER, 'android.json'), 'utf8'));
      const code = async () => Number(/versionCode=(\d+)/.exec(await shell(`dumpsys package ${APP}`))?.[1]);
      const was = await code();
      expect(was < newer.code, `Bard on the emulator is ${was}, and the newer one ${newer.code}`);
      const asked = [];
      const server = createServer((request, answer) => {
        asked.push(request.url);
        const file = { '/latest/download/android.json': 'android.json', [`/download/v${newer.version}/Bard.apk`]: 'Bard.apk' }[request.url];
        if (!file) return answer.writeHead(404).end();
        const bytes = readFileSync(join(NEWER, file));
        return answer.writeHead(200, { 'Content-Length': bytes.length }).end(bytes);
      });
      undoCheck.push(async () => { if ((await code()) !== was) await adb('install', '-r', '-d', '-g', APK); });
      undoCheck.push(() => shell(`appops set ${APP} REQUEST_INSTALL_PACKAGES default`));

      const { ms } = await pausedFor(LONG);
      note(await inDrive(LONG, ms));
      await new Promise((done, failed) => server.once('error', failed).listen(UPDATE_PORT, done));
      undoCheck.push(() => { server.close(); server.closeAllConnections(); });
      let since = 0;
      const begin = async () => {
        since = Date.now();
        await start(LONG);
        await go('#/settings');
        // Bard looks by itself too, soon after its start.
        await press('Check for updates', 3 * SECOND).catch(() => {});
        await until('the new version', 15 * SECOND, async () => (await text()).includes('New version of Bard'));
        await shot('update-there');
        await press('Update');
      };
      /** True when Android asked first, which it need not. */
      const untilNew = async () => {
        let hasAsked = false;
        await until('the new version on the phone', 90 * SECOND, async () => {
          if ((await code()) === newer.code) return true;
          const yes = !hasAsked && (await onScreen()).find((n) => /packageinstaller/.test(n.app) && /^(Update|Install)$/i.test(n.text));
          if (yes) {
            hasAsked = true;
            await shot('update-question');
            await shell(`input tap ${middle(yes.box)}`);
          }
          return false;
        }, SECOND);
        return hasAsked;
      };
      const says = async () => (await shell('dumpsys notification --noredact')).includes('Bard is up to date');
      const holds = async (what) => {
        const ended = Date.now();
        // Android 17 opens it again; an older one leaves that to the notice.
        await until('Bard again, or its notice', 30 * SECOND, async () => (await isInFront()) || (await says()), SECOND);
        const how = (await isInFront()) ? 'open again' : 'with its notice';
        const place = await placeOf(LONG);
        watch.expects(LONG.id, place.partOffsetMs);
        await openBard();
        await sleep(3 * SECOND);
        expect(!(await says()), 'the notice stays though Bard is open');
        await open(LONG);
        const s = await untilPlaying();
        // It played on until Android put the new one in its place. The phone has that place, and Drive may not have it yet.
        const ahead = s.from - place.partOffsetMs;
        expect(ahead >= -NEAR_MS && ahead <= ended - since, `it plays from ${clock(s.from)}, not from ${clock(place.partOffsetMs)} or a little later`);
        await sleep(3 * SECOND);
        await key('MEDIA_PAUSE');
        note(`${what}, ${how}, signed in, and the book is where it was: ${await inDrive(LONG, (await untilPaused()).ms)}`);
      };

      await begin();
      await tapWhere("Android's switch", (n) => n.app === 'com.android.settings' && /^Allow from this source$/i.test(n.text));
      await shot('update-switch');
      await key('BACK');
      await holds(`updated, ${(await untilNew()) ? 'after one question' : 'without a question'}`);

      // The older one once more, as if Bard had brought it itself.
      await adb('install', '-r', '-d', '-g', '-i', APP, APK);
      await openBard();
      await begin();
      expect(!(await untilNew()), 'Android asks for each update');
      await holds('updated once more, without a question');
      expect(asked.filter((url) => url.endsWith('.apk')).length === 2, `asked for ${asked.join(', ')}`);
    },
  },

  shake: {
    title: 'A shake adds ten minutes to the sleep timer, under the lock and on the screen',
    async run(note) {
      await start(LONG);
      await shake();
      expect(!(await sleepEnds()), 'a shake sets a timer where there was none');
      await press('Sleep timer');
      await press('15 min');
      await screenOff();
      await playsFor(5 * SECOND);
      const adds = async (what, before, minutes) => {
        await sleep(SECOND);
        const more = (await sleepEnds()) - before;
        expect(Math.abs(more - minutes * MINUTE) < SECOND, `${what} adds ${clock(more)} instead of ${minutes} minutes`);
      };
      const first = await sleepEnds();
      // As in a pocket: two steps a second.
      await pushes(Array.from({ length: 6 }, () => [[12, 100], [0, 400]]).flat());
      await adds('a walk', first, 0);
      const buzzes = async () => (await ask('dumpsys vibrator_manager')).split('\n').filter((line) => line.includes(APP)).length;
      const quiet = await buzzes();
      await shakeWell(note);
      await adds('a shake under the lock', first, 10);
      expect((await buzzes()) > quiet, 'the phone does not answer with a buzz');
      note('under the lock a walk adds nothing, a shake 10 minutes and a buzz');
      await show();
      await untilInPlayer(LONG);
      // Until the page has the place again, Bard's player extends the timer by itself, and only the buzz tells.
      const shown = Date.now();
      await until('the page to have the place', 20 * SECOND, async () => (await native()).owner === 'Screens');
      const took = Date.now() - shown;
      // They go after 2.6 s, so this looks from before the shake on.
      const words = until('the words about it', 15 * SECOND, async () => /Sleep timer \+10 min · \d+:\d\d left/.test(await text()), 200).then(() => null, (error) => error);
      await shakeWell(note);
      const none = await words;
      if (none) throw new Error(`${none.message} though the page had the place; the timer has ${clock((await sleepEnds()) - first)} more than at first`);
      await adds('a shake on the screen', first, 20);
      await sleep(3 * SECOND);
      await setSwitch('Shake to extend sleep timer', false);
      await sleep(SECOND);
      await shake();
      await adds('a shake with the setting off', first, 20);
      note(`on the screen 10 more, with words, once the page had the place, ${clock(took)} after it was there; with the setting off nothing`);
      expect(isPlaying(await session()), 'it is silent');
      await key('MEDIA_PAUSE');
      note(await inDrive(LONG, (await untilPaused()).ms));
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
      // Bard on the screen takes the place back, which ends the job. One that is set again after Forget isn't tried here.
      note(`paused offline, with a retry job set; opened online, which sends the place itself: ${await inDrive(FROST, ms, 40 * SECOND)}`);
      await sleep(3 * SECOND);
      watch.expects(FROST.id, null);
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

/** The sheet that changes a cover, as it is now. */
const coverSheet = () =>
  page(`(() => {
    const sheet = document.querySelector('.sheet:has(.cover-ways)');
    const said = (which) => sheet?.querySelector(which)?.textContent.trim() ?? '';
    return {
      isOpen: !!sheet,
      state: said('.edit-cover-actions .edit-note'),
      alert: [...(sheet?.querySelectorAll('[role=alert]') ?? [])].at(-1)?.textContent.trim() ?? '', // that of the search stays, above the later one
      link: sheet?.querySelector('[role=alert] a')?.href ?? '',
      results: sheet?.querySelectorAll('.cover-results button').length ?? 0,
      pictures: [...(sheet?.querySelectorAll('.cover-results img') ?? [])].filter((img) => img.complete && img.naturalWidth > 1).length,
      ways: [...(sheet?.querySelectorAll('.cover-ways > *') ?? [])].map((way) => way.textContent.trim()),
      nothing: said('.cover-results > .notice').startsWith('No covers found'),
    };
  })()`);

async function openCoverSheet(book) {
  await go('#/library');
  const menu = `(() => {
    const tile = [...document.querySelectorAll('.tile')].find((t) => t.innerText.includes(${JSON.stringify(book.title)}));
    tile?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 400 }));
    return !!tile;
  })()`;
  await until(`${book.title} in the library`, 30 * SECOND, () => page(menu));
  await press('Edit book');
  await press('Change cover', 30 * SECOND);
  await until('the ways to another cover', 10 * SECOND, async () => (await coverSheet()).isOpen);
}

/** The search brought `found`: chooses a picture and saves it. The sheet is open again afterwards. */
async function takeFound(book, before, onTile, found, note) {
  expect(found.results, 'Open Library knows no cover of a well-known book');
  const { pictures } = await until('the pictures', 40 * SECOND, async () => { const now = await coverSheet(); return now.pictures && now; });
  note(`${found.results} covers found, ${pictures} of them drawn so far`);

  await page(`[...document.querySelectorAll('.cover-results button')].find((b) => b.querySelector('img')?.naturalWidth > 1).click(); 1`);
  const chosen = await until('the chosen picture', 45 * SECOND, async () => { const now = await coverSheet(); return (now.alert || now.state.startsWith('New cover')) && now; });
  if (chosen.alert) {
    expect(chosen.alert.includes("can't be saved from here. Open it, save it to your phone, then choose From device."), `Bard says "${chosen.alert}"`);
    expect(/^https:\/\/covers\.openlibrary\.org\/b\/id\/\d+-L\.jpg$/.test(chosen.link), 'the message has no link to the picture');
    note('NOT SAVED: Open Library does not let Bard keep the picture. The message and its link are there');
  } else {
    await press('Save');
    await until('the new cover on the tile', 20 * SECOND, async () => { const now = await onTile(); return !(await coverSheet()).isOpen && now && now !== before; });
    await until('the new cover in Drive', 20 * SECOND, async () => (await appFiles()).some((f) => f.name.startsWith(`edit-covers/${book.id}`)));
    note('SAVED: Open Library lets Bard keep the picture. It is on the tile and in Drive');
    await openCoverSheet(book);
  }
}

/**
 * Open Library is the real one, and whether it lets a page keep its pictures is up to it: this tells which of the two
 * happened.
 */
async function findCover(note) {
  const book = LANTERN;
  const onTile = () => page(`(() => {
    const tile = [...document.querySelectorAll('.tile')].find((t) => t.innerText.includes(${JSON.stringify(book.title)}));
    return /url\\("(blob:[^"]+)"\\)/.exec(tile?.querySelector('.cover')?.style.backgroundImage ?? '')?.[1] ?? null;
  })()`);
  await go('#/library');
  const before = await until('the cover on the tile', MINUTE, onTile);
  await openCoverSheet(book);
  await page(`(() => {
    const field = document.querySelector('#cover-words');
    field.value = 'Pride and Prejudice Jane Austen';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    return 1;
  })()`);
  await press('Search');
  const found = await until('an answer to the search', 30 * SECOND, async () => {
    const now = await coverSheet();
    return (now.results || now.nothing || now.alert) && now;
  });
  if (found.alert) {
    // Not Bard's fault when this PC gets no answer either.
    const answersHere = await fetch('https://openlibrary.org/search.json?q=emma&fields=cover_i&limit=1', { signal: AbortSignal.timeout(20 * SECOND) }).then((a) => a.ok, () => false);
    expect(!answersHere, `Open Library answers this PC, but Bard says "${found.alert}"`);
    note("NOT TRIED: Open Library didn't answer");
  } else {
    await takeFound(book, before, onTile, found, note);
  }

  // Android gives a page no picture from the clipboard.
  const { ways } = await coverSheet();
  expect(ways.join() === 'Search the web,From device', `the ways to another cover are ${ways.join(', ')}`);
  note(`no Paste image; the ways are ${ways.join(' and ')}`);
  await page('window.confirm = () => true; 1');
  await press('Back');
  await press('Cancel');
}

/** With `killed`, Bard is in the background and Android has ended it; without, it was left open under the lock. */
async function playLater(note, killed) {
  await start(LONG);
  if (killed) await key('HOME'); // `am kill` leaves the app on the screen alone, also under the lock
  await screenOff();
  await playsFor(25 * SECOND);
  await key('HEADSETHOOK');
  const { ms } = await untilPaused();
  note(await inDrive(LONG, ms));
  watch.every = 20 * SECOND;
  await sleep(15 * MINUTE);
  expect(await isAsleep(), 'the screen came on');
  note(`after 15 min: ${(await session()) ? 'the service is still there' : 'the service has gone by itself'}, the process ${(await pid()) ? 'lives' : 'is gone'}`);
  if (killed) {
    await shell(`am kill ${APP}`);
    await until('the end of the process', 10 * SECOND, async () => !(await pid()));
  }
  watch.every = 2 * SECOND;
  await key('HEADSETHOOK');
  const again = await untilPlaying();
  note(`Play goes on from ${clock(again.from)}`);
  expect(Math.abs(again.from - (ms - 2 * SECOND)) <= SECOND, `it should be 2 s before ${clock(ms)}`);
  await playsFor(8 * SECOND);
  await key('HEADSETHOOK');
  note(await inDrive(LONG, (await untilPaused()).ms));
}

/** Plays the book for long enough that Back has somewhere to go, and pauses it. */
async function pausedFor(book) {
  await start(book);
  await playsFor(20 * SECOND);
  await press('Pause');
  expect(await lastSound(), 'Android does not tell of the sound that there was');
  return untilPaused();
}

/** The same with a widget on the home screen. Drive has the place, so Bard can be ended. */
async function pausedBesideWidget(note) {
  await placeWidget();
  const paused = await pausedFor(LONG);
  note(await inDrive(LONG, paused.ms));
  return paused;
}

/** Play on the widget goes on from `ms`, or 2 s before it after a longer pause. */
async function playsFromWidget(ms, closed = false) {
  await tapWidget('Play', closed);
  const { from } = await untilPlaying(30 * SECOND);
  expect(from <= ms + SECOND && from >= ms - 3 * SECOND, `Play on the widget goes on from ${clock(from)}, not from ${clock(ms)}`);
  return `Play on the widget goes on from ${clock(from)}`;
}

/** The widget has no book, and a tap on it with Bard closed opens Bard and nothing else. */
async function tapEmpty() {
  await goToWidget();
  await untilWidget('Nothing playing yet');
  await endBard();
  const parts = await untilParts();
  expect(partOf(parts, 'Nothing playing yet'), `the widget says "${partOf(parts, 'background').about}"`);
  expect(!parts.some((n) => BOOKS.some((book) => `${n.text} ${n.about}`.includes(book.title))), 'the widget still names a book');
  expect(!parts.some((n) => /^widget_(cover|back|play|forward)/.test(n.id)), 'the widget still has a cover or buttons');
  const before = await lastSound();
  await tapWidget('background', true);
  await until('Bard on the screen', 30 * SECOND, isInFront);
  await until('the page', 30 * SECOND, () => page('document.querySelector("main") ? 1 : 0').catch(() => 0));
  for (const end = Date.now() + 5 * SECOND; Date.now() < end; await sleep(SECOND)) {
    expect(!(await hasService()), 'the tap started the service');
    expect(!(await shell('dumpsys notification')).includes(`pkg=${APP} `), 'there is a notification');
    expect(!(await page(`!!document.querySelector('.app-shell.player-open')`)), 'the tap opened the player');
  }
  expect((await lastSound()) === before, 'there was sound');
  return 'the widget is empty, and a tap opens Bard, without a service, a notification or sound';
}

const WATCH_SECRET = '48210123456789abcdef01234567';

/** Asks Bard as Garmin Connect asks for the watch. By hand, as `fetch` names the port of this PC. */
async function watchAsks() {
  const port = (await adb('forward', 'tcp:0', 'tcp:27315')).trim();
  undoCheck.push(() => adb('forward', '--remove', `tcp:${port}`).catch(() => {})); // a restart has ended it
  return (what, more = `Bard-Watch: ${WATCH_SECRET}`) => new Promise((done, failed) => {
    const body = JSON.stringify(what);
    const socket = connect({ host: '127.0.0.1', port: Number(port) }, () => socket.write(`POST /v1 HTTP/1.1\r\nHost: 127.0.0.1:27315\r\n${more}\r\nContent-Length: ${body.length}\r\n\r\n${body}`));
    let all = '';
    socket.setTimeout(15 * SECOND, () => socket.destroy(new Error('the watch gets no answer')));
    socket.on('data', (part) => (all += part)).on('error', failed).on('close', () => {
      const [head, said] = all.split('\r\n\r\n');
      if (!head.startsWith('HTTP/1.1 200')) done(head.split('\r\n')[0]);
      else done(JSON.parse(said));
    });
  });
}

/** Restarts Android, and waits until it can be used. The emulator itself runs on. */
async function restart() {
  watch.isAway = true;
  await stopFilm().catch(() => {});
  await adb('reboot').catch(() => {});
  await until('the end of Android', MINUTE, async () => !(await emulators()).includes(serial));
  await until('the emulator', 5 * MINUTE, async () => (await emulators()).includes(serial), 2 * SECOND);
  startLog();
  await leadToDrive();
  // Without the rule it would have asked the first emulator's fake Drive.
  expect(DRIVE_PORT === APP_PORT || !(await pid()), "Bard ran before its address led to this emulator's own fake Drive");
  await untilReady();
  expect(await hasRule(), NO_RULE); // Android starts its network meanwhile
  forwarded = { pid: '', port: '' };
  await sleep(20 * SECOND); // Android still starts much of its own
  await startFilm();
  await setForChecks();
  watch.isAway = false;
}

/** A page for Chrome that plays the demo file over and over; returns its address on the phone. */
async function otherSound() {
  const sound = readFileSync(at('../../web/demo/audio/cbr-no-xing.mp3'));
  const server = createServer((request, answer) => {
    const isSound = request.url === '/sound.mp3';
    answer.writeHead(200, { 'Content-Type': isSound ? 'audio/mpeg' : 'text/html' });
    answer.end(isSound ? sound : '<title>Another app</title><audio src="/sound.mp3" autoplay loop></audio>');
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address();
  const flags = '/data/local/tmp/chrome-command-line';
  undoCheck.push(() => { server.close(); server.closeAllConnections(); });
  undoCheck.push(async () => { if ((await adb('reverse', '--list')).includes(` tcp:${port} `)) await adb('reverse', '--remove', `tcp:${port}`); });
  undoCheck.push(() => shell(`am force-stop com.android.chrome; am clear-debug-app; rm -f ${flags}`));
  await adb('reverse', `tcp:${port}`, `tcp:${port}`);
  await shell(`am force-stop com.android.chrome; echo 'chrome --disable-fre --no-first-run --autoplay-policy=no-user-gesture-required' > ${flags}; am set-debug-app --persistent com.android.chrome`);
  return `http://127.0.0.1:${port}/`;
}

async function call(note, resumes) {
  await setSwitch('Resume after a call', resumes);
  await start(LONG);
  await screenOff();
  await playsFor(10 * SECOND);
  const number = '5551234';
  undoCheck.push(() => adb('emu', 'gsm', 'cancel', number).catch((error) => { if (halt.signal.aborted) throw error; })); // refused when it has ended
  await adb('emu', 'gsm', 'call', number);
  await until('silence while it rings', 10 * SECOND, async () => !(await native()).sound);
  const rang = await native();
  await sleep(3 * SECOND);
  await adb('emu', 'gsm', 'accept', number);
  await sleep(8 * SECOND);
  const during = await native();
  expect(!during.sound, 'it plays during the call');
  expect(Math.abs(during.offsetMs - rang.offsetMs) <= 500, 'the place moved during the call');
  note(`silent at ${clock(rang.offsetMs)} while it rings and during the call`);
  await adb('emu', 'gsm', 'cancel', number);
  if (resumes) {
    const again = await untilPlaying();
    const back = rang.offsetMs - again.from;
    expect(back > 0 && back <= 5 * SECOND, `it goes on ${back} ms before where it was cut off, not about 3 s`);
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

const putSetting = (space, name, was) => shell(was === 'null' ? `settings delete ${space} ${name}` : `settings put ${space} ${name} ${was}`);

/** For the checks; without a value, only a check changes it. */
const SETTINGS = [
  ['system', 'accelerometer_rotation', '0'], ['system', 'user_rotation', '0'], ['system', 'screen_off_timeout', String(30 * MINUTE)],
  ['system', 'notification_cooldown_enabled'], ['secure', 'lock_screen_lock_after_timeout', '0'], ['global', 'airplane_mode_on'],
];
/** Again after a restart, as the emulator sets some of them itself then. */
const setForChecks = async () => {
  for (const [space, name, value] of SETTINGS) if (value !== undefined) await putSetting(space, name, value);
};

/** Only then is there anything to put back. */
let isPrepared = false;

/** Notes everything of the phone that a check changes, in the folder of the run too, and then sets it. */
async function preparePhone() {
  const was = {};
  for (const [space, name] of SETTINGS) was[name] = (await shell(`settings get ${space} ${name}`)).trim();
  was.lockDisabled = (await shell('locksettings get-disabled')).trim();
  writeFileSync(join(LOGS, 'settings-before.json'), JSON.stringify(was, null, 1));

  undo.push(() => shell(`locksettings set-disabled ${was.lockDisabled}`));
  undo.push(() => airplane(was.airplane_mode_on === '1'));
  for (const [space, name, value] of SETTINGS) if (value !== undefined) undo.push(() => putSetting(space, name, was[name]));
  isPrepared = true;
  await setForChecks();
  await shell('locksettings set-disabled false');
}

/** Enters the key, and comes back from the browser, where the fake Drive says yes at once. */
async function signIn() {
  // Chrome's welcome would come first. Android 17 asks before an app reaches the PC with the fake Drive.
  await shell(`echo 'chrome --disable-fre --no-default-browser-check --no-first-run' > /data/local/tmp/chrome-command-line; am set-debug-app --persistent com.android.chrome; pm grant com.android.chrome android.permission.ACCESS_LOCAL_NETWORK 2>/dev/null || true`);
  await until('the field for the key', 15 * SECOND, () => page(`(() => {
    const field = [...document.querySelectorAll('label')].find((l) => l.innerText.includes('Client ID'))?.querySelector('input');
    if (!field) return false;
    field.value = ${JSON.stringify(`${KEY.id} ${KEY.secret}`)};
    field.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`));
  await press('Continue');
  await press('Sign in with Google');
  await until('Bard again after the browser', 60 * SECOND, async () => (await isInFront()) && page(`!document.body.innerText.includes('Finish signing in') && !location.hash.includes('key')`).catch(() => false));
}

/** An empty app, an empty place list, a connection, and the first start gone through. */
async function fresh(folder = 'Audiobooks') {
  if (!(await library()).some((f) => f.id === FROST.id)) throw new Error('"forget" has taken a book out of this fake Drive: stop it, and run this again');
  if (!(await hasRule())) throw new Error(NO_RULE);
  opened = null;
  await fake('offline', { offline: false });
  await fake('latency', { ms: 0 });
  await fake('speed', { bytesPerSecond: 0 });
  await calm();
  await shell(`pm clear ${APP}; pm grant ${APP} android.permission.ACCESS_LOCAL_NETWORK; pm grant ${APP} android.permission.POST_NOTIFICATIONS; pm grant ${APP} android.permission.RECORD_AUDIO`);
  for (const file of await appFiles()) await drive(`/${file.id}`, { method: 'DELETE' });
  await fake('replace-file', { fileId: `${LONG.id}-audio`, from: 'demo-frost-audio', times: LONG_COPIES });
  await show();
  await signIn();
  await press(folder, 30 * SECOND);
  await press(`Use “${folder}”`);
  await press('Go to library', 60 * SECOND);
  await until('the library', 15 * SECOND, () => page(`location.hash === '#/library'`));
}

/** Whatever a check left behind on the phone. Tells what is still there. */
async function calm() {
  const failed = await putBack(undoCheck);
  await airplane(false);
  await shell('dumpsys deviceidle unforce; dumpsys battery reset; settings put system user_rotation 0');
  return failed;
}

/** What the log must not hold. */
function secretsOf(files) {
  const names = files.filter((f) => f.name !== 'cover.png').map((f) => f.name.replace(/\.(m4b|mp3|epub)$/, ''));
  const words = new Set([TOKEN, KEY.secret, 'progress/', ...files.map((f) => f.id), ...names, ...names.map((n) => n.replace(/^Book \d+ - /, ''))]);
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

/** Android's log, into the file of the check. It ends when the phone restarts, and is then started anew. */
let logging = null;
function startLog(file = logging?.file) {
  logging?.child.kill();
  const out = openSync(file, 'a');
  const child = spawn(ADB, ['-s', serial, 'logcat', '-b', 'all', '-v', 'threadtime'], { stdio: ['ignore', out, 'ignore'], windowsHide: true });
  closeSync(out);
  logging = { file, child };
}

/** The parts of the film of this check, on the phone. A restart of the phone begins a new part. */
let film = [];
let isFilming = false;
async function startFilm() {
  if (!isFilming) return;
  const part = `/sdcard/bard-film-${film.length + 1}.mp4`;
  film.push(part);
  const child = spawn(ADB, ['-s', serial, 'shell', `screenrecord --time-limit 0 --size 540x1200 --bit-rate 1000000 ${part}`], { stdio: 'ignore', windowsHide: true });
  child.on('error', () => {});
}
/** Only when it is told to end does a film get written to its end. */
async function stopFilm() {
  if (!isFilming) return;
  await ask('pkill -INT screenrecord');
  await until('the end of the film', 15 * SECOND, async () => !(await ask('pidof screenrecord')).trim());
}
async function putFilmAway(name, isKept) {
  await stopFilm();
  const parts = film;
  film = [];
  const failed = [];
  for (const [i, part] of parts.entries()) {
    if (isKept) await adb('pull', part, join(LOGS, `${name}.failed${i ? `-${i + 1}` : ''}.mp4`)).catch(() => failed.push(i + 1));
  }
  if (parts.length) await shell(`rm -f ${parts.join(' ')}`);
  if (failed.length) throw new Error(`part ${failed.join(', ')} of ${parts.length} is missing`);
}

async function runCheck(name, check) {
  const lines = [];
  const note = (line) => lines.push(line);
  const logFile = join(LOGS, `${name}.logcat.txt`);
  watch = new Follower(BOOKS);
  let result = 'PASS';
  let reason = '';
  const fail = (why) => {
    if (result === 'PASS') result = 'FAIL';
    reason = [reason, why].filter(Boolean).join('; ');
  };

  await adb('logcat', '-b', 'all', '-c').catch(() => {});
  startLog(logFile);
  await startFilm();
  let before = [];
  try {
    await fresh(check.folder);
    before = await library();
    await watch.start();
    await check.run(note);
    await show();
    await sleep(6 * SECOND);
  } catch (error) {
    if (error instanceof NotRun) [result, reason] = ['NOT RUN', error.message];
    else {
      fail(error.message);
      await shot(`${name}.failed`).catch(() => {});
      // Why Android doesn't let a download run is said nowhere else.
      await ask(`dumpsys jobscheduler ${APP}`).then((jobs) => writeFileSync(join(LOGS, `${name}.jobs.txt`), jobs)).catch(() => {});
    }
  }
  watch.isAway = false;
  await watch.stop().catch((error) => fail(`the last look: ${error.message}`));
  // After Ctrl-C no command runs any more: `main` does this again.
  for (const wrong of await calm().catch((error) => [`cleaning up: ${error.message}`])) {
    fail(wrong);
    result = 'FAIL';
  }
  await sleep(SECOND).catch(() => {});
  logging.child.kill();
  if (halt.signal.aborted) return { name, title: check.title, result: 'NOT RUN', reason: 'stopped', lines };

  // What came to another fake Drive meanwhile was not seen here.
  if (!(await hasRule().catch(() => false))) {
    fail(NO_RULE);
    result = 'FAIL';
  }
  for (const wrong of watch.wrong()) {
    fail(wrong);
    result = 'FAIL'; // Also when the check could not be done to its end.
  }
  const gone = check.removes;
  const kept = (files) => files.filter((f) => !gone || !f.id.startsWith(gone)).map((f) => f.is).join('\n');
  const after = await library().catch(() => []);
  // Bard may add files, and only that: every one that was there is still there, as it was.
  const added = after.filter((f) => !before.some((b) => b.id === f.id));
  const isSame = kept(before) === kept(after.filter((f) => !added.includes(f)));
  if (!isSame) fail('a library file has changed');
  const came = added.map((f) => f.name).join(', ');
  if (result !== 'NOT RUN' && came !== (check.adds ?? '')) fail(`new in the library: ${came || 'nothing'}`);

  const log = readFileSync(logFile, 'utf8');
  const secrets = secretsOf(before);
  const found = leaks(log, secrets);
  writeFileSync(join(LOGS, `${name}.leaks.txt`), found.join('\n'));
  if (found.length) fail(`the log names a token, title, file id or address in ${found.length} lines (${name}.leaks.txt)`);
  if (log.length < 10_000) fail('the log is nearly empty, so it shows nothing');
  const crashes = log.split('\n').filter((l) => /FATAL EXCEPTION|ANR in/.test(l) && l.includes(APP)).length
    + (new RegExp(`Process: ${APP}`).test(log) ? 1 : 0);
  if (crashes) fail(`Bard crashed or hung (${name}.logcat.txt)`);
  await putFilmAway(name, result === 'FAIL').catch((error) => lines.push(`no film: ${error.message}`));

  lines.push(
    `${watch.places.length} versions of places came to Drive, places right: ${watch.wrong().length ? 'NO' : 'yes'}; `
    + `looks that failed: ${watch.missed.looks} of ${watch.looks.length + watch.missed.looks} at the phone, ${watch.missed.drive} at Drive`,
    `library ${isSame ? 'unchanged' : 'CHANGED'}${came && `, new: ${came}`}; `
    + `log of ${log.split('\n').length} lines searched for ${secrets.length} words and email addresses: ${found.length} found`,
  );
  writeFileSync(join(LOGS, `${name}.json`), JSON.stringify({ name, result, reason, lines, places: watch.places, looks: watch.looks }, null, 1));
  return { name, title: check.title, result, reason, lines };
}

/** Fails when no check could pass here any more. */
async function isFit() {
  if (!(await emulators()).includes(serial)) throw new Error(`${serial} is gone`);
  if (!(await hasRule())) throw new Error(NO_RULE);
  if (!(await library()).some((f) => f.id === FROST.id)) throw new Error('a book is gone from the fake Drive');
}

/** Prepares the phone, does the checks that `next` names until there is none, and puts everything back. */
async function runChecks(installs, next, tell) {
  try {
    await findFakeDrive();
    await findEmulator();
    if (installs || startedHere) {
      if (!existsSync(APK)) throw new Error('there is no demo APK: run `pnpm run demo-apk` first');
      await adb('install', '-r', '-g', APK);
    }
    if (!(await ask(`pm path ${APP}`)).trim()) throw new Error('the demo app is not on the emulator: use --install');
    await preparePhone();
    for (let name; !halt.signal.aborted && (name = await next());) {
      const began = Date.now();
      const done = await runCheck(name, CHECKS[name]);
      tell({ ...done, seconds: Math.round((Date.now() - began) / SECOND) });
      // A broken one must not take the checks that another one could do. After the one that takes a book there is no other.
      if (LANE && !halt.signal.aborted && !CHECKS[name].removes) await isFit();
    }
  } finally {
    const stopped = halt.signal.aborted;
    isEnding = true;
    halt = new AbortController();
    process.exitCode = stopped ? 130 : 1;
    if (isPrepared) {
      await untilReady().catch(() => {});
      for (const wrong of await calm().catch((error) => [`cleaning up: ${error.message}`])) console.error(wrong);
      if (forwarded.port) await adb('forward', '--remove', `tcp:${forwarded.port}`).catch(() => {});
    }
    for (const wrong of await putBack(undo)) console.error(wrong);
  }
  if (process.exitCode !== 130) process.exitCode = 0;
}

const APK = at('../app/build/outputs/apk/demo/debug/app-demo-debug.apk');
/** A later version of it, from `pnpm run newer-demo-apk`. */
const NEWER = at('../app/build/newer/');
/** Everything is being put back: a first Ctrl-C has nothing more to stop. */
let isEnding = false;
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGBREAK'];

/** One of several: the process that started it names the checks, hears the results and says when to stop. */
async function lane() {
  for (const signal of SIGNALS) process.on(signal, () => {}); // where Ctrl-C comes here too, the other process still decides
  for (const stream of [process.stdout, process.stderr]) stream.on('error', () => {}); // nobody listens when that one is gone
  let give = null;
  const stop = () => {
    if (!isEnding) halt.abort();
    give?.(null);
  };
  process.on('message', ({ name, order }) => {
    if (order === 'stop') stop();
    else if (order === 'leave') process.exit(130);
    else give?.(name);
  });
  process.on('disconnect', stop);
  // The other process may be gone; this one still puts everything back.
  const say = (message) => { if (process.connected) process.send(message, () => {}); };
  const next = () => new Promise((done) => {
    give = done;
    say({ asks: true });
  });
  isFilming = LANE.films;
  try {
    await runChecks(LANE.installs, next, (done) => say({ done }));
  } finally {
    if (process.connected) process.disconnect(); // or it would never end
  }
}

/** Free on this PC, so that nothing of somebody else is met there. */
const isFree = (port) => new Promise((done) => {
  const server = createPort().once('error', () => done(false));
  server.listen(port, '127.0.0.1', () => server.close(() => done(true)));
});
/** The first of these where `width` ports in a row are free. */
async function firstFree(ports, width) {
  for (const port of ports) {
    const row = await Promise.all(Array.from({ length: width }, (_, n) => isFree(port + n)));
    if (row.every(Boolean)) return port;
  }
  throw new Error('no free port for another emulator');
}

/** Every emulator has its own process: a check knows one phone, one fake Drive and one folder. */
async function runLanes(names, asked, installs, tell) {
  const running = await emulators();
  const wanted = process.env.ANDROID_SERIAL;
  if (!wanted && running.length > 1) throw new Error(`More than one emulator: set ANDROID_SERIAL to one of ${running.join(', ')}`);
  if (wanted && !running.includes(wanted)) throw new Error(`ANDROID_SERIAL is no running emulator: ${running.join(', ')}`);
  const { emulators: count, warning } = carried({ emulators: asked, starts: asked - (running.length ? 1 : 0), cores: availableParallelism(), freeBytes: freemem() });
  if (warning) console.error(warning);

  const devices = await run(ADB, ['devices']);
  const consoles = Array.from({ length: 16 }, (_, n) => 5554 + 2 * n);
  const drives = Array.from({ length: 50 }, (_, n) => UPDATE_PORT + 1 + n);
  const shared = new Shared(names);
  const children = new Set();
  const failed = [];
  const order = (what) => { for (const child of children) if (child.connected) child.send({ order: what }, () => {}); };
  let presses = 0;
  const onSignal = () => {
    presses++;
    if (presses === 1) console.error('Stopping, and putting everything back.');
    order(presses === 1 ? 'stop' : 'leave');
    if (presses > 1) setTimeout(() => process.exit(130), SECOND);
  };
  for (const signal of SIGNALS) process.on(signal, onSignal);

  const begin = async (number) => {
    // An emulator has a port for its console and the next one for adb.
    const port = number === 1 && running.length ? null : await firstFree(consoles.filter((p) => !devices.includes(`emulator-${p}\t`)), 2);
    const drivePort = number === 1 ? APP_PORT : await firstFree(drives, 1);
    if (presses) return null;
    const logs = join(LOGS, `emulator-${number}`);
    mkdirSync(logs);
    const env = { ...process.env, BARD_EMULATOR_LANE: JSON.stringify({ number, port, drivePort, logs, installs, films: isFilming }) };
    if (port) delete env.ANDROID_SERIAL;
    // Detached, or Windows ends it together with this process, and nothing is put back.
    const child = fork(fileURLToPath(import.meta.url), [], { env, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true, detached: true });
    children.add(child);
    for (const stream of [child.stdout, child.stderr]) {
      createInterface({ input: stream }).on('line', (line) => {
        if (line) console.log(`emulator ${number}: ${line}`);
      });
    }
    let isReady;
    const ready = new Promise((done) => { isReady = done; });
    const ended = new Promise((done) => {
      child.on('error', (error) => console.error(`emulator ${number}: ${error.message}`));
      child.on('message', (message) => {
        if (message.done) {
          shared.done(number);
          tell({ ...message.done, emulator: number });
        } else {
          isReady();
          const name = presses ? null : shared.next(number);
          if (child.connected) child.send({ name }, () => {});
        }
      });
      child.on('close', (code) => {
        children.delete(child);
        for (const name of shared.ended(number)) {
          tell({ name, title: CHECKS[name].title, result: 'NOT RUN', reason: presses ? 'stopped' : `emulator ${number} has failed`, lines: [], seconds: 0, emulator: number });
        }
        if (code !== 0 && !presses) failed.push(number); // null: ended from outside
        isReady();
        done();
      });
    });
    return { ready, ended };
  };

  const all = [];
  try {
    // One after the other: a start takes much of the PC, and the first ones work meanwhile.
    for (let number = 1; number <= Math.min(count, names.length) && !presses; number++) {
      const begun = await begin(number).catch((error) => {
        console.error(`emulator ${number}: ${error.message}`);
        failed.push(number);
      });
      if (!begun) break; // the others do all of it
      all.push(begun.ended);
      await begun.ready;
    }
  } finally {
    await Promise.all(all);
    for (const signal of SIGNALS) process.off(signal, onSignal);
  }
  if (presses) process.exitCode = 130;
  else {
    for (const name of shared.left()) tell({ name, title: CHECKS[name].title, result: 'NOT RUN', reason: 'no emulator was left for it', lines: [], seconds: 0 });
    if (failed.length) process.exitCode = 1;
  }
  return failed;
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--list')) return Object.entries(CHECKS).forEach(([name, { title }]) => console.log(`${name.padEnd(16)}${title}`));
  const { names, leftOut, emulators: count, installs, films } = optionsOf(args, CHECKS);
  isFilming = films;
  const chosen = inOrder(names, CHECKS, count);
  mkdirSync(LOGS, { recursive: true });

  const results = [];
  const say = (line) => {
    console.log(line);
    appendFileSync(join(LOGS, 'results.txt'), `${line}\n`);
  };
  const tell = (done) => {
    results.push(done);
    say(`${done.result.padEnd(8)}${done.name}: ${done.title} (${done.seconds} s${done.emulator ? `, emulator ${done.emulator}` : ''})`);
    if (done.reason) say(`        ${done.result === 'FAIL' ? 'because' : 'as'} ${done.reason}`);
    for (const line of done.lines) say(`        ${line}`);
  };
  let failed = [];
  if (count > 1) failed = await runLanes(chosen, count, installs, tell);
  else {
    for (const signal of SIGNALS) {
      process.on(signal, () => {
        if (halt.signal.aborted) process.exit(130);
        console.error('Stopping, and putting everything back.');
        halt.abort();
      });
    }
    await runChecks(installs, async () => chosen.shift(), tell);
  }
  const total = (result) => results.filter((r) => r.result === result).length;
  say(`${total('PASS')} passed, ${total('FAIL')} failed, ${total('NOT RUN')} not run`);
  if (failed.length) say(`Emulator ${failed.join(' and ')} failed: see what it said above`);
  if (leftOut.length) say(`Left out by --quick: ${leftOut.join(', ')}`);
  console.log(`The logs are in ${LOGS}`);
  if (process.exitCode !== 130 && total('FAIL')) process.exitCode = 1;
}

(LANE ? lane() : main()).catch((error) => {
  console.error(error.message);
  process.exitCode ||= 1;
});

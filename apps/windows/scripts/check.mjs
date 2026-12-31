/**
 * `node apps/windows/scripts/check.mjs <bard.exe>`: drives the demo app (`pnpm -C apps/windows demo`) the way a listener
 * would, against the fake Drive and its fake Google sign-in on this PC. Windows only. It needs no key and no account.
 *
 * It starts its own fake Drive and its own Bard, and stops only those. The demo app keeps to itself: its books, its
 * places and its key are not those of a Bard that is installed. What it leaves is under `.superpowers/logs/windows/`.
 */
import { execFile, spawn } from 'node:child_process';
import { appendFileSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const at = (path) => fileURLToPath(new URL(path, import.meta.url));
const { chromium } = createRequire(at('../../web/package.json'))('@playwright/test');

const EXE = resolve(process.argv[2] ?? at('../target/debug/bard.exe'));
const PORT = 9333;
const DRIVE = 'http://127.0.0.1:5190';
const ID = 'io.github.vshti.bard.demo';
const LOGS = at('../../../.superpowers/logs/windows/');
mkdirSync(LOGS, { recursive: true });
const log = (name, text) => appendFileSync(join(LOGS, name), text);

function expect(good, what) {
  if (!good) throw new Error(what);
}
async function until(what, ask, ms = 15_000) {
  const end = Date.now() + ms;
  let last;
  for (;;) {
    try {
      const answer = await ask();
      if (answer) return answer;
      last = undefined;
    } catch (e) {
      last = e;
    }
    if (Date.now() > end) throw new Error(`${what}: not within ${ms / 1000} s${last ? ` (${last.message.split('\n')[0]})` : ''}`);
    await sleep(250);
  }
}
const powershell = async (...args) => (await run('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', ...args])).stdout.trim();
const media = async (...args) => JSON.parse(await powershell('-File', at('media.ps1'), ...args));

const fakeDrive = async (route, body) => {
  const res = await fetch(`${DRIVE}/__test/${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  expect(res.ok, `the fake Drive said ${res.status} to ${route}`);
};

// ---- Bard

let bard, browser, page;
/** What the page complains about. */
const complaints = [];

function launch(args = []) {
  const child = spawn(EXE, args, { env: { ...process.env, BARD_DEBUG_PORT: String(PORT) }, stdio: ['ignore', 'pipe', 'pipe'] });
  child.ended = new Promise((done) => child.on('exit', (code) => done(code)));
  for (const out of [child.stdout, child.stderr]) out.on('data', (d) => log('bard.log', d));
  return child;
}
async function start(...args) {
  bard = launch(args);
  await attach();
}
/** The small player at the tray is a page of its own. */
const isSmall = (url) => new URL(url).search === '?tray';
async function attach() {
  browser = await until('Bard starts', () => chromium.connectOverCDP(`http://127.0.0.1:${PORT}`), 60_000);
  page = await until('its page', () => browser.contexts()[0]?.pages().find((p) => !isSmall(p.url())));
  page.setDefaultTimeout(15_000);
  page.on('console', (m) => {
    log('page.log', `${m.type()}: ${m.text()}\n`);
    if (/Content Security Policy|Refused to/i.test(m.text())) complaints.push(m.text());
  });
  await page.waitForLoadState();
  await page.locator('.app-shell, .setup-screen').first().waitFor();
  page.on('pageerror', (e) => complaints.push(String(e)));
  // For the log: what becomes of each call to play.
  await page.evaluate(() => {
    const media = HTMLMediaElement.prototype;
    if (media.told) return;
    media.told = true;
    const { play, pause } = media;
    const say = (el, what) => console.debug(`${performance.now().toFixed()} ${what} ready=${el.readyState} network=${el.networkState} at=${el.currentTime} ${document.visibilityState} ${el.src.slice(0, 60)}`);
    media.play = function () {
      say(this, 'play');
      const done = play.call(this);
      done.then(() => say(this, 'plays'), (e) => say(this, `no play: ${e}`));
      return done;
    };
    media.pause = function () {
      say(this, 'pause');
      pause.call(this);
    };
  });
}
const invoke = (what, args) => page.evaluate(([what, args]) => window.__TAURI_INTERNALS__.invoke(what, args), [what, args]);
/** By the menu of the icon beside the clock. */
const tray = (item) => invoke('press_tray', { item });
/**
 * Bard's window mustn't go while Playwright holds the page: it makes the page believe that it is still seen, and about
 * once in fifteen times the page then stands still until the window is back. Without it that never happened in 1600.
 * So what makes the window go is asked for first, and happens once the connection is closed; `attach` afterwards.
 */
async function letGo(act, arg) {
  await page.evaluate(([act, arg]) => void setTimeout(() => (act === 'click' ? document.querySelector(arg).click() : window.__TAURI_INTERNALS__.invoke('press_tray', { item: arg })), 1_000), [act, arg]);
  await browser.close(); // only the connection
}
/** Started once more, Bard shows the window of the one that runs. */
async function startAgain() {
  const second = launch();
  const code = await Promise.race([second.ended, sleep(15_000, 'still there', { ref: false })]);
  if (code === 'still there') second.kill();
  expect(code !== 'still there', 'a second Bard runs');
  await until('the window', isShown);
}
async function quit() {
  await letGo('tray', 'quit');
  const code = await Promise.race([bard.ended, sleep(10_000, 'still there', { ref: false })]);
  expect(code === 0, `Bard ended with ${code}`);
}
const windows = async (...args) => {
  const all = JSON.parse(await powershell('-File', at('windows.ps1'), '-Id', String(bard.pid), ...args));
  log('windows.log', `${JSON.stringify(all)}\n`);
  return all;
};
const isShown = async () => (await windows()).some((w) => w.title === 'Bard' && w.visible);
/**
 * What the page says of `document.visibilityState`. Playwright makes a page it holds believe that it is always seen,
 * so its connection is closed; `attach` afterwards.
 */
async function seen() {
  await browser.close(); // only the connection
  const [target] = (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).filter((t) => t.type === 'page' && !isSmall(t.url));
  const line = new WebSocket(target.webSocketDebuggerUrl);
  try {
    return await new Promise((done, fail) => {
      setTimeout(() => fail(new Error('the page says nothing')), 5_000);
      line.onerror = () => fail(new Error('no connection to the page'));
      line.onopen = () => line.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: 'document.visibilityState' } }));
      line.onmessage = (m) => done(JSON.parse(m.data).result.result.value);
    });
  } finally {
    line.close();
  }
}
/** Seconds into the chapter. */
const place = async () => {
  const [, m, s] = /(\d+):(\d\d)$/.exec(await page.locator('.cp-elapsed').first().textContent());
  return Number(m) * 60 + Number(s);
};
const playButton = () => page.locator('.player .ctl-play').getAttribute('aria-label');
const plays = () => until('it plays', async () => (await playButton()) === 'Pause');
const stops = () => until('it stops', async () => (await playButton()) === 'Play');

async function openLantern() {
  await page.evaluate(() => (location.hash = '#/library'));
  await page.getByRole('button', { name: /^The Lantern Road,/ }).first().click();
  await page.locator('.app-shell.player-open').waitFor();
}

// ---- what is checked, each on what the one before left

const checks = {
  async 'the first start asks for a key of the type Desktop app'() {
    await start();
    await page.getByText('Desktop app').waitFor();
    await until('the window', isShown);
    await page.getByLabel('Client ID').fill('1234-demo.apps.googleusercontent.com');
    await page.getByLabel('Client secret').fill('demo-secret');
    await page.getByRole('button', { name: 'Continue' }).click();
  },
  async 'signing in, and choosing the folder'() {
    await page.getByRole('button', { name: 'Sign in with Google' }).click();
    await page.getByRole('button', { name: 'Audiobooks', exact: true }).click();
    await page.getByRole('button', { name: 'Use “Audiobooks”' }).click();
    await page.getByRole('button', { name: 'Go to library' }).click();
    await page.getByRole('button', { name: /^The Lantern Road,/ }).first().waitFor();
  },
  async 'a book plays, and goes on in time'() {
    await openLantern();
    await plays();
    const [from, began] = [await place(), Date.now()];
    await sleep(6_000);
    const [heard, passed] = [(await place()) - from, (Date.now() - began) / 1000];
    expect(Math.abs(heard - passed) < 2.5, `${heard} s heard in ${passed.toFixed(1)} s`);
  },
  async 'Windows shows the book by its name, with its cover and place'() {
    const shown = await until('the media controls', async () => {
      const m = await media();
      log('media.log', `${JSON.stringify(m)}\n`);
      return m.found && m.status === 'Playing' && m.end > 0 && m.cover && m;
    });
    expect(`${shown.title} ${shown.album}`.includes('Lantern'), `it shows ${JSON.stringify(shown)}`);
    expect(Math.abs(shown.end - 180) < 2, `it says the file ends at ${shown.end} s`);
  },
  async 'the media keys pause, play, skip and jump'() {
    await media('-Press', 'pause');
    await stops();
    await until('Windows says paused', async () => (await media()).status === 'Paused');
    const before = await place();
    await media('-Press', 'forward');
    await until('it skipped', async () => (await place()) >= before + 5);
    await media('-Press', 'play');
    await plays();
    await media('-Press', 'seek', '-To', '125');
    await until('it jumped into the third chapter', async () => (await place()) >= 5 && (await place()) < 20);
  },
  async 'closing the window leaves the book playing, unseen'() {
    await browser.close(); // see `letGo`
    try {
      await windows('-Close');
      await until('the window goes', async () => !(await isShown()));
      await until('the page knows that nobody looks', async () => (await seen()) === 'hidden');
      const from = (await media()).position;
      await sleep(6_000);
      const heard = (await media()).position - from;
      expect(heard > 3 && heard < 10, `${heard} s heard in 6 s behind the closed window`);
    } finally {
      await attach();
    }
  },
  async 'starting Bard again brings the window back, and no second Bard'() {
    await startAgain();
    try {
      await until('the page is seen', async () => (await seen()) === 'visible');
    } finally {
      await attach();
    }
    await plays();
  },
  async 'the icon beside the clock pauses and plays'() {
    await tray('toggle');
    await stops();
    await tray('toggle');
    await plays();
  },
  async 'a page of the web never opens inside Bard'() {
    const was = page.url();
    await page.evaluate(() => void (location.href = 'https://example.com/'));
    await sleep(1_500);
    expect(page.url() === was && browser.contexts()[0].pages().length === 1, `Bard shows ${page.url()}`);
    expect(await page.evaluate(() => window.open('https://example.com/') === null), 'a second window came');
  },
  async 'the title bar finds a book, and works the window'() {
    await page.keyboard.press('Control+k');
    await page.getByRole('combobox', { name: 'Search your library' }).fill('salt');
    await page.getByRole('option', { name: /Salt and Starlight/ }).waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('option').first().waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: 'Maximize' }).click();
    await page.getByRole('button', { name: 'Restore' }).click();
    await page.getByRole('button', { name: 'Maximize' }).waitFor();
    await letGo('click', '.title-bar button[aria-label="Close"]');
    try {
      await until('the window goes', async () => !(await isShown()));
      await startAgain();
    } finally {
      await attach();
    }
    await plays();
  },
  async 'the small player beside the clock works the book, and sets the timer'() {
    await tray('icon');
    const small = await until('the small player', () => browser.contexts()[0].pages().find((p) => isSmall(p.url())));
    small.setDefaultTimeout(15_000);
    small.on('pageerror', (e) => complaints.push(String(e)));
    const isOpen = async () => (await windows()).some((w) => w.title === 'Bard, small player' && w.visible);
    await until('its window', isOpen);
    await small.getByText('The Lantern Road').waitFor();
    await small.getByRole('button', { name: 'Pause' }).click();
    await stops();
    await small.getByRole('button', { name: 'Play', exact: true }).click();
    await plays();
    await small.getByRole('button', { name: 'Sleep timer' }).click();
    await small.getByRole('button', { name: '30 min' }).click();
    await small.getByRole('button', { name: /^Sleep timer, (30:00|29:)/ }).waitFor();
    await tray('sleep:off');
    await small.getByRole('button', { name: 'Sleep timer', exact: true }).waitFor();
    await small.screenshot({ path: join(LOGS, 'small-player.png') });
    await page.screenshot({ path: join(LOGS, 'bard.png') });
    await small.getByRole('button', { name: 'Open Bard' }).click();
    await until('it goes', async () => !(await isOpen()));
    await sleep(500); // the same click would not open it again
    await tray('icon');
    await until('its window', isOpen);
    await sleep(1_000);
    expect(await isOpen(), 'it went by itself');
    await tray('show');
    await until('it goes when something else is used', async () => !(await isOpen()));
  },
  async 'pinned, the small player stays, goes where it is dragged, and opens there again'() {
    const NAME = 'Bard, small player';
    const window = async () => (await windows()).find((w) => w.title === NAME && w.visible);
    await sleep(500); // it has only just gone: the same click would not open it again
    await tray('icon');
    const small = await until('the small player', () => browser.contexts()[0].pages().find((p) => isSmall(p.url())));
    const from = await until('its window', window);
    await small.getByRole('button', { name: 'Pin', exact: true }).click();
    try {
      await small.getByRole('button', { name: 'Close' }).waitFor();
      await tray('show');
      await sleep(1_500);
      expect(await window(), 'it went though it is pinned');
      await windows('-Title', NAME, '-Right', '-300', '-Down', '-200');
      const to = await until('it moves', async () => {
        const w = await window();
        return w && w.x !== from.x && w;
      });
      expect(Math.abs(to.x - from.x + 300) < 20 && Math.abs(to.y - from.y + 200) < 20, `dragged from ${from.x}, ${from.y} to ${to.x}, ${to.y}`);
      await small.screenshot({ path: join(LOGS, 'pinned.png') });
      await sleep(1_000);
      await tray('icon');
      await until('the icon closes it', async () => !(await window()));
      await sleep(500);
      await tray('icon');
      const again = await until('its window again', window);
      expect(again.x === to.x && again.y === to.y, `left at ${to.x}, ${to.y}, opened at ${again.x}, ${again.y}`);
    } finally {
      // Left pinned, it would be in the way of what comes next.
      if (await small.getByRole('button', { name: 'Close' }).count()) await small.getByRole('button', { name: 'Pin', exact: true }).dispatchEvent('click');
    }
    await small.getByRole('button', { name: 'Close' }).waitFor({ state: 'detached' });
    await tray('show');
    await until('unpinned, it goes', async () => !(await window()));
  },
  async 'a narrated ebook shows its lines in the small player'() {
    await tray('toggle');
    await stops();
    await page.evaluate(() => (location.hash = '#/settings/folders'));
    await page.getByRole('button', { name: 'Add a folder' }).click();
    await page.getByRole('button', { name: 'Ebooks', exact: true }).click();
    await page.getByRole('button', { name: 'Use “Ebooks”' }).click();
    await page.evaluate(() => (location.hash = '#/library'));
    await page.getByRole('button', { name: /^Tidewater,/ }).first().click();
    // A first look at an ebook opens its text.
    await page.getByRole('button', { name: 'Listen' }).click();
    await page.locator('.app-shell.player-open').waitFor();
    // From a page that nobody read aloud, Listen doesn't start by itself.
    await sleep(1000);
    await stops();
    await page.locator('.player').getByRole('button', { name: 'Play', exact: true }).click();
    await plays();
    await tray('icon');
    const small = await until('the small player', () => browser.contexts()[0].pages().find((p) => isSmall(p.url())));
    const line = async () => (await small.locator('.lines .now').textContent()).trim();
    const first = await until('a line', line);
    const edges = async () => {
      const w = (await windows()).find((w) => w.title === 'Bard, small player');
      return { height: w.bottom - w.y, bottom: w.bottom };
    };
    const tall = await until('room for the lines', async () => {
      const has = (await small.evaluate(() => innerHeight)) > 250;
      return has && (await edges());
    });
    await until('the next line', async () => (await line()) !== first, 30_000);
    await small.screenshot({ path: join(LOGS, 'lines.png') });
    const choose = async (text) => {
      await small.getByRole('button', { name: 'Text in this player' }).click();
      await small.getByRole('button', { name: new RegExp(`^${text}`) }).click();
    };
    await choose('Current sentence');
    await small.locator('.lines.one .now').waitFor();
    await small.screenshot({ path: join(LOGS, 'one-line.png') });
    await choose('Audiobook only');
    await small.locator('.lines').waitFor({ state: 'detached' });
    await until('it shrinks, and stands where it stood', async () => (await edges()).height < tall.height - 80 && Math.abs((await edges()).bottom - tall.bottom) < 3);
    await small.screenshot({ path: join(LOGS, 'audiobook-only.png') });
    await choose('Three lines');
    await until('the lines again', line);
    await until('it grows again', async () => (await edges()).height === tall.height && (await edges()).bottom === tall.bottom);
    await small.getByRole('button', { name: 'What did they just say?' }).click();
    const said = small.locator('.sentences button');
    await said.first().waitFor();
    await small.screenshot({ path: join(LOGS, 'just-said.png') });
    await said.first().click();
    await small.locator('.sentences .saying').waitFor();
    await stops(); // the book waits
    await small.locator('.sentences .saying').waitFor({ state: 'detached' });
    await small.getByRole('button', { name: 'What did they just say?' }).click();
    await until('the lines after it', line);
    await small.getByRole('button', { name: 'Play', exact: true }).click();
    await plays();
    await small.getByRole('button', { name: 'Open Bard' }).click();
    await openLantern();
    await plays();
  },
  async 'quitting keeps the place, and the next start is still signed in'() {
    await tray('toggle');
    await stops();
    await tray('forward'); // moved just before the end
    await sleep(300);
    const left = await place();
    await quit();
    await start();
    await openLantern();
    await until('the book is open', async () => (await place()) > 0);
    const now = await place();
    expect(now >= left - 3 && now <= left + 6, `left at ${left} s, now at ${now} s`);
  },
  async 'a book downloads into the folder of downloads'() {
    await page.evaluate(() => (location.hash = '#/library'));
    await page.getByRole('button', { name: /^Salt and Starlight,/ }).first().click();
    await page.locator('.app-shell.player-open').waitFor();
    await plays();
    await tray('toggle');
    await stops();
    await page.getByRole('button', { name: 'Book menu' }).click();
    await page.getByRole('button', { name: /^Download \(/ }).click();
    await page.evaluate(() => (location.hash = '#/downloads'));
    await page.getByRole('button', { name: 'Remove Salt and Starlight' }).waitFor();
    const { path: folder } = await invoke('downloads_folder');
    await page.getByText(folder).waitFor();
    const [book] = readdirSync(folder);
    expect(readdirSync(join(folder, book)).some((f) => f.endsWith('-audio')), `in ${folder}: ${readdirSync(join(folder, book))}`);
  },
  async 'without a connection the downloaded book plays, also after a new start'() {
    await fakeDrive('offline', { offline: true });
    await quit();
    await start();
    await page.evaluate(() => (location.hash = '#/library'));
    await page.getByRole('button', { name: /^Salt and Starlight,/ }).first().click();
    await page.locator('.app-shell.player-open').waitFor();
    await plays();
    const from = await place();
    await until('it goes on', async () => (await place()) >= from + 3);
    await fakeDrive('offline', { offline: false });
  },
  async 'a removed download leaves nothing behind'() {
    await page.evaluate(() => (location.hash = '#/downloads'));
    await page.getByRole('button', { name: 'Remove Salt and Starlight' }).click();
    const { path: folder } = await invoke('downloads_folder');
    await until('the folder is empty', () => readdirSync(folder).length === 0);
  },
  async 'the key for Gemini is kept by Windows, also after a new start'() {
    const settings = () => page.evaluate(() => (location.hash = '#/settings'));
    const kept = () => page.getByText('Your Gemini key is on this device').waitFor();
    await settings();
    await page.getByLabel('Your Gemini key').fill('a-made-up-key-123');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await kept();
    expect((await run('cmdkey', ['/list'])).stdout.includes(`${ID}.gemini`), 'Windows has no such key');
    await quit();
    await start();
    await settings();
    await kept();
    await page.locator('.set-dict', { hasText: 'Your Gemini key' }).getByRole('button', { name: 'Remove' }).click();
    await page.getByLabel('Your Gemini key').waitFor();
    expect((await invoke('gemini_key')) === null, 'it is still there');
  },
  async 'a backup is saved as a file, and read again'() {
    await page.evaluate(() => (location.hash = '#/settings'));
    await page.getByRole('button', { name: 'Save a backup' }).click();
    await page.getByText(/is saved\.$/).waitFor({ timeout: 40_000 });
    const folder = join(process.env.LOCALAPPDATA, ID);
    const [name] = readdirSync(folder).filter((n) => /^Bard backup .*\.json$/.test(n));
    const { app, files } = JSON.parse(readFileSync(join(folder, name), 'utf8'));
    expect(app === 'bard' && Object.keys(files).some((n) => n.startsWith('progress/')), `it holds ${Object.keys(files ?? {})}`);
    await page.getByLabel('Backup file').setInputFiles(join(folder, name));
    await page.getByText(/^This backup is from/).waitFor({ timeout: 40_000 });
  },
  async 'started by Windows it waits beside the clock'() {
    const list = () => powershell('-Command', "(Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run').PSObject.Properties.Value -join '|'");
    const mine = `"${EXE}" --hidden`.toLowerCase();
    await page.evaluate(() => (location.hash = '#/settings'));
    await page.getByLabel('Start with Windows').check();
    await until('Windows knows', async () => (await list()).toLowerCase().includes(mine));
    await quit();
    await start('--hidden');
    await sleep(2_000);
    expect(!(await isShown()), 'its window shows');
    try {
      expect((await seen()) === 'hidden', 'the page believes that somebody looks');
    } finally {
      await attach();
    }
    await tray('show');
    await until('the window', isShown);
    try {
      await until('the page is seen', async () => (await seen()) === 'visible');
    } finally {
      await attach();
    }
    await page.evaluate(() => (location.hash = '#/settings'));
    await page.getByLabel('Start with Windows').uncheck();
    await until('Windows forgets it', async () => !(await list()).toLowerCase().includes(mine));
  },
  async 'closing the window ends Bard, once that is chosen'() {
    await page.getByLabel('Keep playing when the window is closed').uncheck();
    await until('it is kept', async () => !(await invoke('habits')).keepInTray);
    await browser.close(); // see `letGo`
    await windows('-Close');
    const code = await Promise.race([bard.ended, sleep(10_000, 'still there', { ref: false })]);
    expect(code === 0, `Bard ended with ${code}`);
    await start();
    await invoke('set_keep_in_tray', { on: true });
  },
  async 'signing out asks for the sign-in again, and keeps the key'() {
    await invoke('sign_out');
    await page.reload();
    await page.getByRole('button', { name: 'Sign in with Google' }).waitFor();
    await quit();
  },
  async 'the page complained of nothing'() {
    expect(complaints.length === 0, complaints.join('\n'));
  },
};

// ----

/** A demo of an earlier run would be signed in already. Only the demo's own folder and key. */
async function clean() {
  rmSync(join(process.env.LOCALAPPDATA, ID), { recursive: true, force: true });
  for (const name of [ID, `${ID}.gemini`]) await run('cmdkey', [`/delete:${name}`]).catch(() => {});
}

let failed = false;
const drive = spawn(process.execPath, [at('../../web/node_modules/vite/bin/vite.js'), '--mode', 'fake-drive'], { cwd: at('../../web'), stdio: ['ignore', 'pipe', 'pipe'] });
for (const out of [drive.stdout, drive.stderr]) out.on('data', (d) => log('fake-drive.log', d));
try {
  await clean();
  await until('the fake Drive', async () => (await fetch(`${DRIVE}/drive/v3/files`)).status === 401, 60_000);
  for (const [name, check] of Object.entries(checks)) {
    const began = Date.now();
    try {
      await check();
      console.log(`PASS  ${name} (${((Date.now() - began) / 1000).toFixed(1)} s)`);
    } catch (e) {
      failed = true;
      console.log(`FAIL  ${name}\n      ${e.message}`);
      if (page) await page.screenshot({ path: join(LOGS, `${name.replace(/[^a-z]+/gi, '-').slice(0, 60)}.png`), timeout: 5_000 }).catch(() => {});
      if (!page) break; // it never started
    }
  }
} finally {
  if (bard && bard.exitCode === null) bard.kill();
  drive.kill();
}
process.exit(failed ? 1 : 0);

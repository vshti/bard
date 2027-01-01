/**
 * Plan 3.1 Task 11: the screens of the Android app (mode `android-demo`) in Chromium, at the size they have on a phone.
 * The app, its platform and Capacitor's bridge are the real ones; the native part and Drive are scripted, in the page.
 */
import { expect, test, type Page } from '@playwright/test';
import type { BardPlugin } from '../../src/platform/capacitor/bridge';
import type { PagePhone } from './androidPage';
import { dragBy, openBook, playerSettled, wakePhone } from './helpers';
import { openEbook, pageText, showBars, still } from './readerHelpers';

declare const phone: PagePhone;

/** Every method of `BardPlugin`; `listen` is the only one with a callback. */
const METHODS: Exclude<keyof BardPlugin, 'listen'>[] = [
  'load', 'play', 'pause', 'seek', 'setRate', 'setVolume', 'setEffects', 'setSleep', 'takeNap', 'heard', 'dropHeard', 'marks', 'dropMarks', 'watch', 'setWatch', 'allowWatch', 'forgetWatches', 'voice', 'setVoice', 'learnPress', 'allowMicrophone', 'mayWrite', 'putHandoff', 'putProgress',
  'setPhone', 'letGo', 'leave', 'actOnBack', 'leaveScreen', 'takeBack', 'returned', 'putCover', 'putPdf', 'openPdf', 'pdfPage', 'closePdf', 'download', 'cancelDownload', 'removeDownload', 'setDownloads', 'downloads', 'isSignedIn', 'setGoogleKey', 'googleKey', 'openSignInAgain', 'giveUpSignIn', 'getToken', 'signIn', 'signOut', 'device', 'setPageKeys', 'screenLight', 'setScreenLight',
  'along', 'setTells', 'callPhone', 'leavePhone', 'askPhone', 'allowPaired', 'openAndroid', 'putLastBooks', 'addPlayButton', 'version', 'checkUpdate', 'loadUpdate', 'installUpdate', 'sharedFiles', 'readShared', 'dropShared',
];

/** What Android puts into the page before the app runs. */
async function installPhone(page: Page, signedIn: boolean, ebooks = false): Promise<void> {
  await page.addInitScript(
    ({ methods, signedIn, ebooks }) => {
      const w = window as unknown as Record<string, unknown>;
      const ready = import(/* @vite-ignore */ `${location.origin}/tests/e2e/androidPage.ts`)
        .then((m: typeof import('./androidPage')) => m.startPhone(signedIn, ebooks))
        .then((started) => (w.phone = started));
      const call = async (_plugin: string, method: string, ...args: unknown[]) =>
        ((await ready).bard as unknown as Record<string, (...a: unknown[]) => unknown>)[method]!(...args);
      w.androidBridge = {};
      w.Capacitor = {
        PluginHeaders: [
          { name: 'Bard', methods: [{ name: 'listen', rtype: 'callback' }, ...methods.map((name) => ({ name, rtype: 'promise' }))] },
        ],
        nativePromise: call,
        nativeCallback: call,
      };
      const real = window.fetch.bind(window);
      window.fetch = async (input, init) => {
        const url = input instanceof Request ? input.url : String(input);
        return url.startsWith('http://10.0.2.2:') ? (await ready).request(url, init) : real(input, init);
      };
    },
    { methods: METHODS, signedIn, ebooks },
  );
}

/** A signed-in phone whose listener chooses the folder, as at the first start. */
async function gotoLibrary(page: Page): Promise<void> {
  await installPhone(page, true);
  await page.goto('/');
  await chooseFolder(page);
}
async function chooseFolder(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Audiobooks', exact: true }).click();
  await page.getByRole('button', { name: 'Use “Audiobooks”' }).click();
  await page.getByRole('button', { name: 'Go to library' }).click();
  await expect(page.getByRole('button', { name: /^The Lantern Road,/ })).toBeVisible();
}
const back = (page: Page): Promise<void> => page.evaluate(() => phone.bard.back());
const timesLeft = (page: Page): Promise<number> => page.evaluate(() => phone.bard.calls.filter((c) => c === 'leaveScreen').length);
const playPause = (page: Page) => page.locator('.ctl-play');

test('the first start: the key, the sign-in, the folder', async ({ page }) => {
  await installPhone(page, false);
  await page.goto('/');
  await expect(page.getByText('Step 1 of 4')).toBeVisible();
  await expect(page.getByText(/redirect|origin/i)).toHaveCount(0);
  await page.getByLabel('Client ID').fill('12-abc.apps.googleusercontent.com GOCSPX-a-made-up-secret');
  await expect(page.getByLabel('Client secret')).toHaveValue('GOCSPX-a-made-up-secret');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Sign in with Google' }).click();
  await expect(page.getByText('Step 3 of 4')).toBeVisible();
  await chooseFolder(page);
});

test('signed in as before 2027: Bard goes on, and asks for a key that can be added there', async ({ page }) => {
  await gotoLibrary(page);
  await page.evaluate(() => sessionStorage.setItem('old', 'true'));
  await page.goto('/');
  await expect(page.getByText('Bard now signs in with your own Google key')).toBeVisible();
  await page.getByRole('button', { name: 'Add key' }).click();
  await expect(page.getByText('Step 1 of 2')).toBeVisible();
  await page.getByLabel('Client ID').fill('12-abc.apps.googleusercontent.com GOCSPX-a-made-up-secret');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Sign in with Google' }).click();
  await expect(page.getByRole('button', { name: 'Resume' }).or(page.getByRole('button', { name: /^The Lantern Road,/ })).first()).toBeVisible();
  await expect(page.getByText('your own Google key')).toHaveCount(0);
});

test('Bard reaches the edges of the screen, and nothing to press or read lies under Android’s bars', async ({ page }) => {
  const [top, bottom] = [40, 24];
  const { width, height } = page.viewportSize()!;
  await gotoLibrary(page);
  await expect(page.locator('meta[name=viewport]')).toHaveAttribute('content', /viewport-fit=cover/);
  await (await page.context().newCDPSession(page)).send('Emulation.setSafeAreaInsetsOverride' as never, { insets: { top, bottom } } as never);
  const box = async (what: string) => (await page.locator(what).first().boundingBox())!;
  await expect.poll(async () => (await box('.content input[type=search]')).y).toBeGreaterThanOrEqual(top);
  const tabs = await box('.tabbar');
  expect(tabs.y + tabs.height).toBe(height - bottom - 10); // it floats
  const tab = await box('.tabbar .tab');
  expect(tab.y + tab.height).toBeLessThanOrEqual(height - bottom);
  await page.mouse.wheel(0, 200);
  expect(await page.evaluate(() => getComputedStyle(document.querySelector('.app-shell')!, '::before').height)).toBe(`${top}px`);

  await openBook(page, 'The Lantern Road');
  await playerSettled(page, 'open');
  await wakePhone(page);
  const scene = await box('.player-scene');
  expect([scene.x, scene.y, scene.width, scene.height]).toEqual([0, 0, width, height]);
  expect((await box('.player-collapse')).y).toBeGreaterThanOrEqual(top);
  const controls = await box('.player-controls');
  expect(controls.y + controls.height).toBeLessThanOrEqual(height - bottom);
  expect(await page.locator('.player-scene').evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(0);
});

test('a PDF of an audiobook: native draws its pages', async ({ page }) => {
  await gotoLibrary(page);
  await openBook(page, 'The Quiet Engine');
  await wakePhone(page);
  await page.getByRole('button', { name: 'Maps and PDFs' }).click();
  await page.getByRole('button', { name: 'Booklet' }).click();
  const picture = page.locator('.maps-area img');
  const src = () => picture.getAttribute('src');
  await expect(page.getByText('Page 1 of 2')).toBeVisible();
  await expect.poll(() => picture.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(3);
  const first = await src();
  await page.getByRole('button', { name: 'Next page' }).click();
  await expect.poll(src).not.toBe(first);
  await expect(page.getByText('Page 2 of 2')).toBeVisible();
  await back(page);
  await expect(page.locator('.maps-panel')).toHaveCount(0);
  expect(await page.evaluate(() => phone.bard.pdf.open)).toBe(false);
  expect(await page.evaluate(() => phone.bard.pdf.bytes)).toBeGreaterThan(500);
});

test('downloads: from the menu, waiting, on its way, failed, there, and gone', async ({ page }) => {
  await gotoLibrary(page);
  await openBook(page, 'The Lantern Road');
  await wakePhone(page);
  await page.getByRole('button', { name: 'Book menu' }).click();
  await page.getByRole('button', { name: /^Download \(/ }).click();
  await page.evaluate(() => (location.hash = '#/downloads'));
  const row = page.getByRole('listitem').filter({ hasText: 'The Lantern Road' });
  await expect(row).toContainText('0%');
  const id = await page.evaluate(() => [...phone.bard.account.loading.keys()][0]!);
  await page.evaluate((id) => phone.bard.downloadGoes(id, 1000, 'wifi'), id);
  await expect(row).toContainText('Waiting for Wi-Fi');
  await expect(page.getByText('Downloads are removed if you uninstall Bard.')).toBeVisible();
  await page.evaluate((id) => phone.bard.downloadFails(id, 'changed'), id);
  await expect(row).toContainText('This file changed in Drive. Refresh your library, then retry');
  for (const width of [360, 412]) {
    await page.setViewportSize({ width, height: 780 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    const title = (await row.locator('.dl-title').boundingBox())!;
    expect(title.width).toBeGreaterThan(110); // the reason leaves room for it
    await expect(row.getByRole('button', { name: 'Cancel' })).toBeInViewport({ ratio: 1 });
  }
  await row.getByRole('button', { name: 'Retry' }).click();
  await expect(row).toContainText('0%');
  await page.evaluate((id) => phone.bard.downloadEnds(id), id);
  await row.getByRole('button', { name: 'Remove The Lantern Road' }).click();
  await expect(page.getByText(/No downloads yet/)).toBeVisible();
});

test('the switches of the phone', async ({ page }) => {
  await gotoLibrary(page);
  await page.evaluate(() => (location.hash = '#/settings'));
  const wifi = page.getByLabel('Download on Wi-Fi only');
  await expect(wifi).toBeChecked();
  await wifi.uncheck();
  await expect.poll(() => page.evaluate(() => phone.bard.account.wifiOnly)).toBe(false);
  await expect(page.getByLabel('Pause when headphones disconnect')).toBeChecked();
  const afterCall = page.getByLabel('Resume after a call');
  await expect(afterCall).toBeChecked();
  await afterCall.uncheck();
  await expect.poll(() => page.evaluate(() => phone.native.phone)).toEqual({ pauseOnUnplug: true, resumeAfterCall: false, shake: true, bedtime: null, lines: false });
  await page.getByLabel('Shake to extend sleep timer').uncheck();
  await expect.poll(() => page.evaluate(() => phone.native.phone?.shake)).toBe(false);
});

test('it plays through the native part, and shows what was heard with the screens away', async ({ page }) => {
  await gotoLibrary(page);
  await openBook(page, 'The Lantern Road');
  await wakePhone(page);
  await playPause(page).click();
  await expect(playPause(page)).toHaveAccessibleName('Pause');
  await page.evaluate(() => phone.native.player.reach(20_000));
  await expect(page.locator('.cp-elapsed')).toHaveText('0:20');
  await page.evaluate(async () => {
    phone.native.leaveScreen();
    await phone.native.leave();
    phone.native.hear(45_000);
    phone.native.showAgain();
  });
  await expect(page.locator('.cp-elapsed')).toHaveText('0:45');
  const place = () => page.evaluate(() => JSON.parse(phone.drive.appData('progress/demo-lantern-m4b.json')?.text ?? '{}').partOffsetMs);
  await expect.poll(place, { timeout: 20_000 }).toBe(45_000);
});

test('Back: the menu, the player, Home, and then the background', async ({ page }) => {
  await gotoLibrary(page);
  await openBook(page, 'The Lantern Road');
  await wakePhone(page);
  await page.getByRole('navigation', { name: 'Player options' }).getByRole('button', { name: 'Speed' }).click();
  await expect(page.getByRole('dialog', { name: 'Speed' })).toBeVisible();
  await back(page);
  await expect(page.getByRole('dialog', { name: 'Speed' })).toBeHidden();
  await playerSettled(page, 'open');
  await back(page);
  await playerSettled(page, 'closed');
  await expect(page).toHaveURL(/#\/library$/);
  await back(page);
  await expect(page).toHaveURL(/#\/$/);
  expect(await timesLeft(page)).toBe(0);
  await back(page);
  await expect.poll(() => timesLeft(page)).toBe(1);
});

test('Back while a slider is held: nothing is sought, and the player stays', async ({ page }) => {
  await gotoLibrary(page);
  await openBook(page, 'The Lantern Road');
  await wakePhone(page);
  const slider = page.getByRole('slider', { name: 'Book position' });
  const box = (await slider.boundingBox())!;
  const y = box.y + box.height / 2;
  const seeks = () => page.evaluate(() => phone.bard.calls.filter((c) => c === 'seek').length);
  await page.mouse.move(box.x + box.width * 0.3, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.6, y, { steps: 4 });
  await expect.poll(async () => Number(await slider.inputValue())).toBeGreaterThan(0.5);
  await back(page);
  await expect(slider).toHaveValue('0');
  await page.mouse.move(box.x + box.width * 0.8, y, { steps: 4 });
  await page.mouse.up();
  await playerSettled(page, 'open');
  await expect(slider).toHaveValue('0');
  expect(await seeks()).toBe(0);
  await page.mouse.click(box.x + box.width * 0.5, y); // the next press counts
  await expect.poll(seeks).toBe(1);
});

test('Back during a drag lets the player go back to where it was', async ({ page }) => {
  await gotoLibrary(page);
  await openBook(page, 'The Lantern Road');
  const top = () => page.locator('.player-scene').evaluate((el) => Math.round(el.getBoundingClientRect().top));
  const held = await dragBy(page, { x: 205, y: 250 }, { x: 0, y: 300 }, { with: 'touch', ms: 300, release: false });
  expect(await top()).toBeGreaterThan(100);
  await back(page);
  await expect.poll(top).toBe(0);
  await held.by({ x: 0, y: 100 }, 100);
  await held.release();
  await playerSettled(page, 'open');
  expect([await top(), await timesLeft(page)]).toEqual([0, 0]);
});

test('the keyboard does not cover the field, nor do the bars that rise with it', async ({ page }) => {
  await gotoLibrary(page);
  await openBook(page, 'The Lantern Road');
  await page.evaluate(() => (location.hash = '#/settings'));
  await playerSettled(page, 'closed');
  const field = page.getByLabel('Device name');
  await field.evaluate((el) => el.scrollIntoView({ block: 'end' }));
  await page.evaluate(() => scrollBy(0, 160)); // just above the small player
  await field.click();
  await page.setViewportSize({ width: 411, height: 527 });
  const free = () =>
    page.evaluate(() => {
      const { top, bottom, left } = document.activeElement!.getBoundingClientRect();
      return [top, bottom].every((y) => document.elementFromPoint(left + 20, y === top ? y + 4 : y - 4) === document.activeElement);
    });
  await expect.poll(free).toBe(true);
});

test('what goes wrong is said, with a way on, clear of the player and its buttons', async ({ page }) => {
  await gotoLibrary(page);
  await openBook(page, 'The Lantern Road');
  await wakePhone(page);
  await playPause(page).click();
  await expect(playPause(page)).toHaveAccessibleName('Pause');
  await page.evaluate(() => phone.bard.silence('waiting'));
  await expect(page.locator('.player').getByText('Waiting for sound…').filter({ visible: true }).first()).toBeVisible();
  await page.evaluate(() => {
    phone.bard.silence(null);
    phone.bard.stopFor('NoConnection');
  });
  const notice = page.getByRole('alert');
  await expect(notice).toHaveText(/^No connection, so the sound stopped\. Your place is saved\./);
  const box = (await notice.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(411);
  const again = notice.getByRole('button', { name: 'Try again' });
  expect((await again.boundingBox())!.height).toBeLessThan(50); // on one line
  await page.getByRole('button', { name: 'Book menu' }).click({ trial: true }); // not under the notice
  await again.click();
  await expect(notice).toBeHidden();
  await expect(playPause(page)).toHaveAccessibleName('Pause');
});

for (const width of [360, 411]) {
  test(`no screen is wider than a phone of ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 640 });
    await gotoLibrary(page);
    for (const hash of ['#/', '#/library', '#/series', '#/finished', '#/settings', '#/settings/folders', '#/player']) {
      await page.evaluate((h) => (location.hash = h), hash);
      await expect(page).toHaveURL(new RegExp(`${hash}$`));
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), hash).toBeLessThanOrEqual(0);
    }
  });
}

test('a new version is offered in Settings, and what went wrong with it is told', async ({ page }) => {
  await gotoLibrary(page);
  await page.evaluate(() => (location.hash = '#/settings'));
  const row = page.locator('.set-dict', { hasText: 'Version of Bard' });
  await expect(row).toContainText('December 3');
  await row.getByRole('button', { name: 'Check for updates' }).click();
  await expect(row).toContainText('This is the newest version.');
  await page.evaluate(() => (phone.bard.update = { version: '27.101.5', fails: 'not-allowed' }));
  await row.getByRole('button', { name: 'Check for updates' }).click();
  await expect(row).toContainText('New version of Bard');
  await expect(page.locator('.update-toast')).toHaveCount(0);
  await page.evaluate(() => (location.hash = '#/library'));
  await expect(page.locator('.update-toast')).toContainText('New version of Bard');
  const { x, width } = (await page.locator('.update-toast').boundingBox())!;
  expect(x).toBeGreaterThanOrEqual(0);
  expect(x + width).toBeLessThanOrEqual(page.viewportSize()!.width);
  await page.evaluate(() => (location.hash = '#/settings'));
  await row.getByRole('button', { name: 'Update' }).click();
  await expect(row).toContainText('Bard may not install updates yet');
  await page.evaluate(() => (phone.bard.update = { version: '27.101.5' }));
  await row.getByRole('button', { name: 'Try again' }).click();
  await expect.poll(() => page.evaluate(() => phone.bard.update.installed)).toBe(true);
});

test('the play button goes into Quick Settings', async ({ page }) => {
  await gotoLibrary(page);
  await page.evaluate(() => (location.hash = '#/settings'));
  const row = page.locator('.set-dict', { hasText: 'Play button in Quick Settings' });
  await row.getByRole('button', { name: 'Add' }).click();
  await expect(row).toContainText('It is there.');
});

test('reading along: the paired phone reads aloud, and the page here turns by itself', async ({ page }) => {
  await page.setViewportSize({ width: 674, height: 896 });
  await page.addInitScript(() => localStorage.setItem('bard-e-ink', 'true'));
  await installPhone(page, true, true);
  await page.goto('/');
  await page.getByRole('button', { name: 'Ebooks', exact: true }).click();
  await page.getByRole('button', { name: 'Use “Ebooks”' }).click();
  await page.getByRole('button', { name: 'Go to library' }).click();
  await page.evaluate(() => phone.bard.bluetooth.paired.push({ address: '00:11', name: 'Galaxy S25' }));
  await page.evaluate(() => (location.hash = '#/settings'));
  await page.getByRole('combobox', { name: 'Follow my phone' }).selectOption('Galaxy S25');
  await openEbook(page, 'Tidewater');
  await expect.poll(() => page.evaluate(() => phone.bard.bluetooth.called)).toBe('00:11');
  const says = (ms: number, plays = true, file = 1) =>
    page.evaluate(({ ms, plays, file }) => phone.bard.phoneSays({ v: 1, book: 'demo-tidewater', file: `demo-tidewater!OEBPS/audio/${file}.wav`, ms, rate: 1, plays, sounds: plays, device: 'other', at: Date.now() }), { ms, plays, file });
  await says(0);
  await expect(page.getByText('The voice is on Galaxy S25')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Pause narration' })).toBeVisible();
  await still(page);
  const first = await pageText(page);
  await says(60_000);
  await expect.poll(() => pageText(page)).not.toBe(first);
  await says(2000, true, 2);
  await still(page);
  await expect.poll(() => pageText(page)).toContain('Fog');
  await page.getByRole('button', { name: 'Pause narration' }).click();
  expect(await page.evaluate(() => phone.bard.bluetooth.asked)).toEqual([{ do: 'pause' }]);
  await says(2500, false, 2);
  await expect(page.getByRole('button', { name: 'Play narration' })).toBeVisible();
  // Turned on by hand, and the phone goes on: asked, not taken away.
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await still(page);
  const mine = await pageText(page);
  await says(3000, true, 2);
  await expect(page.getByText('Galaxy S25 is reading this book aloud')).toBeVisible();
  expect(await pageText(page)).toBe(mine);
  await page.getByRole('button', { name: 'Follow', exact: true }).click();
  await expect.poll(() => pageText(page)).not.toBe(mine);
  await showBars(page);
  await page.getByRole('button', { name: 'Stop following' }).click();
  await expect(page.getByRole('button', { name: 'Follow', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Close book' }).click();
  await expect.poll(() => page.evaluate(() => phone.bard.bluetooth.called)).toBeNull();
});

test('a Garmin watch is let in by its code, and its bookmark is in the list', async ({ page }) => {
  await gotoLibrary(page);
  await page.evaluate(() => (location.hash = '#/settings'));
  await page.getByRole('checkbox', { name: 'Garmin watch as a remote' }).click();
  await expect(page.getByText('Open Bard on your watch now.')).toBeVisible();
  await page.evaluate(() => (phone.bard.garmin.code = '4821'));
  await expect(page.getByText('A watch shows 4821')).toBeVisible();
  await page.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(page.getByText('Your watch is connected')).toBeVisible();
  await page.evaluate(() => phone.bard.watchMarks({ id: 7, book: 'demo-lantern-m4b', file: 'demo-lantern-m4b', ms: 61_000, bookMs: 61_000, at: Date.now() }));
  const marks = () => page.evaluate(() => JSON.parse(phone.drive.appData('bookmarks/demo-lantern-m4b.json')?.text ?? '{}').bookmarks?.map((b: { partOffsetMs: number }) => b.partOffsetMs));
  await expect.poll(marks).toEqual([61_000]);
  expect(await page.evaluate(() => phone.bard.marksThere)).toEqual([]);
  await page.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(page.getByText('Open Bard on your watch now.')).toBeVisible();
});

test('commands by voice: the microphone is asked for, a press is learnt, and what was heard is shown', async ({ page }) => {
  await gotoLibrary(page);
  await page.evaluate(() => (location.hash = '#/settings'));
  const box = page.getByRole('checkbox', { name: 'Voice commands from glasses or headphones' });
  await page.evaluate(() => (phone.bard.allowsMicrophone = false));
  await box.click();
  await expect(page.getByText('Android doesn’t let Bard use the microphone.')).toBeVisible();
  await expect(box).not.toBeChecked();
  await page.evaluate(() => (phone.bard.allowsMicrophone = true));
  await box.click();
  await expect(box).toBeChecked();
  await expect(page.getByText('Then make the press that should start a command')).toBeVisible();
  await page.evaluate(() => Object.assign(phone.bard.ear, { learns: false, key: 'previous', device: 'Adventurer', listens: true }));
  await expect(page.getByText('Listening…')).toBeVisible();
  const last = { atMs: 1, words: 'bookmark', understood: true, did: 'Bookmark set.', trouble: null, microphone: 'Adventurer', loudest: 60 };
  await page.evaluate((last) => Object.assign(phone.bard.ear, { listens: false, last }), last);
  await expect(page.getByText('I heard “bookmark”. Bookmark set.')).toBeVisible();
  await expect(page.getByText('On Adventurer. It no longer skips there.')).toBeVisible();
  await page.evaluate((last) => Object.assign(phone.bard.ear, { last: { ...last, words: null, understood: false, did: null, trouble: 'noMicrophone' } }), last);
  await expect(page.getByText('turn on calls')).toBeVisible();
  await page.getByRole('button', { name: 'Change', exact: true }).click();
  await expect(page.getByText('Then make the press that should start a command')).toBeVisible();
  await page.evaluate(() => Object.assign(phone.bard.ear, { learns: false }));
  await expect(page.getByText('No press arrived.')).toBeVisible();
  await box.click();
  await expect(page.getByText('No press arrived.')).toBeHidden();
});

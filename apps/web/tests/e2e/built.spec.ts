/**
 * Plan 4.2 Task 1: the finished build, with its content policy. Demo mode on
 * `vite preview`, on a port of its own.
 */
import { readFileSync } from 'node:fs';
import { deflateRawSync } from 'node:zlib';
import { expect, test, type Page } from '@playwright/test';
import { ATTACKS, rawChapter } from '../../src/dev/hostileEpub';
import { begin, gotoDemo, hush, playerSettled } from './helpers';
import { openEbook, pageText } from './readerHelpers';

/** As a listener does: there is no source here for `openBook` of the helpers. */
async function openBook(page: Page, title: string, opts: { plays?: boolean } = {}): Promise<void> {
  await page.evaluate(() => (location.hash = '#/library'));
  await begin(page, page.getByRole('button', { name: new RegExp(`^${title},`) }).first());
  await playerSettled(page, 'open');
  if (opts.plays !== false) await hush(page);
}

// The build leaves the demo's sound out, so it comes from the folder.
test.beforeEach(({ page }) => page.route('**/demo/audio/*', (route) =>
  route.fulfill({ path: `demo/audio/${new URL(route.request().url()).pathname.split('/').at(-1)}`, contentType: 'audio/mpeg' })));

test('the policy alone holds a hostile book, chapter by chapter as it came', async ({ page }) => {
  const seen: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes('/leak')) seen.push(r.url());
  });
  // Playwright names also those the policy stops before they are sent.
  page.on('requestfailed', (r) => {
    const at = r.failure()?.errorText === 'csp' ? seen.indexOf(r.url()) : -1;
    if (at >= 0) seen.splice(at, 1);
  });
  await gotoDemo(page);
  const chapters = ATTACKS.map((a) => [a.name, rawChapter(a)] as [string, string]);
  await page.evaluate(async (list) => {
    for (const [, source] of list) {
      for (const type of ['application/xhtml+xml', 'text/html']) {
        const frame = document.createElement('iframe');
        frame.setAttribute('sandbox', 'allow-same-origin allow-scripts');
        await new Promise((done) => {
          frame.onload = done;
          frame.src = URL.createObjectURL(new Blob([source], { type }));
          document.body.append(frame);
          setTimeout(done, 1000);
        });
        const doc = frame.contentDocument;
        for (const a of doc?.querySelectorAll<HTMLElement>('p, rect, details') ?? []) a.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        for (const a of doc?.querySelectorAll<HTMLElement>('a[href^="javascript"], a.js') ?? []) a.click();
        await new Promise((r) => setTimeout(r, 30));
        frame.remove();
      }
    }
  }, chapters);
  expect(await page.evaluate(() => (window as { pwned?: unknown }).pwned)).toBeUndefined();
  await expect.poll(() => seen).toEqual([]);
  // Bard's own page goes on.
  await openBook(page, 'The Lantern Road');
});

test('Bard itself works under the policy, without one report of it', async ({ page }) => {
  const reports: string[] = [];
  page.on('console', (m) => {
    if (/content security policy/i.test(m.text())) reports.push(m.text());
  });
  page.on('pageerror', (e) => reports.push(e.message));
  await gotoDemo(page);
  await expect(page.locator('[style*="blob:"], img[src^="blob:"]').first()).toBeVisible();
  await openBook(page, 'The Lantern Road', { plays: false });
  await expect(page.locator('.player .ctl-play[aria-label="Pause"]')).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.querySelector('audio')?.currentTime ?? 1)).toBeGreaterThan(0);
  await gotoDemo(page, { scenario: 'first-run' });
  await expect(page.locator('main, .app-shell').first()).toBeVisible();
  expect(reports).toEqual([]);
});

test('an ebook is read, searched and dressed under the policy, without one report of it', async ({ page }) => {
  const reports: string[] = [];
  page.on('console', (m) => m.type() === 'error' && reports.push(m.text()));
  page.on('pageerror', (e) => reports.push(e.message));
  await gotoDemo(page);
  await openEbook(page, 'Tidewater');
  await expect.poll(() => pageText(page)).toContain('Map of the Sound');
  await page.getByRole('button', { name: 'Show side panel' }).click();
  await page.getByRole('tab', { name: 'Pinned' }).click();
  await page.getByRole('button', { name: 'Pin this page' }).click();
  await expect(page.getByRole('region', { name: 'Pinned pages' })).toBeVisible();
  await page.getByRole('button', { name: 'Close side panel' }).click();
  await page.locator('.reader').getByRole('button', { name: 'Search' }).click();
  await page.getByRole('searchbox').fill('Marit untied');
  await page.locator('.reader-hit').first().click();
  await expect.poll(() => pageText(page)).toContain('Marit untied');
  const font = page.waitForResponse((r) => r.url().includes('/fonts/') && r.ok());
  await page.getByRole('button', { name: 'How the page looks' }).click();
  await page.getByRole('button', { name: 'OpenDyslexic' }).click();
  await font;
  await page.waitForTimeout(300);
  expect(reports).toEqual([]);
});

/** Plan 4.3 Task 9: what no demo shows, as it has no service worker: a sound that lies inside a file in Drive. */
test('the service worker gives a sound out of the middle of an EPUB, stored and packed, and jumps in it', async ({ page, context }) => {
  const mp3 = readFileSync('demo/audio/cbr-no-xing.mp3').subarray(0, 1_500_000);
  const packed = deflateRawSync(mp3);
  const before = Buffer.alloc(12_345, 7);
  const epub = Buffer.concat([before, mp3, before, packed, before]);
  const asked: Array<{ range: string | undefined; token: string | undefined }> = [];
  await context.route('https://www.googleapis.com/**', async (route) => {
    const headers = await route.request().allHeaders();
    asked.push({ range: headers.range, token: headers.authorization });
    const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(headers.range ?? '')!;
    await route.fulfill({
      status: 206,
      headers: { 'access-control-allow-origin': '*', 'content-type': 'application/epub+zip', 'content-range': `bytes ${from}-${to}/${epub.length}` },
      body: epub.subarray(Number(from), Number(to) + 1),
    });
  });
  await gotoDemo(page);
  await page.evaluate(async () => {
    // The service worker's own names, with a key and a token that are nobody's.
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open('earmark-auth', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('auth');
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    const tokens = { accessToken: 'made-up', refreshToken: 'made-up', expiresAt: Date.now() + 3_600_000 };
    db.transaction('auth', 'readwrite').objectStore('auth').put({ credentials: { clientId: 'x', clientSecret: 'x' }, tokens }, 'state');
    await navigator.serviceWorker.register('/sw.js');
    if (!navigator.serviceWorker.controller) await new Promise((done) => navigator.serviceWorker.addEventListener('controllerchange', done, { once: true }));
  });
  const play = (query: string) =>
    page.evaluate(async (src) => {
      const audio = new Audio(src);
      audio.muted = true;
      await audio.play();
      const { duration } = audio;
      audio.currentTime = 60;
      await new Promise((done) => audio.addEventListener('seeked', done, { once: true }));
      const from = audio.currentTime;
      await new Promise((done) => setTimeout(done, 600));
      const to = audio.currentTime;
      audio.src = '';
      return { duration, from, went: to - from };
    }, `/stream/epub-1?ext=mp3&${query}`);

  const stored = await play(`at=${before.length}&size=${mp3.length}`);
  expect(stored.duration).toBeGreaterThan(80);
  expect(stored.from).toBeCloseTo(60, 0);
  expect(stored.went).toBeGreaterThan(0.2);
  const inside = (r: string | undefined, at: number, size: number): boolean => {
    const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(r ?? '')!;
    return Number(from) >= at && Number(to) < at + size;
  };
  expect(asked.length).toBeGreaterThan(0);
  expect(asked.every((a) => a.token === 'Bearer made-up' && inside(a.range, before.length, mp3.length))).toBe(true);

  asked.length = 0;
  const at = 2 * before.length + mp3.length;
  const unpacked = await play(`at=${at}&size=${mp3.length}&packed=${packed.length}`);
  expect(unpacked.from).toBeCloseTo(60, 0);
  expect(unpacked.went).toBeGreaterThan(0.2);
  expect(asked.map((a) => a.range)).toEqual([`bytes=${at}-${at + packed.length - 1}`]); // once, however often it jumps
});

test('"Calm loud scenes" turns a loud one down, and neither speech nor the policy minds', async ({ page }) => {
  const reports: string[] = [];
  page.on('console', (m) => /error|warning/.test(m.type()) && reports.push(m.text()));
  page.on('pageerror', (e) => reports.push(e.message));
  // What Bard loads, and that it loaded: Playwright doesn't see the request.
  await page.addInitScript(() => {
    const add = AudioWorklet.prototype.addModule;
    AudioWorklet.prototype.addModule = function (src) {
      return add.call(this, src).then(() => void Object.assign(window, { calmScript: String(src) }));
    };
    const source = AudioContext.prototype.createMediaElementSource;
    AudioContext.prototype.createMediaElementSource = function (heard) {
      Object.assign(window, { heard });
      return source.call(this, heard);
    };
  });
  await gotoDemo(page);
  await openBook(page, 'The Lantern Road', { plays: false });
  await page.getByRole('navigation', { name: 'Player options' }).getByRole('button', { name: 'Volume', exact: true }).click();
  await page.getByRole('checkbox', { name: 'Calm loud scenes' }).check();
  const loaded = (): Promise<string | undefined> => page.evaluate(() => (window as { calmScript?: string }).calmScript);
  await expect.poll(loaded).toContain('calm');
  const src = (await loaded())!;
  const at = (): Promise<number> => page.evaluate(() => (window as unknown as { heard: HTMLAudioElement }).heard.currentTime);
  const from = await at();
  await expect.poll(at).toBeGreaterThan(from + 1);
  // The same script, with sounds whose loudness is known.
  const change = await page.evaluate(async (src) => {
    const db = (x: Float32Array): number => 10 * Math.log10(x.reduce((sum, v) => sum + v * v, 0) / x.length);
    const changes: number[] = [];
    for (const peak of [0.12, 0.7]) {
      const ctx = new OfflineAudioContext(2, 3 * 44_100, 44_100);
      await ctx.audioWorklet.addModule(src);
      const calm = new AudioWorkletNode(ctx, 'bard-calm');
      calm.port.postMessage(true);
      const tone = new OscillatorNode(ctx, { frequency: 220 });
      const gain = new GainNode(ctx, { gain: peak });
      tone.connect(gain).connect(calm).connect(ctx.destination);
      tone.start();
      await new Promise((done) => setTimeout(done, 100));
      const out = (await ctx.startRendering()).getChannelData(1).subarray(44_100);
      changes.push(db(out) - 20 * Math.log10(peak / Math.SQRT2));
    }
    return changes;
  }, src);
  expect(change[0]).toBeCloseTo(0, 1);
  expect(change[1]).toBeLessThan(-7);
  expect(change[1]).toBeGreaterThan(-12);
  expect(reports).toEqual([]);
});

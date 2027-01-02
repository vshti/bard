/**
 * Two browsers with Bard in them, really connected (WebRTC), that meet at one place as at the hidden folder of one Drive.
 */
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { firstCrossing, hold, openEbook, showBars } from './readerHelpers';
import { wikimedia } from './wikimedia';

// A browser hides the address of this computer behind a name that only the network's own service knows.
test.use({ launchOptions: { args: ['--disable-features=WebRtcHideLocalIpsWithMdns', '--autoplay-policy=no-user-gesture-required'] } });

type Files = Map<string, { text: string; version: string }>;

async function open(browser: Browser, files: Files, hash: string, options: Parameters<Browser['newContext']>[0] = {}): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ baseURL: test.info().project.use.baseURL, viewport: test.info().project.use.viewport, ...options });
  let last = 0;
  await context.exposeFunction('meetAt', (what: string, name: string, text: string) => {
    if (what === 'list') return [...files].map(([name, { version }]) => ({ name, version }));
    if (what === 'get') return files.get(name) ?? null;
    if (what === 'del') return void files.delete(name);
    last = Math.max(last + 1, Date.now());
    const version = new Date(last).toISOString();
    files.set(name, { text, version });
    return { version };
  });
  const page = await context.newPage();
  await page.goto(`/?latency=0${hash}`);
  return { context, page };
}

async function link(page: Page): Promise<void> {
  await page.evaluate(() => (location.hash = '#/settings'));
  await page.getByLabel('Link my devices').check();
}

/** Where its player is. It doesn't know for a moment while it changes over to another sound. */
async function ms(page: Page): Promise<number> {
  type Demo = { __demo: { player: { where(): { offsetMs: number } | null } } };
  return (await page.waitForFunction(() => (window as unknown as Demo).__demo.player.where())).evaluate((at) => at!.offsetMs);
}

test('what one device plays carries on at the other, at the same moment', async ({ browser }) => {
  const files: Files = new Map();
  const pc = await open(browser, files, '', { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0' });
  const pad = await open(browser, files, '', { userAgent: 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) Safari/605.1' });
  await link(pc.page);
  await link(pad.page);
  await expect(pad.page.locator('.set-dict', { hasText: 'Your PC' })).toContainText('Linked', { timeout: 20_000 });
  await expect(pc.page.locator('.set-dict', { hasText: 'iPadLinked' })).toBeVisible();

  await pc.page.evaluate(() => (location.hash = '#/'));
  await pad.page.evaluate(() => (location.hash = '#/'));
  await pc.page.getByRole('button', { name: /^Continue|^Resume|^Play/ }).first().click();
  const bar = pad.page.locator('.carry-bar');
  await expect(bar).toContainText('Your PC is playing “', { timeout: 15_000 });
  await pad.page.waitForTimeout(1_500);
  if (process.env.SHOTS) await pad.page.screenshot({ path: `${process.env.SHOTS}/carry-${test.info().project.name}.png` });

  await bar.getByRole('button', { name: 'Carry on here' }).click();
  await expect(pad.page.getByRole('button', { name: 'Pause' }).first()).toBeVisible();
  const ahead = (await ms(pad.page)) - (await ms(pc.page));
  expect(ahead).toBeGreaterThan(-1); // it comes over in whole milliseconds
  expect(ahead).toBeLessThan(5_000);
  await expect(pad.page).toHaveURL(/#\/player/);
  await expect(bar).toHaveCount(0);
  await expect(pc.page.locator('.carry-bar')).toContainText('iPad is playing');
  await pc.context.close();
  await expect(pad.page.getByRole('button', { name: 'Pause' }).first()).toBeVisible();
  await pad.context.close();
});

test('an iPad shows the text and maps of what the PC plays', async ({ browser }) => {
  test.skip(test.info().project.name !== 'desktop', 'One size is enough for two devices.');
  test.setTimeout(60_000);
  const files: Files = new Map();
  const pc = await open(browser, files, '&demo=spoken', { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0' });
  const pad = await open(browser, files, '&demo=spoken', { userAgent: 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) Safari/605.1', viewport: { width: 1180, height: 820 } });
  await link(pc.page);
  await link(pad.page);
  await expect(pad.page.locator('.set-dict', { hasText: 'Your PC' })).toBeVisible({ timeout: 20_000 });
  await pad.page.evaluate(() => (location.hash = '#/'));
  const play = async (id: string) => {
    await pc.page.evaluate((id) => (location.hash = `#/book/${id}`), id);
    await pc.page.locator('.under').getByRole('button', { name: /^(Continue|Resume|Play|Listen|Start)/ }).first().click();
  };
  const shot = async (page: Page, name: string) => void (process.env.SHOTS && (await page.waitForTimeout(600), await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` })));

  await play('demo-lantern-m4b');
  await pad.page.locator('.carry-bar').getByRole('button', { name: 'Show here' }).click({ timeout: 15_000 });
  await expect(pad.page).toHaveURL(/#\/screen\//);
  const now = pad.page.locator('.spoken-page .is-now');
  await expect(now).toBeVisible({ timeout: 15_000 });
  await shot(pad.page, 'second-text');
  const first = await now.textContent();
  await expect(now).not.toHaveText(first!, { timeout: 15_000 });
  // A tap on a sentence moves the voice there, on the PC.
  const before = await ms(pc.page);
  await pad.page.locator('.spoken-page .spoken-line:not(.is-past)').last().click();
  await expect.poll(async () => Math.abs((await ms(pc.page)) - before)).toBeGreaterThan(4_000);
  await pad.page.getByRole('button', { name: 'Pause' }).click();
  await expect(pad.page.getByText('Paused on your PC')).toBeVisible();
  await pad.page.setViewportSize({ width: 620, height: 820 });
  await shot(pad.page, 'second-narrow');
  await pad.page.setViewportSize({ width: 1180, height: 820 });

  await play('demo-quiet');
  await expect(pad.page.locator('.maps-panel.inside')).toBeVisible({ timeout: 15_000 });
  await shot(pad.page, 'second-maps');
  await pc.context.close();
  await expect(pad.page.getByText('Bard can’t hear your PC any more')).toBeVisible({ timeout: 30_000 });
  await pad.page.getByRole('button', { name: 'Close' }).click();
  await expect(pad.page).not.toHaveURL(/#\/screen\//);
  await pad.context.close();
});

test('the page of an ebook that the PC reads aloud goes along on the iPad', async ({ browser }) => {
  test.skip(test.info().project.name !== 'desktop', 'One size is enough for two devices.');
  test.setTimeout(60_000);
  const files: Files = new Map();
  const pc = await open(browser, files, '', { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0' });
  const pad = await open(browser, files, '', { userAgent: 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) Safari/605.1', viewport: { width: 820, height: 1180 } });
  await link(pc.page);
  await link(pad.page);
  await expect(pad.page.locator('.set-dict', { hasText: 'Your PC' })).toBeVisible({ timeout: 20_000 });
  await pad.page.evaluate(() => (location.hash = '#/'));
  await openEbook(pc.page, 'Tidewater');
  await pc.page.getByRole('button', { name: 'Play narration', exact: true }).click();
  await pad.page.locator('.carry-bar').getByRole('button', { name: 'Show here' }).click({ timeout: 15_000 });
  await expect(pad.page).toHaveURL(/#\/read\/demo-tidewater/);
  await expect(pad.page.getByRole('button', { name: 'Pause narration' })).toBeAttached({ timeout: 15_000 });
  await showBars(pad.page);
  await expect(pad.page.getByRole('status').filter({ hasText: 'The voice is on your PC' })).toBeVisible({ timeout: 15_000 });
  if (process.env.SHOTS) await pad.page.screenshot({ path: `${process.env.SHOTS}/second-ebook.png` });
  await pc.context.close();
  await pad.context.close();
});

test('a word that is held on an e-ink screen shows on the phone, with its picture', async ({ browser }) => {
  test.skip(test.info().project.name !== 'desktop', 'One size is enough for two devices.');
  test.setTimeout(60_000);
  const files: Files = new Map();
  const boox = await open(browser, files, '', { viewport: { width: 674, height: 896 } });
  await boox.page.evaluate(() => localStorage.setItem('bard-e-ink', 'true'));
  await boox.page.reload();
  const phone = await open(browser, files, '', { userAgent: 'Mozilla/5.0 (Linux; Android 16) Chrome/140.0 Mobile', viewport: { width: 384, height: 832 } });
  await wikimedia(boox.page);
  await wikimedia(phone.page);
  await link(boox.page);
  await link(phone.page);
  await expect(boox.page.locator('.set-dict')).not.toHaveCount(0);
  await expect(phone.page.getByText('Linked', { exact: true })).toBeVisible({ timeout: 20_000 });
  await phone.page.evaluate(() => (location.hash = '#/player'));
  await firstCrossing(boox.page);
  await hold(boox.page, 'ferry');
  await expect(boox.page.getByRole('dialog', { name: 'ferry' })).toContainText('with its picture in colour');
  const sheet = phone.page.getByRole('dialog', { name: 'ferry' });
  await expect(sheet.getByRole('button', { name: /^Picture:/ })).toBeVisible();
  await expect(sheet).toContainText('A ferry, as Wiktionary says.');
  if (process.env.SHOTS) {
    await boox.page.screenshot({ path: `${process.env.SHOTS}/word-boox.png` });
    await phone.page.screenshot({ path: `${process.env.SHOTS}/word-phone.png` });
  }
  await sheet.getByRole('button', { name: /^Picture:/ }).click();
  await expect(phone.page.locator('.reader-picture')).toBeVisible();
  await phone.page.keyboard.press('Escape');
  await phone.page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  await boox.context.close();
  await phone.context.close();
});

test('the Gemini key of the PC comes to the iPad after a yes', async ({ browser }) => {
  test.skip(test.info().project.name !== 'desktop', 'One size is enough for two devices.');
  test.setTimeout(60_000);
  const files: Files = new Map();
  const pc = await open(browser, files, '', { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0' });
  const pad = await open(browser, files, '', { userAgent: 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) Safari/605.1', viewport: { width: 820, height: 1180 } });
  await link(pc.page);
  await pc.page.getByLabel('Your Gemini key').fill('a-made-up-key-123');
  await pc.page.getByLabel('Your Gemini key').press('Enter');
  await expect(pc.page.getByText('Your Gemini key is on this device')).toBeVisible();
  await link(pad.page);
  const row = pad.page.locator('.set-dict', { hasText: 'Your PC has your Gemini key' });
  await row.getByRole('button', { name: 'Get it' }).click({ timeout: 20_000 });
  await expect(pad.page.getByText('Say yes on your PC.')).toBeVisible();
  const ask = pc.page.getByRole('dialog', { name: 'Give your keys to iPad?' });
  await expect(ask).toContainText('your Gemini key');
  if (process.env.SHOTS) await pc.page.screenshot({ path: `${process.env.SHOTS}/keys-ask.png` });
  await ask.getByRole('button', { name: 'Give it' }).click();
  await expect(pad.page.getByText('Your Gemini key is on this device')).toBeVisible();
  await expect(row).toHaveCount(0);
  await pc.context.close();
  await pad.context.close();
});

test('the same book plays in two rooms, in step', async ({ browser }) => {
  test.setTimeout(60_000);
  const files: Files = new Map();
  const pc = await open(browser, files, '', { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0' });
  const pad = await open(browser, files, '', { userAgent: 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) Safari/605.1' });
  await link(pc.page);
  await link(pad.page);
  await expect(pad.page.locator('.set-dict', { hasText: 'Your PC' })).toContainText('Linked', { timeout: 20_000 });
  await pc.page.evaluate(() => (location.hash = '#/'));
  await pad.page.evaluate(() => (location.hash = '#/'));
  await pc.page.getByRole('button', { name: /^Continue|^Resume|^Play/ }).first().click();
  const bar = pad.page.locator('.carry-bar');
  await expect(bar).toBeVisible({ timeout: 15_000 });
  if (process.env.SHOTS) await pad.page.screenshot({ path: `${process.env.SHOTS}/step-bar-${test.info().project.name}.png` });
  await bar.getByRole('button', { name: 'Play here too' }).click();
  await expect(pad.page).toHaveURL(/#\/player/);

  /** When the book's start would have been, by the one clock that both pages have here. */
  const origin = (page: Page) => page.evaluate(() => Date.now() - (window as unknown as { __demo: { player: { where(): { offsetMs: number } } } }).__demo.player.where().offsetMs);
  const apart = async () => {
    const [a, b] = await Promise.all([origin(pc.page), origin(pad.page)]);
    return Math.abs(a - b);
  };
  // Hidden controls come back with the first tap or movement.
  await expect(async () => {
    await pad.page.mouse.move(200, 200);
    await pad.page.mouse.click(200, 220);
    await pad.page.getByRole('button', { name: 'In step with another device' }).click({ timeout: 1_500 });
  }).toPass({ timeout: 15_000 });
  await expect(pad.page.getByText('Both play together.')).toBeVisible({ timeout: 30_000 });
  if (process.env.SHOTS) await pad.page.screenshot({ path: `${process.env.SHOTS}/step-${test.info().project.name}.png` });
  const later: number[] = [];
  for (let i = 0; i < 6; i++) {
    await pad.page.waitForTimeout(1_000);
    later.push(Math.round(await apart()));
  }
  // One look can be late on a busy computer.
  expect(later.sort((a, b) => a - b)[3], `${later}`).toBeLessThan(80);

  await pad.page.getByRole('button', { name: 'Stop here' }).click();
  await expect(pad.page.getByRole('button', { name: 'Play', exact: true }).first()).toBeVisible();
  await expect(pc.page.getByRole('button', { name: 'Pause' }).first()).toBeVisible();
  await pc.context.close();
  await pad.context.close();
});

/** Plan 8: a sentence explained by Gemini or Claude. The demo's have read nothing, but show what they were asked. */
import { expect, test, type Page } from '@playwright/test';
import { gotoDemo } from './helpers';
import { firstCrossing, hold, marked, openEbook, pageText } from './readerHelpers';

let errors: string[] = [];
test.beforeEach(async ({ page }) => {
  errors = [];
  page.on('console', (m) => m.type() === 'error' && !/404/.test(m.text()) && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route(/https:\/\/[^/]*(wiktionary|wikipedia|wikimedia)\.org\//, (route) => route.fulfill({ status: 404, headers: { 'access-control-allow-origin': '*' }, json: {} }));
});
test.afterEach(() => expect(errors).toEqual([]));

async function addKey(page: Page): Promise<void> {
  await page.evaluate(() => (location.hash = '#/settings'));
  await page.getByLabel('Your Gemini key').fill('a-made-up-key-123');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Your Gemini key is on this device')).toBeVisible();
  await page.evaluate(() => (location.hash = '#/library'));
}
type Ai = { asked: Array<{ sent: string; isNotes: boolean }>; offline: boolean };
const sent = (page: Page): Promise<string[]> => page.evaluate(() => (globalThis as unknown as { __demo: { ai: Ai } }).__demo.ai.asked.filter((a) => !a.isNotes).map((a) => a.sent));

test('without a key nothing is offered', async ({ page }) => {
  await gotoDemo(page);
  await firstCrossing(page);
  await hold(page, 'ferry');
  await expect(page.getByRole('button', { name: 'Explain' })).toHaveCount(0);
});

test('a held word: its sentence explained, a question of one’s own, and it is still there later', async ({ page }) => {
  await gotoDemo(page);
  await addKey(page);
  await firstCrossing(page);
  const before = await pageText(page);
  await hold(page, 'ferry');
  await page.getByRole('button', { name: 'Explain' }).click();
  const sheet = page.getByRole('dialog', { name: 'Explain' });
  await expect(sheet).toContainText('This is the demo');
  const sentence = (await sheet.locator('blockquote').textContent())!;
  expect(sentence).toContain('ferry');
  // Its footnote's number is on the page, and no part of the sentence.
  expect((await marked(page)).replace(/\s+/g, ' ').replace('bell1', 'bell').trim()).toBe(sentence);
  expect((await sent(page))[0]).toContain(`⟦${sentence}⟧`);
  expect((await sent(page))[0]!.split('⟧')[1]).toMatch(/^\s*## What to answer/);

  const field = sheet.getByLabel('Your question');
  await field.fill('Who is Marit?');
  await field.press('Enter');
  await expect(sheet.getByRole('heading', { name: 'Who is Marit?' })).toBeVisible();
  await expect(sheet).toContainText('This would be the answer to “Who is Marit?”');
  await expect(sheet.getByLabel('Your question')).toHaveValue('');

  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await marked(page)).toBe('');
  expect(await pageText(page)).toBe(before);

  await hold(page, 'ferry');
  await page.getByRole('button', { name: 'Explain' }).click();
  await expect(sheet).toContainText('This would be the answer to “Who is Marit?”');
  expect(await sent(page)).toHaveLength(2);
  await page.goBack();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('.reader')).toBeVisible();
});

test('Claude beside Gemini: the one that is chosen answers', async ({ page }) => {
  await gotoDemo(page);
  await addKey(page);
  await page.evaluate(() => (location.hash = '#/settings'));
  const who = page.getByRole('group', { name: 'Who explains' });
  await who.getByRole('button', { name: 'Claude' }).click();
  await expect(page.getByText('Until then, Gemini answers.')).toBeVisible();
  await page.getByLabel('Your Claude key').fill('another-made-up-key');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Your Claude key is on this device')).toBeVisible();
  await page.evaluate(() => (location.hash = '#/library'));
  await firstCrossing(page);
  await hold(page, 'ferry');
  await page.getByRole('button', { name: 'Explain' }).click();
  const sheet = page.getByRole('dialog', { name: 'Explain' });
  await expect(sheet).toContainText('Answered by Anthropic’s Claude');
  expect(await sent(page)).toHaveLength(1);
});

test('no answer: it says so, and asks again', async ({ page }) => {
  await gotoDemo(page);
  await addKey(page);
  await firstCrossing(page);
  const offline = (on: boolean): Promise<void> => page.evaluate((v) => void ((globalThis as unknown as { __demo: { ai: Ai } }).__demo.ai.offline = v), on);
  await offline(true);
  await hold(page, 'ferry');
  await page.getByRole('button', { name: 'Explain' }).click();
  const sheet = page.getByRole('dialog', { name: 'Explain' });
  await expect(sheet.getByRole('status')).toHaveText('Google didn’t answer. Try again with a connection.');
  await offline(false);
  await sheet.getByRole('button', { name: 'Ask again' }).click();
  await expect(sheet).toContainText('This is the demo');
});

test('it fits a small phone', async ({ page }, info) => {
  test.skip(info.project.name !== 'phone');
  await page.setViewportSize({ width: 320, height: 640 });
  await gotoDemo(page);
  await addKey(page);
  await firstCrossing(page);
  await hold(page, 'ferry');
  await page.getByRole('button', { name: 'Explain' }).click();
  await expect(page.getByLabel('Your question')).toBeVisible();
  expect(await page.evaluate(() => [...document.querySelectorAll('.explain, .explain *')].every((e) => e.getBoundingClientRect().right <= innerWidth + 0.5))).toBe(true);
});

test('after weeks away: where was I?', async ({ page }) => {
  await gotoDemo(page, { scenario: 'away' });
  await addKey(page);
  await openEbook(page, 'Tidewater');
  const button = page.getByRole('button', { name: 'Where was I?' });
  await expect(button).toBeVisible();
  await expect(page.getByText('Last read 5 weeks ago.')).toBeVisible();
  // The button to put it away stands beside it, also on a phone.
  const [tell, away] = await Promise.all([button.boundingBox(), page.getByRole('button', { name: 'Dismiss' }).boundingBox()]);
  expect(away!.x).toBeGreaterThan(tell!.x + tell!.width - 1);
  expect(await sent(page)).toHaveLength(0);
  await button.click();
  const sheet = page.getByRole('dialog', { name: 'Where was I?' });
  await expect(sheet.getByRole('heading', { name: 'Who is who' })).toBeVisible();
  expect(await sent(page)).toHaveLength(1);
  // They stopped between the sixth and the eighth paragraph of the last chapter.
  expect((await sent(page))[0]).toContain('[4.6]');
  expect((await sent(page))[0]).not.toMatch(/\[4\.(8|9|1\d)\]/);
  expect(await sheet.evaluate((el) => [...el.querySelectorAll('*')].every((e) => e.getBoundingClientRect().right <= innerWidth + 0.5))).toBe(true);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('button', { name: 'Dismiss' }).click();
  await expect(button).toHaveCount(0);
});

test('not after a day', async ({ page }) => {
  await gotoDemo(page, { scenario: 'statistics' });
  await addKey(page);
  await openEbook(page, 'Tidewater');
  await page.waitForTimeout(1500);
  await expect(page.getByRole('button', { name: 'Where was I?' })).toHaveCount(0);
});

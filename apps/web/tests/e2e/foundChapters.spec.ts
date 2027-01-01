/** An audiobook without chapters: its text is asked for on the phone, and its chapters are found in that. */
import { expect, test, type Page } from '@playwright/test';
import { gotoDemo, openBook, playerSettled, wakePhone } from './helpers';

const TITLE = 'The Quiet Engine';
const ID = 'demo-quiet';
let errors: string[] = [];
test.beforeEach(({ page }) => {
  errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
});
test.afterEach(() => expect(errors).toEqual([]));

type Demo = { __demo: { drive: { appData(name: string): { text: string } | null; addFile(parent: string, file: { name: string; text: string }): void } } };
const inDrive = (page: Page, name: string) => page.evaluate((n) => (globalThis as unknown as Demo).__demo.drive.appData(n)?.text ?? null, name);
const put = (page: Page, name: string, value: object) => page.evaluate(([n, text]) => (globalThis as unknown as Demo).__demo.drive.addFile('appDataFolder', { name: n!, text: text! }), [name, JSON.stringify(value)]);

/** As the PC would: four chapters in three minutes. */
async function written(page: Page): Promise<void> {
  const file = await page.evaluate(async (id) => {
    const path = '/src/ui/stores/app.ts';
    const { library } = (await import(/* @vite-ignore */ path)) as typeof import('../../src/ui/stores/app');
    let parts: Array<{ fileId: string; size: number }> = [];
    library.subscribe((l) => (parts = l.books[id]!.parts))();
    return parts[0]!;
  }, ID);
  const NAMES = ['The Engine House', 'A Night Without Steam', 'What the Stoker Saw', 'The Quiet'];
  const lines = NAMES.flatMap((name, i) => {
    const at = i * 42_000;
    return [[at + 600, at + 1_500, `Chapter ${['One', 'Two', 'Three', 'Four'][i]}.`], [at + 2_400, at + 3_900, `${name}.`], [at + 5_200, at + 12_000, 'The engine had not been heard for a week, and those who lived beside it slept badly for the want of it.'], [at + 12_100, at + 20_000, 'It was the fireman who went in first, with a lamp held low, as he had been taught to do.']];
  });
  await put(page, `transcripts/${ID}.json`, { schemaVersion: 1, bookId: ID, updatedAt: new Date(0).toISOString(), parts: [{ fileId: file.fileId, size: file.size, toMs: 180_000, whole: true, lines }] });
  await page.evaluate(async () => {
    const path = '/src/ui/stores/app.ts';
    const { getAppContext } = (await import(/* @vite-ignore */ path)) as typeof import('../../src/ui/stores/app');
    await getAppContext()!.spoken.sync();
  });
}
async function openChapters(page: Page): Promise<void> {
  await openBook(page, TITLE);
  await playerSettled(page, 'open');
  await wakePhone(page);
  await page.getByRole('button', { name: 'Chapter list' }).first().click();
}

test('the PC is asked for the text, says how far it is, and can be called off', async ({ page }) => {
  await gotoDemo(page);
  await openChapters(page);
  await page.getByRole('button', { name: 'Write down the text' }).click();
  const sheet = page.getByRole('dialog', { name: 'Text of this audiobook' });
  await sheet.getByRole('button', { name: 'Ask my PC' }).click();
  await expect(sheet).toContainText('Asked. Your PC begins');
  const name = `transcript-asks/${ID}.json`;
  await expect.poll(() => inDrive(page, name)).toContain('askedAt');
  await page.evaluate(async (n) => {
    const { drive } = (globalThis as unknown as Demo).__demo;
    const ask = JSON.parse(drive.appData(n)!.text) as object;
    const path = '/src/ui/stores/app.ts';
    const { getAppContext } = (await import(/* @vite-ignore */ path)) as typeof import('../../src/ui/stores/app');
    const ctx = getAppContext()!;
    await ctx.drive.appDataPut(n, JSON.stringify({ ...ask, answer: { deviceId: 'pc', device: 'Study PC', at: new Date().toISOString(), part: 0.45 } }));
    await ctx.spokenAsks.sync();
  }, name);
  await expect(sheet).toContainText('Study PC is writing it down: 45 %');
  await expect(sheet.getByRole('progressbar')).toBeVisible();
  await page.screenshot({ path: `test-results/asking-${page.viewportSize()!.width}.png` });
  await sheet.getByRole('button', { name: 'Call it off' }).click();
  await expect(sheet.getByRole('button', { name: 'Ask my PC' })).toBeVisible();
  await expect.poll(() => inDrive(page, name)).toBeNull();
  await page.goBack();
  await expect(sheet).toHaveCount(0);
  await expect(page.locator('.player')).toBeVisible();
});

test('chapters are found in the text, and can be removed', async ({ page }) => {
  await gotoDemo(page);
  await written(page);
  await openChapters(page);
  await page.getByRole('button', { name: 'Find chapters' }).click();
  const rows = page.locator('.chapter-row');
  await expect(rows).toHaveCount(4);
  await expect(rows.nth(1)).toContainText('Chapter 2: A Night Without Steam');
  await expect(page.locator('.found-chapters')).toContainText('Bard found 4 in its text');
  await expect.poll(() => inDrive(page, 'found-chapters.json')).toContain('Without Steam');
  await page.screenshot({ path: `test-results/found-${page.viewportSize()!.width}.png` });
  await rows.nth(2).click();
  await expect(rows.nth(2)).toHaveAttribute('aria-current', 'true');
  await page.getByRole('button', { name: 'Remove them' }).click();
  await expect(rows).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Find chapters' })).toBeVisible();
});

test('after days it starts with the scene, and the sleep timer can wait for its end', async ({ page }) => {
  await gotoDemo(page);
  await written(page);
  await openChapters(page);
  await page.getByRole('button', { name: 'Find chapters' }).click();
  await expect(page.locator('.chapter-row')).toHaveCount(4);
  await page.keyboard.press('Escape');
  await expect(page.locator('.chapter-row')).toHaveCount(0);
  // As if it had been left in the second chapter four days ago.
  await page.evaluate(async () => {
    const path = '/src/ui/stores/app.ts';
    const { getAppContext } = (await import(/* @vite-ignore */ path)) as typeof import('../../src/ui/stores/app');
    const { controller } = getAppContext()!;
    await controller.seekBook(125_000);
    controller.setScenes('demo-quiet', [0, 43_000, 150_000]);
    (controller as unknown as { pausedAtMs: number }).pausedAtMs = Date.now() - 4 * 24 * 3_600_000;
    await controller.togglePlay();
  });
  await expect(page.getByText('From the start of the scene')).toBeVisible();
  const back = page.getByRole('button', { name: 'Back to 2:05' });
  await expect(back).toBeVisible();
  await page.screenshot({ path: `test-results/scene-${page.viewportSize()!.width}.png` });
  await back.click();
  await expect(back).toHaveCount(0);
  await wakePhone(page);
  await page.getByRole('button', { name: /^Sleep timer/ }).first().click();
  const waits = page.getByRole('checkbox', { name: 'Wait for the end of the scene' });
  await expect(waits).toBeChecked();
  await page.screenshot({ path: `test-results/scene-timer-${page.viewportSize()!.width}.png` });
  await page.getByRole('button', { name: '15 min', exact: true }).click();
});

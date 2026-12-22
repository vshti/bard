/** Plan 1.6 Task 5: chapter names, with real typing, in a real layout. */
import { expect, test, type Page } from '@playwright/test';
import { contrast, gotoDemo, openBook, rgbOf, wakePhone } from './helpers';

const BOOK = 'Ribbonwood';
const sheet = (page: Page) => page.getByRole('dialog', { name: 'Edit book' });
const view = (page: Page) => page.getByRole('dialog', { name: 'Chapter names' });
const button = (page: Page, name: string) => view(page).getByRole('button', { name, exact: true });
const box = (page: Page, n: number) => view(page).getByLabel(`Select chapter ${n}`, { exact: true });
const nameField = (page: Page, n: number) => view(page).getByLabel(`Name of chapter ${n}`, { exact: true });
const names = (page: Page) => view(page).getByRole('textbox').evaluateAll((all) => all.map((f) => (f as HTMLInputElement).value));

const PARTS = Array.from({ length: 10 }, (_, i) => `Part ${i + 1} - rbw`);

async function openView(page: Page): Promise<void> {
  await expect(sheet(page).getByLabel('Title', { exact: true })).toBeVisible();
  await sheet(page).evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  await sheet(page).getByRole('button', { name: /^Chapter names/ }).click();
  await expect(view(page)).toBeVisible();
}

async function fromLibrary(page: Page): Promise<void> {
  await gotoDemo(page, { scenario: 'chapters', hash: '#/library' });
  await page.getByRole('button', { name: new RegExp(`^${BOOK},`) }).click({ button: 'right' });
  await page.getByRole('button', { name: 'Edit book' }).click();
  await openView(page);
}

async function press(page: Page, key: string, times: number): Promise<void> {
  for (let i = 0; i < times; i++) await page.keyboard.press(key);
}

test("the mockup's walkthrough, while the book plays: new names in the chapter list, the position stays", async ({ page }) => {
  await gotoDemo(page, { scenario: 'chapters' });
  await openBook(page, BOOK);
  await wakePhone(page);
  const at = () => page.evaluate(() => Number(document.querySelector<HTMLInputElement>('.player input[type="range"]')?.value ?? NaN));
  const play = page.locator('.player .ctl-play');
  if ((await play.getAttribute('aria-label')) === 'Play') await play.click();
  await expect(play).toHaveAttribute('aria-label', 'Pause');
  await page.getByRole('button', { name: 'Book menu' }).click();
  await page.getByRole('button', { name: 'Edit book' }).click();
  await openView(page);
  expect(await names(page)).toEqual(['Prologue', ...PARTS, 'Epilogue']);

  await button(page, 'Range').click();
  await box(page, 3).click();
  await box(page, 11).click();
  await expect(view(page).getByText('9 of 12 selected')).toBeVisible();
  await button(page, 'From end').click();
  await nameField(page, 3).focus();
  await page.keyboard.press('End');
  await press(page, 'Backspace', ' - rbw'.length);
  const short = PARTS.map((p, i) => (i === 0 ? p : p.replace(' - rbw', '')));
  expect(await names(page)).toEqual(['Prologue', ...short, 'Epilogue']);

  await button(page, 'From start').click();
  await nameField(page, 5).focus();
  await page.keyboard.press('Home');
  await press(page, 'Delete', 'Part'.length);
  await page.keyboard.type('Chapter');
  const chapters = short.map((p, i) => (i === 0 ? p : p.replace('Part', 'Chapter')));
  expect(await names(page)).toEqual(['Prologue', ...chapters, 'Epilogue']);
  // The cursor stayed where it was, though the other fields were written to.
  expect(await nameField(page, 5).evaluate((f: HTMLInputElement) => f.selectionStart)).toBe('Chapter'.length);

  await button(page, 'Undo').click();
  expect(await names(page)).toEqual(['Prologue', ...short, 'Epilogue']);
  await button(page, 'Reset selected').click();
  expect(await names(page)).toEqual(['Prologue', ...PARTS, 'Epilogue']);
  await button(page, 'Undo').click();

  await button(page, 'Done').click();
  const before = await at();
  await sheet(page).getByRole('button', { name: 'Save' }).click();
  await expect(sheet(page)).toHaveCount(0);
  await expect(play).toHaveAttribute('aria-label', 'Pause');
  await expect.poll(at).toBeGreaterThan(before);
  expect(await at()).toBeLessThan(before + 15_000);

  await wakePhone(page);
  const rows = page.locator('.chapter-row');
  if ((await rows.count()) === 0) await page.getByRole('button', { name: /^Chapters/ }).first().click();
  await expect(rows).toHaveCount(12);
  await expect(rows.nth(1)).toContainText('2. Part 1 - rbw');
  await expect(rows.nth(2)).toContainText('3. Part 2');
  await expect(rows.nth(2)).not.toContainText('rbw');
});

test('a selected word is replaced by typing, pasting and deleting; Shift-click selects', async ({ page }) => {
  await fromLibrary(page);
  await box(page, 1).click();
  await box(page, 4).click({ modifiers: ['Shift'] });
  await button(page, 'From start').click();
  // Typing P over "Part": Prologue has another word there, and must get the P too.
  await nameField(page, 2).evaluate((f: HTMLInputElement) => { f.focus(); f.setSelectionRange(0, 4); });
  await page.keyboard.type('No');
  expect((await names(page)).slice(0, 5)).toEqual(['Noogue', 'No 1 - rbw', 'No 2 - rbw', 'No 3 - rbw', 'Part 4 - rbw']);
  await button(page, 'Undo').click();
  await nameField(page, 2).evaluate((f: HTMLInputElement) => { f.focus(); f.setSelectionRange(0, 4); });
  await page.keyboard.type('P');
  expect((await names(page)).slice(0, 3)).toEqual(['Pogue', 'P 1 - rbw', 'P 2 - rbw']);
  await button(page, 'Undo').click();
  await nameField(page, 3).evaluate((f: HTMLInputElement) => { f.focus(); f.setSelectionRange(0, 4); });
  await page.keyboard.press('ControlOrMeta+X');
  expect((await names(page)).slice(0, 3)).toEqual(['ogue', ' 1 - rbw', ' 2 - rbw']);
  await page.keyboard.press('ControlOrMeta+V');
  expect((await names(page)).slice(0, 3)).toEqual(['Partogue', 'Part 1 - rbw', 'Part 2 - rbw']);
});

test('a composed character reaches the others once, when it is finished', async ({ page }) => {
  await fromLibrary(page);
  await button(page, 'Select all').click();
  await button(page, 'From end').click();
  await nameField(page, 2).focus();
  await page.keyboard.press('End');
  const ime = await page.context().newCDPSession(page);
  await ime.send('Input.imeSetComposition', { text: '´', selectionStart: 1, selectionEnd: 1 });
  expect((await names(page)).slice(1, 3)).toEqual(['Part 1 - rbw´', 'Part 2 - rbw']);
  await ime.send('Input.imeSetComposition', { text: 'é', selectionStart: 1, selectionEnd: 1 });
  expect((await names(page)).slice(1, 3)).toEqual(['Part 1 - rbwé', 'Part 2 - rbw']);
  await ime.send('Input.insertText', { text: 'é' });
  expect((await names(page)).slice(0, 3)).toEqual(['Prologueé', 'Part 1 - rbwé', 'Part 2 - rbwé']);
  // Unfinished, and then a button is pressed.
  await ime.send('Input.imeSetComposition', { text: 'k', selectionStart: 1, selectionEnd: 1 });
  await button(page, 'Done').click();
  await sheet(page).getByRole('button', { name: /^Chapter names/ }).click();
  expect((await names(page)).slice(0, 3)).toEqual(['Prologueék', 'Part 1 - rbwék', 'Part 2 - rbwék']);
});

test('a tool pressed while composing, with the field keeping its focus: the field shows the name there is', async ({ page }) => {
  await fromLibrary(page);
  await button(page, 'Select all').click();
  await button(page, 'From end').click();
  await nameField(page, 2).focus();
  await page.keyboard.press('End');
  const ime = await page.context().newCDPSession(page);
  await ime.send('Input.imeSetComposition', { text: 'k', selectionStart: 1, selectionEnd: 1 });
  // As a tap on an iPad: no blur first.
  await button(page, 'Reset selected').evaluate((el: HTMLButtonElement) => el.click());
  expect((await names(page)).slice(0, 3)).toEqual(['Prologue', 'Part 1 - rbw', 'Part 2 - rbw']);
  await expect(nameField(page, 2)).toBeFocused();
  await page.keyboard.press('End');
  await page.keyboard.type('x');
  expect((await names(page)).slice(0, 3)).toEqual(['Prologuex', 'Part 1 - rbwx', 'Part 2 - rbwx']);
});

test('layout: everything fits, can be touched, and the buttons below stay in reach', async ({ page }, info) => {
  await fromLibrary(page);
  await expect(button(page, 'Select all')).toBeFocused();
  const size = page.viewportSize()!;
  for (const width of [size.width, 360]) {
    await page.setViewportSize({ width, height: size.height });
    const panel = (await view(page).boundingBox())!;
    expect(await view(page).evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    for (const control of await view(page).locator('button, input:not([type="checkbox"]), label:has(input)').all()) {
      const b = (await control.boundingBox())!;
      expect(b.height).toBeGreaterThanOrEqual(40);
      expect(b.width).toBeGreaterThanOrEqual(40);
      expect(b.x).toBeGreaterThanOrEqual(panel.x);
      expect(b.x + b.width).toBeLessThanOrEqual(panel.x + panel.width);
    }
    // No label is cut off.
    for (const b of await view(page).getByRole('button').all()) expect(await b.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);

    const hit = (name: string) =>
      button(page, name).evaluate((el) => {
        const r = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      });
    for (const top of [0, 99_999]) {
      await view(page).evaluate((el, y) => el.scrollTo(0, y), top);
      expect(await hit('Done')).toBe(true);
      expect(await hit('Cancel')).toBe(true);
    }
    const last = (await nameField(page, 12).boundingBox())!;
    expect(last.y + last.height).toBeLessThanOrEqual((await button(page, 'Done').boundingBox())!.y);
  }

  // The space around the tick box works too, and a ticked row is told apart by more than its tick.
  await view(page).evaluate((el) => el.scrollTo(0, 0));
  const label = (await view(page).locator('label:has(input)').nth(1).boundingBox())!;
  await page.mouse.click(label.x + label.width - 6, label.y + 4);
  await expect(box(page, 2)).toBeChecked();
  const border = (n: number) => nameField(page, n).evaluate((el) => getComputedStyle(el).borderColor);
  expect(await border(2)).not.toBe(await border(3));

  const least = info.project.name === 'phone' ? 16 : 14;
  for (const f of [nameField(page, 1), view(page).getByLabel('Number from')]) {
    expect(await f.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(least);
  }
  const bg = await rgbOf(view(page), 'backgroundColor');
  expect(contrast(await rgbOf(button(page, 'Range'), 'color'), bg)).toBeGreaterThanOrEqual(4.5);
});

test('a field reached with Tab is not under the buttons below', async ({ page }) => {
  await fromLibrary(page);
  await nameField(page, 1).focus();
  for (let n = 2; n <= 12; n++) {
    await press(page, 'Tab', 2); // tick box, then name
    await expect(nameField(page, n)).toBeFocused();
    const f = (await nameField(page, n).boundingBox())!;
    expect(f.y + f.height, `chapter ${n}`).toBeLessThanOrEqual((await button(page, 'Done').boundingBox())!.y);
  }
});

test('offline, a book that was never read: the row says why it is off', async ({ page }) => {
  await gotoDemo(page, { scenario: 'offline', hash: '#/library' });
  await page.getByRole('button', { name: /^The Quiet Engine,/ }).click({ button: 'right' });
  await page.getByRole('button', { name: 'Edit book' }).click();
  await expect(sheet(page).getByText("Connect to the internet to load this book's chapters.")).toBeVisible();
  await expect(sheet(page).getByRole('button', { name: /^Chapter names/ })).toBeDisabled();
  // And the sheet still fits a phone.
  expect(await sheet(page).evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(0);
});

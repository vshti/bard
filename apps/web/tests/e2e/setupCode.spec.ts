/** One device set up from another: the code of its key, what the website does with it, and keys over the line between the two. */
import { expect, test } from '@playwright/test';
import { gotoDemo } from './helpers';

const ID = '123456789012-made-up';
const SECRET = 'GOCSPX-a-made-up-secret';

test('the code of the website’s key opens the website with the key filled in', async ({ page }) => {
  await gotoDemo(page);
  await page.evaluate(() => (location.hash = '#/settings'));
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value: { writeText: (t: string) => ((window as unknown as { copied: string }).copied = t, Promise.resolve()) } }));
  await page.getByRole('button', { name: 'Show code' }).click();
  await expect(page.getByRole('img', { name: 'QR code with your Google key' })).toBeVisible();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/setup-code-${test.info().project.name}.png` });
  await page.getByRole('button', { name: 'Copy as a link' }).click();
  const address = await page.evaluate(() => (window as unknown as { copied: string }).copied);
  expect(address).toContain(`/#/setup/with/w.demo-client.demo-secret-of-the-website`);
  const fresh = await page.context().browser()!.newPage({ baseURL: test.info().project.use.baseURL });
  await fresh.goto(`/?demo=first-run&latency=0${address.slice(address.indexOf('#'))}`);
  await expect(fresh.getByLabel('Client ID')).toHaveValue(`demo-client.apps.googleusercontent.com`);
  await expect(fresh.getByLabel('Client secret')).toHaveValue('demo-secret-of-the-website');
  expect(fresh.url()).not.toContain('demo-secret-of-the-website');
  await fresh.close();
});

test('the code of the apps’ key goes on to the app, on Android only', async ({ browser }) => {
  const { baseURL } = test.info().project.use;
  const phone = await browser.newPage({ baseURL, userAgent: 'Mozilla/5.0 (Linux; Android 16) Chrome/140.0 Mobile' });
  await phone.goto(`/?demo=first-run&latency=0#/setup/with/a.${ID}.${SECRET}`);
  await expect(phone.getByRole('link', { name: 'Open the Bard app' })).toHaveAttribute('href', new RegExp(`^intent://setup/a\\.${ID}\\.${SECRET}#Intent;scheme=bard;`));
  expect(phone.url()).not.toContain(SECRET);
  await phone.close();
  const pad = await browser.newPage({ baseURL, userAgent: 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) Safari/605.1' });
  await pad.goto(`/?demo=first-run&latency=0#/setup/with/a.${ID}.${SECRET}`);
  await expect(pad.getByText('this isn’t an Android device')).toBeVisible();
  await pad.goto('about:blank');
  await pad.goto('/?demo=first-run&latency=0#/setup/with/broken');
  await expect(pad.getByRole('alert')).toContainText('This code isn’t whole');
  await pad.close();
});

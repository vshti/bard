/**
 * Plan 4.2 Task 1: a book that attacks Bard. Here its chapters go through the
 * cleaner and the reading engine; the second layer, the policy of Bard's page,
 * is tried on the finished build in built.spec.ts.
 */
import { expect, test, type Page } from '@playwright/test';
import { ATTACKS, rawChapter } from '../../src/dev/hostileEpub';
import { gotoDemo } from './helpers';

/** Every request a page or its frames make, whether or not it gets there. */
const leaks = (page: Page): string[] => {
  const seen: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes('/leak')) seen.push(r.url());
  });
  // Playwright names also those the policy stops before they are sent.
  page.on('requestfailed', (r) => {
    const at = r.failure()?.errorText === 'csp' ? seen.indexOf(r.url()) : -1;
    if (at >= 0) seen.splice(at, 1);
  });
  return seen;
};

test('nothing in a hostile book runs or calls out, once cleaned', async ({ page }) => {
  test.skip(test.info().project.name !== 'desktop', 'the same on every screen');
  const seen = leaks(page);
  await gotoDemo(page);
  const shown = await page.evaluate(async (chapters) => {
    const { cleanChapter } = (await import('/src/core/reading/clean.ts' as string)) as typeof import('../../src/core/reading/clean');
    const texts: string[] = [];
    for (const [source, type] of chapters) {
      const frame = document.createElement('iframe');
      frame.setAttribute('sandbox', 'allow-same-origin allow-scripts');
      const url = URL.createObjectURL(new Blob([cleanChapter(source, type)], { type: 'application/xhtml+xml' }));
      await new Promise((done) => {
        frame.onload = done;
        frame.src = url;
        document.body.append(frame);
      });
      const doc = frame.contentDocument!;
      for (const a of doc.querySelectorAll<HTMLElement>('a:not([href^="ch2"]), p, rect, details, button')) a.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 50));
      texts.push(frame.contentDocument?.body?.textContent ?? 'gone');
    }
    return texts;
  }, ATTACKS.flatMap((a) => [[rawChapter(a), 'application/xhtml+xml'], [rawChapter(a), 'text/html']] as Array<[string, string]>));
  for (const [i, text] of shown.entries()) expect(text, ATTACKS[i >> 1].name + i).toContain('the end.');
  expect(await page.evaluate(() => (window as { pwned?: unknown }).pwned)).toBeUndefined();
  await expect.poll(() => seen).toEqual([]);
});

test('the first chapter is never laid out in slivers', async ({ page }) => {
  test.skip(test.info().project.name !== 'desktop', 'the same on every screen');
  await gotoDemo(page);
  const { widest, last } = await page.evaluate(async () => {
    const { cleanChapter } = (await import('/src/core/reading/clean.ts' as string)) as typeof import('../../src/core/reading/clean');
    const { Paginator } = (await import('/src/vendor/foliate-js/paginator.js' as string)) as typeof import('../../src/vendor/foliate-js/paginator');
    const line = 'By the time she reached the weir, the last of the lanterns had begun to gutter. ';
    const body = `<p>${line.repeat(4)}</p>`.repeat(600);
    const url = URL.createObjectURL(new Blob([cleanChapter(`<html xmlns="http://www.w3.org/1999/xhtml"><body>${body}</body></html>`, 'application/xhtml+xml')], { type: 'application/xhtml+xml' }));
    // Every time the engine measures the page, how many screens wide it is.
    let widest = 0;
    const view = new Paginator();
    view.style.cssText = 'position:fixed;inset:0;width:400px;height:700px';
    document.body.append(view);
    view.addEventListener('load', (e) => {
      const doc = (e as CustomEvent<{ doc: Document }>).detail.doc;
      const range = doc.defaultView!.Range.prototype;
      const own = document.createRange().constructor.prototype as Range;
      for (const proto of [range, own]) {
        const measure = proto.getBoundingClientRect;
        proto.getBoundingClientRect = function (this: Range) {
          const rect = measure.call(this);
          widest = Math.max(widest, rect.width / 400);
          return rect;
        };
      }
    });
    view.open({ sections: [{ id: 'a', load: async () => url, unload: () => {}, resolveHref: (h: string) => h }], dir: null, transformTarget: new EventTarget() });
    await view.goTo({ index: 0, anchor: 0 });
    await new Promise((r) => setTimeout(r, 300));
    return { widest, last: view.pages };
  });
  expect(last).toBeGreaterThan(20);
  expect(widest).toBeLessThan(last * 2);
});

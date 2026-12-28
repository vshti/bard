/**
 * Plan 4.2 Task 1: a book that attacks Bard. Here its chapters go through the
 * cleaner and the reading engine; the second layer, the policy of Bard's page,
 * is tried on the finished build in built.spec.ts.
 */
import { expect, test, type Page } from '@playwright/test';
import { ATTACKS, hostileEpub, rawChapter } from '../../src/dev/hostileEpub';
import { makeEpub } from '../../src/dev/makeEpub';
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

/** A whole book in the reading engine, as the reader opens it. In `window.book`. */
async function openInEngine(page: Page, bytes: number[]): Promise<void> {
  await page.evaluate(async (list) => {
    const load = <T>(path: string): Promise<T> => import(path) as Promise<T>;
    const { openZip } = await load<typeof import('../../src/core/epub/zip')>('/src/core/epub/zip.ts');
    const { bookSource } = await load<typeof import('../../src/core/reading/bookSource')>('/src/core/reading/bookSource.ts');
    const { EPUB } = await load<typeof import('../../src/vendor/foliate-js/epub')>('/src/vendor/foliate-js/epub.js');
    const { Paginator } = await load<typeof import('../../src/vendor/foliate-js/paginator')>('/src/vendor/foliate-js/paginator.js');
    const data = new Uint8Array(list);
    const zip = await openZip({ size: data.length, read: async (at: number, length: number) => data.slice(at, at + length) });
    const names = new Set(zip.names());
    const book = await new EPUB(bookSource({
      has: (p) => names.has(p),
      size: (p) => zip.size(p),
      text: async (p) => new TextDecoder().decode(await zip.read(p)),
      blob: async (p) => new Blob([new Uint8Array(await zip.read(p))]),
    })).init();
    const view = new Paginator();
    view.style.cssText = 'position:fixed;inset:0;width:400px;height:700px;z-index:99;background:#fff';
    document.body.append(view);
    const missing: number[] = [];
    let text = '';
    view.addEventListener('missing', (e) => missing.push((e as CustomEvent<{ index: number }>).detail.index));
    view.addEventListener('load', (e) => (text = (e as CustomEvent<{ doc: Document }>).detail.doc.body.textContent ?? ''));
    view.open(book);
    Object.assign(window, { book: { epub: book, view, missing, text: () => text } });
  }, bytes);
}
interface InEngine {
  epub: import('../../src/vendor/foliate-js/epub').EPUB;
  view: import('../../src/vendor/foliate-js/paginator').Paginator;
  missing: number[];
  text(): string;
}

test('a hostile book, opened and turned through twice in the reading engine', async ({ page }) => {
  test.skip(test.info().project.name !== 'desktop', 'the same on every screen');
  const seen = leaks(page);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await gotoDemo(page);
  await openInEngine(page, [...(await hostileEpub())]);
  const { shown, missing, raw } = await page.evaluate(async () => {
    const { epub, view, missing, text } = (window as unknown as { book: InEngine }).book;
    const shown: string[] = [];
    let raw = 0;
    for (let round = 0; round < 2; round++) {
      for (let index = 0; index < epub.sections.length; index++) {
        await view.goTo({ index, anchor: 0 });
        await new Promise((r) => setTimeout(r, 30));
        shown.push(text());
        const frame = view.getContents()[0]!.doc;
        raw += frame.querySelectorAll('script, [onload], [onerror]').length;
      }
    }
    return { shown, missing, raw };
  });
  expect(missing).toEqual([]);
  expect(raw).toBe(0);
  expect(shown.length).toBeGreaterThan(50);
  expect(shown.filter((t) => t.includes('the end.')).length).toBeGreaterThan(shown.length - 6);
  expect(await page.evaluate(() => (window as { pwned?: unknown }).pwned)).toBeUndefined();
  await expect.poll(() => seen).toEqual([]);
  expect(errors).toEqual([]);
});

test('jumps and turns at the same time end at the last jump, and the engine goes on', async ({ page }) => {
  test.skip(test.info().project.name !== 'desktop', 'the same on every screen');
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await gotoDemo(page);
  const body = `<p>${'By the time she reached the weir, the lanterns had begun to gutter. '.repeat(60)}</p>`;
  await openInEngine(page, [...(await makeEpub({ title: 'T', chapters: Array.from({ length: 6 }, (_, i) => ({ title: `${i}`, body: `<h1>Chapter ${i}</h1>${body}` })) }))]);
  const at = await page.evaluate(async () => {
    const { view, text } = (window as unknown as { book: InEngine }).book;
    const seen: Array<{ index: number; turn: boolean }> = [];
    view.addEventListener('relocate', (e) => seen.push((e as CustomEvent<{ index: number; turn: boolean }>).detail));
    const chapter = (): string => /Chapter \d/.exec(text())![0];
    const out: string[] = [];
    await view.goTo({ index: 0, anchor: 0 });
    // None waits for another, and all of them end.
    await Promise.all([view.goTo({ index: 1, anchor: 0 }), view.next(), view.goTo({ index: 2, anchor: 0 }), view.prev(), view.goTo({ index: 3, anchor: 0 })]);
    out.push(chapter());
    view.setAttribute('animated', '');
    await view.goTo({ index: 3, anchor: 1 });
    await Promise.all([view.next(), view.goTo({ index: 1, anchor: 1 })]);
    out.push(chapter());
    await view.next();
    out.push(chapter(), String(seen.at(-1)!.turn));
    view.setStyles(['', 'p{color:red}']);
    const turning = view.next();
    view.destroy();
    view.remove();
    await Promise.allSettled([turning]);
    await new Promise((r) => setTimeout(r, 400));
    return out;
  });
  expect(at).toEqual(['Chapter 3', 'Chapter 1', 'Chapter 2', 'true']);
  expect(errors).toEqual([]);
});

/** What the engine told of, in `window.told`; and chapters that come late or never. */
async function listenIn(page: Page, scrolled: boolean): Promise<void> {
  await page.evaluate((isScrolled) => {
    const { view, epub } = (window as unknown as { book: InEngine }).book;
    const told: Array<[index: number, turn: boolean]> = [];
    view.setAttribute('max-inline-size', '720px');
    view.setAttribute('flow', isScrolled ? 'scrolled' : 'paginated');
    view.addEventListener('relocate', (e) => {
      const { index, turn } = (e as CustomEvent<{ index: number; turn: boolean }>).detail;
      told.push([index, turn]);
    });
    Object.assign(window, { told, sections: epub.sections });
  }, scrolled);
}
const told = (page: Page): Promise<Array<[number, boolean]>> => page.evaluate(() => (window as unknown as { told: Array<[number, boolean]> }).told.splice(0));
const longBook = async (more: Parameters<typeof makeEpub>[0] | object = {}): Promise<number[]> => [
  ...(await makeEpub({
    title: 'T',
    chapters: Array.from({ length: 4 }, (_, i) => ({ title: `${i}`, body: `<h1>Chapter ${i}</h1><p>${'By the time she reached the weir, the lanterns had begun to gutter. '.repeat(120)}</p>` })),
    ...more,
  })),
];

test('no turn comes of a chapter that is missing or still loads', async ({ page }) => {
  test.skip(test.info().project.name !== 'desktop', 'the same on every screen');
  await gotoDemo(page);
  await openInEngine(page, await longBook());
  await listenIn(page, true);
  // The first one shown is missing: there is no page to turn from.
  const missing = await page.evaluate(async () => {
    const { view, missing } = (window as unknown as { book: InEngine }).book;
    const { sections } = window as unknown as { sections: Array<{ load(): Promise<string> }> };
    const load = sections[2]!.load;
    sections[2]!.load = () => Promise.reject(new Error('not here'));
    await view.goTo({ index: 2, anchor: 0 });
    await view.next();
    await view.prev();
    sections[2]!.load = load;
    return missing.length;
  });
  expect(missing).toBe(1);
  expect(await told(page)).toEqual([]);

  // Far down in one chapter, then a look at another that takes a second to lay out.
  await page.route('**/slow.png', (route) => setTimeout(() => void route.fulfill({ status: 404 }), 1000));
  await page.evaluate(async () => {
    const { view } = (window as unknown as { book: InEngine }).book;
    const { sections } = window as unknown as { sections: Array<{ load(): Promise<string> }> };
    await view.goTo({ index: 0, anchor: 0.6 });
    const load = sections[1]!.load;
    sections[1]!.load = async () => {
      const text = await (await fetch(await load())).text();
      return URL.createObjectURL(new Blob([text.replace('</body>', `<img src="${location.origin}/slow.png"/></body>`)], { type: 'application/xhtml+xml' }));
    };
    await view.goTo({ index: 1, anchor: 0.3 });
    await new Promise((r) => setTimeout(r, 600));
  });
  const seen = await told(page);
  expect(seen.filter(([, turn]) => turn)).toEqual([]);
  expect(seen.at(-1)).toEqual([1, false]);
  // And what the reader scrolls still counts.
  await page.mouse.move(200, 300);
  await page.mouse.wheel(0, 300);
  await expect.poll(async () => (await told(page)).at(-1)).toEqual([1, true]);
});

test('a turn into a missing chapter says so last of all but the old page; one that still slides can be ended', async ({ page }) => {
  test.skip(test.info().project.name !== 'desktop', 'the same on every screen');
  await gotoDemo(page);
  await openInEngine(page, await longBook());
  await listenIn(page, false);
  const at = await page.evaluate(async () => {
    const { view, missing } = (window as unknown as { book: InEngine }).book;
    const { sections, told } = window as unknown as { sections: Array<{ load(): Promise<string> }>; told: unknown[] };
    sections[1]!.load = () => Promise.reject(new Error('not here'));
    await view.goTo({ index: 0, anchor: 1 });
    told.length = 0;
    await view.next();
    const failed = [missing.length, ...told.splice(0)];
    view.setAttribute('animated', '');
    await view.goTo({ index: 0, anchor: 0 });
    told.length = 0;
    const turning = view.next();
    await new Promise((r) => setTimeout(r, 60));
    // The page may be laid out once more meanwhile, which is no turn.
    const turns = (): unknown[] => told.splice(0).filter((t) => (t as [number, boolean])[1]);
    const before = turns().length;
    view.finish();
    const ended = [before, ...turns(), view.page];
    await turning;
    return { failed, ended, after: turns().length, page: view.page };
  });
  expect(at.failed).toEqual([1, [0, false]]);
  expect(at.ended).toEqual([0, [0, true], 2]);
  expect(at).toMatchObject({ after: 0, page: 2 });
});

test('selecting text to the edge of the page turns nothing', async ({ page }) => {
  test.skip(test.info().project.name !== 'desktop', 'the same on every screen');
  await gotoDemo(page);
  await openInEngine(page, await longBook());
  await listenIn(page, false);
  await page.evaluate(() => (window as unknown as { book: InEngine }).book.view.goTo({ index: 0, anchor: 0 }));
  await told(page);
  await page.mouse.move(120, 300);
  await page.mouse.down();
  await page.mouse.move(395, 690, { steps: 8 });
  await page.waitForTimeout(1000);
  await page.mouse.up();
  await page.waitForTimeout(300);
  expect((await told(page)).filter(([, turn]) => turn)).toEqual([]);
});

test('a book that only its chapters call right to left goes on to the left', async ({ page }) => {
  test.skip(test.info().project.name !== 'desktop', 'the same on every screen');
  await gotoDemo(page);
  await openInEngine(page, await longBook({ chapters: [{ title: 'a', body: '<h1>Chapter 0</h1>' }, { title: 'b', body: '<div dir="ltr">Chapter 1</div>' }] }));
  const sides = await page.evaluate(async () => {
    const { view, epub } = (window as unknown as { book: InEngine }).book;
    const load = epub.sections[0]!.load;
    epub.sections[0]!.load = async () => {
      const text = await (await fetch((await load())!)).text();
      return URL.createObjectURL(new Blob([text.replace('<body', '<body dir="rtl"')], { type: 'application/xhtml+xml' }));
    };
    await view.goTo({ index: 0, anchor: 0 });
    const first = view.isRtl;
    await view.goTo({ index: 1, anchor: 0 });
    return [first, view.isRtl];
  });
  expect(sides).toEqual([true, false]);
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

import type { Page } from '@playwright/test';

const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
/** The addresses that were asked for, since the last `wikimedia`. */
export const asked: string[] = [];
/** Wikimedia, as the tests know it: only "ferry" and "bell" are words. */
export async function wikimedia(page: Page): Promise<void> {
  asked.length = 0;
  const headers = { 'access-control-allow-origin': '*' };
  await page.route(/https:\/\/(?:\w+\.wiktionary|\w+\.wikipedia|(?:thumb|upload)\.wikimedia)\.org\//, async (route) => {
    const url = new URL(route.request().url());
    asked.push(url.href);
    if (url.host.endsWith('.wikimedia.org')) return route.fulfill({ body: PIXEL, contentType: 'image/png', headers });
    const word = decodeURIComponent(url.pathname.split('/').at(-1)!).toLowerCase();
    if (url.host === 'en.wiktionary.org' && ['ferry', 'bell'].includes(word))
      return route.fulfill({ headers, json: { en: [{ partOfSpeech: 'Noun', language: 'English', definitions: [{ definition: `A <b>${word}</b>, as Wiktionary says.` }] }] } });
    if (url.host.endsWith('wikipedia.org')) {
      const title = url.searchParams.get('titles') ?? 'x';
      return route.fulfill({ headers, json: { query: { pages: [{ title, description: 'Boat that carries people', extract: 'A ferry is a boat that carries people, and sometimes cars, over water.', thumbnail: { source: 'https://thumb.wikimedia.org/a.png', width: 1, height: 1 }, original: { source: 'https://upload.wikimedia.org/a.png', width: 1, height: 1 } }] } } });
    }
    return route.fulfill({ status: 404, headers, json: {} });
  });
}

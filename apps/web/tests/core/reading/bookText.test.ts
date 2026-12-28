// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { countChapters, guessChapters, searchBook, type Hit } from '../../../src/core/reading/bookText';
import { NotOnDeviceError, type EbookFiles } from '../../../src/core/reading/ebookFiles';
import { rangeAt } from '../../../src/core/reading/units';
import { cleanChapter } from '../../../src/core/reading/clean';

const page = (body: string): string => `<html xmlns="http://www.w3.org/1999/xhtml"><body>${body}</body></html>`;
function filesOf(texts: Record<string, string | Error>): EbookFiles {
  return {
    isOld: false,
    has: (p) => p in texts,
    size: (p) => String(texts[p]).length,
    text: async (p) => {
      const t = texts[p];
      if (typeof t !== 'string') throw t ?? new Error('missing');
      return t;
    },
    blob: async () => new Blob(),
    keep: async () => {},
    keepAll: async () => 0,
    chapters: undefined,
    rememberChapters: async () => {},
    locate: async () => ({ at: 0, packed: 0, size: 0, method: 0 as const }),
    narration: async () => undefined,
    rememberNarration: async () => {},
  };
}
const never = new AbortController().signal;

async function search(texts: Record<string, string>, query: string): Promise<Array<{ chapter: number; hits: Hit[] }>> {
  const files = filesOf(texts);
  const found = [];
  for await (const f of searchBook(files, Object.keys(texts).map((path) => ({ path, units: 1 })), query, never)) found.push(f);
  return found;
}

describe('the length of a book', () => {
  it('counts every chapter, in order', async () => {
    const texts = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`c${i}.xhtml`, page(`<p>${'x'.repeat(i + 1)}</p>`)]));
    const chapters = await countChapters(filesOf(texts), Object.keys(texts).map((path) => ({ path })), never);
    expect(chapters.map((c) => c.units)).toEqual(Array.from({ length: 40 }, (_, i) => i + 1));
  });

  it('counts nothing for pages outside the reading order, and a damaged one as empty', async () => {
    const files = filesOf({ a: page('abc'), notes: page('many words'), bad: new Error('damaged') });
    expect(await countChapters(files, [{ path: 'a' }, { path: 'notes', aside: true }, { path: 'bad' }], never)).toEqual([
      { path: 'a', units: 3 }, { path: 'notes', units: 0 }, { path: 'bad', units: 1 },
    ]);
  });

  it('stops without a connection, and when the book is closed', async () => {
    await expect(countChapters(filesOf({ a: new NotOnDeviceError() }), [{ path: 'a' }], never)).rejects.toBeInstanceOf(NotOnDeviceError);
    const stop = new AbortController();
    stop.abort();
    await expect(countChapters(filesOf({ a: page('a') }), [{ path: 'a' }], stop.signal)).rejects.toThrow();
  });

  it('guesses before that', () => {
    expect(guessChapters(filesOf({ a: 'x'.repeat(100), b: '' }), [{ path: 'a' }, { path: 'b' }, { path: 'a', aside: true }])).toEqual([
      { path: 'a', units: 60 }, { path: 'b', units: 1 }, { path: 'a', units: 0 },
    ]);
  });
});

describe('search', () => {
  it('finds without case and accents, and across what only looks different', async () => {
    const texts = { a: page('<p>nothing</p>'), b: page('<h1>Café <i>du</i>\n   Port</h1><p>port</p>') };
    const [found, ...more] = await search(texts, 'cafe du port');
    expect(more).toEqual([]);
    expect(found!.chapter).toBe(1);
    expect(found!.hits).toHaveLength(1);
    expect(found!.hits[0]!.match).toBe('Café du Port');
  });

  it('names the place of a hit', async () => {
    const text = page('<p>One</p><img src="a.png"/><p>  two   words here</p>');
    const [found] = await search({ a: text }, 'WORDS');
    const { place, before, match, after } = found!.hits[0]!;
    const body = new DOMParser().parseFromString(cleanChapter(text, 'application/xhtml+xml'), 'application/xhtml+xml').body;
    const range = rangeAt(body, place.unit);
    expect(range.startContainer.nodeValue!.slice(range.startOffset)).toBe('words here');
    expect([before, match, after]).toEqual(['One two ', 'words', ' here']);
  });

  it('does not join two paragraphs, and finds typed quotes', async () => {
    expect(await search({ a: page('<p>end</p><p>start</p>') }, 'end start')).toEqual([]);
    expect(await search({ a: page('<p>don’t “go”</p>') }, 'don\'t "go"')).toHaveLength(1);
  });

  it('finds signs of two parts at the right place', async () => {
    const [found] = await search({ a: page('<p>\u{1f984}\u{1f984} e\u0301te\u0301 x</p>') }, 'été');
    expect(found!.hits[0]!.match.normalize('NFC')).toBe('été'.normalize('NFC').slice(0, 3));
  });

  it('stops counting at 200 in a chapter, and at once when told', async () => {
    const [found] = await search({ a: page(`<p>${'ab '.repeat(5000)}</p>`) }, 'ab');
    expect(found!.hits).toHaveLength(200);
    const stop = new AbortController();
    const seen = [];
    for await (const f of searchBook(filesOf({ a: page('ab'), b: page('ab') }), [{ path: 'a', units: 1 }, { path: 'b', units: 1 }], 'ab', stop.signal)) {
      seen.push(f);
      stop.abort();
    }
    expect(seen).toHaveLength(1);
    expect(await search({ a: page('ab') }, '  ')).toEqual([]);
  });

  it('ends after 500 in the book', async () => {
    const found = await search(Object.fromEntries(['a', 'b', 'c', 'd'].map((n) => [n, page(`<p>${'ab '.repeat(300)}</p>`)])), 'ab');
    expect(found.map((f) => f.hits.length)).toEqual([200, 200, 100]);
  });

  it('names the chapters that are not here, and passes over damaged ones', async () => {
    const files = filesOf({ a: new NotOnDeviceError(), b: new Error('damaged'), c: page('ab') });
    const found = [];
    for await (const f of searchBook(files, ['a', 'b', 'c'].map((path) => ({ path, units: 1 })), 'ab', never)) found.push(f);
    expect(found).toMatchObject([{ chapter: 0, hits: [], notHere: true }, { chapter: 2, hits: [{}] }]);
  });
});

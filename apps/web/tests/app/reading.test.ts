// @vitest-environment jsdom
/** Plan 4.2 Task 4: opening a book for reading, with a connection and without. */
import { get } from 'svelte/store';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createReading, type OpenedBook, type Reading } from '../../src/app/reading';
import { makeEpub, smilOf, type EpubOptions } from '../../src/dev/makeEpub';
import type { IndexEntry } from '../../src/core/library/index';
import { SyncEngine } from '../../src/core/sync/syncEngine';
import type { Book } from '../../src/core/types';
import { Kv } from '../fakes/kv';

const prose = (words: string): string => `<p>${words.repeat(60)}</p>`;
const THREE: EpubOptions = {
  title: 'Three',
  chapters: [
    { title: 'One', body: `<h1>One</h1>${prose('first ')}` },
    { title: 'Two', body: `<h1>Two</h1>${prose('second ')}<h2 id="mid">Middle</h2>${prose('after ')}` },
    { title: 'Notes', body: '<h1>Notes</h1><p id="n1">A note.</p>', aside: true },
  ],
};

interface Bench { book: Book; reading: Reading; local: Kv; reads: number; online: boolean; hangs?: boolean; speaks?: string | null; inPlayer?: string | null; entries: Record<string, IndexEntry>; flush: ReturnType<typeof vi.fn> }
let bench: Bench;
async function set(options: EpubOptions = THREE, entry: Partial<NonNullable<IndexEntry['ebook']>> = {}): Promise<Bench> {
  const bytes = await makeEpub(options);
  const local = new Kv();
  const book = { id: 'b', title: 'Three', parts: [], epub: { fileId: 'f', modifiedTime: 't1', size: bytes.length } } as unknown as Book;
  const b = (bench = { book, local, reads: 0, online: true, entries: {}, flush: vi.fn(async () => {}) } as unknown as Bench);
  b.entries.b = { bookId: 'b', ebook: { narrated: false, ...entry } } as unknown as IndexEntry;
  const store = { get: async () => { throw new TypeError('offline'); }, put: async () => { throw new TypeError('offline'); }, list: async () => { throw new TypeError('offline'); } };
  const asked = <T,>(answer: T): T => {
    b.reads += 1;
    if (!b.online) throw new TypeError('Failed to fetch');
    return answer;
  };
  b.reading = createReading({
    local,
    drive: {
      getFile: async () => asked({ id: 'f', name: 'three.epub', mimeType: 'application/epub+zip', size: String(bytes.length) }),
      readRange: async (_: unknown, from: number, length: number) => (b.hangs ? new Promise(() => {}) : asked(bytes.slice(from, from + length))),
      reachable: async () => b.online,
    } as never,
    sync: new SyncEngine(store as never, local, { id: 'd', name: 'This' }),
    index: { setTextLength: vi.fn(() => true), all: () => b.entries } as never,
    rawBook: (id) => (id === 'b' ? book : undefined),
    rawEntry: (id) => b.entries[id],
    addEntry: vi.fn(),
    known: () => undefined,
    follow: () => true,
    now: () => Date.now(),
    flush: b.flush as never,
    isSpoken: (id) => b.speaks === id,
    isInPlayer: (id) => b.inPlayer === id,
  });
  return b;
}
const TOLD: EpubOptions = {
  title: 'Told',
  narrationMs: 5000,
  files: { 'a.mp3': new Uint8Array(500), 'b.mp3': new Uint8Array(500) },
  chapters: [
    { path: 'one.xhtml', title: 'One', body: '<h1>One</h1><p id="s1">First words.</p>', smil: smilOf('one.xhtml', 'a.mp3', [['s1', 0, 2]]) },
    { path: 'two.xhtml', title: 'Two', body: '<p id="s1">More words.</p><p id="s2">Last words.</p>', smil: smilOf('two.xhtml', 'b.mp3', [['s1', 0, 1], ['s2', 1, 3]]) },
  ],
};
const open = (id = 'b'): Promise<OpenedBook> => bench.reading.open(id, async () => {});
afterEach(() => bench?.reading.close());

describe('opening', () => {
  it('gives chapters, contents and, soon, their real lengths; the rest is kept for later', async () => {
    await set();
    const opened = await open();
    expect(get(opened.toc).map((t) => t.title)).toEqual(expect.arrayContaining(['One', 'Two']));
    await vi.waitFor(() => expect(get(opened.chapters).counted).toBe(true));
    const { list } = get(opened.chapters);
    expect(list).toHaveLength(3);
    expect(list[0]!.units).toBeGreaterThan(300);
    expect(list[2]!.units).toBe(0);
    expect(bench.reading.partsOf('b')).toBeDefined();
    expect(bench.reading.partsOf('other')).toBeUndefined();
    opened.close();
    expect(bench.reading.partsOf('b')).toBeUndefined();
    expect(bench.flush).toHaveBeenCalled();
  });

  it('opens again without a connection once it was kept', async () => {
    await set();
    const first = await open();
    await vi.waitFor(async () => expect((await bench.local.keys('ebook/b/')).length).toBeGreaterThan(4));
    await vi.waitFor(() => expect(get(first.chapters).counted).toBe(true));
    first.close();
    bench.online = false;
    const again = await open();
    expect(get(again.chapters)).toMatchObject({ counted: true });
    expect(await again.headingOf({ chapter: 1, unit: 0 }, { chapter: 1, unit: 50 })).toBe('Two');
  });

  it('finds where an address leads, and the heading of a page', async () => {
    await set();
    const opened = await open();
    const path = get(opened.toc).find((t) => t.title === 'Two')!.href;
    const mid = await opened.placeOf(`${path}#mid`);
    expect(mid!.chapter).toBe(1);
    expect(mid!.unit).toBeGreaterThan(300);
    expect(await opened.placeOf(`${path}#nowhere`)).toEqual({ chapter: 1, unit: 0 });
    expect(await opened.placeOf('missing.xhtml')).toBeNull();
    expect(await opened.headingOf(mid!, { ...mid!, unit: mid!.unit + 100 })).toBe('Middle');
    expect(await opened.headingOf({ chapter: 1, unit: 40 }, { chapter: 1, unit: 90 })).toBe('Two');
  });

  it('a chapter that Drive never sends gives way after 20 s, and later ones come', async () => {
    await set();
    const { local } = bench;
    const first = await open();
    await vi.waitFor(() => expect(get(first.chapters).counted).toBe(true));
    await vi.waitFor(async () => expect((await local.keys('ebook/b/f/')).length).toBeGreaterThan(4));
    first.close();
    for (const key of await local.keys('ebook/b/f/')) if (/ch[12]\./.test(key)) await local.del(key);
    // jsdom has none.
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} }));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      bench.hangs = true;
      const again = await open();
      const sections = (again.engine as { sections: Array<{ load(): Promise<string> }> }).sections;
      const [one, two] = [sections[0]!.load(), sections[1]!.load()].map((p) => p.catch((e: Error) => e.name));
      await vi.advanceTimersByTimeAsync(20_100);
      expect(await one).toBe('NotOnDeviceError');
      expect(await two).toBe('NotOnDeviceError'); // at once, not after 20 s more
      bench.hangs = false;
      bench.reading.online();
      expect(await sections[1]!.load()).toMatch(/^blob:/);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it('one book at a time', async () => {
    await set();
    const first = await open();
    const stop = vi.spyOn(first.place, 'stop');
    await open();
    expect(stop).toHaveBeenCalled();
    first.close(); // late: the second stays
    expect(bench.reading.partsOf('b')).toBeDefined();
  });
});

describe('what can not be opened says why', () => {
  it('no connection, the first time', async () => {
    await set();
    bench.online = false;
    await expect(open()).rejects.toMatchObject({ why: 'offline' });
    bench.online = true;
    await expect(open()).resolves.toBeDefined();
  });
  it('protected, without asking Drive', async () => {
    await set(THREE, { locked: 'protected' });
    await expect(open()).rejects.toMatchObject({ why: 'protected' });
    expect(bench.reads).toBe(0);
  });
  it('not in the library', async () => {
    await set();
    await expect(open('x')).rejects.toMatchObject({ why: 'gone' });
  });
});

describe('the narration', () => {
  const why = (p: Promise<unknown>): Promise<unknown> => p.then(() => 'read', (e: { why?: string }) => e.why);

  it('is made once, for a book that is closed, and kept for later', async () => {
    await set(TOLD);
    const first = bench.reading.narrationOf('b');
    expect(bench.reading.heard('b')).toBeUndefined();
    expect(bench.reading.narrationOf('b')).toBe(first);
    const n = await first;
    expect(n.count).toBe(3);
    expect(n.chapters.map((c) => c.title)).toEqual(['One', 'Two']);
    expect(n.parts.parts.map((p) => p.durationMs)).toEqual([2000, 3000]);
    expect(bench.reading.heard('b')).toBe(n);
    expect(bench.reading.partsOf('b')).toBe(n.parts);
  });

  it('without a connection it says so, and the next try can do it; from what is kept it needs none', async () => {
    await set(TOLD);
    bench.online = false;
    expect(await why(bench.reading.narrationOf('b'))).toBe('offline');
    bench.online = true;
    const opened = await open();
    expect(await why(bench.reading.narrationOf('b'))).toBe('read');
    opened.close();
    expect((await bench.local.keys('ebook/b/')).some((k) => k.endsWith('/narration'))).toBe(true);
    expect(opened.book.id).toBe('b');
  });

  it('gives the words of its sentences, of a book that is closed or open (plan 6.3)', async () => {
    await set(TOLD);
    const n = await bench.reading.narrationOf('b');
    const all = [0, 1, 2].map((i) => n.sentence(i)!);
    expect(await bench.reading.wordsOf('b', all)).toEqual(['First words.', 'More words.', 'Last words.']);
    expect(await bench.reading.allWords('b')).toEqual(['First words.', 'More words.', 'Last words.']);
    await open();
    expect(await bench.reading.wordsOf('b', all.slice(1, 2))).toEqual(['More words.']);
    expect(await why(bench.reading.wordsOf('other', all))).toBe('gone');
  });

  it('words of a chapter that was read are there without reading it again', async () => {
    await set(TOLD);
    const n = await bench.reading.narrationOf('b');
    await bench.reading.wordsOf('b', [n.sentence(1)!]);
    const parse = vi.spyOn(DOMParser.prototype, 'parseFromString');
    const get = vi.spyOn(bench.local, 'get');
    expect(await bench.reading.wordsOf('b', [n.sentence(2)!])).toEqual(['Last words.']);
    expect(parse).not.toHaveBeenCalled();
    expect(get).not.toHaveBeenCalled();
    expect(await bench.reading.wordsOf('b', [n.sentence(0)!])).toEqual(['First words.']);
    expect(parse).toHaveBeenCalled();
    parse.mockRestore();
  });

  it('of a book without one: silent', async () => {
    await set();
    expect(await why(bench.reading.narrationOf('b'))).toBe('silent');
    expect(await why(bench.reading.narrationOf('other'))).toBe('gone');
  });

  it('of the book that plays stays, whatever else is asked for', async () => {
    await set(TOLD);
    await bench.reading.narrationOf('b');
    bench.speaks = 'b';
    await why(bench.reading.narrationOf('other'));
    expect(bench.reading.heard('b')).toBeDefined();
    bench.speaks = null;
    bench.inPlayer = 'b'; // paused
    await why(bench.reading.narrationOf('other'));
    expect(bench.reading.heard('b')).toBeDefined();
    bench.inPlayer = null;
    await why(bench.reading.narrationOf('other'));
    expect(bench.reading.heard('b')).toBeUndefined();
  });

  it('is not used for another version of the book', async () => {
    await set(TOLD);
    await bench.reading.narrationOf('b');
    bench.book.epub!.modifiedTime = 't2';
    expect(bench.reading.heard('b')).toBeUndefined();
    bench.online = false;
    expect(await why(bench.reading.narrationOf('b'))).toBe('offline');
  });
});

// @vitest-environment jsdom
/**
 * Plan 1.6 Task 3: the order in which covers and readings arrive. The rest of
 * `ShownBooks` is covered in tests/integration/editBooks.test.ts.
 */
import { get } from 'svelte/store';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createShownBooks } from '../../src/app/shownBooks';
import { COVER_LOOKS_KEY, type CoverCache } from '../../src/core/library/covers';
import type { IndexEntry } from '../../src/core/library/index';
import type { EditStore } from '../../src/core/sync/editStore';
import type { Book } from '../../src/core/types';
import type { CoverLook } from '../../src/ui/coverLook';
import type { KeyValueStore } from '../../src/platform/types';
import { coverLooks, coverUrls, indexEntries, library } from '../../src/ui/stores/app';

const BOOK: Book = { id: 'b', kind: 'file', title: 'B', parts: [], seriesId: null, seriesIndex: null, sidecars: {} };
const entry = (over: Partial<IndexEntry> = {}): IndexEntry => ({
  bookId: 'b',
  partsKey: 'k',
  meta: { title: 'B' },
  parts: [],
  chapters: [],
  ...over,
});
const after = <T>(ms: number, value: T): Promise<T> => new Promise((r) => setTimeout(() => r(value), ms));

/** What the device keeps, and each write to it. */
function store(data: Record<string, unknown> = {}) {
  const writes: string[] = [];
  const kv: KeyValueStore = {
    get: async <T>(key: string) => data[key] as T | undefined,
    set: async (key, v) => {
      writes.push(key);
      data[key] = structuredClone(v);
    },
    del: async (key) => void delete data[key],
    keys: async () => Object.keys(data),
  };
  return Object.assign(kv, { data, writes });
}

/** A book with an edited cover; each cover arrives after its own time. */
function setup(ms: { edited: number; original: number }) {
  const edited = new Blob(['edited']);
  const original = new Blob(['original']);
  const seen: string[] = [];
  Object.assign(URL, { createObjectURL: (b: Blob) => (b === edited ? 'edited' : 'original') });
  const edits = {
    all: () => ({ b: { schemaVersion: 1, bookId: 'b', cover: { at: '2026-12-22T00:00:00.000Z', value: 'b-1.jpg' } } }),
    cover: () => after(ms.edited, edited),
  } as unknown as EditStore;
  const covers = { getCover: () => after(ms.original, original) } as unknown as CoverCache;
  const books = createShownBooks({ edits, covers, local: store(), look: async () => null, ready: async () => {}, onCover: () => {} });
  books.setLibrary({ rootId: 'r', books: { b: BOOK }, series: {}, top: [{ type: 'book', id: 'b' }] });
  coverUrls.set({});
  stop = coverUrls.subscribe((m) => m.b && seen.push(m.b));
  return { books, seen };
}

let stop = (): void => {};
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  stop();
  vi.useRealTimers();
  library.set({ rootId: '', books: {}, series: {}, top: [] });
  indexEntries.set({});
  coverUrls.set({});
  coverLooks.set({});
});

it('a quick edited cover is the only one to show', async () => {
  const { books, seen } = setup({ edited: 50, original: 0 });
  books.addEntry(entry());
  void books.showCover('b');
  await vi.advanceTimersByTimeAsync(1_000);
  expect(seen).toEqual(['edited']);
});

it('a slow one lets the original show first, also when the book is read only meanwhile', async () => {
  const { books, seen } = setup({ edited: 5_000, original: 10 });
  void books.showCover('b');
  await vi.advanceTimersByTimeAsync(1_000);
  expect(seen).toEqual([]); // not read: no original to show
  books.addEntry(entry());
  void books.showCover('b', true);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(seen).toEqual(['original']);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(seen).toEqual(['original', 'edited']);
});

it('an original that comes after the edited cover does not show', async () => {
  const { books, seen } = setup({ edited: 300, original: 400 });
  books.addEntry(entry());
  void books.showCover('b');
  await vi.advanceTimersByTimeAsync(2_000);
  expect(seen).toEqual(['edited']);
});

it('an open book keeps the entry it was opened with, until a book is opened again', () => {
  const { books } = setup({ edited: 0, original: 0 });
  const guess = entry({ unread: true });
  books.opened(guess);
  books.addEntry(entry());
  expect(books.rawEntry('b')).toBe(guess);
  books.opened(entry({ bookId: 'c' }));
  expect(books.rawEntry('b')!.unread).toBeUndefined(); // what came meanwhile
});

/** Books of which this device keeps the covers in `kept`; what Drive has comes from `getCover`. */
function keptSetup(ids: string[], kept: Record<string, string>, getCover: (id: string) => Promise<Blob | null>, edited: string[] = [], { local = store(), look = async (_: Blob): Promise<CoverLook | null> => null } = {}) {
  let made = 0;
  const shown: Record<string, Promise<string>> = {};
  Object.assign(URL, {
    createObjectURL: (b: Blob) => {
      const url = `url-${++made}`;
      shown[url] = b.text();
      return url;
    },
  });
  const edits = {
    all: () => Object.fromEntries(edited.map((id) => [id, { schemaVersion: 1, bookId: id, cover: { at: '2026-12-22T00:00:00.000Z', value: `${id}-1.jpg` } }])),
    cover: async () => new Blob(['edited']),
  } as unknown as EditStore;
  const covers = {
    kept: async (id: string) => (kept[id] === undefined ? null : new Blob([kept[id]!])),
    getCover: (e: IndexEntry) => getCover(e.bookId),
  } as unknown as CoverCache;
  const books = createShownBooks({ edits, covers, local, look, ready: async () => {}, onCover: () => {} });
  books.setLibrary({ rootId: 'r', books: Object.fromEntries(ids.map((id) => [id, { ...BOOK, id }])), series: {}, top: [] });
  return { books, local, edited, textOf: (id: string) => shown[get(coverUrls)[id] ?? ''] };
}

it('the covers kept on the device show without the books having been read, an edited one before the original', async () => {
  const { books, textOf } = keptSetup(['b', 'c', 'd'], { b: 'one', c: 'two' }, async () => null, ['c']);
  await books.showKeptCovers();
  expect(await textOf('b')).toBe('one');
  expect(await textOf('c')).toBe('edited');
  expect(get(coverUrls)).not.toHaveProperty('d');
});

it('a cover that is the same when it is loaded again keeps its place on screen, and another one replaces it', async () => {
  let now = 'one';
  const { books, textOf } = keptSetup(['b'], { b: 'one' }, async () => new Blob([now]));
  await books.showKeptCovers();
  const before = get(coverUrls).b;
  books.addEntry(entry());
  await books.showCover('b', true);
  expect(get(coverUrls).b).toBe(before);
  now = 'another';
  await books.showCover('b', true);
  expect(await textOf('b')).toBe('another');
});

it('a kept cover does not cover one that came meanwhile', async () => {
  const { books, textOf } = keptSetup(['b'], { b: 'old' }, async () => new Blob(['newer']));
  books.addEntry(entry());
  const kept = books.showKeptCovers();
  await books.showCover('b', true);
  await kept;
  expect(await textOf('b')).toBe('newer');
});

// ---- Plan 4.1 Task 5: the looks of the covers -------------------------------

const TALL: CoverLook = { ratio: 0.66, sides: ['#111111', '#222222'] };
const WIDE: CoverLook = { ratio: 1.5, sides: ['#333333', '#444444'] };
/** More than the looks need to be worked out and stored. */
const LONG = 10_000;
const keptLook = (text: string, look: CoverLook | null) => ({ size: text.length, type: '', look });

it('a cover shows before its look is known, and the look comes after', async () => {
  const { books } = keptSetup(['b'], { b: 'one' }, async () => null, [], { look: () => after(500, TALL) });
  await books.showKeptCovers();
  expect(get(coverUrls)).toHaveProperty('b');
  expect(get(coverLooks)).toEqual({});
  await vi.advanceTimersByTimeAsync(LONG);
  expect(get(coverLooks)).toEqual({ b: TALL });
});

it('looks are worked out two at a time, and stored in one go', async () => {
  let now = 0;
  let most = 0;
  const look = async (): Promise<CoverLook> => {
    most = Math.max(most, ++now);
    await after(10, null);
    now -= 1;
    return TALL;
  };
  const ids = Array.from({ length: 30 }, (_, i) => `b${i}`);
  const { books, local } = keptSetup(ids, Object.fromEntries(ids.map((id) => [id, id])), async () => null, [], { look });
  await books.showKeptCovers();
  await vi.advanceTimersByTimeAsync(LONG);
  expect(most).toBe(2);
  expect(Object.keys(get(coverLooks))).toHaveLength(30);
  expect(Object.keys(local.data[COVER_LOOKS_KEY] as object)).toHaveLength(30);
  expect(local.writes).toEqual([COVER_LOOKS_KEY]);
});

it('a look kept on the device is there when the cover first shows, and nothing is worked out or stored again', async () => {
  const look = vi.fn(async () => WIDE);
  const local = store({ [COVER_LOOKS_KEY]: { b: keptLook('one', TALL), c: keptLook('edited', WIDE) } });
  const { books } = keptSetup(['b', 'c'], { b: 'one' }, async () => null, ['c'], { local, look });
  const before: unknown[] = [];
  const stopLooking = coverUrls.subscribe((urls) => urls.b && before.push(get(coverLooks).b));
  await books.showKeptCovers();
  stopLooking();
  expect(before[0]).toEqual(TALL);
  await vi.advanceTimersByTimeAsync(LONG);
  expect(get(coverLooks)).toEqual({ b: TALL, c: WIDE });
  expect(look).not.toHaveBeenCalled();
  expect(local.writes).toEqual([]);
});

it('another cover takes the look of the one before it away at once, and gets its own', async () => {
  let now = 'one';
  const look = async (image: Blob): Promise<CoverLook> => ((await image.text()) === 'one' ? TALL : WIDE);
  const { books, local } = keptSetup(['b'], { b: 'one' }, async () => new Blob([now]), [], { look });
  await books.showKeptCovers();
  await vi.advanceTimersByTimeAsync(LONG);
  expect(get(coverLooks)).toEqual({ b: TALL });
  books.addEntry(entry());
  now = 'another';
  await books.showCover('b', true);
  expect(get(coverLooks)).toEqual({});
  await vi.advanceTimersByTimeAsync(LONG);
  expect(get(coverLooks)).toEqual({ b: WIDE });
  expect(local.data[COVER_LOOKS_KEY]).toEqual({ b: keptLook('another', WIDE) });
});

it('an older look that is slow never replaces a newer one', async () => {
  let now = 'slow';
  const look = async (image: Blob): Promise<CoverLook> => ((await image.text()) === 'slow' ? after(2_000, TALL) : WIDE);
  const { books, local } = keptSetup(['b'], { b: 'slow' }, async () => new Blob([now]), [], { look });
  await books.showKeptCovers();
  await vi.advanceTimersByTimeAsync(1_000); // it is being worked out
  books.addEntry(entry());
  now = 'quick!';
  await books.showCover('b', true);
  const seen: unknown[] = [];
  const stopLooking = coverLooks.subscribe((m) => m.b && seen.push(m.b));
  await vi.advanceTimersByTimeAsync(LONG);
  stopLooking();
  expect(seen).toEqual([WIDE]);
  expect(local.data[COVER_LOOKS_KEY]).toEqual({ b: keptLook('quick!', WIDE) });
});

it('a cover whose look fails shows on, and the others get theirs', async () => {
  const look = async (image: Blob): Promise<CoverLook> => {
    if ((await image.text()) === 'one') throw new Error('no');
    return TALL;
  };
  const { books } = keptSetup(['b', 'c'], { b: 'one', c: 'two' }, async () => null, [], { look });
  await books.showKeptCovers();
  await vi.advanceTimersByTimeAsync(LONG);
  expect(Object.keys(get(coverUrls))).toEqual(['b', 'c']);
  expect(get(coverLooks)).toEqual({ c: TALL });
});

it('the looks of books that are gone, and of a cover that was removed, are dropped', async () => {
  const local = store({ [COVER_LOOKS_KEY]: { b: keptLook('edited', TALL), c: keptLook('two', TALL), gone: keptLook('x', TALL) } });
  const { books, edited } = keptSetup(['b', 'c'], { c: 'two' }, async () => null, ['b'], { local });
  await books.showKeptCovers();
  await vi.advanceTimersByTimeAsync(LONG);
  expect(Object.keys(local.data[COVER_LOOKS_KEY] as object)).toEqual(['b', 'c']);

  edited.length = 0; // the edited cover is taken back, and there is no other
  await books.showCover('b');
  expect(get(coverUrls)).not.toHaveProperty('b');
  expect(get(coverLooks)).toEqual({ c: TALL });
  await vi.advanceTimersByTimeAsync(LONG);
  expect(Object.keys(local.data[COVER_LOOKS_KEY] as object)).toEqual(['c']);

  books.setLibrary({ rootId: 'r', books: {}, series: {}, top: [] }); // and now a book goes
  await vi.advanceTimersByTimeAsync(LONG);
  expect(local.data[COVER_LOOKS_KEY]).toEqual({});
});

it('that a cover has no look is kept as well: it is not tried again at the next start, but another cover is', async () => {
  const look = vi.fn(async (): Promise<CoverLook | null> => null);
  const local = store();
  const first = keptSetup(['b'], { b: 'one' }, async () => null, [], { local, look });
  await first.books.showKeptCovers();
  await vi.advanceTimersByTimeAsync(LONG);
  expect(local.data[COVER_LOOKS_KEY]).toEqual({ b: keptLook('one', null) });

  coverUrls.set({});
  const next = keptSetup(['b'], { b: 'one' }, async () => new Blob(['another']), [], { local, look });
  await next.books.showKeptCovers();
  await vi.advanceTimersByTimeAsync(LONG);
  expect(get(coverUrls)).toHaveProperty('b');
  expect(get(coverLooks)).toEqual({});
  expect(look).toHaveBeenCalledOnce();
  next.books.addEntry(entry());
  await next.books.showCover('b', true);
  await vi.advanceTimersByTimeAsync(LONG);
  expect(look).toHaveBeenCalledTimes(2);
});

it('once the looks are cleared, no save brings them back', async () => {
  let now = 'one';
  const { books, local } = keptSetup(['b', 'c'], { b: 'one', c: 'two' }, async () => new Blob([now]), [], { look: async () => TALL });
  await books.showKeptCovers();
  await vi.advanceTimersByTimeAsync(1_000);
  expect(Object.keys(get(coverLooks))).toEqual(['b', 'c']);
  expect(local.writes).toEqual([]); // the save is still to come
  books.clearLooks();
  await vi.advanceTimersByTimeAsync(LONG);
  expect(local.writes).toEqual([]);
  expect(Object.keys(get(coverLooks))).toEqual(['b', 'c']); // they still show

  books.addEntry(entry());
  now = 'another';
  await books.showCover('b', true);
  await vi.advanceTimersByTimeAsync(LONG);
  expect(local.data[COVER_LOOKS_KEY]).toEqual({ b: keptLook('another', TALL) });
});

it('no look is recorded for a book that goes while it is worked out, or waits for its turn', async () => {
  const look = vi.fn(async () => after(500, TALL));
  const { books, local } = keptSetup(['b', 'c', 'd', 'e'], { b: '1', c: '2', d: '3', e: '4' }, async () => null, [], { look });
  await books.showKeptCovers();
  await vi.advanceTimersByTimeAsync(200); // b and c are being worked out
  expect(look).toHaveBeenCalledTimes(2);
  books.setLibrary({ rootId: 'r', books: { c: { ...BOOK, id: 'c' }, e: { ...BOOK, id: 'e' } }, series: {}, top: [] });
  await vi.advanceTimersByTimeAsync(LONG);
  expect(look).toHaveBeenCalledTimes(3);
  expect(Object.keys(get(coverLooks))).toEqual(['c', 'e']);
  expect(Object.keys(local.data[COVER_LOOKS_KEY] as object)).toEqual(['c', 'e']);
});

/** Plan 4.1 Task 6: an ebook goes by the title it has itself, once it was read. */
describe("an ebook's own title", () => {
  const ebook = (id: string, title: string): Book => ({ ...BOOK, id, title, epub: { fileId: id, name: `${title}.epub`, size: 1 } });
  const read = (id: string, title: string, over: Partial<IndexEntry> = {}): IndexEntry =>
    entry({ bookId: id, meta: { title }, ebook: { narrated: false }, ...over });
  const top = (): string[] => get(library).top.map((t) => get(library).books[t.id]!.title);

  function shelf(all: ReturnType<EditStore['all']> = {}) {
    const edits = { all: () => all, cover: async () => null } as unknown as EditStore;
    const books = createShownBooks({ edits, covers: {} as CoverCache, local: store(), look: async () => null, ready: async () => {}, onCover: () => {} });
    const list = [ebook('e1', 'a_file'), ebook('e2', 'b_file'), { ...BOOK, id: 'm', title: 'Middlemarch' }];
    books.setLibrary({ rootId: 'r', books: Object.fromEntries(list.map((b) => [b.id, b])), series: {}, top: list.map((b) => ({ type: 'book', id: b.id })) });
    return books;
  }

  it('takes the place of the file name, and the library is sorted by it', () => {
    const books = shelf();
    expect(top()).toEqual(['a_file', 'b_file', 'Middlemarch']);
    books.setEntries({ e1: read('e1', 'Persuasion'), e2: read('e2', 'Emma'), m: entry({ bookId: 'm', meta: { title: 'From its tags' } }) });
    expect(top()).toEqual(['Emma', 'Middlemarch', 'Persuasion']); // the audiobook goes by its file, as ever
    expect(books.rawBook('e1')!.title).toBe('a_file'); // what reads the file gets the file's name
    expect(books.unedited()!.books.e1!.title).toBe('Persuasion');
  });

  it('an edited one goes before it', () => {
    const books = shelf({ e1: { schemaVersion: 1, bookId: 'e1', title: { at: '2026-12-22T00:00:00.000Z', value: 'My own' } } });
    books.setEntries({ e1: read('e1', 'Persuasion') });
    expect(get(library).books.e1!.title).toBe('My own');
    expect(books.unedited()!.books.e1!.title).toBe('Persuasion');
  });

  it('a guess is no title; names that were read while the cover failed are', () => {
    const books = shelf();
    books.setEntries({ e1: read('e1', 'an_older_file', { unread: true }), e2: read('e2', 'Emma', { unread: true, namesRead: true }) });
    expect(top()).toEqual(['a_file', 'Emma', 'Middlemarch']);
  });

  it('titles that come one after another show together', async () => {
    const books = shelf();
    let changes = -1;
    stop = library.subscribe(() => changes++);
    books.addEntry(read('e1', 'Persuasion'));
    await vi.advanceTimersByTimeAsync(500);
    books.addEntry(read('e2', 'Emma'));
    expect(changes).toBe(0);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(changes).toBe(1);
    expect(top()).toEqual(['Emma', 'Middlemarch', 'Persuasion']);
    books.addEntry(read('e2', 'Emma', { coverFileId: 'c' })); // the same title again
    books.addEntry(entry({ bookId: 'm', meta: { title: 'From its tags' } }));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(changes).toBe(1);
  });

  it('they show at once when they are asked for', () => {
    const books = shelf();
    books.addEntry(read('e1', 'Persuasion'));
    books.showTitlesNow();
    expect(get(library).books.e1!.title).toBe('Persuasion');
  });
});

describe('many books at once', () => {
  const ids = Array.from({ length: 50 }, (_, i) => `b${i}`);
  const of = (id: string, over: Partial<IndexEntry> = {}) => entry({ bookId: id, ...over });
  function many() {
    const { books } = keptSetup(ids, {}, async () => null);
    let updates = 0;
    const end = indexEntries.subscribe(() => updates++);
    stop = end;
    return { books, count: () => updates - 1 };
  }

  it('an entry that shows already changes nothing', () => {
    const { books, count } = many();
    const known = of('b1');
    books.setEntries({ b1: known });
    const before = count();
    books.addEntry(known);
    books.addEntry(known, { together: true });
    vi.advanceTimersByTime(5_000);
    expect(count()).toBe(before);
  });

  it('new ones show in groups', () => {
    const { books, count } = many();
    for (const id of ids) {
      books.addEntry(of(id), { together: true });
      vi.advanceTimersByTime(100);
    }
    expect(books.rawEntry('b49')).toBeDefined();
    vi.advanceTimersByTime(2_000);
    expect(Object.keys(get(indexEntries))).toHaveLength(50);
    expect(count()).toBeLessThanOrEqual(11); // in five seconds
  });

  it('one of a group that is opened shows at once', () => {
    const { books } = many();
    const its = of('b1');
    books.addEntry(its, { together: true });
    books.opened(its);
    expect(get(indexEntries).b1).toBe(its);
  });

  it('all of them anew: the open book keeps the entry it was opened with', () => {
    const { books } = many();
    const guess = of('b1', { unread: true });
    books.opened(guess);
    books.setEntries({ b1: of('b1'), b2: of('b2') });
    expect(get(indexEntries).b1).toBe(guess);
    expect(get(indexEntries).b2).toBeDefined();
    books.opened(of('b3'));
    expect(books.rawEntry('b1')!.unread).toBeUndefined();
  });
});

it("asked twice at once, an ebook's square cover for the lock screen is made once and stays", async () => {
  const revoked = vi.fn();
  let made = 0;
  Object.assign(URL, { createObjectURL: () => `blob:${++made}`, revokeObjectURL: revoked });
  const edits = { all: () => ({}), cover: async () => null } as unknown as EditStore;
  const covers = { getCover: async () => new Blob(['tall']) } as unknown as CoverCache;
  const square = vi.fn(() => after(100, new Blob(['square'])));
  const books = createShownBooks({ edits, covers, local: store(), look: async () => null, square, ready: async () => {}, onCover: () => {} });
  const epub = { fileId: 'b', name: 'b.epub' } as unknown as Book['epub'];
  books.setLibrary({ rootId: 'r', books: { b: { ...BOOK, epub } }, series: {}, top: [{ type: 'book', id: 'b' }] });
  books.addEntry(entry());
  void books.showCover('b');
  await vi.advanceTimersByTimeAsync(1_000);
  const both = Promise.all([books.coverUrl('b'), books.coverUrl('b')]);
  await vi.advanceTimersByTimeAsync(1_000);
  const [one, two] = await both;
  expect(one).toBe(two);
  expect(square).toHaveBeenCalledTimes(1);
  expect(revoked).not.toHaveBeenCalledWith(one);
});

it('a first cover that comes after its book was opened reaches the lock screen', async () => {
  const image = new Blob(['late']);
  Object.assign(URL, { createObjectURL: () => 'late' });
  const heard: Array<Promise<string | null>> = [];
  const covers = { getCover: () => after(2_000, image), getCoverUrl: async () => null } as unknown as CoverCache;
  const books: ReturnType<typeof createShownBooks> = createShownBooks({
    edits: { all: () => ({}) } as unknown as EditStore,
    covers,
    local: store(),
    look: async () => null,
    ready: async () => {},
    onCover: (id) => void heard.push(books.coverUrl(id)),
  });
  books.setLibrary({ rootId: 'r', books: { b: BOOK }, series: {}, top: [{ type: 'book', id: 'b' }] });
  books.addEntry(entry());
  void books.showCover('b');
  expect(await books.coverUrl('b')).toBeNull(); // the player opens it now
  await vi.advanceTimersByTimeAsync(2_000);
  expect(await Promise.all(heard)).toEqual(['late']);
  void books.showCover('b', true);
  await vi.advanceTimersByTimeAsync(2_000); // the same one again is no news
  expect(heard).toHaveLength(1);
});

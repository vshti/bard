import { describe, expect, test } from 'vitest';
import {
  applyToEntry,
  applyToLibrary,
  changeEdits,
  chapterKey,
  mergeEdits,
  parseEdits,
  type BookEdits,
  type SeriesRef,
  type Stamped,
} from '../../../src/core/library/edits';
import { buildLibrary } from '../../../src/core/library/classify';
import type { IndexEntry } from '../../../src/core/library/index';
import type { Library } from '../../../src/core/types';
import { filterBooks } from '../../../src/ui/libraryView';
import { ownerLibrary } from '../../fixtures/library-tree';
import { nestedIndex, nestedLibrary } from '../../ui/nestedFixture';

const T1 = '2026-12-01T10:00:00.000Z';
const T2 = '2026-12-01T11:00:00.000Z';
const T3 = '2026-12-01T12:00:00.000Z';

const set = <T>(value: T, at = T1): Stamped<T> => ({ at, value });
const reset = (at = T1): Stamped<never> => ({ at, reset: true });
const edits = (fields: Partial<BookEdits>, bookId = 'b'): BookEdits => ({ schemaVersion: 1, bookId, ...fields });

const BAD_COVERS = ['edit-covers/b-1.jpg', 'c-1.jpg', 'b-c-1.jpg', 'b-1.png', 'b-.jpg', 'b.jpg', '../b-1.jpg', 'b-1.jpg/x', ''];

/** Freezes everything below, so a mutation throws. */
function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    Object.values(value).forEach(deepFreeze);
  }
  return value;
}

describe('mergeEdits', () => {
  test('keeps one side\'s title and the other\'s author', () => {
    expect(mergeEdits(edits({ title: set('A') }), edits({ author: set('B') }))).toEqual(
      edits({ title: set('A'), author: set('B') }),
    );
  });

  test('the later change of a field wins, value or reset', () => {
    const old = edits({ title: set('Old', T1) });
    expect(mergeEdits(old, edits({ title: set('New', T2) })).title).toEqual(set('New', T2));
    expect(mergeEdits(old, edits({ title: reset(T2) })).title).toEqual(reset(T2));
    expect(mergeEdits(edits({ title: reset(T1) }), edits({ title: set('New', T2) })).title).toEqual(set('New', T2));
  });

  test('times are compared as instants, not as text', () => {
    const a = edits({ title: set('Later', '2026-12-01T09:30:00-05:00') });
    const b = edits({ title: set('Earlier', '2026-12-01T10:00:00.000Z') });
    expect(mergeEdits(a, b).title).toEqual(a.title);
  });

  test('chapters merge one by one', () => {
    const a = edits({ chapters: { 'f@0': set('A0', T2), 'f@5': set('A5') } });
    const b = edits({ chapters: { 'f@0': set('B0', T1), 'f@9': set('B9') } });
    expect(mergeEdits(a, b).chapters).toEqual({ 'f@0': set('A0', T2), 'f@5': set('A5'), 'f@9': set('B9') });
  });

  test('is commutative, associative and idempotent, to the byte', () => {
    const stamps = [undefined, set('x', T1), set('y', T1), reset(T1), set('x', T2), reset(T2)];
    const samples = stamps.flatMap((title, i) =>
      stamps.slice(0, 4).map((name, j) =>
        edits({
          ...(title && { title }),
          ...(name && { chapters: { [`f@${(i + j) % 3}`]: name, 'f@7': stamps[1 + ((i + j) % 5)]! } }),
        }),
      ),
    );
    const json = JSON.stringify;
    for (const a of samples) {
      expect(mergeEdits(a, a)).toEqual(a);
      for (const b of samples) {
        const ab = mergeEdits(a, b);
        expect(json(ab)).toBe(json(mergeEdits(b, a)));
        for (const c of samples) {
          if (json(mergeEdits(ab, c)) !== json(mergeEdits(a, mergeEdits(b, c)))) throw new Error(json([a, b, c]));
        }
      }
    }
  });
});

describe('changeEdits', () => {
  const now = new Date(T2);

  test('stamps what changed and leaves the rest alone, without touching its input', () => {
    const current = deepFreeze(edits({ title: set('T'), author: set('A'), chapters: { 'f@0': set('One') } }));
    expect(changeEdits(current, 'b', { author: null, seriesIndex: { value: null }, chapters: { 'f@9': { value: 'Two' } } }, now)).toEqual(
      edits({ title: set('T'), author: reset(T2), seriesIndex: set(null, T2), chapters: { 'f@0': set('One'), 'f@9': set('Two', T2) } }),
    );
  });

  test('starts a record for a book without edits', () => {
    expect(changeEdits(undefined, 'b', { title: { value: 'T' } }, now)).toEqual(edits({ title: set('T', T2) }));
  });

  test('is stamped later than what it replaces, even with a clock an hour behind', () => {
    const current = edits({ title: set('T', T3), chapters: { 'f@0': set('One', T3) } });
    const next = changeEdits(current, 'b', { title: null, author: { value: 'A' }, chapters: { 'f@0': { value: 'Uno' } } }, now);
    expect(next.title).toEqual(reset('2026-12-01T12:00:00.001Z'));
    expect(next.chapters).toEqual({ 'f@0': set('Uno', '2026-12-01T12:00:00.001Z') });
    expect(next.author).toEqual(set('A', T2));
  });

  test('a blank chapter name is a reset', () => {
    expect(changeEdits(undefined, 'b', { chapters: { 'f@0': { value: '  ' } } }, now).chapters).toEqual({ 'f@0': reset(T2) });
  });

  test('refuses a value other devices would drop', () => {
    expect(() => changeEdits(undefined, 'b', { title: { value: ' ' } }, now)).toThrow(RangeError);
    expect(() => changeEdits(undefined, 'b', { seriesIndex: { value: NaN } }, now)).toThrow(RangeError);
    expect(() => changeEdits(undefined, 'b', { chapters: { __proto__x: { value: 'N' } } }, now)).toThrow(RangeError);
  });

  test('what it writes reads back the same', () => {
    const made = changeEdits(undefined, 'b', {
      title: { value: 'T' }, author: { value: '' }, series: { value: { id: 's', title: 'S' } }, seriesIndex: { value: 2.5 },
      cover: { value: 'b-1.jpg' }, chapters: { 'f@10': { value: 'Ten' }, 'f@9': null },
    }, now);
    expect(JSON.stringify(parseEdits(JSON.stringify(made)))).toBe(JSON.stringify(made));
  });

  test('equal series are equal text, whatever the order of their keys and with extra ones', () => {
    const plain = changeEdits(undefined, 'b', { series: { value: { id: 's', title: 'S' } } }, now);
    const odd = { title: 'S', parentSeriesId: null, id: 's' };
    const made = changeEdits(undefined, 'b', { series: { value: odd } }, now);
    expect(JSON.stringify(made)).toBe(JSON.stringify(plain));
    expect(JSON.stringify(parseEdits(JSON.stringify(made)))).toBe(JSON.stringify(made));
  });

  test('a cover is a bare file name of this book', () => {
    const cover = (value: string): BookEdits => changeEdits(undefined, 'b', { cover: { value } }, now);
    expect(cover('b-12.jpg').cover).toEqual(set('b-12.jpg', T2));
    for (const name of BAD_COVERS) expect(() => cover(name), name).toThrow(RangeError);
  });

  test('a change to the last time that is read is itself read back', () => {
    const last = edits({ title: set('T', new Date(8e15).toISOString()) });
    expect(parseEdits(JSON.stringify(last))).toEqual(last);
    for (const current of [last, undefined]) {
      const next = changeEdits(current, 'b', { title: { value: 'Mine' } }, new Date(8.64e15));
      expect(parseEdits(JSON.stringify(next))).toMatchObject({ title: { value: 'Mine' } });
    }
  });
});

describe('parseEdits', () => {
  const parse = (fields: object): BookEdits | 'newer' | null => parseEdits(JSON.stringify({ schemaVersion: 1, bookId: 'b', ...fields }));

  test('unreadable text is null', () => {
    for (const text of ['', '{', 'null', '[]', '3', '{}', '{"schemaVersion":1}', '{"schemaVersion":"1","bookId":"b"}', '{"schemaVersion":1,"bookId":""}']) {
      expect(parseEdits(text), text).toBeNull();
    }
  });

  test('a later schema is newer, whatever else it holds', () => {
    expect(parseEdits('{"schemaVersion":2}')).toBe('newer');
  });

  test('malformed fields are dropped and good ones kept', () => {
    expect(
      parse({
        title: set(' '),
        author: { at: T1, value: 5 },
        series: set({ id: '', title: 'S' }),
        seriesIndex: set(-1),
        cover: set('progress/b.json'),
        extra: set('x'),
        chapters: { 'f@0': set('One'), 'f@1': set(''), 'f@2': 'Two', 'f@3': { at: T1 }, 'f@4': reset(), nokey: set('N'), 'f@-5': set('N') },
      }),
    ).toEqual(edits({ chapters: { 'f@0': set('One'), 'f@4': reset() } }));
    expect(parse({ title: set('T'), chapters: [] })).toEqual(edits({ title: set('T') }));
    expect(parse({ title: null, author: set(''), series: set(null), seriesIndex: set(null) })).toEqual(
      edits({ author: set(''), series: set(null), seriesIndex: set(null) }),
    );
  });

  test('a time must be a real one that leaves room for a later change', () => {
    for (const at of [undefined, 5, '', 'soon', '2026', 'Tue Dec 01 2026', '2026-13-01T00:00:00Z', '+275760-09-13T00:00:00.000Z']) {
      expect(parse({ title: { at, value: 'T' } }), String(at)).toEqual(edits({}));
    }
    expect(parse({ title: set('T', '2026-12-01T12:00:00+02:00') })).toEqual(edits({ title: set('T', T1) }));

    const far = parse({ title: set('T', '9999-12-31T23:59:59.999Z') }) as BookEdits;
    const next = changeEdits(far, 'b', { title: { value: 'Mine' } }, new Date(T2));
    const back = parseEdits(JSON.stringify(next)) as BookEdits;
    expect(mergeEdits(far, back).title).toMatchObject({ value: 'Mine' });
  });

  test('a time at the end of what a Date can hold is dropped', () => {
    expect(parse({ title: set('T', new Date(8.64e15 - 1).toISOString()) })).toEqual(edits({}));
  });

  test('a cover that is not a bare file name of this book is dropped', () => {
    expect(parse({ cover: set('b-12.jpg') })).toEqual(edits({ cover: set('b-12.jpg') }));
    for (const name of BAD_COVERS) expect(parse({ cover: set(name) }), name).toEqual(edits({}));
  });

  test('keys like __proto__ do no harm', () => {
    const text = `{"schemaVersion":1,"bookId":"b","__proto__":{"title":{"at":"${T1}","value":"P"}},
      "chapters":{"__proto__":{"at":"${T1}","value":"P"},"constructor":{"at":"${T1}","value":"P"},"f@0":{"at":"${T1}","value":"One"}}}`;
    const parsed = parseEdits(text) as BookEdits;
    expect(parsed).toEqual(edits({ chapters: { 'f@0': set('One') } }));
    expect(Object.getPrototypeOf(parsed.chapters)).toBe(Object.prototype);
  });
});

/** Two files: 60 s and 120 s; chapters at 0:00 and 0:30 of the first, 0:00 and 0:40 of the second. */
function entry(firstMs = 60_000): IndexEntry {
  return deepFreeze({
    bookId: 'b',
    partsKey: 'k',
    meta: { title: 'Raw', author: 'Raw Author', narrator: 'N', series: 'Raw Series', durationMs: firstMs + 120_000 },
    parts: [{ fileId: 'f1', durationMs: firstMs }, { fileId: 'f2', durationMs: 120_000 }],
    chapters: [
      { title: 'a', startMs: 0 },
      { title: 'b', startMs: 30_000 },
      { title: 'c', startMs: firstMs },
      { title: 'd', startMs: firstMs + 40_000 },
    ],
  });
}
const names = (e: IndexEntry): string[] => e.chapters.map((c) => c.title);

describe('chapterKey', () => {
  test('is the file and the time within it', () => {
    const keys = [0, 1, 2, 3].map((i) => chapterKey(entry(), i));
    expect(keys).toEqual(['f1@0', 'f1@30000', 'f2@0', 'f2@40000']);
    expect([0, 1, 2, 3].map((i) => chapterKey(entry(75_000.4), i))).toEqual(keys);
  });

  test('chapters past the end of the last file keep separate keys', () => {
    const e = { ...entry(), parts: [{ fileId: 'f1', durationMs: 10_000 }] };
    expect([1, 2].map((i) => chapterKey(e, i))).toEqual(['f1@30000', 'f1@60000']);
  });
});

describe('applyToEntry', () => {
  test('no edits: an equal copy', () => {
    const raw = entry();
    const out = applyToEntry(raw, undefined);
    expect(out).toEqual(raw);
    expect(out).not.toBe(raw);
  });

  test('title and author change, and nothing about the audio does', () => {
    const raw = entry();
    const out = applyToEntry(raw, edits({ title: set('T'), author: set('A'), seriesIndex: set(2.5), chapters: { 'f2@0': set('C') } }));
    expect(out.meta).toEqual({ ...raw.meta, title: 'T', author: 'A', seriesIndex: 2.5 });
    expect(out.parts).toEqual(raw.parts);
    expect(out.chapters.map((c) => c.startMs)).toEqual(raw.chapters.map((c) => c.startMs));
    expect([out.partsKey, out.bookId]).toEqual(['k', 'b']);
    expect(names(out)).toEqual(['a', 'b', 'C', 'd']);
  });

  test('resets show the original', () => {
    expect(applyToEntry(entry(), edits({ title: reset(), author: reset(), series: reset(), chapters: { 'f1@0': reset() } }))).toEqual(entry());
  });

  test('a blank author, None and no number remove the original', () => {
    const { meta } = applyToEntry({ ...entry(), meta: { ...entry().meta, seriesIndex: 3 } }, edits({ author: set(''), series: set(null), seriesIndex: set(null) }));
    expect(meta).not.toHaveProperty('author');
    expect(meta).not.toHaveProperty('series');
    expect(meta).not.toHaveProperty('seriesIndex');
  });

  test('a chapter name follows its file when an earlier file changes length', () => {
    const e = edits({ chapters: { 'f2@40000': set('D') } });
    expect(names(applyToEntry(entry(), e))).toEqual(['a', 'b', 'c', 'D']);
    expect(names(applyToEntry(entry(95_000), e))).toEqual(['a', 'b', 'c', 'D']);
  });

  test('it applies up to 1000 ms off and never to another file', () => {
    const at = (key: string): string[] => names(applyToEntry(entry(), edits({ chapters: { [key]: set('X') } })));
    expect(at('f1@31000')).toEqual(['a', 'X', 'c', 'd']);
    expect(at('f1@29000')).toEqual(['a', 'X', 'c', 'd']);
    expect(at('f1@31001')).toEqual(['a', 'b', 'c', 'd']);
    expect(at('f1@60000')).toEqual(['a', 'b', 'c', 'd']); // where f2 begins
    expect(at('f3@0')).toEqual(['a', 'b', 'c', 'd']);
  });

  test('of two names near one chapter the nearest is used, also when it is a reset', () => {
    const near = (nearest: Stamped<string>): string[] =>
      names(applyToEntry(entry(), edits({ chapters: { 'f1@29500': set('Far', T3), 'f1@30100': nearest } })));
    expect(near(set('Near'))[1]).toBe('Near');
    expect(near(reset())[1]).toBe('b');
  });

  test('at the same distance the newer name is used', () => {
    const e = edits({ chapters: { 'f1@29900': set('Old', T1), 'f1@30100': set('New', T2) } });
    expect(names(applyToEntry(entry(), e))[1]).toBe('New');
  });

  test('a name does not spill over to a second chapter within a second', () => {
    const raw = { ...entry(), chapters: [{ title: 'a', startMs: 0 }, { title: 'b', startMs: 500 }] };
    expect(names(applyToEntry(raw, edits({ chapters: { 'f1@0': set('A') } })))).toEqual(['A', 'b']);
  });

  test('a single chapter named like the book follows the title, unless renamed', () => {
    const raw = { ...entry(), chapters: [{ title: 'Raw', startMs: 0 }] };
    expect(names(applyToEntry(raw, edits({ title: set('T') })))).toEqual(['T']);
    expect(names(applyToEntry(raw, edits({ title: set('T'), chapters: { 'f1@0': set('Mine') } })))).toEqual(['Mine']);
    // Or after the file, when the metadata has another title.
    const byFile = { ...raw, meta: { ...raw.meta, title: 'From the tags' } };
    expect(names(applyToEntry(byFile, edits({ title: set('T') }), raw.chapters[0].title))).toEqual(['T']);
    expect(names(applyToEntry(raw, edits({ title: set('T'), chapters: { 'f1@0': reset() } })))).toEqual(['T']);
    const other = { ...entry(), chapters: [{ title: 'Intro', startMs: 0 }] };
    expect(names(applyToEntry(other, edits({ title: set('T') })))).toEqual(['Intro']);
  });
});

/** Every link in the library agrees with every other, and each item is shown once. */
function expectConsistent(lib: Library): void {
  const shown: string[] = lib.top.map((t) => `${t.type}:${t.id}`);
  for (const [id, s] of Object.entries(lib.series)) {
    expect(s.id).toBe(id);
    expect(s.bookIds.length + s.childSeriesIds.length).toBeGreaterThan(0);
    for (const b of s.bookIds) expect(lib.books[b]!.seriesId).toBe(id);
    for (const c of s.childSeriesIds) expect(lib.series[c]!.parentSeriesId).toBe(id);
    shown.push(...s.bookIds.map((b) => `book:${b}`), ...s.childSeriesIds.map((c) => `series:${c}`));
  }
  for (const t of lib.top) {
    expect(t.type === 'book' ? lib.books[t.id]!.seriesId : lib.series[t.id]!.parentSeriesId).toBeNull();
  }
  const all = [...Object.keys(lib.books).map((b) => `book:${b}`), ...Object.keys(lib.series).map((s) => `series:${s}`)];
  expect(shown.sort()).toEqual(all.sort());
}

const topIds = (lib: Library): string[] => lib.top.map((t) => t.id);

describe('applyToLibrary', () => {
  function apply(byBook: Record<string, Partial<BookEdits>>): Library {
    const raw = deepFreeze(nestedLibrary());
    const all = Object.fromEntries(Object.entries(byBook).map(([id, f]) => [id, edits(f, id)]));
    const lib = applyToLibrary(raw, deepFreeze(all));
    expectConsistent(lib);
    return lib;
  }
  const to = (id: string, title = 'Stored', at = T1): Partial<BookEdits> => ({ series: set<SeriesRef | null>({ id, title }, at) });

  test('without edits a scanned library stays the same', () => {
    const raw = buildLibrary(ownerLibrary, { schemaVersion: 1, split: [], merge: [] });
    const out = applyToLibrary(raw, {});
    expect(out).toEqual(raw);
    expect(out).not.toBe(raw);
  });

  test('title and number change, and the series re-sorts', () => {
    const lib = apply({ kindling: { seriesIndex: set(2.5) }, ash9: { title: set('Zed') }, ash: { seriesIndex: set(0) } });
    expect(lib.books.ash9!.title).toBe('Zed');
    expect(lib.books.kindling!.seriesIndex).toBe(2.5);
    expect(lib.series.ember!.bookIds).toEqual(['ash', 'flame', 'kindling', 'ash10', 'ash9']);
    expect(apply({ kindling: { seriesIndex: set(null) } }).series.ember!.bookIds.at(-1)).toBe('kindling');
  });

  test('the top level re-sorts', () => {
    expect(topIds(apply({}))).toEqual(['north', 'ember', 'lantern']);
    expect(topIds(apply({ lantern: { title: set('A Lantern') } }))).toEqual(['lantern', 'north', 'ember']);
    expect(topIds(apply({ lantern: { seriesIndex: set(1) } }))).toEqual(['lantern', 'north', 'ember']);
  });

  test('top to series, and into a nested one', () => {
    const lib = apply({ lantern: to('winter') });
    expect(lib.series.winter!.bookIds).toEqual(['frost', 'thaw', 'lantern']);
    expect(topIds(lib)).toEqual(['north', 'ember']);
    expect(lib.series.winter!.title).toBe('Winter Cycle');
  });

  test('series to another series, and to None', () => {
    expect(apply({ kindling: to('winter') }).series.ember!.bookIds).not.toContain('kindling');
    const lib = apply({ ash: { series: set(null) } });
    expect(lib.books.ash!.seriesId).toBeNull();
    expect(topIds(lib)).toContain('ash');
  });

  test('its own series, None for a loose book, and a reset change nothing', () => {
    expect(apply({ frost: to('winter'), lantern: { series: set(null) }, ash: { series: reset(), title: reset(), seriesIndex: reset() } })).toEqual(apply({}));
  });

  test('an unknown series is made at the top level and shared', () => {
    const lib = apply({ lantern: to('new', 'Roads'), ash: to('new', 'Roads') });
    expect(lib.series.new).toEqual({ id: 'new', title: 'Roads', parentSeriesId: null, bookIds: ['ash', 'lantern'], childSeriesIds: [] });
    expect(topIds(lib)).toEqual(['new', 'north', 'ember']);
  });

  test('when its stored titles differ, the newest is used', () => {
    expect(apply({ lantern: to('new', 'Newer', T2), ash: to('new', 'Older', T1) }).series.new!.title).toBe('Newer');
    expect(apply({ lantern: to('new', 'Older', T1), ash: to('new', 'Newer', T2) }).series.new!.title).toBe('Newer');
  });

  test('an emptied series goes, with a parent left with nothing', () => {
    const lib = apply({ frost: to('ember'), thaw: { series: set(null) } });
    expect(Object.keys(lib.series)).toEqual(['ember']);
    expect(topIds(lib)).not.toContain('north');
  });

  test('a series that still has a child with books stays', () => {
    expect(apply({ frost: to('ember') }).series.north!.childSeriesIds).toEqual(['winter']);
  });

  test('a book can move into a series whose own books all leave', () => {
    const lib = apply({ frost: { series: set(null) }, thaw: { series: set(null) }, lantern: to('winter') });
    expect(lib.series.winter!.bookIds).toEqual(['lantern']);
  });

  test('edits of a missing book are ignored', () => {
    expect(apply({ gone: { title: set('G'), ...to('ghost') } })).toEqual(apply({}));
  });

  test('ids like __proto__ and constructor are ordinary series ids', () => {
    const lib = apply({ lantern: to('__proto__', 'Odd'), ash: to('constructor', 'Odder') });
    expect(Object.keys(lib.series)).toEqual(expect.arrayContaining(['__proto__', 'constructor']));
    expect(Object.getPrototypeOf(lib.series)).toBe(Object.prototype);
  });

  test('search finds the edited values and not the ones they replace', () => {
    const index = nestedIndex();
    index.frost!.meta.series = 'Winter Cycle';
    const e = edits({ title: set('Rime'), author: set('Someone'), ...to('ember', 'The Ember Trilogy') }, 'frost');
    const state = {
      library: applyToLibrary(nestedLibrary(), { frost: e }),
      index: { ...index, frost: applyToEntry(index.frost!, e) },
      progress: {},
      downloaded: new Set<string>(),
    };
    const finds = (q: string): boolean => filterBooks(state, 'all', q).some((b) => b.id === 'frost');
    expect(['rime', 'someone', 'ember trilogy'].map(finds)).toEqual([true, true, true]);
    expect(['frost', 'ingrid', 'winter', 'north'].map(finds)).toEqual([false, false, false, false]);
  });
});

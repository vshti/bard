import { expect, test } from 'vitest';
import { changeHidden, hiddenIds, mergeHidden, NONE_HIDDEN, parseHidden, withoutHidden } from '../../../src/core/library/hidden';
import type { Book, Library, Series } from '../../../src/core/types';

const at = (s: number): Date => new Date(Date.UTC(2026, 0, 1, 0, 0, s));
const book = (id: string, seriesId: string | null = null): Book => ({ id, kind: 'file', title: id, seriesId, seriesIndex: null, parts: [], sidecars: {} }) as unknown as Book;
const series = (id: string, parentSeriesId: string | null, bookIds: string[], childSeriesIds: string[] = []): Series => ({ id, title: id, parentSeriesId, bookIds, childSeriesIds });
const LIB: Library = {
  rootId: 'r',
  books: Object.fromEntries([book('a'), book('b', 'in'), book('c', 'in'), book('d', 'other')].map((b) => [b.id, b])),
  series: { out: series('out', null, [], ['in']), in: series('in', 'out', ['b', 'c']), other: series('other', null, ['d']) },
  top: [{ type: 'book', id: 'a' }, { type: 'series', id: 'out' }, { type: 'series', id: 'other' }],
};

test('a hidden book is nowhere in the library, and the rest is as it was', () => {
  const seen = withoutHidden(LIB, new Set(['a', 'b']));
  expect(Object.keys(seen.books)).toEqual(['c', 'd']);
  expect(seen.series.in!.bookIds).toEqual(['c']);
  expect(seen.top).toEqual([{ type: 'series', id: 'out' }, { type: 'series', id: 'other' }]);
  expect(LIB.series.in!.bookIds).toEqual(['b', 'c']);
});

test('a series goes with its last book, and the series around it too', () => {
  const seen = withoutHidden(LIB, new Set(['b', 'c']));
  expect(Object.keys(seen.series)).toEqual(['other']);
  expect(seen.top).toEqual([{ type: 'book', id: 'a' }, { type: 'series', id: 'other' }]);
});

test('with nothing of it hidden it is the same object', () => {
  expect(withoutHidden(LIB, new Set())).toBe(LIB);
  expect(withoutHidden(LIB, new Set(['gone']))).toBe(LIB);
});

test('the later change of two devices counts, book by book', () => {
  const a = changeHidden(NONE_HIDDEN, ['x', 'y'], true, at(1));
  const b = changeHidden(a, ['x'], false, at(2));
  const c = changeHidden(a, ['z'], true, at(3));
  expect(mergeHidden(b, c)).toEqual(mergeHidden(c, b));
  expect([...hiddenIds(mergeHidden(b, c))]).toEqual(['y', 'z']);
});

test('a slow clock does not lose the change', () => {
  const a = changeHidden(NONE_HIDDEN, ['x'], true, at(50));
  const b = changeHidden(a, ['x'], false, at(1));
  expect([...hiddenIds(mergeHidden(a, b))]).toEqual([]);
});

test('reads what it wrote, drops what is malformed, and leaves a newer one alone', () => {
  const a = changeHidden(NONE_HIDDEN, ['x', '__proto__'], true, at(1));
  expect([...hiddenIds(parseHidden(JSON.stringify(a)) as typeof a)].sort()).toEqual(['__proto__', 'x']);
  expect(parseHidden('{"schemaVersion":1,"books":{"a":{"at":"no","hidden":true},"b":null,"c":{"at":"2026-01-01T00:00:00Z","hidden":1}}}')).toEqual(NONE_HIDDEN);
  expect(parseHidden('{"schemaVersion":2}')).toBe('newer');
  expect(parseHidden('nonsense')).toBeNull();
});

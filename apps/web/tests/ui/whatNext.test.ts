import { expect, test } from 'vitest';
import { STOPPED, WANT } from '../../src/core/hardcover/types';
import { ANYTHING, candidates, choices, picks, reasonOf, type WhatNextState } from '../../src/ui/whatNext';
import type { Book } from '../../src/ui/stores/app';
import { nestedLibrary, rec } from './nestedFixture';

const HOUR = 3_600_000;
const library = nestedLibrary();
library.books.compass = { ...library.books.lantern!, id: 'compass', title: 'Compass', epub: {} } as unknown as Book;
const long = (hours: number) => ({ chapters: [], parts: [{ durationMs: hours * HOUR }] });
const index = {
  frost: long(5), thaw: long(5), kindling: long(12), flame: long(12), lantern: long(30),
  compass: { chapters: [], parts: [], ebook: { textMs: 360_000 * 60, narrated: false } },
} as unknown as WhatNextState['index'];
const tags = { frost: { moods: ['Dark', 'tense'] }, kindling: { moods: ['hopeful', 'dark'] }, lantern: { moods: ['funny'] } } as WhatNextState['tags'];
const state = (more: Partial<WhatNextState> = {}): WhatNextState => ({
  library, whole: library, index, progress: {}, tags, listed: new Set(), isKnown: () => false, secsFor: (book, units) => (book.epub ? units / 20 : units), ...more,
});
const ids = (list: Array<{ book: Book }>) => list.map((c) => c.book.id).sort();
const of = (more?: Partial<WhatNextState>) => candidates(state(more));

test('of a series only the next book, and nothing that is begun, over or given up', () => {
  expect(ids(of())).toEqual(['ash', 'ash10', 'ash9', 'compass', 'frost', 'kindling', 'lantern']);
  expect(ids(of({ progress: { frost: rec('frost', 1, true), kindling: rec('kindling', 5), lantern: rec('lantern', 5) } }))).toEqual(['ash', 'ash10', 'ash9', 'compass', 'thaw']);
  // It is read again, or was hidden after it was finished.
  expect(ids(of({ isKnown: (id) => id === 'frost' }))).toContain('thaw');
  const { frost: _, ...shown } = library.books;
  expect(ids(of({ library: { ...library, books: shown }, progress: { frost: rec('frost', 1, true) } }))).toContain('thaw');
  expect(ids(of({ library: { ...library, books: shown } }))).not.toContain('thaw');
  expect(ids(of({ tags: { lantern: { shelf: STOPPED } } }))).not.toContain('lantern');
});

test('by the time it takes, the mood, and whether it is heard or read', () => {
  const all = of();
  const pick = (want: object) => ids(picks(all, { ...ANYTHING, ...want }, 'today'));
  expect(pick({ span: 'short' })).toEqual(['compass', 'frost']); // 360,000 characters at 20 a second: 5 hours
  expect(pick({ span: 'longest' })).toEqual(['lantern']);
  expect(pick({ way: 'read' })).toEqual(['compass']);
  expect(pick({ moods: ['dark'] })).toEqual(['frost', 'kindling']);
  expect(pick({ moods: ['dark'], span: 'middle' })).toEqual(['kindling']);
  expect(picks(all, { ...ANYTHING, moods: ['dark', 'hopeful'] }, 'today')[0]!.book.id).toBe('kindling');
});

test('only what leads to a book can be chosen, and what is chosen stays', () => {
  const all = of();
  expect(choices(all, ANYTHING)).toEqual({ ways: ['listen', 'read'], spans: ['short', 'middle', 'longest'], moods: ['Dark', 'funny', 'hopeful', 'tense'] });
  expect(choices(all, { ...ANYTHING, span: 'middle' })).toMatchObject({ ways: [], moods: ['dark', 'hopeful'] });
  expect(choices(all, { ...ANYTHING, span: 'longest', moods: ['dark', 'tense'] }).moods).toEqual(['dark', 'tense', 'funny']);
});

test('the order is the same all day; the own list comes first, and the reason is said', () => {
  const all = of({ listed: new Set(['ash9']), tags: { ...tags, lantern: { moods: ['funny'], shelf: WANT } }, progress: { frost: rec('frost', 1, true) } });
  const order = (day: string) => picks(all, ANYTHING, day).map((c) => c.book.id);
  expect(order('a')).toEqual(order('a'));
  expect(new Set(['a', 'b', 'c', 'd', 'e'].map((d) => order(d).join())).size).toBeGreaterThan(1);
  const said = Object.fromEntries(all.map((c) => [c.book.id, reasonOf(c, { ...ANYTHING, moods: ['dark'] })]));
  expect(said).toMatchObject({ ash9: 'On your Up next list', lantern: 'You want to read it · Funny', thaw: 'Next in Winter Cycle, book 2', kindling: 'Dark', ash: '' });
});

test('an audiobook and its ebook are one place in a series', () => {
  const both = structuredClone(library);
  both.books.frostText = { ...both.books.frost!, id: 'frostText', epub: {} } as unknown as Book;
  both.series.winter!.bookIds.push('frostText');
  const all = of({ library: both, whole: both });
  expect(ids(all)).toEqual(expect.arrayContaining(['frost', 'frostText']));
  expect(picks(all, ANYTHING, 'x').filter((c) => c.book.seriesId === 'winter')).toHaveLength(1);
});

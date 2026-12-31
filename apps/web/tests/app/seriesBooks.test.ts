import { get, writable } from 'svelte/store';
import { beforeEach, expect, test } from 'vitest';
import { createSeriesBooks } from '../../src/app/seriesBooks';
import { likelySeries, type Membership } from '../../src/core/hardcover/series';
import type { Link } from '../../src/core/hardcover/records';
import { createAsk } from '../../src/core/hardcover/client';
import type { Library } from '../../src/core/types';
import { FakeHardcover } from '../../src/dev/fakeHardcover';
import { Kv } from '../fakes/kv';

let site: FakeHardcover;
let local: Kv;
let now: number;
const link = (id: number): Link => ({ schemaVersion: 1, bookId: 'a', fields: { match: { at: '2026-01-01T00:00:00.000Z', value: { id, title: 'x', edition: null } } } });
const links = writable<Record<string, Link>>({});
const library = writable<Library>({ rootId: 'r', books: {}, top: [], series: { s: { id: 's', title: 'Ember', parentSeriesId: null, bookIds: ['a', 'b'], childSeriesIds: [] }, t: { id: 't', title: 'T', parentSeriesId: null, bookIds: ['c'], childSeriesIds: [] } } });
const make = () => createSeriesBooks({ ask: createAsk({ fetchFn: site.fetch, access: { token: async () => site.access, refused: async () => false } }), links, library, local, now: () => new Date(now) });

beforeEach(() => {
  site = new FakeHardcover();
  site.grant();
  local = new Kv();
  now = Date.UTC(2026, 11, 31);
  links.set({ a: link(103) });
});

test('a series is found by a matched book, kept on the device, and asked about again after a week or for another match', async () => {
  const one = make();
  await one.learn();
  expect(site.asked).toEqual(['BardSeriesOf', 'BardSeries']);
  const { there } = get(one.known).s!;
  expect(there).toMatchObject({ id: 900, name: 'The Ember Trilogy' });
  expect(there!.books.find((b) => b.id === 1032)).toMatchObject({ isBox: true, at: 1, to: 3 });
  expect(there!.books.at(-1)).toEqual({ id: 108, title: 'Untitled Ember book', at: 6, slug: 'untitled-ember-book' });
  expect(get(one.known).t).toBeUndefined();

  const two = make();
  await two.learn(['s']);
  expect(site.asked).toHaveLength(2);
  expect(get(two.known).s?.there?.id).toBe(900);
  now += 8 * 86_400_000;
  await two.learn(['s']);
  expect(site.asked).toHaveLength(4);
  links.set({ a: link(103), b: link(555) });
  await two.learn(['s']);
  expect(site.asked).toHaveLength(6);
});

test('one that Hardcover does not have is not asked for each time, and an error keeps what is known', async () => {
  const books = make();
  await books.learn(['s']);
  site.answers.set('BardSeriesOf', () => new Response('{}', { status: 500 }));
  await expect(books.learn(['s'], true)).rejects.toMatchObject({ why: 'offline' });
  expect(get(books.known).s?.there?.id).toBe(900);
  site.answers.clear();
  links.set({ c: link(777) });
  await books.learn(['t']);
  await books.learn(['t']);
  expect(get(books.known).t?.there).toBeNull();
  expect(site.asked.filter((a) => a === 'BardSeriesOf')).toHaveLength(3);
});

test('of several series, the one of that name, else the one shown with most books, else the smaller', () => {
  const m = (bookId: number, id: number, name: string, featured: boolean, size: number): Membership => ({ bookId, featured, size, series: { id, name } });
  const all = [1, 2].flatMap((b) => [m(b, 10, 'Cosmere', false, 40), m(b, 11, 'Mistborn', true, 8), m(b, 12, 'Mistborn Era One', false, 3)]);
  expect(likelySeries('The Mistborn Saga', [1, 2], all)?.id).toBe(11);
  expect(likelySeries('Cosmere', [1, 2], all)?.id).toBe(10);
  expect(likelySeries('Sanderson', [1, 2], all)?.id).toBe(11);
  expect(likelySeries('Sanderson', [1, 2], all.map((x) => ({ ...x, featured: false })))?.id).toBe(12);
  expect(likelySeries('Sanderson', [9], all)).toBeNull();
  // One stray book doesn't decide it.
  expect(likelySeries('Stray', [1, 2, 3, 4], [...[1, 2, 3, 4].map((b) => m(b, 11, 'Mistborn', true, 8)), m(4, 13, 'Stray', true, 2)])?.id).toBe(11);
});

/** Plan 5, part 2: what Hardcover says of a book, as Bard shows it. */
import { expect, test } from 'vitest';
import { detailsOf, plainText, readDetails } from '../../../src/core/hardcover/details';
import type { Ask } from '../../../src/core/hardcover/client';

const answering = (data: unknown): Ask => (async () => data) as Ask;
const tag = (name: string, count: number, spoilerRatio = 0) => ({ tag: name, tagSlug: name, count, spoilerRatio });

test('takes the most named genres and moods, and gives nothing of the story away', async () => {
  const d = await detailsOf(
    answering({
      books_by_pk: {
        title: 'The Lantern Road',
        cached_contributors: [{ author: { name: 'Ada' }, contribution: null }, { author: { name: 'Bo' }, contribution: 'Author' }, { author: { name: 'Tom' }, contribution: 'Translator' }],
        description: '<p>A lamp &amp; a road.</p><p>It&#39;s dark.</p>',
        release_year: 2021,
        rating: 4.25,
        ratings_count: 12,
        cached_tags: { Genre: [tag('Fantasy', 3), tag('Adventure', 9), tag('Ghosts', 20, 0.9)], Mood: [tag('dark', 1)], Tag: [] },
        cached_featured_series: { position: 2, series: { name: 'The Lantern Cycle' } },
      },
      editions: [{ cached_contributors: [{ author: { name: 'Ada' }, contribution: null }, { author: { name: 'Nia' }, contribution: 'Narrator' }] }],
    }),
    101,
    1012,
    '2026-12-30',
  );
  expect(d).toEqual({ bookId: 101, editionId: 1012, description: "A lamp & a road.\n\nIt's dark.", genres: ['Adventure', 'Fantasy'], moods: ['dark'], title: 'The Lantern Road', author: 'Ada, Bo', inSeries: { name: 'The Lantern Cycle', number: 2 }, series: 'The Lantern Cycle, book 2', rating: 4.25, ratings: 12, year: 2021, narrators: ['Nia'], askedOn: '2026-12-30' });
  expect(readDetails(JSON.parse(JSON.stringify(d)))).toEqual(d);
});

test('says nothing where nothing is known, or it makes no sense', async () => {
  expect(await detailsOf(answering({ books_by_pk: { description: null, rating: 99, cached_tags: [], cached_featured_series: {} }, editions: [] }), 1, null, '2026-12-30')).toEqual({ bookId: 1, editionId: null, askedOn: '2026-12-30' });
  await expect(detailsOf(answering({ books_by_pk: null }), 1, null, '2026-12-30')).rejects.toMatchObject({ why: 'refused' });
  expect(readDetails({ genres: 'x' })).toBeNull();
});

test('a description is text, whatever is in it', () => {
  expect(plainText('a<br>b\n\n\nc  <b>d</b>')).toBe('a\n\nb\n\nc d');
  expect(plainText('1 < 2 and 3 > 2')).toBe('1 < 2 and 3 > 2');
  expect(plainText(5)).toBe('');
});

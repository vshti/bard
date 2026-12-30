/** Details in Edit book, and what the sheet takes from Hardcover. */
import { expect, test } from 'vitest';
import type { Details } from '../../src/app/hardcover';
import type { BookForEdit } from '../../src/app/services';
import { acceptChoices, choicesOf, followSaid, formOf, NEW_SERIES, readForm, saidText, type EditForm, type SaidText } from '../../src/ui/editForm';

const nothing = { file: null, own: null };
const BOOK: BookForEdit = {
  ebook: false,
  title: { original: 'lantern_64k', current: 'lantern_64k' },
  author: { original: 'Ada Demo', current: 'Ada Demo' },
  series: { original: null, current: null },
  seriesIndex: { original: 7, current: 7 },
  details: { description: { file: 'From the file', own: 'From the file' }, narrator: nothing, genres: nothing, moods: nothing, year: nothing },
  coverEdited: false,
  seriesOptions: [{ id: 'lan', label: 'Fantasy › The Lantern Cycle', title: 'The Lantern Cycle', topLevel: false }],
  chapters: [],
  onlyChapter: null,
};
const THERE: Details = {
  bookId: 101, editionId: 1, askedOn: '2026-12-30',
  title: 'The Lantern Road', author: 'Ada Demo', inSeries: { name: 'The lantern cycle', number: 1 }, series: 'The lantern cycle, book 1',
  description: 'A lamp.\n\nA road.', genres: ['Fantasy', 'Adventure'], moods: ['hopeful'], year: 2021, narrators: ['Nia Voice'],
};
const NONE = saidText(null);
const change = (form: EditForm, said: SaidText, book = BOOK) => readForm(form, [], book, [], 'new-id', said);

test('offers what differs, and says what the sheet has now', () => {
  const choices = choicesOf(formOf(BOOK, 'current', NONE), BOOK, THERE);
  expect(choices.map((c) => [c.field, c.here])).toEqual([
    ['title', 'lantern_64k'], ['narrator', ''], ['series', ''], ['year', ''], ['description', 'From the file'], ['genres', ''], ['moods', ''],
  ]);
});

test('what is ticked is taken; what is not stays as it was, also when that is nothing', () => {
  const said = saidText(THERE);
  const form = acceptChoices(formOf(BOOK, 'current', NONE), ['title', 'series', 'genres'], BOOK, THERE);
  expect(form).toMatchObject({ title: 'The Lantern Road', series: 'lan', number: '1', genres: 'Fantasy, Adventure', moods: '', description: 'From the file' });
  expect(change(form, said).change).toEqual({
    title: { value: 'The Lantern Road' },
    series: { value: { id: 'lan', title: 'The Lantern Cycle' } },
    seriesIndex: { value: 1 },
    // Genres go by Hardcover from here on; the others were not wanted.
    narrator: { value: '' }, moods: { value: [] }, year: { value: null },
  });
});

test('a series that Bard has not is a new one, and an old number does not stay with it', () => {
  const form = acceptChoices(formOf(BOOK, 'current', NONE), ['series'], BOOK, { ...THERE, inSeries: { name: 'Roads' }, series: 'Roads' });
  expect(form).toMatchObject({ series: NEW_SERIES, newSeries: 'Roads', number: '' });
});

test('going back takes nothing, and changes nothing', () => {
  const said = saidText(THERE);
  const form = followSaid(formOf(BOOK, 'current', NONE), BOOK, NONE, said);
  expect(form).toMatchObject({ genres: 'Fantasy, Adventure', year: '2021', description: 'From the file' });
  expect(change(form, said)).toMatchObject({ change: {}, errors: {} });
});

test('typed details are stored as they are meant, and Reset gives the original again', () => {
  const said = saidText(THERE);
  const form = { ...formOf(BOOK, 'current', said), genres: ' Fantasy,, Mystery , Fantasy', year: '19x', narrator: ' Bo ' };
  expect(change(form, said)).toMatchObject({ change: { genres: { value: ['Fantasy', 'Mystery'] }, narrator: { value: 'Bo' } }, errors: { year: expect.any(String) }, original: { genres: false, moods: true } });
  const edited: BookForEdit = { ...BOOK, details: { ...BOOK.details, description: { file: 'From the file', own: 'Mine' } } };
  const back = { ...formOf(edited, 'current', said), description: formOf(edited, 'original', said).description };
  expect(change(back, said, edited).change).toEqual({ description: null });
});

test('an ebook without a voice is offered no narrator', () => {
  expect(choicesOf(formOf(BOOK, 'current', NONE), { ...BOOK, ebook: true }, THERE).map((c) => c.field)).not.toContain('narrator');
});

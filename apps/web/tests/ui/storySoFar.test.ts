import { expect, test } from 'vitest';
import type { Book } from '../../src/core/types';
import { leftOut, storyBefore, type StoryState } from '../../src/ui/storySoFar';
import { nestedLibrary, rec } from './nestedFixture';

const base = nestedLibrary();
const audio = (id: string, seriesIndex: number | null, title = `Book ${seriesIndex} - ${id}`): Book => ({ ...base.books.frost!, id, title, seriesId: 's', seriesIndex });
const ebook = (b: Book, over: Partial<Book> = {}): Book => ({ ...b, ...over, parts: [], epub: { fileId: b.id, size: 1 } }) as unknown as Book;

function state(books: Book[], over: Partial<StoryState> = {}): StoryState {
  const library = { ...base, books: Object.fromEntries(books.map((b) => [b.id, b])), series: { s: { ...Object.values(base.series)[0]!, id: 's', title: 'S', bookIds: books.filter((b) => b.seriesId === 's').map((b) => b.id), series: [] } } } as unknown as StoryState['library'];
  const index = Object.fromEntries(books.map((b) => [b.id, { meta: { author: 'Ann Lee' }, chapters: [], parts: [] }])) as unknown as StoryState['index'];
  return { library, index, progress: {}, isKnown: () => false, ...over };
}
const [one, two, three] = [ebook(audio('one', 1)), ebook(audio('two', 2)), ebook(audio('three', 3))];
const done = (...ids: string[]) => Object.fromEntries(ids.map((id) => [id, rec(id, 1, true)]));

test('the earlier books that are read, the latest first', () => {
  const books = storyBefore(state([one, two, three], { progress: done('one', 'two') }), three);
  expect(books.map((b) => [b.index, b.textId, b.isDone])).toEqual([[2, 'two', true], [1, 'one', true]]);
  expect(leftOut(books)).toEqual([]);
  expect(storyBefore(state([one, two, three], { progress: done('one', 'two', 'three') }), one)).toEqual([]);
});

test('one that isn’t read is never told, nor is anything when none is', () => {
  const books = storyBefore(state([one, two, three], { progress: done('one') }), three);
  expect(books.map((b) => b.isDone)).toEqual([false, true]);
  expect(leftOut(books)).toEqual(['Book 2 - two isn’t marked as finished, so Bard doesn’t tell what happens there.']);
  expect(storyBefore(state([one, two, three]), three)).toEqual([]);
  // It is being read once more, and was finished before.
  expect(storyBefore(state([one, two, three], { isKnown: (id) => id === 'two' }), three)[0]).toMatchObject({ textId: 'two', isDone: true });
});

test('an audiobook is told from its ebook, which may lie in another folder', () => {
  const [a, b] = [audio('a', 1, 'Book 1 - Kindling'), audio('b', 2, 'Book 2 - Flame')];
  const elsewhere = ebook(audio('e', null, 'Kindling'), { seriesId: null });
  const progress = done('a');
  expect(storyBefore(state([a, b], { progress }), b)).toEqual([]);
  expect(storyBefore(state([a, b, elsewhere], { progress }), b)).toMatchObject([{ title: 'Book 1 - Kindling', textId: 'e', isDone: true }]);
  // Of another writer, it is another book.
  const s = state([a, b, elsewhere], { progress });
  s.index.e = { ...s.index.e!, meta: { author: 'Bo Ray' } } as never;
  expect(storyBefore(s, b)).toEqual([]);
  // A protected one has no text for Bard.
  const locked = state([a, b, elsewhere], { progress });
  locked.index.e = { ...locked.index.e!, ebook: { locked: 'protected' } } as never;
  expect(storyBefore(locked, b)).toEqual([]);
});

test('what has no text is named', () => {
  const books = storyBefore(state([one, audio('two', 2), three], { progress: done('one', 'two') }), three);
  expect(leftOut(books)).toEqual(['Bard has no text of Book 2 - two: it needs the ebook in your library, or the audiobook written down by Bard’s app on a PC or a phone.']);
});

test('an audiobook that is written down is told from what was heard, but an ebook goes first', () => {
  const [a, b] = [audio('a', 1), audio('b', 2)];
  const over = { progress: done('a', 'one'), hasText: (id: string) => id === 'a' };
  expect(storyBefore(state([a, b], over), b)).toMatchObject([{ textId: 'a', isDone: true }]);
  expect(storyBefore(state([a, one, b], over), b)).toMatchObject([{ textId: 'one', isDone: true }]);
});

import { expect, test } from 'vitest';
import { commonTitle, sortIncoming, type Incoming } from '../../../src/core/library/adding';

const file = (path: string, size = 10): Incoming => {
  const folders = path.split('/');
  return { name: folders.pop()!, folders, size, piece: async () => new Blob() };
};
const plan = (paths: string[], opts?: { apart: boolean }) => {
  const { books, skipped, isGuess } = sortIncoming(paths.map((p) => file(p)), opts);
  return { books: books.map((b) => [b.title, b.folder, b.files.map(({ file, folders }) => [...folders, file.name].join('/'))]), skipped, isGuess };
};

test('whole books stand alone, and what is no book stays out', () => {
  expect(plan(['Dune.m4b', 'Emma.epub', 'notes.docx'])).toEqual({
    books: [['Dune', false, ['Dune.m4b']], ['Emma', false, ['Emma.epub']]],
    skipped: 1,
    isGuess: false,
  });
});

test('loose parts are one book in their order, unless the listener says that each is one', () => {
  const parts = ['Dune - 10.mp3', 'Dune - 2.mp3'];
  expect(plan(parts)).toEqual({ books: [['Dune', true, ['Dune - 2.mp3', 'Dune - 10.mp3']]], skipped: 0, isGuess: true });
  expect(plan(parts, { apart: true }).books).toEqual([['Dune - 2', false, ['Dune - 2.mp3']], ['Dune - 10', false, ['Dune - 10.mp3']]]);
});

test('a cover goes with the only book, and with none when there are more', () => {
  expect(plan(['Dune.m4b', 'cover.jpg']).books).toEqual([['Dune', true, ['Dune.m4b', 'cover.jpg']]]);
  expect(plan(['Dune.m4b', 'Emma.epub', 'cover.jpg'])).toMatchObject({ books: [['Dune', false, ['Dune.m4b']], ['Emma', false, ['Emma.epub']]], skipped: 1 });
});

test('a folder keeps its shape, and one without a book stays out', () => {
  expect(plan(['Dune/cd 1/1.mp3', 'Dune/cover.jpg', 'Pictures/cat.jpg'])).toEqual({
    books: [['Dune', true, ['cd 1/1.mp3', 'cover.jpg']]],
    skipped: 1,
    isGuess: false,
  });
});

test('empty files are no use', () => {
  expect(sortIncoming([file('Dune.m4b', 0)])).toEqual({ books: [], skipped: 1, isGuess: false });
});

test.each([
  [['Dune Part 1.mp3', 'Dune Part 2.mp3'], 'Dune'],
  [['01 - Intro.mp3', '02 - End.mp3'], 'New audiobook'],
  [['Dune (01).mp3', 'Dune (02).mp3'], 'Dune'],
  [['Catch-22 - 01.mp3', 'Catch-22 - 02.mp3'], 'Catch-22'],
])('%j is called %s', (names, title) => {
  expect(commonTitle(names)).toBe(title);
});

/** Plan 6.4: which pictures and PDFs belong to which audiobook. */
import { expect, it } from 'vitest';
import { buildLibrary } from '../../../src/core/library/classify';
import type { DriveNode } from '../../../src/core/types';

let n = 0;
const node = (name: string, children?: DriveNode[]): DriveNode =>
  ({ id: `n${n++}`, name, mimeType: '', isFolder: !!children, size: '10', modifiedTime: 't', parentId: null, ...(children && { children }) });
const of = (...children: DriveNode[]): Record<string, string[]> => {
  const { books } = buildLibrary(node('Books', children), { split: [], merge: [] } as never);
  return Object.fromEntries(Object.values(books).map((b) => [b.title, (b.extras ?? []).map((e) => `${e.kind} ${e.name}`)]));
};

it('all in the folder of a book, and in one beside its sound, but no covers', () => {
  expect(of(
    node('Dune', [
      node('Dune.m4b'), node('cover.jpg'), node('Cover (2).png'), node('Dune.jpg'), node('Dune.pdf'), node('Map 10.png'), node('Map 2.jpeg'), node('notes.txt'),
      node('Extras', [node('Family tree.PDF')]),
    ]),
  )).toEqual({ Dune: ['pdf Dune', 'pdf Family tree', 'picture Map 2', 'picture Map 10'] });
});

it('several books in one folder: by name, or else for all of them', () => {
  expect(of(node('Trilogy', [node('Ash.m4b'), node('Ember.m4b'), node('Ash - map.jpg'), node('Ash.jpg'), node('The world.png')]))).toEqual({
    Ash: ['picture Ash - map', 'picture The world'],
    Ember: ['picture The world'],
  });
});

it('a book without any has none, nor has an ebook', () => {
  const { books } = buildLibrary(node('Books', [node('Plain', [node('Plain.mp3')]), node('Read', [node('Read.epub'), node('Map.png')])]), { split: [], merge: [] } as never);
  expect(Object.values(books).map((b) => 'extras' in b)).toEqual([false, false]);
});

it('dots in a title are no extension, and the longest title wins', () => {
  expect(of(node('King', [node('Dr. Sleep.m4b'), node('Dr. Sleep.jpg'), node('Dr. Sleep map.jpg')]))).toEqual({ 'Dr. Sleep': ['picture Dr. Sleep map'] });
  expect(of(node('Saga', [node('1. Ash.m4b'), node('2. Ember.m4b'), node('1. Ash.jpg'), node('2. Ember.jpg'), node('2. Ember map.pdf')]))).toEqual({
    '1. Ash': [],
    '2. Ember': ['pdf 2. Ember map'],
  });
  expect(of(node('Arrakis', [node('Dune.m4b'), node('Dune Messiah.m4b'), node('Dune Messiah.pdf')]))).toEqual({ Dune: [], 'Dune Messiah': ['pdf Dune Messiah'] });
});

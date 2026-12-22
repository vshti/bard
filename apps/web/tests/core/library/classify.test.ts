import { expect, test } from 'vitest';
import { buildLibrary } from '../../../src/core/library/classify';
import type { Book, DriveNode, Library, Series } from '../../../src/core/types';
import { ids, ownerLibrary } from '../../fixtures/library-tree';

const NO_OVERRIDES = { schemaVersion: 1 as const, split: [] as string[], merge: [] as string[] };

function titles(top: Library['top']): string[] {
  return top.map((e) => (e.type === 'book' ? lib.books[e.id].title : lib.series[e.id].title));
}
function bookByTitle(lib: Library, title: string): Book {
  const b = Object.values(lib.books).find((x) => x.title === title);
  if (!b) throw new Error(`no book titled ${title}`);
  return b;
}
function seriesByTitle(lib: Library, title: string): Series {
  const s = Object.values(lib.series).find((x) => x.title === title);
  if (!s) throw new Error(`no series titled ${title}`);
  return s;
}

const lib = buildLibrary(ownerLibrary, NO_OVERRIDES);

test('loose root files are books', () => {
  expect(titles(lib.top)).toEqual(
    expect.arrayContaining(['Tress of the Emerald Sea', 'Those Who Wait by Haley Cass']),
  );
});

test('m4b with video/mp4 mime is still audio', () => {
  expect(bookByTitle(lib, 'Tress of the Emerald Sea').parts[0].ext).toBe('m4b');
});

test('series of single-file m4b books, covers/ ignored', () => {
  const s = seriesByTitle(lib, 'Dungeon Crawler Carl');
  expect(s.bookIds.map((id) => lib.books[id].seriesIndex)).toEqual([1, 2, 3]);
  expect(Object.values(lib.series).some((x) => x.title === 'covers')).toBe(false);
});

test('series → book folder → one m4b', () => {
  expect(seriesByTitle(lib, 'Stormlight Archive').bookIds).toHaveLength(1);
  expect(seriesByTitle(lib, 'Mistborn').bookIds).toHaveLength(1);
});

test('folder of mp3s is one book with naturally ordered parts', () => {
  const b = bookByTitle(lib, 'Final Empire');
  expect(b.kind).toBe('folder');
  expect(b.parts).toHaveLength(21);
  expect(b.parts[0].name).toBe('MISTBORN0101P01.mp3');
  expect(b.parts.at(-1)!.name).toBe('MISTBORN0103P07.mp3');
});

test('sidecars found, including opf in audio-less child folder', () => {
  const b = bookByTitle(lib, 'The Alloy of Law (GraphicAudio)');
  expect(b.sidecars.cover).toBeDefined();
  expect(b.sidecars.metadataJson).toBeDefined();
  expect(b.sidecars.opf).toBeDefined();
});

test('split override turns an mp3 folder into one book per file', () => {
  const l2 = buildLibrary(ownerLibrary, { schemaVersion: 1, split: [ids.finalEmpire], merge: [] });
  expect(seriesByTitle(l2, 'Final Empire').bookIds).toHaveLength(21);
});

test('merge override turns a folder of m4bs into one multi-part book', () => {
  const l2 = buildLibrary(ownerLibrary, { schemaVersion: 1, split: [], merge: [ids.dcc] });
  expect(bookByTitle(l2, 'Dungeon Crawler Carl').parts).toHaveLength(3);
});

test('ids are Drive ids: file id for single-file books, folder id for folder books', () => {
  expect(bookByTitle(lib, 'Final Empire').id).toBe(ids.finalEmpire);
  expect(bookByTitle(lib, 'Tress of the Emerald Sea').id).toBe('f-tress');
});

test('empty folders and non-audio files produce nothing', () => {
  expect(Object.values(lib.books).some((b) => b.title === 'Notes' || b.title === 'readme')).toBe(false);
  expect(Object.values(lib.series).some((s) => s.title === 'Notes' || s.title === 'covers')).toBe(false);
  expect(titles(lib.top)).not.toContain('Notes');
});
// ---- plan 1.1 Task 9 (#18): merge override over CD subfolders ----------------

function folder(id: string, name: string, parentId: string | null, children: DriveNode[]): DriveNode {
  return { id, name, mimeType: 'application/vnd.google-apps.folder', isFolder: true, modifiedTime: '2026-01-01T00:00:00Z', parentId, children };
}
function mp3(id: string, name: string, parentId: string): DriveNode {
  return { id, name, mimeType: 'audio/mpeg', isFolder: false, size: '1000', modifiedTime: '2026-01-01T00:00:00Z', parentId };
}

function cdTree(): DriveNode {
  return folder('root', 'Audiobooks', null, [
    folder('cds', 'The Long Book', 'root', [
      // Drive order is arbitrary; CD10 must sort after CD2 (natural per segment).
      folder('cd10', 'CD10', 'cds', [mp3('cd10-01', '01.mp3', 'cd10')]),
      folder('cd2', 'CD2', 'cds', [mp3('cd2-01', '01.mp3', 'cd2')]),
      folder('cd1', 'CD1', 'cds', [mp3('cd1-02', '02.mp3', 'cd1'), mp3('cd1-01', '01.mp3', 'cd1')]),
    ]),
  ]);
}

test('merge of CD1/CD2 yields one book, parts ordered CD1/01, CD1/02, CD2/01', () => {
  const l = buildLibrary(cdTree(), { schemaVersion: 1, split: [], merge: ['cds'] });
  const book = l.books['cds']!;
  expect(book).toBeDefined();
  expect(book.parts.map((p) => p.fileId)).toEqual(['cd1-01', 'cd1-02', 'cd2-01', 'cd10-01']);
});

test('no ghost child books', () => {
  const l = buildLibrary(cdTree(), { schemaVersion: 1, split: [], merge: ['cds'] });
  expect(Object.keys(l.books)).toEqual(['cds']);
  expect(Object.keys(l.series)).toEqual([]);
  expect(l.top).toEqual([{ type: 'book', id: 'cds' }]);
});

// ---- plan 1.2 Task 5 (m15): sidecars belong to book folders only -------------

test('two m4b files in a series folder keep their own titles despite metadata.json', () => {
  const m4b = (id: string, name: string, parentId: string): DriveNode => ({
    id, name, mimeType: 'audio/mp4', isFolder: false, size: '1000', modifiedTime: '2026-01-01T00:00:00Z', parentId,
  });
  const meta: DriveNode = {
    id: 'meta', name: 'metadata.json', mimeType: 'application/json', isFolder: false, size: '10', modifiedTime: '2026-01-01T00:00:00Z', parentId: 'ser',
  };
  const tree = folder('root', 'Audiobooks', null, [
    folder('ser', 'Duology', 'root', [m4b('one', 'First.m4b', 'ser'), m4b('two', 'Second.m4b', 'ser'), meta]),
    folder('solo', 'Solo Book', 'root', [mp3('s1', '01.mp3', 'solo'), { ...meta, id: 'meta2', parentId: 'solo' }]),
  ]);
  const lib = buildLibrary(tree, NO_OVERRIDES);
  expect(bookByTitle(lib, 'First').sidecars.metadataJson).toBeUndefined();
  expect(bookByTitle(lib, 'Second').sidecars.metadataJson).toBeUndefined();
  // A book folder still gets its own sidecars.
  expect(bookByTitle(lib, 'Solo Book').sidecars.metadataJson).toBe('meta2');
});

test('the library carries its root folder name (plan 1.2 Task 10, M7)', () => {
  expect(lib.rootName).toBe(ownerLibrary.name);
  expect(lib.rootName).toBeTruthy();
});

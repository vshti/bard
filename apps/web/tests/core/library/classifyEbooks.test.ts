import { expect, test } from 'vitest';
import { buildLibrary } from '../../../src/core/library/classify';
import { isEbook, type DriveNode, type Library, type Overrides } from '../../../src/core/types';

const NO_OVERRIDES: Overrides = { schemaVersion: 1, split: [], merge: [] };
const WHEN = '2026-01-01T00:00:00Z';

/** A file is named by its id too, so ids in the expectations read as the files. */
function file(name: string, id = name): DriveNode {
  return { id, name, mimeType: 'application/octet-stream', isFolder: false, size: '1000', md5: `md5-${id}`, modifiedTime: WHEN, parentId: null };
}
function folder(name: string, ...children: DriveNode[]): DriveNode {
  return { id: name, name, mimeType: 'application/vnd.google-apps.folder', isFolder: true, modifiedTime: WHEN, parentId: null, children };
}
function build(children: DriveNode[], overrides: Partial<Overrides> = {}): Library {
  return buildLibrary(folder('root', ...children), { ...NO_OVERRIDES, ...overrides });
}
const top = (lib: Library): string[] => lib.top.map((e) => `${e.type}:${e.id}`);
const inSeries = (lib: Library, id: string): string[] => lib.series[id]!.bookIds;

test('an EPUB is a book of its own, with no audio parts', () => {
  const lib = build([file('Emma.EPUB')]);
  expect(lib.books['Emma.EPUB']).toEqual({
    id: 'Emma.EPUB',
    kind: 'file',
    title: 'Emma',
    parts: [],
    epub: { fileId: 'Emma.EPUB', name: 'Emma.EPUB', size: 1000, md5: 'md5-Emma.EPUB', modifiedTime: WHEN },
    seriesId: null,
    seriesIndex: null,
    sidecars: {},
  });
  expect(isEbook(lib.books['Emma.EPUB']!)).toBe(true);
  expect(isEbook(build([file('a.mp3')]).books['a.mp3']!)).toBe(false);
});

test('EPUBs in an audio series folder join the series, in its order', () => {
  const lib = build([folder('Saga', file('1 One.m4b'), file('3 Three.m4b'), file('2 Two.epub'), file('4 Four.epub'))]);
  expect(inSeries(lib, 'Saga')).toEqual(['1 One.m4b', '2 Two.epub', '3 Three.m4b', '4 Four.epub']);
  expect(lib.books['2 Two.epub']!.seriesId).toBe('Saga');
  expect(top(lib)).toEqual(['series:Saga']);
});

test('a folder with an audiobook, its EPUB and cover.jpg gives two top books; the audiobook keeps the cover', () => {
  const lib = build([folder('Dune', file('01.mp3'), file('02.mp3'), file('Dune.epub'), file('cover.jpg'), file('metadata.opf'))]);
  expect(top(lib).sort()).toEqual(['book:Dune', 'book:Dune.epub']);
  expect(lib.books['Dune']!.sidecars).toEqual({ cover: 'cover.jpg', opf: 'metadata.opf' });
  expect(lib.books['Dune.epub']!.sidecars).toEqual({});
  expect(lib.series).toEqual({});
});

test('EPUBs below an audiobook go to the top with it, however many folders down', () => {
  const lib = build([folder('Dune', file('01.mp3'), folder('Extras', folder('Text', file('a.epub'), file('b.epub'), file('cover.jpg'))))]);
  expect(top(lib).sort()).toEqual(['book:Dune', 'book:a.epub', 'book:b.epub']);
  expect(lib.books['a.epub']!.sidecars).toEqual({});
  expect(lib.series).toEqual({});
});

test('EPUBs of and below an audiobook join the series the audiobook is in', () => {
  const lib = build([
    folder('Saga', folder('One', file('01.mp3'), file('One.epub'), folder('Extras', file('Map.epub'))), folder('Two', file('02.mp3'))),
  ]);
  expect([...inSeries(lib, 'Saga')].sort()).toEqual(['Map.epub', 'One', 'One.epub', 'Two']);
  expect(lib.books['Map.epub']!.seriesId).toBe('Saga');
  expect(Object.keys(lib.series)).toEqual(['Saga']);
});

test('a folder with one EPUB is a book folder: its cover and metadata count', () => {
  const lib = build([folder('Emma (12)', file('Emma.epub'), file('cover.jpg'), file('metadata.opf'))]);
  expect(top(lib)).toEqual(['book:Emma.epub']);
  expect(lib.books['Emma.epub']!.sidecars).toEqual({ cover: 'cover.jpg', opf: 'metadata.opf' });
  expect(lib.series).toEqual({});
});

test("Calibre's Author/Title (12)/Title.epub gives a series of the author", () => {
  const lib = build([folder('Jane Austen', folder('Emma (12)', file('Emma.epub'), file('cover.jpg'), file('metadata.opf')))]);
  expect(top(lib)).toEqual(['series:Jane Austen']);
  expect(inSeries(lib, 'Jane Austen')).toEqual(['Emma.epub']);
  expect(lib.books['Emma.epub']).toMatchObject({ seriesId: 'Jane Austen', sidecars: { cover: 'cover.jpg', opf: 'metadata.opf' } });
});

test('a folder with several EPUBs is a series, and they get no folder cover', () => {
  const lib = build([folder('Shelf', file('b.epub'), file('a.epub'), file('cover.jpg'))]);
  expect(top(lib)).toEqual(['series:Shelf']);
  expect(inSeries(lib, 'Shelf')).toEqual(['a.epub', 'b.epub']);
  expect(lib.books['a.epub']!.sidecars).toEqual({});
});

test('ebook series nest, under ebook folders and under audio series', () => {
  const shelf = () => folder('Shelf', file('a.epub'), file('b.epub'));
  const alone = build([folder('Text', shelf())]);
  expect(alone.series['Text']!.childSeriesIds).toEqual(['Shelf']);
  expect(alone.series['Shelf']!.parentSeriesId).toBe('Text');

  const mixed = build([folder('Saga', file('1.m4b'), file('2.m4b'), shelf(), folder('Solo', file('s.epub')))]);
  expect(mixed.series['Saga']!.childSeriesIds).toEqual(['Shelf']);
  expect(mixed.series['Shelf']!.parentSeriesId).toBe('Saga');
  expect(inSeries(mixed, 'Saga')).toEqual(['1.m4b', '2.m4b', 's.epub']);
});

test('EPUBs loose in the chosen folder go to the top, without its sidecars', () => {
  const lib = build([file('a.epub'), file('b.epub'), file('cover.jpg')]);
  expect(top(lib)).toEqual(['book:a.epub', 'book:b.epub']);
  expect(lib.books['a.epub']!.sidecars).toEqual({});
});

test('a merged folder stays one audiobook, and its EPUBs go where it goes', () => {
  const tree = [folder('Long', folder('CD1', file('01.mp3'), file('Long.epub')), folder('CD2', file('02.mp3')), file('Notes.epub'))];
  const lib = build(tree, { merge: ['Long'] });
  expect(top(lib).sort()).toEqual(['book:Long', 'book:Long.epub', 'book:Notes.epub']);
  expect(lib.books['Long']!.parts.map((p) => p.fileId)).toEqual(['01.mp3', '02.mp3']);
  expect(lib.series).toEqual({});
});

test('in a split folder the EPUBs join its series', () => {
  const lib = build([folder('Set', file('1.mp3'), file('2.mp3'), file('3.epub'))], { split: ['Set'] });
  expect(inSeries(lib, 'Set')).toEqual(['1.mp3', '2.mp3', '3.epub']);
});

test('a merge or split left on a folder that has only EPUBs now', () => {
  const shelf = (...names: string[]) => [folder('Shelf', ...names.map((name) => file(name)))];
  // Merged: a book of no files stays beside them.
  const merged = build(shelf('a.epub', 'b.epub'), { merge: ['Shelf'] });
  expect(top(merged)).toEqual(['book:a.epub', 'book:b.epub', 'book:Shelf']);
  expect(merged.books['Shelf']).toMatchObject({ kind: 'folder', parts: [] });
  expect(isEbook(merged.books['Shelf']!)).toBe(false);
  // Split: a series, also of a single EPUB, which without the split is no series.
  const split = build(shelf('a.epub'), { split: ['Shelf'] });
  expect(top(split)).toEqual(['series:Shelf']);
  expect(inSeries(split, 'Shelf')).toEqual(['a.epub']);
  expect(top(build(shelf('a.epub')))).toEqual(['book:a.epub']);
});

// ---- the guard: EPUBs never change what the audio rules make ------------------

function random(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomTree(next: () => number): { tree: DriveNode; overrides: Overrides } {
  const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!;
  const overrides: Overrides = { schemaVersion: 1, split: [], merge: [] };
  let n = 0;
  // Few titles, so that equal titles and numbers meet.
  const title = () => pick(['Dune', 'Emma', '1 One', '2 Two', 'Book 2']);
  const grow = (depth: number): DriveNode[] => {
    const children: DriveNode[] = [];
    for (let i = Math.floor(next() * 4); i > 0; i--) {
      const name = `${title()}.${pick(['mp3', 'mp3', 'm4b', 'epub', 'epub', 'EPUB', 'jpg'])}`;
      children.push(file(name, `f${n++}`));
    }
    if (next() < 0.2) children.push(file(pick(['cover.jpg', 'metadata.opf', 'metadata.json']), `f${n++}`));
    for (let i = depth < 3 ? Math.floor(next() * 4) : 0; i > 0; i--) {
      const id = `d${n++}`;
      if (next() < 0.1) overrides.merge.push(id);
      if (next() < 0.1) overrides.split.push(id);
      children.push({ ...folder(title(), ...grow(depth + 1)), id });
    }
    return children;
  };
  return { tree: folder('root', ...grow(0)), overrides };
}

function withoutEpubs(node: DriveNode): DriveNode {
  const children = node.children?.filter((c) => c.isFolder || !/\.epub$/i.test(c.name)).map(withoutEpubs);
  return children ? { ...node, children } : node;
}

/** The library with no ebooks, and no series that has nothing left. */
function audioOnly(lib: Library): Library {
  const books = Object.fromEntries(Object.entries(lib.books).filter(([, b]) => !isEbook(b)));
  const series = Object.fromEntries(
    Object.entries(lib.series).map(([id, s]) => [id, { ...s, bookIds: s.bookIds.filter((b) => b in books) }]),
  );
  for (let removed = true; removed; ) {
    removed = false;
    for (const s of Object.values(series)) {
      s.childSeriesIds = s.childSeriesIds.filter((id) => id in series);
      if (s.bookIds.length === 0 && s.childSeriesIds.length === 0) {
        delete series[s.id];
        removed = true;
      }
    }
  }
  return { ...lib, books, series, top: lib.top.filter((e) => e.id in (e.type === 'book' ? books : series)) };
}

test('random trees: EPUBs leave the audiobooks, their series, order and places as they were', () => {
  const next = random(41);
  let ebooks = 0;
  // Folders with audio and EPUBs in or beneath them, where the override took effect.
  let merged = 0;
  let split = 0;
  for (let i = 0; i < 300; i++) {
    const { tree, overrides } = randomTree(next);
    const lib = buildLibrary(tree, overrides);
    expect(audioOnly(lib), `tree ${i}`).toEqual(audioOnly(buildLibrary(withoutEpubs(tree), overrides)));

    // Every EPUB is listed exactly once: at the top or in one series.
    const epubs: string[] = [];
    const walk = (node: DriveNode): { audio: boolean; epub: boolean } => {
      const epub = !node.isFolder && /\.epub$/i.test(node.name);
      if (epub) epubs.push(node.id);
      const below = (node.children ?? []).map(walk);
      const has = { audio: /\.(mp3|m4b)$/.test(node.name) || below.some((b) => b.audio), epub: epub || below.some((b) => b.epub) };
      if (has.audio && has.epub) {
        if (overrides.merge.includes(node.id) && lib.books[node.id]) merged++;
        else if (overrides.split.includes(node.id) && lib.series[node.id]) split++;
      }
      return has;
    };
    walk(tree);
    const listed = [
      ...lib.top.filter((e) => e.type === 'book').map((e) => e.id),
      ...Object.values(lib.series).flatMap((s) => s.bookIds),
    ].filter((id) => lib.books[id] && isEbook(lib.books[id]!));
    expect(listed.sort(), `tree ${i}`).toEqual(epubs.sort());
    ebooks += epubs.length;
  }
  expect(ebooks).toBeGreaterThan(500);
  expect(merged).toBeGreaterThan(50);
  expect(split).toBeGreaterThan(50);
});

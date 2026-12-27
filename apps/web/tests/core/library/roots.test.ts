/** Plan 4.1 Task 2: the chosen folders, from the settings, and what their trees show together. */
import { describe, expect, it } from 'vitest';
import { buildLibrary, buildLibraryOf } from '../../../src/core/library/classify';
import { joinTrees, rootIdsOf, withRoots } from '../../../src/core/library/roots';
import { DEFAULT_SETTINGS } from '../../../src/core/sync/settingsStore';
import type { DriveNode } from '../../../src/core/types';
import { ids, ownerLibrary } from '../../fixtures/library-tree';

const NONE = { schemaVersion: 1 as const, split: [], merge: [] };

function node(id: string, name: string, over: Partial<DriveNode> = {}): DriveNode {
  return { id, name, mimeType: '', isFolder: false, modifiedTime: 't', parentId: 'p', ...over };
}
const file = (id: string, name = `${id}.m4b`, over: Partial<DriveNode> = {}): DriveNode => node(id, name, over);
const folder = (id: string, children: DriveNode[], over: Partial<DriveNode> = {}): DriveNode =>
  node(id, id, { isFolder: true, children, ...over });

describe('rootIdsOf', () => {
  it('reads all shapes of the settings', () => {
    expect(rootIdsOf({})).toEqual([]);
    expect(rootIdsOf({ libraryRootId: 'a' })).toEqual(['a']);
    expect(rootIdsOf({ libraryRootId: 'a', libraryRootIds: ['a', 'b'] })).toEqual(['a', 'b']);
  });

  it('a folder picked by an older Bard takes the place of the first; the rest stay', () => {
    expect(rootIdsOf({ libraryRootId: 'c', libraryRootIds: ['a', 'b'] })).toEqual(['c', 'b']);
    // One that is in the list already: nothing is lost.
    expect(rootIdsOf({ libraryRootId: 'b', libraryRootIds: ['a', 'b'] })).toEqual(['a', 'b']);
  });

  it('takes nothing but ids from the file in Drive, and each once', () => {
    expect(rootIdsOf({ libraryRootId: 'a', libraryRootIds: ['a', 7, '', 'b', 'a'] as string[] })).toEqual(['a', 'b']);
    expect(rootIdsOf({ libraryRootId: 'a', libraryRootIds: 'x' as unknown as string[] })).toEqual(['a']);
    expect(rootIdsOf({ libraryRootIds: ['a'] })).toEqual(['a']);
  });
});

describe('withRoots', () => {
  it('sets both, the first folder where older versions look', () => {
    const s = withRoots({ ...DEFAULT_SETTINGS, skipBackMs: 5000, libraryRootId: 'x' }, ['a', 'b']);
    expect(s).toEqual({ ...DEFAULT_SETTINGS, skipBackMs: 5000, libraryRootId: 'a', libraryRootIds: ['a', 'b'] });
  });

  it('refuses an empty list', () => {
    expect(() => withRoots(DEFAULT_SETTINGS, [])).toThrow(RangeError);
  });
});

describe('joinTrees', () => {
  it('leaves one tree as it is', () => {
    const tree = folder('a', [file('1')]);
    expect(joinTrees([tree])[0]).toBe(tree);
  });

  it('a folder inside another chosen one adds nothing, in both orders', () => {
    const outer = folder('outer', [folder('inner', [file('1')]), file('2')]);
    const inner = folder('inner', [file('1')]);
    expect(joinTrees([outer, inner])).toEqual([outer]);
    expect(joinTrees([inner, outer])).toEqual([outer]);
  });

  it('of two that hold a shortcut to each other, one stays', () => {
    const a = folder('a', [folder('b', [file('1')], { shortcutId: 's1' })]);
    const b = folder('b', [file('1'), folder('a', [], { shortcutId: 's2' })]);
    expect(joinTrees([a, b])).toEqual([a]);
  });

  it('a book reached through a shortcut in a second folder stays in the first only', () => {
    const a = folder('a', [folder('series', [file('1'), file('2')])]);
    const b = folder('b', [file('1', 'One.m4b', { shortcutId: 's1' }), folder('series', [file('1'), file('2')], { shortcutId: 's2' }), file('3')]);
    const before = structuredClone(b);
    expect(joinTrees([a, b])).toEqual([a, folder('b', [file('3')])]);
    expect(joinTrees([b, a])).toEqual([b, folder('a', [])]);
    expect(b).toEqual(before); // the kept trees are not touched
  });

  it('what is known of a folder that is gone gives way to the others, in the chosen order', () => {
    // `sub` was moved out of `a`, and got a book since.
    const sub = folder('sub', [file('1'), file('new')]);
    const a = folder('a', [folder('sub', [file('1'), file('deleted since')]), file('2')]);
    expect(joinTrees([a, sub], ['a'])).toEqual([folder('a', [file('2')]), sub]);
    expect(joinTrees([sub, a], ['a'])).toEqual([sub, folder('a', [file('2')])]);
    // The other way round, the living folder has it all.
    expect(joinTrees([sub, folder('a', [sub, file('2')])], ['sub'])).toEqual([folder('a', [sub, file('2')])]);
    expect(joinTrees([a, folder('sub', [])], ['a', 'sub'])).toEqual([a]);
  });
});

describe('buildLibraryOf', () => {
  it('one folder: the library as it was, and its root', () => {
    const { roots, ...library } = buildLibraryOf([ownerLibrary], NONE);
    expect(library).toEqual(buildLibrary(ownerLibrary, NONE));
    expect(roots).toEqual([{ id: ids.root, name: 'Audiobooks', location: 'Shared with me', bookIds: expect.any(Array) }]);
    expect(roots![0]!.bookIds.sort()).toEqual(Object.keys(library.books).sort());
  });

  it('two folders: the books of both, the top sorted as one, the ids of the first', () => {
    const a = folder('a', [file('2', 'Book 2.m4b'), file('z', 'Zebra.m4b')]);
    const b = folder('b', [file('1', 'Book 1.epub'), folder('s', [file('s1'), file('s2')])]);
    const lib = buildLibraryOf([a, b], NONE);
    expect(lib).toMatchObject({ rootId: 'a', rootName: 'a' });
    expect(lib.top.map((t) => t.id)).toEqual(['1', '2', 's', 'z']);
    expect(lib.roots!.map((r) => [r.id, r.bookIds.sort()])).toEqual([['a', ['2', 'z']], ['b', ['1', 's1', 's2']]]);
  });

  it('a folder inside another names its own books too', () => {
    const inner = folder('inner', [file('1')]);
    const lib = buildLibraryOf([inner, folder('outer', [inner, file('2')])], NONE);
    expect(lib.rootId).toBe('inner');
    expect(Object.keys(lib.books).sort()).toEqual(['1', '2']);
    expect(lib.roots!.map((r) => [r.id, r.bookIds.sort(), r.inside])).toEqual([['inner', ['1'], 'outer'], ['outer', ['1', '2'], undefined]]);
  });

  it('a folder in a book has no books of its own, and says where it is; of a chain, the outermost', () => {
    const disc = folder('disc', [file('1', 'one.mp3')]);
    const book = folder('book', [disc, folder('disc2', [file('2', 'two.mp3')])]);
    const lib = buildLibraryOf([disc, book, folder('all', [book])], NONE);
    expect(lib.roots!.map((r) => [r.id, r.inside])).toEqual([['disc', 'all'], ['book', 'all'], ['all', undefined]]);
  });

  it('a book folder that went from a deleted folder to another shows as it is now', () => {
    const a = folder('a', [folder('book', [file('p1')]), file('z')]);
    const b = folder('b', [folder('book', [file('p1'), file('p2')])]);
    const lib = buildLibraryOf([a, b], NONE, ['a']);
    expect(lib.rootId).toBe('a');
    expect(lib.roots!.map((r) => r.id)).toEqual(['a', 'b']);
    const parts = Object.values(lib.books).flatMap((x) => x.parts.map((p) => p.fileId));
    expect(parts.sort()).toEqual(['p1', 'p2', 'z']);
  });

  it('a file that Drive gave no size for says so; an empty one is just empty', () => {
    const { books } = buildLibraryOf([folder('a', [file('1', '1.m4b', { shortcutId: 's' }), file('2', '2.m4b', { size: '0' })])], NONE);
    expect(['1', '2'].map((id) => [books[id]!.parts[0]!.size, books[id]!.parts[0]!.sizeUnknown])).toEqual([[0, true], [0, undefined]]);
  });

  it('says where a folder is', () => {
    const at = (over: Partial<DriveNode>) => buildLibraryOf([folder('x', [], over)], NONE).roots![0]!.location;
    expect(at({ parentId: 'p' })).toBe('My Drive');
    expect(at({ parentId: null })).toBe('Shared with me');
    expect(at({ parentId: null, name: 'My Drive' })).toBeNull();
    // Its name is in the account's language; its id always ends so.
    expect(at({ parentId: null, name: 'Meine Ablage', id: '0AAbcdEFGhijkUk9PVA' })).toBeNull();
  });
});

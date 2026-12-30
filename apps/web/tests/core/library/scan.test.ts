import { describe, expect, test, vi } from 'vitest';
import {
  DriveApiError,
  DriveClient,
  SyncTokenGoneError,
} from '../../../src/core/drive/driveClient';
import type { DriveNode } from '../../../src/core/types';
import type { KeyValueStore } from '../../../src/platform/types';
import {
  LibraryScanner, NothingReadError,
  OLD_TOKEN_KEY,
  OLD_TREE_KEY,
  TREES_KEY,
  type KeptTrees,
  type ScanResult,
} from '../../../src/core/library/scan';

const FOLDER = 'application/vnd.google-apps.folder';
const AUDIO = 'audio/mp4';

interface FakeFile {
  id: string;
  name: string;
  mimeType: string;
  parents: string[];
  trashed?: boolean;
  modifiedTime?: string;
  size?: string;
  md5?: string;
  /** Plan 1.2 Task 7: a Drive shortcut, resolved the way DriveClient does. */
  shortcut?: { targetId: string; targetMimeType: string };
}

interface FakeChange {
  fileId: string;
  removed?: boolean;
  file?: FakeFile;
}

/**
 * In-memory Drive that stands in for DriveClient. The scanner's constructor
 * takes the concrete class (DriveClient has private fields), so the fake
 * extends it and overrides only the methods the scanner uses.
 */
class FakeDrive extends DriveClient {
  files = new Map<string, FakeFile>();
  changePages: Array<{ changes: FakeChange[]; newStartPageToken?: string }> = [];
  failChangesWith410 = false;
  /** By file id: what `getFile` and `listChildren` end in. */
  failing = new Map<string, Error>();
  order: string[] = [];
  /** The same calls, with their ids. */
  asked: string[] = [];

  constructor() {
    super({ getToken: async () => 'fake-token' });
  }

  add(file: FakeFile): void {
    this.files.set(file.id, { modifiedTime: '2026-01-01T00:00:00Z', ...file });
  }

  private toNode(f: FakeFile): DriveNode {
    if (f.shortcut) {
      return {
        id: f.shortcut.targetId,
        shortcutId: f.id,
        name: f.name,
        mimeType: f.shortcut.targetMimeType,
        isFolder: f.shortcut.targetMimeType === FOLDER,
        modifiedTime: f.modifiedTime ?? '2026-01-01T00:00:00Z',
        parentId: f.parents[0] ?? null,
        trashed: f.trashed,
      };
    }
    return {
      id: f.id,
      size: f.size,
      md5: f.md5,
      name: f.name,
      mimeType: f.mimeType,
      isFolder: f.mimeType === FOLDER,
      modifiedTime: f.modifiedTime ?? '2026-01-01T00:00:00Z',
      parentId: f.parents[0] ?? null,
      trashed: f.trashed,
    };
  }

  override async listChildren(folderId: string): Promise<DriveNode[]> {
    this.order.push('listChildren');
    this.asked.push(`list ${folderId}`);
    if (this.failing.has(folderId)) throw this.failing.get(folderId)!;
    return [...this.files.values()]
      .filter((f) => f.parents.includes(folderId) && !f.trashed)
      .map((f) => this.toNode(f));
  }

  override async getFile(id: string): Promise<DriveNode> {
    this.order.push('getFile');
    this.asked.push(`get ${id}`);
    if (this.failing.has(id)) throw this.failing.get(id)!;
    const f = this.files.get(id);
    if (!f) throw new DriveApiError(404, `file ${id} not found`);
    return this.toNode(f);
  }

  override async getStartPageToken(): Promise<string> {
    this.order.push('getStartPageToken');
    return 'start-token-1';
  }

  override async listChanges(
    _pageToken: string,
  ): Promise<{ changes: Array<{ fileId: string; removed: boolean; file?: DriveNode }>; newStartPageToken: string }> {
    this.order.push('listChanges');
    if (this.failChangesWith410) throw new SyncTokenGoneError();
    const page = this.changePages.shift();
    return {
      changes: (page?.changes ?? []).map((c) => ({
        fileId: c.fileId,
        removed: c.removed === true,
        ...(c.file ? { file: this.toNode(c.file) } : {}),
      })),
      newStartPageToken: page?.newStartPageToken ?? '',
    };
  }
}

class MemoryStore implements KeyValueStore {
  data = new Map<string, unknown>();
  async get<T>(key: string): Promise<T | undefined> {
    return this.data.get(key) as T | undefined;
  }
  async set<T>(key: string, v: T): Promise<void> {
    this.data.set(key, v);
  }
  async del(key: string): Promise<void> {
    this.data.delete(key);
  }
  async keys(prefix: string): Promise<string[]> {
    return [...this.data.keys()].filter((k) => k.startsWith(prefix));
  }
}

/** The result with its one tree. */
type One = ScanResult & { trees: [DriveNode] };

/** root → {dcc → wok.m4b}, {stormlight → roiw.m4b} */
function library(): FakeDrive {
  const drive = new FakeDrive();
  drive.add({ id: 'root', name: 'My Drive', mimeType: FOLDER, parents: [] });
  drive.add({ id: 'dcc', name: 'The DCC Files', mimeType: FOLDER, parents: ['root'] });
  drive.add({ id: 'wok', name: 'The Way of Kings.m4b', mimeType: AUDIO, parents: ['dcc'] });
  drive.add({ id: 'stormlight', name: 'Stormlight', mimeType: FOLDER, parents: ['root'] });
  drive.add({ id: 'roiw', name: 'Rhythm of War.m4b', mimeType: AUDIO, parents: ['stormlight'] });
  return drive;
}

const kept = async (store: KeyValueStore): Promise<KeptTrees> => (await store.get<KeptTrees>(TREES_KEY))!;

test('the first refresh builds the nested tree and caches it with the start token', async () => {
  const drive = library();
  const store = new MemoryStore();
  const scanner = new LibraryScanner(drive, store);
  const progress: number[] = [];
  const [root] = (await scanner.refresh(['root'], (n) => progress.push(n))).trees as [DriveNode];
  expect(root.id).toBe('root');
  expect(root.children?.map((c) => c.id)).toEqual(['dcc', 'stormlight']);
  const dcc = root.children!.find((c) => c.id === 'dcc')!;
  expect(dcc.children?.map((c) => c.name)).toEqual(['The Way of Kings.m4b']);
  expect(dcc.children![0].isFolder).toBe(false);
  // one progress tick per expanded folder
  expect(progress.sort((a, b) => a - b)).toEqual([1, 2]);
  // A4: root resolved once, start token taken before any scanning
  expect(drive.order[0]).toBe('getFile');
  expect(drive.order.indexOf('getStartPageToken')).toBeLessThan(
    drive.order.indexOf('listChildren'),
  );
  // cached tree + token
  const cached = (await kept(store)).trees['root'];
  expect(cached?.id).toBe('root');
  expect(cached?.children?.find((c) => c.id === 'dcc')?.children?.[0].name).toBe(
    'The Way of Kings.m4b',
  );
  expect((await kept(store)).token).toBe('start-token-1');
});

test('refresh renames a file in place, keeping its id', async () => {
  const drive = library();
  const store = new MemoryStore();
  const scanner = new LibraryScanner(drive, store);
  await scanner.refresh(['root']);
  drive.changePages.push({
    changes: [
      {
        fileId: 'wok',
        file: { id: 'wok', name: 'Words of Radiance.m4b', mimeType: AUDIO, parents: ['dcc'] },
      },
    ],
    newStartPageToken: 'tok-2',
  });
  const { trees: [tree], changed } = await scanner.refresh(['root']) as One;
  expect(changed).toBe(true);
  const dcc = tree.children!.find((c) => c.id === 'dcc')!;
  const wok = dcc.children!.find((c) => c.id === 'wok');
  expect(wok?.name).toBe('Words of Radiance.m4b');
  expect((await kept(store)).token).toBe('tok-2');
});

test('refresh moves a part to another folder and updates parentId', async () => {
  const drive = library();
  const store = new MemoryStore();
  const scanner = new LibraryScanner(drive, store);
  await scanner.refresh(['root']);
  drive.changePages.push({
    changes: [
      {
        fileId: 'wok',
        file: {
          id: 'wok',
          name: 'The Way of Kings.m4b',
          mimeType: AUDIO,
          parents: ['stormlight'],
        },
      },
    ],
    newStartPageToken: 'tok-2',
  });
  const { trees: [tree], changed } = await scanner.refresh(['root']) as One;
  expect(changed).toBe(true);
  const dcc = tree.children!.find((c) => c.id === 'dcc')!;
  const stormlight = tree.children!.find((c) => c.id === 'stormlight')!;
  expect(dcc.children!.some((c) => c.id === 'wok')).toBe(false);
  expect(stormlight.children!.some((c) => c.id === 'wok')).toBe(true);
  expect(stormlight.children!.find((c) => c.id === 'wok')?.parentId).toBe('stormlight');
});

test('refresh deletes removed and trashed nodes', async () => {
  const drive = library();
  const store = new MemoryStore();
  const scanner = new LibraryScanner(drive, store);
  await scanner.refresh(['root']);
  // removed: true (Review Focus 2)
  drive.changePages.push({
    changes: [{ fileId: 'wok', removed: true }],
    newStartPageToken: 'tok-2',
  });
  const r1 = await scanner.refresh(['root']) as One;
  expect(r1.changed).toBe(true);
  const dcc = r1.trees[0].children!.find((c) => c.id === 'dcc')!;
  expect(dcc.children).toEqual([]);
  // file.trashed === true also counts as a removal (A4)
  drive.changePages.push({
    changes: [
      {
        fileId: 'roiw',
        file: {
          id: 'roiw',
          name: 'Rhythm of War.m4b',
          mimeType: AUDIO,
          parents: ['stormlight'],
          trashed: true,
        },
      },
    ],
    newStartPageToken: 'tok-3',
  });
  const r2 = await scanner.refresh(['root']) as One;
  expect(r2.changed).toBe(true);
  const sl = r2.trees[0].children!.find((c) => c.id === 'stormlight')!;
  expect(sl.children).toEqual([]);
});

test('refresh ignores changes outside the root', async () => {
  const drive = library();
  const store = new MemoryStore();
  const scanner = new LibraryScanner(drive, store);
  await scanner.refresh(['root']);
  // 'elsewhere' exists but has no parents, so it is never under the root.
  drive.add({ id: 'elsewhere', name: 'Elsewhere', mimeType: FOLDER, parents: [] });
  drive.add({
    id: 'outsider',
    name: 'note.txt',
    mimeType: 'text/plain',
    parents: ['elsewhere'],
  });
  drive.changePages.push({
    changes: [
      {
        fileId: 'outsider',
        file: {
          id: 'outsider',
          name: 'note.txt',
          mimeType: 'text/plain',
          parents: ['elsewhere'],
        },
      },
    ],
    newStartPageToken: 'tok-2',
  });
  const { trees: [tree], changed } = await scanner.refresh(['root']) as One;
  expect(changed).toBe(false);
  expect(tree.children!.some((c) => c.id === 'elsewhere')).toBe(false);
});

test('refresh inserts new files, walking up for unknown parents', async () => {
  const drive = library();
  const store = new MemoryStore();
  const scanner = new LibraryScanner(drive, store);
  await scanner.refresh(['root']);
  // 'dcc' is already cached; 'newfolder' is brand new under the root.
  drive.add({ id: 'newbook', name: 'Tress of the Emerald Sea.m4b', mimeType: AUDIO, parents: ['dcc'] });
  drive.add({ id: 'newfolder', name: 'Skyward', mimeType: FOLDER, parents: ['root'] });
  drive.add({ id: 'sky', name: 'Skyward.m4b', mimeType: AUDIO, parents: ['newfolder'] });
  drive.changePages.push({
    changes: [
      {
        fileId: 'newbook',
        file: {
          id: 'newbook',
          name: 'Tress of the Emerald Sea.m4b',
          mimeType: AUDIO,
          parents: ['dcc'],
        },
      },
      {
        fileId: 'sky',
        file: { id: 'sky', name: 'Skyward.m4b', mimeType: AUDIO, parents: ['newfolder'] },
      },
    ],
    newStartPageToken: 'tok-2',
  });
  const { trees: [tree], changed } = await scanner.refresh(['root']) as One;
  expect(changed).toBe(true);
  const dcc = tree.children!.find((c) => c.id === 'dcc')!;
  expect(dcc.children!.some((c) => c.id === 'newbook')).toBe(true);
  // walk-up inserted the path: root → newfolder → sky
  const sky = tree.children!.find((c) => c.id === 'newfolder');
  expect(sky).toBeDefined();
  expect(sky!.children!.map((c) => c.id)).toEqual(['sky']);
  expect(sky!.children![0].parentId).toBe('newfolder');
});

test('refresh falls back to a full scan when no changes token is cached', async () => {
  const drive = library();
  const store = new MemoryStore();
  const scanner = new LibraryScanner(drive, store);
  const { trees: [tree], changed } = await scanner.refresh(['root']) as One;
  expect(drive.order).not.toContain('listChanges');
  expect(changed).toBe(true);
  expect(tree.children?.map((c) => c.id)).toEqual(['dcc', 'stormlight']);
});

test('refresh falls back to a full scan when the sync token is gone (410)', async () => {
  const drive = library();
  const store = new MemoryStore();
  const scanner = new LibraryScanner(drive, store);
  await scanner.refresh(['root']);
  drive.failChangesWith410 = true;
  const { trees: [tree], changed } = await scanner.refresh(['root']) as One;
  expect(changed).toBe(true);
  expect(tree.children?.map((c) => c.id)).toEqual(['dcc', 'stormlight']);
  // the fallback scan refreshed the stored token
  expect((await kept(store)).token).toBe('start-token-1');
});
// ---- plan 1.2 Task 7: Drive shortcuts (owner report) -------------------------

function findNode(n: DriveNode, id: string): DriveNode | undefined {
  if (n.id === id) return n;
  for (const c of n.children ?? []) {
    const hit = findNode(c, id);
    if (hit) return hit;
  }
  return undefined;
}

test('a shortcut to a folder is scanned as that folder', async () => {
  const drive = library();
  // The real series lives outside the library; the library holds a shortcut to it.
  drive.add({ id: 'elsewhere', name: 'Elsewhere', mimeType: FOLDER, parents: [] });
  drive.add({ id: 'mistborn', name: 'Mistborn', mimeType: FOLDER, parents: ['elsewhere'] });
  drive.add({ id: 'fe', name: 'The Final Empire.m4b', mimeType: AUDIO, parents: ['mistborn'], size: '500' });
  drive.add({ id: 'sc-m', name: 'Mistborn', mimeType: 'application/vnd.google-apps.shortcut', parents: ['root'], shortcut: { targetId: 'mistborn', targetMimeType: FOLDER } });
  // And a shortcut straight to an audio file: a part played through the target id.
  drive.add({ id: 'sc-a', name: 'Lone.m4b', mimeType: 'application/vnd.google-apps.shortcut', parents: ['root'], shortcut: { targetId: 'fe', targetMimeType: AUDIO } });
  const [tree] = (await new LibraryScanner(drive, new MemoryStore()).refresh(['root'])).trees as [DriveNode];
  const folder = findNode(tree, 'mistborn')!;
  expect(folder.isFolder).toBe(true);
  expect(folder.children?.map((c) => c.id)).toEqual(['fe']);
  const audio = tree.children!.find((c) => c.shortcutId === 'sc-a')!;
  expect(audio.id).toBe('fe');
  expect(audio.size).toBe('500'); // filled from the target
});

test("shortcut cycles don't loop", async () => {
  const drive = library();
  // dcc holds a shortcut back to root, and stormlight one to dcc.
  drive.add({ id: 'sc-root', name: 'Back', mimeType: 'application/vnd.google-apps.shortcut', parents: ['dcc'], shortcut: { targetId: 'root', targetMimeType: FOLDER } });
  drive.add({ id: 'sc-dcc', name: 'DCC again', mimeType: 'application/vnd.google-apps.shortcut', parents: ['stormlight'], shortcut: { targetId: 'dcc', targetMimeType: FOLDER } });
  const [tree] = (await new LibraryScanner(drive, new MemoryStore()).refresh(['root'])).trees as [DriveNode];
  const ids: string[] = [];
  const walk = (n: DriveNode) => {
    ids.push(n.id);
    (n.children ?? []).forEach(walk);
  };
  walk(tree);
  expect(new Set(ids).size).toBe(ids.length); // every folder appears once
  expect(drive.order.filter((o) => o === 'listChildren').length).toBeLessThan(10);
});

test('a change to a folder shortcut target lands inside it', async () => {
  const drive = library();
  drive.add({ id: 'elsewhere', name: 'Elsewhere', mimeType: FOLDER, parents: [] });
  drive.add({ id: 'mistborn', name: 'Mistborn', mimeType: FOLDER, parents: ['elsewhere'] });
  drive.add({ id: 'sc-m', name: 'Mistborn', mimeType: 'application/vnd.google-apps.shortcut', parents: ['root'], shortcut: { targetId: 'mistborn', targetMimeType: FOLDER } });
  const store = new MemoryStore();
  const scanner = new LibraryScanner(drive, store);
  await scanner.refresh(['root']);
  // The target folder itself changes (its real parent is outside the root), and gains a book.
  drive.changePages.push({
    changes: [
      { fileId: 'mistborn', file: { id: 'mistborn', name: 'Mistborn', mimeType: FOLDER, parents: ['elsewhere'], modifiedTime: '2026-02-01T00:00:00Z' } },
      { fileId: 'woa', file: { id: 'woa', name: 'The Well of Ascension.m4b', mimeType: AUDIO, parents: ['mistborn'] } },
    ],
    newStartPageToken: 't2',
  });
  const { trees: [tree] } = await scanner.refresh(['root']) as One;
  expect(findNode(tree, 'mistborn')?.children?.map((c) => c.id)).toEqual(['woa']);
  // Removing the shortcut removes the folder from the library.
  drive.changePages.push({ changes: [{ fileId: 'sc-m', removed: true }], newStartPageToken: 't3' });
  const after = await scanner.refresh(['root']) as One;
  expect(findNode(after.trees[0], 'mistborn')).toBeUndefined();
});

test('a folder shortcut added after setup arrives with its contents (final review)', async () => {
  const drive = library();
  drive.add({ id: 'elsewhere', name: 'Elsewhere', mimeType: FOLDER, parents: [] });
  drive.add({ id: 'mistborn', name: 'Mistborn', mimeType: FOLDER, parents: ['elsewhere'] });
  drive.add({ id: 'fe', name: 'The Final Empire.m4b', mimeType: AUDIO, parents: ['mistborn'], size: '500' });
  const scanner = new LibraryScanner(drive, new MemoryStore());
  await scanner.refresh(['root']);
  // The shortcut is created later; its target's contents never arrive as changes of their own.
  drive.add({ id: 'sc-m', name: 'Mistborn', mimeType: 'application/vnd.google-apps.shortcut', parents: ['root'], shortcut: { targetId: 'mistborn', targetMimeType: FOLDER } });
  drive.changePages.push({
    changes: [
      {
        fileId: 'sc-m',
        file: { id: 'sc-m', name: 'Mistborn', mimeType: 'application/vnd.google-apps.shortcut', parents: ['root'], shortcut: { targetId: 'mistborn', targetMimeType: FOLDER } },
      },
    ],
    newStartPageToken: 't2',
  });
  const { trees: [tree], changed } = await scanner.refresh(['root']) as One;
  expect(changed).toBe(true);
  expect(findNode(tree, 'mistborn')?.children?.map((c) => c.id)).toEqual(['fe']);
});

// ---- plan 4.1 Task 2: several folders -----------------------------------------

const EPUB = 'application/epub+zip';
const SHORTCUT = 'application/vnd.google-apps.shortcut';
const T2 = '2026-02-02T00:00:00Z';

/** Two folders beside each other: `a` with one.m4b and `sub`, `b` with two.epub. */
function twoFolders() {
  const drive = new FakeDrive();
  drive.add({ id: 'a', name: 'Audiobooks', mimeType: FOLDER, parents: ['my'] });
  drive.add({ id: 'one', name: 'One.m4b', mimeType: AUDIO, parents: ['a'], size: '10', md5: 'one-1' });
  drive.add({ id: 'sub', name: 'Sub', mimeType: FOLDER, parents: ['a'] });
  drive.add({ id: 'b', name: 'Ebooks', mimeType: FOLDER, parents: ['my'] });
  drive.add({ id: 'two', name: 'Two.epub', mimeType: EPUB, parents: ['b'], size: '20', md5: 'two-1' });
  drive.add({ id: 'my', name: 'My Drive', mimeType: FOLDER, parents: [] });
  const store = new MemoryStore();
  const change = (...files: Array<Partial<FakeFile> & { id: string }>): void => {
    for (const f of files) drive.add({ ...drive.files.get(f.id)!, ...f });
    drive.changePages.push({ changes: files.map((f) => ({ fileId: f.id, file: drive.files.get(f.id)! })), newStartPageToken: 'tok-2' });
  };
  const quiet = (): void => void drive.changePages.push({ changes: [], newStartPageToken: 'tok-n' });
  return { drive, store, change, quiet, scanner: new LibraryScanner(drive, store) };
}

const names = (n: DriveNode | undefined): string[] => (n?.children ?? []).map((c) => c.id);
const byId = (trees: DriveNode[], id: string): DriveNode | undefined => trees.map((t) => findNode(t, id)).find((n) => n);
const lost = () => new TypeError('Failed to fetch');

describe('the tree and token from before there were several folders', () => {
  test('are taken over, with no call to Drive', async () => {
    const { drive, store, scanner } = twoFolders();
    const old = { ...(await drive.getFile('a')), children: await drive.listChildren('a') };
    drive.asked = [];
    store.data.set(OLD_TREE_KEY, old).set(OLD_TOKEN_KEY, 'tok-old');
    expect(await scanner.cached(['a'])).toEqual({ trees: [old], old: [] });
    expect(drive.asked).toEqual([]);
    expect(Object.fromEntries(store.data)).toEqual({ [TREES_KEY]: { token: 'tok-old', trees: { a: old }, gone: [] } });
    // The next refresh goes on from that token.
    const listed = vi.spyOn(drive, 'listChanges');
    drive.changePages.push({ changes: [], newStartPageToken: 'tok-2' });
    expect(await scanner.refresh(['a'])).toEqual({ trees: [old], old: [], problems: {}, changed: false });
    expect(listed.mock.calls).toEqual([['tok-old']]);
    expect(drive.asked).toEqual([]);
  });

  test('a cached tree without a token shows, and is scanned again', async () => {
    const { drive, store, scanner } = twoFolders();
    store.data.set(OLD_TREE_KEY, { ...(await drive.getFile('a')), children: [] });
    expect((await scanner.cached(['a'])).trees).toHaveLength(1);
    const { trees, changed } = await scanner.refresh(['a']);
    expect([names(trees[0]), changed]).toEqual([['one', 'sub'], true]);
  });

  test('nothing is cached on a first run', async () => {
    const { store, scanner } = twoFolders();
    expect((await scanner.cached(['a'])).trees).toEqual([]);
    expect(store.data.size).toBe(0);
  });
});

test('two folders ask for the changes once', async () => {
  const { drive, store, scanner, change } = twoFolders();
  const first = await scanner.refresh(['a', 'b']);
  expect(first.trees.map((t) => [t.id, names(t)])).toEqual([['a', ['one', 'sub']], ['b', ['two']]]);
  expect(drive.order.filter((o) => o === 'getStartPageToken')).toHaveLength(1);
  change({ id: 'one', name: 'Uno.m4b' }, { id: 'two', name: 'Dos.epub' });
  drive.order = [];
  const { trees, changed, problems } = await scanner.refresh(['a', 'b']);
  expect([byId(trees, 'one')!.name, byId(trees, 'two')!.name, changed, problems]).toEqual(['Uno.m4b', 'Dos.epub', true, {}]);
  expect(drive.order.filter((o) => o === 'listChanges')).toHaveLength(1);
  expect(drive.order).not.toContain('listChildren');
  expect((await kept(store)).token).toBe('tok-2');
});

test('the progress counts the folders of all scans', async () => {
  const { drive, scanner } = twoFolders();
  drive.add({ id: 'deep', name: 'Deep', mimeType: FOLDER, parents: ['b'] });
  const seen: number[] = [];
  await scanner.refresh(['a', 'b'], (n) => seen.push(n));
  expect(seen).toEqual([1, 2]);
});

test('a file moved from one folder to the other is in the new one only', async () => {
  const { scanner, change } = twoFolders();
  await scanner.refresh(['a', 'b']);
  change({ id: 'one', parents: ['b'] });
  const { trees } = await scanner.refresh(['a', 'b']);
  expect(trees.map(names)).toEqual([['sub'], ['two', 'one']]);
  change({ id: 'one', parents: ['sub'] });
  const back = await scanner.refresh(['a', 'b']);
  expect(back.trees.map(names)).toEqual([['sub'], ['two']]);
  expect(names(byId(back.trees, 'sub'))).toEqual(['one']);
});

test('a new folder is scanned while the first is not listed again', async () => {
  const { drive, scanner, change } = twoFolders();
  await scanner.refresh(['a']);
  drive.asked = [];
  change({ id: 'one', name: 'Uno.m4b' });
  const { trees, changed } = await scanner.refresh(['a', 'b']);
  expect([trees.map((t) => t.id), changed]).toEqual([['a', 'b'], true]);
  expect(byId(trees, 'one')!.name).toBe('Uno.m4b');
  expect(drive.asked).toEqual(['get b', 'list b']);
});

test('a folder that is no longer chosen is dropped', async () => {
  const { drive, store, scanner, quiet } = twoFolders();
  await scanner.refresh(['a', 'b']);
  expect((await scanner.cached(['b'])).trees.map((t) => t.id)).toEqual(['b']);
  quiet();
  expect((await scanner.refresh(['b'])).trees.map((t) => t.id)).toEqual(['b']);
  expect(Object.keys((await kept(store)).trees)).toEqual(['b']);
  expect(drive.asked.filter((c) => c === 'list b')).toHaveLength(1);
});

describe('a folder that is gone', () => {
  const GONE: Array<[string, (drive: FakeDrive) => FakeChange]> = [
    ['deleted, or not shared any more', (drive) => {
      drive.failing.set('b', new DriveApiError(404, 'x'));
      return { fileId: 'b', removed: true };
    }],
    ['forbidden', (drive) => {
      drive.failing.set('b', new DriveApiError(403, 'x'));
      return { fileId: 'b', removed: true };
    }],
    ['in the trash', (drive) => {
      drive.add({ ...drive.files.get('b')!, trashed: true });
      return { fileId: 'b', file: drive.files.get('b')! };
    }],
  ];

  test.each(GONE)('%s: its last tree stays, the other goes on, and it comes back', async (_, lose) => {
    const { drive, store, scanner, quiet } = twoFolders();
    await scanner.refresh(['a', 'b']);
    // What is in it is reported as removed too.
    drive.changePages.push({
      changes: [{ fileId: 'two', removed: true }, lose(drive), { fileId: 'one', file: { ...drive.files.get('one')!, name: 'Uno.m4b' } }],
      newStartPageToken: 'tok-2',
    });
    const first = await scanner.refresh(['a', 'b']);
    expect([first.problems, first.old]).toEqual([{ b: 'gone' }, ['b']]);
    expect((await scanner.cached(['a', 'b'])).old).toEqual(['b']);
    expect((await scanner.cached(['a'])).old).toEqual([]);
    expect([names(first.trees[1]), byId(first.trees, 'one')!.name]).toEqual([['two'], 'Uno.m4b']);
    expect((await kept(store)).gone).toEqual(['b']);

    // Each refresh asks for it again. Its tree is as it was, whatever changes.
    drive.asked = [];
    drive.changePages.push({ changes: [{ fileId: 'two', removed: true }], newStartPageToken: 'tok-3' });
    const second = await scanner.refresh(['a', 'b']);
    expect(second).toMatchObject({ problems: { b: 'gone' }, changed: false });
    expect([names(second.trees[1]), drive.asked]).toEqual([['two'], ['get b']]);

    // It answers again, with what came meanwhile.
    drive.failing.clear();
    drive.add({ ...drive.files.get('b')!, trashed: false });
    drive.add({ id: 'three', name: 'Three.epub', mimeType: EPUB, parents: ['b'] });
    quiet();
    const third = await scanner.refresh(['a', 'b']);
    expect(third).toMatchObject({ problems: {}, changed: true, old: [] });
    expect(names(third.trees[1])).toEqual(['two', 'three']);
    expect((await kept(store)).gone).toEqual([]);
  });

  test('one that never answered has no tree, and the others show', async () => {
    const { drive, scanner, quiet } = twoFolders();
    drive.failing.set('b', new DriveApiError(404, 'x'));
    const { trees, problems } = await scanner.refresh(['a', 'b']);
    expect([trees.map((t) => t.id), problems]).toEqual([['a'], { b: 'gone' }]);
    drive.failing.clear();
    quiet();
    expect((await scanner.refresh(['a', 'b'])).trees.map((t) => t.id)).toEqual(['a', 'b']);
  });

  test('that it is gone is a change, also with nothing else', async () => {
    const { drive, scanner } = twoFolders();
    await scanner.refresh(['a', 'b']);
    drive.failing.set('b', new DriveApiError(404, 'x'));
    drive.changePages.push({ changes: [{ fileId: 'b', removed: true }], newStartPageToken: 'tok-2' });
    expect(await scanner.refresh(['a', 'b'])).toMatchObject({ changed: true, old: ['b'] });
  });

  test('a stale token: it keeps its last tree through the full scan', async () => {
    const { drive, scanner } = twoFolders();
    await scanner.refresh(['a', 'b']);
    drive.failing.set('b', new DriveApiError(404, 'x'));
    drive.failChangesWith410 = true;
    const { trees, problems } = await scanner.refresh(['a', 'b']);
    expect([trees.map(names), problems]).toEqual([[['one', 'sub'], ['two']], { b: 'gone' }]);
  });
});

test('any other failure of a new folder says so, and it is scanned later', async () => {
  const { drive, store, scanner, quiet } = twoFolders();
  await scanner.refresh(['a']);
  // Found, but not to be read; also when it is a folder in it that is gone.
  drive.add({ id: 'deep', name: 'Deep', mimeType: FOLDER, parents: ['b'] });
  drive.failing.set('deep', new DriveApiError(404, 'x'));
  quiet();
  const { trees, problems } = await scanner.refresh(['a', 'b']);
  expect([trees.map((t) => t.id), problems]).toEqual([['a'], { b: 'later' }]);
  expect(Object.keys((await kept(store)).trees)).toEqual(['a']);
  drive.failing.set('b', lost());
  quiet();
  expect((await scanner.refresh(['a', 'b'])).problems).toEqual({ b: 'later' });
  drive.failing.clear();
  quiet();
  expect(await scanner.refresh(['a', 'b'])).toMatchObject({ problems: {}, changed: true });
});

test('a tree that missed changes, and could not be scanned again, is scanned with the next refresh', async () => {
  const { drive, scanner, quiet } = twoFolders();
  await scanner.refresh(['a', 'b']);
  drive.files.delete('two'); // while the token was not valid any more
  drive.failChangesWith410 = true;
  drive.failing.set('b', lost());
  const { trees, problems } = await scanner.refresh(['a', 'b']);
  expect([names(trees[1]), problems]).toEqual([['two'], { b: 'later' }]);
  drive.failing.clear();
  drive.failChangesWith410 = false;
  quiet();
  const next = await scanner.refresh(['a', 'b']);
  expect([names(next.trees[1]), next.problems]).toEqual([[], {}]);
});

test('a failure with nothing to show at all is thrown, and nothing is stored', async () => {
  const { drive, store, scanner } = twoFolders();
  drive.failing.set('a', new DriveApiError(404, 'x'));
  const failure = await scanner.refresh(['a']).catch((e: unknown) => e);
  expect(failure).toBeInstanceOf(NothingReadError);
  expect(failure).toMatchObject({ message: 'x', problems: { a: 'gone' }, cause: expect.any(DriveApiError) });
  expect(store.data.size).toBe(0);
});

test('nor when the only folder was changed for one that can not be scanned', async () => {
  const { drive, store, scanner, quiet } = twoFolders();
  await scanner.refresh(['a']);
  const before = structuredClone(await kept(store));
  quiet();
  vi.spyOn(drive, 'listChildren').mockRejectedValue(lost());
  await expect(scanner.refresh(['b'])).rejects.toThrow('Failed to fetch');
  expect(await kept(store)).toEqual(before);
});

test('changes that fail halfway leave the stored record as it was', async () => {
  const { drive, store, scanner, change } = twoFolders();
  await scanner.refresh(['a', 'b']);
  const before = structuredClone(await kept(store));
  drive.failing.set('unknown', lost());
  drive.add({ id: 'x', name: 'x.m4b', mimeType: AUDIO, parents: ['unknown'] });
  change({ id: 'one', name: 'Uno.m4b' }, { id: 'two', name: 'Dos.epub' }, { id: 'x' });
  await expect(scanner.refresh(['a', 'b'])).rejects.toThrow('Failed to fetch');
  expect(await kept(store)).toEqual(before);
});

test('the trees in the record share no node', async () => {
  const { drive, store, scanner, change } = twoFolders();
  // `sub` is chosen too, and a folder comes into both.
  await scanner.refresh(['a', 'sub']);
  drive.add({ id: 'new', name: 'New', mimeType: FOLDER, parents: ['sub'] });
  drive.add({ id: 'deep', name: 'deep.m4b', mimeType: AUDIO, parents: ['new'] });
  drive.add({ id: 'loose', name: 'loose.m4b', mimeType: AUDIO, parents: ['sub'] });
  change({ id: 'deep' }, { id: 'loose' });
  await scanner.refresh(['a', 'sub']);
  const { trees } = await kept(store);
  const nodes = (n: DriveNode): DriveNode[] => [n, ...(n.children ?? []).flatMap(nodes)];
  const inSub = nodes(trees['sub']!);
  expect(inSub.map((n) => n.id)).toEqual(['sub', 'new', 'deep', 'loose']);
  const inA = nodes(trees['a']!);
  expect(inA.map((n) => n.id)).toEqual(expect.arrayContaining(['new', 'deep', 'loose']));
  expect(inSub.filter((n) => inA.includes(n))).toEqual([]);
});

test('overlapping refreshes follow each other: no tree is lost', async () => {
  const { drive, store, scanner, change } = twoFolders();
  await scanner.refresh(['a']);
  let go!: () => void;
  const held = new Promise<void>((resolve) => (go = resolve));
  const real = drive.listChanges.bind(drive);
  vi.spyOn(drive, 'listChanges').mockImplementationOnce(async (token) => {
    await held;
    return real(token);
  });
  change({ id: 'one', name: 'Uno.m4b' });
  const slow = scanner.refresh(['a']);
  drive.changePages.push({ changes: [], newStartPageToken: 'tok-3' });
  const added = scanner.refresh(['a', 'b']);
  go();
  expect((await slow).trees.map((t) => t.id)).toEqual(['a']);
  expect((await added).trees.map((t) => t.id)).toEqual(['a', 'b']);
  const record = await kept(store);
  expect([Object.keys(record.trees), record.token, record.trees['a']!.children![0]!.name]).toEqual([['a', 'b'], 'tok-3', 'Uno.m4b']);
});

test('one that failed does not stop the next', async () => {
  const { drive, scanner, quiet } = twoFolders();
  await scanner.refresh(['a']);
  vi.spyOn(drive, 'listChanges').mockRejectedValueOnce(lost());
  quiet();
  const results = await Promise.allSettled([scanner.refresh(['a']), scanner.refresh(['a'])]);
  expect(results.map((r) => r.status)).toEqual(['rejected', 'fulfilled']);
});

describe('what a change says of a file', () => {
  const values = (n: DriveNode | undefined) => [n?.size, n?.md5, n?.modifiedTime];

  test.each(['Map.pdf', 'Map.JPG'])('a replaced %s has its new size, md5 and time', async (name) => {
    const { drive, scanner, change, quiet } = twoFolders();
    drive.add({ id: 'map', name, mimeType: 'x/y', parents: ['a'], size: '100', md5: 'map-1' });
    await scanner.refresh(['a', 'b']);
    change({ id: 'map', size: '900', md5: 'map-2', modifiedTime: T2 });
    const { trees, changed } = await scanner.refresh(['a', 'b']);
    expect([values(byId(trees, 'map')), changed]).toEqual([['900', 'map-2', T2], true]);
    quiet();
  });

  test('a replaced EPUB has its new size, md5 and time; audio keeps its own', async () => {
    const { scanner, change, quiet } = twoFolders();
    const before = values(byId((await scanner.refresh(['a', 'b'])).trees, 'one'));
    change({ id: 'two', size: '21', md5: 'two-2', modifiedTime: T2 }, { id: 'one', size: '11', md5: 'one-2', modifiedTime: T2 });
    const { trees, changed } = await scanner.refresh(['a', 'b']);
    expect(values(byId(trees, 'two'))).toEqual(['21', 'two-2', T2]);
    expect(values(byId(trees, 'one'))).toEqual(before);
    expect(changed).toBe(true);
    // The same again is no change.
    change({ id: 'two' });
    expect((await scanner.refresh(['a', 'b'])).changed).toBe(false);
    quiet();
  });

  test.each([['Lone.epub', EPUB], ['Lone.m4b', AUDIO], ['cover.jpg', 'image/jpeg']])(
    "a new shortcut to %s has its target's size, md5 and time",
    async (name, mimeType) => {
      const { drive, scanner, change } = twoFolders();
      await scanner.refresh(['a', 'b']);
      drive.add({ id: 'far', name, mimeType, parents: ['elsewhere'], size: '30', md5: 'far-1', modifiedTime: T2 });
      drive.add({ id: 'sc', name, mimeType: SHORTCUT, parents: ['a'], modifiedTime: '2026-03-03T00:00:00Z', shortcut: { targetId: 'far', targetMimeType: mimeType } });
      change({ id: 'sc' });
      const { trees } = await scanner.refresh(['a', 'b']);
      expect(values(byId(trees, 'far'))).toEqual(['30', 'far-1', T2]);
    },
  );

  test('a target that can not be looked up does not break the refresh', async () => {
    const { drive, store, scanner, change } = twoFolders();
    await scanner.refresh(['a']);
    const shortcut = { mimeType: SHORTCUT, parents: ['a'] };
    // Not to be read at all: left out, as in a scan. No connection just now: listed as far as it is known.
    drive.failing.set('denied', new DriveApiError(403, 'x')).set('lost', lost());
    drive.add({ ...shortcut, id: 'sc-1', name: '1.epub', shortcut: { targetId: 'denied', targetMimeType: EPUB } });
    drive.add({ ...shortcut, id: 'sc-2', name: '2.epub', shortcut: { targetId: 'lost', targetMimeType: EPUB } });
    change({ id: 'sc-1' }, { id: 'sc-2' }, { id: 'one', name: 'Uno.m4b' });
    const { trees } = await scanner.refresh(['a']);
    expect(names(trees[0])).toEqual(['one', 'sub', 'lost']);
    expect(byId(trees, 'one')!.name).toBe('Uno.m4b');
    expect((await kept(store)).token).toBe('tok-2');
  });

  test.each([['2.epub', EPUB], ['2.m4b', AUDIO], ['Cover.JPG', 'image/jpeg'], ['metadata.opf', 'text/xml']])(
    'a target that did not answer (%s) is asked again with each refresh, also without changes',
    async (name, mimeType) => {
      const { drive, scanner, change, quiet } = twoFolders();
      await scanner.refresh(['a']);
      drive.failing.set('lost', lost());
      drive.add({ id: 'lost', name, mimeType, parents: ['elsewhere'], size: '30', md5: 'lost-1', modifiedTime: T2 });
      drive.add({ id: 'sc', name, mimeType: SHORTCUT, parents: ['a'], modifiedTime: '2026-03-03T00:00:00Z', shortcut: { targetId: 'lost', targetMimeType: mimeType } });
      change({ id: 'sc' });
      // The shortcut's own time says nothing of the file.
      expect(values(byId((await scanner.refresh(['a'])).trees, 'lost'))).toEqual([undefined, undefined, '']);
      quiet();
      const still = await scanner.refresh(['a']);
      expect([still.changed, names(still.trees[0])]).toEqual([false, ['one', 'sub', 'lost']]);
      drive.failing.clear();
      quiet();
      const { trees, changed } = await scanner.refresh(['a']);
      expect([changed, values(byId(trees, 'lost'))]).toEqual([true, ['30', 'lost-1', T2]]);
      drive.asked = [];
      quiet();
      expect((await scanner.refresh(['a'])).changed).toBe(false);
      expect(drive.asked).toEqual([]);
    },
  );

  test('a target that Bard has no use for is not asked for again', async () => {
    const { drive, scanner, change, quiet } = twoFolders();
    await scanner.refresh(['a']);
    drive.failing.set('lost', lost());
    drive.add({ id: 'sc', name: 'notes.txt', mimeType: SHORTCUT, parents: ['a'], shortcut: { targetId: 'lost', targetMimeType: 'text/plain' } });
    change({ id: 'sc' });
    await scanner.refresh(['a']);
    drive.asked = [];
    quiet();
    await scanner.refresh(['a']);
    expect(drive.asked).toEqual([]);
  });

  describe('that is there through a shortcut', () => {
    async function withShortcut() {
      const all = twoFolders();
      const { drive, scanner } = all;
      drive.add({ id: 'far', name: 'Far away.epub', mimeType: EPUB, parents: ['elsewhere'], size: '30', md5: 'far-1' });
      drive.add({ id: 'sc', name: 'Far.epub', mimeType: SHORTCUT, parents: ['a'], shortcut: { targetId: 'far', targetMimeType: EPUB } });
      await scanner.refresh(['a']);
      return all;
    }

    test('a changed target gives its values, and leaves name and place', async () => {
      const { scanner, change } = await withShortcut();
      change({ id: 'far', name: 'Renamed.epub', size: '31', md5: 'far-2', modifiedTime: T2 });
      const { trees, changed } = await scanner.refresh(['a']);
      expect(changed).toBe(true);
      expect(byId(trees, 'far')).toMatchObject({ name: 'Far.epub', parentId: 'a', shortcutId: 'sc', size: '31', md5: 'far-2', modifiedTime: T2 });
    });

    test('a changed shortcut gives name and place only', async () => {
      const { scanner, change } = await withShortcut();
      const before = values(byId((await scanner.cached(['a'])).trees, 'far'));
      change({ id: 'sc', name: 'Near.epub', parents: ['sub'], modifiedTime: '2026-03-03T00:00:00Z', md5: 'own' });
      const { trees } = await scanner.refresh(['a']);
      expect(byId(trees, 'far')).toMatchObject({ name: 'Near.epub', parentId: 'sub' });
      expect(values(byId(trees, 'far'))).toEqual(before);
    });

    test('a shortcut in the trash takes it out', async () => {
      const { scanner, change } = await withShortcut();
      change({ id: 'sc', trashed: true });
      expect(names((await scanner.refresh(['a'])).trees[0])).toEqual(['one', 'sub']);
    });
  });

  test('a shortcut to a file that is in the tree itself changes nothing of it', async () => {
    const { drive, scanner, change } = twoFolders();
    const before = byId((await scanner.refresh(['b'])).trees, 'two');
    drive.add({ id: 'deep', name: 'Deep', mimeType: FOLDER, parents: ['b'] });
    drive.add({ id: 'sc', name: 'Other name.epub', mimeType: SHORTCUT, parents: ['deep'], shortcut: { targetId: 'two', targetMimeType: EPUB } });
    change({ id: 'sc' });
    expect(byId((await scanner.refresh(['b'])).trees, 'two')).toEqual(before);
  });
});

describe('a folder that comes into a tree', () => {
  /** `book` with p1 to p3, in `a`. */
  async function withBook() {
    const all = twoFolders();
    all.drive.add({ id: 'book', name: 'Book', mimeType: FOLDER, parents: ['a'] });
    for (const id of ['p1', 'p2', 'p3']) all.drive.add({ id, name: `${id}.mp3`, mimeType: AUDIO, parents: ['book'], size: '5', md5: `${id}-1` });
    await all.scanner.refresh(['a', 'b']);
    return all;
  }
  const count = (tree: DriveNode, id: string): number => (tree.id === id ? 1 : 0) + (tree.children ?? []).reduce((n, c) => n + count(c, id), 0);

  test('has all its files, when the change of one of them comes first', async () => {
    const { scanner, change } = await withBook();
    change({ id: 'p2', name: 'Two.mp3' }, { id: 'book', parents: ['b'] });
    const { trees: [a, b] } = await scanner.refresh(['a', 'b']);
    expect(names(a)).toEqual(['one', 'sub']);
    expect(names(findNode(b!, 'book'))).toEqual(['p1', 'p2', 'p3']);
    expect(findNode(b!, 'p2')!.name).toBe('Two.mp3');
  });

  test('is read from its topmost new folder down', async () => {
    const { drive, scanner, change } = await withBook();
    drive.add({ id: 'series', name: 'Series', mimeType: FOLDER, parents: ['b'] });
    drive.add({ id: 'other', name: 'other.m4b', mimeType: AUDIO, parents: ['series'] });
    change({ id: 'p2', name: 'Two.mp3' }, { id: 'book', parents: ['series'] }, { id: 'series' });
    const { trees: [, b] } = await scanner.refresh(['a', 'b']);
    expect(names(findNode(b!, 'series')).sort()).toEqual(['book', 'other']);
    expect(names(findNode(b!, 'book'))).toEqual(['p1', 'p2', 'p3']);
  });

  test.each([['the files first', ['p1', 'p2', 'new']], ['the folder first', ['new', 'p1', 'p2']]])(
    'files moved into a new folder are there once, with what is known of them: %s',
    async (_, order) => {
      const { drive, scanner, change } = await withBook();
      drive.add({ id: 'new', name: 'New', mimeType: FOLDER, parents: ['a'] });
      drive.add({ id: 'p4', name: 'p4.mp3', mimeType: AUDIO, parents: ['new'] });
      const moved = { parents: ['new'], md5: 'tagged' };
      const files: Record<string, Partial<FakeFile>> = { p1: moved, p2: { ...moved, name: 'Two.mp3' }, new: {} };
      for (const id of order) drive.add({ ...drive.files.get(id)!, ...files[id] });
      change(...order.map((id) => ({ id })));
      const { trees: [a] } = await scanner.refresh(['a', 'b']);
      expect(names(findNode(a!, 'new')).sort()).toEqual(['p1', 'p2', 'p4']);
      expect(names(findNode(a!, 'book'))).toEqual(['p3']);
      expect(['p1', 'p2', 'new'].map((id) => count(a!, id))).toEqual([1, 1, 1]);
      // Audio keeps the md5 of its scan: its index entry hangs on it.
      expect(findNode(a!, 'p2')).toMatchObject({ name: 'Two.mp3', parentId: 'new', md5: 'p2-1' });
    },
  );

  test('a folder moved into a new one keeps what is in it', async () => {
    const { drive, scanner, change } = await withBook();
    drive.add({ id: 'new', name: 'New', mimeType: FOLDER, parents: ['a'] });
    change({ id: 'book', parents: ['new'] }, { id: 'new' });
    const { trees: [a] } = await scanner.refresh(['a', 'b']);
    expect(names(a)).toEqual(['one', 'sub', 'new']);
    expect(names(findNode(a!, 'new'))).toEqual(['book']);
    expect(names(findNode(a!, 'book'))).toEqual(['p1', 'p2', 'p3']);
  });

  test('a shortcut in it to a file that is there already is left out', async () => {
    const { drive, scanner, change } = await withBook();
    drive.add({ id: 'new', name: 'New', mimeType: FOLDER, parents: ['a'] });
    drive.add({ id: 'sc', name: 'Again.mp3', mimeType: SHORTCUT, parents: ['new'], shortcut: { targetId: 'p1', targetMimeType: AUDIO } });
    change({ id: 'new' });
    const { trees: [a] } = await scanner.refresh(['a', 'b']);
    expect([names(findNode(a!, 'new')), names(findNode(a!, 'book'))]).toEqual([[], ['p1', 'p2', 'p3']]);
  });

  test('nothing is stored when it can not be listed', async () => {
    const { drive, store, scanner, change, quiet } = await withBook();
    const before = structuredClone(await kept(store));
    change({ id: 'p2', name: 'Two.mp3' }, { id: 'book', parents: ['b'] });
    const page = structuredClone(drive.changePages[0]!);
    drive.failing.set('book', lost());
    await expect(scanner.refresh(['a', 'b'])).rejects.toThrow('Failed to fetch');
    expect(await kept(store)).toEqual(before);
    drive.failing.clear();
    drive.changePages.push(page);
    expect(names(findNode((await scanner.refresh(['a', 'b'])).trees[1]!, 'book'))).toEqual(['p1', 'p2', 'p3']);
    quiet();
  });
});

describe('Bard is closed during the first scan of a new folder', () => {
  test('the other folders have their changes, and the new one is scanned next time', async () => {
    const { drive, store, scanner, change, quiet } = twoFolders();
    await scanner.refresh(['a']);
    change({ id: 'one', name: 'Uno.m4b' });
    let listing = false;
    const real = drive.listChildren.bind(drive);
    vi.spyOn(drive, 'listChildren').mockImplementation((id) => {
      listing = true;
      return id === 'b' ? new Promise(() => {}) : real(id);
    });
    void scanner.refresh(['a', 'b']);
    await vi.waitFor(() => expect(listing).toBe(true));
    const record = await kept(store);
    expect([record.token, Object.keys(record.trees), findNode(record.trees['a']!, 'one')!.name, record.gone]).toEqual(['tok-2', ['a'], 'Uno.m4b', []]);
    vi.mocked(drive.listChildren).mockImplementation(real);
    quiet();
    const next = await new LibraryScanner(drive, store).refresh(['a', 'b']);
    expect(next.trees.map(names)).toEqual([['one', 'sub'], ['two']]);
  });

  test('so is one that was removed and is there again', async () => {
    const { drive, store, scanner } = twoFolders();
    await scanner.refresh(['a', 'b']);
    const list = vi.spyOn(drive, 'listChildren').mockImplementation(() => new Promise(() => {}));
    drive.changePages.push({ changes: [{ fileId: 'b', removed: true }], newStartPageToken: 'tok-2' });
    void scanner.refresh(['a', 'b']);
    await vi.waitFor(() => expect(list).toHaveBeenCalled());
    expect(await kept(store)).toMatchObject({ token: 'tok-2', gone: ['b'] });
  });

  test('a folder that is back, and has a tree from before, is scanned next time too', async () => {
    const { drive, store, scanner, quiet } = twoFolders();
    await scanner.refresh(['a', 'b']);
    drive.failing.set('b', new DriveApiError(404, 'x'));
    drive.changePages.push({ changes: [{ fileId: 'b', removed: true }], newStartPageToken: 'tok-2' });
    await scanner.refresh(['a', 'b']);
    drive.failing.clear();
    const list = vi.spyOn(drive, 'listChildren').mockImplementation(() => new Promise(() => {}));
    drive.changePages.push({ changes: [], newStartPageToken: 'tok-3' });
    void scanner.refresh(['a', 'b']);
    await vi.waitFor(() => expect(list).toHaveBeenCalled());
    expect(await kept(store)).toMatchObject({ token: 'tok-3', gone: ['b'] });
    list.mockRestore();
    quiet();
    expect((await new LibraryScanner(drive, store).refresh(['a', 'b'])).old).toEqual([]);
  });
});

test('a chosen folder that is renamed has its new name', async () => {
  const { scanner, change } = twoFolders();
  await scanner.refresh(['a', 'b']);
  change({ id: 'b', name: 'Books to read' });
  const { trees, changed } = await scanner.refresh(['a', 'b']);
  expect([trees.map((t) => t.name), names(trees[1]), changed]).toEqual([['Audiobooks', 'Books to read'], ['two'], true]);
});

test('clear waits for a refresh that runs, and leaves nothing', async () => {
  const { drive, store, scanner, quiet } = twoFolders();
  await scanner.refresh(['a']);
  let go!: () => void;
  const held = new Promise<void>((resolve) => (go = resolve));
  const real = drive.listChanges.bind(drive);
  vi.spyOn(drive, 'listChanges').mockImplementationOnce(async (token) => {
    await held;
    return real(token);
  });
  quiet();
  const running = scanner.refresh(['a']);
  const clearing = scanner.clear();
  go();
  await Promise.all([running, clearing]);
  expect(store.data.size).toBe(0);
  drive.asked = [];
  await scanner.refresh(['a']);
  expect(drive.asked).toEqual(['get a', 'list a', 'list sub']);
});

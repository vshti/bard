import { expect, test } from 'vitest';
import {
  DriveApiError,
  DriveClient,
  SyncTokenGoneError,
} from '../../../src/core/drive/driveClient';
import type { DriveNode } from '../../../src/core/types';
import type { KeyValueStore } from '../../../src/platform/types';
import {
  LibraryScanner,
  TREE_KEY,
  TOKEN_KEY,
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
  order: string[] = [];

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
    return [...this.files.values()]
      .filter((f) => f.parents.includes(folderId) && !f.trashed)
      .map((f) => this.toNode(f));
  }

  override async getFile(id: string): Promise<DriveNode> {
    this.order.push('getFile');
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

test('fullScan builds the nested tree and caches it with the start token', async () => {
  const drive = library();
  const store = new MemoryStore();
  const scanner = new LibraryScanner(drive, store);
  const progress: number[] = [];
  const root = await scanner.fullScan('root', (n) => progress.push(n));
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
  const cached = await store.get<DriveNode>(TREE_KEY);
  expect(cached?.id).toBe('root');
  expect(cached?.children?.find((c) => c.id === 'dcc')?.children?.[0].name).toBe(
    'The Way of Kings.m4b',
  );
  expect(await store.get<string>(TOKEN_KEY)).toBe('start-token-1');
});

test('refresh renames a file in place, keeping its id', async () => {
  const drive = library();
  const store = new MemoryStore();
  const scanner = new LibraryScanner(drive, store);
  await scanner.fullScan('root');
  drive.changePages.push({
    changes: [
      {
        fileId: 'wok',
        file: { id: 'wok', name: 'Words of Radiance.m4b', mimeType: AUDIO, parents: ['dcc'] },
      },
    ],
    newStartPageToken: 'tok-2',
  });
  const { tree, changed } = await scanner.refresh('root');
  expect(changed).toBe(true);
  const dcc = tree.children!.find((c) => c.id === 'dcc')!;
  const wok = dcc.children!.find((c) => c.id === 'wok');
  expect(wok?.name).toBe('Words of Radiance.m4b');
  expect(await store.get<string>(TOKEN_KEY)).toBe('tok-2');
});

test('refresh moves a part to another folder and updates parentId', async () => {
  const drive = library();
  const store = new MemoryStore();
  const scanner = new LibraryScanner(drive, store);
  await scanner.fullScan('root');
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
  const { tree, changed } = await scanner.refresh('root');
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
  await scanner.fullScan('root');
  // removed: true (Review Focus 2)
  drive.changePages.push({
    changes: [{ fileId: 'wok', removed: true }],
    newStartPageToken: 'tok-2',
  });
  const r1 = await scanner.refresh('root');
  expect(r1.changed).toBe(true);
  const dcc = r1.tree.children!.find((c) => c.id === 'dcc')!;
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
  const r2 = await scanner.refresh('root');
  expect(r2.changed).toBe(true);
  const sl = r2.tree.children!.find((c) => c.id === 'stormlight')!;
  expect(sl.children).toEqual([]);
});

test('refresh ignores changes outside the root', async () => {
  const drive = library();
  const store = new MemoryStore();
  const scanner = new LibraryScanner(drive, store);
  await scanner.fullScan('root');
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
  const { tree, changed } = await scanner.refresh('root');
  expect(changed).toBe(false);
  expect(tree.children!.some((c) => c.id === 'elsewhere')).toBe(false);
});

test('refresh inserts new files, walking up for unknown parents', async () => {
  const drive = library();
  const store = new MemoryStore();
  const scanner = new LibraryScanner(drive, store);
  await scanner.fullScan('root');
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
  const { tree, changed } = await scanner.refresh('root');
  expect(changed).toBe(true);
  const dcc = tree.children!.find((c) => c.id === 'dcc')!;
  expect(dcc.children!.some((c) => c.id === 'newbook')).toBe(true);
  // walk-up inserted the path: root → newfolder → sky
  const sky = tree.children!.find((c) => c.id === 'newfolder');
  expect(sky).toBeDefined();
  expect(sky!.children!.map((c) => c.id)).toEqual(['sky']);
  expect(sky!.children![0].parentId).toBe('newfolder');
});

test('refresh falls back to fullScan when no changes token is cached', async () => {
  const drive = library();
  const store = new MemoryStore();
  const scanner = new LibraryScanner(drive, store);
  const { tree, changed } = await scanner.refresh('root');
  expect(drive.order).not.toContain('listChanges');
  expect(changed).toBe(true);
  expect(tree.children?.map((c) => c.id)).toEqual(['dcc', 'stormlight']);
});

test('refresh falls back to fullScan when the sync token is gone (410)', async () => {
  const drive = library();
  const store = new MemoryStore();
  const scanner = new LibraryScanner(drive, store);
  await scanner.fullScan('root');
  drive.failChangesWith410 = true;
  const { tree, changed } = await scanner.refresh('root');
  expect(changed).toBe(true);
  expect(tree.children?.map((c) => c.id)).toEqual(['dcc', 'stormlight']);
  // the fallback scan refreshed the stored token
  expect(await store.get<string>(TOKEN_KEY)).toBe('start-token-1');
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
  const tree = await new LibraryScanner(drive, new MemoryStore()).fullScan('root');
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
  const tree = await new LibraryScanner(drive, new MemoryStore()).fullScan('root');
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
  await scanner.fullScan('root');
  // The target folder itself changes (its real parent is outside the root), and gains a book.
  drive.changePages.push({
    changes: [
      { fileId: 'mistborn', file: { id: 'mistborn', name: 'Mistborn', mimeType: FOLDER, parents: ['elsewhere'], modifiedTime: '2026-02-01T00:00:00Z' } },
      { fileId: 'woa', file: { id: 'woa', name: 'The Well of Ascension.m4b', mimeType: AUDIO, parents: ['mistborn'] } },
    ],
    newStartPageToken: 't2',
  });
  const { tree } = await scanner.refresh('root');
  expect(findNode(tree, 'mistborn')?.children?.map((c) => c.id)).toEqual(['woa']);
  // Removing the shortcut removes the folder from the library.
  drive.changePages.push({ changes: [{ fileId: 'sc-m', removed: true }], newStartPageToken: 't3' });
  const after = await scanner.refresh('root');
  expect(findNode(after.tree, 'mistborn')).toBeUndefined();
});

test('a folder shortcut added after setup arrives with its contents (final review)', async () => {
  const drive = library();
  drive.add({ id: 'elsewhere', name: 'Elsewhere', mimeType: FOLDER, parents: [] });
  drive.add({ id: 'mistborn', name: 'Mistborn', mimeType: FOLDER, parents: ['elsewhere'] });
  drive.add({ id: 'fe', name: 'The Final Empire.m4b', mimeType: AUDIO, parents: ['mistborn'], size: '500' });
  const scanner = new LibraryScanner(drive, new MemoryStore());
  await scanner.fullScan('root');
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
  const { tree, changed } = await scanner.refresh('root');
  expect(changed).toBe(true);
  expect(findNode(tree, 'mistborn')?.children?.map((c) => c.id)).toEqual(['fe']);
});

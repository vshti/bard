/**
 * Shared library index (plan Task 9 + Addenda A6/A8).
 *
 * `probe` is mocked so the tests can count calls and script results; the
 * DriveClient is faked for sidecar reads and cover fetches. The in-memory
 * AppDataStore/KeyValueStore follow the sync engine test pattern.
 */
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { DriveApiError, DriveClient } from '../../../src/core/drive/driveClient';
import type { Book, DriveNode } from '../../../src/core/types';
import type { KeyValueStore } from '../../../src/platform/types';
import type { AppDataStore } from '../../../src/core/sync/syncEngine';
import { probe, type ProbeResult } from '../../../src/core/media/probe';
import { CoverCache } from '../../../src/core/library/covers';
import { LibraryIndex, partsKeyOf, type IndexEntry } from '../../../src/core/library/index';

vi.mock('../../../src/core/media/probe', () => ({
  probe: vi.fn(),
}));

const probeMock = vi.mocked(probe);

function defaultProbeResult(): ProbeResult {
  return { durationMs: 60_000, chapters: [], tags: {} };
}

beforeEach(() => {
  probeMock.mockReset();
  probeMock.mockImplementation(async () => defaultProbeResult());
});

class MemoryAppDataStore implements AppDataStore {
  readonly files = new Map<string, { text: string; version: string }>();
  private counter = 0;

  async get(name: string): Promise<{ text: string; version: string } | null> {
    const file = this.files.get(name);
    return file ? { ...file } : null;
  }
  async put(name: string, text: string): Promise<{ version: string }> {
    const version = new Date(1_700_000_000_000 + ++this.counter * 1000).toISOString();
    this.files.set(name, { text, version });
    return { version };
  }
  async del(name: string): Promise<void> {
    this.files.delete(name);
  }
  async list(prefix: string): Promise<Array<{ name: string; version: string }>> {
    return [...this.files.entries()]
      .filter(([name]) => name.startsWith(prefix))
      .map(([name, file]) => ({ name, version: file.version }));
  }
}

class MemoryKeyValueStore implements KeyValueStore {
  readonly map = new Map<string, unknown>();
  async get<T>(key: string): Promise<T | undefined> {
    return this.map.get(key) as T | undefined;
  }
  async set<T>(key: string, v: T): Promise<void> {
    this.map.set(key, v);
  }
  async del(key: string): Promise<void> {
    this.map.delete(key);
  }
  async keys(prefix: string): Promise<string[]> {
    return [...this.map.keys()].filter((k) => k.startsWith(prefix));
  }
}

/**
 * In-memory Drive for sidecar text, cover metadata and cover bytes. The
 * index's constructor takes the concrete class, so the fake extends it.
 */
class FakeDrive extends DriveClient {
  readonly texts = new Map<string, string>();
  readonly files = new Map<string, { size: number; mimeType: string }>();
  readonly ranges = new Map<string, Uint8Array>();
  readonly readRangeCalls: Array<{ id: string; offset: number; length: number }> = [];

  constructor() {
    super({ getToken: async () => 'fake-token' });
  }

  override async readText(id: string): Promise<string> {
    const text = this.texts.get(id);
    if (text === undefined) throw new DriveApiError(404, `sidecar ${id} not found`);
    return text;
  }

  override async getFile(id: string): Promise<DriveNode> {
    const f = this.files.get(id);
    if (!f) throw new DriveApiError(404, `file ${id} not found`);
    return {
      id,
      name: id,
      mimeType: f.mimeType,
      isFolder: false,
      size: String(f.size),
      modifiedTime: '2026-01-01T00:00:00Z',
      parentId: null,
    };
  }

  override async readRange(id: string, offset: number, length: number): Promise<Uint8Array> {
    this.readRangeCalls.push({ id, offset, length });
    const data = this.ranges.get(id);
    if (!data) throw new DriveApiError(404, `file ${id} not found`);
    return data.subarray(offset, offset + length);
  }
}

function makeBook(overrides: Partial<Book> = {}): Book {
  return {
    id: 'book-1',
    kind: 'folder',
    title: 'The Final Empire',
    parts: [
      { fileId: 'p1', name: 'part1.m4b', ext: 'm4b', size: 8_000, md5: 'aaa', modifiedTime: '2026-01-01T00:00:00Z' },
    ],
    seriesId: null,
    seriesIndex: null,
    sidecars: {},
    ...overrides,
  };
}

test('ensure on a new book probes each part and stores the entry', async () => {
  const book = makeBook({
    parts: [
      { fileId: 'p1', name: 'a.m4b', ext: 'm4b', size: 8_000, md5: 'aaa', modifiedTime: 't1' },
      { fileId: 'p2', name: 'b.mp3', ext: 'mp3', size: 16_000, md5: 'bbb', modifiedTime: 't2' },
    ],
  });
  const index = new LibraryIndex(new MemoryAppDataStore(), new MemoryKeyValueStore(), new FakeDrive());

  const entry = await index.ensure(book);

  expect(probeMock).toHaveBeenCalledTimes(2);
  expect(probeMock.mock.calls.map(([, ext]) => ext)).toEqual(['m4b', 'mp3']);
  expect(entry.bookId).toBe(book.id);
  expect(entry.partsKey).toBe(partsKeyOf(book));
  expect(entry.parts).toEqual([
    { fileId: 'p1', durationMs: 60_000 },
    { fileId: 'p2', durationMs: 60_000 },
  ]);
  // No sidecars and no tags: the folder name is the title; chapterless
  // multi-part books get "Part N" chapters (Task 7 rules).
  expect(entry.meta.title).toBe('The Final Empire');
  expect(entry.chapters).toEqual([
    { title: 'Part 1', startMs: 0 },
    { title: 'Part 2', startMs: 60_000 },
  ]);
  expect(entry.durationEstimated).toBeUndefined();
  expect(index.entry(book)).toBe(entry);
});

test('a second ensure with an unchanged partsKey makes no probe calls', async () => {
  const book = makeBook();
  const index = new LibraryIndex(new MemoryAppDataStore(), new MemoryKeyValueStore(), new FakeDrive());

  const first = await index.ensure(book);
  probeMock.mockClear();
  const second = await index.ensure(book);

  expect(probeMock).not.toHaveBeenCalled();
  expect(second).toBe(first);
});

test('a changed md5 triggers a re-probe', async () => {
  const book = makeBook();
  const index = new LibraryIndex(new MemoryAppDataStore(), new MemoryKeyValueStore(), new FakeDrive());

  await index.ensure(book);
  probeMock.mockClear();
  const changed = makeBook({
    parts: [{ ...book.parts[0], md5: 'zzz' }],
  });
  const entry = await index.ensure(changed);

  expect(probeMock).toHaveBeenCalledTimes(1);
  expect(entry.partsKey).toBe(partsKeyOf(changed));
  expect(entry.partsKey).not.toBe(partsKeyOf(book));
});

test('concurrent ensures for the same book probe once', async () => {
  const book = makeBook();
  const index = new LibraryIndex(new MemoryAppDataStore(), new MemoryKeyValueStore(), new FakeDrive());

  const [a, b] = await Promise.all([index.ensure(book), index.ensure(book)]);

  expect(probeMock).toHaveBeenCalledTimes(1);
  expect(a).toBe(b);
});

test('save then load on a fresh instance returns the entry without probing', async () => {
  const remote = new MemoryAppDataStore();
  const book = makeBook();
  const indexA = new LibraryIndex(remote, new MemoryKeyValueStore(), new FakeDrive());
  const entry = await indexA.ensure(book);
  await indexA.save();

  probeMock.mockClear();
  const indexB = new LibraryIndex(remote, new MemoryKeyValueStore(), new FakeDrive());
  await indexB.load();

  const loaded = indexB.entry(book);
  expect(loaded).toBeDefined();
  expect(loaded!.parts).toEqual(entry.parts);
  expect(loaded!.meta.title).toBe(entry.meta.title);
  expect(loaded!.partsKey).toBe(entry.partsKey);
  expect(probeMock).not.toHaveBeenCalled();

  const raw = remote.files.get('library-index.json');
  expect(raw).toBeDefined();
  expect(JSON.parse(raw!.text).schemaVersion).toBe(1);
});

test('sidecar JSON metadata wins over OPF, OPF over embedded tags', async () => {
  const drive = new FakeDrive();
  drive.texts.set(
    'sidecar-1',
    JSON.stringify({ title: 'Sidecar Title', authors: ['Brandon Sanderson'] }),
  );
  drive.texts.set(
    'opf-1',
    `<package xmlns="http://www.idpf.org/2007/opf">
       <metadata><dc:title xmlns:dc="http://purl.org/dc/elements/1.1/">OPF Title</dc:title></metadata>
     </package>`,
  );
  probeMock.mockImplementation(async () => ({
    durationMs: 60_000,
    chapters: [],
    tags: { title: 'Tag Title', author: 'Tag Author' },
  }));
  const index = new LibraryIndex(new MemoryAppDataStore(), new MemoryKeyValueStore(), drive);

  const withJson = await index.ensure(makeBook({ id: 'b1', sidecars: { metadataJson: 'sidecar-1', opf: 'opf-1' } }));
  expect(withJson.meta.title).toBe('Sidecar Title');
  expect(withJson.meta.author).toBe('Brandon Sanderson');

  const withOpfOnly = await index.ensure(makeBook({ id: 'b2', sidecars: { opf: 'opf-1' } }));
  expect(withOpfOnly.meta.title).toBe('OPF Title');
});

test('a broken sidecar falls back to tags, then to the folder name', async () => {
  const drive = new FakeDrive();
  drive.texts.set('bad-1', '{not json at all');
  const index = new LibraryIndex(new MemoryAppDataStore(), new MemoryKeyValueStore(), drive);

  probeMock.mockImplementation(async () => ({ durationMs: 60_000, chapters: [], tags: { title: 'Tag Title' } }));
  const withTags = await index.ensure(makeBook({ id: 'b1', title: 'Folder One', sidecars: { metadataJson: 'bad-1' } }));
  expect(withTags.meta.title).toBe('Tag Title');

  probeMock.mockImplementation(async () => ({ durationMs: 60_000, chapters: [], tags: {} }));
  const withoutTags = await index.ensure(makeBook({ id: 'b2', title: 'Folder Two', sidecars: { metadataJson: 'bad-1' } }));
  expect(withoutTags.meta.title).toBe('Folder Two');
});

test('a missing probed duration is estimated from size and flagged (A6)', async () => {
  probeMock.mockImplementation(async () => ({ durationMs: null, chapters: [], tags: {} }));
  const book = makeBook();
  const index = new LibraryIndex(new MemoryAppDataStore(), new MemoryKeyValueStore(), new FakeDrive());

  const entry = await index.ensure(book);

  // 8000 bytes × 8 / 64000 bits-per-second × 1000 = 1000 ms — never 0.
  expect(entry.parts[0].durationMs).toBe(1_000);
  expect(entry.durationEstimated).toBe(true);
  expect(entry.meta.durationMs).toBe(1_000);
});

test('a book whose files could not be read is not kept, so it is read later (plan 1.6 Task 3)', async () => {
  const book = makeBook();
  const local = new MemoryKeyValueStore();
  const drive = new FakeDrive();
  // As the real probe does: it reads, and swallows what goes wrong.
  probeMock.mockImplementation(async (reader) => {
    try {
      await reader.read(0, 10);
      return defaultProbeResult();
    } catch {
      return { durationMs: null, chapters: [], tags: {} };
    }
  });
  const index = new LibraryIndex(new MemoryAppDataStore(), local, drive);
  const readRange = vi.spyOn(drive, 'readRange').mockRejectedValue(new TypeError('Failed to fetch'));
  const offline = await index.ensure(book);
  expect(offline).toMatchObject({ unread: true, durationEstimated: true }); // enough to play a download
  expect(index.entry(book)).toBeUndefined();

  readRange.mockResolvedValue(new Uint8Array(10));
  const entry = await index.ensure(book);
  expect(entry.unread).toBeUndefined();
  expect(entry.parts[0].durationMs).toBe(60_000);
  expect(index.entry(book)).toBe(entry);

  // Drive's own "no" is an answer: asking again would not help.
  readRange.mockRejectedValue(new DriveApiError(404, 'gone'));
  const gone = makeBook({ id: 'book-2' });
  expect((await index.ensure(gone)).unread).toBeUndefined();
  expect(index.entry(gone)).toBeDefined();
});

describe('a guess a book was opened with (plan 1.6 Task 3)', () => {
  /** A device: `online` decides whether the audio can be read. */
  function setup(remote = new MemoryAppDataStore(), local = new MemoryKeyValueStore()) {
    const drive = new FakeDrive();
    const net = { online: false, wait: Promise.resolve() };
    vi.spyOn(drive, 'readRange').mockImplementation(async () => {
      const { online } = net;
      await net.wait;
      if (!online) throw new TypeError('Failed to fetch');
      return new Uint8Array(10);
    });
    probeMock.mockImplementation(async (reader) => {
      try {
        await reader.read(0, 10);
        return defaultProbeResult();
      } catch {
        return { durationMs: null, chapters: [], tags: {} };
      }
    });
    const start = (): LibraryIndex => new LibraryIndex(remote, local, drive);
    return { remote, local, net, start };
  }
  const book = makeBook();
  const inDrive = (remote: MemoryAppDataStore): Record<string, IndexEntry> =>
    (JSON.parse(remote.files.get('library-index.json')!.text) as { entries: Record<string, IndexEntry> }).entries;

  test('stays from then on, also after a restart and a cleared cache', async () => {
    const { local, net, start } = setup();
    const index = start();
    const kept = await index.keep(await index.ensure(book));
    expect(kept.unread).toBeUndefined();
    net.online = true;
    expect(await index.ensure(book)).toEqual(kept);

    await local.del('library-index');
    const offline = start();
    await offline.loadLocal();
    expect(await offline.ensure(book)).toEqual(kept);
    const online = start();
    await online.load();
    expect(await online.ensure(book)).toEqual(kept);
  });

  test('wins over a read that was under way when it was opened', async () => {
    const { net, start } = setup();
    const index = start();
    const guess = await index.ensure(book);
    net.online = true;
    let go!: () => void;
    net.wait = new Promise((r) => (go = r));
    const reading = index.ensure(book);
    const kept = await index.keep(guess);
    go();
    expect(await reading).toEqual(kept);
    expect(await index.ensure(book)).toEqual(kept);
  });

  test('but the book opens as read when a read ended first', async () => {
    const { net, start } = setup();
    const index = start();
    const guess = await index.ensure(book);
    net.online = true;
    const read = await index.ensure(book);
    expect(await index.keep(guess)).toBe(read);
    expect(await index.keep(read)).toBe(read);
  });

  test("wins here over another device's reading, which stays in Drive", async () => {
    const { remote, net, start } = setup();
    const other = setup(remote);
    other.net.online = true;
    const theirs = other.start();
    const read = await theirs.ensure(book);
    await theirs.save();

    const index = start();
    const kept = await index.keep(await index.ensure(book));
    expect(kept.parts[0].durationMs).not.toBe(read.parts[0].durationMs);
    net.online = true;
    await index.load();
    expect(await index.ensure(book)).toEqual(kept);
    await index.save();
    expect(inDrive(remote)[book.id]).toEqual(read);
  });

  test('goes to Drive when nobody has read the book', async () => {
    const { remote, start } = setup();
    remote.files.set('library-index.json', { text: '{"schemaVersion":1,"entries":{}}', version: 'v' });
    const first = start();
    const kept = await first.keep(await first.ensure(book));
    vi.useFakeTimers();
    try {
      await start().load();
      await vi.advanceTimersByTimeAsync(5_000);
    } finally {
      vi.useRealTimers();
    }
    expect(inDrive(remote)[book.id]).toEqual(kept);
  });

  test('gives way when the files themselves change', async () => {
    const { local, net, start } = setup();
    const index = start();
    await index.keep(await index.ensure(book));
    net.online = true;
    const changed = makeBook({ parts: [{ ...book.parts[0], md5: 'new' }] });
    const read = await index.ensure(changed);
    expect(read.parts[0].durationMs).toBe(60_000);
    await index.save();
    expect(await local.keys('bard-kept')).toEqual([]);
    const later = start();
    await later.load();
    expect(await later.ensure(changed)).toEqual(read);
  });
});

test('probe cover art is uploaded once and recorded on the entry (A8)', async () => {
  const coverBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
  probeMock.mockImplementation(async () => ({
    durationMs: 60_000,
    chapters: [],
    tags: {},
    cover: { mime: 'image/jpeg', data: coverBytes },
  }));
  const remote = new MemoryAppDataStore();
  const index = new LibraryIndex(remote, new MemoryKeyValueStore(), new FakeDrive());

  const entry = await index.ensure(makeBook());

  expect(entry.embeddedCover).toBe(true);
  expect(entry.coverAppDataName).toBe('covers/book-1.jpg');
  const uploaded = remote.files.get('covers/book-1.jpg');
  expect(uploaded).toBeDefined();
  expect(atob(uploaded!.text)).toBe(String.fromCharCode(...coverBytes));
});

test('CoverCache serves a sidecar cover through Drive and caches it', async () => {
  const drive = new FakeDrive();
  drive.files.set('cover-1', { size: 4, mimeType: 'image/png' });
  drive.ranges.set('cover-1', new Uint8Array([1, 2, 3, 4]));
  const covers = new CoverCache(drive, new MemoryAppDataStore(), new MemoryKeyValueStore());
  const entry: IndexEntry = {
    bookId: 'book-9',
    partsKey: 'k',
    meta: { title: 'T' },
    parts: [],
    chapters: [],
    coverFileId: 'cover-1',
  };

  const blob = await covers.getCover(entry);
  expect(blob).not.toBeNull();
  expect(blob!.size).toBe(4);
  expect(drive.readRangeCalls).toEqual([{ id: 'cover-1', offset: 0, length: 4 }]);

  // The second call is served from the local cache.
  await covers.getCover(entry);
  expect(drive.readRangeCalls).toHaveLength(1);
});

test('CoverCache falls back to the uploaded embedded art and exposes object URLs', async () => {
  const remote = new MemoryAppDataStore();
  const local = new MemoryKeyValueStore();
  const covers = new CoverCache(new FakeDrive(), remote, local);
  await remote.put('covers/book-9.jpg', btoa(String.fromCharCode(7, 7, 7)));
  const entry: IndexEntry = {
    bookId: 'book-9',
    partsKey: 'k',
    meta: { title: 'T' },
    parts: [],
    chapters: [],
    embeddedCover: true,
    coverAppDataName: 'covers/book-9.jpg',
  };

  const blob = await covers.getCover(entry);
  expect(blob).not.toBeNull();
  expect(blob!.size).toBe(3);

  expect(await covers.getCoverUrl('book-9')).toBeTruthy();
  expect(await covers.getCoverUrl('missing')).toBeNull();
});
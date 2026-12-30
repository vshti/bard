/**
 * Shared library index (plan Task 9 + Addenda A6/A8).
 *
 * `probe` is mocked so the tests can count calls and script results; the
 * DriveClient is faked for sidecar reads and cover fetches. The in-memory
 * AppDataStore/KeyValueStore follow the sync engine test pattern.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { DriveApiError, DriveClient, RangeNotHonouredError } from '../../../src/core/drive/driveClient';
import type { Book, DriveNode } from '../../../src/core/types';
import type { KeyValueStore } from '../../../src/platform/types';
import type { AppDataStore } from '../../../src/core/sync/syncEngine';
import { probe, type ProbeResult } from '../../../src/core/media/probe';
import { CoverCache } from '../../../src/core/library/covers';
import { headFrame, joined, mp3Of } from '../../fixtures/mp3';
import { LibraryIndex, needsMeasuring, partsKeyOf, type IndexEntry } from '../../../src/core/library/index';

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

test('an audio file of unknown size is a guess, which stays here until its size is known', async () => {
  const unknown = makeBook({ parts: [{ fileId: 'p1', name: 'a.m4b', ext: 'm4b', size: 0, sizeUnknown: true, modifiedTime: '' }] });
  const remote = new MemoryAppDataStore();
  const index = new LibraryIndex(remote, new MemoryKeyValueStore(), new FakeDrive());
  probeMock.mockResolvedValueOnce({ durationMs: null, chapters: [], tags: {} });
  expect(await index.ensure(unknown)).toMatchObject({ unread: true });
  await index.save();
  expect(remote.files.size).toBe(0);
  const known = await index.ensure(makeBook());
  expect(known.parts[0]!.durationMs).toBe(60_000);
  await index.save();
  expect(remote.files.get('library-index.json')!.text).toContain('60000');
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

describe('MP3s that an older Bard believed', () => {
  const mp3 = (fileId: string, size: number) => ({ fileId, name: `${fileId}.mp3`, ext: 'mp3' as const, size, md5: fileId, modifiedTime: 't' });

  /** An entry as it was made then, and the files as they are. */
  async function setup(...files: Uint8Array[]) {
    const remote = new MemoryAppDataStore();
    const drive = new FakeDrive();
    const book = makeBook({ parts: files.map((data, i) => mp3(`m${i}`, data.length)) });
    files.forEach((data, i) => drive.ranges.set(`m${i}`, data));
    const index = new LibraryIndex(remote, new MemoryKeyValueStore(), drive);
    const { measured: _, ...old } = await index.ensure(book);
    remote.files.set('library-index.json', { version: 'v', text: JSON.stringify({ schemaVersion: 1, entries: { [book.id]: old } }) });
    const next = new LibraryIndex(remote, new MemoryKeyValueStore(), drive);
    await next.load();
    probeMock.mockClear();
    return { book, drive, remote, index: next, old: next.entry(book)! };
  }

  test('one that is right is only marked, and not asked again', async () => {
    const { book, drive, index, old } = await setup(mp3Of([60, 64]), joined([headFrame(64, 'Xing'), mp3Of([60, 64])]));
    expect(needsMeasuring(old, book)).toBe(true);
    const entry = await index.ensureRead(book);
    expect(entry).toEqual({ ...old, measured: true });
    expect(probeMock).not.toHaveBeenCalled();
    const reads = drive.readRangeCalls.length;
    expect(await index.ensureRead(book)).toBe(entry);
    expect(drive.readRangeCalls).toHaveLength(reads);
  });

  test('one of another length has the book read again', async () => {
    const { book, index, old } = await setup(mp3Of([60, 32], [60, 128]));
    const uneven = { durationMs: 120_000, guessMs: 300_000, at: [0.1] };
    probeMock.mockImplementation(async () => ({ durationMs: 120_000, chapters: [], tags: {}, uneven }));
    const entry = await index.ensureRead(book);
    // Where it plays now, places go by the guess: what was measured counts from the next opening on.
    expect(entry).toMatchObject({ measured: true, parts: old.parts, next: { parts: [{ fileId: 'm0', durationMs: 120_000, uneven }] } });
    expect(await index.ensureRead(book)).toBe(entry);
    const opened = index.opening(entry);
    expect(opened).toMatchObject({ measured: true, parts: [{ fileId: 'm0', durationMs: 120_000, uneven, since: expect.any(String) }] });
    expect(opened.next).toBeUndefined();
    expect(index.entry(book)).toBe(opened);
    expect(index.opening(opened)).toBe(opened);
  });

  test('what was measured, and since when, stays with other files beside it and with an older Bard', async () => {
    const { book, drive, remote, index } = await setup(mp3Of([60, 32], [60, 128]));
    const uneven = { durationMs: 120_000, guessMs: 300_000, at: [0.1] };
    probeMock.mockImplementation(async () => ({ durationMs: 120_000, chapters: [], tags: {}, uneven }));
    const { since } = index.opening(await index.ensureRead(book)).parts[0]!;
    const old = { ...index.entry(book)!, measured: undefined, parts: [{ fileId: 'm0', durationMs: 300_000 }] };
    await index.save();
    remote.files.set('library-index.json', { version: 'w', text: JSON.stringify({ schemaVersion: 1, entries: { [book.id]: old } }) });
    await index.load();
    expect(index.entry(book)!.parts[0]).toMatchObject({ uneven, since });
    drive.ranges.set('m1', mp3Of([60, 64]));
    const more = { ...book, parts: [...book.parts, mp3('m1', 1000)] };
    expect((await index.ensure(more)).parts[0]).toMatchObject({ uneven, since });
  });

  test('without a connection the entry stays, to be asked another time', async () => {
    const { book, drive, index, old } = await setup(mp3Of([60, 32], [60, 128]));
    vi.spyOn(drive, 'readRange').mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(index.ensureRead(book)).rejects.toThrow();
    expect(index.entry(book)).toBe(old);
  });

  test('a book of other files is not asked', async () => {
    const book = makeBook();
    const index = new LibraryIndex(new MemoryAppDataStore(), new MemoryKeyValueStore(), new FakeDrive());
    expect(needsMeasuring(await index.ensure(book), book)).toBe(false);
  });
});

describe('a book whose files could not be read (plan 1.6 Task 3)', () => {
  const book = makeBook();
  /** `net.online` decides whether the audio can be read. */
  function setup() {
    const remote = new MemoryAppDataStore();
    const local = new MemoryKeyValueStore();
    const drive = new FakeDrive();
    const net = { online: false, error: new TypeError('Failed to fetch') as Error };
    vi.spyOn(drive, 'readRange').mockImplementation(async () => {
      if (!net.online) throw net.error;
      return new Uint8Array(10);
    });
    // As the real probe does: it reads, and swallows what goes wrong.
    probeMock.mockImplementation(async (reader) => {
      try {
        await reader.read(0, 10);
        return defaultProbeResult();
      } catch {
        return { durationMs: null, chapters: [], tags: {} };
      }
    });
    return { net, remote, local, drive, index: new LibraryIndex(remote, local, drive), next: () => new LibraryIndex(remote, local, drive) };
  }

  test('its guess is marked, and stored and found again like any entry', async () => {
    const { net, index, next } = setup();
    const guess = await index.ensure(book);
    expect(guess).toMatchObject({ unread: true, durationEstimated: true });
    expect(index.entry(book)).toBe(guess);
    await index.save();
    net.online = true;
    expect(await index.ensure(book)).toBe(guess);
    const later = next();
    await later.load();
    expect(await later.ensure(book)).toEqual(guess);
  });

  test("Drive's own no is an answer, so that entry is not marked", async () => {
    const { net, index } = setup();
    net.error = new DriveApiError(404, 'gone');
    expect(await index.ensure(book)).toMatchObject({ unread: false, durationEstimated: true });
  });

  const inDrive = (remote: MemoryAppDataStore) =>
    JSON.parse(remote.files.get('library-index.json')?.text ?? '{"entries":{}}').entries as Record<string, IndexEntry>;
  const other = makeBook({ id: 'other' });

  test('a guess is read again, once however many ask, and stays while that fails', async () => {
    const { net, index } = setup();
    const guess = await index.ensureRead(book);
    expect(probeMock).toHaveBeenCalledTimes(book.parts.length); // made just now: not tried twice
    expect(await index.ensureRead(book)).toBe(guess);
    net.online = true;
    probeMock.mockClear();
    const [a, b] = await Promise.all([index.ensureRead(book), index.ensureRead(book)]);
    expect(a.unread).toBeUndefined();
    expect(a.parts[0].durationMs).toBe(60_000);
    expect(b).toBe(a);
    expect(index.entry(book)).toBe(a);
    await index.ensureRead(book);
    expect(probeMock).toHaveBeenCalledTimes(book.parts.length);
  });

  test('an estimate of an older version is read once more, and not at every start', async () => {
    const { net, local, index, next } = setup();
    net.error = new DriveApiError(404, 'gone');
    const { unread: _, ...old } = await index.ensure(book);
    await local.set('library-index', { schemaVersion: 1, entries: { [book.id]: old } });
    for (const times of [1, 0]) {
      probeMock.mockClear();
      const later = next();
      await later.load();
      expect(await later.ensureRead(book)).toMatchObject({ unread: false, durationEstimated: true });
      expect(probeMock).toHaveBeenCalledTimes(times * book.parts.length);
      await later.save();
    }
  });

  test('files that changed while they were read: the older reading does not count', async () => {
    const { net, index } = setup();
    await index.ensure(book);
    net.online = true;
    const changed = makeBook({ parts: book.parts.map((part) => ({ ...part, md5: 'changed' })) });
    const reading = index.ensureRead(book);
    await index.ensure(changed);
    await reading;
    expect(index.entry(book)!.partsKey).toBe(partsKeyOf(changed));
  });

  test("a guess never reaches Drive, and Drive's lengths replace it", async () => {
    const { net, remote, index, next } = setup();
    net.online = true;
    const real = await index.ensure(book);
    await index.save();
    net.online = false;
    const offline = new LibraryIndex(remote, new MemoryKeyValueStore(), new FakeDrive());
    vi.spyOn(offline as unknown as { readEntry: () => Promise<IndexEntry> }, 'readEntry').mockResolvedValue({ ...real, unread: true, durationEstimated: true });
    await offline.ensure(book);
    await offline.save();
    expect(inDrive(remote)[book.id]).toEqual(real);
    await offline.load();
    expect(offline.entry(book)).toEqual(real);

    const alone = next();
    await alone.ensure(other);
    await alone.save();
    expect(inDrive(remote).other).toBeUndefined();
  });

  test('a guess that an older version put in Drive gives way to what was read here', async () => {
    const { net, remote, index } = setup();
    net.online = true;
    const real = await index.ensure(book);
    await remote.put('library-index.json', JSON.stringify({ schemaVersion: 1, entries: { [book.id]: { ...real, unread: true } } }));
    await index.load();
    expect(index.entry(book)).toBe(real);
    await index.save();
    expect(inDrive(remote)[book.id]).toEqual(real);
  });

  test('saving keeps what other devices put in Drive meanwhile, also with two saves at once', async () => {
    const { net, remote, index, next } = setup();
    net.online = true;
    const theirs = next();
    await index.load();
    await theirs.ensure(other);
    await theirs.save();
    await index.ensure(book);
    const first = index.save();
    await index.ensure(makeBook({ id: 'third' }));
    await Promise.all([first, index.save()]);
    expect(Object.keys(inDrive(remote)).sort()).toEqual([book.id, 'other', 'third'].sort());
  });

  test('Drive cannot be read: nothing is put, and the next save sends it', async () => {
    const { net, remote, local, index } = setup();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    net.online = true;
    await index.ensure(book);
    const get = vi.spyOn(remote, 'get').mockRejectedValue(new TypeError('Failed to fetch'));
    await index.save();
    expect(remote.files.has('library-index.json')).toBe(false);
    expect(await local.get('library-index')).toMatchObject({ entries: { [book.id]: {} } });
    get.mockRestore();
    await index.save();
    expect(inDrive(remote)[book.id]).toBeDefined();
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

describe('reading, sending and restarting at the same time (plan 1.6.1)', () => {
  const book = makeBook();
  const changed = makeBook({ parts: book.parts.map((p) => ({ ...p, md5: 'changed' })) });
  function setup() {
    const remote = new MemoryAppDataStore();
    const local = new MemoryKeyValueStore();
    const drive = new FakeDrive();
    const net = { online: true, wait: Promise.resolve() as Promise<void>, error: new TypeError('x') as Error };
    vi.spyOn(drive, 'readRange').mockImplementation(async () => { await net.wait; if (!net.online) throw net.error; return new Uint8Array(10); });
    probeMock.mockImplementation(async (r) => { try { await r.read(0, 10); return defaultProbeResult(); } catch { return { durationMs: null, chapters: [], tags: {} }; } });
    return { net, remote, local, next: (d = 5000) => new LibraryIndex(remote, local, drive, 3, d) };
  }
  const inDrive = (r: MemoryAppDataStore) => JSON.parse(r.files.get('library-index.json')?.text ?? '{"entries":{}}').entries;

  test("a read that fails after Drive's index came: the real lengths stay", async () => {
    const s = setup();
    const a = s.next();
    const real = await a.ensure(book);
    await a.save();
    s.local.map.clear();
    const b = s.next();
    let go!: () => void;
    s.net.wait = new Promise((r) => (go = r));
    s.net.online = false;
    const building = b.ensure(book);
    await b.load();
    expect(b.entry(book)).toEqual(real);
    go();
    await building;
    expect(b.entry(book)).toEqual(real);
  });

  test('files that changed, read here but not sent before a restart: the lengths stay', async () => {
    const s = setup();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const a = s.next();
    await a.ensure(book);
    await a.save();
    const real = await a.ensure(changed);
    const g = vi.spyOn(s.remote, 'put').mockRejectedValue(new TypeError('x'));
    await a.save();
    g.mockRestore();
    const b = s.next();
    await b.loadLocal();
    expect(b.entry(changed)).toEqual(real);
    await b.load();
    s.net.online = false;
    expect(await b.ensure(changed)).toEqual(real);
  });

  test('what was not sent before a restart is sent after it', async () => {
    const s = setup();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const a = s.next();
    const other = makeBook({ id: 'other' });
    await a.ensure(other);
    await a.save();
    await a.ensure(book);
    const g = vi.spyOn(s.remote, 'put').mockRejectedValue(new TypeError('x'));
    await a.save();
    g.mockRestore();
    const b = s.next(1);
    await b.load();
    await b.ensure(book);
    await new Promise((r) => setTimeout(r, 50));
    expect(inDrive(s.remote)[book.id]).toBeDefined();
  });

  test('and is still known as such when it is saved before Drive was asked', async () => {
    const s = setup();
    const a = s.next();
    await a.ensure(book);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const put = vi.spyOn(s.remote, 'put').mockRejectedValue(new TypeError('x'));
    await a.save();
    const b = s.next();
    await b.loadLocal();
    await b.save();
    expect(await s.local.get('library-index')).toMatchObject({ unsent: [book.id] });
    put.mockRestore();
  });

  test('books that Drive had already, and now has not, are not sent: it may be another account', async () => {
    const s = setup();
    const a = s.next();
    await a.ensure(book);
    await a.save();
    s.remote.files.clear();
    const b = s.next();
    await b.load();
    await b.ensure(makeBook({ id: 'theirs' }));
    await b.save();
    expect(Object.keys(inDrive(s.remote))).toEqual(['theirs']);
    expect(b.entry(book)).toBeDefined();
  });

  test("Drive's index is kept here as soon as it is loaded, also when nothing was read here", async () => {
    const s = setup();
    const a = s.next();
    await a.ensure(book);
    await a.save();
    await s.local.del('library-index');
    await s.next().load();
    const b = s.next();
    await b.loadLocal();
    expect(b.entry(book)).toBeDefined();
  });

  test('a request to Drive that hangs: what is read is kept here all the same', async () => {
    const s = setup();
    const a = s.next(1);
    await a.ensure(book);
    vi.spyOn(s.remote, 'get').mockImplementation(() => new Promise(() => {}));
    await new Promise((r) => setTimeout(r, 30));
    await a.ensure(makeBook({ id: 'second' }));
    await new Promise((r) => setTimeout(r, 50));
    expect((await s.local.get<{ entries: object }>('library-index'))!.entries).toHaveProperty('second');
  });

  test('a byte range that Drive ignored: the files are read again later', async () => {
    const s = setup();
    s.net.online = false;
    s.net.error = new RangeNotHonouredError();
    const a = s.next();
    await a.ensure(book);
    await a.save();
    s.net.online = true;
    const b = s.next();
    await b.load();
    expect((await b.ensureRead(book)).durationEstimated).toBeUndefined();
  });

  test('files that change during a read: the new ones are read too', async () => {
    const s = setup();
    const a = s.next();
    let go!: () => void;
    s.net.wait = new Promise((r) => (go = r));
    const first = a.ensure(book);
    const second = a.ensure(changed);
    go();
    await first;
    expect((await second).partsKey).toBe(partsKeyOf(changed));
  });
});

describe('a long first read', () => {
  const books = Array.from({ length: 60 }, (_, i): Book => ({
    id: `b${i}`, kind: 'file', title: `B${i}`, seriesId: null, seriesIndex: null, sidecars: {},
    parts: [{ fileId: `f${i}`, name: `f${i}.mp3`, ext: 'mp3', size: 1000, modifiedTime: 't' }],
  }));
  const inFile = (text?: string): number => Object.keys(JSON.parse(text ?? '{"entries":{}}').entries).length;

  /** A book every 2 s, two minutes long. */
  function reading() {
    vi.useFakeTimers();
    const remote = new MemoryAppDataStore();
    const local = new MemoryKeyValueStore();
    const index = new LibraryIndex(remote, local, new FakeDrive());
    const puts = vi.spyOn(remote, 'put');
    probeMock.mockImplementation(() => new Promise((r) => setTimeout(() => r(defaultProbeResult()), 2_000)));
    const all = (async () => { for (const b of books) await index.ensure(b); })();
    const here = () => inFile(JSON.stringify(local.map.get('library-index')));
    return { remote, puts, all, here };
  }
  afterEach(() => void vi.useRealTimers());

  test('is kept on this device as it goes on, and sent to Drive now and then', async () => {
    const { remote, puts, all, here } = reading();
    await vi.advanceTimersByTimeAsync(9_000);
    expect(here()).toBeGreaterThanOrEqual(3);
    await vi.advanceTimersByTimeAsync(51_000);
    expect(here()).toBeGreaterThanOrEqual(26); // all but the last 5 s
    await vi.advanceTimersByTimeAsync(60_000);
    expect(puts.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(puts.mock.calls.length).toBeLessThanOrEqual(4); // in two minutes
    await all;
    await vi.advanceTimersByTimeAsync(11_000);
    expect(inFile(remote.files.get('library-index.json')?.text)).toBe(60); // the rest at the end, soon
    const sent = puts.mock.calls.length;
    await vi.advanceTimersByTimeAsync(600_000);
    expect(puts.mock.calls.length).toBe(sent);
    expect(vi.getTimerCount()).toBe(0);
  });

  test('one book alone is in Drive soon', async () => {
    vi.useFakeTimers();
    const remote = new MemoryAppDataStore();
    const index = new LibraryIndex(remote, new MemoryKeyValueStore(), new FakeDrive());
    await index.ensure(books[0]!);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(inFile(remote.files.get('library-index.json')?.text)).toBe(1);
  });
});

/**
 * Plan 4.1 Task 4: an ebook's index entry, read from real (small) EPUBs
 * through the real range reader and ZIP reader. Drive is in memory.
 */
import { describe, expect, test, vi } from 'vitest';
import { AuthExpiredError, DriveApiError, DriveClient } from '../../../src/core/drive/driveClient';
import { CoverCache, imageMime } from '../../../src/core/library/covers';
import { LibraryIndex, needsReading, partsKeyOf, type IndexEntry } from '../../../src/core/library/index';
import type { Book, DriveNode } from '../../../src/core/types';
import type { AppDataStore } from '../../../src/core/sync/syncEngine';
import { makeEpub, makeZip } from '../../../src/dev/makeEpub';
import { Kv } from '../player/placeDevices';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const MB = 1024 * 1024;

class Remote implements AppDataStore {
  readonly files = new Map<string, string>();
  get = async (name: string) => (this.files.has(name) ? { text: this.files.get(name)!, version: '1' } : null);
  put = async (name: string, text: string) => {
    this.files.set(name, text);
    return { version: '1' };
  };
  del = async (name: string) => void this.files.delete(name);
  list = async (prefix: string) => [...this.files.keys()].filter((n) => n.startsWith(prefix)).map((name) => ({ name, version: '1' }));
}

class Drive extends DriveClient {
  readonly files = new Map<string, Uint8Array>();
  readonly md5s = new Map<string, string>();
  /** The next `getFile` ends in this. */
  fileError: Error | null = null;
  /** What reads end in; null: they succeed. */
  error: Error | null = null;
  /** With `error`: the only offset where a read fails. */
  errorAt: number | null = null;
  read = 0;

  constructor() {
    super({ getToken: async () => 'token' });
  }
  private check(offset: number): void {
    if (this.error && (this.errorAt ?? offset) === offset) throw this.error;
  }
  override async getFile(id: string): Promise<DriveNode> {
    this.check(0);
    if (this.fileError) throw this.fileError;
    return { id, name: id, mimeType: '', isFolder: false, size: String(this.files.get(id)!.length), md5: this.md5s.get(id), modifiedTime: 't2', parentId: null };
  }
  /** Ids of texts that can't be reached now. */
  readonly lostTexts = new Set<string>();
  override async readText(id: string): Promise<string> {
    this.check(0);
    if (this.lostTexts.has(id)) throw new TypeError('Failed to fetch');
    if (!this.files.has(id)) throw new DriveApiError(404, 'x');
    return new TextDecoder().decode(this.files.get(id)!);
  }
  override async readRange(id: string, offset: number, length: number): Promise<Uint8Array> {
    this.check(offset);
    this.read += length;
    const file = this.files.get(id)!;
    if (offset >= file.length) throw new DriveApiError(416, 'x');
    return file.slice(offset, offset + length);
  }
}

function setup() {
  const remote = new Remote();
  const local = new Kv();
  const drive = new Drive();
  const next = () => new LibraryIndex(remote, local, drive);
  /** Puts a file in Drive and gives its book, as the library lists it. */
  const ebook = (bytes: Uint8Array, over: Partial<Book> = {}, md5 = 'aaa'): Book => {
    drive.files.set('e1', bytes);
    drive.md5s.set('e1', md5);
    return {
      id: 'e1',
      kind: 'file',
      title: 'file name',
      parts: [],
      epub: { fileId: 'e1', name: 'file name.epub', size: bytes.length, md5, modifiedTime: 't1' },
      seriesId: null,
      seriesIndex: null,
      sidecars: {},
      ...over,
    };
  };
  const text = (id: string, value: string) => void drive.files.set(id, new TextEncoder().encode(value));
  const cover = async (entry: IndexEntry) => {
    const blob = await new CoverCache(drive, remote, new Kv()).getCover(entry); // as another device gets it
    return blob && { type: blob.type, bytes: new Uint8Array(await blob.arrayBuffer()) };
  };
  return { remote, local, drive, index: next(), next, ebook, text, cover };
}

const offline = () => new TypeError('Failed to fetch');

test('partsKey is the identity of the EPUB file', () => {
  const { ebook } = setup();
  const book = ebook(PNG);
  expect(partsKeyOf(book)).toBe('e1:aaa||t1');
  expect(partsKeyOf({ ...book, epub: { fileId: 'e1', name: 'x', size: 1 } })).toBe('e1:||');
});

test('names and cover come from the book; there is nothing to play', async () => {
  const { index, ebook, cover, remote } = setup();
  const book = ebook(await makeEpub({ title: 'Emma', author: 'Jane Austen', series: ['Novels', 4], cover: { mime: 'image/png', bytes: PNG } }));
  const entry = await index.ensureRead(book);
  expect(entry).toEqual({
    bookId: 'e1',
    partsKey: 'e1:aaa||t1',
    meta: { title: 'Emma', author: 'Jane Austen', series: 'Novels', seriesIndex: 4 },
    parts: [],
    chapters: [],
    ebook: { narrated: false },
    embeddedCover: true,
    coverAppDataName: 'covers/e1.png',
  });
  expect(needsReading(entry)).toBe(false);
  expect(remote.files.has('covers/e1.png')).toBe(true);
  expect(await cover(entry)).toEqual({ type: 'image/png', bytes: PNG });
});

test('narration and its length are noted', async () => {
  const { index, ebook } = setup();
  const entry = await index.ensure(ebook(await makeEpub({ title: 'T', narrationMs: 29_400_000 })));
  expect(entry.ebook).toEqual({ narrated: true, narrationMs: 29_400_000 });
  expect(entry.meta.durationMs).toBeUndefined();
});

test('metadata.json goes before metadata.opf, and that before the book itself, name by name', async () => {
  const { index, ebook, text } = setup();
  const bytes = await makeEpub({ title: 'Own', author: 'Own Author', series: ['Own Series', 3] });
  text('opf', '<package><metadata><dc:title>Opf</dc:title><dc:creator>Opf Author</dc:creator></metadata></package>');
  text('json', '{"title":"Json"}');
  text('json-all', '{"title":"Json","author":"Json Author","series":"Json Series"}');
  const meta = async (sidecars: Book['sidecars'], md5: string) => (await index.ensure(ebook(bytes, { sidecars }, md5))).meta;
  expect(await meta({ opf: 'opf' }, '1')).toEqual({ title: 'Opf', author: 'Opf Author', series: 'Own Series', seriesIndex: 3 });
  expect(await meta({ opf: 'opf', metadataJson: 'json' }, '2')).toMatchObject({ title: 'Json', author: 'Opf Author' });
  // The number belongs to the series it came with.
  expect(await meta({ opf: 'opf', metadataJson: 'json-all' }, '3')).toEqual({ title: 'Json', author: 'Json Author', series: 'Json Series' });
});

test('a book that names nothing goes by its file name', async () => {
  const { index, ebook } = setup();
  expect((await index.ensure(ebook(await makeEpub({ title: '' })))).meta).toEqual({ title: 'file name' });
});

test('names from the book are capped', async () => {
  const { index, ebook } = setup();
  const long = 'x'.repeat(9000);
  const opf = `<package><metadata><title>${'x'.repeat(499)}😀</title><creator>${long}</creator><description>${long}</description>
    <meta name="calibre:series" content="${long}"/></metadata><manifest/></package>`;
  const container = '<container><rootfiles><rootfile full-path="a.opf"/></rootfiles></container>';
  const { meta } = await index.ensure(ebook(await makeZip({ 'META-INF/container.xml': container, 'a.opf': opf })));
  expect(meta.title).toBe('x'.repeat(499)); // no half of a character
  expect([meta.author, meta.series, meta.description].map((s) => s!.length)).toEqual([500, 500, 5000]);
});

test('a protected book keeps its names and says so', async () => {
  const { index, ebook } = setup();
  const entry = await index.ensure(ebook(await makeEpub({ title: 'Locked', author: 'A', drm: true })));
  expect(entry).toMatchObject({ meta: { title: 'Locked', author: 'A' }, ebook: { narrated: false, locked: 'protected' } });
  expect(entry.unread).toBeUndefined();
});

describe('covers', () => {
  test('the kinds of image Bard keeps, by their first bytes', () => {
    const mime = (text: string) => imageMime(Uint8Array.from(text, (c) => c.charCodeAt(0)));
    expect([mime('RIFF\n\0\0\0WEBPVP8 '), mime('GIF89a..'), mime('GIF87a'), mime('BM123')]).toEqual(['image/webp', 'image/gif', 'image/gif', 'image/bmp']);
    expect([mime('<svg xmlns='), mime('RIFF\n\0\0\0WAVE'), mime('')]).toEqual([null, null, null]);
    expect([imageMime(PNG), imageMime(JPEG)]).toEqual(['image/png', 'image/jpeg']);
  });

  test("a cover file beside the book goes before the book's own", async () => {
    const { index, ebook, remote } = setup();
    const bytes = await makeEpub({ title: 'T', cover: { mime: 'image/png', bytes: PNG } });
    const entry = await index.ensure(ebook(bytes, { sidecars: { cover: 'c1' } }));
    expect(entry.coverFileId).toBe('c1');
    expect(entry.coverAppDataName).toBeUndefined();
    expect([...remote.files.keys()].filter((n) => n.startsWith('covers/'))).toEqual([]);
  });

  test('its type is what the image is, not what the book says', async () => {
    const { index, ebook, cover } = setup();
    const entry = await index.ensure(ebook(await makeEpub({ title: 'T', cover: { mime: 'image/jpg', bytes: PNG } })));
    expect(entry.coverAppDataName).toBe('covers/e1.png');
    expect((await cover(entry))!.type).toBe('image/png');
  });

  const none = { meta: { title: 'T' }, ebook: { narrated: false } };
  async function withoutCover(bytes: Uint8Array): Promise<{ entry: IndexEntry; read: number }> {
    const { index, ebook, drive } = setup();
    const entry = await index.ensure(ebook(bytes));
    expect(entry).toMatchObject(none);
    expect(entry.ebook!.locked).not.toBe('damaged');
    expect([entry.unread, entry.embeddedCover, entry.coverAppDataName]).toEqual([undefined, undefined, undefined]);
    return { entry, read: drive.read };
  }

  test('one over 10 MB is not read', async () => {
    const at = async (size: number) => {
      const bytes = new Uint8Array(size);
      bytes.set(JPEG);
      return makeEpub({ title: 'T', cover: { mime: 'image/jpeg', bytes } });
    };
    expect((await withoutCover(await at(10 * MB + 1))).read).toBeLessThan(2 * MB);
    const { index, ebook } = setup();
    expect((await index.ensure(ebook(await at(10 * MB)))).embeddedCover).toBe(true);
  });

  test('one that is encrypted, or no image, is none', async () => {
    await withoutCover(await makeEpub({ title: 'T', drm: true, cover: { mime: 'image/jpeg', bytes: new Uint8Array(64).fill(0x5a) } }));
  });

  test('one whose entry in the ZIP is broken does not make the book damaged', async () => {
    const bytes = await makeEpub({ title: 'T', cover: { mime: 'image/png', bytes: PNG } });
    // The last entry's own header no longer says it is one.
    const view = new DataView(bytes.buffer);
    let last = 0;
    for (let i = 0; i + 4 <= bytes.length; i++) if (view.getUint32(i, true) === 0x04034b50) last = i;
    bytes[last] = 0;
    await withoutCover(bytes);
  });

  test('one that the connection failed is read again later', async () => {
    const { index, ebook, drive, next } = setup();
    const image = new Uint8Array(MB);
    image.set(JPEG);
    const book = ebook(await makeEpub({ title: 'T', pad: MB, cover: { mime: 'image/jpeg', bytes: image } }));
    drive.error = offline();
    drive.errorAt = 1.5 * MB; // amid the cover, which starts just after 1 MB
    const first = await index.ensure(book);
    expect(first).toMatchObject({ unread: true, meta: { title: 'T' } });
    expect(first.ebook).toEqual({ narrated: false });
    await index.save();
    drive.error = null;
    const later = next();
    await later.load();
    expect(await later.ensureRead(book)).toMatchObject({ embeddedCover: true, coverAppDataName: 'covers/e1.jpg' });
  });

  test('one that Drive refuses to store is not tried again until the file changes', async () => {
    const { index, ebook, remote, drive, next } = setup();
    const bytes = await makeEpub({ title: 'T', cover: { mime: 'image/png', bytes: PNG } });
    const put = vi.spyOn(remote, 'put').mockRejectedValueOnce(new DriveApiError(403, 'storageQuotaExceeded'));
    const entry = await index.ensure(ebook(bytes));
    expect([entry.meta.title, entry.unread, entry.coverAppDataName, entry.embeddedCover]).toEqual(['T', undefined, undefined, undefined]);
    await index.save();
    const [{ read }, { length }] = [drive, put.mock.calls];
    const later = next();
    await later.load();
    expect(await later.ensureRead(ebook(bytes))).toEqual(entry);
    expect([drive.read, put.mock.calls.length]).toEqual([read, length]);
    expect((await later.ensureRead(ebook(bytes, {}, 'bbb'))).coverAppDataName).toBe('covers/e1.png');
  });

  test('one that this device can not keep is still uploaded', async () => {
    const { index, ebook, local, cover } = setup();
    vi.spyOn(local, 'set').mockImplementation(async (key) => {
      if (key.startsWith('cover/')) throw new Error('QuotaExceededError');
    });
    const entry = await index.ensure(ebook(await makeEpub({ title: 'T', cover: { mime: 'image/png', bytes: PNG } })));
    expect(entry.unread).toBeUndefined();
    expect((await cover(entry))!.bytes).toEqual(PNG);
  });

  test('one that could not be stored in Drive is read again later', async () => {
    const { index, ebook, remote } = setup();
    const book = ebook(await makeEpub({ title: 'T', cover: { mime: 'image/png', bytes: PNG } }));
    const put = vi.spyOn(remote, 'put').mockRejectedValueOnce(offline());
    const first = await index.ensure(book);
    expect(first).toMatchObject({ unread: true, meta: { title: 'T' } });
    expect(first.embeddedCover).toBeUndefined();
    put.mockRestore();
    expect((await index.ensureRead(book)).coverAppDataName).toBe('covers/e1.png');
  });
});

describe('a file that is no EPUB, or one cut short', () => {
  test('is damaged, by its file name, and is not read again', async () => {
    const whole = await makeEpub({ title: 'T' });
    for (const bytes of [whole.slice(0, whole.length / 2), PNG, new Uint8Array(0), await makeZip({ 'a.txt': 'x' })]) {
      const { index, ebook, drive } = setup();
      const book = ebook(bytes);
      const entry = await index.ensureRead(book);
      expect(entry).toMatchObject({ meta: { title: 'file name' }, parts: [], chapters: [], ebook: { narrated: false, locked: 'damaged' } });
      expect('unread' in entry).toBe(false);
      const { read } = drive;
      expect(await index.ensureRead(book)).toBe(entry);
      expect(drive.read).toBe(read);
    }
  });

  test('keeps the names and cover beside it', async () => {
    const { index, ebook, text } = setup();
    text('json', '{"title":"Json"}');
    const entry = await index.ensure(ebook(PNG, { sidecars: { metadataJson: 'json', cover: 'c1' } }));
    expect(entry).toMatchObject({ meta: { title: 'Json' }, coverFileId: 'c1', ebook: { locked: 'damaged' } });
  });
});

describe('a book that can not be read now', () => {
  test('goes by its file name, is not damaged, and gets title and cover later', async () => {
    const { index, ebook, drive, remote } = setup();
    const book = ebook(await makeEpub({ title: 'Emma', cover: { mime: 'image/png', bytes: PNG } }));
    drive.error = offline();
    const guess = await index.ensureRead(book);
    expect(guess).toMatchObject({ unread: true, meta: { title: 'file name' }, ebook: { narrated: false } });
    expect(guess.ebook!.locked).toBeUndefined();
    await index.save();
    expect(remote.files.has('library-index.json')).toBe(false); // a guess stays here
    expect(await index.ensureRead(book)).toBe(guess);
    drive.error = null;
    expect(await index.ensureRead(book)).toMatchObject({ meta: { title: 'Emma' }, coverAppDataName: 'covers/e1.png' });
    expect(index.entry(book)!.unread).toBeUndefined();
  });

  test('whatever the reason: only the file itself can be damaged', async () => {
    for (const error of [new DriveApiError(404, 'x'), new DriveApiError(403, 'x'), new DriveApiError(500, 'x'), new AuthExpiredError()]) {
      const { index, ebook, drive } = setup();
      const book = ebook(await makeEpub({ title: 'T' }));
      drive.error = error;
      const entry = await index.ensure(book);
      expect(entry.unread, String(error)).toBe(true);
      expect(entry.ebook, String(error)).toEqual({ narrated: false });
    }
  });

  test('a file beside it that the connection failed is read again later; one that is gone is not', async () => {
    const { index, ebook, drive, text } = setup();
    for (const [name, content] of [
      ['json', '{"title":"Beside"}'],
      ['opf', '<package><metadata><dc:title>Beside</dc:title></metadata></package>'],
    ] as const) {
      text(name, content);
      drive.lostTexts.add(name);
      const book = ebook(await makeEpub({ title: 'Own' }), { sidecars: name === 'json' ? { metadataJson: name } : { opf: name } }, name);
      expect(await index.ensure(book)).toMatchObject({ unread: true, meta: { title: 'Own' } });
      drive.lostTexts.clear();
      const later = await index.ensureRead(book);
      expect([later.meta.title, later.unread]).toEqual(['Beside', undefined]);
    }
    const gone = await index.ensure(ebook(await makeEpub({ title: 'Own' }), { sidecars: { metadataJson: 'gone' } }, 'gone'));
    expect(gone.unread).toBeUndefined();
  });

  test('names found later show and stay, though the cover still fails', async () => {
    const { index, ebook, drive } = setup();
    const image = new Uint8Array(MB);
    image.set(JPEG);
    const book = ebook(await makeEpub({ title: 'Emma', drm: true, narrationMs: 1000, pad: MB, cover: { mime: 'image/jpeg', bytes: image } }));
    drive.error = offline();
    await index.ensure(book);
    drive.errorAt = 1.5 * MB; // amid the cover
    const names = { unread: true, meta: { title: 'Emma' }, ebook: { narrated: true, narrationMs: 1000, locked: 'protected' } };
    expect(await index.ensureRead(book)).toMatchObject(names);
    expect(index.entry(book)).toMatchObject(names);
    drive.errorAt = null; // and offline again: they are not lost
    expect(await index.ensureRead(book)).toMatchObject(names);
    drive.error = null;
    const whole = await index.ensureRead(book);
    expect(whole).toMatchObject({ meta: { title: 'Emma' }, embeddedCover: true });
    expect('unread' in whole || 'namesRead' in whole).toBe(false);
  });
});

describe('a file that is not as the library lists it', () => {
  const shared = (remote: Remote) => (JSON.parse(remote.files.get('library-index.json') ?? '{"entries":{}}') as { entries: Record<string, IndexEntry> }).entries;

  test.each(['larger', 'shorter', 'much shorter'])('a %s one, replaced under its id: read as it is, and kept here', async (how) => {
    const { index, ebook, drive, remote, next } = setup();
    const sizes = { larger: [0, MB], shorter: [50_010, 50_000], 'much shorter': [MB, 0] }[how]!;
    const old = ebook(await makeEpub({ title: 'Old', pad: sizes[0] }), {}, 'old');
    const now = ebook(await makeEpub({ title: 'New', pad: sizes[1] }), {}, 'new'); // in Drive from here on
    const other = new LibraryIndex(remote, new Kv(), drive);
    const good = await other.ensure(now);
    await other.save();

    await index.load();
    const entry = await index.ensureRead(old);
    expect(entry).toMatchObject({ partsKey: 'e1:old||t1', meta: { title: 'New' }, ebook: { narrated: false } });
    expect([entry.unread, entry.ebook!.locked]).toEqual([undefined, undefined]);
    await index.save();
    expect(shared(remote)).toEqual({ e1: good });

    // The next start neither reads nor sends it, whatever the other device put there.
    const { read } = drive;
    remote.files.set('library-index.json', JSON.stringify({ schemaVersion: 1, entries: { e1: { ...good, unread: true } } }));
    const later = next();
    await later.load();
    expect(await later.ensureRead(old)).toEqual(entry);
    await later.save();
    expect(drive.read).toBe(read);
    expect(shared(remote)['e1']!.unread).toBe(true);
    // Once the library lists the file as it is, it is read anew, and shared.
    const right = await later.ensureRead(now);
    expect(right).toEqual(good);
    expect(drive.read).toBeGreaterThan(read);
    await later.save();
    expect(shared(remote)).toEqual({ e1: good });
  });

  test('one that could not be read at all does not hide what another device put into Drive', async () => {
    const { index, ebook, drive, remote, next } = setup();
    const now = ebook(await makeEpub({ title: 'New' }), {}, 'new');
    const good = await new LibraryIndex(remote, new Kv(), drive).ensure(now);
    const listed = { ...now, epub: { ...now.epub!, size: 0, md5: 'old' } };
    const reads = vi.spyOn(drive, 'readRange').mockRejectedValue(offline());
    const guess = await index.ensure(listed);
    expect([guess.unread, guess.namesRead, guess.unlisted]).toEqual([true, undefined, true]);
    await index.save();
    reads.mockRestore();
    remote.files.set('library-index.json', JSON.stringify({ schemaVersion: 1, entries: { e1: good } }));
    const later = next();
    await later.load();
    expect(later.all()['e1']).toEqual(good);
  });

  test('one that is damaged as it is now: said here only', async () => {
    const { index, ebook, drive, remote } = setup();
    const book = ebook(await makeEpub({ title: 'Old' }), {}, 'old');
    drive.files.set('e1', PNG);
    drive.md5s.set('e1', 'new');
    expect(await index.ensure(book)).toMatchObject({ ebook: { locked: 'damaged' } });
    await index.save();
    expect(shared(remote)).toEqual({});
  });

  test('one listed without a size is looked up first, also when it is healthy', async () => {
    const { index, ebook, drive, remote } = setup();
    const listed = ebook(await makeEpub({ title: 'T' }));
    const book = { ...listed, epub: { fileId: 'e1', name: 'x.epub', size: 0 } };
    drive.fileError = offline();
    const guess = await index.ensure(book);
    expect(guess).toMatchObject({ unread: true, ebook: { narrated: false } });
    drive.fileError = null;
    const entry = await index.ensureRead(book);
    expect([entry.meta.title, entry.unread, entry.ebook!.locked]).toEqual(['T', undefined, undefined]);
    await index.save();
    expect(shared(remote)).toEqual({});
  });

  test('when Drive does not say how the file is now, it is not called damaged', async () => {
    const { index, ebook, drive } = setup();
    const book = ebook(PNG);
    for (const error of [offline(), new DriveApiError(404, 'x')]) {
      drive.fileError = error;
      const entry = await index.ensure(book);
      expect([entry.unread, entry.ebook!.locked]).toEqual([true, undefined]);
    }
    drive.fileError = null;
    expect((await index.ensureRead(book)).ebook!.locked).toBe('damaged');
  });
});

test('a changed md5 reads the file again', async () => {
  const { index, ebook, drive } = setup();
  await index.ensure(ebook(await makeEpub({ title: 'Old' })));
  const { read } = drive;
  await index.ensure(ebook(await makeEpub({ title: 'New' })));
  expect(drive.read).toBe(read);
  expect((await index.ensure(ebook(await makeEpub({ title: 'New' }), {}, 'bbb'))).meta.title).toBe('New');
});

test('another device reads the entry from Drive as it was written, and sends it back whole', async () => {
  const { index, ebook, remote, drive } = setup();
  const book = ebook(await makeEpub({ title: 'T', drm: true, narrationMs: 1000 }));
  const entry = await index.ensure(book);
  await index.save();
  const { read } = drive;
  const other = new LibraryIndex(remote, new Kv(), drive);
  await other.load();
  expect(await other.ensureRead(book)).toEqual(entry);
  expect(drive.read).toBe(read);
  await other.ensure({ ...book, id: 'e2', epub: { ...book.epub!, md5: 'c' } });
  await other.save();
  const { entries } = JSON.parse(remote.files.get('library-index.json')!) as { entries: Record<string, IndexEntry> };
  expect(entries['e1']!.ebook).toEqual({ narrated: true, narrationMs: 1000, locked: 'protected' });
  expect(Object.keys(entries)).toEqual(['e1', 'e2']);
});

test('the length of its text, once counted, reaches the other devices, and goes with a new edition', async () => {
  const { index, next, ebook } = setup();
  const book = ebook(await makeEpub({ title: 'T' }));
  expect(index.setTextLength(book, 60_000)).toBe(false); // not read yet
  await index.ensure(book);
  expect(index.setTextLength(book, 60_000)).toBe(true);
  expect(index.setTextLength(book, 60_000)).toBe(false);
  await index.save();
  const other = next();
  await other.load();
  expect(other.entry(book)?.ebook).toEqual({ narrated: false, textMs: 60_000 });

  const newer = ebook(await makeEpub({ title: 'T2' }), {}, 'bbb');
  expect(other.setTextLength(newer, 1)).toBe(false);
  expect((await other.ensure(newer)).ebook).toEqual({ narrated: false });
});

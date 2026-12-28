// @vitest-environment jsdom
/** Plan 4.1 Task 4: ebooks in the real app: read by the start, and never given a place, a download or a hand-over. */
import { Blob as NodeBlob } from 'node:buffer';
import { get } from 'svelte/store';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeEpub } from '../../src/dev/makeEpub';
import { isEbook } from '../../src/core/types';
import { controllerState, coverUrls, downloadedIds, filterBooks, heardCover, indexEntries, knownTitles, library, placeAway, positionMove, progressByBook } from '../../src/ui/stores/app';
import { ids } from '../fixtures/library-tree';
import { Phone, rest, wait } from './androidPhone';
import { BOOK, bootDevice, newDevice, openPlain } from './devices';
import { FakeDrive } from './fakeDrive';
import { freshIndexedDB, type BootedApp } from './harness';

const EBOOK = 'e-emma';
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const epub = (title: string) => makeEpub({ title, author: 'Jane Austen', cover: { mime: 'image/png', bytes: PNG } });

let drive: FakeDrive;
beforeEach(async () => {
  freshIndexedDB();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  drive = new FakeDrive();
  drive.addFile(ids.root, { id: EBOOK, name: 'emma_v2.epub', mimeType: 'application/epub+zip', bytes: await epub('Emma') });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** The files in Drive that hold places. */
const places = (): string[] => [...drive['files'].values()].filter((f) => f.name.startsWith('progress/')).map((f) => f.name);

it('the start reads its names and cover', async () => {
  await bootDevice(drive, newDevice('A'));
  await vi.waitFor(() => expect(get(coverUrls)[EBOOK]).toBeTruthy());
  await vi.waitFor(() => expect(get(indexEntries)[EBOOK]).toMatchObject({ meta: { title: 'Emma', author: 'Jane Austen' }, ebook: { narrated: false }, parts: [] }));
  expect(drive.appData(`covers/${EBOOK}.png`)).not.toBeNull();
});

it('read without a connection first, it gets title and cover with the next start', async () => {
  const device = newDevice('A');
  await bootDevice(drive, device);
  await vi.waitFor(() => expect(get(coverUrls)[EBOOK]).toBeTruthy());
  // As if only the list of books had come before the connection went.
  for (const key of ['library-index', `cover/${EBOOK}`]) await device.kv.del(key);
  drive.offline = true;
  await bootDevice(drive, device);
  await vi.waitFor(() => expect(get(indexEntries)[EBOOK]).toMatchObject({ unread: true, meta: { title: 'emma_v2' } }));
  expect(get(indexEntries)[EBOOK]!.ebook).toEqual({ narrated: false });
  drive.offline = false;
  await bootDevice(drive, device);
  await vi.waitFor(() => expect(get(indexEntries)[EBOOK]!.meta.title).toBe('Emma'));
  await vi.waitFor(() => expect(get(coverUrls)[EBOOK]).toBeTruthy());
});

it('names found while the cover still fails show at once', async () => {
  const image = new Uint8Array(1024 * 1024);
  image.set(PNG);
  const bytes = await makeEpub({ title: 'Emma', pad: 1024 * 1024, cover: { mime: 'image/png', bytes: image } });
  Object.assign(drive.getFileRecord(EBOOK)!, { bytes, size: String(bytes.length) });
  const real = drive.fetch;
  let coverFails = true;
  let all = true;
  const fetch: typeof real = async (input, init) => {
    const range = new Headers(init?.headers).get('Range');
    if (String(input).includes(EBOOK) && (all || (coverFails && range?.startsWith('bytes=1572864-')))) throw new TypeError('Failed to fetch');
    return real(input, init);
  };
  Object.defineProperty(drive, 'fetch', { value: fetch });
  const { ctx } = await bootDevice(drive, newDevice('A'));
  await vi.waitFor(() => expect(get(indexEntries)[EBOOK]).toMatchObject({ unread: true, meta: { title: 'emma_v2' } }));
  all = false;
  ctx.primeCovers();
  await vi.waitFor(() => expect(get(indexEntries)[EBOOK]).toMatchObject({ unread: true, meta: { title: 'Emma' } }));
  coverFails = false;
  ctx.primeCovers();
  await vi.waitFor(() => expect(get(coverUrls)[EBOOK]).toBeTruthy());
});

it("a shortcut to an EPUB, found by a refresh, has its target's size, and its entry is shared", async () => {
  const { ctx } = await bootDevice(drive, newDevice('A'));
  const type = 'application/epub+zip';
  drive.addFile('f-elsewhere', { id: 'e-target', name: 'Persuasion.epub', mimeType: type, bytes: await epub('Persuasion') });
  const shortcut = drive.addFile(ids.root, { id: 'e-shortcut', name: 'new', mimeType: 'application/vnd.google-apps.shortcut' });
  Object.assign(shortcut, { size: '', shortcutDetails: { targetId: 'e-target', targetMimeType: type } });
  drive.renameFile('e-shortcut', 'Persuasion.epub'); // puts it in the changes
  expect(await ctx.refreshLibrary()).toBe(true);
  const target = drive.getFileRecord('e-target')!;
  expect(get(library).books['e-target']!.epub).toMatchObject({ size: target.bytes!.length, modifiedTime: target.modifiedTime });
  await vi.waitFor(() => expect(get(indexEntries)['e-target']).toMatchObject({ meta: { title: 'Persuasion' }, ebook: { narrated: false } }));
  expect(get(indexEntries)['e-target']!.ebook!.locked).toBeUndefined();
  await ctx.index.ensure(ctx.books.rawBook(EBOOK)!);
  await ctx.index.save();
  const { entries } = JSON.parse(drive.appData('library-index.json')!.text) as { entries: object };
  expect(entries).toHaveProperty(EBOOK);
  expect(entries).toHaveProperty('e-target');
});

describe('no place is written for it by anything but reading', () => {
  it('not by listening to another book; marked finished, it says so and names no page', async () => {
    const app = await bootDevice(drive, newDevice('A'));
    await openPlain(app);
    await app.ctx.controller.seekBook(1000);
    await app.ctx.controller.saveNow();
    await app.ctx.sync.flush();
    expect(places()).toEqual([`progress/${BOOK}.json`]);
    for (const finished of [true, false]) {
      await app.ctx.services.markFinished(EBOOK, finished);
      expect(get(progressByBook)[EBOOK]).toMatchObject({ finished, partFileId: '', partOffsetMs: 0, bookPositionMs: 0 });
    }
    expect([...get(downloadedIds)]).toEqual([]);
  });

  it('nor on the phone, whose player never hears of it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    const phone = new Phone(drive);
    try {
      await phone.boot();
      expect(get(library).books[EBOOK]).toBeDefined();
      await phone.ctx.services.markFinished(EBOOK, true);
      await phone.open();
      await phone.toggle();
      phone.player.reach(600_000);
      await rest();
      await phone.leave();
      await wait(16_000);
      await phone.comeBack();
      await rest();
      expect(phone.native.handoffs.length).toBeGreaterThan(0);
      expect(JSON.stringify([phone.native.handoffs, phone.native.calls, phone.native.written])).not.toContain(EBOOK);
      expect(places()).toEqual([`progress/${BOOK}.json`]);
      expect([...get(downloadedIds)]).toEqual([]);
    } finally {
      phone.kill();
      vi.useRealTimers();
    }
  });
});

it("the place of an audiobook whose file is an ebook by now opens nothing, and the phone's player gives it back", async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  const phone = new Phone(drive);
  try {
    await phone.boot();
    await phone.open();
    await phone.toggle();
    drive.renameFile(BOOK, 'Tress of the Emerald Sea.epub');
    await phone.ctx.refreshLibrary();
    expect(isEbook(get(library).books[BOOK]!)).toBe(true);
    phone.player.reach(600_000);
    await phone.toggle();
    await phone.leave();
    phone.kill();
    controllerState.set(null);
    await phone.boot();
    await wait(1_000);
    expect(phone.ctx.controller.currentBookId).toBeNull();
    expect(get(placeAway)).toBeNull();
    expect(phone.local().bookPositionMs).toBe(600_000);
  } finally {
    phone.kill();
    vi.useRealTimers();
  }
});

it('the edit sheet knows an ebook, which has no chapters', async () => {
  const { ctx } = await bootDevice(drive, newDevice('A'));
  expect(await ctx.services.bookForEdit(EBOOK)).toMatchObject({ ebook: true, chapters: [], onlyChapter: null, author: { original: 'Jane Austen' } });
  expect((await ctx.services.bookForEdit(BOOK)).ebook).toBe(false);
});

it('goes by its own title in the library, in search and in the edit sheet, before and after an edit', async () => {
  const { ctx } = await bootDevice(drive, newDevice('A'));
  // The sheet may open before the title shows: it is no edit that waits to be reset.
  const first = await ctx.services.bookForEdit(EBOOK);
  expect(first.title).toEqual({ original: 'Emma', current: 'Emma' });
  const search = (query: string) =>
    filterBooks({ library: get(library), index: get(indexEntries), progress: {}, downloaded: new Set() }, 'all', query).map((b) => b.id);
  expect(search('emma')).toEqual([EBOOK]);
  expect(search('emma_v2')).toEqual([]);
  await ctx.services.saveBookEdit(EBOOK, { title: { value: 'Emma, read aloud' } });
  expect(get(library).books[EBOOK]!.title).toBe('Emma, read aloud');
  expect((await ctx.services.bookForEdit(EBOOK)).title).toEqual({ original: 'Emma', current: 'Emma, read aloud' });
  await ctx.services.saveBookEdit(EBOOK, { title: null });
  expect(get(library).books[EBOOK]!.title).toBe('Emma');
});

it('has its own title from the first paint of the next start', async () => {
  const device = newDevice('A');
  const { ctx } = await bootDevice(drive, device);
  await vi.waitFor(() => expect(get(indexEntries)[EBOOK]?.meta.title).toBe('Emma'));
  await ctx.index.save();
  drive.offline = true;
  await bootDevice(drive, device);
  expect(get(library).books[EBOOK]!.title).toBe('Emma');
});

it('without narration is never opened as audio, also not by an old copy of the book from before its file became an ebook', async () => {
  const app = await bootDevice(drive, newDevice('A'));
  await openPlain(app);
  const book = get(library).books[EBOOK]!;
  await expect(app.ctx.openBook(book)).rejects.toThrow('silent');
  await expect(app.ctx.openBook({ ...book, epub: undefined })).rejects.toThrow('silent');
  expect(app.ctx.controller.currentBookId).toBe(BOOK);
  expect(places().filter((name) => name.includes(EBOOK))).toEqual([]);
});

it('the open audiobook whose file is an ebook by now keeps its files when its place is looked up again', async () => {
  const { ctx, player } = await bootDevice(drive, newDevice('A'));
  await openPlain({ ctx, player } as BootedApp);
  const { chapters, parts } = get(indexEntries)[BOOK]!;
  const totalMs = get(controllerState)!.totalMs;
  drive.renameFile(BOOK, 'Tress of the Emerald Sea.epub');
  const at = new Date(Date.now() + 60_000).toISOString();
  const place = { partFileId: 'f-other', partOffsetMs: 600_000, bookPositionMs: 600_000, updatedAt: at, listenedAt: at };
  const record = { schemaVersion: 1, bookId: BOOK, speed: 1, finished: false, deviceId: 'other', deviceName: 'iPad', ...place };
  drive.addFile('appDataFolder', { name: `progress/${BOOK}.json`, text: JSON.stringify(record) });
  await ctx.controller.recheck();
  expect(isEbook(get(library).books[BOOK]!)).toBe(true);
  expect(get(positionMove)?.missing).toBe('unknown');
  expect(get(controllerState)).toMatchObject({ bookId: BOOK, bookMs: 600_000, totalMs });
  expect(get(indexEntries)[BOOK]).toMatchObject({ chapters, parts });
});

it('a remembered title is the one it has in the library, also while its file cannot be read', async () => {
  const record = { schemaVersion: 1, bookId: EBOOK, partFileId: '', partOffsetMs: 0, bookPositionMs: 5, speed: 1, finished: false, updatedAt: '2026-01-01T00:00:00Z', deviceId: 'x', deviceName: 'x' };
  drive.addFile('appDataFolder', { name: `progress/${EBOOK}.json`, text: JSON.stringify(record) });
  const real = drive.fetch;
  const fetch: typeof real = async (input, init) => {
    if (String(input).includes(`${EBOOK}?alt=media`)) throw new TypeError('Failed to fetch');
    return real(input, init);
  };
  Object.defineProperty(drive, 'fetch', { value: fetch });
  const { ctx } = await bootDevice(drive, newDevice('A'));
  await vi.waitFor(() => expect(get(indexEntries)[EBOOK]).toMatchObject({ unread: true, meta: { title: 'emma_v2' } }));
  drive.renameFile(EBOOK, 'Emma, final.epub');
  await ctx.refreshLibrary();
  expect(get(library).books[EBOOK]!.title).toBe('Emma, final');
  await ctx.loadProgress();
  expect(get(knownTitles)[EBOOK]!.title).toBe('Emma, final');
});

describe('the cover for listening (plan 4.3 Task 8)', () => {
  const image = (...bytes: number[]) => ({ mime: 'image/jpeg' as const, data: new Uint8Array(bytes) });
  const bytesOf = async (id: string): Promise<number[]> => [...new Uint8Array(await blobs.get(get(coverUrls)[id]!)!.arrayBuffer())];
  const blobs = new Map<string, Blob>();
  beforeEach(() => {
    vi.stubGlobal('Blob', NodeBlob); // jsdom's own doesn't survive IndexedDB
    let n = 0;
    Object.assign(URL, { createObjectURL: (b: Blob) => (blobs.set(`blob:${++n}`, b), `blob:${n}`) });
  });
  const AUDIO = `${EBOOK}!audio`;

  it('is a second one beside the book’s, on every device, and each is reset by itself', async () => {
    const { ctx } = await bootDevice(drive, newDevice('A'));
    await vi.waitFor(() => expect(blobs.has(get(coverUrls)[EBOOK]!)).toBe(true)); // not one of a test before
    const own = await bytesOf(EBOOK);
    expect(heardCover(get(coverUrls), EBOOK)).toBe(EBOOK);
    await ctx.services.saveAudioCover(EBOOK, image(7, 8, 9));
    await vi.waitFor(async () => expect(await bytesOf(AUDIO)).toEqual([7, 8, 9]));
    expect(heardCover(get(coverUrls), EBOOK)).toBe(AUDIO);
    expect(await bytesOf(EBOOK)).toEqual(own);
    await ctx.syncEdits();
    // What an older Bard finds: the book's own record isn't there, and this one says nothing of the book.
    expect(drive.appData(`edits/${EBOOK}.json`)).toBeNull();
    expect(Object.keys(JSON.parse(drive.appData(`edits/${AUDIO}.json`)!.text)).sort()).toEqual(['bookId', 'cover', 'schemaVersion']);

    const b = await bootDevice(drive, newDevice('B'));
    await vi.waitFor(async () => expect(await bytesOf(AUDIO)).toEqual([7, 8, 9]));
    expect(await b.ctx.books.coverUrl(EBOOK)).toBe(get(coverUrls)[AUDIO]);
    await b.ctx.services.saveBookEdit(EBOOK, {}, image(1, 2));
    await vi.waitFor(async () => expect(await bytesOf(EBOOK)).toEqual([1, 2]));
    await b.ctx.services.saveBookEdit(EBOOK, { cover: null });
    await vi.waitFor(async () => expect(await bytesOf(EBOOK)).toEqual(own));
    expect(await bytesOf(AUDIO)).toEqual([7, 8, 9]);
    await b.ctx.services.saveAudioCover(EBOOK, null);
    await vi.waitFor(() => expect(get(coverUrls)[AUDIO]).toBeUndefined());
    expect(await bytesOf(EBOOK)).toEqual(own);
  });
});

// @vitest-environment jsdom
/** An audiobook as the voice of its ebook, in the real app and on two devices. */
import { get } from 'svelte/store';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { controllerState, downloadStates, indexEntries, library, pairedBooks, progressByBook, shownLibrary } from '../../src/ui/stores/app';
import { ids } from '../fixtures/library-tree';
import { MS, pairEpub, range, said, transcriptOf } from '../fixtures/pairBook';
import { BOOK, bootDevice, newDevice, openPlain, type Device } from './devices';
import { FakeDrive } from './fakeDrive';
import { freshIndexedDB, MemFs, type BootedApp } from './harness';

const EBOOK = 'e-tress';
let drive: FakeDrive;
let phone: Device;
beforeEach(async () => {
  freshIndexedDB();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  drive = new FakeDrive();
  drive.addFile(ids.root, { id: EBOOK, name: 'tress.epub', mimeType: 'application/epub+zip', bytes: await pairEpub() });
  phone = newDevice('phone');
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
/** Another Bard has written the audiobook down. */
const write = (lines = said(range(0, 40))) => drive.putAppData(`transcripts/${BOOK}.json`, transcriptOf(BOOK, [{ fileId: BOOK, size: Number(drive.getFileRecord(BOOK)!.size), lines }]));
/** Small enough to be kept, and as long as what is said in it. */
const small = () => Object.assign(drive.getFileRecord(BOOK)!, { bytes: new Uint8Array(1_600_000), size: '1600000' });
const step = ({ ctx }: BootedApp) => get(ctx.pairing.pairs)[EBOOK]?.step;
const isReady = (app: BootedApp) => vi.waitFor(() => expect(step(app)).toBe('ready'), 8000);
const inPlayer = (bookId: string) => vi.waitFor(() => expect(get(controllerState)).toMatchObject({ bookId, awaitingDecision: false }), 4000);
const paired = async (device = phone): Promise<BootedApp> => {
  write();
  const app = await bootDevice(drive, device);
  await vi.waitFor(() => expect(get(indexEntries)[EBOOK]?.ebook).toBeDefined());
  await app.ctx.pairing.pair(EBOOK, BOOK);
  await isReady(app);
  return app;
};

it('once both are there they are one book, narrated, and the audiobook is in no list', async () => {
  const { ctx } = await paired();
  expect(get(pairedBooks).get(EBOOK)).toBe(BOOK);
  expect(get(shownLibrary).books[BOOK]).toBeUndefined();
  expect(get(library).books[BOOK]).toBeDefined();
  expect(get(indexEntries)[EBOOK]!.ebook).toMatchObject({ narrated: true });
  const n = await ctx.reading.narrationOf(EBOOK);
  expect(n.count).toBe(40);
  expect(Math.abs(n.sentence(20)!.beginMs - 20 * MS)).toBeLessThan(200);
  expect(get(progressByBook)[EBOOK]).toBeUndefined();
});

it('the place and the bookmarks come along, in the words that were heard, and go back when they are parted', async () => {
  write();
  const app = await bootDevice(drive, phone);
  const { ctx } = app;
  await vi.waitFor(() => expect(get(indexEntries)[EBOOK]?.ebook).toBeDefined());
  await openPlain(app);
  await ctx.controller.seekBook(25 * MS + 1000);
  await ctx.controller.saveNow();
  await ctx.sync.saveBookmarks(BOOK, [{ id: 'm1', label: 'Here', partFileId: BOOK, partOffsetMs: 7 * MS + 900, bookPositionMs: 7 * MS + 900, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() } as never]);
  const was = { ...get(progressByBook)[BOOK]! };
  await ctx.pairing.pair(EBOOK, BOOK);
  await isReady(app);
  const n = await ctx.reading.narrationOf(EBOOK);
  const sentenceOf = (p: { partFileId?: string; partOffsetMs?: number; bookPositionMs: number }) => {
    const heard = n.toAudio(p as never);
    return n.at(0, heard.partOffsetMs!)!.index;
  };
  expect(sentenceOf(get(progressByBook)[EBOOK]!)).toBe(25);
  expect(get(progressByBook)[EBOOK]!.listenedAt).toBe(was.listenedAt ?? was.updatedAt);
  expect(get(progressByBook)[BOOK]).toEqual(was);
  expect((await ctx.sync.loadBookmarks(EBOOK)).map((b) => [b.id, sentenceOf(b)])).toEqual([['m1', 7]]);
  // It stood in the player.
  await inPlayer(EBOOK);

  await ctx.controller.seekBook(31 * MS + 1000);
  await ctx.controller.saveNow();
  await ctx.pairing.part(EBOOK);
  expect(get(pairedBooks).size).toBe(0);
  expect(get(shownLibrary).books[BOOK]).toBeDefined();
  expect(get(indexEntries)[EBOOK]!.ebook!.narrated).toBe(false);
  expect(Math.abs(get(progressByBook)[BOOK]!.partOffsetMs! - 31 * MS)).toBeLessThan(1500);
  await inPlayer(BOOK);
});

it('without the text it waits, and becomes one book by itself once that is in Drive', async () => {
  const app = await bootDevice(drive, phone);
  await vi.waitFor(() => expect(get(indexEntries)[EBOOK]?.ebook).toBeDefined());
  await app.ctx.pairing.pair(EBOOK, BOOK);
  await vi.waitFor(() => expect(step(app)).toBe('text'));
  expect(get(shownLibrary).books[BOOK]).toBeDefined();
  write();
  await app.ctx.spoken.sync();
  await isReady(app);
});

it('another book stays another book, and is not looked at again', async () => {
  write(said(Array.from({ length: 40 }, (_, i) => `completely different words number ${i} about nothing that the ebook has anywhere in it`)));
  const app = await bootDevice(drive, phone);
  await vi.waitFor(() => expect(get(indexEntries)[EBOOK]?.ebook).toBeDefined());
  await app.ctx.pairing.pair(EBOOK, BOOK);
  await vi.waitFor(() => expect(step(app)).toBe('other'), 8000);
  expect(get(indexEntries)[EBOOK]!.ebook!.narrated).toBe(false);
  expect(get(shownLibrary).books[BOOK]).toBeDefined();
});

it('a second device has it from Drive, and where the first one was', async () => {
  const first = await paired();
  await first.ctx.openBook(get(library).books[EBOOK]!);
  await first.ctx.controller.seekBook(12 * MS + 500);
  await first.ctx.controller.saveNow();
  await first.ctx.sync.flush();
  const where = get(progressByBook)[EBOOK]!;
  await vi.waitFor(() => expect(drive.appData('pairs.json')?.text).toContain('ready'));
  const second = await bootDevice(drive, newDevice('boox'));
  await isReady(second);
  await vi.waitFor(() => expect(get(progressByBook)[EBOOK]).toMatchObject({ partFileId: where.partFileId, partOffsetMs: where.partOffsetMs }));
  expect((await second.ctx.reading.narrationOf(EBOOK)).count).toBe(40);
});

it('kept on the device, it is there without a connection: text and voice', async () => {
  small();
  const { ctx } = await paired();
  await ctx.downloads.download(get(library).books[EBOOK]!);
  await vi.waitFor(() => expect(get(downloadStates)[EBOOK]).toMatchObject({ state: 'done' }));
  drive.offline = true;
  const again = await bootDevice(drive, phone);
  await isReady(again);
  expect((await again.ctx.reading.narrationOf(EBOOK)).count).toBe(40);
});

const heardTo = async (app: BootedApp, ms: number): Promise<void> => {
  await app.ctx.openBook(get(library).books[EBOOK]!);
  await app.ctx.controller.seekBook(ms);
  await app.ctx.controller.saveNow();
};
const near = (ms: number) => vi.waitFor(() => expect(Math.abs((get(progressByBook)[BOOK]?.partOffsetMs ?? -1e9) - ms)).toBeLessThan(1500), 8000);

it('a second device that has the audiobook already keeps the ebook with it', async () => {
  small();
  write();
  const other = newDevice('boox');
  const had = { fileSinks: new MemFs() };
  const second = await bootDevice(drive, other, had);
  await second.ctx.downloads.download(get(library).books[BOOK]!);
  await vi.waitFor(() => expect(get(downloadStates)[BOOK]).toMatchObject({ state: 'done' }));
  const first = await paired();
  await vi.waitFor(() => expect(drive.appData('pairs.json')?.text).toContain('ready'));
  expect(step(first)).toBe('ready');
  const again = await bootDevice(drive, other, had);
  await isReady(again);
  await vi.waitFor(() => expect(get(downloadStates)[EBOOK]).toMatchObject({ state: 'done' }));
  expect(get(downloadStates)[EBOOK]).not.toHaveProperty('textOnly');
  drive.offline = true;
  const off = await bootDevice(drive, other, had);
  expect((await off.ctx.reading.narrationOf(EBOOK)).count).toBe(40);
});

it('deleted, the ebook leaves the audiobook with its download, and where the two were last', async () => {
  small();
  const app = await paired();
  await app.ctx.downloads.download(get(library).books[EBOOK]!, { narration: true });
  await vi.waitFor(() => expect(get(downloadStates)[EBOOK]).toMatchObject({ state: 'done' }));
  await heardTo(app, 22 * MS + 500);
  drive.addedByBard(EBOOK);
  await app.ctx.removing!.remove(get(library).books[EBOOK]!, { way: 'bard', ids: [EBOOK] } as never);
  await near(22 * MS + 500);
  expect(get(downloadStates)[BOOK]).toMatchObject({ state: 'done' });
  await vi.waitFor(() => expect(get(shownLibrary).books[BOOK]).toBeDefined());
});

it('gone from Drive by other hands, too, what was heard counts for the audiobook', async () => {
  const app = await paired();
  await heardTo(app, 22 * MS + 500);
  drive.trashFile(EBOOK);
  await app.ctx.refreshLibrary();
  await near(22 * MS + 500);
});

it('finished or reset as one book, the audiobook is so too afterwards', async () => {
  const app = await paired();
  await heardTo(app, 10 * MS + 500);
  await app.ctx.controller.pausePlaying();
  await app.ctx.pairing.part(EBOOK);
  await app.ctx.pairing.pair(EBOOK, BOOK);
  await isReady(app);
  await inPlayer(EBOOK);
  await app.ctx.services.markFinished(EBOOK, true);
  await app.ctx.pairing.part(EBOOK);
  expect(get(progressByBook)[BOOK]).toMatchObject({ finished: true });
  await app.ctx.pairing.pair(EBOOK, BOOK);
  await isReady(app);
  await inPlayer(EBOOK);
  await app.ctx.services.resetProgress(EBOOK);
  await app.ctx.pairing.part(EBOOK);
  expect(get(progressByBook)[BOOK]).toMatchObject({ finished: false, bookPositionMs: 0 });
});

it('a place of the audiobook that comes later moves the paused ebook in the player', async () => {
  const app = await paired();
  await heardTo(app, 5 * MS + 500);
  await app.ctx.controller.pausePlaying();
  await app.ctx.sync.save({ bookId: BOOK, partFileId: BOOK, partOffsetMs: 33 * MS + 500, bookPositionMs: 33 * MS + 500, speed: 1, finished: false, listenedAt: new Date(Date.now() + 1000).toISOString() });
  app.ctx.pairing.soon();
  await vi.waitFor(() => expect(Math.abs(get(controllerState)!.bookMs - 33 * MS)).toBeLessThan(1500), 8000);
  expect(get(controllerState)).toMatchObject({ bookId: EBOOK, playing: false });
});

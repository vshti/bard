// @vitest-environment jsdom
/** Plan 1.6.1: places by audio file, through the whole app and one FakeDrive. */
import { get } from 'svelte/store';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IndexEntry } from '../../src/core/library/index';
import { TREES_KEY } from '../../src/core/library/scan';
import type { ProgressRecord } from '../../src/core/sync/records';
import { controllerState, downloadedIds, indexEntries, library, positionMove } from '../../src/ui/stores/app';
import { ids } from '../fixtures/library-tree';
import { bootDevice, newDevice } from './devices';
import { FakeDrive } from './fakeDrive';

const EMPIRE = ids.finalEmpire;
const shown = () => get(library).books[EMPIRE]!;
const partIds = () => get(indexEntries)[EMPIRE]!.parts.map((p) => p.fileId);

let drive: FakeDrive;
beforeEach(() => void (drive = new FakeDrive()));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Another device stopped here. */
function heardElsewhere(partFileId: string, partOffsetMs: number, bookPositionMs: number): void {
  const at = new Date().toISOString();
  const record: ProgressRecord = {
    schemaVersion: 1,
    bookId: EMPIRE,
    partFileId,
    partOffsetMs,
    bookPositionMs,
    speed: 1,
    finished: false,
    updatedAt: at,
    listenedAt: at,
    deviceId: 'other',
    deviceName: 'iPad',
  };
  const name = `progress/${EMPIRE}.json`;
  if (drive.appData(name)) drive.writeAppData(name, JSON.stringify(record));
  else drive.addFile('appDataFolder', { name, text: JSON.stringify(record) });
}

/** A file in front of the others, which this device has not seen yet. */
function addInFront(): string {
  const bytes = drive.getFileRecord(shown().parts[0]!.fileId)!.bytes;
  const { id } = drive.addFile(ids.finalEmpire, { name: 'new.mp3', id: 'f-foreword', bytes });
  drive.renameFile(id, '0000 - Foreword.mp3'); // `addFile` alone is not in Drive's list of changes
  return id;
}

describe('a place in a file this device does not know yet', () => {
  it('the folder is listed again, and the book opens in that file', async () => {
    const { ctx, player } = await bootDevice(drive, newDevice('B'));
    const before = shown().parts.map((p) => p.fileId);
    heardElsewhere(addInFront(), 5, 5);
    await ctx.openBook(shown());
    expect(partIds()).toEqual(['f-foreword', ...before]);
    expect(player.loaded).toMatchObject({ partIndex: 0, offsetMs: 5 });
    expect(player.loaded!.sources.map((s) => s.fileId)).toEqual(partIds());
    expect(get(positionMove)?.missing).toBeUndefined();
  });

  it('the file is nowhere: about the same time, said so, and nothing is written', async () => {
    const { ctx, player } = await bootDevice(drive, newDevice('B'));
    heardElsewhere('f-gone', 5, 5);
    const record = drive.appData(`progress/${EMPIRE}.json`)!.text;
    await ctx.openBook(shown());
    expect(player.loaded).toMatchObject({ partIndex: 0, offsetMs: 5 });
    expect(get(positionMove)).toMatchObject({ bookId: EMPIRE, missing: 'gone', previous: null });
    await ctx.controller.saveIfChanged();
    await ctx.requestFlush();
    expect(JSON.parse(drive.appData(`progress/${EMPIRE}.json`)!.text)).toMatchObject({
      partFileId: 'f-gone',
      partOffsetMs: 5,
      listenedAt: JSON.parse(record).listenedAt,
    });
  });

  it('Drive cannot list the folder: about the same time, without saying the file is gone', async () => {
    const { ctx } = await bootDevice(drive, newDevice('B'));
    heardElsewhere('f-gone', 5, 5);
    vi.spyOn(ctx, 'refreshLibrary').mockRejectedValue(new TypeError('Failed to fetch'));
    await ctx.openBook(shown());
    expect(get(positionMove)?.missing).toBe('unknown');
  });
});

describe('the folder changes', () => {
  it('while a book is read to open it: the right file plays, and is saved', async () => {
    const { ctx, player } = await bootDevice(drive, newDevice('B'));
    await vi.waitFor(() => expect(get(indexEntries)[EMPIRE]).toBeDefined());
    const before = shown().parts.map((p) => p.fileId);
    heardElsewhere(before[2]!, 5, 9999);
    drive.getFileRecord(before[5]!)!.md5 = 'changed'; // so opening reads the files
    await ctx.local.del(TREES_KEY);
    await ctx.buildFromTrees((await ctx.scanner.refresh([ids.root])).trees);

    const index = ctx.index as unknown as { readEntry(book: { id: string }, key: string): Promise<IndexEntry> };
    const real = index.readEntry.bind(index);
    let go!: () => void;
    const until = new Promise<void>((resolve) => (go = resolve));
    let reading = false;
    vi.spyOn(index, 'readEntry').mockImplementation(async (book, key) => {
      const entry = await real(book, key);
      if (book.id === EMPIRE) {
        reading = true;
        await until;
      }
      return entry;
    });
    const opening = ctx.openBook(shown());
    await vi.waitFor(() => expect(reading).toBe(true));
    addInFront();
    await ctx.refreshLibrary();
    go();
    await opening;

    const { sources, partIndex } = player.loaded!;
    expect(sources[partIndex]!.fileId).toBe(before[2]);
    player.emitState('playing');
    player.emitPosition(partIndex, 1005);
    player.emitState('paused');
    await vi.waitFor(async () =>
      expect(await ctx.local.get(`progress/${EMPIRE}`)).toMatchObject({ partFileId: before[2], partOffsetMs: 1005 }),
    );
  });

  it('a file that has left the library while the book opens: no other file in its place', async () => {
    const { ctx, player } = await bootDevice(drive, newDevice('B'));
    await ctx.openBook(shown());
    const entry = get(indexEntries)[EMPIRE]!;
    const [first, ...others] = partIds();
    const book = shown();
    library.update((l) => ({ ...l, books: { ...l.books, [EMPIRE]: { ...book, parts: book.parts.slice(1) } } }));
    await ctx.controller.open(shown(), entry);
    expect(player.loaded!.sources[0]).toEqual({ fileId: first, url: '' });
    expect(player.loaded!.sources.slice(1).map((s) => s.fileId)).toEqual(others);
    for (const s of player.loaded!.sources.slice(1)) expect(s.url).toContain(s.fileId);
  });

  it('after a download: the new file is streamed, the others play from this device', async () => {
    const app = await bootDevice(drive, newDevice('B'));
    app.ctx.downloads.hasPart = (_book, fileId) => fileId !== 'f-foreword';
    addInFront();
    await app.ctx.refreshLibrary();
    downloadedIds.set(new Set([EMPIRE]));
    await app.ctx.openBook(shown());
    const [first, ...others] = app.player.loaded!.sources;
    expect(first).toMatchObject({ fileId: 'f-foreword', url: expect.stringContaining('stream/f-foreword') });
    expect(others.length).toBeGreaterThan(0);
    for (const s of others) expect(s.url).toContain(`local/${EMPIRE}/${s.fileId}`);
  });
});

describe('bookmarks', () => {
  it('the place is the one at the tap, though the list comes later', async () => {
    const { ctx, player } = await bootDevice(drive, newDevice('B'));
    await ctx.openBook(shown());
    const [first] = partIds();
    const { durationMs } = get(indexEntries)[EMPIRE]!.parts[0]!;
    await ctx.controller.togglePlay();
    player.emitPosition(0, durationMs + 5_000); // longer than its length was thought to be
    const adding = ctx.services.addBookmark(EMPIRE, get(controllerState)!.bookMs);
    player.emitPosition(1, 100);
    const [bm] = await adding;
    expect(bm).toMatchObject({ partFileId: first, partOffsetMs: durationMs + 5_000 });
  });

  it('a new one is found in its file after the folder changed; one of an older version by its time', async () => {
    const { ctx, player } = await bootDevice(drive, newDevice('B'));
    await ctx.openBook(shown());
    const parts = get(indexEntries)[EMPIRE]!.parts;
    const inThird = parts[0]!.durationMs + parts[1]!.durationMs + 7;
    const [bm] = await ctx.services.addBookmark(EMPIRE, inThird);
    expect(bm).toMatchObject({ bookPositionMs: inThird, partFileId: parts[2]!.fileId, partOffsetMs: 7 });
    const old = { id: 'old', bookPositionMs: inThird, createdAt: '2026-01-01T00:00:00.000Z' };
    await ctx.sync.saveBookmarks(EMPIRE, [old]);

    addInFront();
    await ctx.refreshLibrary();
    await ctx.openBook(shown());
    expect(get(indexEntries)[EMPIRE]!.parts).toHaveLength(parts.length + 1);
    await ctx.controller.seekPlace(bm!);
    expect(player.loaded).toMatchObject({ partIndex: 3, offsetMs: 7 });
    const stored = (await ctx.services.loadBookmarks(EMPIRE)).find((b) => b.id === 'old')!;
    expect(stored).toEqual(old);
    await ctx.controller.seekPlace(stored);
    expect(player.loaded).toMatchObject({ partIndex: 2, offsetMs: 7 });
  });
});

/** Plan 4.3 Task 4: the narration opened at a page, and the player standing back while the page has the place. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IndexEntry } from '../../../src/core/library';
import { toFilePlace } from '../../../src/core/reading/units';
import type { FilePlace } from '../../../src/core/sync/place';
import type { Book } from '../../../src/core/types';
import { twoChapters } from '../../fakes/narration';
import { at, BOOK, device, Drive, settle, START } from './placeDevices';

const n = twoChapters();
const page = (chapter: number, unit: number): FilePlace => toFilePlace({ chapter, unit }, 'E', n.table.chapters);
const book = { id: BOOK, title: BOOK } as Book;
const entry: IndexEntry = { bookId: BOOK, partsKey: 'E', meta: { title: BOOK }, ebook: { narrated: true }, parts: n.parts.parts, chapters: n.chapters };
const SAVED = { bookId: BOOK, speed: 1, finished: false };

beforeEach(() => void vi.useFakeTimers({ now: START }));
afterEach(() => void vi.useRealTimers());

const spot = (d: ReturnType<typeof device>): number[] => [d.player.part, d.player.ms];

describe('openHere', () => {
  it('goes to the page without asking Drive, and stores nothing before it is heard', async () => {
    const a = device(new Drive(), 'a', { narration: n });
    await a.sync.save({ ...SAVED, ...page(1, 1000), speed: 1.5 });
    const [open, save] = [vi.spyOn(a.sync, 'open'), vi.spyOn(a.sync, 'save')];
    expect(await a.controller.openHere(book, entry, page(1, 1000))).toBe(true);
    expect(spot(a)).toEqual([0, 80_000]);
    expect(a.state()).toMatchObject({ speed: 1.5, awaitingDecision: false });
    await a.controller.saveIfChanged();
    expect(open).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
    await a.controller.togglePlay();
    expect(spot(a)).toEqual([0, 80_000]);
    expect(a.player.state).toBe('playing');
  });

  it('loads nothing anew for the book that is open, and closes a question', async () => {
    const drive = new Drive();
    const a = device(drive, 'a', { narration: n });
    await a.open(entry);
    await a.hear(0, 1);
    const load = vi.spyOn(a.player, 'load');
    const save = vi.spyOn(a.sync, 'save');
    expect(await a.controller.openHere(book, entry, page(2, 100))).toBe(true);
    expect(spot(a)).toEqual([1, 8000]);
    expect(load).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled(); // also not for the new chapter
  });

  it('loads anew when the same names lie elsewhere: the EPUB was replaced', async () => {
    const a = device(new Drive(), 'a', { narration: n });
    await a.open(entry);
    const load = vi.spyOn(a.player, 'load');
    (a.controller as unknown as { sourcesFor: unknown }).sourcesFor = (_: string, e: IndexEntry) => e.parts.map((p) => ({ fileId: p.fileId, url: `${p.fileId}?at=9` }));
    expect(await a.controller.openHere(book, entry, page(1, 500))).toBe(true);
    expect(load).toHaveBeenCalledOnce();
    expect(load.mock.calls[0]![0][0]!.url).toMatch(/at=9$/);
    expect(spot(a)).toEqual([0, 40_000]);
  });

  it('stores nothing while it is still on its way there', async () => {
    const a = device(new Drive(), 'a', { narration: n });
    await a.open(entry);
    await a.hear(0, 1);
    a.controller.park(() => {});
    at(30);
    await a.sync.save({ ...SAVED, ...page(2, 2000) });
    const { seek } = a.player;
    a.player.seek = async (part, ms) => {
      await new Promise((r) => setTimeout(r, 500));
      await seek.call(a.player, part, ms);
    };
    const here = a.controller.openHere(book, entry, page(2, 2000));
    await vi.advanceTimersByTimeAsync(100);
    a.controller.setSpeed(1.5);
    await a.controller.saveNow();
    await vi.advanceTimersByTimeAsync(500);
    expect(await here).toBe(true);
    expect(a.local()).toMatchObject(page(2, 2000));
    expect(a.controller.isParked).toBe(false);
  });

  it('loads a book that only stood open with a question', async () => {
    const drive = new Drive();
    const b = device(drive, 'b', { narration: n });
    await b.sync.save({ ...SAVED, ...page(2, 2000) });
    await b.sync.flush();
    const a = device(drive, 'a', { narration: n, follow: false });
    await a.sync.save({ ...SAVED, ...page(1, 0) });
    await a.open(entry);
    expect(a.asked()).not.toBeNull();
    const load = vi.spyOn(a.player, 'load');
    expect(await a.controller.openHere(book, entry, page(1, 500))).toBe(true);
    expect(load).toHaveBeenCalledOnce();
    expect(a.asked()).toBeNull();
    expect(spot(a)).toEqual([0, 40_000]);
  });

  it('gives way to another opening', async () => {
    const a = device(new Drive(), 'a', { narration: n });
    const here = a.controller.openHere(book, entry, page(1, 500));
    const other = a.open(entry);
    expect(await here).toBe(false);
    expect((await other).kind).toBe('none');
  });
});

describe('parked', () => {
  it('stores nothing, asks nothing and shows nothing', async () => {
    const drive = new Drive();
    const a = device(drive, 'a', { narration: n });
    await a.open(entry);
    await a.hear(0, 1);
    expect(a.local()).toMatchObject({ partFileId: 'E!a0.mp3', partOffsetMs: 60_000 });
    a.controller.park(() => {});
    await a.sync.save({ ...SAVED, ...page(1, 2000) });
    const [open, save] = [vi.spyOn(a.sync, 'open'), vi.spyOn(a.sync, 'save')];
    at(20);
    const b = device(drive, 'b', { narration: n });
    await b.sync.open(BOOK);
    await b.sync.save({ ...SAVED, ...page(2, 3000) });
    await b.sync.flush();
    await a.controller.recheck();
    await a.controller.saveIfChanged();
    await a.controller.saveNow();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(open).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
    expect(a.moved()).toBeNull();
    expect(spot(a)).toEqual([0, 60_000]);
  });

  it('gives Play from outside to the page, also when the sound starts by itself', async () => {
    const a = device(new Drive(), 'a', { narration: n });
    await a.open(entry);
    const onPlay = vi.fn();
    a.controller.park(onPlay);
    a.player.handlers.play!();
    a.player.handlers.seekForward!();
    a.player.handlers.nextTrack!();
    await settle();
    expect(onPlay).toHaveBeenCalledTimes(1);
    expect(spot(a)).toEqual([0, 0]);
    await a.player.play();
    expect(onPlay).toHaveBeenCalledTimes(2);
    expect(a.player.state).toBe('paused');
    expect(a.state().playing).toBe(false);
  });

  it('finished is still a word for the book, on the page it has', async () => {
    const a = device(new Drive(), 'a', { narration: n });
    await a.open(entry);
    a.controller.park(() => {});
    await a.sync.save({ ...SAVED, ...page(1, 2000) });
    await a.controller.markFinished(true);
    expect(a.local()).toMatchObject({ ...page(1, 2000), finished: true });
  });

  it('ends with openHere', async () => {
    const a = device(new Drive(), 'a', { narration: n });
    await a.open(entry);
    a.controller.park(() => {});
    await a.controller.openHere(book, entry, page(1, 500));
    await a.hear(0, 1);
    expect(a.local()).toMatchObject({ partFileId: 'E!a0.mp3', partOffsetMs: 60_000 });
  });
});

it.each([[true, 1], [false, 0.5]])('at the end of the sound the book is finished: %s, when that is so much of it', async (finished, share) => {
  const chapters = n.table.chapters.map((c, i) => (i === 2 ? { ...c, units: Math.round(5000 / share) } : c));
  const { Narration } = await import('../../../src/core/reading/narration');
  const own = new Narration('E', { ...n.table, chapters });
  const a = device(new Drive(), 'a', { narration: own });
  await a.open(entry);
  await a.controller.togglePlay();
  a.player.hear(1, 400 / 60);
  a.player.emit('ended');
  await settle();
  expect(a.local()).toMatchObject({ finished, partFileId: 'E!a1.mp3', partOffsetMs: 400_000 });
});

describe('a skip in a narrated ebook', () => {
  it('lands on the start of a sentence, back and forward, also across files', async () => {
    const a = device(new Drive(), 'a', { narration: n });
    await a.open(entry);
    await a.controller.seekPlace(n.placeAt(0, 41_500)); // a sentence starts every 4 s
    await a.controller.skip(-15_000);
    expect(spot(a)).toEqual([0, 24_000]);
    await a.controller.skip(30_000);
    expect(spot(a)).toEqual([0, 52_000]);
    await a.controller.skip(1_000); // the one that is on would be no step forward
    expect(spot(a)).toEqual([0, 56_000]);
    await a.controller.seekPlace(n.placeAt(0, 390_000));
    await a.controller.skip(15_000);
    expect(spot(a)).toEqual([1, 4_000]);
    await a.controller.skip(-15_000);
    expect(spot(a)).toEqual([0, 388_000]);
  });
});

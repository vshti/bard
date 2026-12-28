/** Plan 4.3 Task 3: a place in an ebook is a page or a moment of its sound, and each device can open the other's. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { partsOf, toFilePlace, UNIT_MS } from '../../../src/core/reading/units';
import { bookMsIn, findIn, placeDistance, samePlace, type FilePlace } from '../../../src/core/sync/place';
import type { IndexEntry } from '../../../src/core/library';
import { progressOf } from '../../../src/ui/libraryView';
import { twoChapters } from '../../fakes/narration';
import { at, BOOK, device, Drive, settle, START } from './placeDevices';

const n = twoChapters();
const page = (chapter: number, unit: number): FilePlace => toFilePlace({ chapter, unit }, 'E', n.table.chapters);
const heard = (file: number, ms: number): FilePlace => n.placeAt(file, ms);
const text = partsOf('E', n.table.chapters, true);

describe('two places', () => {
  it('of one form: as before', () => {
    expect(placeDistance(heard(0, 4000), heard(0, 9000), n.parts)).toBe(5000);
    expect(placeDistance(heard(0, 399_000), heard(1, 1000), n.parts)).toBe(2000);
    expect(placeDistance(page(1, 10), page(1, 60), n.parts)).toBe(50 * UNIT_MS);
    expect(placeDistance(page(1, 4990), page(2, 10), n.parts)).toBe(20 * UNIT_MS);
  });
  it('of two forms: by the text', () => {
    // 41 s in the sound is the sentence at 500, and so is that page.
    expect(placeDistance(heard(0, 41_000), page(1, 500), n.parts)).toBe(0);
    expect(samePlace(heard(0, 41_000), page(1, 2000), n.parts)).toBe(false);
    // The foreword is not the first spoken sentence, though the voice would start there.
    expect(samePlace(page(0, 0), heard(0, 0), n.parts)).toBe(false);
    expect(samePlace({ partFileId: '', partOffsetMs: 0, bookPositionMs: 0 }, heard(0, 0), n.parts)).toBe(true);
  });
  it('and without the sound at hand: by the time in the text that comes with it', () => {
    expect(placeDistance(heard(0, 41_000), page(1, 500), text)).toBe(0);
    expect(placeDistance(heard(0, 41_000), heard(1, 0), text)).toBe(4500 * UNIT_MS);
    expect(placeDistance(heard(0, 41_000), page(1, 500), partsOf('E', n.table.chapters, false))).toBeNull();
    expect(placeDistance(heard(0, 41_000), page(1, 500))).toBeNull();
    // A chapter of another edition can't be told.
    expect(placeDistance({ ...page(1, 500), partFileId: 'E!old.xhtml' }, page(1, 500), text)).toBeNull();
  });
  it('are found in the other form, or by the time in the text', () => {
    expect(findIn(page(2, 100), n.parts)).toEqual({ partIndex: 1, offsetMs: 8000, gone: false });
    expect(findIn({ ...page(2, 100), partFileId: 'E!old.xhtml' }, n.parts)).toEqual({ partIndex: 1, offsetMs: 8000, gone: true });
    expect(bookMsIn(page(2, 100), n.parts)).toBe(408_000);
    expect(bookMsIn(heard(1, 8000), text)).toBe(7100 * UNIT_MS);
  });
  it('say how far the book is by the text', () => {
    const entry = { ebook: { narrated: true, textMs: 12_000 * UNIT_MS }, parts: n.parts.parts, chapters: [] } as unknown as IndexEntry;
    expect(progressOf(entry, heard(1, 8000))).toEqual({ ms: 7100 * UNIT_MS, totalMs: 12_000 * UNIT_MS });
    expect(progressOf(entry, page(2, 100))).toEqual({ ms: 7100 * UNIT_MS, totalMs: 12_000 * UNIT_MS });
  });
});

describe('the player', () => {
  beforeEach(() => void vi.useFakeTimers({ now: START }));
  afterEach(() => void vi.useRealTimers());
  const entry: IndexEntry = { bookId: BOOK, partsKey: 'E', meta: { title: BOOK }, ebook: { narrated: true }, parts: n.parts.parts, chapters: n.chapters };

  it.each([['of this device', 'a'], ['of another one', 'b']])('stands at the sentence of a page %s, which stays the place', async (_, from) => {
    const drive = new Drive();
    const reader = device(drive, from, { narration: n });
    await reader.sync.save({ bookId: BOOK, ...page(2, 110), speed: 1, finished: false });
    await reader.sync.flush();
    at(5);
    const a = device(drive, 'a', { narration: n, ...(from === 'a' ? { kv: reader.kv } : {}) });
    const save = vi.spyOn(a.sync, 'save');
    await a.open(entry);
    expect([a.player.part, a.player.ms]).toEqual([1, 12_000]);
    expect(a.state().bookMs).toBe(412_000);
    expect(a.state().chapterIndex).toBe(1);
    expect(a.controller.isAt(page(2, 110))).toBe(true);
    // Hidden, looked for again, marked: it is still that page.
    const load = vi.spyOn(a.player, 'load');
    await a.controller.saveIfChanged();
    await a.controller.recheck();
    expect(save).not.toHaveBeenCalled();
    expect(load).not.toHaveBeenCalled();
    await a.controller.markFinished(true);
    expect(a.local()).toMatchObject({ ...page(2, 110), finished: true });
    // Heard on: a moment of the sound.
    await a.controller.markFinished(false);
    await a.controller.togglePlay();
    expect([a.player.part, a.player.ms]).toEqual([1, 12_000]); // not some seconds before
    a.player.hear(1, 1);
    a.player.pause();
    await settle();
    expect(a.local()).toMatchObject({ partFileId: 'E!a1.mp3', partOffsetMs: 60_000, bookPositionMs: (7000 + 750) * UNIT_MS });
  });

  it('follows a page that was read elsewhere, and Undo leads back to the sound', async () => {
    const drive = new Drive();
    const a = device(drive, 'a', { narration: n });
    await a.open(entry);
    await a.hear(0, 1);
    await a.sync.flush();
    at(30);
    const b = device(drive, 'b', { narration: n });
    await b.sync.open(BOOK);
    await b.sync.save({ bookId: BOOK, ...page(2, 2000), speed: 1, finished: false });
    await b.sync.flush();
    await a.controller.recheck();
    expect([a.player.part, a.player.ms]).toEqual([1, 160_000]);
    expect(a.moved()).toMatchObject({ toMs: 560_000, deviceName: 'b' });
    await a.controller.undoMove();
    expect([a.player.part, a.player.ms]).toEqual([0, 60_000]);
  });

  it('goes to a page that was marked, and marks a moment', async () => {
    const a = device(new Drive(), 'a', { narration: n });
    await a.open(entry);
    await a.controller.seekPlace(page(1, 1000));
    expect([a.player.part, a.player.ms]).toEqual([0, 80_000]);
    expect(a.moved()).toBeNull();
    expect(a.controller.placeAt(81_000)).toEqual({ partFileId: 'E!a0.mp3', partOffsetMs: 81_000, bookPositionMs: 3000 * UNIT_MS });
    expect(a.controller.msOf(page(2, 0))).toBe(400_000);
  });
});

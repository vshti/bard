/**
 * Plan 3.1, final review I1: storage refuses a save, and another book is tapped. The last place of the first book is
 * stored then, or the first book stays open; and nothing of it is ever stored for the other one.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { Book } from '../../../src/core/types';
import { PlaceNotSavedError } from '../../../src/core/player/controller';
import type { ProgressRecord } from '../../../src/core/sync/records';
import { BOOK, Drive, Kv, MIN, START, at, device, real, savedAt } from './placeDevices';

/** Storage that refuses places while `refuses`, after `afterMs`. */
class FullKv extends Kv {
  refuses = false;
  afterMs = 0;
  tried = 0;
  override set = async <T>(key: string, v: T): Promise<void> => {
    if (key.startsWith('progress/')) {
      this.tried++;
      const { refuses } = this;
      if (this.afterMs) await new Promise((resolve) => setTimeout(resolve, this.afterMs));
      if (refuses) throw new DOMException('full', 'QuotaExceededError');
    }
    this.map.set(key, v);
  };
}

let others: NodeJS.UnhandledRejectionListener[];
beforeEach(() => {
  vi.useFakeTimers();
  at(0);
  // A save nobody waits for (the ticker's, a pause's) fails without a word: M4 of the review, left as it is.
  others = process.listeners('unhandledRejection');
  process.removeAllListeners('unhandledRejection');
  process.on('unhandledRejection', () => {});
});
afterEach(async () => {
  vi.useRealTimers();
  await new Promise((resolve) => setImmediate(resolve));
  process.removeAllListeners('unhandledRejection');
  for (const other of others) process.on('unhandledRejection', other);
});

describe.each(['web', 'android'])('%s', (where) => {
  function phone(drive = new Drive()) {
    const kv = new FullKv();
    const d = device(drive, 'phone', { kv, ...(where === 'android' ? { owns: () => true } : {}) });
    const tap = (id: string, file: string) =>
      d.controller.open({ id, title: id } as Book, { ...real([file]), bookId: id });
    const place = (id: string) => {
      const record = kv.map.get(`progress/${id}`) as ProgressRecord | undefined;
      return record && savedAt(record);
    };
    return { ...d, kv, place, tap, tapB: () => tap('book-2', 'g1') };
  }
  type Phone = ReturnType<typeof phone>;

  /** Book A plays, and its last stored place is f1@10. */
  async function listening(drive?: Drive): Promise<Phone> {
    const d = phone(drive);
    await d.open(real(['f1', 'f2']));
    await d.hear(0, 10);
    expect(d.place(BOOK)).toBe('f1@10');
    await d.controller.togglePlay();
    d.player.hear(0, 25);
    return d;
  }
  const later = (ms: number) => vi.advanceTimersByTimeAsync(ms);

  test("the pause's save fails; a minute later storage works again, and the other book takes nothing with it", async () => {
    const d = await listening();
    d.kv.refuses = true;
    d.player.pause();
    await later(0);
    expect(d.place(BOOK)).toBe('f1@10');
    d.kv.refuses = false;
    await later(MIN);
    await d.tapB();
    expect([d.state().bookId, d.place(BOOK), d.place('book-2')]).toEqual(['book-2', 'f1@25', undefined]);
  });

  test("the pause's save fails 50 ms after the tap on the other book", async () => {
    const d = await listening();
    d.kv.refuses = true;
    d.kv.afterMs = 50;
    const tapped = d.tapB(); // it pauses
    await later(10);
    d.kv.refuses = false;
    await later(1_000);
    await tapped;
    expect([d.state().bookId, d.place(BOOK), d.place('book-2')]).toEqual(['book-2', 'f1@25', undefined]);
  });

  test('storage stays broken: the book stays open, and the next tap stores its place once storage works', async () => {
    const d = await listening();
    d.kv.refuses = true;
    const failure = await d.tapB().catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(PlaceNotSavedError);
    expect((failure as PlaceNotSavedError).title).toBe(BOOK);
    expect([d.state().bookId, d.state().bookMs, d.state().playing, d.state().awaitingDecision]).toEqual([BOOK, 25 * MIN, false, false]);
    await later(MIN);
    await expect(d.tapB()).rejects.toThrow(PlaceNotSavedError);
    d.kv.refuses = false;
    await later(MIN);
    await d.tapB();
    expect([d.state().bookId, d.place(BOOK), d.place('book-2')]).toEqual(['book-2', 'f1@25', undefined]);
  });

  test('paused, with a place sought since: the same', async () => {
    const d = await listening();
    d.player.pause();
    await later(0);
    await d.controller.seekBook(40 * MIN);
    d.kv.refuses = true;
    await expect(d.tapB()).rejects.toThrow(PlaceNotSavedError);
    expect([d.state().bookId, d.state().bookMs]).toEqual([BOOK, 40 * MIN]);
    d.kv.refuses = false;
    await later(MIN);
    await d.tapB();
    expect([d.state().bookId, d.place(BOOK), d.place('book-2')]).toEqual(['book-2', 'f1@40', undefined]);
  });

  test('a second tap while the save of the first one is failing: the place is stored before the last book opens', async () => {
    const d = await listening();
    d.player.pause();
    await later(0);
    await d.controller.seekBook(40 * MIN);
    d.kv.refuses = true;
    d.kv.afterMs = 50;
    const first = d.tapB().catch(() => 'refused');
    await later(10);
    const second = d.tap('book-3', 'h1');
    d.kv.refuses = false;
    await later(1_000);
    await Promise.all([first, second]);
    expect([d.state().bookId, d.place(BOOK), d.place('book-2'), d.place('book-3')]).toEqual(['book-3', 'f1@40', undefined, undefined]);
  });

  test('an older save that fails late does not undo a newer one that is stored', async () => {
    const d = await listening();
    d.kv.refuses = true;
    d.kv.afterMs = 50;
    const older = d.controller.saveNow().catch(() => 'refused');
    await later(10);
    d.player.hear(0, 26);
    d.kv.refuses = false;
    const newer = d.controller.saveNow();
    await later(1_000);
    expect([await older, await newer]).toEqual(['refused', undefined]);
    const { tried } = d.kv;
    await d.controller.saveIfChanged();
    expect([d.place(BOOK), d.kv.tried]).toEqual(['f1@26', tried]);
  });

  test('an upload that never ends does not hold the other book up', async () => {
    const drive = new Drive();
    const d = await listening(drive);
    drive.put = () => new Promise(() => {});
    d.player.pause();
    await later(0);
    const tapped = d.tapB();
    await later(0);
    expect(d.state().bookId).toBe('book-2');
    await tapped;
    expect([d.place(BOOK), Date.now() - START]).toEqual(['f1@25', 0]);
  });
});

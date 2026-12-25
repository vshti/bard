/**
 * Plan 3.1, final review I1: storage refuses a save, and another book is tapped. The last place of the first book is
 * stored then, or the first book stays open; and nothing of it is ever stored for the other one.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { Book } from '../../../src/core/types';
import { PlaceNotSavedError } from '../../../src/core/player/controller';
import { NEVER_LISTENED, type ProgressRecord } from '../../../src/core/sync/records';
import { BOOK, Drive, Kv, MIN, START, at, device, real, savedAt } from './placeDevices';

/** Storage that refuses places while `refuses`, after `afterMs`. */
class FullKv extends Kv {
  refuses = false;
  afterMs = 0;
  tried = 0;
  override set = async <T>(key: string, v: T) => {
    if (key.startsWith('progress/')) {
      this.tried++;
      const { refuses } = this;
      if (this.afterMs) await new Promise((resolve) => setTimeout(resolve, this.afterMs));
      if (refuses) throw new DOMException('full', 'QuotaExceededError');
    }
    return void this.map.set(key, v);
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

  /**
   * Re-review N1: the save fails at 10:20, f1@25 by then. The iPad hears on to f1@40 at 11:00, and at 12:00 storage
   * works again. What was heard at 10:20 must not pass for heard at 12:00.
   */
  describe('a place saved at a second try keeps the time it was heard at', () => {
    const iso = (min: number) => new Date(START + min * MIN).toISOString();
    const stored = (d: Phone, id = BOOK) => d.kv.map.get(`progress/${id}`) as ProgressRecord;

    async function failedAt20(drive: Drive): Promise<Phone> {
      const d = await listening(drive);
      at(20);
      d.player.hear(0, 24);
      d.player.hear(0, 25);
      d.kv.refuses = true;
      d.player.pause();
      await later(0);
      expect(d.place(BOOK)).toBe('f1@10');
      return d;
    }
    async function iPadAt60(drive: Drive) {
      at(60);
      const iPad = device(drive, 'ipad');
      await iPad.open(real(['f1', 'f2']));
      await iPad.hear(0, 40);
      expect(savedAt(drive.record())).toBe('f1@40');
    }
    /** Where a device that never had the book opens it. */
    async function opensAt(drive: Drive) {
      const other = device(drive, 'new');
      await other.open(real(['f1', 'f2']));
      await later(0);
      return other.player.where();
    }
    const ways: Array<[string, (d: Phone) => Promise<unknown>]> = [
      ['another book is tapped', (d) => d.tapB()],
      ['the page is hidden', (d) => d.controller.saveIfChanged()],
    ];

    describe.each(ways)('%s', (_way, again) => {
      async function secondTry(d: Phone) {
        at(120);
        d.kv.refuses = false;
        await again(d);
        await later(0);
      }

      test('the iPad heard further in between: its place wins, and stays in Drive', async () => {
        const drive = new Drive();
        const d = await failedAt20(drive);
        await iPadAt60(drive);
        await secondTry(d);
        expect(savedAt(drive.record())).toBe('f1@40');
        expect(await opensAt(drive)).toBe('f1@40');
        expect([savedAt(drive.record()), drive.record().listenedAt]).toEqual(['f1@40', iso(60)]);
      });

      test('nobody else heard it: the place is stored, as heard at 10:20', async () => {
        const drive = new Drive();
        const d = await failedAt20(drive);
        await secondTry(d);
        expect([savedAt(stored(d)), stored(d).listenedAt]).toEqual(['f1@25', iso(20)]);
        expect([savedAt(drive.record()), drive.record().listenedAt]).toEqual(['f1@25', iso(20)]);
      });

      test('several tries fail', async () => {
        const drive = new Drive();
        const d = await failedAt20(drive);
        for (const min of [30, 40]) {
          at(min);
          await d.controller.saveNow().catch(() => {});
        }
        await iPadAt60(drive);
        at(70);
        await d.controller.saveIfChanged().catch(() => {});
        await secondTry(d);
        expect(await opensAt(drive)).toBe('f1@40');
      });

      test('back at the start of the book: that is a place as any other', async () => {
        const drive = new Drive();
        const d = await listening(drive);
        d.player.pause();
        await later(0);
        at(20);
        await d.controller.seekBook(0);
        d.kv.refuses = true;
        await d.controller.saveNow().catch(() => {});
        await iPadAt60(drive);
        await secondTry(d);
        expect(await opensAt(drive)).toBe('f1@40');
      });

      test('the clock was set back before it was heard: later than the place before, earlier than the iPad', async () => {
        const drive = new Drive();
        const d = await listening(drive);
        at(-60);
        d.player.hear(0, 24);
        d.player.hear(0, 25);
        d.kv.refuses = true;
        d.player.pause();
        await later(0);
        await iPadAt60(drive);
        await secondTry(d);
        expect(await opensAt(drive)).toBe('f1@40');
      });

      test('the clock was set back, and nobody else heard it: the place wins over the one before', async () => {
        const drive = new Drive();
        const d = await listening(drive);
        at(-60);
        d.player.hear(0, 24);
        d.player.hear(0, 25);
        d.kv.refuses = true;
        d.player.pause();
        await later(0);
        at(-30);
        d.kv.refuses = false;
        await again(d);
        await later(0);
        expect([savedAt(drive.record()), Date.parse(drive.record().listenedAt!)]).toEqual(['f1@25', START + 1]);
        expect(await opensAt(drive)).toBe('f1@25');
      });

      test('played on since: that is new listening, with its own time', async () => {
        const drive = new Drive();
        const d = await listening(drive);
        at(20);
        d.kv.refuses = true;
        await d.controller.saveNow().catch(() => {});
        await iPadAt60(drive);
        at(120);
        d.player.hear(0, 26);
        d.player.pause();
        await later(0);
        await secondTry(d);
        expect(await opensAt(drive)).toBe('f1@26');
        expect(drive.record().listenedAt).toBe(iso(120));
      });

      test('gone elsewhere, and back to the very same place since: new as well', async () => {
        const drive = new Drive();
        const d = await failedAt20(drive);
        await iPadAt60(drive);
        at(120);
        await d.controller.seekBook(30 * MIN);
        await d.controller.seekBook(25 * MIN);
        await secondTry(d);
        expect(await opensAt(drive)).toBe('f1@25');
        expect(drive.record().listenedAt).toBe(iso(120));
      });
    });

    test('a second try while the first is still under way', async () => {
      const drive = new Drive();
      const d = await listening(drive);
      at(20);
      d.kv.refuses = true;
      d.kv.afterMs = 50;
      d.player.pause();
      await later(10);
      d.kv.refuses = false;
      await iPadAt60(drive); // the first one ended at the start of this
      at(120);
      const second = d.controller.saveNow();
      await later(1_000);
      await second;
      expect(await opensAt(drive)).toBe('f1@40');
    });

    test('a book opened and never heard stays never heard', async () => {
      const d = phone();
      await d.open(real(['f1', 'f2']));
      d.kv.refuses = true;
      await d.controller.saveNow().catch(() => {});
      at(120);
      d.kv.refuses = false;
      await d.controller.saveNow();
      expect([savedAt(stored(d)), stored(d).listenedAt]).toEqual(['f1@0', NEVER_LISTENED]);
    });

    test('the same file and offset in another book has its own time', async () => {
      const d = await failedAt20(new Drive());
      at(120);
      d.kv.refuses = false;
      await d.tap('book-2', 'f1');
      await d.hear(0, 25);
      expect([d.place('book-2'), stored(d, 'book-2').listenedAt]).toEqual(['f1@25', iso(120)]);
      expect([d.place(BOOK), stored(d).listenedAt]).toEqual(['f1@25', iso(20)]);
    });

    test('marked as finished, or another speed, after the failed save: stored with it', async () => {
      const drive = new Drive();
      const d = await failedAt20(drive);
      at(30);
      d.kv.refuses = false;
      d.controller.setSpeed(1.5);
      await d.controller.saveIfChanged();
      await later(0);
      expect(drive.record()).toMatchObject({ partOffsetMs: 25 * MIN, speed: 1.5, finished: false, listenedAt: iso(20) });
      await d.controller.markFinished(true);
      await later(0);
      expect(drive.record()).toMatchObject({ partOffsetMs: 25 * MIN, speed: 1.5, finished: true, listenedAt: iso(20) });
    });

    test('marked as finished after the iPad heard further: its place stays', async () => {
      const drive = new Drive();
      const d = await failedAt20(drive);
      await iPadAt60(drive);
      at(120);
      d.kv.refuses = false;
      await d.controller.markFinished(true);
      await later(0);
      expect(savedAt(drive.record())).toBe('f1@40');
    });
  });
});

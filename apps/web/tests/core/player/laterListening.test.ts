/**
 * Something decided before a wait is applied after it: an answer whose upload
 * is slow, a look, a seek. What was listened to meanwhile must stay. Web parts
 * only.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { entryOf, type ProgressRecord } from '../../../src/core/sync/records';
import { BOOK, Drive, MIN, PROGRESS, START, THREE, at, device, real, savedAt, settle } from './placeDevices';

const iso = (min: number) => new Date(START + min * MIN).toISOString();

/** Uploads can be slow. */
class SlowDrive extends Drive {
  private slow: Promise<void> | null = null;
  private end = () => {};
  hold() {
    this.slow = new Promise((resolve) => (this.end = resolve));
  }
  async land() {
    this.slow = null;
    this.end();
    await settle();
  }
  constructor() {
    super();
    const put = this.put;
    this.put = async (name, text) => {
      await this.slow;
      return put(name, text);
    };
  }
}

let drive: SlowDrive;
beforeEach(() => {
  vi.useFakeTimers();
  drive = new SlowDrive();
});
afterEach(() => vi.useRealTimers());

/** This device is at f1@10; the iPad was at f3@30 at minute 50. */
async function pc(follow: boolean, conflict: boolean) {
  at(0);
  const d = device(drive, 'pc', { follow });
  await d.open(real(THREE));
  await d.hear(0, 10);
  const place = { partFileId: 'f3', partOffsetMs: 30 * MIN, bookPositionMs: 150 * MIN };
  const theirs: ProgressRecord = { ...drive.record(), ...place, listenedAt: iso(50), updatedAt: iso(50), deviceId: 'ipad', deviceName: 'ipad' };
  if (conflict) Object.assign(theirs, { pendingConflict: [entryOf(d.local())], speed: 1.4 });
  drive.files.set(PROGRESS, { text: JSON.stringify(theirs), version: 'theirs' });
  at(61);
  return d;
}
/** Plays on to f1@30 and pauses; the upload under way ends only then. */
async function playOn(d: Awaited<ReturnType<typeof pc>>) {
  at(90);
  await d.hear(0, 30);
  expect(savedAt(d.local())).toBe('f1@30');
  await drive.land();
  await vi.advanceTimersByTimeAsync(1_000);
  await d.controller.saveNow();
  await d.sync.flush();
  await settle();
  expect([d.player.where(), savedAt(d.local()), savedAt(drive.record()), d.asked()]).toEqual(['f1@30', 'f1@30', 'f1@30', null]);
}

for (const conflict of [true, false]) {
  for (const follow of [true, false]) {
    test(`${conflict ? 'a conflict choice' : '"Stay here"'} with a slow upload, following ${follow ? 'on' : 'off'}, a second look, and playing on`, async () => {
      const d = await pc(follow, conflict);
      d.player.failLoad = true; // or following on answers by itself
      const first = d.controller.recheck();
      const second = d.controller.recheck();
      await first;
      const q = d.asked()!;
      d.player.failLoad = false;
      drive.hold();
      void d.answer(q.kind === 'conflict' ? q.entries.find((e) => e.partFileId === 'f1')! : q.local);
      await second;
      await settle();
      await d.controller.recheck();
      expect([d.player.where(), d.asked(), d.state().awaitingDecision]).toEqual(['f1@10', null, false]);
      expect(d.state().speed).toBe(conflict ? 1.4 : 1);
      await playOn(d);
    });
  }
}

test('Undo with a slow upload, a second look, and playing on', async () => {
  const d = await pc(true, false);
  await d.controller.recheck();
  expect(d.player.where()).toBe('f3@30');
  drive.hold();
  void d.controller.undoMove();
  await settle();
  void d.controller.recheck();
  await settle();
  expect([d.player.where(), d.state().awaitingDecision]).toEqual(['f1@10', false]);
  await playOn(d);
});

test('a tap at any moment of a look: the place chosen, never the one the look found before', async () => {
  for (const conflict of [false, true]) {
    for (const file of ['f1', 'f3']) {
      for (let n = 0; n < 80; n++) {
        drive = new SlowDrive();
        const d = await pc(true, conflict);
        d.player.failLoad = true;
        await d.controller.recheck();
        d.player.failLoad = false;
        const looking = d.controller.recheck();
        for (let i = 0; i < n; i++) await Promise.resolve();
        const now = d.asked();
        if (!now) break; // the audio loads now: following on has settled it by itself
        await d.answer((now.kind === 'conflict' ? now.entries : [now.local!, now.remote]).find((e) => e.partFileId === file)!);
        await looking;
        await settle();
        const where = file === 'f1' ? 'f1@10' : 'f3@30';
        expect([conflict, n, d.player.where(), d.asked(), d.state().awaitingDecision]).toEqual([conflict, n, where, null, false]);
      }
    }
  }
});

test('a tap on the old question while a look finds that the iPad listened on: that is not written over', async () => {
  for (let n = 0; n < 60; n++) {
    drive = new SlowDrive();
    const d = await pc(false, false);
    await d.controller.recheck();
    const q = d.asked()!;
    if (q.kind !== 'other-device') throw new Error(q.kind);
    const later = { ...drive.record(), partOffsetMs: 50 * MIN, bookPositionMs: 170 * MIN, listenedAt: iso(70), updatedAt: iso(70) };
    drive.files.set(PROGRESS, { text: JSON.stringify(later), version: 'later' });
    at(80);
    const looking = d.controller.recheck();
    for (let i = 0; i < n; i++) await Promise.resolve();
    if (d.asked() !== q) break; // the new question is up
    drive.hold();
    await d.answer(q.remote);
    await looking;
    at(90);
    if (!d.asked()) await d.hear(2, 35);
    await drive.land();
    await vi.advanceTimersByTimeAsync(1_000);
    const places = [drive.record(), ...(drive.record().pendingConflict ?? [])].map((e) => savedAt(e as ProgressRecord));
    expect([n, places.includes('f3@50')]).toEqual([n, true]);
  }
});

test.each([true, false])('a slow look from before the answer, following on: %s: the place chosen stays, and is not asked about again', async (follow) => {
  const d = await pc(follow, false);
  d.net.offline = true;
  d.player.failLoad = true;
  await d.controller.requestDecision((await askedOnline(d)) as never);
  d.player.failLoad = false;
  const q = d.asked();
  if (q?.kind !== 'other-device') throw new Error(`${q?.kind}`);
  const { open } = d.sync;
  let release!: () => void;
  vi.spyOn(d.sync, 'open').mockImplementationOnce(async (id) => {
    const found = await open.call(d.sync, id);
    await new Promise<void>((resolve) => (release = resolve));
    return found;
  });
  d.net.offline = false;
  const looking = d.controller.recheck();
  await settle();
  drive.hold(); // nothing in Drive tells the look that it is late
  await d.answer(q.local);
  release();
  await looking;
  await settle();
  expect([d.player.where(), savedAt(d.local()), d.asked()]).toEqual(['f1@10', 'f1@10', null]);
});

/** What a look finds, though Bard is offline again by the time it is acted on. */
async function askedOnline(d: Awaited<ReturnType<typeof pc>>) {
  d.net.offline = false;
  const found = await d.sync.open(BOOK);
  d.net.offline = true;
  return found;
}

test('a question found before the answer and asked after it: Drive is looked at again, and the book is not stopped', async () => {
  const d = await pc(false, false);
  const token = d.controller.decisionToken()!;
  const found = await d.sync.open(BOOK);
  if (found.kind !== 'other-device') throw new Error(found.kind);
  await d.controller.recheck();
  await d.answer((d.asked() as { remote: ProgressRecord }).remote);
  at(90);
  await d.hear(2, 50);
  await d.controller.requestDecision(found, token);
  await settle();
  expect([d.asked(), d.player.where(), savedAt(d.local())]).toEqual([null, 'f3@50', 'f3@50']);
});

test("another window's record, applied after the user moved on here", async () => {
  const d = await pc(false, false);
  const token = d.controller.decisionToken()!;
  const record = { ...d.local(), partOffsetMs: 5 * MIN, bookPositionMs: 5 * MIN };
  at(90);
  await d.hear(0, 30);
  await d.controller.choose({ ...record, record }, token);
  expect(d.player.where()).toBe('f1@30');
});

test('a slow seek that ends after the book moved to later listening: it stays there', async () => {
  const d = await pc(true, false);
  let sought!: () => void;
  vi.spyOn(d.player, 'seek').mockImplementationOnce(() => new Promise<void>((resolve) => (sought = resolve)));
  void d.controller.skip(5 * MIN);
  await d.controller.recheck();
  expect(d.player.where()).toBe('f3@30');
  sought();
  await settle();
  await d.controller.saveNow();
  expect([d.state().bookMs, savedAt(d.local())]).toEqual([150 * MIN, 'f3@30']);
});

/** The places Drive holds, the head first. */
const inDrive = () => [entryOf(drive.record()), ...(drive.record().pendingConflict ?? [])].map((e) => `${e.partFileId}@${e.partOffsetMs / MIN}`);
type Device = Awaited<ReturnType<typeof pc>>;
const shown = (d: Device) => {
  const q = d.asked();
  return !q ? null : q.kind === 'conflict' ? q.entries : [q.remote, ...(q.local ? [q.local] : [])];
};
const names = (d: Device) => shown(d)?.map((e) => `${e.partFileId}@${e.partOffsetMs / MIN}`).sort() ?? null;
const tap = async (d: Device, name: string) => {
  const q = d.asked()!;
  await d.answer((q.kind === 'conflict' ? q.entries : [q.remote, q.local!]).find((e) => `${e.partFileId}@${e.partOffsetMs / MIN}` === name)!);
  await settle();
};

for (const follow of [true, false]) {
  for (const conflict of [true, false]) {
    /** The question is up; then the iPad, following, plays on from f3@30 to f3@50. */
    const askedBefore = async () => {
      const d = await pc(follow, conflict);
      d.player.failLoad = true; // or following on answers by itself
      await d.controller.recheck();
      d.player.failLoad = false;
      expect(names(d)).toEqual(['f1@10', 'f3@30']);
      const ipad = device(drive, 'ipad');
      await ipad.open(real(THREE));
      at(70);
      await ipad.hear(2, 50);
      expect(inDrive()).toEqual(['f3@50']);
      at(80);
      return { d, ipad };
    };
    const place = conflict ? 'f3@30' : 'f1@10';
    const label = `${conflict ? 'a conflict choice' : '"Stay here"'}, following ${follow ? 'on' : 'off'}, after the iPad listened on`;
    const both = [place, 'f3@50'].sort();

    for (const how of ['online', 'offline', 'offline, and closed before the connection is back', 'offline, and playing on'] as const) {
      for (const next of [place, 'f3@50']) {
        test(`${label}, ${how}: asked again with both places, then ${next}`, async () => {
          const before = await askedBefore();
          let { d } = before;
          const { ipad } = before;
          d.net.offline = how !== 'online';
          await tap(d, place);
          let mine = place;
          if (how !== 'online') {
            expect([d.player.where(), savedAt(d.local()), d.asked(), inDrive()]).toEqual([place, place, null, ['f3@50']]);
            expect(d.kv.map.has(`syncq/${PROGRESS}`)).toBe(true);
            if (how === 'offline, and playing on') {
              at(85);
              await d.hear(conflict ? 2 : 0, 35);
              mine = conflict ? 'f3@35' : 'f1@35';
            }
            if (how.startsWith('offline, and closed')) {
              const kv = d.kv;
              d = device(drive, 'pc', { follow, kv });
              await d.open(real(THREE));
            }
            d.net.offline = false;
            await d.sync.flush();
          }
          await settle();
          expect(names(d)).toEqual(mine === place ? both : [mine, 'f3@50'].sort());
          expect(inDrive().sort()).toEqual(expect.arrayContaining([mine, 'f3@50']));

          at(90);
          const end = next === place ? mine : next;
          await tap(d, end);
          await d.controller.recheck();
          await ipad.controller.recheck();
          await settle();
          expect([d.asked(), d.player.where(), savedAt(d.local()), inDrive()]).toEqual([null, end, end, [end]]);
          expect([ipad.asked(), ipad.player.where()]).toEqual([null, end]);
          if (end !== 'f3@50') expect(savedAt(ipad.moved()!.previous as ProgressRecord)).toBe('f3@50'); // Undo there
          // Once it is answered, following on follows again.
          at(100);
          await ipad.hear(2, 55);
          await d.controller.recheck();
          expect([names(d), d.player.where()]).toEqual(follow ? [null, 'f3@55'] : [[end, 'f3@55'].sort(), end]);
        });
      }
    }
  }
}

describe('following on, after a conflict choice', () => {
  /** The question is up, and closes only with an answer. */
  const asked = async () => {
    const d = await pc(true, true);
    d.player.failLoad = true;
    await d.controller.recheck();
    d.player.failLoad = false;
    return d;
  };
  /** The iPad was heard at this place in f3. */
  const ipadAt = (min: number, heard: number) => {
    const { pendingConflict: _pending, ...head } = drive.record();
    const place = { partFileId: 'f3', partOffsetMs: min * MIN, bookPositionMs: (120 + min) * MIN };
    const r = { ...head, ...place, listenedAt: iso(heard), updatedAt: iso(heard), deviceId: 'ipad', deviceName: 'ipad' };
    drive.files.set(PROGRESS, { text: JSON.stringify(r), version: `ipad ${heard}` });
  };

  test('the iPad had moved by seconds only: nothing is asked, now or later', async () => {
    const d = await asked();
    ipadAt(30.2, 70);
    at(80);
    await tap(d, 'f3@30');
    expect([d.asked(), inDrive()]).toEqual([null, ['f3@30']]);
    ipadAt(55, 100);
    await d.controller.recheck();
    expect([d.asked(), d.player.where()]).toEqual([null, 'f3@55']);
  });

  test('asked again, but the iPad settles it: following goes on', async () => {
    const d = await asked();
    ipadAt(50, 70);
    at(80);
    await tap(d, 'f3@30');
    expect(names(d)).toEqual(['f3@30', 'f3@50']);
    ipadAt(30, 90);
    await d.controller.recheck();
    expect(d.asked()).toBe(null);
    ipadAt(55, 100);
    await d.controller.recheck();
    expect([d.asked(), d.player.where()]).toEqual([null, 'f3@55']);
  });

  test('the upload fails, and a look finds nothing new: the iPad moves only then, and it is asked', async () => {
    const d = await asked();
    const { put } = drive;
    drive.put = () => Promise.reject(new TypeError('Failed to fetch'));
    at(80);
    await tap(d, 'f3@30');
    await d.controller.recheck();
    drive.put = put;
    expect([d.asked(), d.kv.map.has(`syncq/${PROGRESS}`)]).toEqual([null, true]);
    ipadAt(50, 85);
    await d.sync.flush();
    await settle();
    expect(names(d)).toEqual(['f3@30', 'f3@50']);
  });

  test('asked again, marked as finished in the library, and closed: the question is still there', async () => {
    const d = await asked();
    ipadAt(50, 70);
    at(80);
    await tap(d, 'f3@30');
    await d.sync.setFinished(BOOK, true);
    await d.sync.flush();
    await settle();
    const again = device(drive, 'pc', { kv: d.kv });
    await again.open(real(THREE));
    expect(names(again)).toEqual(['f3@30', 'f3@50']);
  });
});

test('"Resume there" for the older of the two, following on, after the iPad listened on: asked again', async () => {
  const before = await pc(true, false);
  before.net.offline = true;
  await before.hear(0, 20); // later than the iPad's f3@30
  const d = device(drive, 'pc', { kv: before.kv });
  d.player.failLoad = true; // or following on answers by itself
  await d.open(real(THREE));
  d.player.failLoad = false;
  expect([d.asked()?.kind, names(d)]).toEqual(['other-device', ['f1@20', 'f3@30']]);
  const later = { ...drive.record(), partFileId: 'f3', partOffsetMs: 50 * MIN, bookPositionMs: 170 * MIN, listenedAt: iso(70), updatedAt: iso(70), deviceId: 'ipad', deviceName: 'ipad' };
  drive.files.set(PROGRESS, { text: JSON.stringify(later), version: 'later' });
  at(80);
  await tap(d, 'f3@30');
  await d.sync.flush();
  await settle();
  expect(names(d)).toEqual(['f3@30', 'f3@50']);
  expect(inDrive()).toEqual(expect.arrayContaining(['f3@30', 'f3@50']));
});

test('a conflict choice while Drive is as the question showed it goes up at once, and following on follows again', async () => {
  const d = await pc(true, true);
  d.player.failLoad = true;
  await d.controller.recheck();
  d.player.failLoad = false;
  await tap(d, 'f1@10');
  expect([d.asked(), inDrive()]).toEqual([null, ['f1@10']]);
  const later = { ...drive.record(), partFileId: 'f3', partOffsetMs: 50 * MIN, bookPositionMs: 170 * MIN, listenedAt: iso(70), updatedAt: iso(70), deviceId: 'ipad', deviceName: 'ipad' };
  drive.files.set(PROGRESS, { text: JSON.stringify(later), version: 'later' });
  await d.controller.recheck();
  expect([d.asked(), d.player.where()]).toEqual([null, 'f3@50']);
});

describe("another book doesn't wait for the answer of the one before", () => {
  const OTHER = 'book-2';
  const openOther = (d: Device) =>
    void d.controller.open({ id: OTHER, title: OTHER } as never, { ...real(['g1', 'g2', 'g3']), bookId: OTHER });
  /** The answer hangs: Drive doesn't reply, or the audio never finishes loading. */
  const hanging = async (what: 'Drive' | 'the audio') => {
    const d = await pc(true, true);
    d.player.failLoad = true; // or following on answers by itself
    await d.controller.recheck();
    d.player.failLoad = false;
    const { get } = drive;
    const { load } = d.player;
    if (what === 'Drive') drive.get = (name) => (name === PROGRESS ? new Promise(() => {}) : get(name));
    else d.player.load = () => new Promise(() => {});
    void d.answer((d.asked() as { entries: Array<{ partFileId: string }> }).entries.find((e) => e.partFileId === 'f3') as never);
    await settle();
    d.player.load = load;
    return d;
  };

  test.each(['Drive', 'the audio'] as const)('%s hangs: the other book opens', async (what) => {
    const d = await hanging(what);
    openOther(d);
    await settle();
    expect([d.controller.currentBookId, d.player.where(), d.state().awaitingDecision]).toEqual([OTHER, 'g1@0', false]);
  });

  test('the audio hangs: Undo in the other book', async () => {
    const d = await hanging('the audio');
    const record = { ...d.local(), bookId: OTHER, partFileId: 'g1', partOffsetMs: 10 * MIN, bookPositionMs: 10 * MIN, listenedAt: iso(1), updatedAt: iso(1) };
    d.kv.map.set(`progress/${OTHER}`, record);
    const theirs = { ...record, partFileId: 'g3', partOffsetMs: 30 * MIN, bookPositionMs: 150 * MIN, listenedAt: iso(55), updatedAt: iso(55), deviceId: 'ipad', deviceName: 'ipad' };
    drive.files.set(`progress/${OTHER}.json`, { text: JSON.stringify(theirs), version: 'other' });
    openOther(d);
    await settle();
    expect(d.player.where()).toBe('g3@30');
    void d.controller.undoMove();
    await settle();
    expect([d.player.where(), d.state().awaitingDecision]).toEqual(['g1@10', false]);
  });
});

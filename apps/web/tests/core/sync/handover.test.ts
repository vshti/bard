/**
 * Plan 3.1: the engine hands a book to the native part of the Android app and
 * takes it back. The shared cases are in `nativePlace.test.ts`; here is what
 * can go wrong between the two: repeats, late uploads, marks, and the gate.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { DriveClient } from '../../../src/core/drive/driveClient';
import type { Bookmark, OpenResult, ProgressRecord } from '../../../src/core/sync/records';
import { RemoteMovedError, SyncEngine, driveAppDataStore, type AppDataStore } from '../../../src/core/sync/syncEngine';
import { FakeDrive } from '../../../src/dev/fakeDrive';
import type { KeptPlace, NativeReturn } from '../../../src/platform/capacitor/bridge';
import { attempt } from './nativePart';
import { BOOK, Drive, Kv, MIN, PROGRESS, THREE, at, real, savedAt, START } from '../player/placeDevices';

type Return = Pick<NativeReturn, 'bookId' | 'known' | 'kept'>;
const LOCAL = `progress/${BOOK}`;
const QUEUE = `syncq/${PROGRESS}`;
const BASE = `syncbase/${PROGRESS}`;
const iso = (min: number) => new Date(START + min * MIN).toISOString();
const place = (partFileId: string, min: number) => ({
  partFileId,
  partOffsetMs: min * MIN,
  bookPositionMs: (THREE.indexOf(partFileId) * 60 + min) * MIN,
});

/** A record as `device` writes it after listening at `heard` (minutes). */
const record = (device: string, file: string, min: number, heard: number, over: Partial<ProgressRecord> = {}): ProgressRecord => ({
  schemaVersion: 1,
  bookId: BOOK,
  ...place(file, min),
  speed: 1,
  finished: false,
  updatedAt: iso(heard),
  listenedAt: iso(heard),
  deviceId: device,
  deviceName: device,
  ...over,
});
const keptAt = (file: string, min: number, heard: number, base: string | null, over: Partial<KeptPlace> = {}): KeptPlace => ({
  ...place(file, min),
  speed: 1,
  finished: false,
  listenedAt: iso(heard),
  base,
  ...over,
});

/** A Drive whose uploads can be held; `land` lets the oldest one through. */
class SlowDrive extends Drive {
  hold = false;
  private held: Array<(err?: Error) => void> = [];
  readonly asked: string[] = [];
  constructor() {
    super();
    const { get, put } = this;
    this.get = async (name) => {
      this.asked.push(`get ${name}`);
      return get(name);
    };
    this.put = async (name, text) => {
      this.asked.push(`put ${name}`);
      if (this.hold) await new Promise<void>((resolve, reject) => this.held.push((err) => (err ? reject(err) : resolve())));
      return put(name, text);
    };
  }
  /** The next read sees the file as it is, and answers only when told. */
  holdRead(): () => void {
    const { get } = this;
    let answer!: () => void;
    this.get = async (name) => {
      this.get = get;
      const file = await get(name);
      await new Promise<void>((resolve) => (answer = resolve));
      return file;
    };
    return () => answer();
  }
  /** Written by something else than the engine under test. */
  write(r: ProgressRecord): string {
    const version = `v${100 + this.files.size + ++this.others}`;
    this.files.set(PROGRESS, { text: JSON.stringify(r), version });
    return version;
  }
  private others = 0;
  /** The oldest upload is given up on. */
  fail() {
    this.held.shift()!(new TypeError('Failed to fetch'));
  }
  async land() {
    this.held.shift()!();
    await tick();
  }
}

const tick = () => vi.advanceTimersByTimeAsync(0);

function phone(drive: AppDataStore, kv: Kv = new Kv()) {
  const book = { parts: real(THREE).parts, read: true };
  const sync = new SyncEngine(drive, kv, { id: 'phone', name: 'phone' }, undefined, () => book);
  return {
    kv,
    sync,
    save: (file: string, min: number, over = {}) => sync.save({ bookId: BOOK, ...place(file, min), speed: 1, finished: false, ...over }),
    local: () => kv.map.get(LOCAL) as ProgressRecord,
    queue: () => kv.map.get(QUEUE) as { text: string; baseVersion: string | null; mode?: string } | undefined,
    base: () => kv.map.get(BASE) as string | null,
  };
}

/** A phone that listened at f1@10 at minute 0, uploaded, and handed over. */
async function handedOver(drive: SlowDrive) {
  const p = phone(drive);
  at(0);
  await p.save('f1', 10);
  await p.sync.flush();
  const handed = await p.sync.handOver(BOOK);
  return { ...p, handed };
}

const inDrive = (drive: Drive) => savedAt(drive.record());
const placeOf = (r: OpenResult) => (r.kind === 'ok' ? savedAt(r.record) : r.kind);
const snapshot = (kv: Kv) => structuredClone([...kv.map].sort(([a], [b]) => a.localeCompare(b)));

let drive: SlowDrive;
beforeEach(() => {
  vi.useFakeTimers();
  drive = new SlowDrive();
});
afterEach(() => vi.useRealTimers());

describe('handOver', () => {
  test('nothing known of the book', async () => {
    expect(await phone(drive).sync.handOver(BOOK)).toEqual({ record: null, base: null, unsent: false, question: false, latestAt: null, forgottenAt: null });
  });

  test('forgotten: said until there is a new place, also after a restart, and never with the same number again', async () => {
    const { sync, kv, save } = await handedOver(drive);
    sync.setUploadGate(async () => true);
    const nothing = { record: null, base: null, unsent: false, question: false };
    await sync.forget(BOOK);
    const first = await sync.handOver(BOOK);
    expect(first).toMatchObject({ ...nothing, forgottenAt: START });
    expect(await phone(drive, kv).sync.handOver(BOOK)).toMatchObject({ ...nothing, forgottenAt: START });
    await save('f1', 11);
    expect(await sync.handOver(BOOK)).toMatchObject({ record: { partOffsetMs: 11 * MIN }, forgottenAt: null });
    await sync.forget(BOOK);
    expect(await sync.handOver(BOOK)).toMatchObject({ ...nothing, forgottenAt: START + 1 });
  });

  test.each([['text', '2026-12-24'], ['an object', {}], ['no number', NaN], ['null', null], ['zero', 0], ['a fraction', 1.5], ['no date', 9e15]])('a damaged note of a forgetting (%s) says nothing, and native can take the hand-off', async (_what, note) => {
    const { sync, kv } = phone(drive);
    kv.map.set(`forgot/${BOOK}`, note);
    expect(await sync.handOver(BOOK)).toEqual({ record: null, base: null, unsent: false, question: false, latestAt: null, forgottenAt: null });
  });

  test('forgotten with the clock set back: never before the place that is deleted', async () => {
    const { sync, handed } = await handedOver(drive);
    sync.setUploadGate(async () => true);
    at(-60);
    await sync.forget(BOOK);
    expect((await sync.handOver(BOOK)).forgottenAt).toBe(Date.parse(handed.record!.listenedAt!));
  });

  test('forgotten with the clock set back, in a conflict: never before any of the places that are deleted', async () => {
    const { sync, kv, local } = await handedOver(drive);
    sync.setUploadGate(async () => true);
    const entry = (min: number) => ({ ...place('f1', min), deviceId: 'ipad', deviceName: 'iPad', listenedAt: new Date(START + min * MIN).toISOString() });
    kv.map.set(LOCAL, { ...local(), pendingConflict: [entry(20), entry(30), entry(25)] });
    at(-60);
    await sync.forget(BOOK);
    expect((await sync.handOver(BOOK)).forgottenAt).toBe(START + 30 * MIN);
  });

  test('a book that is not open: only what this storage had when native got it, or that it was forgotten', async () => {
    const { sync, handed, kv } = await handedOver(drive);
    sync.setUploadGate(async () => true);
    expect(await sync.progressFor(BOOK)).toBeNull();
    await sync.handed(handed.record!);
    expect(await sync.progressFor(BOOK)).toEqual(handed);
    await sync.forget(BOOK);
    expect(await sync.progressFor(BOOK)).toMatchObject({ record: null, forgottenAt: START });
    kv.map.clear(); // lost: whatever comes from Drive now says nothing about what native has
    await sync.save({ bookId: BOOK, ...place('f1', 1), speed: 1, finished: false });
    expect(await sync.progressFor(BOOK)).toBeNull();
  });

  test('forgotten on another device: the place stays here, with nothing to send', async () => {
    const { sync, local } = await handedOver(drive);
    drive.files.delete(PROGRESS);
    await sync.open(BOOK);
    expect(await sync.handOver(BOOK)).toMatchObject({ record: local(), base: null, unsent: false, forgottenAt: null });
  });

  test('a book is not forgotten while the native part has the place', async () => {
    const { sync, kv } = await handedOver(drive);
    sync.setUploadGate(async () => false);
    const before = snapshot(kv);
    await expect(sync.forget(BOOK)).rejects.toThrow();
    expect([snapshot(kv), inDrive(drive)]).toEqual([before, 'f1@10']);
  });

  test('without a native part, forgetting leaves nothing behind', async () => {
    const { sync, kv } = await handedOver(drive);
    await sync.forget(BOOK);
    expect([...kv.map.keys()].filter((k) => k.startsWith('forgot'))).toEqual([]);
  });

  test('everything sent: the version last written', async () => {
    const { handed, local } = await handedOver(drive);
    expect(handed).toEqual({ record: local(), base: 'v1', unsent: false, question: false, latestAt: local().listenedAt, forgottenAt: null });
  });

  test('a queued place goes with the version it is based on', async () => {
    const p = await handedOver(drive);
    await p.save('f1', 20);
    p.kv.map.set(BASE, 'later'); // moved on without weighing the queued place
    expect(await p.sync.handOver(BOOK)).toEqual({ record: p.local(), base: 'v1', unsent: true, question: false, latestAt: p.local().listenedAt, forgottenAt: null });
  });

  test('an upload on its way still counts as unsent, on the version it goes over', async () => {
    const p = await handedOver(drive);
    await p.save('f1', 20);
    drive.hold = true;
    void p.sync.flush();
    await tick();
    expect(await p.sync.handOver(BOOK)).toMatchObject({ base: 'v1', unsent: true });
    await drive.land();
    expect(await p.sync.handOver(BOOK)).toMatchObject({ base: 'v2', unsent: false });
  });

  test('a finished mark goes along, also when only the queue has it', async () => {
    const p = await handedOver(drive);
    await p.sync.setFinished(BOOK, true);
    p.kv.map.set(LOCAL, { ...p.local(), finished: false });
    expect(await p.sync.handOver(BOOK)).toMatchObject({ record: { finished: true }, base: 'v1', unsent: true });
  });

  test("a mark on another device's unseen place never gives that version away", async () => {
    const p = await handedOver(drive);
    const unseen = drive.write(record('ipad', 'f3', 30, 5));
    await p.sync.setFinished(BOOK, true);
    expect(p.queue()).toMatchObject({ mode: 'finished', baseVersion: unseen });
    // On `unseen`, the native part would write the phone's old place over the iPad's.
    const handed = await p.sync.handOver(BOOK);
    expect(handed).toMatchObject({ record: { partFileId: 'f1', finished: true }, base: 'v1', unsent: true });

    // Whatever comes next, the iPad's place is still there: the native part sends, then the screens.
    const book = { id: BOOK, title: BOOK, author: '', read: true, whole: true, narration: null, parts: real(THREE).parts, chapters: [] };
    const handoff = { ...handed, device: { id: 'phone', name: 'phone' }, book, question: false };
    const held = () => [drive.record(), ...(drive.record().pendingConflict ?? [])].map((e) => savedAt(e as ProgressRecord));
    for (const kept of [null, keptAt('f1', 40, 60, handed.base)]) {
      const sent = attempt(handoff, null, kept, drive.files.get(PROGRESS)!, iso(61));
      const known = sent.action === 'write' ? { record: sent.record, version: drive.write(sent.record), heard: true } : null;
      expect(held()).toContain('f3@30');
      await p.sync.takeBack({ bookId: BOOK, known, kept: known ? null : kept });
      await p.sync.flush();
      expect(held()).toContain('f3@30');
    }
    expect(held()).toContain('f1@40');
  });
});

describe('takeBack', () => {
  /** What the native part wrote over what was handed over. */
  const wrote = (file: string, min: number, heard: number, over = {}): NonNullable<Return['known']> => {
    const r = record('phone', file, min, heard, over);
    return { record: r, version: drive.write(r), heard: true };
  };
  const back = (known: Return['known'], kept: Return['kept'] = null): Return => ({ bookId: BOOK, known, kept });

  test('what was written natively is what the engine knows', async () => {
    const p = await handedOver(drive);
    const changes: unknown[] = [];
    p.sync.onChange((c) => changes.push(c));
    const known = wrote('f2', 20, 60);
    await p.sync.takeBack(back(known));
    expect([p.local(), p.base(), p.queue()]).toEqual([known.record, known.version, undefined]);
    expect(changes).toEqual([{ kind: 'progress', record: known.record }]);
    expect(drive.asked.filter((a) => a.startsWith('put'))).toHaveLength(1); // the first save only
  });

  test('an old queued write next to a newer one written natively: the newer stays', async () => {
    const p = await handedOver(drive);
    at(1);
    await p.save('f1', 11);
    await p.sync.takeBack(back(wrote('f2', 20, 60)));
    await p.sync.flush();
    expect(inDrive(drive)).toBe('f2@20');
    expect(placeOf(await p.sync.open(BOOK))).toBe('f2@20');
  });

  test('a place saved here after the hand-over that arrived is not lost to an older native write', async () => {
    const p = await handedOver(drive);
    at(5);
    await p.save('f2', 5);
    await p.sync.takeBack(back({ ...wrote('f1', 10, 0), heard: false })); // only what it was handed
    expect(savedAt(p.local())).toBe('f2@5');
    await p.sync.flush();
    expect(inDrive(drive)).toBe('f2@5');
    expect(drive.record().pendingConflict).toBeUndefined();
  });

  test.each(['open', 'flush'])('a hand-over that never arrived: an older place written natively since does not win, %s first', async (first) => {
    const p = await handedOver(drive);
    at(5);
    await p.save('f2', 5); // the native part knows nothing of it
    at(60);
    await p.sync.takeBack(back({ ...wrote('f1', 10, 0, { updatedAt: iso(59) }), heard: false }));
    if (first === 'open') expect(placeOf(await p.sync.open(BOOK))).toBe('f2@5');
    await p.sync.flush();
    expect([savedAt(p.local()), inDrive(drive)]).toEqual(['f2@5', 'f2@5']);
    expect(drive.record().pendingConflict).toBeUndefined();
  });

  test('a kept place is queued on its own version, and compared with what Drive has', async () => {
    const p = await handedOver(drive);
    drive.write(record('ipad', 'f3', 30, 50));
    await p.sync.takeBack(back(null, keptAt('f2', 20, 60, 'v1')));
    expect(p.queue()).toMatchObject({ baseVersion: 'v1' });
    expect(p.local()).toMatchObject({ ...place('f2', 20), listenedAt: iso(60), deviceId: 'phone' });
    await p.sync.flush();
    expect(inDrive(drive)).toBe('f3@30');
    expect(drive.record().pendingConflict).toMatchObject([{ ...place('f2', 20), listenedAt: iso(60) }]);
  });

  test('kept.base counts, not what the engine or `known` holds', async () => {
    const p = await handedOver(drive);
    const known = wrote('f2', 20, 60);
    await p.sync.takeBack(back(known, keptAt('f2', 40, 80, 'v1')));
    expect(p.queue()).toMatchObject({ baseVersion: 'v1' });
    await p.sync.flush();
    expect(inDrive(drive)).toBe('f2@40');
    expect(drive.record().pendingConflict).toBeUndefined();
  });

  describe('order counts, not times', () => {
    /** Saved here at minute 100, which the native part never heard of; by its clock it plays before that. */
    async function neverArrived() {
      const p = await handedOver(drive);
      at(100);
      await p.save('f2', 5);
      return p;
    }
    test.each(['kept', 'known'])('heard natively after a hand-over that never arrived, with the clock set back: %s wins', async (what) => {
      const p = await neverArrived();
      at(61);
      await p.sync.takeBack(what === 'kept' ? back(null, keptAt('f2', 20, 60, 'v1')) : back(wrote('f2', 20, 60)));
      expect(savedAt(p.local())).toBe('f2@20');
      await p.sync.flush();
      expect([inDrive(drive), drive.record().pendingConflict]).toEqual(['f2@20', undefined]);
    });

    test('also when the place here is in Drive already', async () => {
      const p = await neverArrived();
      await p.sync.flush();
      at(61);
      await p.sync.takeBack(back(null, keptAt('f2', 20, 60, 'v1')));
      expect(placeOf(await p.sync.open(BOOK))).toBe('f2@20');
      await p.sync.flush();
      expect(inDrive(drive)).toBe('f2@20');
    });

    test("not heard, only moved to: the place here is later than the iPad's, whose clock is ahead", async () => {
      const p = await handedOver(drive);
      const theirs = record('ipad', 'f3', 10, 500);
      const version = drive.write(theirs);
      await p.sync.open(BOOK);
      await p.sync.adopt(theirs);
      at(20);
      await p.save('f3', 30);
      await p.sync.takeBack(back({ record: theirs, version, heard: false }));
      expect(savedAt(p.local())).toBe('f3@30');
      await p.sync.flush();
      expect(inDrive(drive)).toBe('f3@30');
    });

    test('stored here during the return: it stays, whatever the times, and in the next return it does not', async () => {
      const p = await handedOver(drive);
      await p.sync.takeBack(back(null, keptAt('f2', 20, 60, 'v1')));
      at(30);
      await p.save('f2', 40);
      await p.sync.takeBack(back(null, keptAt('f2', 20.5, 90, 'v1')), { again: true });
      expect(savedAt(p.local())).toBe('f2@40');
      await p.sync.takeBack(back(null, keptAt('f2', 21, 31, 'v1')), { again: true });
      expect(savedAt(p.local())).toBe('f2@40');
      await p.sync.takeBack(back(null, keptAt('f2', 22, 32, 'v1')));
      expect(savedAt(p.local())).toBe('f2@22');
    });
  });

  test('an answer to a question that has the first place of a return is not refused for the second', async () => {
    const p = await handedOver(drive);
    p.sync.setUploadGate(async () => false);
    drive.write(record('ipad', 'f3', 30, 50));
    await p.sync.takeBack(back(null, keptAt('f2', 20, 60, 'v1')));
    const question = await p.sync.open(BOOK);
    expect(question.kind).toBe('other-device');
    await p.sync.takeBack(back(null, keptAt('f2', 20.2, 61, 'v1')), { again: true });
    await p.sync.resolve(BOOK, place('f3', 30), { asked: question as never });
    expect(savedAt(p.local())).toBe('f3@30');
    // But one from before the return is: nobody was asked about what came back.
    await p.sync.takeBack(back(null, keptAt('f2', 50, 90, 'v1')));
    await expect(p.sync.resolve(BOOK, place('f3', 30), { asked: question as never })).rejects.toThrow(RemoteMovedError);
  });

  describe('a place here that is replaced', () => {
    const left = async (p: Awaited<ReturnType<typeof handedOver>>, given: Return): Promise<string[]> => {
      const places: string[] = [];
      await p.sync.takeBack(given, { leaving: async (r) => void places.push(savedAt(r)) });
      return places;
    };
    test.each<[string, number, number, string[]]>([
      ['the native part went on from it', 30, 40, []],
      ['it plays before it: it never had it', 30, 12, ['f1@30']],
      ['the same place', 30, 29.8, []],
    ])('never handed over: %s', async (_name, here, native, places) => {
      const p = await handedOver(drive);
      await p.sync.handed(p.local());
      await p.save('f1', here);
      expect(await left(p, back(null, keptAt('f1', native, 60, 'v1')))).toEqual(places);
    });

    test("not heard on from, but moved to another device's later place", async () => {
      const p = await handedOver(drive);
      await p.sync.handed(p.local());
      await p.save('f1', 30);
      const theirs = record('ipad', 'f3', 30, 50);
      expect(await left(p, back({ record: theirs, version: drive.write(theirs), heard: false }))).toEqual(['f1@30']);
    });

    test('handed over, and sought back from natively: not a word', async () => {
      const p = await handedOver(drive);
      await p.save('f1', 30);
      await p.sync.handed(p.local());
      expect(await left(p, back(null, keptAt('f1', 12, 60, 'v1')))).toEqual([]);
    });

    test.each([false, true])('a choice, handed over: %s', async (handed) => {
      const p = await handedOver(drive);
      await p.sync.handed(p.local());
      p.sync.setUploadGate(async () => false);
      drive.write(record('ipad', 'f3', 30, 50));
      await p.sync.open(BOOK);
      await p.sync.resolve(BOOK, place('f1', 20));
      if (handed) await p.sync.handed(p.local());
      expect(await left(p, back(null, keptAt('f2', 40, 60, 'v1')))).toEqual(handed ? [] : ['f1@20']);
    });
  });

  test.each(['open', 'flush'])("a place kept from before the iPad's, which the engine took over meanwhile, %s first: both are asked about", async (first) => {
    const p = await handedOver(drive);
    const theirs = record('ipad', 'f3', 30, 50);
    drive.write(theirs);
    await p.sync.open(BOOK);
    await p.sync.adopt(theirs);
    at(55);
    await p.sync.takeBack(back(null, keptAt('f2', 20, 40, 'v1')));
    if (first === 'flush') await p.sync.flush();
    const asked = await p.sync.open(BOOK);
    if (asked.kind === 'other-device') expect([asked.local!, asked.remote].map(savedAt)).toEqual(['f2@20', 'f3@30']);
    else expect(asked.kind === 'conflict' && asked.entries.map((e) => savedAt(e as never))).toEqual(['f3@30', 'f2@20']);
  });

  test.each([
    ['newer than', 'f2', 40, 80, 'f2@40', true],
    ['older than', 'f2', 5, 50, 'f2@20', false],
    ['the same place as', 'f2', 20, 60, 'f2@20', false],
  ])('kept %s known', async (_name, file, min, heard, ends, queued) => {
    const p = await handedOver(drive);
    const known = wrote('f2', 20, 60);
    await p.sync.takeBack(back(known, keptAt(file, min, heard, known.version)));
    expect(savedAt(p.local())).toBe(ends);
    expect(p.queue() !== undefined).toBe(queued);
    await p.sync.flush();
    expect(inDrive(drive)).toBe(ends);
  });

  test("a place moved to keeps its device; listening after it is this phone's, also with that device's clock ahead", async () => {
    const p = await handedOver(drive);
    const theirs = record('ipad', 'f3', 10, 500);
    const known = { record: theirs, version: drive.write(theirs), heard: false };
    await p.sync.takeBack(back(known));
    expect([p.local(), p.queue()]).toEqual([theirs, undefined]);
    await p.sync.takeBack(back(known, keptAt('f3', 25, 60, known.version)));
    expect(p.local()).toMatchObject({ ...place('f3', 25), deviceId: 'phone' });
    await p.sync.flush();
    expect(inDrive(drive)).toBe('f3@25');
  });

  test('a place from before the move is not written, and Undo goes back to it', async () => {
    const p = await handedOver(drive);
    const theirs = record('ipad', 'f3', 10, 70);
    const from = keptAt('f2', 20, 60, 'v1');
    const given: NativeReturn = {
      ...back({ record: theirs, version: drive.write(theirs), heard: false }, from),
      moved: { from, toMs: theirs.bookPositionMs, deviceName: 'ipad' },
      live: null,
    };
    await p.sync.takeBack(given);
    expect([p.local(), p.queue()]).toEqual([theirs, undefined]);
    expect(placeOf(await p.sync.open(BOOK))).toBe('f3@10');
    // What the bar offers is what came along; the engine itself holds it no more.
    at(80);
    await p.sync.resolve(BOOK, given.moved!.from!);
    expect(p.local()).toMatchObject({ ...place('f2', 20), deviceId: 'phone', listenedAt: iso(80) });
    expect(inDrive(drive)).toBe('f2@20');
    expect(placeOf(await p.sync.open(BOOK))).toBe('f2@20');
  });

  test("the time of a place taken over from a clock that is ahead doesn't make it newer than later listening", async () => {
    const p = await handedOver(drive);
    const theirs = record('ipad', 'f3', 10, 500);
    drive.write(theirs);
    await p.sync.open(BOOK);
    await p.sync.adopt(theirs);
    at(20);
    await p.sync.setFinished(BOOK, true); // now stamped as the phone's, with the iPad's time
    await p.sync.takeBack(back(wrote('f1', 40, 60, { finished: true })));
    expect(savedAt(p.local())).toBe('f1@40');
    expect(placeOf(await p.sync.open(BOOK))).toBe('f1@40');
  });

  describe('the same return again', () => {
    const both = () => {
      const known = wrote('f2', 20, 60);
      return back(known, keptAt('f2', 40, 80, known.version));
    };

    test('at once: nothing changes, nothing is told', async () => {
      const p = await handedOver(drive);
      const given = both();
      at(90);
      await p.sync.takeBack(given);
      const before = snapshot(p.kv);
      const changes: unknown[] = [];
      p.sync.onChange((c) => changes.push(c));
      at(91);
      await p.sync.takeBack(given);
      expect(snapshot(p.kv)).toEqual(before);
      expect(changes).toEqual([]);
    });

    const later: Array<[string, (p: Awaited<ReturnType<typeof handedOver>>) => Promise<unknown>]> = [
      ['the kept place was uploaded', (p) => p.sync.flush()],
      ['listening went on, not uploaded', (p) => p.save('f3', 5)],
      ['listening went on by less than 30 s', (p) => p.save('f2', 40.2)],
      ['a newer record was uploaded', async (p) => (await p.save('f3', 5), await p.sync.flush())],
      ['only the speed changed', async (p) => (await p.sync.flush(), await p.save('f2', 40, { speed: 2 }), await p.sync.flush())],
      ['the book was marked', async (p) => (await p.sync.flush(), await p.sync.setFinished(BOOK, true))],
      [
        "another device's place was followed, though its clock is behind",
        async (p) => {
          await p.sync.flush();
          const theirs = record('ipad', 'f1', 50, 30);
          drive.write(theirs);
          await p.sync.open(BOOK);
          await p.sync.adopt(theirs);
        },
      ],
      ['the book was forgotten', (p) => p.sync.forget(BOOK)],
    ];
    test.each(later)('after a restart, when %s', async (_name, meanwhile) => {
      const p = await handedOver(drive);
      const given = both();
      at(90);
      await p.sync.takeBack(given);
      at(100);
      await meanwhile(p);
      const before = snapshot(p.kv);
      const again = phone(drive, p.kv);
      await again.sync.takeBack(given);
      expect(snapshot(p.kv)).toEqual(before);
      await again.sync.flush();
      const held = drive.files.get(PROGRESS);
      if (held) expect(JSON.parse(held.text)).not.toHaveProperty('pendingConflict');
    });

    test('with a newer kept place: only that is taken', async () => {
      const p = await handedOver(drive);
      const given = both();
      await p.sync.takeBack(given);
      await p.sync.flush();
      await p.sync.takeBack({ ...given, kept: keptAt('f3', 5, 100, given.known!.version) });
      expect(savedAt(p.local())).toBe('f3@5');
      await p.sync.flush();
      expect(inDrive(drive)).toBe('f3@5');
      expect(drive.record().pendingConflict).toBeUndefined();
    });

    // Killed after each local write in turn: the native part still has it all.
    test.each([1, 2, 3, 4, 5, 6])('after being killed at local write %i', async (n) => {
      const p = await handedOver(drive);
      at(1);
      await p.save('f1', 11);
      const given = both();
      const dying = new Kv();
      for (const [k, v] of p.kv.map) dying.map.set(k, v);
      let writes = 0;
      const { set, del } = dying;
      const die = <A extends unknown[]>(fn: (...a: A) => Promise<unknown>) => async (...a: A) => {
        if (++writes >= n) throw new Error('killed');
        await fn(...a);
      };
      dying.set = die(set) as typeof set;
      dying.del = die(del) as typeof del;
      await phone(drive, dying).sync.takeBack(given).catch(() => {});
      Object.assign(dying, { set, del });
      const again = phone(drive, dying);
      await again.sync.takeBack(given);
      expect(savedAt(again.local())).toBe('f2@40');
      expect(again.queue()).toMatchObject({ baseVersion: given.known!.version });
      await again.sync.flush();
      expect(inDrive(drive)).toBe('f2@40');
    });
  });

  describe('marks', () => {
    test('a mark the native part had is done with; one it did not have stays', async () => {
      const p = await handedOver(drive);
      await p.sync.setFinished(BOOK, true);
      await p.sync.takeBack(back(wrote('f2', 20, 60, { finished: true })));
      expect(p.queue()).toBeUndefined();

      await p.sync.setFinished(BOOK, false);
      await p.sync.handOver(BOOK);
      await p.sync.flush();
      await p.sync.setFinished(BOOK, true);
      const known = wrote('f2', 30, 70);
      await p.sync.takeBack(back(known));
      expect(p.local()).toMatchObject({ ...place('f2', 30), finished: true, listenedAt: iso(70) });
      expect(p.queue()).toMatchObject({ mode: 'finished', baseVersion: known.version });
      await p.sync.flush();
      expect(drive.record()).toMatchObject({ ...place('f2', 30), finished: true });
    });

    test('a mark on a place still queued stays too, and with a kept place', async () => {
      const p = await handedOver(drive);
      at(1);
      await p.save('f1', 11);
      await p.sync.handOver(BOOK);
      await p.sync.setFinished(BOOK, true);
      const known = wrote('f2', 20, 60);
      await p.sync.takeBack(back(known, keptAt('f2', 40, 80, known.version)));
      await p.sync.flush();
      expect(drive.record()).toMatchObject({ ...place('f2', 40), finished: true });
    });

    test.each([
      ['made after the hand-over, stays', false, false],
      ['handed over: the end was reached since', true, true],
    ])('not finished, %s', async (_name, handed, finished) => {
      const p = await handedOver(drive);
      await p.sync.setFinished(BOOK, true);
      await p.sync.flush();
      await p.sync.setFinished(BOOK, false);
      if (handed) await p.sync.handOver(BOOK);
      const known = wrote('f3', 50, 60, { finished: true });
      await p.sync.takeBack(back(known, keptAt('f3', 60, 80, known.version, { finished: true })));
      await p.sync.flush();
      expect(drive.record()).toMatchObject({ ...place('f3', 60), finished });
    });

    test('not finished, handed over, but the copy here says finished again: the mark still to be sent counts', async () => {
      const p = await handedOver(drive);
      await p.sync.setFinished(BOOK, true);
      await p.sync.flush();
      await p.sync.setFinished(BOOK, false);
      await p.sync.open(BOOK); // Drive's record was written in the same moment: it replaces the copy
      await p.sync.handOver(BOOK);
      await p.sync.takeBack(back(null, keptAt('f2', 20, 60, p.base())));
      await p.sync.flush();
      expect(drive.record()).toMatchObject({ ...place('f2', 20), finished: false });
    });

    test('not finished, on a place still queued, but the copy here says finished again', async () => {
      const p = await handedOver(drive);
      at(1);
      await p.save('f1', 11, { finished: true });
      await p.sync.handOver(BOOK);
      await p.sync.setFinished(BOOK, false);
      expect(p.queue()?.mode).toBeUndefined();
      drive.write(record('phone', 'f1', 11, 1, { finished: true, updatedAt: iso(5) })); // sent natively, which is not told
      await p.sync.open(BOOK);
      expect(p.local().finished).toBe(true);
      await p.sync.takeBack(back(null, keptAt('f2', 20, 60, 'v1')));
      await p.sync.flush();
      expect(drive.record()).toMatchObject({ ...place('f2', 20), finished: false });
    });

    test('the end was reached, but a place was stored here during the same return: only the mark is taken', async () => {
      const p = await handedOver(drive);
      await p.sync.takeBack(back(null, keptAt('f3', 50, 70, 'v1')));
      at(100);
      await p.save('f1', 30);
      await p.sync.takeBack(back(null, keptAt('f3', 60, 80, 'v1', { finished: true })), { again: true });
      await p.sync.flush();
      expect(drive.record()).toMatchObject({ ...place('f1', 30), finished: true });
    });
  });

  test('an answered question, still queued: a kept place goes on top of the answer', async () => {
    const p = await handedOver(drive);
    const version = drive.write(record('ipad', 'f3', 30, 5, { pendingConflict: [{ ...place('f1', 10), deviceId: 'phone', deviceName: 'phone', listenedAt: iso(0) }] }));
    await p.sync.open(BOOK);
    p.sync.setUploadGate(async () => false);
    at(10);
    await p.sync.resolve(BOOK, place('f1', 10));
    const handed = await p.sync.handOver(BOOK);
    expect(handed).toMatchObject({ base: version, unsent: true, record: place('f1', 10) });
    await p.sync.takeBack(back(null, keptAt('f1', 40, 60, handed.base)));
    p.sync.setUploadGate(null);
    await p.sync.flush();
    expect(drive.record()).toMatchObject(place('f1', 40));
    expect(drive.record().pendingConflict).toBeUndefined();
  });

  test('an open question stays open, with the native place in it', async () => {
    const p = await handedOver(drive);
    drive.write(record('ipad', 'f3', 30, 50));
    at(55);
    await p.save('f1', 20);
    await p.sync.flush(); // records the conflict
    await p.sync.takeBack(back(null, keptAt('f1', 40, 60, 'v1')));
    expect(p.queue()).toBeUndefined();
    const asked = await p.sync.open(BOOK);
    expect(asked.kind === 'conflict' && asked.entries.map((e) => savedAt(e as never))).toEqual(['f1@40', 'f1@20', 'f3@30']);
  });

  describe('an upload on its way when the book was handed over', () => {
    async function uploading(over: (p: Awaited<ReturnType<typeof handedOver>>) => Promise<unknown>) {
      const p = await handedOver(drive);
      at(1);
      await over(p);
      drive.hold = true;
      void p.sync.flush();
      await tick();
      expect(drive.asked.at(-1)).toBe(`put ${PROGRESS}`);
      await p.sync.handOver(BOOK);
      return p;
    }

    test('lands after the native write and before the return: open sends the newer place again', async () => {
      const p = await uploading((p) => p.save('f1', 11));
      const known = wrote('f2', 20, 60);
      await drive.land();
      expect(inDrive(drive)).toBe('f1@11');
      drive.hold = false;
      at(70);
      await p.sync.takeBack(back(known));
      expect(placeOf(await p.sync.open(BOOK))).toBe('f2@20');
      await p.sync.flush();
      expect(inDrive(drive)).toBe('f2@20');
    });

    test.each([
      ['a place', (p: Awaited<ReturnType<typeof handedOver>>) => p.save('f1', 11)],
      [
        // Drive's version has moved on, so this upload is a merge, and becomes the local copy when it lands.
        'a mark',
        async (p: Awaited<ReturnType<typeof handedOver>>) => {
          await p.sync.setFinished(BOOK, true);
          p.kv.map.set(BASE, drive.write(record('phone', 'f1', 10, 0)));
        },
      ],
    ])('%s lands after the return: the newer place stays here and goes again', async (_name, write) => {
      const p = await uploading(write);
      const known = wrote('f2', 20, 60);
      at(70);
      await p.sync.takeBack(back(known));
      drive.hold = false;
      await drive.land();
      await p.sync.flush();
      expect(savedAt(p.local())).toBe('f2@20');
      expect(inDrive(drive)).toBe('f2@20');
      expect(p.queue()).toBeUndefined();
      expect(p.base()).toBe(drive.files.get(PROGRESS)!.version);
    });

    test('lands before the native part looks: that keeps its place, and the engine sends it', async () => {
      const p = await uploading((p) => p.save('f1', 11));
      await drive.land();
      drive.hold = false;
      await p.sync.takeBack(back(null, keptAt('f2', 20, 60, 'v1')));
      await p.sync.flush();
      expect(inDrive(drive)).toBe('f2@20');
      expect(drive.record().pendingConflict).toBeUndefined();
    });

    test('a merge that lands over a conflict the native part moved into keeps the place heard there', async () => {
      const p = await handedOver(drive);
      at(1);
      await p.save('f1', 11);
      drive.write(record('ipad', 'f3', 30, 5));
      drive.hold = true;
      void p.sync.flush();
      await tick();
      const theirs = record('ipad', 'f3', 30, 5, { pendingConflict: [{ ...place('f2', 50), deviceId: 'mac', deviceName: 'mac', listenedAt: iso(40) }] });
      const known = { record: theirs, version: drive.write(theirs), heard: false };
      await p.sync.takeBack(back(known, keptAt('f2', 55, 60, known.version)));
      await drive.land();
      const asked = await p.sync.open(BOOK);
      expect(asked.kind === 'conflict' && savedAt(asked.entries[0] as never)).toBe('f2@55');
    });
  });

  test('a flush that read Drive before the return uploads nothing from then', async () => {
    const p = await handedOver(drive);
    at(1);
    await p.save('f1', 11);
    const known = wrote('f2', 20, 60);
    const answer = drive.holdRead();
    const flushing = p.sync.flush();
    await tick();
    await p.sync.takeBack(back(known));
    answer();
    await flushing;
    expect(inDrive(drive)).toBe('f2@20');
    expect(savedAt(p.local())).toBe('f2@20');
  });

  test('an open that read Drive before the return looks again', async () => {
    const p = await handedOver(drive);
    const answer = drive.holdRead();
    const opening = p.sync.open(BOOK);
    await tick();
    const known = wrote('f2', 20, 60);
    await p.sync.takeBack(back(known));
    answer();
    expect(placeOf(await opening)).toBe('f2@20');
    expect(p.base()).toBe(known.version);
  });

  test('a mark that read Drive before the return goes on what was taken back', async () => {
    const p = await handedOver(drive);
    const answer = drive.holdRead();
    const marking = p.sync.setFinished(BOOK, true);
    await tick();
    const known = wrote('f2', 20, 60);
    await p.sync.takeBack(back(known));
    answer();
    await marking;
    expect(p.local()).toMatchObject({ ...place('f2', 20), finished: true });
    expect(p.base()).toBe(known.version);
  });

  describe('an answer to what open() found before the return', () => {
    type Phone = Awaited<ReturnType<typeof handedOver>>;
    const automatic: Array<[string, (p: Phone, r: ProgressRecord) => Promise<unknown>]> = [
      ['resolve', (p, r) => p.sync.resolve(BOOK, { ...place('f3', 30), deviceId: 'ipad' }, { listenedAt: r.listenedAt! })],
      ['adopt', (p, r) => p.sync.adopt(r)],
    ];
    const own: Array<[string, (p: Phone, r: ProgressRecord) => Promise<unknown>]> = [
      ["the user's choice", (p) => p.sync.resolve(BOOK, place('f3', 30))],
      ['"Resume there"', (p) => p.sync.answered(BOOK)],
      ['"Stay here"', (p) => p.sync.answered(BOOK, p.local())],
    ];

    /** The iPad listened at minute 50; `open()` asks. The native part listened later. */
    async function asked() {
      const p = await handedOver(drive);
      const theirs = record('ipad', 'f3', 30, 50);
      drive.write(theirs);
      expect(placeOf(await p.sync.open(BOOK))).toBe('other-device');
      return { ...p, theirs, native: back(null, keptAt('f2', 20, 60, 'v1')) };
    }
    async function nothingLost(p: Phone) {
      expect(savedAt(p.local())).toBe('f2@20');
      expect(p.queue()).toMatchObject({ baseVersion: 'v1' });
      const again = await p.sync.open(BOOK);
      expect(again.kind === 'other-device' && [again.local, again.remote].map((r) => savedAt(r!))).toEqual(['f2@20', 'f3@30']);
    }

    test.each([...automatic, ...own])('%s, given after the return: refused, nothing changes', async (_name, answer) => {
      const p = await asked();
      await p.sync.takeBack(p.native);
      const before = snapshot(p.kv);
      await expect(answer(p, p.theirs)).rejects.toThrow(RemoteMovedError);
      expect(snapshot(p.kv)).toEqual(before);
      await nothingLost(p);
      await expect(answer(p, p.theirs)).resolves.not.toThrow(); // asked again, with that place in it
    });

    test.each(automatic)('%s, waiting for its turn as the return comes', async (_name, answer) => {
      const p = await asked();
      await p.save('f1', 10); // something to send, so the flush asks the gate, which never answers
      p.sync.setUploadGate(() => new Promise(() => {}));
      const flushing = p.sync.flush();
      const answering = expect(answer(p, p.theirs)).rejects.toThrow(RemoteMovedError);
      await vi.advanceTimersByTimeAsync(5_000);
      await p.sync.takeBack(p.native);
      await vi.advanceTimersByTimeAsync(10_000);
      await Promise.all([flushing, answering]);
      await nothingLost(p);
    });

    test.each(automatic)('%s, reading Drive as the return comes', async (_name, answer) => {
      const p = await asked();
      const read = drive.holdRead();
      const answering = expect(answer(p, p.theirs)).rejects.toThrow(RemoteMovedError);
      await tick();
      await p.sync.takeBack(p.native);
      read();
      await answering;
      await nothingLost(p);
    });
  });

  test('a conflict moved into stays a question, also over a save here that was never handed over', async () => {
    const p = await handedOver(drive);
    at(55);
    await p.save('f1', 20);
    const theirs = record('ipad', 'f3', 30, 5, { pendingConflict: [{ ...place('f2', 50), deviceId: 'mac', deviceName: 'mac', listenedAt: iso(40) }] });
    const known = { record: theirs, version: drive.write(theirs), heard: false };
    await p.sync.takeBack(back(known, keptAt('f2', 55, 60, known.version)));
    await p.sync.flush();
    const asked = await p.sync.open(BOOK);
    expect(asked.kind === 'conflict' && asked.entries.map((e) => savedAt(e as never))).toEqual(['f2@55', 'f2@50', 'f3@30']);
  });
});

describe('an upload on its way when the book was forgotten', () => {
  /** f1@11 hangs on its way; the book is forgotten, then played again up to f1@5. */
  async function forgotten(again = true) {
    const p = await handedOver(drive);
    at(1);
    await p.save('f1', 11);
    drive.hold = true;
    void p.sync.flush();
    await tick();
    await p.sync.forget(BOOK);
    at(10);
    if (again) await p.save('f1', 5);
    return p;
  }
  let owner: 'screens' | 'native';
  const leave = (p: ReturnType<typeof phone>) => {
    owner = 'native';
    p.sync.setUploadGate(async () => owner === 'screens');
    drive.hold = false;
  };
  const written = () => {
    const r = record('phone', 'f2', 20, 60);
    return { record: r, version: drive.write(r), heard: true };
  };

  test('and then failed: what the native part wrote since stays in Drive', async () => {
    const p = await forgotten();
    leave(p);
    const known = written();
    drive.fail();
    await tick();
    expect(inDrive(drive)).toBe('f2@20');
    owner = 'screens';
    await p.sync.takeBack({ bookId: BOOK, known, kept: null });
    await p.sync.flush();
    expect(inDrive(drive)).toBe('f2@20');
    expect(savedAt(p.local())).toBe('f2@20');
  });

  test.each(['flush', 'open'])('and then landed over what the native part wrote: that goes again, %s first', async (first) => {
    const p = await forgotten();
    leave(p);
    const known = written();
    await drive.land();
    owner = 'screens';
    await p.sync.takeBack({ bookId: BOOK, known, kept: null });
    if (first === 'open') await p.sync.open(BOOK);
    await p.sync.flush();
    await p.sync.flush();
    expect(inDrive(drive)).toBe('f2@20');
    expect(savedAt(p.local())).toBe('f2@20');
  });

  test('while the native part has the book: nothing is deleted, but later, also after a restart', async () => {
    const p = await forgotten(false);
    leave(p);
    drive.asked.length = 0;
    await drive.land();
    expect(inDrive(drive)).toBe('f1@11');
    expect(drive.asked).toEqual([]);
    const again = phone(drive, p.kv);
    expect((await again.sync.open(BOOK)).kind).toBe('none'); // not back on screen either
    await again.sync.flush();
    expect(drive.files.has(PROGRESS)).toBe(false);
    expect([...p.kv.map]).toEqual([[BASE, null]]); // as `open()` leaves it for any new book
  });

  test('and then landed, and marked as finished in the library before it is deleted: the old place is not back', async () => {
    const p = await forgotten(false);
    leave(p);
    await drive.land();
    owner = 'screens';
    await p.sync.setFinished(BOOK, true);
    expect(p.local()).toMatchObject({ partOffsetMs: 0, finished: true });
    await p.sync.flush();
    await p.sync.flush();
    expect(drive.record()).toMatchObject({ partOffsetMs: 0, finished: true });
  });

  test('and then landed, and the storage is full: later uploads still go', async () => {
    const p = await forgotten(false);
    leave(p);
    const { set } = p.kv;
    p.kv.set = async (key, v) => {
      if (key.startsWith('forgotten/')) throw new Error('disk full');
      return set(key, v);
    };
    await drive.land();
    p.kv.set = set;
    owner = 'screens';
    at(20);
    await p.save('f2', 5);
    void p.sync.flush();
    await tick();
    expect(savedAt(drive.record())).toBe('f2@5');
  });

  test("and then landed, and another device listened since: that device's place stays", async () => {
    const p = await forgotten(false);
    leave(p);
    await drive.land();
    drive.write(record('ipad', 'f3', 30, 50));
    owner = 'screens';
    await p.sync.flush();
    expect(inDrive(drive)).toBe('f3@30');
    expect([...p.kv.map.keys()]).toEqual([]);
  });

  test('the native part takes over between looking and deleting: nothing is deleted', async () => {
    const p = await forgotten(false);
    leave(p);
    await drive.land();
    owner = 'screens';
    const read = drive.holdRead();
    const flushing = p.sync.flush();
    await tick();
    owner = 'native';
    written();
    read();
    await flushing;
    expect(inDrive(drive)).toBe('f2@20');
  });
});

describe('the upload gate', () => {
  const bookmark = { id: 'b', bookPositionMs: 0, createdAt: iso(0) } as Bookmark;

  test('no: the queue and its base stay, no request is made, and bookmarks still go', async () => {
    const p = await handedOver(drive);
    at(1);
    await p.save('f1', 11);
    await p.sync.saveBookmarks(BOOK, [bookmark]);
    const before = structuredClone([p.queue(), p.base()]);
    drive.asked.length = 0;
    let open = false;
    p.sync.setUploadGate(async () => open);
    await p.sync.flush();
    expect(drive.asked).toEqual([`get bookmarks/${BOOK}.json`, `put bookmarks/${BOOK}.json`]);
    expect([p.queue(), p.base()]).toEqual(before);
    open = true;
    await p.sync.flush();
    expect(inDrive(drive)).toBe('f1@11');
  });

  test('is asked again after Drive was read; a no then holds up nothing else', async () => {
    const p = await handedOver(drive);
    await p.save('f1', 11);
    await p.sync.saveBookmarks(BOOK, [bookmark]);
    const answers = [true, false];
    p.sync.setUploadGate(async () => answers.shift() ?? false);
    drive.asked.length = 0;
    await p.sync.flush();
    expect(drive.asked).toEqual([`get ${PROGRESS}`, `get bookmarks/${BOOK}.json`, `put bookmarks/${BOOK}.json`]);
    expect(p.queue()).toBeDefined();
  });

  test.each([
    ['an answer', (p: ReturnType<typeof phone>) => p.sync.resolve(BOOK, place('f3', 30))],
    ['an automatic answer', (p: ReturnType<typeof phone>) => p.sync.resolve(BOOK, { ...place('f1', 10), deviceId: 'phone' }, { listenedAt: iso(0) })],
  ])('holds back %s too: stored and queued, sent later', async (_name, answer) => {
    const p = await handedOver(drive);
    const version = drive.write(record('ipad', 'f3', 30, 5, { pendingConflict: [{ ...place('f1', 10), deviceId: 'phone', deviceName: 'phone', listenedAt: iso(0) }] }));
    await p.sync.open(BOOK);
    p.sync.setUploadGate(async () => false);
    const chosen = await answer(p);
    expect(drive.files.get(PROGRESS)!.version).toBe(version);
    expect(p.queue()).toMatchObject({ baseVersion: version, mode: 'resolve' });
    p.sync.setUploadGate(null);
    await p.sync.flush();
    expect(inDrive(drive)).toBe(savedAt(chosen));
    expect(drive.record().pendingConflict).toBeUndefined();
  });

  test('no answer, or an error, is a no', async () => {
    const p = await handedOver(drive);
    await p.save('f1', 11);
    p.sync.setUploadGate(async () => Promise.reject(new Error('bridge')));
    await p.sync.flush();
    p.sync.setUploadGate(() => new Promise(() => {}));
    const flushing = p.sync.flush();
    await vi.advanceTimersByTimeAsync(15_000);
    await flushing;
    expect(inDrive(drive)).toBe('f1@10');
    expect(p.queue()).toBeDefined();
    expect(vi.getTimerCount()).toBe(0);
  });

  test('is asked before every attempt of one upload', async () => {
    const fake = new FakeDrive();
    let owner = 'screens';
    let refused = 0;
    const answer: typeof fetch = async (input, init) => {
      if (init?.method !== 'POST' && init?.method !== 'PATCH') return fake.fetch(input, init);
      refused++;
      return new Response(null, { status: 503 });
    };
    const client = new DriveClient({ getToken: async () => 't' }, answer, async () => void (owner = 'native'));
    const p = phone(driveAppDataStore(client));
    p.sync.setUploadGate(async () => owner === 'screens');
    await p.save('f1', 11);
    await p.sync.flush();
    expect(refused).toBe(1);
    expect(p.queue()).toMatchObject({ baseVersion: null });
  });
});

describe('settled', () => {
  test('nothing on its way: at once', async () => {
    const p = await handedOver(drive);
    await p.sync.settled(12_000);
    expect(vi.getTimerCount()).toBe(0);
  });

  test('an upload that hangs: at the limit', async () => {
    const p = await handedOver(drive);
    await p.save('f1', 11);
    drive.hold = true;
    void p.sync.flush();
    await tick();
    let done = false;
    void p.sync.settled(12_000).then(() => (done = true));
    await vi.advanceTimersByTimeAsync(11_999);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  test('an upload that starts while waiting is waited for too', async () => {
    const p = await handedOver(drive);
    await p.save('f1', 11);
    drive.hold = true;
    void p.sync.flush();
    await tick();
    let done = false;
    void p.sync.settled(12_000).then(() => (done = true));
    await p.save('f1', 12);
    void p.sync.flush();
    await drive.land();
    expect([done, inDrive(drive)]).toEqual([false, 'f1@11']);
    await drive.land();
    expect([done, inDrive(drive)]).toEqual([true, 'f1@12']);
    expect(vi.getTimerCount()).toBe(0);
  });
});

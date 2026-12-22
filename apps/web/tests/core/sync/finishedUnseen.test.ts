/**
 * R16: marking a book finished says nothing about where another device is.
 * A mark that meets another device's unseen place in Drive is added to it, and
 * everything else goes on as if there had been no mark.
 */
import { expect, describe, it } from 'vitest';
import { NEVER_LISTENED, type ProgressRecord } from '../../../src/core/sync/records';
import { RemoteMovedError, SyncEngine, type AppDataStore } from '../../../src/core/sync/syncEngine';
import type { KeyValueStore } from '../../../src/platform/types';

const MIN = 60_000;
const BOOK = 'book-1';
const FILE = `progress/${BOOK}.json`;

class Drive implements AppDataStore {
  readonly files = new Map<string, { text: string; version: string }>();
  offline = false;
  /** Runs once, while the next upload is on its way. */
  duringPut: (() => Promise<unknown>) | null = null;
  private count = 0;
  async get(name: string) {
    if (this.offline) throw new TypeError('Failed to fetch');
    const file = this.files.get(name);
    return file ? { ...file } : null;
  }
  async put(name: string, text: string) {
    if (this.offline) throw new TypeError('Failed to fetch');
    const during = this.duringPut;
    this.duringPut = null;
    await during?.();
    const version = `v${++this.count}`;
    this.files.set(name, { text, version });
    return { version };
  }
  async del(name: string) {
    this.files.delete(name);
  }
  async list() {
    return [];
  }
  record(): ProgressRecord {
    return JSON.parse(this.files.get(FILE)!.text) as ProgressRecord;
  }
  places(): number[] {
    const r = this.record();
    return [r.bookPositionMs, ...(r.pendingConflict ?? []).map((e) => e.bookPositionMs)].map((ms) => ms / MIN);
  }
}

class Kv implements KeyValueStore {
  readonly map = new Map<string, unknown>();
  async get<T>(key: string) {
    return this.map.get(key) as T | undefined;
  }
  async set<T>(key: string, v: T) {
    this.map.set(key, v);
  }
  async del(key: string) {
    this.map.delete(key);
  }
  async keys(prefix: string) {
    return [...this.map.keys()].filter((k) => k.startsWith(prefix));
  }
}

let clock = Date.parse('2026-12-22T10:00:00.000Z');
const now = () => new Date((clock += MIN));

function device(drive: Drive, id: string) {
  const kv = new Kv();
  const launch = () => new SyncEngine(drive, kv, { id, name: id.toUpperCase() }, now);
  const d = {
    kv,
    engine: launch(),
    relaunch: () => (d.engine = launch()),
    save: (min: number, finished = false) =>
      d.engine.save({ bookId: BOOK, partFileId: 'p', partOffsetMs: min * MIN, bookPositionMs: min * MIN, speed: 1, finished }),
    local: () => kv.map.get(`progress/${BOOK}`) as ProgressRecord,
  };
  return d;
}

/** B is at 5 min, uploaded; A then listened to `min`, which B has not seen. */
async function aAhead(min = 45) {
  const drive = new Drive();
  const b = device(drive, 'b');
  await b.save(5);
  await b.engine.flush();
  const a = device(drive, 'a');
  await a.engine.open(BOOK);
  await a.save(min);
  await a.engine.flush();
  return { drive, a, b };
}

async function mark(drive: Drive, b: ReturnType<typeof device>, offline: boolean, finished = true) {
  drive.offline = offline;
  await b.engine.setFinished(BOOK, finished, 'p');
  drive.offline = false;
  await b.engine.flush();
}

for (const offline of [true, false]) {
  describe(`marked finished ${offline ? 'offline' : 'online'}, over another device's unseen place`, () => {
    it('adds the mark and leaves the place that device\'s', async () => {
      const { drive, b } = await aAhead();
      const before = drive.record();
      await mark(drive, b, offline);
      expect(drive.record()).toEqual({ ...before, finished: true, markedBy: 'b' });
      expect(b.local()).toMatchObject({ bookPositionMs: 5 * MIN, deviceId: 'b', finished: true });
      expect(await b.kv.keys('syncq/')).toEqual([]);
    });

    it('a save here afterwards is compared: both places are kept, and the app is told', async () => {
      const { drive, b } = await aAhead();
      await mark(drive, b, offline);
      const conflicts: string[] = [];
      b.engine.onConflict((id) => conflicts.push(id));
      await b.save(7, true);
      await b.engine.flush();
      expect(drive.places()).toEqual([45, 7]);
      expect(drive.record()).toMatchObject({ deviceId: 'a', finished: true });
      expect(conflicts).toEqual([BOOK]);
    });

    it('a mark taken back is compared just the same', async () => {
      const { drive, b } = await aAhead();
      await mark(drive, b, offline);
      await mark(drive, b, offline, false);
      expect(drive.record()).toMatchObject({ deviceId: 'a', finished: false });
      await b.save(7);
      await b.engine.flush();
      expect(drive.places()).toEqual([45, 7]);
    });

    it('a save made while the mark is uploading is compared too', async () => {
      const { drive, b } = await aAhead();
      drive.offline = offline;
      await b.engine.setFinished(BOOK, true, 'p');
      drive.offline = false;
      drive.duringPut = () => b.save(7, true);
      await b.engine.flush();
      expect(b.local().bookPositionMs).toBe(7 * MIN);
      await b.engine.flush();
      expect(drive.places()).toEqual([45, 7]);
    });

    it('opening asks which place, as without the mark, until it is answered', async () => {
      const { drive, b } = await aAhead();
      await mark(drive, b, offline);
      b.relaunch();
      expect(await b.engine.open(BOOK)).toMatchObject({
        kind: 'other-device',
        local: { bookPositionMs: 5 * MIN, finished: true },
        remote: { bookPositionMs: 45 * MIN, finished: true, deviceId: 'a' },
      });
      // "Resume there", then closed before any save: it still resumes there.
      await b.engine.answered(BOOK);
      b.relaunch();
      expect(await b.engine.open(BOOK)).toMatchObject({ kind: 'ok', record: { bookPositionMs: 45 * MIN, finished: true } });
    });

    it("does not make the other device's older place beat its own later, unsent one", async () => {
      const { drive, a, b } = await aAhead();
      await a.save(50); // not uploaded yet
      await mark(drive, b, offline);
      expect(await a.engine.open(BOOK)).toMatchObject({ kind: 'ok', record: { bookPositionMs: 50 * MIN } });
      await a.engine.flush();
      expect(drive.places()).toEqual([50]);
    });

    for (const opened of [false, true]) {
      it(`survives a save the other device had yet to send${opened ? ', also when it opens the book first' : ''}`, async () => {
        const { drive, a, b } = await aAhead();
        await a.save(50);
        await mark(drive, b, offline);
        if (opened) expect(await a.engine.open(BOOK)).toMatchObject({ record: { bookPositionMs: 50 * MIN, finished: true } });
        await a.engine.flush();
        expect(drive.record()).toMatchObject({ bookPositionMs: 50 * MIN, deviceId: 'a', finished: true });
        // Seen by now: taking it back there works, and nothing of the label is left.
        await a.save(51, false);
        await a.engine.flush();
        expect(drive.record()).toMatchObject({ bookPositionMs: 51 * MIN, finished: false });
        expect(drive.record()).not.toHaveProperty('markedBy');
      });
    }

    it('the other device takes the mark over', async () => {
      const { drive, a, b } = await aAhead();
      await mark(drive, b, offline);
      expect(await a.engine.open(BOOK)).toMatchObject({ kind: 'ok', record: { bookPositionMs: 45 * MIN, finished: true } });
    });

    it('a device that never listened to the book has nothing to ask, but is still compared', async () => {
      const { drive } = await aAhead();
      const c = device(drive, 'c');
      await mark(drive, c, offline);
      expect(drive.record()).toMatchObject({ bookPositionMs: 45 * MIN, deviceId: 'a', finished: true });
      expect(drive.record().listenedAt).not.toBe(NEVER_LISTENED);
      const copy = new Map(c.kv.map);
      expect(await c.engine.open(BOOK)).toMatchObject({ kind: 'ok', record: { bookPositionMs: 45 * MIN, finished: true } });
      c.kv.map.clear();
      for (const [k, v] of copy) c.kv.map.set(k, v);
      await c.save(7);
      await c.engine.flush();
      expect(drive.places()).toEqual([45, 7]);
    });

    it('30 s away or less is the same place, as everywhere', async () => {
      const { drive, b } = await aAhead(5.5);
      await mark(drive, b, offline);
      await b.save(7, true);
      await b.engine.flush();
      expect(drive.places()).toEqual([7]);
    });

    it('a conflict settled elsewhere is not passed over either', async () => {
      const { drive, a, b } = await aAhead();
      await b.save(6);
      await b.engine.flush(); // Drive: A's 45 and B's 6; B's copy carries the conflict
      expect(drive.places()).toEqual([45, 6]);
      const r = drive.record();
      await a.engine.open(BOOK);
      await a.engine.resolve(BOOK, { bookPositionMs: r.bookPositionMs, partFileId: 'p', partOffsetMs: r.partOffsetMs });
      await mark(drive, b, offline);
      expect(drive.record()).toMatchObject({ deviceId: 'a', finished: true });
      await b.save(7, true);
      await b.engine.flush();
      expect(drive.places()).toEqual([45]);
      expect(await b.engine.open(BOOK)).toMatchObject({ kind: 'other-device', local: { bookPositionMs: 7 * MIN } });
    });
  });
}

it('a mark that lands while an answer reads Drive is not written over: the answer is weighed again', async () => {
  const { drive, b } = await aAhead();
  drive.offline = true;
  await b.engine.setFinished(BOOK, true, 'p');
  drive.offline = false;
  let land!: () => void;
  drive.duringPut = () => new Promise<void>((r) => (land = r));
  const flushing = b.engine.flush();
  const opened = await b.engine.open(BOOK);
  if (opened.kind !== 'other-device') throw new Error(opened.kind);
  await new Promise((r) => setTimeout(r, 0));
  const get = drive.get.bind(drive);
  drive.get = async (name) => {
    const before = await get(name);
    drive.get = get;
    land();
    await flushing;
    return before; // read just before the mark landed
  };
  await expect(b.engine.adopt(opened.remote)).rejects.toBeInstanceOf(RemoteMovedError);
  const again = await b.engine.open(BOOK);
  if (again.kind !== 'other-device') throw new Error(again.kind);
  await b.engine.adopt(again.remote);
  await b.engine.flush();
  expect(drive.record()).toMatchObject({ bookPositionMs: 45 * MIN, finished: true });
  expect(b.local()).toMatchObject({ bookPositionMs: 45 * MIN, finished: true });
});

it("a mark that lands late over the other device's newer place: that device sends its place again, with the mark", async () => {
  const { drive, a, b } = await aAhead();
  drive.duringPut = async () => {
    await a.save(50);
    await a.engine.flush();
  };
  await mark(drive, b, true);
  expect(drive.places()).toEqual([45]); // Drive can't refuse a late upload
  const changes: unknown[] = [];
  a.engine.onChange((c) => changes.push(c));
  expect(await a.engine.open(BOOK)).toMatchObject({ kind: 'ok', record: { bookPositionMs: 50 * MIN, finished: true } });
  expect(changes).toHaveLength(1); // which makes the app flush
  await a.engine.flush();
  expect(drive.record()).toMatchObject({ bookPositionMs: 50 * MIN, deviceId: 'a', finished: true });
  await a.engine.open(BOOK);
  expect(await a.kv.keys('syncq/')).toEqual([]); // once
});

for (const offline of [true, false]) {
  it(`marked ${offline ? 'offline' : 'online'} while Drive holds an older place of this very device: the newer one stays`, async () => {
    // An upload of a page since closed landed late.
    const { drive, a } = await aAhead();
    const old = drive.files.get(FILE)!.text;
    await a.save(50);
    await a.engine.flush();
    drive.files.set(FILE, { text: old, version: 'late' });
    await mark(drive, a, offline);
    expect(a.local()).toMatchObject({ bookPositionMs: 50 * MIN, finished: true });
    expect(drive.record()).toMatchObject({ bookPositionMs: 50 * MIN, finished: true });
  });
}

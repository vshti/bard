/**
 * A book marked finished here while another device's later place waits in Drive: the two places are
 * asked about, or the later one is followed. Neither may lose the mark.
 */
import { describe, expect, it } from 'vitest';
import type { ProgressRecord } from '../../../src/core/sync/records';
import { SyncEngine, type AppDataStore } from '../../../src/core/sync/syncEngine';
import type { KeyValueStore } from '../../../src/platform/types';

const MIN = 60_000;
const BOOK = 'book-1';
const FILE = `progress/${BOOK}.json`;

class Drive implements AppDataStore {
  readonly files = new Map<string, { text: string; version: string }>();
  offline = false;
  private count = 0;
  async get(name: string) {
    if (this.offline) throw new TypeError('Failed to fetch');
    const file = this.files.get(name);
    return file ? { ...file } : null;
  }
  async put(name: string, text: string) {
    if (this.offline) throw new TypeError('Failed to fetch');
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
  const engine = new SyncEngine(drive, kv, { id, name: id.toUpperCase() }, now);
  return {
    kv,
    engine,
    save: (min: number, finished = false) =>
      engine.save({ bookId: BOOK, partFileId: 'p', partOffsetMs: min * MIN, bookPositionMs: min * MIN, speed: 1, finished }),
    local: () => kv.map.get(`progress/${BOOK}`) as ProgressRecord,
  };
}

/** Both know minute 5. The PC goes on to 10 without a connection, and then the iPad goes on to 40. */
async function apart(startFinished = false) {
  const drive = new Drive();
  const [pc, ipad] = [device(drive, 'pc'), device(drive, 'ipad')];
  await pc.save(5, startFinished);
  await pc.engine.flush();
  await ipad.engine.open(BOOK);
  drive.offline = true;
  await pc.save(10, startFinished);
  drive.offline = false;
  await ipad.save(40);
  await ipad.engine.flush();
  return { drive, pc, ipad };
}

describe('marked finished while two places are apart', () => {
  it('keeps the mark on the question, and both places', async () => {
    const { drive, pc } = await apart();
    drive.offline = true;
    await pc.engine.setFinished(BOOK, true, 'p');
    drive.offline = false;
    await pc.engine.flush();
    const r = drive.record();
    expect(r).toMatchObject({ bookPositionMs: 40 * MIN, deviceId: 'ipad', finished: true });
    expect(r.pendingConflict).toMatchObject([{ bookPositionMs: 10 * MIN, deviceId: 'pc' }]);
    expect(pc.local().finished).toBe(true);
  });

  it('keeps it when the book was played on after the mark', async () => {
    const { drive, pc } = await apart();
    drive.offline = true;
    await pc.engine.setFinished(BOOK, true, 'p');
    await pc.save(11, true);
    drive.offline = false;
    await pc.engine.flush();
    expect(drive.record().finished).toBe(true);
  });

  it('keeps it when the player itself reached the end', async () => {
    const { drive, pc } = await apart();
    drive.offline = true;
    await pc.save(60, true);
    drive.offline = false;
    await pc.engine.flush();
    expect(drive.record()).toMatchObject({ bookPositionMs: 40 * MIN, finished: true });
  });

  it('keeps it when the other place is followed', async () => {
    const { drive, pc } = await apart();
    drive.offline = true;
    await pc.engine.setFinished(BOOK, true, 'p');
    drive.offline = false;
    const opened = await pc.engine.open(BOOK);
    if (opened.kind !== 'other-device') throw new Error(opened.kind);
    await pc.engine.adopt(opened.remote);
    await pc.engine.flush();
    expect(drive.record()).toMatchObject({ bookPositionMs: 40 * MIN, finished: true });
    expect(pc.local()).toMatchObject({ bookPositionMs: 40 * MIN, finished: true });
  });

  it('keeps it when the other place is chosen', async () => {
    const { drive, pc } = await apart();
    drive.offline = true;
    await pc.engine.setFinished(BOOK, true, 'p');
    drive.offline = false;
    const opened = await pc.engine.open(BOOK);
    if (opened.kind !== 'other-device') throw new Error(opened.kind);
    await pc.engine.answered(BOOK, undefined, undefined, { there: opened.remote });
    await pc.engine.flush();
    expect(drive.record()).toMatchObject({ bookPositionMs: 40 * MIN, finished: true });
    expect(pc.local()).toMatchObject({ bookPositionMs: 40 * MIN, finished: true });
  });

  it('says nothing for a mark that is older than this and was taken away elsewhere', async () => {
    const { drive, pc, ipad } = await apart(true);
    await ipad.engine.setFinished(BOOK, false, 'p');
    await ipad.engine.flush();
    await pc.engine.flush();
    expect(drive.record()).toMatchObject({ bookPositionMs: 40 * MIN, finished: false });
  });

  it('a mark taken back before it was sent is gone', async () => {
    const { drive, pc } = await apart();
    drive.offline = true;
    await pc.engine.setFinished(BOOK, true, 'p');
    await pc.engine.setFinished(BOOK, false, 'p');
    drive.offline = false;
    await pc.engine.flush();
    expect(drive.record()).toMatchObject({ bookPositionMs: 40 * MIN, finished: false });
  });

  it('keeps it when the end is reached while the question is up', async () => {
    const { drive, pc } = await apart();
    await pc.engine.flush();
    expect(drive.record().pendingConflict).toHaveLength(1);
    await pc.save(60, true);
    await pc.engine.flush();
    expect(drive.record()).toMatchObject({ bookPositionMs: 40 * MIN, deviceId: 'ipad', finished: true });
    expect(pc.local()).toMatchObject({ bookPositionMs: 60 * MIN, finished: true });
    await pc.engine.open(BOOK);
    await pc.engine.resolve(BOOK, { partFileId: 'p', partOffsetMs: 40 * MIN, bookPositionMs: 40 * MIN, deviceId: 'ipad' });
    await pc.engine.flush();
    expect(drive.record()).toMatchObject({ bookPositionMs: 40 * MIN, finished: true });
    expect(drive.record().pendingConflict).toBeUndefined();
  });

  it('keeps it through an answer, when Drive changed again before that was sent', async () => {
    const { drive, pc, ipad } = await apart();
    await pc.engine.flush();
    await pc.engine.open(BOOK);
    drive.offline = true;
    await pc.engine.setFinished(BOOK, true, 'p');
    await pc.engine.resolve(BOOK, { partFileId: 'p', partOffsetMs: 10 * MIN, bookPositionMs: 10 * MIN, deviceId: 'pc' });
    drive.offline = false;
    await ipad.save(90);
    await ipad.engine.flush();
    await pc.engine.flush();
    expect(drive.record().finished).toBe(true);
    expect(pc.local().finished).toBe(true);
  });

  it('counts after an earlier "not finished" that was not sent yet', async () => {
    const { drive, pc } = await apart(true);
    await pc.engine.flush();
    drive.offline = true;
    await pc.engine.setFinished(BOOK, false, 'p');
    await pc.save(60, true);
    drive.offline = false;
    await pc.engine.flush();
    expect(drive.record().finished).toBe(true);
    expect(pc.local().finished).toBe(true);
  });

  it('is told to the screens when the other place is followed', async () => {
    const { drive, pc } = await apart();
    drive.offline = true;
    await pc.engine.setFinished(BOOK, true, 'p');
    drive.offline = false;
    const opened = await pc.engine.open(BOOK);
    if (opened.kind !== 'other-device') throw new Error(opened.kind);
    const told: boolean[] = [];
    pc.engine.onChange((c) => c.kind === 'progress' && told.push(c.record.finished));
    await pc.engine.adopt(opened.remote);
    expect(told.at(-1)).toBe(true);
    expect(told).not.toContain(false);
  });

  describe('by the native part, which then followed the iPad', () => {
    const back = (known: ProgressRecord, finished: boolean) => ({
      bookId: BOOK,
      known: { record: known, version: 'v2', heard: false },
      kept: null,
      moved: {
        from: { partFileId: 'p', partOffsetMs: 60 * MIN, bookPositionMs: 60 * MIN, speed: 1, finished, listenedAt: '2026-12-22T10:30:00.000Z', base: 'v1' },
        toMs: 40 * MIN,
        deviceName: 'IPAD',
      },
    });
    async function followed(startFinished: boolean, finished: boolean) {
      const drive = new Drive();
      const [pc, ipad] = [device(drive, 'pc'), device(drive, 'ipad')];
      await pc.save(5, startFinished);
      await pc.engine.flush();
      await ipad.engine.open(BOOK);
      await ipad.save(40, false);
      await ipad.engine.flush();
      await pc.engine.takeBack(back(drive.record(), finished));
      await pc.engine.flush();
      return { drive, pc };
    }
    it('keeps the place followed, finished', async () => {
      const { drive, pc } = await followed(false, true);
      expect(drive.record()).toMatchObject({ bookPositionMs: 40 * MIN, finished: true });
      expect(pc.local()).toMatchObject({ bookPositionMs: 40 * MIN, finished: true });
    });
    it('not for a mark that it was handed', async () => {
      const { drive } = await followed(true, true);
      expect(drive.record()).toMatchObject({ bookPositionMs: 40 * MIN, finished: false });
    });
  });
});

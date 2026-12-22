/**
 * Sync engine (plan Task 8 + Addendum A7).
 *
 * In-memory AppDataStore with increasing ISO versions and an in-memory
 * KeyValueStore; the owner scenario comes from the builder check:
 * Android saves offline at 2h40m, Windows saves at 3h10m and flushes,
 * Android comes online and flushes — the remote keeps Windows' position and
 * Android's position lands in pendingConflict.
 */
import { expect, test, vi } from 'vitest';
import {
  AuthExpiredError,
  DriveApiError,
  RateLimitError,
} from '../../../src/core/drive/driveClient';
import { RemoteMovedError, SyncEngine, type AppDataStore, type SyncChange } from '../../../src/core/sync/syncEngine';
import { pickLatest } from '../../../src/core/sync/latest';
import { NEVER_LISTENED, type Bookmark, type ProgressRecord } from '../../../src/core/sync/records';
import type { KeyValueStore } from '../../../src/platform/types';

const BOOK = 'book-1';
const FILE = `progress/${BOOK}.json`;

class MemoryAppDataStore implements AppDataStore {
  readonly files = new Map<string, { text: string; version: string }>();
  failGet: Error | null = null;
  failPut: Error | null = null;
  private counter = 0;

  async get(name: string): Promise<{ text: string; version: string } | null> {
    if (this.failGet) throw this.failGet;
    const file = this.files.get(name);
    return file ? { ...file } : null;
  }
  async put(name: string, text: string): Promise<{ version: string }> {
    if (this.failPut) throw this.failPut;
    const version = new Date(1_700_000_000_000 + ++this.counter * 1000).toISOString();
    this.files.set(name, { text, version });
    return { version };
  }
  async del(name: string): Promise<void> {
    this.files.delete(name);
  }
  async list(prefix: string): Promise<Array<{ name: string; version: string }>> {
    return [...this.files.entries()]
      .filter(([name]) => name.startsWith(prefix))
      .map(([name, file]) => ({ name, version: file.version }));
  }
}

class MemoryKeyValueStore implements KeyValueStore {
  readonly map = new Map<string, unknown>();
  async get<T>(key: string): Promise<T | undefined> {
    return this.map.get(key) as T | undefined;
  }
  async set<T>(key: string, v: T): Promise<void> {
    this.map.set(key, v);
  }
  async del(key: string): Promise<void> {
    this.map.delete(key);
  }
  async keys(prefix: string): Promise<string[]> {
    return [...this.map.keys()].filter((k) => k.startsWith(prefix));
  }
}

function makeEngine(
  remote: MemoryAppDataStore,
  local: MemoryKeyValueStore,
  device: { id: string; name: string },
  now?: () => Date,
): SyncEngine {
  return new SyncEngine(remote, local, device, now);
}

const android = { id: 'device-a', name: 'Android' };
const windows = { id: 'device-b', name: 'Windows' };

function savePos(
  engine: SyncEngine,
  bookPositionMs: number,
  partFileId = 'part-0',
): Promise<unknown> {
  return engine.save({
    bookId: BOOK,
    partFileId,
    partOffsetMs: bookPositionMs,
    bookPositionMs,
    speed: 1,
    finished: false,
  });
}

function record(
  overrides: Partial<ProgressRecord> & Pick<ProgressRecord, 'deviceId' | 'deviceName'>,
): ProgressRecord {
  return {
    schemaVersion: 1,
    bookId: BOOK,
    partFileId: 'part-0',
    partOffsetMs: overrides.bookPositionMs ?? 0, // one long file: the same as the time in the book
    bookPositionMs: 0,
    speed: 1,
    finished: false,
    updatedAt: '2023-11-14T22:13:20.000Z',
    ...overrides,
  };
}

const TWO_H40 = 2 * 3600_000 + 40 * 60_000; // 9_600_000
const THREE_H10 = 3 * 3600_000 + 10 * 60_000; // 11_400_000

test('owner scenario: offline A at 2h40m, online B at 3h10m, A flushes last', async () => {
  const remote = new MemoryAppDataStore();
  const localA = new MemoryKeyValueStore();
  const localB = new MemoryKeyValueStore();
  let clock = 0;
  const now = () => new Date(1_700_000_000_000 + (clock += 60_000));

  const engineA = makeEngine(remote, localA, android, now);
  const engineB = makeEngine(remote, localB, windows, now);

  // A saves at 2h40m while offline: flush keeps the queue.
  await savePos(engineA, TWO_H40);
  remote.failPut = new TypeError('Failed to fetch');
  await engineA.flush();
  expect((await localA.keys('syncq/')).length).toBe(1);

  // B saves at 3h10m and flushes: remote was empty, base null → plain put.
  remote.failPut = null;
  await savePos(engineB, THREE_H10);
  await engineB.flush();
  expect(JSON.parse(remote.files.get(FILE)!.text).bookPositionMs).toBe(THREE_H10);

  // A comes online and flushes: versions differ, remote is from another
  // device → remote stays, A's position is appended to pendingConflict.
  await engineA.flush();
  const stored = JSON.parse(remote.files.get(FILE)!.text) as ProgressRecord;
  expect(stored.bookPositionMs).toBe(THREE_H10);
  expect(stored.pendingConflict?.length).toBe(1);
  expect(stored.pendingConflict?.[0].bookPositionMs).toBe(TWO_H40);
  expect(stored.pendingConflict?.[0].deviceId).toBe('device-a');
  expect(stored.pendingConflict?.[0].deviceName).toBe('Android');

  // open on either device returns conflict with both positions available,
  // newest listenedAt first (B's own position leads).
  for (const engine of [engineA, engineB]) {
    const result = await engine.open(BOOK);
    expect(result.kind).toBe('conflict');
    if (result.kind !== 'conflict') continue;
    expect(result.entries.map((e) => e.bookPositionMs)).toEqual([THREE_H10, TWO_H40]);
    expect(result.record.bookPositionMs).toBe(THREE_H10);
    for (const entry of result.entries) {
      expect(typeof entry.listenedAt).toBe('string');
    }
  }

  // Resolving to A's position clears the conflict everywhere.
  await engineA.resolve(BOOK, {
    bookPositionMs: TWO_H40,
    partFileId: 'part-0',
    partOffsetMs: TWO_H40,
  });
  const resolved = JSON.parse(remote.files.get(FILE)!.text) as ProgressRecord;
  expect(resolved.bookPositionMs).toBe(TWO_H40);
  expect(resolved.pendingConflict).toBeUndefined();

  const after = await engineA.open(BOOK);
  expect(after.kind).toBe('ok');
  if (after.kind === 'ok') expect(after.record.bookPositionMs).toBe(TWO_H40);
});

test('same device writing twice in a row is a plain overwrite', async () => {
  const remote = new MemoryAppDataStore();
  const local = new MemoryKeyValueStore();
  const engine = makeEngine(remote, local, android);

  await savePos(engine, 1000);
  await engine.flush();
  await savePos(engine, 2000);
  await engine.flush();

  const stored = JSON.parse(remote.files.get(FILE)!.text) as ProgressRecord;
  expect(stored.bookPositionMs).toBe(2000);
  expect(stored.pendingConflict).toBeUndefined();
  expect((await local.keys('syncq/')).length).toBe(0);
});

test('open: remote 45 s ahead from another device is other-device; 20 s is ok with remote applied', async () => {
  const remote = new MemoryAppDataStore();
  const local = new MemoryKeyValueStore();
  // The local record is written at 2023-11-14T22:13:20Z; the remote records
  // below are newer, so "newest by updatedAt" picks the remote in step 4.
  const engine = makeEngine(remote, local, android, () => new Date('2023-11-14T22:13:20.000Z'));

  await savePos(engine, 100_000);
  await engine.flush();

  const remoteAt = (updatedAt: string, posMs: number): ProgressRecord =>
    record({ deviceId: 'device-c', deviceName: 'iPad', updatedAt, partOffsetMs: posMs, bookPositionMs: posMs });

  // 45 s ahead, version differs from the sync base we last saw → other-device.
  remote.files.set(FILE, {
    text: JSON.stringify(remoteAt('2023-11-15T10:00:00.000Z', 145_000)),
    version: 'v2',
  });
  let result = await engine.open(BOOK);
  expect(result.kind).toBe('other-device');
  if (result.kind === 'other-device') {
    expect(result.local?.bookPositionMs).toBe(100_000);
    expect(result.remote.bookPositionMs).toBe(145_000);
  }

  // 20 s apart → ok, with the remote record applied locally.
  remote.files.set(FILE, {
    text: JSON.stringify(remoteAt('2023-11-15T10:00:00.000Z', 120_000)),
    version: 'v3',
  });
  result = await engine.open(BOOK);
  expect(result.kind).toBe('ok');
  if (result.kind === 'ok') {
    expect(result.record.bookPositionMs).toBe(120_000);
    expect((await local.get<ProgressRecord>(`progress/${BOOK}`))?.bookPositionMs).toBe(120_000);
  }
});

test('open: a remote from another device with no local record is applied silently', async () => {
  const remote = new MemoryAppDataStore();
  const local = new MemoryKeyValueStore();
  const engine = makeEngine(remote, local, android);
  remote.files.set(
    FILE,
    {
      text: JSON.stringify(
        record({ deviceId: 'device-c', deviceName: 'iPad', partOffsetMs: 500_000, bookPositionMs: 500_000 }),
      ),
      version: 'v1',
    },
  );

  const result = await engine.open(BOOK);
  expect(result.kind).toBe('ok');
  if (result.kind === 'ok') expect(result.record.bookPositionMs).toBe(500_000);
});

test('open: nothing anywhere is none; offline open falls back to local', async () => {
  const remote = new MemoryAppDataStore();
  const local = new MemoryKeyValueStore();
  const engine = makeEngine(remote, local, android);
  expect(await engine.open(BOOK)).toEqual({ kind: 'none' });

  await savePos(engine, 777);
  remote.failGet = new TypeError('Failed to fetch');
  const offline = await engine.open(BOOK);
  expect(offline.kind).toBe('ok');
  if (offline.kind === 'ok') expect(offline.record.bookPositionMs).toBe(777);
});

test('offline save then flush uploads once the remote is reachable; queue empties only after a successful put', async () => {
  const remote = new MemoryAppDataStore();
  const local = new MemoryKeyValueStore();
  const engine = makeEngine(remote, local, android);

  await savePos(engine, 4242);
  remote.failGet = new TypeError('Failed to fetch');
  await engine.flush();
  expect((await local.keys('syncq/')).length).toBe(1); // still queued

  remote.failGet = null;
  await engine.flush();
  expect(remote.files.has(FILE)).toBe(true);
  expect((await local.keys('syncq/')).length).toBe(0); // emptied after success
});

test('queued record JSON carries schemaVersion 1', async () => {
  const remote = new MemoryAppDataStore();
  const local = new MemoryKeyValueStore();
  const engine = makeEngine(remote, local, android);
  await savePos(engine, 10);
  const queued = await local.get<{ text: string }>(`syncq/${FILE}`);
  expect(queued).toBeTruthy();
  expect(JSON.parse(queued!.text).schemaVersion).toBe(1);
  await engine.flush();
  expect(JSON.parse(remote.files.get(FILE)!.text).schemaVersion).toBe(1);
});

test('flush keeps the queue on network, 5xx, 401 and rate-limit errors without throwing', async () => {
  for (const err of [
    new TypeError('Failed to fetch'),
    new DriveApiError(503, 'backend down'),
    new AuthExpiredError(),
    new RateLimitError(429),
  ]) {
    const remote = new MemoryAppDataStore();
    const local = new MemoryKeyValueStore();
    const engine = makeEngine(remote, local, android);
    await savePos(engine, 5);
    remote.failGet = err;
    await expect(engine.flush()).resolves.toBeUndefined();
    expect((await local.keys('syncq/')).length).toBe(1);
  }
});

test('flush drops a queued item on other 4xx errors and logs it', async () => {
  const remote = new MemoryAppDataStore();
  const local = new MemoryKeyValueStore();
  const engine = makeEngine(remote, local, android);
  await savePos(engine, 5);
  remote.failGet = new DriveApiError(400, 'bad request');
  const warnings: unknown[] = [];
  const spy = vi.spyOn(console, 'warn').mockImplementation((...args) => {
    warnings.push(args);
  });
  try {
    await expect(engine.flush()).resolves.toBeUndefined();
  } finally {
    spy.mockRestore();
  }
  expect((await local.keys('syncq/')).length).toBe(0);
  expect(warnings.length).toBeGreaterThan(0);
});

test('flush is a no-op while the browser reports offline', async () => {
  const remote = new MemoryAppDataStore();
  const local = new MemoryKeyValueStore();
  const engine = makeEngine(remote, local, android);
  await savePos(engine, 5);
  vi.stubGlobal('navigator', { onLine: false });
  try {
    await engine.flush();
  } finally {
    vi.unstubAllGlobals();
  }
  expect(remote.files.size).toBe(0);
  expect((await local.keys('syncq/')).length).toBe(1);
});

test('bookmarks merge on write and read, and survive an offline load', async () => {
  const remote = new MemoryAppDataStore();
  const local = new MemoryKeyValueStore();
  const engine = makeEngine(remote, local, android);
  const bmFile = `bookmarks/${BOOK}.json`;

  const live: Bookmark = { id: 'b1', bookPositionMs: 1000, createdAt: '2026-12-20T10:00:00.000Z' };
  await engine.saveBookmarks(BOOK, [live]);
  await engine.flush();
  expect(JSON.parse(remote.files.get(bmFile)!.text).schemaVersion).toBe(1);

  // A tombstone from "the other side" arrives on the remote; a read must
  // keep the tombstone even though the cache holds the live bookmark.
  remote.files.set(bmFile, {
    text: JSON.stringify({
      schemaVersion: 1,
      bookmarks: [{ ...live, deleted: true, note: 'gone' }],
    }),
    version: 'v9',
  });
  const merged = await engine.loadBookmarks(BOOK);
  expect(merged).toEqual([{ ...live, deleted: true, note: 'gone' }]);

  // Offline load returns the cached (already merged) list.
  remote.failGet = new TypeError('Failed to fetch');
  expect(await engine.loadBookmarks(BOOK)).toEqual(merged);
});

test('forget deletes local copies, queued writes, sync bases and remote files', async () => {
  const remote = new MemoryAppDataStore();
  const local = new MemoryKeyValueStore();
  const engine = makeEngine(remote, local, android);

  await savePos(engine, 100);
  await engine.saveBookmarks(BOOK, [
    { id: 'b1', bookPositionMs: 100, createdAt: '2026-12-20T10:00:00.000Z' },
  ]);
  await engine.flush();
  expect(remote.files.size).toBe(2);

  await engine.forget(BOOK);
  expect(remote.files.size).toBe(0);
  expect(await local.get(`progress/${BOOK}`)).toBeUndefined();
  expect(await local.get(`bookmarks/${BOOK}`)).toBeUndefined();
  expect(await local.keys('syncq/')).toEqual([]);
  expect((await local.keys('syncbase/')).filter((k) => k.includes(BOOK))).toEqual([]);
});

test('resolve while offline queues a resolve that lands on the next flush', async () => {
  const remote = new MemoryAppDataStore();
  const local = new MemoryKeyValueStore();
  const engine = makeEngine(remote, local, android);

  await savePos(engine, TWO_H40);
  await engine.flush();
  const ourRecord = JSON.parse(remote.files.get(FILE)!.text) as ProgressRecord;
  // Another device overwrote the file and kept our position as a conflict.
  remote.files.set(FILE, {
    text: JSON.stringify(
      record({
        deviceId: 'device-c',
        deviceName: 'iPad',
        updatedAt: '2023-11-15T10:00:00.000Z',
        partOffsetMs: THREE_H10,
        bookPositionMs: THREE_H10,
        pendingConflict: [
          {
            bookPositionMs: TWO_H40,
            partFileId: 'part-0',
            partOffsetMs: TWO_H40,
            deviceId: 'device-a',
            deviceName: 'Android',
            listenedAt: ourRecord.updatedAt,
          },
        ],
      }),
    ),
    version: 'v5',
  });

  const conflict = await engine.open(BOOK);
  expect(conflict.kind).toBe('conflict');

  // Offline resolve: queues a resolve write instead of failing.
  remote.failPut = new TypeError('Failed to fetch');
  await engine.resolve(BOOK, {
    bookPositionMs: TWO_H40,
    partFileId: 'part-0',
    partOffsetMs: TWO_H40,
  });
  remote.failPut = null;
  await engine.flush();
  const stored = JSON.parse(remote.files.get(FILE)!.text) as ProgressRecord;
  expect(stored.bookPositionMs).toBe(TWO_H40);
  expect(stored.pendingConflict).toBeUndefined();
});
test('concurrent flushes never overlap: one write, no self-conflict (plan 1.1 Task 4)', async () => {
  const remote = new MemoryAppDataStore();
  const local = new MemoryKeyValueStore();
  const engine = makeEngine(remote, local, android);
  // Another device wrote first; this device's queued write is based on it.
  remote.files.set(FILE, { text: JSON.stringify(record({ deviceId: windows.id, deviceName: windows.name })), version: 'v-win' });
  await local.set(`syncbase/${FILE}`, 'v-win');
  await savePos(engine, 60_000);
  const puts: string[] = [];
  const realPut = remote.put.bind(remote);
  remote.put = async (name, text) => {
    puts.push(text);
    await new Promise((r) => setTimeout(r, 5)); // a slow network write
    return realPut(name, text);
  };
  await Promise.all([engine.flush(), engine.flush()]);
  expect(puts).toHaveLength(1);
  const stored = JSON.parse(remote.files.get(FILE)!.text) as ProgressRecord;
  expect(stored.bookPositionMs).toBe(60_000);
  expect(stored.pendingConflict).toBeUndefined();
});

// ------------------------------------------------ plan 1.5 Task 1: listenedAt

const LOCAL = `progress/${BOOK}`;
const BASE = `syncbase/${FILE}`;
const QUEUE = `syncq/${FILE}`;
const YESTERDAY = '2026-12-19T20:00:00.000Z';
const MORNING = '2026-12-20T08:00:00.000Z';
const NOON = '2026-12-20T12:00:00.000Z';

/** An engine for Android with a clock the test sets. */
function setup(startAt = NOON) {
  const remote = new MemoryAppDataStore();
  const local = new MemoryKeyValueStore();
  const clock = { at: startAt };
  const engine = makeEngine(remote, local, android, () => new Date(clock.at));
  const changes: SyncChange[] = [];
  engine.onChange((c) => changes.push(c));
  return {
    remote,
    local,
    clock,
    engine,
    changes,
    putRemote: (r: ProgressRecord, version: string) => remote.files.set(FILE, { text: JSON.stringify(r), version }),
    remoteRecord: () => JSON.parse(remote.files.get(FILE)!.text) as ProgressRecord,
    localRecord: () => local.map.get(LOCAL) as ProgressRecord,
    queued: () => local.map.get(QUEUE) as { text: string; baseVersion: string | null; mode?: string } | undefined,
  };
}

const at = (deviceId: string, bookPositionMs: number, updatedAt: string, more: Partial<ProgressRecord> = {}) =>
  record({ deviceId, deviceName: deviceId, bookPositionMs, partOffsetMs: bookPositionMs, updatedAt, ...more });

const chosenAt = (bookPositionMs: number) => ({ bookPositionMs, partFileId: 'part-0', partOffsetMs: bookPositionMs });

test('the engine exposes its device id', () => {
  expect(setup().engine.deviceId).toBe(android.id);
});

test('save at a new position stamps listenedAt with now', async () => {
  const s = setup(MORNING);
  await savePos(s.engine, 1000);
  expect(s.localRecord().listenedAt).toBe(MORNING);
  s.clock.at = NOON;
  await savePos(s.engine, 2000);
  expect(s.localRecord().listenedAt).toBe(NOON);
  expect(JSON.parse(s.queued()!.text).listenedAt).toBe(NOON);
});

test('save at an unchanged position keeps listenedAt (speed change, page hide)', async () => {
  const s = setup(MORNING);
  await savePos(s.engine, 1000);
  s.clock.at = NOON;
  await s.engine.save({ bookId: BOOK, ...chosenAt(1000), speed: 1.5, finished: false });
  expect(s.localRecord()).toMatchObject({ speed: 1.5, updatedAt: NOON, listenedAt: MORNING });

  // An older record has no listenedAt: its updatedAt is when it was listened to.
  await s.local.set(LOCAL, at(android.id, 1000, YESTERDAY));
  await savePos(s.engine, 1000);
  expect(s.localRecord()).toMatchObject({ updatedAt: NOON, listenedAt: YESTERDAY });
});

test('setFinished keeps listenedAt, or writes the old updatedAt there', async () => {
  for (const [listenedAt, expected] of [[YESTERDAY, YESTERDAY], [undefined, MORNING]] as const) {
    const s = setup();
    s.putRemote(at(windows.id, 5000, MORNING, listenedAt ? { listenedAt } : {}), 'v1');
    await s.engine.setFinished(BOOK, true);
    expect(s.localRecord()).toMatchObject({ finished: true, updatedAt: NOON, listenedAt: expected });
    await s.engine.flush();
    // R16: another device's place, never weighed here, stays as old as it is.
    expect(s.remoteRecord()).toMatchObject({ finished: true, updatedAt: MORNING, listenedAt: expected });
  }
});

test('setFinished on a still queued position keeps when that was listened to', async () => {
  const s = setup();
  const old = at(android.id, 5000, MORNING);
  await s.local.set(LOCAL, old);
  await s.local.set(QUEUE, { text: JSON.stringify(old), baseVersion: null });
  await s.engine.setFinished(BOOK, true);
  expect(s.localRecord()).toMatchObject({ finished: true, listenedAt: MORNING });
  expect(JSON.parse(s.queued()!.text)).toMatchObject({ finished: true, listenedAt: MORNING });
});

test('a flushed finished-only change keeps when the remote position was listened to', async () => {
  for (const [listenedAt, expected] of [[YESTERDAY, YESTERDAY], [undefined, MORNING]] as const) {
    const s = setup();
    s.remote.failGet = new TypeError('Failed to fetch');
    await s.local.set(LOCAL, at(android.id, 1000, YESTERDAY));
    await s.engine.setFinished(BOOK, true);
    s.remote.failGet = null;
    s.putRemote(at(windows.id, 900_000, MORNING, listenedAt ? { listenedAt } : {}), 'v2');
    await s.engine.flush();
    expect(s.remoteRecord()).toMatchObject({ bookPositionMs: 900_000, finished: true, updatedAt: MORNING, listenedAt: expected });
    // R16: the place here has yet to be weighed against that one, so it stays.
    expect(s.localRecord()).toMatchObject({ bookPositionMs: 1000, finished: true, listenedAt: YESTERDAY });
  }
});

test('conflict entries carry when the listening happened, not when it was written', async () => {
  const s = setup();
  // Listened yesterday, speed changed at noon; the other device listened this morning.
  await s.local.set(LOCAL, at(android.id, TWO_H40, YESTERDAY));
  await savePos(s.engine, TWO_H40);
  s.putRemote(at(windows.id, THREE_H10, NOON, { listenedAt: MORNING }), 'v2');
  await s.engine.flush();
  expect(s.remoteRecord().pendingConflict).toMatchObject([{ deviceId: android.id, listenedAt: YESTERDAY }]);

  const opened = await s.engine.open(BOOK);
  if (opened.kind !== 'conflict') throw new Error(opened.kind);
  expect(opened.entries.map((e) => [e.deviceId, e.listenedAt])).toEqual([
    [windows.id, MORNING],
    [android.id, YESTERDAY],
  ]);
});

test('the unsynced local entry open() adds is dated and judged by listenedAt', async () => {
  const s = setup();
  const pendingConflict = [{ ...chosenAt(9_000_000), deviceId: 'device-c', deviceName: 'iPad', listenedAt: MORNING }];
  s.putRemote(at(windows.id, THREE_H10, MORNING, { pendingConflict }), 'v2');
  await s.local.set(LOCAL, at(android.id, 1000, NOON, { listenedAt: YESTERDAY }));
  let opened = await s.engine.open(BOOK);
  if (opened.kind !== 'conflict') throw new Error(opened.kind);
  expect(opened.entries.at(-1)).toMatchObject({ deviceId: android.id, listenedAt: YESTERDAY, offline: true });

  // This device already contributed newer listening: a later write adds nothing.
  s.putRemote(
    at(windows.id, THREE_H10, MORNING, { pendingConflict: [{ ...pendingConflict[0]!, deviceId: android.id }] }),
    'v3',
  );
  opened = await s.engine.open(BOOK);
  if (opened.kind !== 'conflict') throw new Error(opened.kind);
  expect(opened.entries).toHaveLength(2);
});

test('a same-place merge keeps the later listenedAt, whichever record wins (R3)', async () => {
  for (const [ours, theirs, winner] of [
    // Theirs was written later, ours was listened to later.
    [{ updatedAt: MORNING, listenedAt: MORNING }, { updatedAt: NOON, listenedAt: YESTERDAY }, windows.id],
    // Ours was written later, theirs was listened to later.
    [{ updatedAt: NOON, listenedAt: YESTERDAY }, { updatedAt: MORNING, listenedAt: MORNING }, android.id],
    // An unreadable date never wins.
    [{ updatedAt: MORNING, listenedAt: MORNING }, { updatedAt: 'not a date', listenedAt: 'not a date' }, android.id],
  ] as const) {
    const s = setup();
    s.putRemote(at(windows.id, 30_000, theirs.updatedAt, theirs), 'v2');
    await s.local.set(QUEUE, { text: JSON.stringify(at(android.id, 0, ours.updatedAt, ours)), baseVersion: 'v1' });
    await s.engine.flush();
    expect(s.remoteRecord()).toMatchObject({ deviceId: winner, listenedAt: MORNING });
    expect(s.remoteRecord().pendingConflict).toBeUndefined();
    expect(s.localRecord()).toEqual(s.remoteRecord());
  }
});

test('resolve stores opts.listenedAt; without it, now', async () => {
  const s = setup();
  s.putRemote(at(windows.id, 5000, MORNING), 'v1');
  await s.local.set(BASE, 'v1');
  await s.engine.resolve(BOOK, chosenAt(5000), { listenedAt: YESTERDAY });
  expect(s.remoteRecord()).toMatchObject({ updatedAt: NOON, listenedAt: YESTERDAY, deviceId: android.id });
  expect(s.localRecord()).toEqual(s.remoteRecord());

  await s.engine.resolve(BOOK, chosenAt(6000));
  expect(s.remoteRecord()).toMatchObject({ updatedAt: NOON, listenedAt: NOON });
});

test('adopt stores the record unchanged, drops a queued position and tells the app', async () => {
  const s = setup();
  await savePos(s.engine, 1000);
  const theirs = at(windows.id, THREE_H10, MORNING, { listenedAt: YESTERDAY, speed: 1.4 });
  s.putRemote(theirs, 'v2');
  expect((await s.engine.open(BOOK)).kind).toBe('other-device');
  s.changes.length = 0;

  await s.engine.adopt(theirs);
  expect(s.localRecord()).toEqual(theirs);
  expect(s.queued()).toBeUndefined();
  expect(s.changes).toEqual([{ kind: 'progress', record: theirs }]);
  expect(s.remote.files.get(FILE)!.version).toBe('v2'); // nothing written to Drive
});

test('after adopt, a later local save uploads plainly', async () => {
  const s = setup();
  await savePos(s.engine, 1000);
  const theirs = at(windows.id, THREE_H10, MORNING);
  s.putRemote(theirs, 'v2');
  await s.engine.open(BOOK);
  await s.engine.adopt(theirs);
  expect(s.local.map.get(BASE)).toBe('v2');

  const conflicts: string[] = [];
  s.engine.onConflict((id) => conflicts.push(id));
  await savePos(s.engine, THREE_H10 + 600_000);
  await s.engine.flush();
  expect(s.remoteRecord()).toMatchObject({ deviceId: android.id, bookPositionMs: THREE_H10 + 600_000 });
  expect(s.remoteRecord().pendingConflict).toBeUndefined();
  expect(conflicts).toEqual([]);
});

test('adopt keeps a queued finished change, which lands on the adopted position', async () => {
  // Marked offline before `open` saw v2, or (the riskier order) after it.
  for (const order of ['before open', 'after open'] as const) {
    const s = setup();
    await s.local.set(LOCAL, at(android.id, 1000, YESTERDAY));
    await s.local.set(BASE, 'v1');
    const theirs = at(windows.id, THREE_H10, MORNING);
    s.putRemote(theirs, 'v2');
    const markOffline = async () => {
      s.remote.failGet = new TypeError('Failed to fetch');
      await s.engine.setFinished(BOOK, true);
      s.remote.failGet = null;
    };
    if (order === 'before open') await markOffline();
    expect((await s.engine.open(BOOK)).kind).toBe('other-device');
    if (order === 'after open') await markOffline();

    await s.engine.adopt(theirs);
    expect(s.localRecord()).toEqual(theirs);
    expect(s.queued()).toMatchObject({ mode: 'finished', finished: true });
    await s.engine.flush();
    expect(s.remoteRecord(), order).toMatchObject({ bookPositionMs: THREE_H10, finished: true, listenedAt: MORNING });
    expect(s.remoteRecord().pendingConflict).toBeUndefined();
  }
});

test('adopt waits for a running flush', async () => {
  const s = setup();
  s.putRemote(at(windows.id, 0, YESTERDAY), 'v1');
  await s.local.set(BASE, 'v1');
  await savePos(s.engine, 1000);
  const realPut = s.remote.put.bind(s.remote);
  s.remote.put = async (name, text) => {
    await new Promise((r) => setTimeout(r, 5));
    return realPut(name, text);
  };
  const theirs = at(windows.id, THREE_H10, MORNING);
  const flushed = s.engine.flush();
  await s.engine.adopt(theirs);
  // The flush had finished: its write is in Drive, its queue item gone.
  expect(s.remoteRecord().bookPositionMs).toBe(1000);
  await flushed;
  expect(s.localRecord()).toEqual(theirs);
});

// Ruling R1: an automatic answer never covers a Drive version nobody compared.
for (const [name, answer] of [
  ['resolve with listenedAt', (e: SyncEngine) => e.resolve(BOOK, chosenAt(THREE_H10), { listenedAt: MORNING })],
  ['adopt', (e: SyncEngine) => e.adopt(at(windows.id, THREE_H10, MORNING))],
] as const) {
  test(`${name}: Drive moved since open() → RemoteMovedError and nothing changes`, async () => {
    for (const moved of ['newer', 'deleted'] as const) {
      const s = setup();
      await savePos(s.engine, 1000);
      s.putRemote(at(windows.id, THREE_H10, MORNING), 'v2');
      await s.engine.open(BOOK);
      if (moved === 'newer') s.putRemote(at('device-c', 7_000_000, NOON), 'v3');
      else s.remote.files.delete(FILE);
      s.changes.length = 0;
      const localBefore = structuredClone(s.local.map);
      const remoteBefore = structuredClone(s.remote.files);

      await expect(answer(s.engine)).rejects.toBeInstanceOf(RemoteMovedError);
      expect(s.local.map).toEqual(localBefore); // record, queue and base
      expect(s.queued()).toBeDefined();
      expect(s.remote.files).toEqual(remoteBefore);
      expect(s.changes).toEqual([]);

      // The chain is not stuck, and asking again then answering works.
      const again = await s.engine.open(BOOK);
      expect(again.kind).toBe(moved === 'newer' ? 'other-device' : 'ok');
      expect((await answer(s.engine)).bookPositionMs).toBe(THREE_H10);
      expect(s.localRecord().bookPositionMs).toBe(THREE_H10);
    }
  });
}

test('resolve without opts still answers over a newer Drive version', async () => {
  const s = setup();
  s.putRemote(at(windows.id, THREE_H10, MORNING), 'v2');
  await s.engine.open(BOOK);
  s.putRemote(at('device-c', 7_000_000, NOON), 'v3');
  await s.engine.resolve(BOOK, chosenAt(1000));
  expect(s.remoteRecord()).toMatchObject({ bookPositionMs: 1000, deviceId: android.id });
});

test('resolve with listenedAt while Drive is unreachable queues, then flushes', async () => {
  const s = setup();
  s.putRemote(at(windows.id, THREE_H10, MORNING), 'v2');
  await s.engine.open(BOOK);
  s.remote.failGet = s.remote.failPut = new TypeError('Failed to fetch');
  await s.engine.resolve(BOOK, chosenAt(1000), { listenedAt: MORNING });
  expect(s.localRecord()).toMatchObject({ bookPositionMs: 1000, listenedAt: MORNING });
  expect(s.queued()).toMatchObject({ mode: 'resolve', baseVersion: 'v2' });
  s.remote.failGet = s.remote.failPut = null;
  await s.engine.flush();
  expect(s.remoteRecord()).toMatchObject({ bookPositionMs: 1000, listenedAt: MORNING });
});

test('resolve with listenedAt never writes blind when only the read failed', async () => {
  const s = setup();
  s.putRemote(at(windows.id, THREE_H10, MORNING), 'v2');
  await s.engine.open(BOOK);
  s.putRemote(at('device-c', 7_000_000, NOON), 'v3'); // nobody here has seen this
  s.remote.failGet = new DriveApiError(503, 'backend down');
  await s.engine.resolve(BOOK, chosenAt(1000), { listenedAt: MORNING });
  expect(s.remote.files.get(FILE)!.version).toBe('v3');
  s.remote.failGet = null;
  await s.engine.flush();
  expect(s.remoteRecord()).toMatchObject({ bookPositionMs: 7_000_000, deviceId: 'device-c' });
  expect(s.remoteRecord().pendingConflict).toMatchObject([{ bookPositionMs: 1000, listenedAt: MORNING }]);
});

test('adopt while Drive is unreachable still records locally', async () => {
  const s = setup();
  const theirs = at(windows.id, THREE_H10, MORNING);
  s.putRemote(theirs, 'v2');
  await s.engine.open(BOOK);
  s.remote.failGet = new TypeError('Failed to fetch');
  await s.engine.adopt(theirs);
  expect(s.localRecord()).toEqual(theirs);
  expect(s.local.map.get(BASE)).toBe('v2');
});

// Ruling R1, tightened: the version `open()` compared counts, not the sync base.
for (const [name, answer] of [
  ['resolve with listenedAt', (e: SyncEngine) => e.resolve(BOOK, chosenAt(THREE_H10), { listenedAt: MORNING })],
  ['adopt', (e: SyncEngine) => e.adopt(at(windows.id, THREE_H10, MORNING))],
] as const) {
  /** open() compares v2; then device-c writes v3, which nobody here has weighed. */
  const openThenMove = async () => {
    const s = setup();
    await savePos(s.engine, 1000);
    s.putRemote(at(windows.id, THREE_H10, MORNING), 'v2');
    expect((await s.engine.open(BOOK)).kind).toBe('other-device');
    s.putRemote(at('device-c', 7_000_000, NOON), 'v3');
    return s;
  };

  test(`${name}: a flush between open and answer that took in a newer version → RemoteMovedError`, async () => {
    const s = await openThenMove();
    await s.engine.flush();
    expect(s.local.map.get(BASE)).toBe(s.remote.files.get(FILE)!.version); // the base moved along
    const localBefore = structuredClone(s.local.map);
    const remoteBefore = structuredClone(s.remote.files);
    await expect(answer(s.engine)).rejects.toBeInstanceOf(RemoteMovedError);
    expect(s.local.map).toEqual(localBefore);
    expect(s.remote.files).toEqual(remoteBefore);
    expect(s.remoteRecord().bookPositionMs).toBe(7_000_000);
  });

  test(`${name}: a setFinished between open and answer that saw a newer version → RemoteMovedError`, async () => {
    const s = await openThenMove();
    await s.local.del(QUEUE); // else the flag rides on the queued position
    const base = s.local.map.get(BASE);
    await s.engine.setFinished(BOOK, true);
    expect(s.local.map.get(BASE)).toBe(base); // R16: v3 is not weighed yet
    const localBefore = structuredClone(s.local.map);
    await expect(answer(s.engine)).rejects.toBeInstanceOf(RemoteMovedError);
    expect(s.local.map).toEqual(localBefore);
    expect(s.remote.files.get(FILE)!.version).toBe('v3');
  });

  test(`${name}: base moved, then Drive unreachable → later writes still notice the unseen version`, async () => {
    const s = await openThenMove();
    await s.local.del(QUEUE);
    await s.engine.setFinished(BOOK, true);
    s.remote.failGet = new TypeError('Failed to fetch');
    await answer(s.engine);
    await savePos(s.engine, THREE_H10 + 600_000);
    s.remote.failGet = null;
    await s.engine.flush();
    expect(s.remoteRecord()).toMatchObject({ deviceId: 'device-c', bookPositionMs: 7_000_000 });
    expect(s.remoteRecord().pendingConflict).toMatchObject([{ bookPositionMs: THREE_H10 + 600_000 }]);
  });

  test(`${name}: opened offline, compares with the sync base of that moment`, async () => {
    const s = setup();
    await savePos(s.engine, 1000);
    await s.local.set(BASE, 'v1');
    s.remote.failGet = new TypeError('Failed to fetch');
    await s.engine.open(BOOK);
    s.remote.failGet = null;
    s.putRemote(at('device-c', 7_000_000, NOON), 'v3');
    await s.engine.flush();
    await expect(answer(s.engine)).rejects.toBeInstanceOf(RemoteMovedError);
  });

  test(`${name}: answering twice works, and forget clears what was compared`, async () => {
    const s = setup();
    await savePos(s.engine, 1000);
    s.putRemote(at(windows.id, THREE_H10, MORNING), 'v2');
    await s.engine.open(BOOK);
    await answer(s.engine);
    await answer(s.engine);
    await s.engine.forget(BOOK);
    // Never opened since: the sync base (none) decides, and Drive is empty.
    expect((await answer(s.engine)).bookPositionMs).toBe(THREE_H10);
  });
}

test('a first record at position 0 is not listening', async () => {
  const saved = setup();
  await savePos(saved.engine, 0);
  expect(saved.localRecord()).toMatchObject({ updatedAt: NOON, listenedAt: NEVER_LISTENED });
  // Changing the speed there changes nothing; moving on is listening.
  await savePos(saved.engine, 0);
  expect(saved.localRecord().listenedAt).toBe(NEVER_LISTENED);
  await savePos(saved.engine, 5000);
  expect(saved.localRecord().listenedAt).toBe(NOON);
  // Going back to 0 is a normal change.
  saved.clock.at = '2026-12-20T13:00:00.000Z';
  await savePos(saved.engine, 0);
  expect(saved.localRecord().listenedAt).toBe('2026-12-20T13:00:00.000Z');

  const marked = setup();
  await marked.engine.setFinished(BOOK, true, 'part-0');
  expect(marked.localRecord()).toMatchObject({ finished: true, updatedAt: NOON, listenedAt: NEVER_LISTENED });
  expect(JSON.parse(marked.queued()!.text).listenedAt).toBe(NEVER_LISTENED);
});

// ------------------------------- plan 1.5 Task 1 review: speed, finished, own entry

/** Android listened offline to the end at 1.5x; Drive still holds Windows' older record. */
async function finishedOffline() {
  const s = setup();
  const nine = '2026-12-20T09:00:00.000Z';
  s.putRemote(at(windows.id, 5_000_000, nine, { listenedAt: nine }), 'v1');
  await s.engine.save({ bookId: BOOK, ...chosenAt(THREE_H10), speed: 1.5, finished: true });
  expect((await s.engine.open(BOOK)).kind).toBe('other-device');
  return s;
}
const own = (bookPositionMs: number) => ({ ...chosenAt(bookPositionMs), deviceId: android.id });

test('an automatic answer with our own position keeps our speed and finished flag', async () => {
  const s = await finishedOffline();
  await s.engine.resolve(BOOK, own(THREE_H10), { listenedAt: NOON });
  expect(s.remoteRecord()).toMatchObject({ bookPositionMs: THREE_H10, speed: 1.5, finished: true, listenedAt: NOON });
  expect(s.localRecord()).toEqual(s.remoteRecord());
  expect(s.queued()).toBeUndefined();
});

test("an automatic answer with another device's position takes Drive's speed and finished flag", async () => {
  const s = await finishedOffline();
  await s.engine.resolve(BOOK, { ...chosenAt(5_000_000), deviceId: windows.id }, { listenedAt: MORNING });
  expect(s.remoteRecord()).toMatchObject({ bookPositionMs: 5_000_000, speed: 1, finished: false });
});

test("the user's own choice still takes Drive's speed and finished flag", async () => {
  const s = await finishedOffline();
  await s.engine.resolve(BOOK, own(THREE_H10));
  expect(s.remoteRecord()).toMatchObject({ bookPositionMs: THREE_H10, speed: 1, finished: false });
});

test("our own answer keeps a finished flag set in Drive, but not another device's speed copy", async () => {
  const s = setup();
  s.putRemote(at(windows.id, 5_000_000, MORNING, { finished: true, speed: 1.2 }), 'v1');
  // The local copy was written by a third device: its speed is not this device's.
  await s.local.set(LOCAL, at('device-c', 1000, YESTERDAY, { speed: 2 }));
  await s.engine.open(BOOK);
  await s.engine.resolve(BOOK, own(1000), { listenedAt: NOON });
  expect(s.remoteRecord()).toMatchObject({ bookPositionMs: 1000, speed: 1.2, finished: true });
});

test("an automatic answer takes the player's live speed and finished flag", async () => {
  const s = await finishedOffline();
  await s.engine.resolve(BOOK, own(THREE_H10), { listenedAt: NOON, speed: 2, finished: false });
  // Neither the player nor Drive says finished.
  expect(s.remoteRecord()).toMatchObject({ speed: 2, finished: false });

  // opts.finished alone marks it as this side's answer.
  await s.engine.resolve(BOOK, chosenAt(THREE_H10), { listenedAt: NOON, finished: true });
  expect(s.remoteRecord()).toMatchObject({ speed: 2, finished: true });
  await s.engine.resolve(BOOK, chosenAt(THREE_H10), { listenedAt: NOON, finished: false });
  expect(s.remoteRecord().finished).toBe(true); // Drive has it
});

test('a queued finished change survives any automatic answer, true or false', async () => {
  for (const flag of [true, false]) {
    for (const deviceId of [android.id, windows.id]) {
      const s = setup();
      await s.local.set(LOCAL, at(android.id, 1000, YESTERDAY, { finished: !flag }));
      s.remote.failGet = new TypeError('Failed to fetch');
      await s.engine.setFinished(BOOK, flag);
      s.remote.failGet = null;
      const pendingConflict = [{ ...chosenAt(1000), deviceId: android.id, deviceName: 'Android', listenedAt: YESTERDAY }];
      s.putRemote(at(windows.id, THREE_H10, MORNING, { finished: !flag, pendingConflict }), 'v2');
      expect((await s.engine.open(BOOK)).kind).toBe('conflict');
      // The live player value does not beat the explicit mark either.
      await s.engine.resolve(BOOK, { ...chosenAt(THREE_H10), deviceId }, { listenedAt: MORNING, finished: !flag });
      expect(s.remoteRecord().finished, `${flag} ${deviceId}`).toBe(flag);
      expect(s.remoteRecord().pendingConflict).toBeUndefined();
      expect(s.localRecord().finished).toBe(flag);
      expect(s.queued()).toBeUndefined();
    }
  }
});

test("open: later listening near this device's own conflict entry is reported as ownLatest", async () => {
  const time = (clock: string) => `2026-12-20T${clock}.000Z`;
  for (const online of [true, false]) {
    const s = setup(time('09:00:00'));
    await savePos(s.engine, 1_000_000);
    s.putRemote(at(windows.id, 5_000_000, time('09:00:05')), 'v2');
    await s.engine.flush(); // Drive and the local copy now hold the conflict
    if (!online) s.remote.failGet = new TypeError('Failed to fetch');
    const before = await s.engine.open(BOOK);
    if (before.kind !== 'conflict') throw new Error(before.kind);
    expect(before).not.toHaveProperty('ownLatest'); // nothing unsynced yet

    s.clock.at = time('09:01:00');
    await savePos(s.engine, 1_020_000); // 20 s on: stays local while the conflict is open
    const opened = await s.engine.open(BOOK);
    if (opened.kind !== 'conflict') throw new Error(opened.kind);
    expect(opened.entries.map((e) => [e.deviceId, e.bookPositionMs, e.listenedAt]), `online ${online}`).toEqual([
      [windows.id, 5_000_000, time('09:00:05')],
      [android.id, 1_000_000, time('09:00:00')],
    ]);
    expect(opened.ownLatest).toMatchObject({ deviceId: android.id, bookPositionMs: 1_020_000, listenedAt: time('09:01:00') });
    expect(pickLatest(opened, android.id).latest.bookPositionMs).toBe(1_020_000);

    // More than 30 s on, it is an entry of its own instead.
    await savePos(s.engine, 1_030_001);
    const far = await s.engine.open(BOOK);
    if (far.kind !== 'conflict') throw new Error(far.kind);
    expect(far.entries.map((e) => e.bookPositionMs)).toContain(1_030_001);
    expect(far).not.toHaveProperty('ownLatest');
  }
});

test("open: local listening near only another device's entry is not shown twice, but is weighed (N1)", async () => {
  const s = setup();
  const pendingConflict = [{ ...chosenAt(1_000_000), deviceId: android.id, deviceName: 'Android', listenedAt: YESTERDAY }];
  s.putRemote(at(windows.id, 5_000_000, MORNING, { pendingConflict }), 'v2');
  await s.local.set(LOCAL, at(android.id, 5_020_000, NOON));
  const opened = await s.engine.open(BOOK);
  if (opened.kind !== 'conflict') throw new Error(opened.kind);
  expect(opened.entries.map((e) => e.bookPositionMs)).toEqual([5_000_000, 1_000_000]);
  expect(opened.ownLatest).toMatchObject({ deviceId: android.id, bookPositionMs: 5_020_000, listenedAt: NOON });
  expect(pickLatest(opened, android.id).latest).toMatchObject({ deviceId: android.id, bookPositionMs: 5_020_000 });
});

// ---- plan 1.5 Task 2: an automatic answer while saves go on.

/** A at 9 000 s in conflict with Windows' newer position; A opened it and now plays on. */
async function answeringWhilePlaying() {
  const remote = new MemoryAppDataStore();
  const local = new MemoryKeyValueStore();
  let t = 1_700_000_000_000;
  const engine = makeEngine(remote, local, android, () => new Date((t += 1000)));
  await savePos(engine, 1_000_000);
  await engine.flush();
  const theirs = record({ deviceId: windows.id, deviceName: windows.name, bookPositionMs: 9_000_000, partOffsetMs: 9_000_000, updatedAt: '2023-11-14T22:30:00.000Z' });
  await remote.put(FILE, JSON.stringify(theirs));
  await savePos(engine, 2_000_000);
  await engine.flush();
  expect((await engine.open(BOOK)).kind).toBe('conflict');
  const chosen = { bookPositionMs: 2_500_000, partFileId: 'part-0', partOffsetMs: 2_500_000, deviceId: android.id };
  return { remote, local, engine, chosen, listenedAt: new Date((t += 1000)).toISOString() };
}

test('an automatic answer never puts an older place over listening saved here meanwhile', async () => {
  const { remote, local, engine, chosen, listenedAt } = await answeringWhilePlaying();
  const realGet = remote.get.bind(remote);
  remote.get = async (name) => {
    const file = await realGet(name);
    await savePos(engine, 3_000_000); // Drive is slow; the listener goes on
    remote.get = realGet;
    return file;
  };
  const recorded = await engine.resolve(BOOK, chosen, { listenedAt });
  expect(recorded.bookPositionMs).toBe(3_000_000);
  expect(local.map.get(`progress/${BOOK}`)).toEqual(recorded);
  expect(JSON.parse(remote.files.get(FILE)!.text)).toEqual(recorded);
});

test('an automatic answer whose write fails keeps a newer save queued', async () => {
  const { remote, engine, chosen, listenedAt } = await answeringWhilePlaying();
  const realPut = remote.put.bind(remote);
  remote.put = async () => {
    await savePos(engine, 3_000_000);
    remote.put = realPut;
    throw new TypeError('Failed to fetch');
  };
  await engine.resolve(BOOK, chosen, { listenedAt });
  await engine.flush();
  const rec = JSON.parse(remote.files.get(FILE)!.text) as ProgressRecord;
  expect(rec.bookPositionMs).toBe(3_000_000);
  expect(rec.pendingConflict).toBeUndefined();
});

test('a save that began before an answer cannot bring the conflict back', async () => {
  const { local, engine, chosen, listenedAt } = await answeringWhilePlaying();
  const realSet = local.set.bind(local);
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  local.set = async (key, v) => {
    local.set = realSet;
    await gate; // the save has read the conflicted copy and is about to write
    await realSet(key, v);
  };
  const saving = savePos(engine, 3_000_000);
  await new Promise((r) => setTimeout(r, 0));
  const answering = engine.resolve(BOOK, chosen, { listenedAt });
  await new Promise((r) => setTimeout(r, 0));
  release();
  await Promise.all([saving, answering]);
  const rec = local.map.get(`progress/${BOOK}`) as ProgressRecord;
  expect(rec.bookPositionMs).toBe(3_000_000);
  expect(rec.pendingConflict).toBeUndefined();
});

test('a save made while a flush is writing is uploaded by the next flush', async () => {
  const remote = new MemoryAppDataStore();
  const engine = makeEngine(remote, new MemoryKeyValueStore(), android);
  await savePos(engine, 1_000);
  const realPut = remote.put.bind(remote);
  remote.put = async (name, text) => {
    remote.put = realPut;
    await savePos(engine, 2_000);
    return realPut(name, text);
  };
  await engine.flush();
  await engine.flush();
  expect((JSON.parse(remote.files.get(FILE)!.text) as ProgressRecord).bookPositionMs).toBe(2_000);
});

test('save and adopt return the record they leave behind', async () => {
  const { local, engine } = await answeringWhilePlaying();
  expect(await engine.save({ bookId: BOOK, partFileId: 'part-0', partOffsetMs: 5, bookPositionMs: 5, speed: 1, finished: false })).toEqual(
    local.map.get(`progress/${BOOK}`),
  );
  const theirs = record({ deviceId: windows.id, deviceName: windows.name, bookPositionMs: 7 });
  expect(await engine.adopt(theirs)).toEqual(theirs);
  // A finished change still queued goes along with the adopted position.
  await engine.setFinished(BOOK, true);
  await engine.open(BOOK);
  expect(await engine.adopt(theirs)).toMatchObject({ bookPositionMs: 7, finished: true });
});

// ---- plan 1.5 Task 2, review: an unanswered question stays a question (R12).

/** A's place, older listening but written later than B's queued 2 000 000. */
async function unanswered() {
  const s = await answeringWhilePlayingBase();
  s.remote.files.set(FILE, {
    text: JSON.stringify(
      record({ deviceId: windows.id, deviceName: windows.name, bookPositionMs: 9_000_000, partOffsetMs: 9_000_000, listenedAt: '2023-11-14T22:13:25.000Z', updatedAt: '2023-11-15T10:00:00.000Z' }),
    ),
    version: 'theirs',
  });
  return s;
}

async function answeringWhilePlayingBase() {
  const remote = new MemoryAppDataStore();
  const local = new MemoryKeyValueStore();
  let t = 1_700_000_000_000;
  const now = () => new Date((t += 10_000));
  const engine = makeEngine(remote, local, android, now);
  await savePos(engine, 1_000_000);
  await engine.flush();
  await savePos(engine, 2_000_000);
  return { remote, local, engine, relaunch: () => makeEngine(remote, local, android, now) };
}

test('open asks again, also after a relaunch, until the question is answered', async () => {
  const { local, engine, relaunch } = await unanswered();
  const first = await engine.open(BOOK);
  expect(first.kind).toBe('other-device');
  expect(await engine.open(BOOK)).toEqual(first);
  const again = relaunch();
  expect(await again.open(BOOK)).toEqual(first);
  expect(local.map.get(`progress/${BOOK}`)).toMatchObject({ bookPositionMs: 2_000_000 });
  // "Stay here": the user has answered, and is not asked again.
  if (first.kind !== 'other-device' || !first.local) throw new Error('expected a local place');
  const changes: SyncChange[] = [];
  again.onChange((c) => changes.push(c));
  await again.answered(BOOK, first.local);
  expect(changes).toMatchObject([{ kind: 'progress', record: { bookPositionMs: 2_000_000 } }]);
  // Drive's record says it was written later than this device's clock; the answer still counts.
  const after = await relaunch().open(BOOK);
  expect(after.kind).toBe('ok');
  expect(after).toMatchObject({ record: { bookPositionMs: 2_000_000, deviceId: android.id } });
  expect(local.map.get(`progress/${BOOK}`)).toMatchObject({ bookPositionMs: 2_000_000 });
});

test('a save made while open weighs the local copy is not overwritten', async () => {
  const { remote, local, engine } = await answeringWhilePlayingBase();
  remote.files.set(FILE, {
    text: JSON.stringify(record({ deviceId: windows.id, deviceName: windows.name, bookPositionMs: 2_010_000, updatedAt: '2023-11-15T10:00:00.000Z' })),
    version: 'theirs',
  });
  const realGet = local.get.bind(local);
  let saving: Promise<unknown> | undefined;
  local.get = async <T,>(key: string) => {
    const value = await realGet<T>(key);
    if (key === `progress/${BOOK}` && !saving) {
      saving = savePos(engine, 3_000_000);
      await new Promise((r) => setTimeout(r, 0));
    }
    return value;
  };
  await engine.open(BOOK);
  await saving;
  expect(local.map.get(`progress/${BOOK}`)).toMatchObject({ bookPositionMs: 3_000_000 });
});

test('a save after an answered prompt uploads plainly; after an unanswered one it is compared', async () => {
  for (const answered of [true, false]) {
    const { remote, engine } = await unanswered();
    await engine.open(BOOK);
    if (answered) await engine.answered(BOOK);
    await savePos(engine, 3_000_000);
    await engine.flush();
    const rec = JSON.parse(remote.files.get(FILE)!.text) as ProgressRecord;
    const places = [rec.bookPositionMs, ...(rec.pendingConflict ?? []).map((e) => e.bookPositionMs)];
    expect(places).toEqual(answered ? [3_000_000] : [9_000_000, 3_000_000]);
  }
});

test('closed while an answer is being written: the next flush finishes it', async () => {
  const { remote, engine, relaunch } = await unanswered();
  await engine.open(BOOK);
  remote.put = () => new Promise(() => {}); // the app is closed here
  void engine.resolve(BOOK, { bookPositionMs: 2_000_000, partFileId: 'part-0', partOffsetMs: 2_000_000, deviceId: android.id }, { listenedAt: '2023-11-14T22:13:40.000Z' });
  await new Promise((r) => setTimeout(r, 0));
  delete (remote as { put?: unknown }).put;
  await relaunch().flush();
  expect(JSON.parse(remote.files.get(FILE)!.text)).toMatchObject({ bookPositionMs: 2_000_000, deviceId: android.id });
});

for (const [name, theirPos] of [
  ['a conflict', 9_000_000],
  ['a same-place merge', 2_010_000],
] as const) {
  test(`a save made while a flush uploads ${name} is not lost`, async () => {
    const { remote, local, engine } = await unanswered();
    const file = remote.files.get(FILE)!;
    remote.files.set(FILE, { ...file, text: JSON.stringify({ ...JSON.parse(file.text), partOffsetMs: theirPos, bookPositionMs: theirPos, finished: true }) });
    const realPut = remote.put.bind(remote);
    remote.put = async (n, text) => {
      remote.put = realPut;
      await savePos(engine, 3_000_000);
      return realPut(n, text);
    };
    await engine.flush();
    expect(local.map.get(`progress/${BOOK}`)).toMatchObject({ bookPositionMs: 3_000_000, deviceId: android.id });
    // Under a conflict it stays local, as any save does; otherwise it is still queued.
    expect((local.map.get(`progress/${BOOK}`) as ProgressRecord).pendingConflict?.length).toBe(name === 'a conflict' ? 2 : undefined);
    expect(local.map.has(QUEUE)).toBe(name !== 'a conflict');
    await engine.flush();
    const opened = await engine.open(BOOK);
    if (name === 'a conflict') {
      expect(opened.kind === 'conflict' && opened.entries.map((e) => e.bookPositionMs)).toEqual([3_000_000, 2_000_000, 9_000_000]);
    } else {
      expect(JSON.parse(remote.files.get(FILE)!.text)).toMatchObject({ bookPositionMs: 3_000_000, finished: true });
    }
  });
}

test("open keeps another device's finished mark when the local place is the newer write", async () => {
  const { remote, engine } = await answeringWhilePlayingBase();
  remote.files.set(FILE, {
    text: JSON.stringify(record({ deviceId: windows.id, deviceName: windows.name, bookPositionMs: 1_990_000, finished: true, updatedAt: '2023-11-14T22:13:21.000Z' })),
    version: 'theirs',
  });
  expect(await engine.open(BOOK)).toMatchObject({ kind: 'ok', record: { bookPositionMs: 2_000_000, finished: true } });
  await engine.save({ bookId: BOOK, partFileId: 'part-0', partOffsetMs: 2_000_000, bookPositionMs: 2_000_000, speed: 1, finished: true });
  await engine.flush();
  expect(JSON.parse(remote.files.get(FILE)!.text)).toMatchObject({ bookPositionMs: 2_000_000, finished: true });
});

test('a finished mark removed while a flush uploads a merge stays removed', async () => {
  const { remote, engine } = await unanswered();
  const file = remote.files.get(FILE)!;
  remote.files.set(FILE, { ...file, text: JSON.stringify({ ...JSON.parse(file.text), partOffsetMs: 2_010_000, bookPositionMs: 2_010_000 }) });
  await engine.setFinished(BOOK, true);
  const realPut = remote.put.bind(remote);
  remote.put = async (n, text) => {
    remote.put = realPut;
    await engine.setFinished(BOOK, false);
    return realPut(n, text);
  };
  await engine.flush();
  await engine.flush();
  expect(JSON.parse(remote.files.get(FILE)!.text)).toMatchObject({ finished: false });
});

// ---- plan 1.5 Task 2, R14: marking finished changes the flag, never the listening kept here.

const localProgress = (local: MemoryKeyValueStore) => local.map.get(`progress/${BOOK}`) as ProgressRecord;
const inDrive = (remote: MemoryAppDataStore) => JSON.parse(remote.files.get(FILE)!.text) as ProgressRecord;

/** Drive holds a conflict (9 000 000 / ours 2 000 000); since then this device listened on to 3 000 000. */
async function listeningKeptHere() {
  const s = await unanswered();
  await s.engine.flush();
  await savePos(s.engine, 3_000_000);
  expect(s.local.map.has(QUEUE)).toBe(false);
  return { ...s, mine: structuredClone(localProgress(s.local)) };
}

/** The other device settles the conflict at its own place. */
function settledElsewhere(remote: MemoryAppDataStore) {
  const { pendingConflict: _settled, ...rest } = inDrive(remote);
  remote.files.set(FILE, { text: JSON.stringify({ ...rest, updatedAt: '2023-11-16T10:00:00.000Z' }), version: 'settled' });
}

for (const offline of [false, true]) {
  for (const flag of [true, false]) {
    test(`setFinished(${flag}) ${offline ? 'offline ' : ''}during a conflict keeps the listening saved only here`, async () => {
      const { remote, local, engine, mine } = await listeningKeptHere();
      if (offline) remote.failGet = new TypeError('Failed to fetch');
      await engine.setFinished(BOOK, flag);
      expect(localProgress(local)).toEqual({ ...mine, finished: flag });
      remote.failGet = null;
      await engine.flush();
      expect(localProgress(local)).toEqual({ ...mine, finished: flag });
      expect(local.map.has(QUEUE)).toBe(false);
      expect(inDrive(remote).finished).toBe(flag);
      const opened = await engine.open(BOOK);
      const places = opened.kind === 'conflict' ? opened.entries.map((e) => e.bookPositionMs) : [];
      expect(places).toEqual(expect.arrayContaining([3_000_000, 2_000_000, 9_000_000]));
    });
  }
}

for (const when of ['before any open', 'after a cut-off open'] as const) {
  for (const offline of [false, true]) {
    for (const flushed of [false, true]) {
      test(`setFinished ${when}${offline ? ', offline' : ''}${flushed ? ', flushed' : ''}: the settled conflict is still asked about`, async () => {
        const { remote, local, engine, relaunch } = await listeningKeptHere();
        settledElsewhere(remote);
        if (when === 'after a cut-off open') expect((await engine.open(BOOK)).kind).toBe('other-device');
        if (offline) remote.failGet = new TypeError('Failed to fetch');
        await engine.setFinished(BOOK, true);
        remote.failGet = null;
        if (flushed) {
          await engine.flush();
          expect(inDrive(remote)).toMatchObject({ bookPositionMs: 9_000_000, finished: true, deviceId: windows.id });
        }
        expect(localProgress(local)).toMatchObject({ bookPositionMs: 3_000_000, finished: true });
        const again = relaunch();
        expect(await again.open(BOOK)).toMatchObject({
          kind: 'other-device',
          local: { bookPositionMs: 3_000_000 },
          remote: { bookPositionMs: 9_000_000 },
        });
        // Answered "stay here": it uploads plainly, with the mark, and is not asked again.
        await again.answered(BOOK);
        await again.save({ bookId: BOOK, partFileId: 'part-0', partOffsetMs: 3_100_000, bookPositionMs: 3_100_000, speed: 1, finished: true });
        await again.flush();
        expect(inDrive(remote)).toMatchObject({ bookPositionMs: 3_100_000, finished: true });
        expect(inDrive(remote).pendingConflict).toBeUndefined();
        expect((await again.open(BOOK)).kind).toBe('ok');
      });
    }
  }
}

test('listening saved here while the flag is on its way to Drive is kept', async () => {
  const { remote, local, engine } = await listeningKeptHere();
  remote.failGet = new TypeError('Failed to fetch');
  await engine.setFinished(BOOK, true);
  remote.failGet = null;
  settledElsewhere(remote); // so flush applies the flag to Drive's record
  const realPut = remote.put.bind(remote);
  remote.put = async (n, text) => {
    remote.put = realPut;
    await savePos(engine, 4_000_000);
    return realPut(n, text);
  };
  await engine.flush();
  expect(localProgress(local).bookPositionMs).toBe(4_000_000);
  expect(await engine.open(BOOK)).toMatchObject({ kind: 'other-device', local: { bookPositionMs: 4_000_000 } });
});

test('a position saved while setFinished reads Drive is not lost', async () => {
  const { remote, local, engine } = await unanswered();
  await local.del(QUEUE);
  const realGet = remote.get.bind(remote);
  remote.get = async (n) => {
    remote.get = realGet;
    await savePos(engine, 3_000_000);
    return realGet(n);
  };
  await engine.setFinished(BOOK, true);
  expect(localProgress(local)).toMatchObject({ bookPositionMs: 3_000_000, finished: true });
  expect(JSON.parse((local.map.get(QUEUE) as { text: string }).text)).toMatchObject({ bookPositionMs: 3_000_000, finished: true });
});

test('a flag changed again while the first is uploading still reaches Drive', async () => {
  const { remote, local, engine } = await listeningKeptHere();
  settledElsewhere(remote);
  remote.failGet = new TypeError('Failed to fetch');
  await engine.setFinished(BOOK, true);
  remote.failGet = null;
  const realPut = remote.put.bind(remote);
  remote.put = async (n, text) => {
    remote.put = realPut;
    await engine.setFinished(BOOK, false);
    return realPut(n, text);
  };
  await engine.flush();
  await engine.flush();
  expect(inDrive(remote)).toMatchObject({ bookPositionMs: 9_000_000, finished: false });
  expect(localProgress(local)).toMatchObject({ bookPositionMs: 3_000_000, finished: false });
});

test('a settled conflict near this place leaves no question, and saves sync again', async () => {
  const { remote, local, engine } = await listeningKeptHere();
  const { pendingConflict: _settled, ...rest } = inDrive(remote);
  remote.files.set(FILE, { text: JSON.stringify({ ...rest, partOffsetMs: 2_990_000, bookPositionMs: 2_990_000, updatedAt: '2023-11-14T22:13:21.000Z' }), version: 'settled' });
  expect(await engine.open(BOOK)).toMatchObject({ kind: 'ok', record: { bookPositionMs: 3_000_000 } });
  expect(localProgress(local).pendingConflict).toBeUndefined();
  await savePos(engine, 3_100_000);
  await engine.flush();
  expect(inDrive(remote)).toMatchObject({ bookPositionMs: 3_100_000 });
});

// ---- plan 1.5 final review (R22): a read that never settles.

test('the user\'s own choice is not written over a version that could not be read in time', async () => {
  vi.useFakeTimers();
  try {
    const s = setup();
    await savePos(s.engine, 1000);
    s.putRemote(at(windows.id, THREE_H10, MORNING), 'v2');
    await s.engine.open(BOOK);
    s.putRemote(at('device-c', 7_000_000, NOON), 'v3');
    const get = s.remote.get.bind(s.remote);
    let late!: (v: null) => void;
    s.remote.get = () => new Promise((r) => (late = r));
    const answer = s.engine.resolve(BOOK, chosenAt(1000));
    await vi.advanceTimersByTimeAsync(15_000);
    await answer;
    expect(vi.getTimerCount()).toBe(0);
    expect(s.remote.files.get(FILE)!.version).toBe('v3');
    expect(s.queued()).toMatchObject({ mode: 'resolve', baseVersion: 'v2' });
    late(null);
    s.remote.get = get;
    await s.engine.flush();
    expect(s.remoteRecord()).toMatchObject({ bookPositionMs: 7_000_000 });
    expect(s.remoteRecord().pendingConflict).toMatchObject([{ bookPositionMs: 1000 }]);
  } finally {
    vi.useRealTimers();
  }
});

test('an upload has no time limit', async () => {
  vi.useFakeTimers();
  try {
    const s = setup();
    await savePos(s.engine, 1000);
    const put = s.remote.put.bind(s.remote);
    let go!: () => void;
    s.remote.put = async (n, t) => {
      await new Promise<void>((r) => (go = r));
      return put(n, t);
    };
    const flushing = s.engine.flush();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    go();
    await flushing;
    expect(s.remoteRecord().bookPositionMs).toBe(1000);
    expect(s.queued()).toBeUndefined();
  } finally {
    vi.useRealTimers();
  }
});

// ---- review N2: the same place, listened to earlier elsewhere but written later.

const EVENING = '2026-12-20T20:00:00.000Z';

for (const theirs of [windows.id, android.id]) {
  test(`open: a later write of the same place by ${theirs === android.id ? 'this device' : 'another device'} does not replace the later listening here`, async () => {
    const s = setup(EVENING);
    s.putRemote(at(theirs, 5_000_000, EVENING, { listenedAt: MORNING, speed: 1.5, finished: true }), 'v2');
    await s.local.set(LOCAL, at(android.id, 5_020_000, NOON));
    await s.local.set(BASE, 'v1');
    const opened = await s.engine.open(BOOK);
    expect(opened).toMatchObject({
      kind: 'ok',
      record: { bookPositionMs: 5_020_000, deviceId: android.id, listenedAt: NOON, speed: 1.5, finished: true },
    });
    expect(s.localRecord()).toMatchObject({ bookPositionMs: 5_020_000, listenedAt: NOON });
    await s.engine.flush();
    expect(s.remoteRecord()).toMatchObject({ bookPositionMs: 5_020_000, deviceId: android.id, listenedAt: NOON, finished: true });
    // Settled: opening again writes nothing more.
    const version = s.remote.files.get(FILE)!.version;
    await s.engine.open(BOOK);
    await s.engine.flush();
    expect(s.remote.files.get(FILE)!.version).toBe(version);
  });
}

test('open: a finished mark still queued stays queued, and the later listening here stays too', async () => {
  const s = setup(EVENING);
  s.putRemote(at(windows.id, 5_000_000, EVENING, { listenedAt: MORNING }), 'v2');
  await s.local.set(LOCAL, at(android.id, 5_020_000, NOON, { finished: true }));
  await s.local.set(BASE, 'v1');
  await s.local.set(QUEUE, { text: JSON.stringify(at(android.id, 5_020_000, NOON, { finished: true })), baseVersion: 'v1', mode: 'finished', finished: true });
  await s.engine.open(BOOK);
  await s.engine.flush();
  await s.engine.open(BOOK);
  await s.engine.flush();
  expect(s.localRecord()).toMatchObject({ bookPositionMs: 5_020_000, listenedAt: NOON, finished: true });
  expect(s.remoteRecord()).toMatchObject({ bookPositionMs: 5_020_000, listenedAt: NOON, finished: true });
});

// ---- review M3: forgetting a book while it uploads.

const tick = () => new Promise((r) => setTimeout(r, 0));

/** The next upload reaches Drive, or fails, only at `land`. */
function holdPut(remote: MemoryAppDataStore) {
  const put = remote.put.bind(remote);
  let land!: (err?: Error) => void;
  const gate = new Promise<Error | undefined>((r) => (land = r));
  remote.put = async (name, text) => {
    remote.put = put;
    const err = await gate;
    const done = await put(name, text);
    if (err) throw err; // landed, but the reply is lost
    return done;
  };
  return (err?: Error) => land(err);
}

for (const lost of [false, true]) {
  test(`forget during an upload: the file does not come back${lost ? ', also when the reply is lost' : ''}`, async () => {
    const s = setup();
    await savePos(s.engine, 1_000_000);
    const land = holdPut(s.remote);
    const flushing = s.engine.flush();
    await tick();
    await s.engine.forget(BOOK);
    land(lost ? new TypeError('Failed to fetch') : undefined);
    await flushing;
    expect([...s.remote.files.keys()]).toEqual([]);
    expect([...s.local.map.keys()]).toEqual([]);
  });
}

test('forget during an upload: listening again right away is kept', async () => {
  const s = setup();
  await savePos(s.engine, 1_000_000);
  const land = holdPut(s.remote);
  const flushing = s.engine.flush();
  await tick();
  await s.engine.forget(BOOK);
  await savePos(s.engine, 2_000_000);
  land();
  await flushing;
  await s.engine.flush();
  expect(s.remoteRecord().bookPositionMs).toBe(2_000_000);
  expect(s.localRecord().bookPositionMs).toBe(2_000_000);
  expect(s.queued()).toBeUndefined();
});

test('forget while a flush reads Drive: the file does not come back', async () => {
  const s = setup();
  await savePos(s.engine, 1_000_000);
  const get = s.remote.get.bind(s.remote);
  let answer!: () => void;
  const gate = new Promise<void>((r) => (answer = r));
  s.remote.get = async (name) => {
    s.remote.get = get;
    const file = await get(name);
    await gate;
    return file;
  };
  const flushing = s.engine.flush();
  await tick();
  const forgetting = s.engine.forget(BOOK);
  await tick();
  answer();
  await Promise.all([flushing, forgetting]);
  expect([...s.remote.files.keys()]).toEqual([]);
  expect([...s.local.map.keys()]).toEqual([]);
});

test('a forget that fails during an upload leaves the book alone', async () => {
  const s = setup();
  await savePos(s.engine, 1_000_000);
  const land = holdPut(s.remote);
  const flushing = s.engine.flush();
  await tick();
  s.remote.del = async () => {
    throw new TypeError('Failed to fetch');
  };
  await expect(s.engine.forget(BOOK)).rejects.toThrow(/needs a connection/);
  land();
  await flushing;
  expect(s.remoteRecord().bookPositionMs).toBe(1_000_000);
  expect(s.localRecord().bookPositionMs).toBe(1_000_000);
});

test('forget: an upload that lands at any moment while forgetting does not bring the file back', async () => {
  for (let steps = 0; steps < 60; steps++) {
    const s = setup();
    await savePos(s.engine, 1_000_000);
    const land = holdPut(s.remote);
    const flushing = s.engine.flush();
    await tick();
    const forgetting = s.engine.forget(BOOK);
    for (let i = 0; i < steps; i++) await Promise.resolve();
    land();
    await Promise.all([flushing, forgetting]);
    expect([...s.remote.files.keys()], `after ${steps} steps`).toEqual([]);
    expect([...s.local.map.keys()], `after ${steps} steps`).toEqual([]);
  }
});

test('hasProgress: a record or an unsent write here, also one still being stored; Drive is not asked', async () => {
  const remote = new MemoryAppDataStore();
  const local = new MemoryKeyValueStore();
  const engine = makeEngine(remote, local, android);
  remote.failGet = new Error('asked');
  expect(await engine.hasProgress(BOOK)).toBe(false);
  void savePos(engine, 5);
  expect(await engine.hasProgress(BOOK)).toBe(true);
  await local.del(FILE.replace('.json', ''));
  expect(await engine.hasProgress(BOOK)).toBe(true); // still queued
  await local.del(`syncq/${FILE}`);
  expect(await engine.hasProgress(BOOK)).toBe(false);
});

test('hasProgressInDrive: whether any device has uploaded a position; rejects when Drive cannot be asked', async () => {
  const remote = new MemoryAppDataStore();
  const engine = makeEngine(remote, new MemoryKeyValueStore(), android);
  expect(await engine.hasProgressInDrive(BOOK)).toBe(false);
  await remote.put(FILE, 'unreadable');
  expect(await engine.hasProgressInDrive(BOOK)).toBe(true);
  remote.failGet = new TypeError('Failed to fetch');
  await expect(engine.hasProgressInDrive(BOOK)).rejects.toThrow('Failed to fetch');
});

// ---- place by file: devices whose lengths of the same files differ.

/** A place in file `part-<n>`, `min` minutes in; `book` is the time in the book its device has for it. */
const inFile = (n: number, min: number, book: number) => ({
  bookId: BOOK,
  partFileId: `part-${n}`,
  partOffsetMs: min * 60_000,
  bookPositionMs: book * 60_000,
  speed: 1,
  finished: false,
});

async function offlineAfter(there: ReturnType<typeof inFile>, here: ReturnType<typeof inFile>) {
  const remote = new MemoryAppDataStore();
  let clock = 0;
  const now = () => new Date(1_700_000_000_000 + (clock += 60_000));
  const a = makeEngine(remote, new MemoryKeyValueStore(), android, now);
  const b = makeEngine(remote, new MemoryKeyValueStore(), windows, now);
  await a.save(there);
  await a.flush();
  await b.save(here);
  await b.flush();
  return { a, drive: JSON.parse(remote.files.get(FILE)!.text) as ProgressRecord };
}

test('two files at the same time in the book are two places: both are kept', async () => {
  const { drive } = await offlineAfter(inFile(2, 10, 130), inFile(1, 10, 130));
  expect(drive).toMatchObject({ partFileId: 'part-2', pendingConflict: [{ partFileId: 'part-1', partOffsetMs: 600_000 }] });
});

test('the same place in a file is one place, though the times in the book differ', async () => {
  const { a, drive } = await offlineAfter(inFile(1, 10, 70), inFile(1, 10.4, 130));
  expect(drive.pendingConflict).toBeUndefined();
  expect(drive).toMatchObject({ partFileId: 'part-1', deviceId: windows.id });
  expect((await a.open(BOOK)).kind).toBe('ok');
});

test('a new time in the book alone is not listening', async () => {
  const { a } = await offlineAfter(inFile(1, 10, 70), inFile(1, 10, 70));
  const before = await a.save(inFile(1, 10, 70));
  const after = await a.save(inFile(1, 10, 130));
  expect(after.listenedAt).toBe(before.listenedAt);
});

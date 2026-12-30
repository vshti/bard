import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { StatsStore } from '../../../src/core/stats/statsStore';
import type { Stretch } from '../../../src/core/stats/stretch';
import type { AppDataStore } from '../../../src/core/sync/syncEngine';
import { Kv } from '../../fakes/kv';

/** 3 January 2026, 12:00 in Greenwich. */
const NOON = Date.UTC(2026, 0, 3, 12) / 1000;
let clock = NOON * 1000;
beforeEach(() => void (clock = NOON * 1000));
afterEach(() => void vi.restoreAllMocks());

class Drive {
  files = new Map<string, { text: string; version: string }>();
  offline = false;
  puts: string[] = [];
  /** Called in the middle of a write. */
  during: (() => Promise<void>) | null = null;
  private n = 0;
  private check(): void {
    if (this.offline) throw new TypeError('offline');
  }
  store: AppDataStore = {
    get: async (name) => (this.check(), this.files.get(name) ?? null),
    put: async (name, text) => {
      this.check();
      const during = this.during;
      this.during = null;
      await during?.();
      this.puts.push(name);
      const version = String(++this.n);
      this.files.set(name, { text, version });
      return { version };
    },
    del: async (name) => (this.check(), void this.files.delete(name)),
    list: async (prefix) => (this.check(), [...this.files].filter(([n]) => n.startsWith(prefix)).map(([name, { version }]) => ({ name, version }))),
  } as AppDataStore;
}
const device = (drive: Drive, deviceId: string, local = new Kv()) => ({ local, store: new StatsStore({ remote: drive.store, local, deviceId, now: () => new Date(clock) }) });
const row = (change: Partial<Stretch> = {}): Stretch => ({ book: 'b', way: 'L', from: 0, to: 600, at: NOON, secs: 600, speed: 1, ...change });
const facts = { b: { kind: 'a' as const, length: 9000, title: 'B' }, c: { kind: 't' as const, length: 9000, title: 'C' } };
const rowsOf = async (s: StatsStore) => Object.fromEntries((await s.all()).logs.map((l) => [l.device, l.rows]));

test('each device writes its own file for each month, and all see all', async () => {
  const drive = new Drive();
  const [a, b] = [device(drive, 'A'), device(drive, 'B')];
  await a.store.add([row(), row({ at: NOON + 40 * 86_400, from: 700, to: 900 })], facts);
  await b.store.add([row({ book: 'c', way: 'R', speed: 0 })], facts);
  await a.store.sync();
  await b.store.sync();
  await a.store.sync();
  expect([...drive.files.keys()]).toEqual(['stats/A/2026-01.json', 'stats/A/2026-02.json', 'stats/B/2026-01.json']);
  expect(await rowsOf(a.store)).toEqual(await rowsOf(b.store));
  expect((await rowsOf(a.store))['B']).toEqual([row({ book: 'c', way: 'R', speed: 0 })]);
  await a.store.sync();
  await b.store.sync();
  expect(drive.puts).toHaveLength(3); // nothing is written where nothing is new
});

test('what is counted without a connection, or in the middle of a write, goes up later', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const drive = new Drive();
  const { store } = device(drive, 'A');
  drive.offline = true;
  await store.add([row()], facts);
  await store.sync();
  expect(drive.files.size).toBe(0);
  drive.offline = false;
  drive.during = () => store.add([row({ at: NOON + 5000, from: 3000, to: 3600 })], facts);
  await store.sync();
  await store.sync();
  expect(JSON.parse(drive.files.get('stats/A/2026-01.json')!.text).rows).toHaveLength(2);
});

test('a device whose storage was emptied takes its list from Drive, and goes on with it', async () => {
  const drive = new Drive();
  const before = device(drive, 'A');
  await before.store.add([row()], facts);
  await before.store.sync();
  const after = device(drive, 'A');
  await after.store.add([row({ at: NOON + 9000, from: 5000, to: 5600 })], facts);
  await after.store.sync();
  expect((await rowsOf(after.store))['A']).toHaveLength(2);
  expect(JSON.parse(drive.files.get('stats/A/2026-01.json')!.text).rows).toHaveLength(2);
});

test('deleting one book, or all, takes it from every device and from Drive', async () => {
  const drive = new Drive();
  const [a, b] = [device(drive, 'A'), device(drive, 'B')];
  await a.store.add([row(), row({ book: 'c' })], facts);
  await b.store.add([row()], facts);
  await a.store.sync();
  await b.store.sync();
  clock += 3_600_000;
  await b.store.mark('b', { deleted: true });
  expect(await rowsOf(b.store)).toEqual({ A: [row({ book: 'c' })], B: [] });
  await b.store.sync();
  expect(drive.files.has('stats/B/2026-01.json')).toBe(false);
  await a.store.sync();
  expect(drive.files.get('stats/A/2026-01.json')!.text).not.toContain('"b"');
  expect(await rowsOf(a.store)).toEqual({ A: [row({ book: 'c' })] });
  await a.store.deleteAll();
  await a.store.sync();
  await b.store.sync();
  expect([...drive.files.keys()]).toEqual(['stats-marks.json']);
  // What comes after it counts.
  await b.store.add([row({ at: clock / 1000 + 60 })], facts);
  expect((await rowsOf(b.store))['B']).toHaveLength(1);
});

test('what the user says about a book reaches the other device, and the last word counts', async () => {
  const drive = new Drive();
  const [a, b] = [device(drive, 'A'), device(drive, 'B')];
  await a.store.mark('b', { guess: { listened: 70, read: 30 } });
  await a.store.sync();
  clock += 1000;
  await b.store.mark('b', { round: 5 });
  await b.store.mark('b', { guess: null });
  await b.store.sync();
  await a.store.sync();
  expect((await a.store.marks()).books['b']).toEqual({ round: { is: 5, set: clock }, guess: { is: null, set: clock } });
  expect(await a.store.marks()).toEqual(await b.store.marks());
});

test('a list of a newer Bard is neither read nor written over', async () => {
  const drive = new Drive();
  await drive.store.put('stats/A/2026-01.json', '{"v":2}');
  const { store } = device(drive, 'A');
  await store.add([row()], facts);
  await store.sync();
  expect(drive.files.get('stats/A/2026-01.json')!.text).toBe('{"v":2}');
  expect((await rowsOf(store))['A']).toHaveLength(1);
});

test('signing out takes what is in Drive from the device', async () => {
  const drive = new Drive();
  const [a, b] = [device(drive, 'A'), device(drive, 'B')];
  await b.store.add([row()], facts);
  await b.store.sync();
  await a.store.add([row()], facts);
  await a.store.sync();
  await a.store.signedOut();
  expect(await a.local.keys('')).toEqual([]);
});

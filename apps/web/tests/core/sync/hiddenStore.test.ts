import { expect, test, vi } from 'vitest';
import { HiddenStore } from '../../../src/core/sync/hiddenStore';
import type { AppDataStore } from '../../../src/core/sync/syncEngine';
import type { KeyValueStore } from '../../../src/platform/types';

function memory(): KeyValueStore {
  const map = new Map<string, unknown>();
  return {
    get: async (k: string) => structuredClone(map.get(k)),
    set: async (k: string, v: unknown) => void map.set(k, structuredClone(v)),
    del: async (k: string) => void map.delete(k),
    keys: async (p: string) => [...map.keys()].filter((k) => k.startsWith(p)),
  } as KeyValueStore;
}
class Drive {
  text: string | null = null;
  puts = 0;
  offline = false;
  store = {
    get: async () => {
      if (this.offline) throw new TypeError('offline');
      return this.text === null ? null : { text: this.text, version: String(this.puts) };
    },
    put: async (_: string, text: string) => {
      this.text = text;
      return { version: String(++this.puts) };
    },
  } as unknown as AppDataStore;
}
let clock = 0;
function device(drive: Drive, local = memory()) {
  const store = new HiddenStore({ remote: drive.store, local, now: () => new Date(1_800_000_000_000 + ++clock * 1000) });
  let ids: string[] = [];
  store.onChange((s) => (ids = [...s]));
  return { store, local, ids: () => ids };
}

test('what one device hides, the other hides, and brings back for both', async () => {
  const drive = new Drive();
  const [a, b] = [device(drive), device(drive)];
  await a.store.change(['x', 'y'], true);
  await a.store.sync();
  await b.store.sync();
  expect(b.ids()).toEqual(['x', 'y']);
  await b.store.change(['x'], false);
  await b.store.sync();
  await a.store.sync();
  expect(a.ids()).toEqual(['y']);
  expect(drive.puts).toBe(2); // nothing is written where nothing is new
});

test('hidden without a connection it is kept over a restart, and goes to Drive later', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const drive = new Drive();
  drive.offline = true;
  const a = device(drive);
  await a.store.change(['x'], true);
  await a.store.sync();
  const again = device(drive, a.local);
  await again.store.load();
  expect(again.ids()).toEqual(['x']);
  drive.offline = false;
  await again.store.sync();
  expect(drive.text).toContain('"x"');
  warn.mockRestore();
});

test('a write of another device that covered this one is put right', async () => {
  const drive = new Drive();
  const [a, b] = [device(drive), device(drive)];
  await a.store.change(['x'], true);
  await a.store.sync();
  await b.store.change(['y'], true);
  drive.text = JSON.stringify({ schemaVersion: 1, books: { y: { at: '2027-01-15T08:00:00.000Z', hidden: true } } });
  await a.store.sync();
  await b.store.sync();
  expect([a.ids(), b.ids()]).toEqual([['x', 'y'], ['x', 'y']]);
});

test('two tabs keep what the other stored', async () => {
  const drive = new Drive();
  const a = device(drive);
  const b = device(drive, a.local);
  await a.store.load();
  await b.store.load();
  await a.store.change(['x'], true);
  await b.store.change(['y'], true);
  expect(b.ids()).toEqual(['x', 'y']);
});

test("a newer Bard's file is not written over", async () => {
  const drive = new Drive();
  drive.text = '{"schemaVersion":2}';
  const a = device(drive);
  await a.store.change(['x'], true);
  await a.store.sync();
  expect([drive.text, a.ids()]).toEqual(['{"schemaVersion":2}', ['x']]);
});

test("the list of who was signed in here before stays out of another's Drive, and off the screen", async () => {
  const [first, second] = [new Drive(), new Drive()];
  const a = device(first);
  await a.store.change(['x'], true);
  await a.store.sync();
  await a.store.sync(); // seen in Drive
  const b = device(second, a.local);
  await b.store.load();
  await b.store.sync();
  expect([b.ids(), second.text]).toEqual([[], null]);
  await b.store.change(['y'], true);
  await b.store.sync();
  expect(b.ids()).toEqual(['y']);
  expect(second.text).not.toContain('"x"');
});

test('an unreadable file is made anew from what is here', async () => {
  const drive = new Drive();
  const a = device(drive);
  await a.store.change(['x'], true);
  await a.store.sync();
  await a.store.sync();
  drive.text = '{';
  await a.store.sync();
  expect([a.ids(), drive.text!.includes('"x"')]).toEqual([['x'], true]);
});

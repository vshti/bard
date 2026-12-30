/**
 * Book edits kept on the device and synced through Drive (plan 1.6 Task 2),
 * against an in-memory Drive that can fail and pause calls.
 */
import { afterEach, beforeEach, describe, expect, test, vi, type MockInstance } from 'vitest';
import { changeEdits, detailsId, parseEdits, type BookEdits } from '../../../src/core/library/edits';
import { bytesToBase64 } from '../../../src/core/library/covers';
import { EditStore, type CoverImage } from '../../../src/core/sync/editStore';
import type { AppDataStore } from '../../../src/core/sync/syncEngine';
import type { KeyValueStore } from '../../../src/platform/types';

const START = Date.parse('2026-12-01T10:00:00.000Z');

class MemoryDrive implements AppDataStore {
  readonly files = new Map<string, { text: string; version: string }>();
  /** Every call, as `put edits/b.json`. */
  readonly calls: string[] = [];
  /** Calls that start with one of these reject. */
  readonly failing = new Set<string>();
  /** Calls that start with this wait for the promise first. */
  readonly paused = new Map<string, Promise<void>>();
  private counter = 0;

  private async called(call: string): Promise<void> {
    this.calls.push(call);
    for (const [start, until] of this.paused) if (call.startsWith(start)) await until;
    for (const start of this.failing) if (call.startsWith(start)) throw new TypeError('Failed to fetch');
  }
  write(name: string, text: string): string {
    const version = new Date(1_700_000_000_000 + ++this.counter * 1000).toISOString();
    this.files.set(name, { text, version });
    return version;
  }
  async get(name: string): Promise<{ text: string; version: string } | null> {
    await this.called(`get ${name}`);
    const file = this.files.get(name);
    return file ? { ...file } : null;
  }
  async put(name: string, text: string): Promise<{ version: string }> {
    await this.called(`put ${name}`);
    return { version: this.write(name, text) };
  }
  async del(name: string): Promise<void> {
    await this.called(`del ${name}`);
    this.files.delete(name);
  }
  async list(prefix: string): Promise<Array<{ name: string; version: string }>> {
    await this.called(`list ${prefix}`);
    return [...this.files].filter(([name]) => name.startsWith(prefix)).map(([name, { version }]) => ({ name, version }));
  }
  /** The calls since the last look that change something. */
  writes(): string[] {
    return this.calls.splice(0).filter((c) => !/^(get|list) /.test(c));
  }
  edits(bookId: string): BookEdits {
    return parseEdits(this.files.get(`edits/${bookId}.json`)!.text) as BookEdits;
  }
}

class MemoryKv implements KeyValueStore {
  readonly map = new Map<string, unknown>();
  /** Writes and deletes of keys that start with this reject. */
  failing: string | null = null;
  private check(key: string): void {
    if (this.failing !== null && key.startsWith(this.failing)) throw new Error('storage is full');
  }
  async get<T>(key: string): Promise<T | undefined> {
    return this.map.get(key) as T | undefined;
  }
  async set<T>(key: string, v: T): Promise<void> {
    await Promise.resolve();
    this.check(key);
    this.map.set(key, v);
  }
  async del(key: string): Promise<void> {
    this.check(key);
    this.map.delete(key);
  }
  async keys(prefix: string): Promise<string[]> {
    return [...this.map.keys()].filter((k) => k.startsWith(prefix));
  }
}

let clock = START;
/** A minute later at every look. */
const now = (): Date => new Date((clock += 60_000));

function device(remote: AppDataStore, local = new MemoryKv()): { store: EditStore; local: MemoryKv } {
  return { store: new EditStore({ remote, local, now }), local };
}

const title = (value: string): { title: { value: string } } => ({ title: { value } });
const author = (value: string): { author: { value: string } } => ({ author: { value } });
const image = (...bytes: number[]): CoverImage => ({ mime: 'image/jpeg', data: new Uint8Array(bytes) });
const coverOf = (e: BookEdits | undefined): string => (e!.cover as { value: string }).value;
const bytesOf = async (b: Blob | null): Promise<number[]> => [...new Uint8Array(await b!.arrayBuffer())];
const localCovers = (local: MemoryKv): string[] => [...local.map.keys()].filter((k) => k.startsWith('bard-edit-covers/'));

function gate(): { until: Promise<void>; open: () => void } {
  let open!: () => void;
  const until = new Promise<void>((resolve) => (open = resolve));
  return { until, open };
}

let warn: MockInstance<typeof console.warn>;
/** The warnings so far all match, and there was one. Any other fails the test at its end. */
function warned(text: RegExp): void {
  expect(warn).toHaveBeenCalled();
  for (const [message] of warn.mock.calls) expect(message).toMatch(text);
  warn.mockClear();
}

beforeEach(() => {
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  clock = START;
  vi.useRealTimers();
  const unexpected = warn.mock.calls;
  warn.mockRestore();
  expect(unexpected).toEqual([]);
});

describe('on this device', () => {
  test('a change shows at once and survives a restart, with Drive out of reach', async () => {
    const drive = new MemoryDrive();
    drive.failing.add('');
    const { store, local } = device(drive);
    await store.change('b', title('T'));
    expect(store.all().b!.title).toMatchObject({ value: 'T' });
    await store.sync();
    warned(/sync failed/);

    const later = device(drive, local).store;
    await later.loadLocal();
    expect(later.all()).toEqual(store.all());
    expect(local.map.get('bard-edits/b')).toEqual({ edits: store.all().b, remoteVersion: null, unsent: true });
  });

  test('two quick changes of one book both stay, also before loadLocal', async () => {
    const drive = new MemoryDrive();
    const { store, local } = device(drive);
    await store.change('b', { seriesIndex: { value: 2 } });

    const next = device(drive, local).store;
    await Promise.all([next.change('b', title('T')), next.change('b', author('A'))]);
    expect(next.all().b).toMatchObject({ seriesIndex: { value: 2 }, title: { value: 'T' }, author: { value: 'A' } });
    expect(local.map.get('bard-edits/b')).toMatchObject({ edits: next.all().b });
  });

  test('when it cannot be stored, change rejects and nothing shows', async () => {
    const { store, local } = device(new MemoryDrive());
    await store.change('b', title('T'));
    const before = store.all();
    const heard = vi.fn();
    store.onChange(heard);
    local.failing = 'bard-edits/';
    await expect(store.change('b', title('Lost'), image(1))).rejects.toThrow('storage is full');
    expect(store.all()).toEqual(before);
    expect(localCovers(local)).toEqual([]);
    expect(heard).not.toHaveBeenCalled();

    local.failing = null;
    await store.change('b', author('A')); // a failed change does not block the next
    expect(store.all().b).toMatchObject({ title: { value: 'T' }, author: { value: 'A' } });
  });

  test('a damaged local entry is left out and the others load', async () => {
    const { store, local } = device(new MemoryDrive());
    await store.change('b', title('T'));
    local.map.set('bard-edits/x', 'nonsense');
    local.map.set('bard-edits/y', { edits: { schemaVersion: 1, bookId: 'z' }, remoteVersion: null, unsent: true });
    const later = device(new MemoryDrive(), local).store;
    await later.loadLocal();
    expect(Object.keys(later.all())).toEqual(['b']);
  });

  test('a load that fails half way leaves nothing behind that a later one could bring back', async () => {
    const { local, store: first } = device(new MemoryDrive());
    await first.change('a', title('Old'));
    await first.change('b', title('B'));
    const { store } = device(new MemoryDrive(), local);
    const slow = gate();
    const get = local.get.bind(local);
    const reads = vi.spyOn(local, 'get').mockImplementation(async (key: string) => {
      if (key === 'bard-edits/b') throw new Error('cannot read');
      const value = await get(key);
      await slow.until;
      return value as never;
    });
    await expect(store.loadLocal()).rejects.toThrow('cannot read');
    reads.mockRestore();
    await store.change('a', title('New'));
    slow.open();
    await new Promise((resolve) => setTimeout(resolve));
    expect(store.all().a!.title).toMatchObject({ value: 'New' });
    expect(Object.keys(store.all()).sort()).toEqual(['a', 'b']);
  });

  test('an entry of a newer Bard is not shown and never overwritten', async () => {
    const newer = { edits: { schemaVersion: 2, bookId: 'b' }, remoteVersion: null, unsent: true };
    const drive = new MemoryDrive();
    drive.write('edits/b.json', JSON.stringify(changeEdits(undefined, 'b', title('T'), now())));
    const { store, local } = device(drive);
    local.map.set('bard-edits/b', newer);
    await expect(store.change('b', author('A'), image(1))).rejects.toThrow(/newer/);
    await store.change('c', title('C'));
    await store.sync();
    warned(/edits of b/);
    expect(local.map.get('bard-edits/b')).toBe(newer);
    expect(localCovers(local)).toEqual([]);
    expect(Object.keys(store.all())).toEqual(['c']);
    expect(drive.writes()).toEqual(['put edits/c.json']);
  });

  test('a change that changes nothing is not stored or sent', async () => {
    const { store, local } = device(new MemoryDrive());
    await store.change('b', {});
    expect(store.all()).toEqual({});
    expect(local.map.size).toBe(0);
  });
});

describe('sync', () => {
  test('sends an offline change once', async () => {
    const drive = new MemoryDrive();
    const { store } = device(drive);
    await store.change('b', title('T'));
    await store.sync();
    expect(drive.edits('b')).toEqual(store.all().b);
    expect(drive.writes()).toEqual(['put edits/b.json']);
    await store.sync();
    expect(drive.calls).toEqual([expect.stringMatching(/^list /)]);
  });

  test('two devices edit different fields offline: both edits stay, everywhere', async () => {
    const drive = new MemoryDrive();
    const a = device(drive).store;
    const b = device(drive).store;
    await a.change('b', title('T'));
    await b.change('b', author('A'));
    for (const s of [a, b, a]) await s.sync();
    expect(a.all().b).toMatchObject({ title: { value: 'T' }, author: { value: 'A' } });
    expect(b.all()).toEqual(a.all());
    expect(drive.edits('b')).toEqual(a.all().b);
  });

  test('two devices edit the same field offline: the later one wins, whoever syncs first', async () => {
    for (const laterFirst of [false, true]) {
      const drive = new MemoryDrive();
      const a = device(drive).store;
      const b = device(drive).store;
      await a.change('b', title('Earlier'));
      await b.change('b', title('Later'));
      for (const s of laterFirst ? [b, a, b] : [a, b, a]) await s.sync();
      expect(a.all().b!.title).toMatchObject({ value: 'Later' });
      expect(b.all()).toEqual(a.all());
      expect(drive.edits('b')).toEqual(a.all().b);
    }
  });

  test('two devices write at the same moment: the next syncs put the lost part back', async () => {
    const drive = new MemoryDrive();
    const a = device(drive).store;
    const b = device(drive).store;
    await a.change('b', title('T'));
    await b.change('b', author('A'));
    const { until, open } = gate();
    drive.paused.set('put edits/', until);
    const both = [a.sync(), b.sync()];
    await vi.waitFor(() => expect(drive.calls.filter((c) => c === 'put edits/b.json')).toHaveLength(2));
    open();
    await Promise.all(both);
    expect(Object.keys(drive.edits('b'))).not.toEqual(expect.arrayContaining(['title', 'author']));

    await a.sync();
    await b.sync();
    expect(drive.edits('b')).toMatchObject({ title: { value: 'T' }, author: { value: 'A' } });
  });

  test('a lost part whose repair fails is put back by a later sync, also after a restart', async () => {
    const drive = new MemoryDrive();
    const { store, local } = device(drive);
    await store.change('b', title('T'));
    await store.sync();
    drive.write('edits/b.json', JSON.stringify(changeEdits(undefined, 'b', author('A'), now())));
    drive.failing.add('put ');
    await store.sync();
    warned(/could not send the edits of b/);
    drive.failing.clear();
    await device(drive, local).store.sync();
    expect(drive.edits('b')).toMatchObject({ title: { value: 'T' }, author: { value: 'A' } });
  });

  test('a change made while its file is written stays unsent and goes with the queued run', async () => {
    const drive = new MemoryDrive();
    const { store, local } = device(drive);
    await store.change('b', title('T'));
    const { until, open } = gate();
    drive.paused.set('put edits/', until);
    const first = store.sync();
    await vi.waitFor(() => expect(drive.calls).toContain('put edits/b.json'));
    await store.change('b', author('A'));
    const second = store.sync();
    expect(store.sync()).toBe(second); // one more run, not two
    open();
    await first;
    expect(local.map.get('bard-edits/b')).toMatchObject({ unsent: true });
    await second;
    expect(drive.edits('b')).toMatchObject({ title: { value: 'T' }, author: { value: 'A' } });
    expect(drive.writes()).toEqual(['put edits/b.json', 'put edits/b.json']);
    expect(local.map.get('bard-edits/b')).toMatchObject({ unsent: false });
  });

  test('a change made while Drive is read is not lost', async () => {
    const drive = new MemoryDrive();
    drive.write('edits/b.json', JSON.stringify(changeEdits(undefined, 'b', author('A'), now())));
    const { store } = device(drive);
    const { until, open } = gate();
    drive.paused.set('get ', until);
    const run = store.sync();
    await vi.waitFor(() => expect(drive.calls).toContain('get edits/b.json'));
    await store.change('b', title('T'));
    open();
    await run;
    expect(drive.edits('b')).toMatchObject({ title: { value: 'T' }, author: { value: 'A' } });
  });

  test('edits already sent do not go to another account that has no file for the book', async () => {
    const drive = new MemoryDrive();
    const { store, local } = device(drive);
    await store.change('b', title('T'), image(1));
    await store.sync();
    const other = new MemoryDrive();
    const next = device(other, local).store;
    await next.sync();
    expect(other.writes()).toEqual([]);
    expect(next.all()).toEqual(store.all());
  });

  test('a repair that failed does not go to another account either', async () => {
    const drive = new MemoryDrive();
    const { store, local } = device(drive);
    await store.change('b', title('T'));
    await store.sync();
    drive.write('edits/b.json', JSON.stringify(changeEdits(undefined, 'b', author('A'), now())));
    drive.failing.add('put ');
    await store.sync();
    warned(/could not send the edits of b/);
    const other = new MemoryDrive();
    await device(other, local).store.sync();
    expect(other.writes()).toEqual([]);
  });

  test('an unreadable file is replaced only by a device with edits for the book', async () => {
    const foreign = JSON.stringify(changeEdits(undefined, 'other', title('X'), now()));
    for (const text of ['{', foreign]) {
      const drive = new MemoryDrive();
      const { store, local } = device(drive);
      await store.change('b', title('T'));
      await store.sync();
      drive.write('edits/b.json', text);
      drive.writes();

      const without = device(drive).store;
      await without.sync();
      expect(drive.writes()).toEqual([]);
      expect(without.all()).toEqual({});

      await device(drive, local).store.sync();
      expect(drive.edits('b')).toEqual(store.all().b);
    }
  });

  test('a file of a newer Bard is never written, nor its cover', async () => {
    const drive = new MemoryDrive();
    drive.write('edits/b.json', '{"schemaVersion":2}');
    const { store, local } = device(drive);
    await store.change('b', title('T'), image(1));
    await store.sync();
    await store.sync();
    expect(drive.writes()).toEqual([]);
    expect(local.map.get('bard-edits/b')).toMatchObject({ unsent: true });
  });

  test('one failing book does not stop the others and is sent at the next sync', async () => {
    const drive = new MemoryDrive();
    const { store } = device(drive);
    for (const id of ['a', 'b', 'c']) await store.change(id, title(id));
    drive.write('edits/c.json', JSON.stringify(changeEdits(undefined, 'c', author('C'), now())));
    drive.failing.add('put edits/a.json').add('get edits/c.json');
    await store.sync();
    warned(/could not (send the edits of a|read the edits of c)/);
    expect(drive.writes()).toEqual(['put edits/a.json', 'put edits/b.json']);
    drive.failing.clear();
    await store.sync();
    expect(drive.writes()).toEqual(['put edits/a.json', 'put edits/c.json']);
    expect(drive.edits('c')).toMatchObject({ title: { value: 'c' }, author: { value: 'C' } });
  });

  test('without a listing nothing is sent, nothing is lost and sync does not reject', async () => {
    const drive = new MemoryDrive();
    const { store } = device(drive);
    await store.change('b', title('T'));
    drive.failing.add('list ');
    await store.sync();
    warned(/sync failed/);
    expect(drive.writes()).toEqual([]);
    drive.failing.clear();
    await store.sync();
    expect(drive.writes()).toEqual(['put edits/b.json']);
  });

  test('sync does not reject when local storage fails', async () => {
    const drive = new MemoryDrive();
    drive.write('edits/b.json', JSON.stringify(changeEdits(undefined, 'b', title('T'), now())));
    const { store, local } = device(drive);
    local.failing = '';
    await store.sync();
    warned(/could not read the edits of b/);
    expect(store.all()).toEqual({});
    local.failing = null;
    await store.sync();
    expect(store.all().b!.title).toMatchObject({ value: 'T' });
  });

  test('a read that hangs is given up after 15 s and the rest goes on', async () => {
    vi.useFakeTimers();
    const drive = new MemoryDrive();
    drive.write('edits/a.json', JSON.stringify(changeEdits(undefined, 'a', title('A'), now())));
    const { store } = device(drive);
    await store.change('b', title('T'));
    const never = new Promise<void>(() => {});
    drive.paused.set('get ', never);
    let done = store.sync();
    await vi.advanceTimersByTimeAsync(15_000);
    await done;
    warned(/could not read the edits of a/);
    expect(drive.writes()).toEqual(['put edits/b.json']);

    drive.paused.set('list ', never);
    done = store.sync();
    await vi.advanceTimersByTimeAsync(15_000);
    await done;
    warned(/sync failed/);
  });
});

test('what an older Bard kept of the details, which it cannot read, is read again', async () => {
  const drive = new MemoryDrive();
  const id = detailsId('b1');
  const a = device(drive);
  await a.store.change(id, { genres: { value: ['Fantasy'] }, year: { value: null } });
  await a.store.sync();
  const { version } = drive.files.get(`edits/${id}.json`)!;

  const local = new MemoryKv();
  local.map.set(`bard-edits/${id}`, { edits: { schemaVersion: 1, bookId: id }, remoteVersion: version, unsent: false });
  drive.writes();
  const b = device(drive, local);
  await b.store.sync();
  expect(b.store.all()[id]).toMatchObject({ genres: { value: ['Fantasy'] }, year: { value: null } });
  expect(drive.writes()).toEqual([]);
});

describe('covers', () => {
  test('the image is uploaded before the record, once', async () => {
    const drive = new MemoryDrive();
    const { store } = device(drive);
    await store.change('b', title('T'), image(1, 2, 3));
    const name = coverOf(store.all().b);
    expect(name).toMatch(/^b-\d+\.jpg$/);
    await store.sync();
    expect(drive.writes()).toEqual([`put edit-covers/${name}`, 'put edits/b.json']);
    expect(drive.files.get(`edit-covers/${name}`)!.text).toBe(bytesToBase64(new Uint8Array([1, 2, 3])));

    await store.change('b', author('A'));
    await store.sync();
    await store.sync();
    expect(drive.writes()).toEqual(['put edits/b.json']);
  });

  test('when the upload fails the record waits, and both go after a restart', async () => {
    const drive = new MemoryDrive();
    const { store, local } = device(drive);
    await store.change('b', {}, image(1));
    const name = coverOf(store.all().b);
    drive.failing.add('put edit-covers/');
    await store.sync();
    warned(/could not send the edits of b/);
    expect(drive.writes()).toEqual([`put edit-covers/${name}`]);
    drive.failing.clear();
    await device(drive, local).store.sync();
    expect(drive.writes()).toEqual([`put edit-covers/${name}`, 'put edits/b.json']);
  });

  test('when only the record fails, the image is not uploaded again', async () => {
    const drive = new MemoryDrive();
    const { store } = device(drive);
    await store.change('b', {}, image(1));
    drive.failing.add('put edits/');
    await store.sync();
    warned(/could not send the edits of b/);
    drive.writes();
    drive.failing.clear();
    await store.sync();
    expect(drive.writes()).toEqual(['put edits/b.json']);
  });

  test('the old image goes after the new record is written, and a failed delete is ignored', async () => {
    for (const fails of [false, true]) {
      const drive = new MemoryDrive();
      const { store, local } = device(drive);
      await store.change('b', {}, image(1));
      await store.sync();
      const old = coverOf(store.all().b);
      drive.writes();
      drive.write('edit-covers/b-c-1.jpg', 'another book');
      if (fails) drive.failing.add('del ');

      await store.change('b', {}, image(2));
      const name = coverOf(store.all().b);
      expect(name).not.toBe(old);
      expect(localCovers(local)).toEqual([`bard-edit-covers/${name}`]);
      await store.sync();
      expect(drive.writes()).toEqual([`put edit-covers/${name}`, 'put edits/b.json', `del edit-covers/${old}`]);
      expect(local.map.get('bard-edits/b')).toMatchObject({ unsent: false });
      expect(drive.files.has('edit-covers/b-c-1.jpg')).toBe(true);
    }
  });

  test('the old image stays while the new record cannot be written', async () => {
    const drive = new MemoryDrive();
    const { store } = device(drive);
    await store.change('b', {}, image(1));
    await store.sync();
    const old = coverOf(store.all().b);
    await store.change('b', { cover: null });
    drive.failing.add('put edits/');
    await store.sync();
    warned(/could not send the edits of b/);
    expect(drive.files.has(`edit-covers/${old}`)).toBe(true);
    drive.failing.clear();
    await store.sync();
    expect(drive.files.has(`edit-covers/${old}`)).toBe(false);
  });

  test("another device's newer image, uploaded ahead of its record, is not deleted", async () => {
    const drive = new MemoryDrive();
    const a = device(drive).store;
    const b = device(drive).store;
    await a.change('b', {}, image(1));
    await b.change('b', {}, image(2));
    const newer = coverOf(b.all().b);
    drive.failing.add('put edits/');
    await b.sync();
    warned(/could not send the edits of b/);
    drive.failing.clear();
    await a.sync();
    expect(drive.files.has(`edit-covers/${newer}`)).toBe(true);
    await b.sync();
    await a.sync();
    expect(coverOf(a.all().b)).toBe(newer);
    expect(await bytesOf(await a.cover(newer))).toEqual([2]);
    expect([...drive.files.keys()].sort()).toEqual([`edit-covers/${newer}`, 'edits/b.json']);
  });

  test('a cover replaced while the first one uploads: the record goes with the new one', async () => {
    const drive = new MemoryDrive();
    const { store } = device(drive);
    await store.change('b', {}, image(1));
    const { until, open } = gate();
    drive.paused.set('put edit-covers/', until);
    const run = store.sync();
    await vi.waitFor(() => expect(drive.calls.some((c) => c.startsWith('put edit-covers/'))).toBe(true));
    await store.change('b', {}, image(2));
    open();
    await run;
    const name = coverOf(store.all().b);
    expect(coverOf(drive.edits('b'))).toBe(name);
    expect([...drive.files.keys()].sort()).toEqual([`edit-covers/${name}`, 'edits/b.json']);
  });

  test('two covers in the same millisecond, with a reset between, get different names', async () => {
    const store = new EditStore({ remote: new MemoryDrive(), local: new MemoryKv(), now: () => new Date(START) });
    await store.change('b', {}, image(1));
    const first = coverOf(store.all().b);
    await store.change('b', { cover: null });
    await store.change('b', {}, image(2));
    expect(coverOf(store.all().b)).not.toBe(first);
  });

  test('an image missing from Drive is uploaded again by a device that has it', async () => {
    const drive = new MemoryDrive();
    const { store } = device(drive);
    await store.change('b', {}, image(1));
    await store.sync();
    const file = `edit-covers/${coverOf(store.all().b)}`;
    drive.files.delete(file);
    drive.writes();
    await store.sync();
    expect(drive.writes()).toEqual([`put ${file}`]);
  });

  test('an image lost from this device does not hold back the other edits', async () => {
    const drive = new MemoryDrive();
    const { store, local } = device(drive);
    await store.change('b', title('T'), image(1));
    local.map.delete(localCovers(local)[0]!);
    await store.sync();
    expect(drive.writes()).toEqual(['put edits/b.json']);
  });

  test('cover() works offline here, and on another device once it was fetched', async () => {
    const drive = new MemoryDrive();
    const a = device(drive).store;
    await a.change('b', {}, image(1, 2));
    const name = coverOf(a.all().b);
    await a.sync();
    const b = device(drive).store;
    const fetched = await b.cover(name);
    expect(fetched!.type).toBe('image/jpeg');
    expect(await bytesOf(fetched)).toEqual([1, 2]);

    drive.failing.add('');
    expect(await bytesOf(await a.cover(name))).toEqual([1, 2]);
    expect(await bytesOf(await b.cover(name))).toEqual([1, 2]);
  });

  test('a missing or unreadable image is null and is tried again', async () => {
    const drive = new MemoryDrive();
    const { store, local } = device(drive);
    expect(await store.cover('b-1.jpg')).toBeNull();
    drive.write('edit-covers/b-1.jpg', '%%%');
    expect(await store.cover('b-1.jpg')).toBeNull();
    drive.write('edit-covers/b-1.jpg', bytesToBase64(new Uint8Array([7])));
    drive.failing.add('get ');
    expect(await store.cover('b-1.jpg')).toBeNull();
    drive.failing.clear();
    local.failing = 'bard-edit-covers/'; // shown even when it can't be kept
    expect(await bytesOf(await store.cover('b-1.jpg'))).toEqual([7]);
  });
});

/** Two stores on one local storage, both started before anything was saved. */
async function twoTabs(drive = new MemoryDrive()): Promise<{ drive: MemoryDrive; local: MemoryKv; one: EditStore; two: EditStore }> {
  const { store: one, local } = device(drive);
  const two = device(drive, local).store;
  await Promise.all([one.loadLocal(), two.loadLocal()]);
  return { drive, local, one, two };
}

describe('two tabs on one device', () => {
  test('offline changes of one book in both tabs stay and are sent after a restart', async () => {
    const { drive, local, one, two } = await twoTabs();
    await one.change('b', title('T'));
    const heard = vi.fn();
    two.onChange(heard);
    await two.change('b', author('A'));
    expect(two.all().b).toMatchObject({ title: { value: 'T' }, author: { value: 'A' } });
    expect(heard.mock.calls).toEqual([[['b']]]);
    await device(drive, local).store.sync();
    expect(drive.edits('b')).toMatchObject({ title: { value: 'T' }, author: { value: 'A' } });
  });

  test("a tab that fetches another device's change keeps and sends the other tab's", async () => {
    const { drive, local, one, two } = await twoTabs();
    await one.change('b', title('T'));
    drive.write('edits/b.json', JSON.stringify(changeEdits(undefined, 'b', author('A'), now())));
    drive.failing.add('put ');
    await two.sync();
    warned(/could not send the edits of b/);
    expect(local.map.get('bard-edits/b')).toMatchObject({ edits: { title: { value: 'T' }, author: { value: 'A' } }, unsent: true });
    drive.failing.clear();
    await device(drive, local).store.sync();
    expect(drive.edits('b')).toMatchObject({ title: { value: 'T' }, author: { value: 'A' } });
  });

  test('a change in the other tab while a file is read or written is kept and stays unsent', async () => {
    for (const call of ['get ', 'put ']) {
      const { drive, local, one, two } = await twoTabs();
      drive.write('edits/b.json', JSON.stringify(changeEdits(undefined, 'b', author('A'), now())));
      await two.change('b', { seriesIndex: { value: 3 } });
      const { until, open } = gate();
      drive.paused.set(call, until);
      const run = two.sync();
      await vi.waitFor(() => expect(drive.calls).toContain(`${call}edits/b.json`));
      await one.change('b', title('T'));
      if (call === 'get ') drive.failing.add('put ');
      open();
      await run;
      if (call === 'get ') warned(/could not send the edits of b/);
      expect(local.map.get('bard-edits/b')).toMatchObject({ edits: { title: { value: 'T' }, author: { value: 'A' } }, unsent: true });
      expect(two.all().b!.title).toMatchObject({ value: 'T' });
      drive.failing.clear();
      await device(drive, local).store.sync();
      expect(drive.edits('b')).toMatchObject({ title: { value: 'T' }, author: { value: 'A' }, seriesIndex: { value: 3 } });
    }
  });

  test("a book only the other tab knows is shown, reported and sent by this tab's sync", async () => {
    const { drive, one, two } = await twoTabs();
    await one.change('b', title('T'));
    const heard = vi.fn();
    two.onChange(heard);
    await two.sync();
    expect(heard.mock.calls).toEqual([[['b']]]);
    expect(two.all()).toEqual(one.all());
    expect(drive.edits('b')).toEqual(one.all().b);
    drive.writes();
    await one.sync(); // sees that it was sent
    expect(drive.writes()).toEqual([]);
  });

  test("a cover set in the other tab keeps its image, and a replaced one's goes", async () => {
    const { drive, local, one, two } = await twoTabs();
    await one.change('b', {}, image(1));
    await two.sync();
    await one.change('b', {}, image(2));
    const name = coverOf(one.all().b);
    await two.change('b', title('T'));
    expect(coverOf(two.all().b)).toBe(name);
    expect(localCovers(local)).toEqual([`bard-edit-covers/${name}`]);
    await two.sync();
    expect([...drive.files.keys()].sort()).toEqual([`edit-covers/${name}`, 'edits/b.json']);

    await one.change('b', {}, image(3));
    await two.change('b', {}, image(4));
    expect(localCovers(local)).toEqual([`bard-edit-covers/${coverOf(two.all().b)}`]);
  });

  test("the other tab's change to a book this tab has sent is sent by this tab's sync", async () => {
    const { drive, one, two } = await twoTabs();
    await one.change('b', title('T'));
    await two.sync();
    await one.change('b', author('A'));
    await two.sync();
    expect(drive.edits('b')).toEqual(one.all().b);
  });

  test('a stored unsent edit stays unsent when it is joined with one this tab has sent', async () => {
    const { drive, local, one } = await twoTabs();
    await one.change('b', title('T'));
    await one.sync();
    drive.files.clear();
    local.map.set('bard-edits/b', { edits: changeEdits(undefined, 'b', author('A'), now()), remoteVersion: null, unsent: true });
    await one.sync();
    expect(drive.edits('b')).toMatchObject({ title: { value: 'T' }, author: { value: 'A' } });
  });

  test('an edit the stored entry lost is put back from memory and compared with Drive again', async () => {
    const { drive, local, one } = await twoTabs();
    await one.change('b', title('T'));
    await one.sync();
    const version = drive.write('edits/b.json', JSON.stringify(changeEdits(undefined, 'b', author('A'), now())));
    local.map.set('bard-edits/b', { edits: drive.edits('b'), remoteVersion: version, unsent: false });
    await one.sync();
    expect(drive.edits('b')).toMatchObject({ title: { value: 'T' }, author: { value: 'A' } });
    expect(local.map.get('bard-edits/b')).toMatchObject({ edits: one.all().b, unsent: false });
  });
});

describe('onChange', () => {
  test('reports changes from here and from Drive, and is silent when nothing changed', async () => {
    const drive = new MemoryDrive();
    const a = device(drive).store;
    const b = device(drive).store;
    const heardA = vi.fn();
    const heardB = vi.fn();
    a.onChange(heardA);
    const stop = b.onChange(heardB);
    await a.change('x', title('X'));
    await a.change('y', title('Y'));
    expect(heardA.mock.calls).toEqual([[['x']], [['y']]]);
    await a.sync();
    await b.sync();
    expect(heardB).toHaveBeenCalledTimes(1);
    expect([...heardB.mock.calls[0]![0]].sort()).toEqual(['x', 'y']);
    await a.sync();
    await b.sync();
    expect(heardA).toHaveBeenCalledTimes(2);
    expect(heardB).toHaveBeenCalledTimes(1);
    stop();
    await b.change('x', title('Z'));
    expect(heardB).toHaveBeenCalledTimes(1);
  });

  test('changes from Drive are reported before uploads, which may take for ever', async () => {
    const drive = new MemoryDrive();
    drive.write('edits/x.json', JSON.stringify(changeEdits(undefined, 'x', title('X'), now())));
    const { store } = device(drive);
    await store.change('a', title('A'));
    const heard = vi.fn();
    store.onChange(heard);
    drive.paused.set('put ', new Promise(() => {}));
    void store.sync();
    await vi.waitFor(() => expect(heard).toHaveBeenCalledWith(['x']));
  });

  test('a listener that throws does not make a saved change look failed', async () => {
    const { store } = device(new MemoryDrive());
    store.onChange(() => {
      throw new Error('paint');
    });
    await store.change('b', title('T'));
    expect(store.all().b!.title).toMatchObject({ value: 'T' });
    warned(/a listener failed/);
  });
});

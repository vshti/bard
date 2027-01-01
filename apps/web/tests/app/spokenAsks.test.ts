// @vitest-environment jsdom
/** A phone asks for the text of an audiobook, and the PC writes it. */
import { get, writable } from 'svelte/store';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Writer, WriterStep } from '../../src/app/spoken';
import { createSpokenAsks, type SpokenAsks } from '../../src/app/spokenAsks';
import type { AppDataStore } from '../../src/core/sync/syncEngine';
import type { Library } from '../../src/core/types';
import type { ScribeTrouble } from '../../src/platform/types';
import { Kv } from '../fakes/kv';

class Drive implements AppDataStore {
  readonly files = new Map<string, { text: string; version: string }>();
  private n = 0;
  get = async (name: string) => this.files.get(name) ?? null;
  put = vi.fn(async (name: string, text: string) => {
    this.files.set(name, { text, version: String(++this.n) });
    return { version: String(this.n) };
  });
  del = async (name: string) => void this.files.delete(name);
  list = async (prefix: string) => [...this.files].filter(([n]) => n.startsWith(prefix)).map(([name, { version }]) => ({ name, version }));
}
/** Does nothing by itself: the test says what it is at. */
function fakeWriter() {
  const queue = writable<string[]>([]);
  const step = writable<WriterStep>({ is: 'rest' });
  const failed = writable<Record<string, ScribeTrouble>>({});
  const add = vi.fn(async (id: string) => {
    failed.update(({ [id]: _, ...f }) => f);
    queue.update((q) => [...q, id]);
  });
  const drop = vi.fn(async (id: string) => queue.update((q) => q.filter((other) => other !== id)));
  return { queue, step, failed, add, drop };
}

let drive: Drive;
let online: boolean;
let clock: number;
let whole: Set<string>;
const made: SpokenAsks[] = [];
const library = writable({ books: { b: {}, c: {} } } as unknown as Library);
function device(name: string, writer?: ReturnType<typeof fakeWriter>, local = new Kv()): SpokenAsks {
  const asks = createSpokenAsks({ local, remote: drive, hasDrive: () => online, now: () => new Date(clock), device: { id: name, name }, library, isWhole: async (id) => whole.has(id), writer: writer as unknown as Writer | undefined });
  made.push(asks);
  return asks;
}
const answer = (asks: SpokenAsks, id = 'b') => get(asks.all)[id]?.answer;
const there = (): string[] => [...drive.files.keys()];

beforeEach(() => {
  drive = new Drive();
  online = true;
  clock = Date.parse('2027-01-01T12:00:00Z');
  whole = new Set();
});
afterEach(() => made.splice(0).forEach((a) => a.stop()));

it('the PC takes it on, says how far it is, and the wish goes once the text is there', async () => {
  const phone = device('Phone');
  const w = fakeWriter();
  const pc = device('PC', w);
  await phone.ask('b');
  expect(get(phone.all).b).toMatchObject({ answer: null });
  await vi.waitFor(() => expect(there()).toEqual(['transcript-asks/b.json']));
  await pc.sync();
  expect(w.add).toHaveBeenCalledExactlyOnceWith('b');
  await phone.sync();
  expect(answer(phone)).toMatchObject({ device: 'PC', part: null });

  w.step.set({ is: 'writing', bookId: 'b', part: 0.456, leftMs: null });
  await pc.sync();
  await phone.sync();
  expect(answer(phone)!.part).toBe(0.45);
  const puts = drive.put.mock.calls.length;
  await pc.sync();
  expect(drive.put.mock.calls).toHaveLength(puts); // nothing new to say

  whole.add('b');
  w.queue.set([]);
  await vi.waitFor(() => expect(there()).toEqual([]));
  await phone.sync();
  await phone.sync();
  expect(get(phone.all)).toEqual({});
  expect(w.add).toHaveBeenCalledOnce();
});

it('called off on the phone, the PC stops', async () => {
  const phone = device('Phone');
  const w = fakeWriter();
  const pc = device('PC', w);
  await phone.ask('b');
  await phone.sync();
  await vi.waitFor(() => expect(there()).toHaveLength(1));
  await pc.sync();
  await phone.cancel('b');
  expect(get(phone.all)).toEqual({});
  await vi.waitFor(() => expect(there()).toEqual([]));
  w.step.set({ is: 'writing', bookId: 'b', part: 0.5, leftMs: null });
  await pc.sync();
  expect(there()).toEqual([]); // and no answer brings it back
  expect(w.drop).not.toHaveBeenCalled(); // Drive's list may be late
  await pc.sync();
  expect(w.drop).toHaveBeenCalledExactlyOnceWith('b');
  expect(there()).toEqual([]);
});

it('stopped at the PC, it does not begin again by itself', async () => {
  const phone = device('Phone');
  const w = fakeWriter();
  const pc = device('PC', w);
  await phone.ask('b');
  await vi.waitFor(() => expect(there()).toHaveLength(1));
  await pc.sync();
  await w.drop('b');
  await vi.waitFor(() => expect(there()).toEqual([]));
  await pc.sync();
  expect(w.add).toHaveBeenCalledOnce();
});

it('says why it could not be done, also after a restart of the PC, and can be asked again', async () => {
  const phone = device('Phone');
  const w = fakeWriter();
  const local = new Kv();
  const pc = device('PC', w, local);
  await phone.ask('b');
  await vi.waitFor(() => expect(there()).toHaveLength(1));
  await pc.sync();
  w.failed.set({ b: 'unknown' });
  w.queue.set([]);
  await vi.waitFor(async () => {
    await phone.sync();
    expect(answer(phone)).toMatchObject({ why: 'unknown', isOver: true });
  });
  pc.stop();
  const fresh = fakeWriter();
  const later = device('PC', fresh, local);
  await later.sync();
  expect(fresh.add).not.toHaveBeenCalled();
  expect(there()).toHaveLength(1);

  clock += 60_000;
  await phone.ask('b');
  await phone.sync();
  await vi.waitFor(async () => {
    await later.sync();
    expect(fresh.add).toHaveBeenCalledOnce();
  });
});

it('without a connection it waits on the phone, and a second PC leaves it to the first', async () => {
  online = false;
  const local = new Kv();
  await device('Phone', undefined, local).ask('b');
  expect(there()).toEqual([]);
  online = true;
  await device('Phone', undefined, local).sync();
  expect(there()).toHaveLength(1);
  const [one, two] = [fakeWriter(), fakeWriter()];
  await device('PC', one).sync();
  const other = device('Laptop', two);
  await other.sync();
  expect([one.add.mock.calls.length, two.add.mock.calls.length]).toEqual([1, 0]);
  clock += 2 * 3_600_000;
  await other.sync();
  expect(two.add).toHaveBeenCalledOnce();
});

it('a book that the PC does not know stays asked for', async () => {
  const phone = device('Phone');
  const w = fakeWriter();
  await phone.ask('elsewhere');
  await vi.waitFor(() => expect(there()).toHaveLength(1));
  await device('PC', w).sync();
  expect(w.add).not.toHaveBeenCalled();
  expect(there()).toHaveLength(1);
});

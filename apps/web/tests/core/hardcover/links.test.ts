/** Plan 5: what is known of each book, on this device and in Drive. */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { changeLink, fieldOf, mergeLinks, parseLink } from '../../../src/core/hardcover/records';
import { LinkStore } from '../../../src/core/hardcover/linkStore';
import { READ, READING, type Match } from '../../../src/core/hardcover/types';
import { Kv } from '../../fakes/kv';

const T = (s: number): Date => new Date(Date.UTC(2026, 11, 30, 10, 0, s));
const match: Match = { id: 101, title: 'M', slug: 'm', edition: { id: 5, format: 'audio', seconds: 10 } };

class Drive {
  readonly files = new Map<string, { text: string; version: string }>();
  puts = 0;
  offline = false;
  private n = 0;
  private check(): void {
    if (this.offline) throw new TypeError('Failed to fetch');
  }
  write(name: string, text: string): { version: string } {
    const version = `v${++this.n}`;
    this.files.set(name, { text, version });
    return { version };
  }
  get = async (name: string) => (this.check(), this.files.get(name) ?? null);
  put = async (name: string, text: string) => (this.check(), this.puts++, this.write(name, text));
  del = async () => {};
  list = async (prefix: string) => (this.check(), [...this.files].filter(([n]) => n.startsWith(prefix)).map(([name, { version }]) => ({ name, version })));
}

describe('a record', () => {
  test('reads back what was put in, and what is damaged as nothing', () => {
    const link = changeLink(undefined, 'b', { match, shelf: { status: READING, startedOn: '2026-12-20' }, sending: false, sent: { fraction: 0.5 } }, T(0));
    const back = parseLink(JSON.stringify(link));
    if (!back || back === 'newer') throw new Error('unreadable');
    expect(fieldOf(back, 'match')).toEqual(match);
    expect(fieldOf(back, 'shelf')).toEqual({ status: READING, startedOn: '2026-12-20' });
    expect(fieldOf(back, 'sending')).toBe(false);
    expect(fieldOf(back, 'todo')).toBeUndefined();
    const bad = parseLink(JSON.stringify({ schemaVersion: 1, bookId: 'b', fields: { match: { at: T(0), value: { id: 'x' } }, shelf: { at: 'never', value: 1 }, sent: { at: T(0), value: { fraction: 7 } } } }));
    expect(bad && bad !== 'newer' && [fieldOf(bad, 'match'), fieldOf(bad, 'shelf'), fieldOf(bad, 'sent')]).toEqual([null, undefined, null]);
    expect(parseLink('{')).toBeNull();
    expect(parseLink('{"schemaVersion":2}')).toBe('newer');
  });

  test('of two the newer change of each field counts, in either order, and an unknown field stays', () => {
    const base = changeLink(undefined, 'b', { match }, T(0));
    const a = changeLink(base, 'b', { shelf: { status: READING } }, T(5));
    const b = changeLink(changeLink(base, 'b', { shelf: { status: READ } }, T(3)), 'b', { sending: false }, T(4));
    b.fields.future = { at: T(1).toISOString(), value: { x: 1 } };
    expect(mergeLinks(a, b)).toEqual(mergeLinks(b, a));
    const both = mergeLinks(a, b);
    expect(fieldOf(both, 'shelf')?.status).toBe(READING);
    expect(fieldOf(both, 'sending')).toBe(false);
    expect(both.fields.future?.value).toEqual({ x: 1 });
  });

  test('a change counts also with a slow clock', () => {
    const a = changeLink(undefined, 'b', { sending: true }, T(50));
    expect(fieldOf(mergeLinks(a, changeLink(a, 'b', { sending: false }, T(0))), 'sending')).toBe(false);
  });
});

describe('the store', () => {
  let drive: Drive;
  let clock: number;
  const device = (local = new Kv()) => ({ local, store: new LinkStore({ remote: drive, local, now: () => T(++clock) }) });
  beforeEach(() => {
    drive = new Drive();
    clock = 0;
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  test('keeps a change without Drive, and sends it later, once', async () => {
    drive.offline = true;
    const { store, local } = device();
    await store.change('b', { match });
    await store.sync();
    drive.offline = false;
    const again = device(local).store;
    await again.sync();
    await again.sync();
    expect(drive.puts).toBe(1);
    expect(fieldOf(again.get('b'), 'match')).toEqual(match);
  });

  test('two devices end up with the same', async () => {
    const [a, b] = [device().store, device().store];
    await a.change('b', { match });
    await a.sync();
    await b.sync();
    await b.change('b', { shelf: { status: READ } });
    await a.change('b', { sending: false });
    await a.sync();
    await b.sync();
    await a.sync();
    expect(a.get('b')).toEqual(b.get('b'));
    expect(fieldOf(a.get('b'), 'shelf')?.status).toBe(READ);
    expect(fieldOf(a.get('b'), 'sending')).toBe(false);
  });

  test("a second tab's change is not lost", async () => {
    const { store, local } = device();
    const tab = device(local).store;
    await Promise.all([store.load(), tab.load()]);
    await store.change('b', { match });
    await tab.change('b', { sending: false });
    expect(fieldOf(tab.get('b'), 'match')).toEqual(match);
  });

  test("a newer Bard's file is left as it is", async () => {
    drive.write('hardcover/b.json', '{"schemaVersion":2}');
    const { store } = device();
    await store.change('b', { match });
    await store.sync();
    expect(drive.files.get('hardcover/b.json')!.text).toBe('{"schemaVersion":2}');
  });
});

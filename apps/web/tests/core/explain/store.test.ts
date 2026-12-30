/** Plan 8: what was explained, on this device and in Drive. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mergeExplained, nothingExplained, parseExplained, type Explained, type Talk } from '../../../src/core/explain/records';
import { ExplainStore } from '../../../src/core/explain/store';
import type { AppDataStore } from '../../../src/core/sync/syncEngine';
import { Kv } from '../../fakes/kv';

const talk = (at: string, turns: Talk['turns']): Talk => ({ sentence: 'He left.', place: { chapter: 1, unit: 5 }, turns, changedAt: at });
const turn = (question: string | null, at: string, text: string | null = 'Because.') => ({ question, at, answer: text === null ? null : { text } });
const having = (change: Partial<Explained>): Explained => ({ ...nothingExplained('b'), ...change });

describe('two devices', () => {
  const a = having({ notes: { '0-9': { full: 'A', brief: 'a' } }, talks: { x: talk('2', [turn(null, '1'), turn('Who?', '2')]) } });
  const b = having({ notes: { '9-20': { full: 'B', brief: 'b' } }, talks: { x: talk('3', [turn(null, '1'), turn('Why?', '3')]), y: talk('1', [turn(null, '1')]) } });
  it('lose nothing, whoever comes first', () => {
    const both = mergeExplained(a, b);
    expect(both).toEqual(mergeExplained(b, a));
    expect(Object.keys(both.notes)).toEqual(['0-9', '9-20']);
    expect(both.talks.x!.turns.map((t) => t.question)).toEqual([null, 'Who?', 'Why?']);
    expect(both.talks.y).toBeDefined();
  });
  it('an answer is never replaced by its question, and one explanation of a sentence is enough', () => {
    const open = having({ talks: { x: talk('9', [turn(null, '4', null), turn('Who?', '2', null)]) } });
    expect(mergeExplained(a, open).talks.x!.turns).toEqual(a.talks.x!.turns);
  });
});

it('leaves out what it does not understand', () => {
  const text = JSON.stringify({ ...having({}), notes: { a: { full: 1 }, b: { full: 'x', brief: 'y' } }, talks: { a: {}, b: talk('1', [turn(null, '1')]), c: talk('1', [{ question: 1 } as never]) } });
  const read = parseExplained(text, 'b') as Explained;
  expect([Object.keys(read.notes), Object.keys(read.talks)]).toEqual([['b'], ['b']]);
  expect(parseExplained(text, 'another')).toBeNull();
  expect(parseExplained('{', 'b')).toBeNull();
  expect(parseExplained('{"schemaVersion":2}', 'b')).toBe('newer');
});

describe('Drive', () => {
  let files: Map<string, string>;
  let puts: number;
  let remote: AppDataStore;
  beforeEach(() => {
    files = new Map();
    puts = 0;
    remote = {
      get: async (name) => (files.has(name) ? { text: files.get(name)!, version: '1' } : null),
      put: async (name, text) => (puts++, files.set(name, text), { version: '1' }),
      del: async () => {},
      list: async () => [],
    };
  });
  const NAME = 'explain/b.json';
  const add = (store: ExplainStore, id: string) => store.change('b', (all) => ({ ...all, talks: { ...all.talks, [id]: talk('1', [turn(null, '1')]) } }));

  it('brings two devices together, and is written only when there is news', async () => {
    const [one, two] = [new ExplainStore({ remote, local: new Kv() }), new ExplainStore({ remote, local: new Kv() })];
    await one.sync('b');
    expect(puts).toBe(0);
    await add(one, 'x');
    await add(two, 'y');
    await one.sync('b');
    await two.sync('b');
    await one.sync('b');
    expect(Object.keys((await one.read('b')).talks)).toEqual(['x', 'y']);
    expect(puts).toBe(2);
    expect(JSON.parse(files.get(NAME)!)).toEqual(await two.read('b'));
  });
  it('two devices that write at the same time both stay in Drive', async () => {
    const [one, two] = [new ExplainStore({ remote, local: new Kv() }), new ExplainStore({ remote, local: new Kv() })];
    await add(one, 'x');
    await add(two, 'y');
    await Promise.all([one.sync('b'), two.sync('b')]);
    expect(Object.keys((JSON.parse(files.get(NAME)!) as Explained).talks)).toEqual(['x', 'y']);
  });
  it('leaves what a newer Bard wrote', async () => {
    files.set(NAME, '{"schemaVersion":2}');
    const store = new ExplainStore({ remote, local: new Kv() });
    await add(store, 'x');
    await store.sync('b');
    expect(files.get(NAME)).toBe('{"schemaVersion":2}');
  });
  it('two tabs lose nothing', async () => {
    const local = new Kv();
    let line: Promise<unknown> = Promise.resolve();
    vi.stubGlobal('navigator', { locks: { request: (_: string, fn: () => Promise<unknown>) => (line = line.then(fn)) } });
    await Promise.all([add(new ExplainStore({ remote, local }), 'x'), add(new ExplainStore({ remote, local }), 'y')]);
    vi.unstubAllGlobals();
    expect(Object.keys((await new ExplainStore({ remote, local }).read('b')).talks)).toEqual(['x', 'y']);
  });
});

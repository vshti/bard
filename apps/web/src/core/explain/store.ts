/**
 * Plan 8: the records of `records.ts`, on this device and in Drive. Local keys, outside what Clear cache removes:
 * `bard-explain/<bookId>`. Every write starts from what is stored, as another tab may have written it.
 */
import type { KeyValueStore } from '../../platform/types';
import { inTime } from '../drive/timeLimit';
import type { AppDataStore } from '../sync/syncEngine';
import { mergeExplained, nothingExplained, parseExplained, type Explained } from './records';

const LOCAL = 'bard-explain/';
const READ_LIMIT_MS = 15_000;
const WRITE_LIMIT_MS = 60_000;
/** Two devices that write at once: whoever comes last sees what is missing. */
const ROUNDS = 3;
/** For one book, in all tabs. */
const alone = <T>(bookId: string, fn: () => Promise<T>): Promise<T> =>
  globalThis.navigator?.locks ? (navigator.locks.request(LOCAL + bookId, fn) as Promise<T>) : fn();
const same = (a: Explained, b: Explained): boolean => JSON.stringify(mergeExplained(a, a)) === JSON.stringify(mergeExplained(b, b));

export class ExplainStore {
  private readonly writing = new Map<string, Promise<unknown>>();
  private readonly running = new Map<string, Promise<void>>();
  /** What this device had no room for: it counts until Bard is closed. */
  private readonly unkept = new Map<string, Explained>();

  constructor(private readonly deps: { remote: AppDataStore; local: KeyValueStore }) {}

  /** Rejects for a newer Bard's, or when storage can't be read. */
  read(bookId: string): Promise<Explained> {
    return this.change(bookId, (all) => all);
  }

  /** One at a time per book. Resolves once it is stored here, as far as this device can. */
  change(bookId: string, change: (all: Explained) => Explained): Promise<Explained> {
    const run = (this.writing.get(bookId) ?? Promise.resolve()).then(() => alone(bookId, async () => {
      const stored = parseExplained(JSON.stringify((await this.deps.local.get<unknown>(LOCAL + bookId)) ?? null), bookId);
      if (stored === 'newer') throw new Error('A newer Bard stored what was explained.');
      const unkept = this.unkept.get(bookId);
      const old = unkept ? mergeExplained(unkept, stored ?? nothingExplained(bookId)) : (stored ?? nothingExplained(bookId));
      const next = change(old);
      if (next === old) return next;
      try {
        await this.deps.local.set(LOCAL + bookId, next);
        this.unkept.delete(bookId);
      } catch (err) {
        console.warn('bard explain: could not store it on this device:', err);
        this.unkept.set(bookId, next);
      }
      return next;
    }));
    this.writing.set(bookId, run.catch(() => {}));
    return run;
  }

  /** Exchanges with Drive, one after another. Rejects when that fails: what is here waits for the next time. */
  sync(bookId: string): Promise<void> {
    const run = (this.running.get(bookId) ?? Promise.resolve()).catch(() => {}).then(() => this.exchange(bookId));
    this.running.set(bookId, run.catch(() => {}));
    return run;
  }

  private async exchange(bookId: string): Promise<void> {
    const name = `explain/${bookId}.json`;
    for (let round = 0; round < ROUNDS; round++) {
      const file = await inTime(() => this.deps.remote.get(name), READ_LIMIT_MS);
      const theirs = file && parseExplained(file.text, bookId);
      if (theirs === 'newer') return;
      const all = await this.change(bookId, (mine) => {
        if (!theirs) return mine;
        const both = mergeExplained(mine, theirs);
        return same(both, mine) ? mine : both;
      });
      if (theirs ? same(all, theirs) : Object.keys(all.notes).length + Object.keys(all.talks).length === 0) return;
      // One that arrives late does no harm: it is looked at again when the book is opened the next time.
      await inTime(() => this.deps.remote.put(name, JSON.stringify(all)), WRITE_LIMIT_MS);
    }
  }
}

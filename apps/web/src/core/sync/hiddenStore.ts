/**
 * The hidden books (`core/library/hidden.ts`), on this device and in Drive. Drive's list is the one that counts;
 * a device adds to it what was changed there, until it has seen that in Drive: another device may have written over it.
 * The rest is not sent again, as it may be the list of someone who was signed in here before. Another tab may use the
 * same storage, so every write starts from what is stored.
 *
 * Local key, outside what Clear cache removes: `bard-hidden`.
 */
import type { KeyValueStore } from '../../platform/types';
import { changeHidden, hiddenIds, mergeHidden, NONE_HIDDEN, parseHidden, type HiddenBooks } from '../library/hidden';
import type { AppDataStore } from './syncEngine';

const FILE = 'hidden.json';
const LOCAL = 'bard-hidden';
const READ_LIMIT_MS = 15_000;

interface Stored {
  all: HiddenBooks;
  /** Changed here, and not seen in Drive yet. */
  unseen: string[];
}

/** Null: nothing that can be read. */
function parseStored(raw: unknown): Stored | 'newer' | null {
  const all = parseHidden(JSON.stringify(raw ?? null));
  if (all === null || all === 'newer') return all;
  const ids = (raw as { unseen?: unknown }).unseen;
  return { all, unseen: Array.isArray(ids) ? ids.filter((id) => typeof id === 'string' && Object.hasOwn(all.books, id)) : [] };
}

const same = (a: HiddenBooks, b: HiddenBooks): boolean => JSON.stringify(a) === JSON.stringify(b);

function inTime<T>(answer: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Drive did not answer in time')), READ_LIMIT_MS);
    answer.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

export class HiddenStore {
  private known: HiddenBooks = NONE_HIDDEN;
  private readonly listeners = new Set<(ids: Set<string>) => void>();
  private writing: Promise<unknown> = Promise.resolve();
  private running: Promise<void> | null = null;
  private queued: Promise<void> | null = null;

  constructor(private readonly deps: { remote: AppDataStore; local: KeyValueStore; now?: () => Date }) {}

  /** Called with all that are hidden, whenever that changed. */
  onChange(fn: (ids: Set<string>) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Reads what this device has. Rejects when storage fails. */
  async load(): Promise<void> {
    await this.locally((stored) => stored);
  }

  /** Resolves once it is stored here. Rejects, with nothing changed, when it can't be, or a newer Bard's is there. */
  async change(bookIds: string[], hidden: boolean): Promise<void> {
    await this.locally(({ all, unseen }) => {
      const next = changeHidden(all, bookIds, hidden, this.deps.now?.() ?? new Date());
      return { all: next, unseen: [...new Set([...unseen, ...bookIds.filter((id) => next.books[id] !== all.books[id])])] };
    });
  }

  /** One write at a time; `next` gets what is stored. Never waits for Drive. */
  private locally(next: (stored: Stored) => Stored): Promise<HiddenBooks> {
    const run = this.writing.then(async () => {
      const raw = await this.deps.local.get<unknown>(LOCAL);
      const stored = parseStored(raw);
      if (stored === 'newer') throw new Error('A newer Bard stored the hidden books.');
      const { all, unseen } = next(stored ?? { all: NONE_HIDDEN, unseen: [] });
      if (!same(all, stored?.all ?? NONE_HIDDEN) || unseen.join() !== (stored?.unseen ?? []).join()) await this.deps.local.set(LOCAL, { ...all, unseen });
      const isNews = !same(all, this.known);
      this.known = all;
      if (isNews) for (const fn of [...this.listeners]) fn(hiddenIds(all));
      return all;
    });
    this.writing = run.catch(() => {});
    return run;
  }

  /** Exchanges with Drive. One at a time; a call during a run queues one more. Never rejects: the next one tries again. */
  sync(): Promise<void> {
    if (this.queued) return this.queued;
    if (!this.running) return this.begin();
    this.queued = this.running.then(() => {
      this.queued = null;
      return this.begin();
    });
    return this.queued;
  }

  private begin(): Promise<void> {
    this.running = this.run()
      .catch((e: unknown) => console.warn('bard hidden: could not exchange with Drive:', e))
      .finally(() => (this.running = null));
    return this.running;
  }

  private async run(): Promise<void> {
    const file = await inTime(this.deps.remote.get(FILE));
    const theirs = file ? parseHidden(file.text) : NONE_HIDDEN;
    if (theirs === 'newer') return;
    const all = await this.locally(({ all: mine, unseen }) => {
      if (!theirs) return { all: mine, unseen: Object.keys(mine.books) }; // unreadable: this device's list takes its place
      const own = Object.fromEntries(unseen.map((id) => [id, mine.books[id]!]));
      const both = mergeHidden({ schemaVersion: 1, books: own }, theirs);
      return { all: both, unseen: unseen.filter((id) => JSON.stringify(both.books[id]) !== JSON.stringify(theirs.books[id])) };
    });
    // Hidden on this device meanwhile: that asks for a sync of its own.
    if (!theirs || !same(all, theirs)) await this.deps.remote.put(FILE, JSON.stringify(all));
  }
}

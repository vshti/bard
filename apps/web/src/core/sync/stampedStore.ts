/**
 * A list by book id whose entries carry their time, on this device and in one file in Drive. Drive's list is the one
 * that counts; a device adds to it what was changed there, until it has seen that in Drive: another device may have
 * written over it. The rest is not sent again, as it may be the list of someone who was signed in here before. Another
 * tab may use the same storage, so every write starts from what is stored.
 */
import type { KeyValueStore } from '../../platform/types';
import type { AppDataStore } from './syncEngine';

const READ_LIMIT_MS = 15_000;

export interface StampedList {
  schemaVersion: 1;
  books: Record<string, unknown>;
}

export interface ListKind<L extends StampedList> {
  /** For messages: "the hidden books". */
  what: string;
  /** In Drive. */
  file: string;
  /** On this device: a key that Clear cache leaves alone. */
  local: string;
  none: L;
  /** Null: unreadable. `'newer'`: a newer Bard's. Equal lists must come out as equal text. */
  parse(text: string): L | 'newer' | null;
  merge(a: L, b: L): L;
}

export interface StoreDeps {
  remote: AppDataStore;
  local: KeyValueStore;
  now?: () => Date;
}

interface Stored<L> {
  all: L;
  /** Changed here, and not seen in Drive yet. */
  unseen: string[];
}

const same = (a: StampedList, b: StampedList): boolean => JSON.stringify(a) === JSON.stringify(b);

function inTime<T>(answer: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Drive did not answer in time')), READ_LIMIT_MS);
    answer.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

export class StampedStore<L extends StampedList> {
  private known: L;
  private readonly watchers = new Set<(all: L) => void>();
  private writing: Promise<unknown> = Promise.resolve();
  private running: Promise<void> | null = null;
  private queued: Promise<void> | null = null;

  constructor(
    private readonly kind: ListKind<L>,
    protected readonly deps: StoreDeps,
  ) {
    this.known = kind.none;
  }

  /** Called with the whole list, whenever it changed. */
  watch(fn: (all: L) => void): () => void {
    this.watchers.add(fn);
    return () => this.watchers.delete(fn);
  }

  /** Reads what this device has. Rejects when storage fails. */
  async load(): Promise<void> {
    await this.locally((stored) => stored);
  }

  /**
   * Resolves once it is stored here. Rejects, with nothing changed, when it can't be, or a newer Bard's is there.
   * `bookIds`: those that `change` may change; null: any.
   */
  protected async edit(bookIds: string[] | null, change: (all: L, now: Date) => L): Promise<void> {
    await this.locally(({ all, unseen }) => {
      const next = change(all, this.deps.now?.() ?? new Date());
      const changed = (bookIds ?? Object.keys(next.books)).filter((id) => JSON.stringify(next.books[id]) !== JSON.stringify(all.books[id]));
      return { all: next, unseen: [...new Set([...unseen, ...changed])] };
    });
  }

  /** Null: nothing that can be read. */
  private parseStored(raw: unknown): Stored<L> | 'newer' | null {
    const all = this.kind.parse(JSON.stringify(raw ?? null));
    if (all === null || all === 'newer') return all;
    const ids = (raw as { unseen?: unknown }).unseen;
    return { all, unseen: Array.isArray(ids) ? ids.filter((id) => typeof id === 'string' && Object.hasOwn(all.books, id)) : [] };
  }

  /** One write at a time; `next` gets what is stored. Never waits for Drive. */
  private locally(next: (stored: Stored<L>) => Stored<L>): Promise<L> {
    const { local, none, what } = this.kind;
    const run = this.writing.then(async () => {
      const stored = this.parseStored(await this.deps.local.get<unknown>(local));
      if (stored === 'newer') throw new Error(`A newer Bard stored ${what}.`);
      const { all, unseen } = next(stored ?? { all: none, unseen: [] });
      if (!same(all, stored?.all ?? none) || unseen.join() !== (stored?.unseen ?? []).join()) await this.deps.local.set(local, { ...all, unseen });
      const isNews = !same(all, this.known);
      this.known = all;
      if (isNews) for (const fn of [...this.watchers]) fn(all);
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
      .catch((e: unknown) => console.warn(`bard: could not exchange ${this.kind.what} with Drive:`, e))
      .finally(() => (this.running = null));
    return this.running;
  }

  private async run(): Promise<void> {
    const { file: name, none, parse, merge } = this.kind;
    const file = await inTime(this.deps.remote.get(name));
    const theirs = file ? parse(file.text) : none;
    if (theirs === 'newer') return;
    const all = await this.locally(({ all: mine, unseen }) => {
      if (!theirs) return { all: mine, unseen: Object.keys(mine.books) }; // unreadable: this device's list takes its place
      const own = { ...none, books: Object.fromEntries(unseen.map((id) => [id, mine.books[id]])) };
      const both = merge(own, theirs);
      return { all: both, unseen: unseen.filter((id) => JSON.stringify(both.books[id]) !== JSON.stringify(theirs.books[id])) };
    });
    // Changed on this device meanwhile: that asks for a sync of its own.
    if (!theirs || !same(all, theirs)) await this.deps.remote.put(name, JSON.stringify(all));
  }
}

/**
 * Plan 5: the records of `records.ts`, on this device and in Drive. As with the book edits, another tab may write the
 * same storage: every write starts from what is stored, joined with what this tab knows.
 *
 * Local keys, outside what Clear cache removes: `bard-hardcover/<bookId>`, a `Saved`.
 */
import type { KeyValueStore } from '../../platform/types';
import type { AppDataStore } from '../sync/syncEngine';
import { changeLink, mergeLinks, parseLink, type Fields, type Link } from './records';

const FOLDER = 'hardcover/';
const LOCAL = 'bard-hardcover/';
const READ_LIMIT_MS = 15_000;
const READS_AT_ONCE = 4;

interface Saved {
  link: Link;
  /** Drive's version that `link` includes; null: none yet. */
  version: string | null;
  unsent: boolean;
}

const same = (a: Link, b: Link): boolean => JSON.stringify(a) === JSON.stringify(b);

function inTime<T>(answer: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Drive did not answer in time')), READ_LIMIT_MS);
    answer.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

export class LinkStore {
  private readonly saved = new Map<string, Saved>();
  private readonly listeners = new Set<() => void>();
  private readonly writing = new Map<string, Promise<unknown>>();
  private loading: Promise<void> | null = null;
  private running: Promise<boolean> | null = null;
  private queued: Promise<boolean> | null = null;

  constructor(private readonly deps: { remote: AppDataStore; local: KeyValueStore; now: () => Date }) {}

  all(): Record<string, Link> {
    return Object.fromEntries([...this.saved].map(([id, s]) => [id, s.link]));
  }
  get(bookId: string): Link | undefined {
    return this.saved.get(bookId)?.link;
  }
  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  load(): Promise<void> {
    this.loading ??= this.readAll().catch((e: unknown) => {
      this.loading = null;
      throw e;
    });
    return this.loading;
  }
  private async readAll(): Promise<void> {
    const ids = (await this.deps.local.keys(LOCAL)).map((k) => k.slice(LOCAL.length));
    for (const id of ids) await this.locally(id, () => this.current(id)).catch(() => {});
    this.tell();
  }

  private tell(): void {
    for (const fn of [...this.listeners]) fn();
  }

  /** One at a time per book. */
  private locally<T>(bookId: string, fn: () => Promise<T>): Promise<T> {
    const run = (this.writing.get(bookId) ?? Promise.resolve()).then(fn);
    this.writing.set(bookId, run.catch(() => {}));
    return run;
  }

  /** This book's entry with what other tabs stored. Rejects for a newer Bard's. Only within `locally`. */
  private async current(bookId: string): Promise<Saved | undefined> {
    const raw = await this.deps.local.get<Partial<Saved>>(LOCAL + bookId);
    const link = parseLink(JSON.stringify(raw?.link ?? null));
    if (link === 'newer') throw new Error(`A newer Bard stored what it knows of ${bookId}.`);
    const mine = this.saved.get(bookId);
    if (!raw || !link || link.bookId !== bookId) return mine;
    const stored: Saved = { link, version: typeof raw.version === 'string' ? raw.version : null, unsent: raw.unsent === true };
    const both = mine ? mergeLinks(mine.link, link) : link;
    const next = same(both, link) ? stored : { link: both, version: null, unsent: true };
    this.saved.set(bookId, next);
    return next;
  }

  private async store(bookId: string, next: Saved): Promise<void> {
    await this.deps.local.set(LOCAL + bookId, next);
    this.saved.set(bookId, next);
  }

  /** Resolves once stored here. `change` may look at what is there now. */
  async change(bookId: string, change: Partial<Fields> | ((link: Link | undefined) => Partial<Fields> | null)): Promise<void> {
    await this.load().catch(() => {});
    await this.locally(bookId, async () => {
      const old = await this.current(bookId);
      const fields = typeof change === 'function' ? change(old?.link) : change;
      if (!fields) return;
      await this.store(bookId, { link: changeLink(old?.link, bookId, fields, this.deps.now()), version: old?.version ?? null, unsent: true });
    });
    this.tell();
  }

  /** Takes in what another tab stored. */
  async refresh(bookId: string): Promise<void> {
    await this.locally(bookId, () => this.current(bookId));
    this.tell();
  }

  /** Exchanges with Drive. False when Drive could not be read. Never rejects: what fails is tried again the next time. */
  sync(): Promise<boolean> {
    if (this.queued) return this.queued;
    if (!this.running) return this.begin();
    this.queued = this.running.then(() => {
      this.queued = null;
      return this.begin();
    });
    return this.queued;
  }
  private begin(): Promise<boolean> {
    this.running = this.run()
      .then(
        () => true,
        (e: unknown) => {
          console.warn('bard hardcover: could not exchange with Drive:', e);
          return false;
        },
      )
      .finally(() => (this.running = null));
    return this.running;
  }

  private async run(): Promise<void> {
    await this.load();
    const listed = new Map(
      (await inTime(this.deps.remote.list(FOLDER)))
        .filter(({ name }) => name.endsWith('.json'))
        .map(({ name, version }) => [name.slice(FOLDER.length, -'.json'.length), version]),
    );
    const skip = new Set<string>();
    const toRead = [...listed].filter(([id, version]) => this.saved.get(id)?.version !== version).map(([id]) => id);
    const reader = async (): Promise<void> => {
      for (let id = toRead.shift(); id !== undefined; id = toRead.shift()) {
        if (!(await this.fetch(id).catch(() => false))) skip.add(id);
      }
    };
    await Promise.all(Array.from({ length: READS_AT_ONCE }, reader));
    this.tell();
    for (const [id, { unsent }] of [...this.saved]) {
      if (skip.has(id) || !unsent) continue;
      await this.send(id).catch((e: unknown) => console.warn(`bard hardcover: could not send ${id}:`, e));
    }
  }

  /** False: Drive's file is not to be written over. */
  private async fetch(bookId: string): Promise<boolean> {
    const file = await inTime(this.deps.remote.get(`${FOLDER}${bookId}.json`));
    if (!file) return true;
    const theirs = parseLink(file.text);
    if (theirs === 'newer') return false;
    if (!theirs || theirs.bookId !== bookId) return this.saved.has(bookId);
    await this.locally(bookId, async () => {
      const old = await this.current(bookId);
      const link = old ? mergeLinks(old.link, theirs) : theirs;
      await this.store(bookId, { link, version: file.version, unsent: !same(link, theirs) });
    });
    return true;
  }

  private async send(bookId: string): Promise<void> {
    const saved = await this.locally(bookId, () => this.current(bookId));
    if (!saved) return;
    const { version } = await this.deps.remote.put(`${FOLDER}${bookId}.json`, JSON.stringify(saved.link));
    await this.locally(bookId, async () => {
      const now = (await this.current(bookId))!;
      await this.store(bookId, { ...now, version, unsent: !same(now.link, saved.link) });
    });
  }
}

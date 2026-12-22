/**
 * Book edits (plan 1.6 Task 2): one record per edited book, kept on this
 * device and synced as `edits/<bookId>.json` in Drive's appDataFolder. Edited
 * covers are `edit-covers/<bookId>-<time>.jpg`, base64 text there.
 *
 * Every device keeps its own copy and merges field by field, so a write that
 * covers another device's is put right at that device's next sync.
 *
 * Local keys, outside what Clear cache removes:
 * - `bard-edits/<bookId>`       a `Saved`
 * - `bard-edit-covers/<name>`   the image, a Blob
 *
 * Whether an image still has to be uploaded is not stored: it does while the
 * folder in Drive doesn't list it. So that survives a restart by itself.
 */
import type { KeyValueStore } from '../../platform/types';
import { base64ToBytes, bytesToBase64 } from '../library/covers';
import { changeEdits, coverTime, mergeEdits, parseEdits, type BookEdits, type EditChange } from '../library/edits';
import { timeOf } from './records';
import type { AppDataStore } from './syncEngine';

const EDITS = 'edits/';
const COVERS = 'edit-covers/';
const LOCAL_EDITS = 'bard-edits/';
const LOCAL_COVERS = 'bard-edit-covers/';

/** How long Drive may take to answer a read or a delete, as in `SyncEngine`. Uploads have no limit. */
const READ_LIMIT_MS = 15_000;

/** How many changed files are read at a time. */
const READS_AT_ONCE = 4;

export interface CoverImage {
  mime: 'image/jpeg';
  data: Uint8Array;
}

interface Saved {
  edits: BookEdits;
  /** The version in Drive whose content `edits` includes; null = none yet. */
  remoteVersion: string | null;
  /** Changed on this device since it was last written to Drive. */
  unsent: boolean;
}

/** Records are equal exactly when their text is (`edits.ts`). */
const textOf = (edits: BookEdits): string => JSON.stringify(edits);

function coverName(edits: BookEdits | undefined): string | null {
  return edits?.cover && 'value' in edits.cover ? edits.cover.value : null;
}

function inTime<T>(answer: Promise<T>, what: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Drive did not answer in time: ${what}`)), READ_LIMIT_MS);
    answer.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

export class EditStore {
  private readonly remote: AppDataStore;
  private readonly local: KeyValueStore;
  private readonly now: () => Date;
  /** What local storage holds, by book id. */
  private readonly saved = new Map<string, Saved>();
  private readonly listeners = new Set<(bookIds: string[]) => void>();
  private loading: Promise<void> | null = null;
  /** The last local write of each book. */
  private readonly writing = new Map<string, Promise<unknown>>();
  private running: Promise<void> | null = null;
  private queued: Promise<void> | null = null;

  constructor(deps: { remote: AppDataStore; local: KeyValueStore; now?: () => Date }) {
    this.remote = deps.remote;
    this.local = deps.local;
    this.now = deps.now ?? (() => new Date());
  }

  /** Reads this device's edits, once. `change` and `sync` wait for it by themselves. */
  loadLocal(): Promise<void> {
    this.loading ??= this.load().catch((err: unknown) => {
      this.loading = null; // the next call tries again
      throw err;
    });
    return this.loading;
  }

  private async load(): Promise<void> {
    const keys = await this.local.keys(LOCAL_EDITS);
    await Promise.all(
      keys.map(async (key) => {
        const bookId = key.slice(LOCAL_EDITS.length);
        const raw = await this.local.get<Partial<Saved>>(key);
        const edits = parseEdits(JSON.stringify(raw?.edits ?? null));
        if (!raw || !edits || edits === 'newer' || edits.bookId !== bookId) return;
        const remoteVersion = typeof raw.remoteVersion === 'string' ? raw.remoteVersion : null;
        this.saved.set(bookId, { edits, remoteVersion, unsent: raw.unsent === true });
      }),
    );
  }

  /** The edits of every edited book, by book id. */
  all(): Record<string, BookEdits> {
    return Object.fromEntries([...this.saved].map(([id, s]) => [id, s.edits]));
  }

  /** Called with the book ids whose edits changed, from here or from Drive. */
  onChange(cb: (bookIds: string[]) => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  private emit(bookIds: string[]): void {
    for (const cb of [...this.listeners]) {
      try {
        cb(bookIds);
      } catch (err) {
        console.warn('bard edits: a listener failed:', err); // the edits are saved all the same
      }
    }
  }

  /**
   * Saves on this device and marks it unsent; resolves once stored. With
   * `cover`, stores the image and sets the cover field. Rejects, with nothing
   * changed, when it can't be stored or holds an unusable value.
   */
  async change(bookId: string, change: EditChange, cover?: CoverImage): Promise<void> {
    await this.loadLocal();
    const changed = await this.locally(bookId, async () => {
      const old = this.saved.get(bookId);
      const now = this.now();
      let image: string | null = null;
      if (cover) {
        // Named after the change's own time, which is later than any cover's or reset's before it.
        const { at } = changeEdits(old?.edits, bookId, { cover: null }, now).cover!;
        image = `${bookId}-${timeOf(at)}.jpg`;
      }
      const edits = changeEdits(old?.edits, bookId, image ? { ...change, cover: { value: image } } : change, now);
      if (textOf(edits) === textOf(old?.edits ?? { schemaVersion: 1, bookId })) return false;

      if (cover && image) {
        await this.local.set(LOCAL_COVERS + image, new Blob([new Uint8Array(cover.data)], { type: cover.mime }));
      }
      try {
        await this.store(bookId, { edits, remoteVersion: old?.remoteVersion ?? null, unsent: true });
      } catch (err) {
        if (image) await this.dropImage(image);
        throw err;
      }
      return true;
    });
    if (changed) this.emit([bookId]);
  }

  /** One at a time per book, so no write works from a copy another has just replaced. Never waits for Drive. */
  private locally<T>(bookId: string, fn: () => Promise<T>): Promise<T> {
    const run = (this.writing.get(bookId) ?? Promise.resolve()).then(fn);
    this.writing.set(
      bookId,
      run.catch(() => {}),
    );
    return run;
  }

  /** Local storage first, then what `all()` shows. Only within `locally`. */
  private async store(bookId: string, next: Saved): Promise<void> {
    const before = coverName(this.saved.get(bookId)?.edits);
    await this.local.set(LOCAL_EDITS + bookId, next);
    this.saved.set(bookId, next);
    if (before && before !== coverName(next.edits)) await this.dropImage(before);
  }

  private async dropImage(name: string): Promise<void> {
    await this.local.del(LOCAL_COVERS + name).catch(() => {}); // only takes up space
  }

  /**
   * Fetches changed files, merges, sends. One at a time; a call during a run
   * queues one more. Never rejects: what fails stays as it is and is tried
   * again at the next sync. It lasts as long as its uploads, which have no
   * limit, so nothing should wait for it.
   */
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
      .catch((err: unknown) => console.warn('bard edits: sync failed:', err))
      .then(() => {
        this.running = null;
      });
    return this.running;
  }

  private async run(): Promise<void> {
    await this.loadLocal();
    // One request for both folders: `edits/` and `edit-covers/`.
    const listed = await inTime(this.remote.list('edit'), 'the edits');
    const versions = new Map<string, string>();
    const covers = new Set<string>();
    for (const { name, version } of listed) {
      if (name.startsWith(COVERS)) covers.add(name.slice(COVERS.length));
      else if (name.startsWith(EDITS) && name.endsWith('.json')) versions.set(name.slice(EDITS.length, -'.json'.length), version);
    }

    // All reads come first, so other devices' edits show without waiting for an upload.
    const differs = new Set<string>();
    const skip = new Set<string>();
    const changed: string[] = [];
    const toRead = [...versions].filter(([id, version]) => this.saved.get(id)?.remoteVersion !== version).map(([id]) => id);
    const reader = async (): Promise<void> => {
      for (let id = toRead.shift(); id !== undefined; id = toRead.shift()) {
        try {
          const found = await this.fetch(id);
          if (found.changed) changed.push(id);
          if (found.is === 'differs') differs.add(id);
          if (found.is === 'closed') skip.add(id);
          if (found.is === 'gone') versions.delete(id);
        } catch (err) {
          skip.add(id);
          console.warn(`bard edits: could not read the edits of ${id}:`, err);
        }
      }
    };
    await Promise.all(Array.from({ length: READS_AT_ONCE }, reader));
    if (changed.length > 0) this.emit(changed);

    for (const [id, saved] of [...this.saved]) {
      // Only what was made here and not sent, or what this Drive already has a file for:
      // the edits may be those of someone who was signed in here before.
      if (skip.has(id) || !(saved.unsent || versions.has(id))) continue;
      try {
        await this.send(id, differs.has(id), covers);
      } catch (err) {
        console.warn(`bard edits: could not send the edits of ${id}:`, err);
      }
    }
  }

  /**
   * Lays Drive's file under this device's edits. `differs`: Drive should get
   * the result. `closed`: not to be written. `gone`: deleted since the listing.
   */
  private async fetch(bookId: string): Promise<{ is: 'same' | 'differs' | 'closed' | 'gone'; changed?: boolean }> {
    const file = await inTime(this.remote.get(`${EDITS}${bookId}.json`), bookId);
    if (!file) return { is: 'gone' };
    const theirs = parseEdits(file.text);
    if (theirs === 'newer') return { is: 'closed' };
    if (!theirs || theirs.bookId !== bookId) return { is: this.saved.has(bookId) ? 'differs' : 'closed' };

    return this.locally(bookId, async () => {
      const old = this.saved.get(bookId);
      const edits = old ? mergeEdits(old.edits, theirs) : theirs;
      const same = textOf(edits) === textOf(theirs);
      // Until Drive has the result its version isn't noted, so a send that fails is found again.
      await this.store(
        bookId,
        same || !old ? { edits, remoteVersion: file.version, unsent: false } : { ...old, edits },
      );
      return { is: same ? 'same' : 'differs', changed: !old || textOf(old.edits) !== textOf(edits) };
    });
  }

  /** Uploads the cover if Drive lacks it, then the record if it is unsent or `differs`, then deletes older covers. */
  private async send(bookId: string, differs: boolean, covers: Set<string>): Promise<void> {
    for (;;) {
      const name = coverName(this.saved.get(bookId)?.edits);
      if (!name || covers.has(name)) break;
      const image = await this.local.get<Blob>(LOCAL_COVERS + name);
      if (image) {
        await this.remote.put(COVERS + name, bytesToBase64(new Uint8Array(await image.arrayBuffer())));
        covers.add(name);
      }
      // Replaced meanwhile: the new one has to be there first, too.
      if (coverName(this.saved.get(bookId)?.edits) === name) break;
    }

    const { edits, unsent } = this.saved.get(bookId)!;
    if (!unsent && !differs) return;
    const text = textOf(edits);
    const { version } = await this.remote.put(`${EDITS}${bookId}.json`, text);
    await this.locally(bookId, async () => {
      const current = this.saved.get(bookId)!;
      // A change made during the upload stays unsent.
      await this.store(bookId, { ...current, remoteVersion: version, unsent: textOf(current.edits) !== text });
    });

    // Only covers older than the change just written: a newer one belongs to
    // another device that has yet to write its record.
    const since = edits.cover ? timeOf(edits.cover.at) : -Infinity;
    for (const name of [...covers]) {
      const time = coverTime(bookId, name);
      if (time === null || time >= since || name === coverName(edits)) continue;
      covers.delete(name);
      await inTime(this.remote.del(COVERS + name), name).catch(() => {}); // only takes up space
    }
  }

  /** The edited cover from this device, else from Drive (then kept here); null when unavailable. */
  async cover(name: string): Promise<Blob | null> {
    const key = LOCAL_COVERS + name;
    try {
      const kept = await this.local.get<Blob>(key).catch(() => undefined);
      if (kept) return kept;
      const file = await inTime(this.remote.get(COVERS + name), name);
      if (!file) return null;
      const image = new Blob([base64ToBytes(file.text)], { type: 'image/jpeg' });
      await this.local.set(key, image).catch(() => {}); // shown all the same
      return image;
    } catch {
      return null;
    }
  }
}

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
 *
 * Another tab may use the same local storage. So every write starts from the
 * stored entry, read again and joined with what this tab knows (`joined`).
 * Two tabs that write one book within the moment between that read and the
 * write can still cover each other; the tab whose edit was lost puts it back
 * at its next change or sync, if it is still open.
 */
import type { KeyValueStore } from '../../platform/types';
import { base64ToBytes, bytesToBase64 } from '../library/covers';
import { changeEdits, coverTime, editedCover, isStripped, mergeEdits, parseEdits, type BookEdits, type EditChange } from '../library/edits';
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

/** What a chosen image is made into, when other than a cover. */
export interface PictureSize {
  longSide: number;
  quality: number;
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

/** One entry that includes both: this tab's and the stored one. */
function joined(mine: Saved, stored: Saved): Saved {
  const edits = mergeEdits(mine.edits, stored.edits);
  const text = textOf(edits);
  // Usual: the stored one has it all, and what it says of Drive is true of it.
  if (text === textOf(stored.edits)) return stored;
  const unsent = mine.unsent || stored.unsent;
  if (text === textOf(mine.edits)) return { ...mine, unsent };
  // Neither version stands for the two together: no version, so Drive's file is read and compared again.
  return { edits, remoteVersion: null, unsent };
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
  /** What local storage held when this tab last looked, by book id. */
  private readonly saved = new Map<string, Saved>();
  /** Books whose edits changed since `tell` last ran. */
  private readonly news = new Set<string>();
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
    const ids = await this.storedIds();
    // Filled only once every read has succeeded: a late one must not bring back an old entry.
    const found = await Promise.all(ids.map((id) => this.read(id)));
    ids.forEach((id, i) => {
      const entry = found[i];
      if (entry && entry !== 'newer') this.saved.set(id, entry);
    });
  }

  private async storedIds(): Promise<string[]> {
    return (await this.local.keys(LOCAL_EDITS)).map((key) => key.slice(LOCAL_EDITS.length));
  }

  /** The stored entry; null when there is none or it is damaged. */
  private async read(bookId: string): Promise<Saved | 'newer' | null> {
    const raw = await this.local.get<Partial<Saved>>(LOCAL_EDITS + bookId);
    const edits = parseEdits(JSON.stringify(raw?.edits ?? null));
    if (edits === 'newer') return 'newer';
    if (!raw || !edits || edits.bookId !== bookId) return null;
    // What an older Bard couldn't read is read again.
    const remoteVersion = typeof raw.remoteVersion === 'string' && !isStripped(edits) ? raw.remoteVersion : null;
    return { edits, remoteVersion, unsent: raw.unsent === true };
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

  /** Reports the books in `news`, if any. */
  private tell(): void {
    if (this.news.size === 0) return;
    const bookIds = [...this.news];
    this.news.clear();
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
   * changed, when it can't be stored, holds an unusable value, or the stored
   * entry is a newer Bard's.
   */
  async change(bookId: string, change: EditChange, cover?: CoverImage): Promise<void> {
    await this.loadLocal();
    const write = this.locally(bookId, async () => {
      const old = await this.current(bookId);
      const now = this.now();
      let image: string | null = null;
      if (cover) {
        // Named after the change's own time, which is later than any cover's or reset's before it.
        const { at } = changeEdits(old?.edits, bookId, { cover: null }, now).cover!;
        image = `${bookId}-${timeOf(at)}.jpg`;
      }
      const edits = changeEdits(old?.edits, bookId, image ? { ...change, cover: { value: image } } : change, now);
      if (textOf(edits) === textOf(old?.edits ?? { schemaVersion: 1, bookId })) return;

      if (cover && image) {
        await this.local.set(LOCAL_COVERS + image, new Blob([new Uint8Array(cover.data)], { type: cover.mime }));
      }
      try {
        await this.store(bookId, { edits, remoteVersion: old?.remoteVersion ?? null, unsent: true });
      } catch (err) {
        if (image) await this.dropImage(image);
        throw err;
      }
    });
    await write.finally(() => this.tell());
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

  /**
   * This book's entry with what other tabs stored; `all()` shows it from here
   * on. Throws when a newer Bard stored it: that must not be overwritten. Only
   * within `locally`, as the first step of every write.
   */
  private async current(bookId: string): Promise<Saved | undefined> {
    const stored = await this.read(bookId);
    if (stored === 'newer') throw new Error(`A newer Bard stored the edits of ${bookId}.`);
    const mine = this.saved.get(bookId);
    if (!stored) return mine;
    const both = mine ? joined(mine, stored) : stored;
    if (textOf(both.edits) === textOf(stored.edits)) this.show(bookId, both);
    else await this.store(bookId, both, editedCover(stored.edits)); // the stored one lost something
    return both;
  }

  private show(bookId: string, next: Saved): void {
    const before = this.saved.get(bookId);
    this.saved.set(bookId, next);
    if (!before || textOf(before.edits) !== textOf(next.edits)) this.news.add(bookId);
  }

  /**
   * Local storage first, then what `all()` shows; then drops the image the
   * entry no longer names. Only within `locally`, after `current`.
   */
  private async store(bookId: string, next: Saved, before = editedCover(this.saved.get(bookId)?.edits)): Promise<void> {
    await this.local.set(LOCAL_EDITS + bookId, next);
    this.show(bookId, next);
    if (before && before !== editedCover(next.edits)) await this.dropImage(before);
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
    const skip = new Set<string>();
    for (const id of new Set([...(await this.storedIds()), ...this.saved.keys()])) {
      try {
        await this.locally(id, () => this.current(id));
      } catch (err) {
        skip.add(id);
        console.warn(`bard edits: could not use the stored edits of ${id}:`, err);
      }
    }
    this.tell();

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
    const toRead = [...versions]
      .filter(([id, version]) => !skip.has(id) && this.saved.get(id)?.remoteVersion !== version)
      .map(([id]) => id);
    const reader = async (): Promise<void> => {
      for (let id = toRead.shift(); id !== undefined; id = toRead.shift()) {
        try {
          const found = await this.fetch(id);
          if (found === 'differs') differs.add(id);
          if (found === 'closed') skip.add(id);
          if (found === 'gone') versions.delete(id);
        } catch (err) {
          skip.add(id);
          console.warn(`bard edits: could not read the edits of ${id}:`, err);
        }
      }
    };
    await Promise.all(Array.from({ length: READS_AT_ONCE }, reader));
    this.tell();

    for (const [id, saved] of [...this.saved]) {
      // Only what was made here and not sent, or what this Drive already has a file for:
      // the edits may be those of someone who was signed in here before.
      if (skip.has(id) || !(saved.unsent || versions.has(id))) continue;
      try {
        await this.send(id, differs.has(id), covers);
      } catch (err) {
        console.warn(`bard edits: could not send the edits of ${id}:`, err);
      }
      this.tell();
    }
  }

  /**
   * Lays Drive's file under this device's edits. `differs`: Drive should get
   * the result. `closed`: not to be written. `gone`: deleted since the listing.
   */
  private async fetch(bookId: string): Promise<'same' | 'differs' | 'closed' | 'gone'> {
    const file = await inTime(this.remote.get(`${EDITS}${bookId}.json`), bookId);
    if (!file) return 'gone';
    const theirs = parseEdits(file.text);
    if (theirs === 'newer') return 'closed';
    if (!theirs || theirs.bookId !== bookId) return this.saved.has(bookId) ? 'differs' : 'closed';

    return this.locally(bookId, async () => {
      const old = await this.current(bookId);
      const edits = old ? mergeEdits(old.edits, theirs) : theirs;
      const same = textOf(edits) === textOf(theirs);
      // Until Drive has the result its version isn't noted, so a send that fails is found again.
      await this.store(
        bookId,
        same || !old ? { edits, remoteVersion: file.version, unsent: false } : { ...old, edits },
      );
      return same ? 'same' : 'differs';
    });
  }

  /** The entry as it is now, with what other tabs did meanwhile. */
  private async look(bookId: string): Promise<Saved> {
    return (await this.locally(bookId, () => this.current(bookId)))!;
  }

  /** Uploads the cover if Drive lacks it, then the record if it is unsent or `differs`, then deletes older covers. */
  private async send(bookId: string, differs: boolean, covers: Set<string>): Promise<void> {
    let entry = await this.look(bookId);
    for (;;) {
      const name = editedCover(entry.edits);
      if (!name || covers.has(name)) break;
      const image = await this.local.get<Blob>(LOCAL_COVERS + name);
      if (image) {
        await this.remote.put(COVERS + name, bytesToBase64(new Uint8Array(await image.arrayBuffer())));
        covers.add(name);
      }
      // Replaced meanwhile: the new one has to be there first, too.
      entry = await this.look(bookId);
      if (editedCover(entry.edits) === name) break;
    }

    const { edits, unsent } = entry;
    if (!unsent && !differs) return;
    const text = textOf(edits);
    const { version } = await this.remote.put(`${EDITS}${bookId}.json`, text);
    await this.locally(bookId, async () => {
      const current = (await this.current(bookId))!;
      // A change made during the upload, here or in another tab, stays unsent.
      await this.store(bookId, { ...current, remoteVersion: version, unsent: textOf(current.edits) !== text });
    });

    // Only covers older than the change just written: a newer one belongs to
    // another device that has yet to write its record.
    const since = edits.cover ? timeOf(edits.cover.at) : -Infinity;
    for (const name of [...covers]) {
      const time = coverTime(bookId, name);
      if (time === null || time >= since || name === editedCover(edits)) continue;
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

/**
 * Downloads the books that the listener is in the middle of, without being asked, and takes them away again once they
 * are finished. A switch of this device (`keepCurrentDownloaded`) turns it on. What the listener downloaded is never
 * touched, and what they took away or cancelled is left alone until it is finished.
 *
 * Local key, outside what Clear cache removes: `bard-kept-by-itself`.
 */
import { get } from 'svelte/store';
import { WANT, READING, type Status } from '../core/hardcover/types';
import { soundBytesOf } from '../core/pairing/pairs';
import { isEbook, type Book } from '../core/types';
import type { Downloads, KeyValueStore } from '../platform/types';
import { isUnderWay, type LibraryState } from '../ui/libraryView';
import { authState, downloadStates, keptByItself, library, indexEntries, countedProgress, pairedBooks, shownLibrary } from '../ui/stores/app';
import { keepCurrentDownloaded } from '../ui/stores/playerPrefs';

const KEY = 'bard-kept-by-itself';
/** No more than so many, the last used first, so that a device isn't filled with books begun once. */
export const MOST = 5;
const NOT_USED_FOR_MS = 60 * 86_400_000;
/** So much room is left to the rest of the device. */
const LEAVE_FREE = 1_000_000_000;
/** A place is stored every few seconds. */
const REST_MS = 3_000;

/** What Bard asked for: all of a book, or an ebook without its narration. `left`: the listener didn't want it. */
type Asked = 'all' | 'text' | 'left';

/** The books to have here, the last used first. */
export function currentBooks({ library, index, progress }: Omit<LibraryState, 'downloaded'>, statusOf: (bookId: string) => Status | undefined, now: number): Book[] {
  return Object.values(progress)
    .filter((r) => isUnderWay(index[r.bookId], r) && now - Date.parse(r.updatedAt) < NOT_USED_FOR_MS)
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))
    .flatMap((r) => {
      const book = library.books[r.bookId];
      const status = statusOf(r.bookId);
      const isDropped = status !== undefined && status !== WANT && status !== READING; // paused, or given up
      return book && !isDropped && !index[book.id]?.ebook?.locked && !book.parts.some((p) => p.sizeUnknown) ? [book] : [];
    })
    .slice(0, MOST);
}

/** The browser says that this is mobile data, or that the listener wants to save data. Most say nothing. */
function isCostly(): boolean {
  const c = (navigator as { connection?: { type?: string; saveData?: boolean } }).connection;
  return c?.type === 'cellular' || c?.saveData === true;
}

export interface KeepCurrent {
  /** What this device has is known: from now on it works. */
  start(): Promise<void>;
  /** The listener asked for this book themselves, or doesn't want it here. */
  byHand(bookId: string, what: 'asked' | 'left'): void;
  /** The connection is back. */
  online(): void;
  stop(): void;
}

export function createKeepCurrent(deps: {
  local: KeyValueStore;
  downloads: Downloads;
  statusOf(bookId: string): Status | undefined;
  /** How an ebook was last used on this device. */
  isRead(bookId: string): Promise<boolean>;
  /** On the page or in the player: it isn't taken away under the listener. */
  isOpen(bookId: string): boolean;
  /** The device sees to the network and to interrupted downloads itself, and can cancel one while no page is there. */
  byDevice: boolean;
  now(): number;
}): KeepCurrent {
  const { local, downloads } = deps;
  let asked: Record<string, Asked> = {};
  /** Asked for on this page, and nothing was heard of it yet. */
  const fresh = new Set<string>();
  let started = false;
  let stopped = false;
  let running = false;
  let again = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  /** A device that sees to the network itself is asked at once, and waits: Bard may be closed when Wi-Fi is there. */
  const mustWait = (): boolean => !deps.byDevice && isCostly();
  const isOn = (): boolean => get(keepCurrentDownloaded) && downloads.available;
  const stateOf = (id: string) => downloads.status(id);

  async function save(): Promise<void> {
    keptByItself.set(new Set(Object.keys(asked).filter((id) => asked[id] !== 'left')));
    await local.set(KEY, asked).catch(() => {});
  }
  const forget = (id: string): void => {
    delete asked[id];
    fresh.delete(id);
  };

  /** Finished, here or elsewhere: it goes, if Bard brought it. */
  async function tidy(): Promise<void> {
    // One book with an ebook by now: that is what gets finished.
    for (const [ebook, audio] of get(pairedBooks)) {
      const what = asked[audio];
      if (!what) continue;
      forget(audio);
      asked[ebook] ??= what;
    }
    for (const [id, what] of Object.entries(asked)) {
      const rec = get(countedProgress)[id];
      if (rec?.finished) {
        if (what !== 'left' && stateOf(id).state !== 'none') {
          if (deps.isOpen(id)) continue;
          forget(id); // before it goes: this is not the listener's doing
          await save();
          await downloads.remove(id).catch(() => {});
        } else forget(id);
      } else if (deps.byDevice && what !== 'left' && !fresh.has(id) && stateOf(id).state === 'none') {
        asked[id] = 'left'; // cancelled in the notification
      }
    }
    await save();
  }

  async function hasRoom(bytes: number): Promise<boolean> {
    const { totalBytes, quotaBytes } = await downloads.usage();
    return quotaBytes === null || quotaBytes - totalBytes - bytes > LEAVE_FREE;
  }

  async function bring(book: Book): Promise<void> {
    const { id } = book;
    const s = stateOf(id);
    const before = asked[id];
    if (before === 'left') return;
    /** Of its sound; 0 when there is none that can be had. */
    const epubBytes = ((downloads.narration || get(pairedBooks).has(id)) && get(indexEntries)[id]?.ebook?.narrated && soundBytesOf(book, get(library), get(pairedBooks))) || 0;
    const what: Asked = isEbook(book) && (epubBytes === 0 || (await deps.isRead(id))) ? 'text' : 'all';
    const isMissing = s.state === 'none' || (before === 'text' && what === 'all' && s.state === 'done' && !!s.textOnly);
    if (!isMissing || fresh.has(id)) return;
    const bytes = isEbook(book) ? (what === 'all' ? epubBytes : 0) : book.parts.reduce((n, p) => n + p.size, 0);
    if (!(await hasRoom(bytes))) return;
    if (stopped || !isOn() || get(authState) !== 'signed-in') return;
    asked[id] = what;
    fresh.add(id);
    await save();
    // On the web this lasts as long as the download: one at a time.
    await downloads.download(book, { byItself: true, ...(isEbook(book) ? { narration: what === 'all' } : {}) }).catch(() => {});
    if (stateOf(id).state !== 'none') fresh.delete(id);
  }

  async function run(): Promise<void> {
    if (!started || stopped || !isOn()) return;
    if (running) {
      again = true;
      return;
    }
    running = true;
    try {
      do {
        again = false;
        await tidy();
        if (get(authState) !== 'signed-in' || navigator.onLine === false || mustWait()) break;
        const state = { library: get(shownLibrary), index: get(indexEntries), progress: get(countedProgress) };
        for (const book of currentBooks(state, deps.statusOf, deps.now())) {
          if (stopped || again || !isOn() || mustWait()) break;
          await bring(book);
        }
      } while (again && !stopped && isOn());
    } catch {
      // The storage doesn't answer: the next change tries again.
    } finally {
      running = false;
    }
  }

  const soon = (): void => {
    if (!started || timer !== undefined) return;
    timer = setTimeout(() => {
      timer = undefined;
      void run();
    }, REST_MS);
  };

  /** Ends what Bard began and hasn't here yet, as if it had never been asked for. */
  function giveUp(): void {
    for (const [id, what] of Object.entries(asked)) {
      const s = stateOf(id);
      if (what === 'left' || s.state === 'done') continue;
      forget(id);
      if (s.state !== 'none') downloads.cancel(id);
    }
    void save();
  }

  const onCostly = (): void => {
    if (started && isOn() && mustWait()) giveUp();
    else soon();
  };
  const connection = (globalThis.navigator as { connection?: EventTarget } | undefined)?.connection;
  connection?.addEventListener?.('change', onCostly);

  const stops = [
    countedProgress.subscribe(soon),
    library.subscribe(soon),
    indexEntries.subscribe(soon), // the lengths, which come later for a book that is new here
    downloadStates.subscribe((all) => {
      for (const id of [...fresh]) if ((all[id]?.state ?? 'none') !== 'none') fresh.delete(id);
    }),
    keepCurrentDownloaded.subscribe((on) => {
      if (!started) return;
      if (on) void run();
      else giveUp();
    }),
    authState.subscribe((s) => {
      if (!started) return;
      // The queue goes with the account, and nobody cancelled it.
      if (s === 'signed-out') {
        for (const id of Object.keys(asked)) if (stateOf(id).state !== 'done') forget(id);
        void save();
      } else soon();
    }),
    () => connection?.removeEventListener?.('change', onCostly),
  ];

  return {
    async start() {
      const stored = await local.get<unknown>(KEY).catch(() => undefined);
      if (typeof stored === 'object' && stored !== null) {
        asked = Object.fromEntries(Object.entries(stored).filter((e): e is [string, Asked] => ['all', 'text', 'left'].includes(e[1] as string)));
      }
      started = true;
      await save();
      void run();
    },
    byHand(id, what) {
      if (!(id in asked)) return;
      if (what === 'left') asked[id] = 'left';
      else forget(id);
      void save();
    },
    online() {
      if (!isOn()) return;
      // Without a device that goes on by itself, a lost connection ended it.
      if (!deps.byDevice) {
        for (const id of Object.keys(asked)) {
          const s = stateOf(id);
          const book = get(library).books[id];
          if (asked[id] !== 'left' && s.state === 'error' && !s.why && book) void downloads.download(book, { byItself: true }).catch(() => {});
        }
      }
      soon();
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
      for (const stop of stops) stop();
    },
  };
}

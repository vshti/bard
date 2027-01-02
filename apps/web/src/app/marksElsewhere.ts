/** Bookmarks that another part of Bard set while no page could: from a watch, on Android. */
import type { Bookmark } from '../core/sync/records';

export interface MarkThere {
  /** Goes up, and no two have the same. */
  id: number;
  book: string;
  file: string;
  ms: number;
  bookMs: number;
  at: number;
}
export interface MarksElsewhere {
  /** All that wait, the oldest first. They stay until `drop` is called with `upTo`. */
  take(): Promise<{ marks: MarkThere[]; upTo: number }>;
  drop(upTo: number): Promise<void>;
  /** There may be new ones. */
  onNew(cb: () => void): () => void;
}

interface Deps {
  elsewhere: MarksElsewhere;
  load(bookId: string): Promise<Bookmark[]>;
  save(bookId: string, list: Bookmark[]): Promise<void>;
  /** Some were put in. */
  onAdded(): void;
}

/** Puts them among the others. Cut off in between, it puts in the same ones again, by the same ids. */
export function takeMarks({ elsewhere, load, save, onAdded }: Deps): () => void {
  async function take(): Promise<void> {
    const { marks, upTo } = await elsewhere.take();
    if (marks.length === 0) return;
    for (const bookId of new Set(marks.map((m) => m.book))) {
      const list = await load(bookId);
      const added = marks
        .filter((m) => m.book === bookId)
        .map((m): Bookmark => ({ id: `bm-there-${m.id}`, bookPositionMs: m.bookMs, partFileId: m.file, partOffsetMs: m.ms, createdAt: new Date(m.at).toISOString() }))
        .filter((m) => !list.some((b) => b.id === m.id));
      if (added.length > 0) await save(bookId, [...list, ...added]);
    }
    await elsewhere.drop(upTo);
    onAdded();
  }
  let taking: Promise<void> = Promise.resolve();
  // What fails is there the next time.
  const next = (): void => void (taking = taking.then(take).catch(() => {}));
  next();
  return elsewhere.onNew(next);
}

/**
 * Plan 4.1 Task 5: the looks of the covers that show. A cover never waits for
 * its look: that is worked out afterwards, a few at a time while the browser
 * is idle, and kept on the device, so that the next start has it at once.
 */
import { get } from 'svelte/store';
import { COVER_LOOKS_KEY } from '../core/library/covers';
import type { KeyValueStore } from '../platform/types';
import type { CoverLook } from '../ui/coverLook';
import { coverLooks } from '../ui/stores/app';

/** So many are worked out at a time: each decodes an image. */
const AT_ONCE = 2;
/** Looks are stored together, at most this often. */
const SAVE_MS = 3_000;

/** With what tells its image from another one of the same book. */
interface KeptLook {
  size: number;
  type: string;
  /** Null: it can't be told, and is not tried again. */
  look: CoverLook | null;
}

const idle = (): Promise<void> =>
  new Promise((resolve) => {
    if (typeof requestIdleCallback === 'function') requestIdleCallback(() => resolve(), { timeout: 1_000 });
    else setTimeout(resolve, 50);
  });

export function createKeptLooks({ look, local, ready }: {
  look: (image: Blob) => Promise<CoverLook | null>;
  local: KeyValueStore;
  /** Resolves when nothing more important is under way. */
  ready: () => Promise<void>;
}) {
  let kept: Record<string, KeptLook> = {};
  /** The images whose look is to come, the newest of each book. */
  const waiting = new Map<string, Blob>();
  let working = false;
  let saving: ReturnType<typeof setTimeout> | undefined;

  function saveSoon(): void {
    saving ??= setTimeout(() => {
      saving = undefined;
      void local.set(COVER_LOOKS_KEY, { ...kept }).catch(() => {}); // worked out again at the next start
    }, SAVE_MS);
  }

  /** Undefined when nothing is kept of this image. */
  function keptFor(bookId: string, image: Blob): CoverLook | null | undefined {
    const k = kept[bookId];
    return k && k.size === image.size && k.type === image.type ? k.look : undefined;
  }

  async function work(): Promise<void> {
    if (working) return;
    working = true;
    while (waiting.size > 0) {
      await ready();
      await idle(); // then what came meanwhile is in it as well
      const group = [...waiting].slice(0, AT_ONCE);
      const looks = await Promise.all(group.map(([, image]) => look(image).catch(() => null)));
      const found: Record<string, CoverLook> = {};
      group.forEach(([bookId, image], i) => {
        if (waiting.get(bookId) !== image) return; // another cover shows by now
        waiting.delete(bookId);
        const its = looks[i] ?? null;
        if (its) found[bookId] = its;
        kept[bookId] = { size: image.size, type: image.type, look: its };
        saveSoon();
      });
      if (Object.keys(found).length > 0) coverLooks.update((m) => ({ ...m, ...found }));
    }
    working = false;
  }

  /** Drops what is kept of all other books, and what is still to come. */
  function keepOnly(isThere: (bookId: string) => boolean): void {
    for (const id of [...waiting.keys()]) if (!isThere(id)) waiting.delete(id);
    const gone = Object.keys(kept).filter((id) => !isThere(id));
    for (const id of gone) delete kept[id];
    if (gone.length > 0) saveSoon();
  }

  return {
    /** Before the first covers show. Never rejects. */
    async read(): Promise<void> {
      const stored = await local.get<Record<string, KeptLook>>(COVER_LOOKS_KEY).catch(() => undefined);
      kept = { ...stored, ...kept };
    },
    /** These covers are about to show: with their look if it is kept, or without one until it is known. */
    showing(covers: Array<{ bookId: string; image: Blob }>): void {
      coverLooks.update((m) => {
        const looks = { ...m };
        for (const { bookId, image } of covers) {
          const its = keptFor(bookId, image);
          if (its) looks[bookId] = its;
          else delete looks[bookId];
          if (its === undefined) waiting.set(bookId, image);
          else waiting.delete(bookId);
        }
        return looks;
      });
      void work();
    },
    /** The book has no cover any more. */
    drop(bookId: string): void {
      if (get(coverLooks)[bookId]) coverLooks.update(({ [bookId]: _, ...rest }) => rest);
      keepOnly((id) => id !== bookId);
    },
    keepOnly,
    /** Forgets what is kept, also what was about to be stored. The record itself is the caller's to delete. */
    clear(): void {
      clearTimeout(saving);
      saving = undefined;
      kept = {};
    },
  };
}

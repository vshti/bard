/**
 * What the open book sounds like: its own choices (`core/library/bookSound.ts`), and which of its two speeds counts.
 * A choice counts at once, before it is stored: a slider makes many of them.
 */
import { soundsOf, speedStep, type OwnSound } from '../core/library/bookSound';
import type { SoundStore } from '../core/sync/soundStore';

/** A slider that is dragged sends its last place only. */
const SEND_AFTER_MS = 1500;

export interface BookSound {
  /** Reads what this device has. Rejects when storage fails. */
  load(): Promise<void>;
  choose(bookId: string, choices: Pick<OwnSound, 'skipSilence' | 'volumeBoost' | 'calmLoud'>): void;
  /** The book whose page is open and has a voice; null without one. */
  readAlong(bookId: string | null): void;
  /** For listening, or while its page is open for reading along. Null: that of its place. */
  speedOf(bookId: string): number | null;
  /** The listener chose `rate` where it was `was`. */
  chooseSpeed(bookId: string, rate: number, was: number): void;
  stop(): void;
}

export function createBookSound(deps: {
  store: Pick<SoundStore, 'load' | 'watch' | 'change'>;
  /** All that have choices, whenever one changed, here or in Drive. */
  onChange(all: Record<string, OwnSound>): void;
  /** Some are stored: Drive may have them. */
  send(): void;
}): BookSound {
  let stored: Record<string, OwnSound> = {};
  /** Chosen, and not stored yet. */
  const drafts = new Map<string, OwnSound>();
  let page: string | null = null;
  let isStoring = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const own = (bookId: string): OwnSound => ({ ...stored[bookId], ...drafts.get(bookId) });
  const tell = (): void => deps.onChange({ ...stored, ...Object.fromEntries([...drafts.keys()].map((id) => [id, own(id)])) });
  const unwatch = deps.store.watch((all) => {
    stored = soundsOf(all);
    tell();
  });

  async function storeAll(): Promise<void> {
    if (isStoring) return;
    isStoring = true;
    try {
      for (let next = [...drafts][0]; next; next = [...drafts][0]) {
        const [bookId, choices] = next;
        await deps.store.change(bookId, choices);
        // What was chosen meanwhile is still to be stored.
        const left = Object.entries(drafts.get(bookId)!).filter(([f, to]) => choices[f as keyof OwnSound] !== to);
        if (left.length > 0) drafts.set(bookId, Object.fromEntries(left));
        else drafts.delete(bookId);
      }
      clearTimeout(timer);
      timer = setTimeout(deps.send, SEND_AFTER_MS);
    } catch (err) {
      console.warn('bard: could not store what a book sounds like:', err); // it counts until Bard closes; the next choice tries again
    } finally {
      isStoring = false;
    }
  }

  function choose(bookId: string, choices: OwnSound): void {
    drafts.set(bookId, { ...drafts.get(bookId), ...choices });
    tell();
    void storeAll();
  }

  return {
    load: () => deps.store.load(),
    choose,
    readAlong: (bookId) => void (page = bookId),
    speedOf: (bookId) => own(bookId)[page === bookId ? 'along' : 'listen'] ?? null,
    chooseSpeed(bookId, rate, was) {
      const { listen, along } = own(bookId);
      const to = speedStep(rate);
      // From here on it has two: the place's own can be either.
      if (page === bookId) choose(bookId, { along: to, ...(listen === undefined ? { listen: speedStep(was) } : {}) });
      else if (listen !== undefined || along !== undefined) choose(bookId, { listen: to });
    },
    stop() {
      clearTimeout(timer);
      unwatch();
    },
  };
}

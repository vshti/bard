/**
 * The way back after a jump in the open book: a chapter tapped by mistake, or a thumb on the wrong end of the bar.
 * Skips by some seconds are none, as the other button undoes them.
 */
import { derived, get, writable, type Readable } from 'svelte/store';
import type { ControllerState, PlayerController } from '../core/player/controller';
import type { FilePlace } from '../core/sync/place';

/** Nearer than this there is nothing to find again. */
const FAR_MS = 60_000;
const SHOWS_MS = 20_000;

export interface JumpOffer {
  toMs: number;
  backMs: number;
}

export interface Jumps {
  offer: Readable<JumpOffer | null>;
  /** Everything that takes the listener elsewhere in the open book goes through here. */
  by(move: () => Promise<unknown>): Promise<void>;
  goBack(): Promise<void>;
  dismiss(): void;
  stop(): void;
}

interface Origin {
  bookId: string;
  ms: number;
  place: FilePlace;
  wasFinished: boolean;
}

export function createJumps({ controller, state, isFinished }: {
  controller: Pick<PlayerController, 'placeAt' | 'seekPlace' | 'markFinished'>;
  state: Readable<ControllerState>;
  isFinished(bookId: string): boolean;
}): Jumps {
  const made = writable<{ from: Origin; toMs: number } | null>(null);
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** Where the jumps that are under way began. */
  let leaving: Origin | null = null;
  let underWay = 0;

  function clear(): void {
    clearTimeout(timer);
    made.set(null);
  }
  function showForAWhile(): void {
    clearTimeout(timer);
    timer = setTimeout(clear, SHOWS_MS);
  }

  const offer = derived([made, state], ([$made, $state]): JumpOffer | null =>
    $made && $made.from.bookId === $state.bookId && !$state.awaitingDecision ? { toMs: $made.toMs, backMs: $made.from.ms } : null,
  );

  return {
    offer,
    async by(move) {
      const { bookId, bookMs } = get(state);
      if (bookId === null) return void (await move());
      const before = get(made)?.from ?? leaving;
      const from = before?.bookId === bookId ? before : { bookId, ms: bookMs, place: controller.placeAt(bookMs), wasFinished: isFinished(bookId) };
      leaving = from;
      underWay++;
      try {
        await move();
      } finally {
        if (--underWay === 0) leaving = null;
      }
      const now = get(state);
      if (now.bookId !== bookId) return;
      if (Math.abs(now.bookMs - from.ms) < FAR_MS) return clear();
      made.set({ from, toMs: now.bookMs });
      showForAWhile();
    },
    async goBack() {
      const back = get(made);
      if (!back) return;
      clearTimeout(timer);
      const arrived = await controller.seekPlace(back.from.place);
      // A jump to the end finishes a book that plays, and that may not be stored yet.
      const { bookId, totalMs } = get(state);
      const mayBeFinished = isFinished(back.from.bookId) || back.toMs >= totalMs - FAR_MS;
      if (arrived && !back.from.wasFinished && mayBeFinished && bookId === back.from.bookId) await controller.markFinished(false);
      if (get(made) !== back) return;
      if (arrived) clear();
      else showForAWhile();
    },
    dismiss: clear,
    stop: () => clearTimeout(timer),
  };
}

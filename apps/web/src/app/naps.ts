/**
 * Plan 6.2: keeps on this device that the sleep timer ran out in a book, and offers the way back while that book is
 * open and still about there. Not in Drive: it is about who listened here.
 */
import { derived, get, writable, type Readable } from 'svelte/store';
import type { KeyValueStore } from '../platform/types';
import type { FilePlace } from '../core/sync/place';
import type { ControllerState, PlayerController } from '../core/player/controller';
import { isStillThere, waysBack, type Nap, type NapWay } from '../core/player/nap';

const KEY = 'nap';
/** How long the way forward again is offered. */
const UNDO_MS = 15_000;

/** What the native part of an app gives: it knows files, and no times in the book. */
export interface NapElsewhere {
  /** Gives what it has, once. */
  take(): Promise<Nap | null>;
  /** The place is the page's again, so there may be something. */
  onBack(cb: () => void): () => void;
}

export type NapOffer = { kind: 'ask'; stoppedMs: number; ways: NapWay[] } | { kind: 'went'; ms: number };

export interface Naps {
  offer: Readable<NapOffer | null>;
  ranOut(nap: Nap): void;
  goBack(way: NapWay): Promise<void>;
  undo(): Promise<void>;
  dismiss(): void;
  stop(): void;
}

export function createNaps(deps: {
  controller: Pick<PlayerController, 'msOf' | 'seekPlace'>;
  state: Readable<ControllerState | null>;
  local: KeyValueStore;
  elsewhere?: NapElsewhere;
  /** The listener slept from `from` to `to`; or no longer, as they went forward again. */
  onSleptThrough?(bookId: string, from: FilePlace, to: FilePlace, isUndone: boolean): void;
}): Naps {
  const { controller, state, local, elsewhere } = deps;
  const nap = writable<Nap | null>(null);
  const went = writable<{ bookId: string; to: number; from: FilePlace } | null>(null);
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** On the way to a place. */
  let going = false;

  function keep(next: Nap | null): void {
    nap.set(next);
    void (next ? local.set(KEY, next) : local.del(KEY)).catch(() => {}); // without it the offer ends with the page
  }
  const ready = local.get<Nap>(KEY).then(
    (kept) => void (kept && !get(nap) && nap.set(kept)),
    () => {},
  );

  function noLongerWent(): void {
    clearTimeout(timer);
    went.set(null);
  }

  function showForAWhile(): void {
    clearTimeout(timer);
    timer = setTimeout(noLongerWent, UNDO_MS);
  }

  /** False when it could not go there: then what was offered stays. */
  async function go(place: FilePlace): Promise<boolean> {
    if (going) return false;
    going = true;
    try {
      return await controller.seekPlace(place);
    } finally {
      going = false;
    }
  }

  const offer = derived([nap, went, state], ([$nap, $went, $state]): NapOffer | null => {
    if (!$state?.bookId || $state.awaitingDecision) return null;
    if ($went?.bookId === $state.bookId) return { kind: 'went', ms: $went.to };
    if ($nap?.bookId !== $state.bookId || $state.totalMs === 0) return null;
    const stoppedMs = controller.msOf($nap.stopped);
    if (!isStillThere(stoppedMs, $state.bookMs)) return null;
    const ways = waysBack($nap, (p) => controller.msOf(p));
    return ways.length > 0 ? { kind: 'ask', stoppedMs, ways } : null;
  });

  // Once the listener is elsewhere in the book, it is over for good. While it opens it stands at its start.
  const stopWatching = state.subscribe((s) => {
    const kept = get(nap);
    if (!kept || !s?.playing || s.bookId !== kept.bookId || s.awaitingDecision) return;
    if (!isStillThere(controller.msOf(kept.stopped), s.bookMs)) keep(null);
  });

  async function fetch(): Promise<void> {
    await ready;
    const found = await elsewhere?.take().catch(() => null);
    if (found) keep(found);
  }
  void fetch();
  const stopBack = elsewhere?.onBack(() => void fetch());

  return {
    offer,
    ranOut: keep,
    async goBack(way) {
      const from = get(nap);
      if (!from || !(await go(way.place))) return;
      deps.onSleptThrough?.(from.bookId, way.place, from.stopped, false);
      went.set({ bookId: from.bookId, to: way.ms, from: from.stopped });
      if (get(nap) === from) keep(null);
      showForAWhile();
    },
    async undo() {
      const back = get(went);
      if (!back) return;
      clearTimeout(timer);
      if (await go(back.from)) {
        noLongerWent();
        deps.onSleptThrough?.(back.bookId, back.from, back.from, true);
      } else showForAWhile();
    },
    dismiss() {
      if (get(went)) noLongerWent();
      else keep(null);
    },
    stop() {
      clearTimeout(timer);
      stopWatching();
      stopBack?.();
    },
  };
}

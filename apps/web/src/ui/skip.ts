/** Plan 6.1: skips by key or by a double tap. They come faster than a player seeks, and each one counts. */
import { get, writable, type Readable } from 'svelte/store';
import { controllerState, settings, type AppContext } from './stores/app';

type Skips = { controller: Pick<AppContext['controller'], 'skip'> };

/** What a key or a finger just did, shown for a moment over the player. */
export type Flash = { kind: 'skip'; ms: number } | { kind: 'volume'; percent: number };

const SHOWN_MS = 700;
/** A seek that takes longer is not waited for. */
const STUCK_MS = 5_000;

const shown = writable<Flash | null>(null);
export const flash: Readable<Flash | null> = shown;
let timer: ReturnType<typeof setTimeout> | undefined;

export function showFlash(next: Flash): void {
  clearTimeout(timer);
  shown.set(next);
  timer = setTimeout(() => shown.set(null), SHOWN_MS);
}

/** Of the skips under way: what is still to be done, and for which book. */
let running: { owed: number; bookId: string; since: number } | null = null;

async function skipBy(ctx: Skips, ms: number): Promise<void> {
  const bookId = get(controllerState)?.bookId;
  if (!bookId) return;
  if (running?.bookId === bookId && Date.now() - running.since < STUCK_MS) {
    running.owed += ms;
    return;
  }
  const run = (running = { owed: ms, bookId, since: 0 });
  try {
    while (run.owed !== 0 && running === run && get(controllerState)?.bookId === bookId) {
      const by = run.owed;
      run.owed = 0;
      run.since = Date.now();
      await ctx.controller.skip(by);
    }
  } finally {
    if (running === run) running = null;
  }
}

/** One step back or forward, as long as the buttons' own. Steps soon after one another are shown as their sum. */
export function skipStep(ctx: Skips, side: 'back' | 'forward'): void {
  const st = get(controllerState);
  if (!st?.bookId || st.awaitingDecision) return;
  const { skipBackMs, skipForwardMs } = get(settings);
  const ms = side === 'back' ? -skipBackMs : skipForwardMs;
  const before = get(shown);
  const sum = before?.kind === 'skip' && before.ms < 0 === ms < 0 ? before.ms : 0;
  showFlash({ kind: 'skip', ms: sum + ms });
  void skipBy(ctx, ms);
}

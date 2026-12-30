/**
 * Plan 6.3: says a sentence of a narrated ebook again, beside the book: that is paused and stays where it is, here, in
 * Drive and everywhere else (owner, 2026-12-29). Only Play goes on with it.
 */
import { get, writable, type Readable } from 'svelte/store';
import type { ControllerState, PlayerController } from '../core/player/controller';
import type { Sentence } from '../core/reading/narration';
import type { ClipPlayer } from '../platform/types';

export interface SayAgain {
  /** The sentence that is being said, by its number. */
  saying: Readable<number | null>;
  /** Resolves once it was said, or something else came. Rejects when it can't be played. */
  say(s: Sentence): Promise<void>;
  stop(): void;
  dispose(): void;
}

export function createSayAgain(deps: {
  controller: Pick<PlayerController, 'session' | 'isStarting' | 'pausePlaying' | 'canSetVolume' | 'volume'>;
  state: Readable<ControllerState | null>;
  clips: ClipPlayer;
}): SayAgain {
  const { controller, state, clips } = deps;
  const saying = writable<number | null>(null);
  let turn = 0;

  function stop(): void {
    turn++;
    if (get(saying) === null) return;
    saying.set(null);
    clips.stop();
  }

  // The book plays again, or another one came.
  let before = get(state);
  const unwatch = state.subscribe((s) => {
    if (s?.bookId !== before?.bookId || (s?.playing && !before?.playing)) stop();
    before = s;
  });

  return {
    saying,
    async say(s) {
      const source = controller.session?.sources[s.file];
      if (!source) throw new Error('the book is not loaded');
      const mine = ++turn;
      if (get(state)?.playing || controller.isStarting) void controller.pausePlaying().catch(() => {});
      saying.set(s.index);
      try {
        const volume = controller.canSetVolume ? controller.volume : 1;
        await clips.play({ source, beginMs: s.beginMs, endMs: s.endMs, rate: get(state)?.speed ?? 1, volume });
      } catch (err) {
        if (mine === turn) throw err;
      } finally {
        if (mine === turn) saying.set(null);
      }
    },
    stop,
    dispose() {
      unwatch();
      stop();
    },
  };
}

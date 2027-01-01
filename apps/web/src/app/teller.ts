/**
 * What the player of this device does, in the words for a linked one (`PhoneSpeech`), and what that one may ask for.
 * In the Android app the native part has the same (`Teller.kt`), as it plays on without the page.
 */
import { derived, get, type Readable } from 'svelte/store';
import type { ControllerState, PlayerController } from '../core/player/controller';
import type { PhoneAsk, PhoneSpeech, Silence, VoiceTeller } from '../platform/types';

/** While it plays, and while it rests. */
const TELL_EVERY_MS = 1_000;
const PULSE_MS = 4_000;
/** A jump, and no small step of the player's own clock. */
const JUMP_MS = 500;

export function createTeller(deps: {
  controller: Pick<PlayerController, 'session' | 'exactly' | 'playOpened' | 'togglePlay' | 'pausePlaying' | 'seekFromOutside' | 'currentBookId'>;
  state: Readable<ControllerState | null>;
  silence: Readable<Silence | null>;
  deviceId: string;
}): VoiceTeller {
  const { controller, state, silence } = deps;

  function now(): PhoneSpeech {
    const { session } = controller;
    const st = get(state);
    const { partIndex, offsetMs } = controller.exactly();
    const file = session?.sources[partIndex]?.fileId;
    if (!session || !st || !file || session.undecided) return { v: 1 };
    const sounds = st.playing && get(silence) === null;
    return { v: 1, book: session.bookId, file, ms: Math.round(offsetMs), rate: st.speed, plays: st.playing, sounds, device: deps.deviceId, at: Date.now() };
  }

  return {
    plays: derived(state, (s) => s?.playing === true),
    hear(cb) {
      let last: PhoneSpeech | null = null;
      let lastAt = 0;
      const look = (): void => {
        const next = now();
        const passed = Date.now() - lastAt;
        if (last) {
          const expected = (last.ms ?? 0) + (last.sounds ? passed * (last.rate ?? 1) : 0);
          const isSame = last.book === next.book && last.file === next.file && last.rate === next.rate && last.plays === next.plays && last.sounds === next.sounds;
          // A timer of one second comes a little early or late.
          if (isSame && Math.abs((next.ms ?? 0) - expected) < JUMP_MS && passed < (next.plays ? TELL_EVERY_MS - 50 : PULSE_MS)) return;
        }
        last = next;
        lastAt = Date.now();
        cb(next);
      };
      look();
      const timer = setInterval(look, TELL_EVERY_MS);
      // After whatever else hears of the change: the player's clock is set by then.
      const stops = [state.subscribe(() => queueMicrotask(look)), silence.subscribe(() => queueMicrotask(look))];
      let isOver = false;
      const inner = cb;
      cb = (s) => void (!isOver && inner(s));
      return () => {
        isOver = true;
        clearInterval(timer);
        stops.forEach((s) => s());
      };
    },
    async ask(what: PhoneAsk) {
      const isOpen = 'book' in what && controller.currentBookId === what.book;
      if (what.do === 'pause') await controller.pausePlaying().catch(() => {});
      else if (!isOpen) return { ok: false, said: now() };
      else if (what.do === 'play') {
        if (!get(state)?.playing) await controller.togglePlay().catch(() => {});
      } else {
        const partIndex = controller.session?.sources.findIndex((s) => s.fileId === what.file) ?? -1;
        if (partIndex < 0) return { ok: false, said: now() };
        await controller.seekFromOutside(partIndex, what.ms);
      }
      return { ok: true, said: now() };
    },
  };
}

/**
 * The player's own word for linked devices, from the native part: that one plays on while the page sleeps, and says the
 * same to an e-reader over Bluetooth (`Teller.kt`).
 */
import { readable } from 'svelte/store';
import type { PhoneAsk, PhoneSpeech, VoiceTeller } from '../types';
import type { BardPlugin } from './bridge';
import type { NativeLink } from './nativeLink';

/** So long the player may take to do what was asked. */
const DONE_MS = 3_000;

const isDone = (what: PhoneAsk, said: PhoneSpeech): boolean =>
  what.do === 'pause' ? !said.plays : what.do === 'play' ? said.book === what.book && !!said.plays : said.book === what.book && said.file === what.file;

export function nativeTeller(plugin: BardPlugin, link: () => NativeLink): VoiceTeller {
  let hearers = 0;
  /** Another hearer hears how it stands now too: turning it on says so. */
  function hear(cb: (said: PhoneSpeech) => void): () => void {
    const stop = link().on('voice', ({ said }) => cb(said));
    hearers++;
    void plugin.hearVoice({ on: true }).catch(() => {});
    return () => {
      stop();
      if (--hearers === 0) void plugin.hearVoice({ on: false }).catch(() => {});
    };
  }
  return {
    plays: readable(false, (set) => link().on('state', ({ wants }) => set(wants))),
    hear,
    ask: (what) =>
      new Promise((resolve, reject) => {
        let last: PhoneSpeech = { v: 1 };
        let isAsked = false;
        const end = (ok: boolean): void => {
          clearTimeout(timer);
          stop();
          resolve({ ok, said: last });
        };
        const timer = setTimeout(() => end(false), DONE_MS);
        const stop = hear((said) => {
          last = said;
          if (isAsked && isDone(what, said)) queueMicrotask(() => end(true));
        });
        plugin.askVoice(what).then(
          () => {
            isAsked = true;
            void plugin.hearVoice({ on: true }).catch(() => {}); // it may be so already
          },
          (e: unknown) => {
            clearTimeout(timer);
            stop();
            reject(e as Error);
          },
        );
      }),
  };
}

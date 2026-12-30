/** Plan 2.3: between Bard's page and the small player at the tray, which is a page of its own. */
import type { Readable } from 'svelte/store';
import type { TrayAsk, TrayNow } from '../../types';

const NAME = 'bard-tray';
/** The small player says this often that it is there, and hears nothing once it was silent for `GONE_MS`. */
const HERE_MS = 1_000;
const GONE_MS = 2_500;

type ToBard = { here: true } | TrayAsk;

/** Bard's side. `now` is only listened to, and sent, while somebody looks. */
export function serveTray(now: Readable<TrayNow | null>, act: (ask: TrayAsk) => void): () => void {
  const line = new BroadcastChannel(NAME);
  let listening: (() => void) | null = null;
  let gone: ReturnType<typeof setTimeout> | undefined;
  const stop = (): void => {
    clearTimeout(gone);
    listening?.();
    listening = null;
  };
  line.onmessage = ({ data }: MessageEvent<ToBard>) => {
    clearTimeout(gone);
    gone = setTimeout(stop, GONE_MS);
    // It is told at once, and then of each change.
    listening ??= now.subscribe((n) => line.postMessage(n));
    if (!('here' in data)) act(data);
  };
  return () => {
    stop();
    line.close();
  };
}

/** The small player's side. */
export function callBard(hear: (now: TrayNow | null) => void): { ask: (ask: TrayAsk) => void; stop: () => void } {
  const line = new BroadcastChannel(NAME);
  line.onmessage = ({ data }: MessageEvent<TrayNow | null>) => hear(data);
  const here = (): void => void (document.visibilityState === 'visible' && line.postMessage({ here: true } satisfies ToBard));
  here();
  const timer = setInterval(here, HERE_MS);
  document.addEventListener('visibilitychange', here);
  return {
    ask: (ask) => line.postMessage(ask),
    stop() {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', here);
      line.close();
    },
  };
}

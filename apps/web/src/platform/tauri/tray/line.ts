/** Plan 2.3: between Bard's page and the small player at the tray, which is a page of its own. */
import type { Readable } from 'svelte/store';
import type { TrayAsk, TrayNow } from '../../types';

const NAME = 'bard-tray';
/** The small player says this often that it is there, and hears nothing once it was silent for longer than `GONE_MS`. */
const HERE_MS = 1_000;
const GONE_MS = 2_500;

type ToBard = { here: true } | TrayAsk;

/** Bard's side. What is drawn is only sent while somebody looks. */
export function serveTray(now: Readable<TrayNow | null>, act: (ask: TrayAsk) => void): () => void {
  const line = new BroadcastChannel(NAME);
  let heardAt = -Infinity;
  let latest: TrayNow | null = null;
  const stop = now.subscribe((n) => {
    latest = n;
    if (performance.now() - heardAt < GONE_MS) line.postMessage(n);
  });
  line.onmessage = ({ data }: MessageEvent<ToBard>) => {
    heardAt = performance.now();
    if ('here' in data) line.postMessage(latest);
    else act(data);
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

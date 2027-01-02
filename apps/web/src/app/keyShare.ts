/**
 * Keys from one linked device for another: the Google key of Bard's apps, and those of Gemini and Claude. They go over
 * the line between the two, encrypted, and never to Drive. Who has them is asked on the screen there, each time.
 */
import { get, writable, type Readable } from 'svelte/store';
import type { LinkedDevice, Links } from './links';

export const SHARED_KEYS = ['google', 'gemini', 'claude'] as const;
export type SharedKey = (typeof SHARED_KEYS)[number];
export type KeysGiven = Partial<Record<SharedKey, string>>;

export interface KeyShare {
  /** What each linked device could give, by its id. */
  offers: Readable<Record<string, SharedKey[]>>;
  /** Another device asks for these. */
  asked: Readable<{ device: LinkedDevice; keys: SharedKey[] } | null>;
  answer(yes: boolean): Promise<void>;
  /** Null: they said no, or nothing. */
  ask(deviceId: string, keys: SharedKey[]): Promise<KeysGiven | null>;
  stop(): void;
}

/** So long the listener has to get to the other device and say yes. */
const WAIT_MS = 2 * 60_000;
const LONGEST = 400;

const known = (keys: unknown): SharedKey[] => (Array.isArray(keys) ? SHARED_KEYS.filter((k) => keys.includes(k)) : []);

export function createKeyShare(deps: {
  links: Pick<Links, 'devices' | 'send' | 'onWord'>;
  /** Those that this device has, as they change. */
  has: Readable<SharedKey[]>;
  read(key: SharedKey): Promise<string | null>;
}): KeyShare {
  const { links, has } = deps;
  const offers = writable<Record<string, SharedKey[]>>({});
  const asked = writable<{ device: LinkedDevice; keys: SharedKey[]; n: number } | null>(null);
  let askedUntil: ReturnType<typeof setTimeout> | undefined;
  /** What this device waits for: nothing else is taken from anybody. */
  let waits: { id: string; n: number; keys: SharedKey[]; done(given: KeysGiven | null): void } | null = null;
  let count = 0;
  let there = new Set<string>();

  const tell = (id: string): void => void links.send(id, { t: 'has', keys: get(has) });
  const close = (): void => {
    clearTimeout(askedUntil);
    asked.set(null);
  };
  const stops = [
    links.devices.subscribe((devices) => {
      const now = new Set(devices.map((d) => d.id));
      for (const id of now) if (!there.has(id)) tell(id);
      there = now;
      if (Object.keys(get(offers)).some((id) => !now.has(id))) offers.update((all) => Object.fromEntries(Object.entries(all).filter(([id]) => now.has(id))));
      const open = get(asked);
      if (open && !now.has(open.device.id)) close();
      if (waits && !now.has(waits.id)) waits.done(null);
    }),
    has.subscribe(() => there.forEach(tell)),
    links.onWord((id, word) => {
      if (word.t === 'has') offers.update((all) => ({ ...all, [id]: known(word.keys) }));
      else if (word.t === 'keysAsk') {
        const device = get(links.devices).find((d) => d.id === id);
        const keys = known(word.keys).filter((k) => get(has).includes(k));
        // One question at a time.
        if (!device || !keys.length || get(asked)) return void links.send(id, { t: 'keys', n: word.n, keys: null });
        asked.set({ device, keys, n: word.n });
        askedUntil = setTimeout(close, WAIT_MS);
      } else if (word.t === 'keys' && waits?.id === id && waits.n === word.n) {
        const { keys: wanted, done } = waits;
        if (!word.keys || typeof word.keys !== 'object') return done(null);
        const given: KeysGiven = {};
        for (const k of wanted) {
          const text = word.keys[k];
          if (typeof text === 'string' && text && text.length <= LONGEST) given[k] = text;
        }
        done(given);
      }
    }),
  ];

  return {
    offers,
    asked,
    async answer(yes) {
      const now = get(asked);
      if (!now) return;
      close();
      const keys: Record<string, string> = {};
      for (const k of yes ? now.keys : []) {
        const text = await deps.read(k).catch(() => null);
        if (text) keys[k] = text;
      }
      links.send(now.device.id, { t: 'keys', n: now.n, keys: yes ? keys : null });
    },
    ask(deviceId, keys) {
      waits?.done(null);
      const n = ++count;
      return new Promise((resolve) => {
        const timer = setTimeout(() => done(null), WAIT_MS);
        const done = (given: KeysGiven | null): void => {
          clearTimeout(timer);
          if (waits?.n === n) waits = null;
          resolve(given);
        };
        waits = { id: deviceId, n, keys, done };
        if (!links.send(deviceId, { t: 'keysAsk', n, keys })) done(null);
      });
    },
    stop() {
      stops.forEach((s) => s());
      waits?.done(null);
      close();
    },
  };
}

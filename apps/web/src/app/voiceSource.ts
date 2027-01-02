/**
 * Whose voice the page goes along with: that of the phone that was chosen, over Bluetooth, or of whichever linked
 * device plays. For `following.ts` the two are one: a link, and a device to call over it.
 */
import { derived, get, writable, type Readable } from 'svelte/store';
import type { PairedDevice, PhoneAsk, PhoneLink, PhoneSpeech } from '../platform/types';
import type { LinkedDevice, Links } from './links';

const OVER = 'link:';
/** A linked device that is gone may be back: its Bard slept, or the Wi-Fi was away. */
const BACK_MS = 2 * 60_000;

export interface VoiceSource {
  link: Pick<PhoneLink, 'call' | 'leave' | 'ask' | 'onSpeech'>;
  device: Readable<PairedDevice | null>;
  /** This linked device is the one to hear, if it speaks. */
  want(deviceId: string): void;
  stop(): void;
}

export function createVoiceSource(deps: {
  links?: Pick<Links, 'devices' | 'ask'>;
  nameOf(device: LinkedDevice): string;
  phone?: PhoneLink;
  paired: Readable<PairedDevice | null>;
}): VoiceSource {
  const { links, phone } = deps;
  const hearers = new Set<(said: PhoneSpeech | null) => void>();
  const device = writable<PairedDevice | null>(null);
  const stops: Array<() => void> = [];
  let paired: PairedDevice | null = null;
  let isPairedHeard = false;
  let all: LinkedDevice[] = [];
  /** The address that is called now. */
  let called: string | null = null;
  let heard: PhoneSpeech | null = null;
  let letGo: ReturnType<typeof setTimeout> | undefined;

  const say = (said: PhoneSpeech | null): void => hearers.forEach((cb) => cb(said));
  const find = (address: string | null | undefined): LinkedDevice | undefined => (address?.startsWith(OVER) ? all.find((d) => OVER + d.id === address) : undefined);
  const plays = (d: LinkedDevice | undefined): boolean => !!d?.said?.plays && !!d.said.book;

  function take(next: PairedDevice | null): void {
    clearTimeout(letGo);
    letGo = undefined;
    const now = get(device);
    if (now?.address !== next?.address || now?.name !== next?.name) device.set(next);
  }
  const asPaired = (d: LinkedDevice): PairedDevice => ({ address: OVER + d.id, name: deps.nameOf(d) });

  function choose(): void {
    const now = get(device);
    const isLinked = now?.address.startsWith(OVER) ?? false;
    const mine = find(now?.address);
    const other = all.find(plays);
    // The one that is heard stays, also while it pauses, until another one speaks.
    if (mine && (plays(mine) || !other)) return take(asPaired(mine));
    if (!isLinked && isPairedHeard) return take(paired);
    if (other) return take(asPaired(other));
    if (isLinked && !mine) return void (letGo ??= setTimeout(() => take(paired), BACK_MS));
    take(paired);
  }

  function tellLinked(): void {
    if (!called?.startsWith(OVER)) return;
    const said = find(called)?.said ?? null;
    if (said === heard) return;
    heard = said;
    say(said);
  }

  stops.push(
    deps.paired.subscribe((p) => {
      paired = phone ? p : null;
      const now = get(device);
      if (!now?.address.startsWith(OVER)) take(paired);
    }),
  );
  if (phone) {
    stops.push(
      phone.onSpeech((said) => {
        isPairedHeard = said?.plays === true;
        if (called && !called.startsWith(OVER)) say(said);
      }),
    );
  }
  if (links) {
    stops.push(
      links.devices.subscribe((devices) => {
        all = devices;
        choose();
        tellLinked();
      }),
    );
  }

  return {
    device: derived(device, (d) => d),
    link: {
      async call(address) {
        called = address;
        heard = null;
        if (address.startsWith(OVER)) return queueMicrotask(tellLinked);
        await phone?.call(address);
      },
      async leave() {
        const was = called;
        called = null;
        isPairedHeard = false;
        if (was && !was.startsWith(OVER)) await phone?.leave();
      },
      async ask(what: PhoneAsk) {
        if (!called?.startsWith(OVER)) return phone?.ask(what) ?? false;
        return (await links?.ask(called.slice(OVER.length), what))?.ok === true;
      },
      onSpeech(cb) {
        hearers.add(cb);
        return () => void hearers.delete(cb);
      },
    },
    want(deviceId) {
      const d = all.find((x) => x.id === deviceId);
      if (d) take(asPaired(d));
    },
    stop() {
      clearTimeout(letGo);
      stops.forEach((s) => s());
    },
  };
}

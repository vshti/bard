/**
 * The listener's devices, linked: while Bard is open on two of them, in the same network, they talk directly. What one
 * plays the others know at once, and can ask it for. Drive only brings them together (`core/link/meeting.ts`).
 */
import { derived, get, writable, type Readable } from 'svelte/store';
import { CARD_PREFIX } from '../core/link/card';
import { createMeeting, type CardBox, type MakePeer } from '../core/link/meeting';
import { wordIn, type Word } from '../core/link/talk';
import type { DriveClient } from '../core/drive/driveClient';
import type { AuthState, PhoneAsk, PhoneSpeech, VoiceTeller } from '../platform/types';
import type { DeviceIdentity } from './device';

export interface LinkedDevice {
  id: string;
  name: string;
  eInk: boolean;
  /** Bard's website in a browser, not its app. */
  web?: boolean;
  /** What its player does, as it said last, and when by this device's clock. */
  said: PhoneSpeech | null;
  heardAt: number;
}

export interface Links {
  /** Those that can be talked to now. */
  devices: Readable<LinkedDevice[]>;
  /** How many others have Bard open, also those that can't be reached. */
  near: Readable<number>;
  isOn: Readable<boolean>;
  /** Null: it didn't answer. */
  ask(deviceId: string, what: PhoneAsk): Promise<{ ok: boolean; said?: PhoneSpeech } | null>;
  /** False when it isn't there. */
  send(deviceId: string, word: Word): boolean;
  onWord(cb: (deviceId: string, word: Word) => void): () => void;
  /** The listener wants another device now. */
  hurry(): void;
  stop(): void;
}

export interface LinksDeps {
  box: CardBox;
  device: DeviceIdentity;
  makePeer: MakePeer;
  teller: VoiceTeller;
  wanted: Readable<boolean>;
  auth: Readable<AuthState>;
  eInk: Readable<boolean>;
  /** This is the website. */
  web?: boolean;
}

export const cardBox = (drive: DriveClient): CardBox => ({
  list: () => drive.appDataFind(CARD_PREFIX),
  get: (name) => drive.appDataGet(name),
  put: (name, text) => drive.appDataPut(name, text),
  del: (name) => drive.appDataDelete(name),
});

/** Every line says something at least this often. */
const PULSE_MS = 5_000;
/** Nothing was heard for so long: it is gone, or its Bard sleeps. */
const SILENT_MS = 16_000;
const ANSWER_MS = 6_000;
/** Off the screen and silent for so long, this device lets go: most are back sooner. */
const LEAVE_MS = 30_000;
/** How often Drive is looked at: after Bard came to the screen, while it plays, and otherwise. An e-reader's battery lasts weeks. */
const LIVELY_MS = 2 * 60_000;
const REST_LIVELY_MS = 5_000;
const REST_PLAYING_MS = 12_000;
const REST_MS = 30_000;
const REST_E_INK_MS = 60_000;

const isVisible = (): boolean => typeof document === 'undefined' || document.visibilityState !== 'hidden';

export function createLinks(deps: LinksDeps): Links {
  const { device, teller } = deps;
  const devices = writable<LinkedDevice[]>([]);
  const near = writable(0);
  const sends = new Map<string, (text: string) => boolean>();
  const heard = new Map<string, number>();
  const hearers = new Set<(deviceId: string, word: Word) => void>();
  const waiting = new Map<number, { from: string; answer: (a: { ok: boolean; said?: PhoneSpeech } | null) => void }>();
  let asks = 0;
  let livelyUntil = 0;

  const say = (deviceId: string, word: Word): boolean => sends.get(deviceId)?.(JSON.stringify(word)) === true;
  const here = (): Word => ({ t: 'here', name: device.name, eInk: get(deps.eInk), ...(deps.web ? { web: true } : {}) });
  const change = (id: string, next: Partial<LinkedDevice>): void => devices.update((all) => all.map((d) => (d.id === id ? { ...d, ...next } : d)));

  const meeting = createMeeting({
    box: deps.box,
    me: { id: device.id, name: () => device.name },
    makePeer: deps.makePeer,
    restMs: () => (Date.now() < livelyUntil ? REST_LIVELY_MS : get(teller.plays) ? REST_PLAYING_MS : get(deps.eInk) ? REST_E_INK_MS : REST_MS),
    onOpen(id, name, send) {
      sends.set(id, send);
      heard.set(id, Date.now());
      devices.update((all) => [...all.filter((d) => d.id !== id), { id, name, eInk: false, said: null, heardAt: 0 }]);
      say(id, here());
      if (last) say(id, { t: 'said', said: last });
      listen();
    },
    onText(id, text) {
      heard.set(id, Date.now());
      const word = wordIn(text);
      if (word) hear(id, word);
    },
    onClosed(id) {
      sends.delete(id);
      heard.delete(id);
      devices.update((all) => all.filter((d) => d.id !== id));
      for (const [n, w] of waiting) if (w.from === id) settle(n, null);
      listen();
    },
    onSeen: (count) => near.set(count),
  });

  function settle(n: number, answer: { ok: boolean; said?: PhoneSpeech } | null): void {
    const w = waiting.get(n);
    waiting.delete(n);
    w?.answer(answer);
  }

  function hear(id: string, word: Word): void {
    switch (word.t) {
      case 'here':
        if (typeof word.name === 'string') change(id, { name: word.name, eInk: word.eInk === true, web: word.web === true });
        break;
      case 'said':
        if (word.said?.v === 1) change(id, { said: word.said, heardAt: Date.now() });
        break;
      case 'ask':
        void teller.ask(word.what).then(
          (a) => say(id, { t: 'done', n: word.n, ...a }),
          () => say(id, { t: 'done', n: word.n, ok: false }),
        );
        break;
      case 'time':
        say(id, { t: 'timeIs', n: word.n, at: Date.now() });
        break;
      case 'done':
        if (word.said?.v === 1) change(id, { said: word.said, heardAt: Date.now() });
        settle(word.n, { ok: word.ok === true, said: word.said });
        break;
    }
    for (const cb of [...hearers]) cb(id, word);
  }

  // ---- what this device says, only while somebody listens
  let last: PhoneSpeech | null = null;
  let stopHearing: (() => void) | null = null;
  let pulse: ReturnType<typeof setInterval> | undefined;
  let spokeAt = 0;
  function listen(): void {
    const isHeard = sends.size > 0;
    if (isHeard === (stopHearing !== null)) return;
    if (!isHeard) {
      stopHearing?.();
      stopHearing = last = null;
      clearInterval(pulse);
      return;
    }
    stopHearing = () => {};
    stopHearing = teller.hear((said) => {
      // At rest it has nothing new to say.
      const isSame = !!last && !said.plays && !last.plays && last.book === said.book && last.file === said.file && last.ms === said.ms;
      last = said;
      if (isSame) return;
      spokeAt = Date.now();
      for (const id of sends.keys()) say(id, { t: 'said', said });
    });
    pulse = setInterval(() => {
      for (const [id, at] of [...heard]) if (Date.now() - at > SILENT_MS) meeting.drop(id);
      if (Date.now() - spokeAt < PULSE_MS - 500) return;
      for (const id of sends.keys()) say(id, here());
    }, PULSE_MS);
  }

  // ---- when it is linked at all
  let isUp = false;
  let leaving: ReturnType<typeof setTimeout> | undefined;
  const wants = derived([deps.wanted, deps.auth], ([on, auth]) => on && auth === 'signed-in');
  /** Of several windows of one browser only one is this device. */
  let holdsLock = false;
  let letGo: (() => void) | null = null;
  let asksLock = false;
  function lock(): boolean {
    const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
    if (holdsLock || !locks) return true;
    if (asksLock) return false;
    asksLock = true;
    void locks
      .request(`bard-link-${device.id}`, () => {
        holdsLock = true;
        asksLock = false;
        void update();
        return new Promise<void>((resolve) => (letGo = resolve));
      })
      .catch(() => (asksLock = false));
    return false;
  }

  function update(): void {
    const isThere = isVisible() || get(teller.plays);
    if (get(wants) && isThere) {
      clearTimeout(leaving);
      leaving = undefined;
      if (!isUp && lock()) {
        isUp = true;
        livelyUntil = Date.now() + LIVELY_MS;
        meeting.start();
      }
    } else if (isUp && !get(wants)) leave();
    else if (isUp) leaving ??= setTimeout(leave, LEAVE_MS);
  }
  function leave(): void {
    clearTimeout(leaving);
    leaving = undefined;
    if (!isUp) return;
    isUp = false;
    near.set(0);
    void meeting.stop();
    letGo?.();
    letGo = null;
    holdsLock = false;
  }
  function hurry(): void {
    livelyUntil = Date.now() + LIVELY_MS;
    if (isUp) meeting.hurry();
  }
  const onVisible = (): void => {
    update();
    if (isVisible()) hurry();
  };
  const stops = [wants.subscribe(update), teller.plays.subscribe(update)];
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);
  const onOnline = (): void => hurry();
  globalThis.window?.addEventListener('online', onOnline);

  return {
    devices,
    near,
    isOn: wants,
    send: say,
    ask(deviceId, what) {
      const n = ++asks;
      return new Promise((resolve) => {
        waiting.set(n, { from: deviceId, answer: resolve });
        if (!say(deviceId, { t: 'ask', n, what })) return settle(n, null);
        setTimeout(() => settle(n, null), ANSWER_MS);
      });
    },
    onWord(cb) {
      hearers.add(cb);
      return () => hearers.delete(cb);
    },
    hurry,
    stop() {
      stops.forEach((s) => s());
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible);
      globalThis.window?.removeEventListener('online', onOnline);
      leave();
    },
  };
}

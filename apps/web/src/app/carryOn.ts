/**
 * Another linked device plays a book, and one tap has it go on here, at the same word: that one pauses and says where,
 * and the player here starts there. Drive hears of the place as after any pause; nothing here waits for it.
 */
import { derived, get, writable, type Readable } from 'svelte/store';
import type { PhoneSpeech } from '../platform/types';
import type { Book, Library } from '../core/types';
import type { Place } from '../core/sync/place';
import type { IndexEntry } from '../core/library/index';
import type { ControllerOpenResult } from '../core/player/controller';
import type { LinkedDevice, Links } from './links';

export interface Playing {
  device: LinkedDevice;
  book: Book;
}

export interface CarryOn {
  /** What plays on another device and could go on here. */
  offer: Readable<Playing | null>;
  /** The listener wants it here. Rejects when it couldn't; then it plays on there. */
  here(playing: Playing): Promise<void>;
  /** Not now: the offer stays away until that device plays another book, or has paused for a while. */
  dismiss(): void;
  stop(): void;
}

export class NoAnswerError extends Error {
  constructor(readonly device: string) {
    super(`${device} doesn't answer.`);
  }
}

/** A pause of this length is a new listening. */
const ANEW_MS = 10 * 60_000;

/** A place that it has said, as the player takes it. An index entry helps to tell the time in the book. */
export function placeOfSpeech(said: PhoneSpeech, entry: Pick<IndexEntry, 'parts'> | undefined): Place | null {
  if (!said.file) return null;
  let before = 0;
  for (const part of entry?.parts ?? []) {
    if (part.fileId === said.file) break;
    before += part.durationMs;
  }
  const ms = Math.max(0, said.ms ?? 0);
  return { partFileId: said.file, partOffsetMs: ms, bookPositionMs: before + ms };
}

export function createCarryOn(deps: {
  links: Pick<Links, 'devices' | 'ask'>;
  library: Readable<Library>;
  entry(bookId: string): IndexEntry | undefined;
  /** This device plays. */
  plays: Readable<boolean>;
  /** The page goes along with it already. */
  follows?: Readable<string | null>;
  open(book: Book, at: Place): Promise<ControllerOpenResult>;
  play(bookId: string): Promise<void>;
  show(book: Book): void;
}): CarryOn {
  const { links, library } = deps;
  const dismissed = writable<{ id: string; book: string } | null>(null);
  let pausedSince: number | null = null;
  let shown: Playing | null = null;

  const offer = derived(
    [links.devices, library, deps.plays, dismissed],
    ([devices, lib, plays, no]): Playing | null => {
      if (plays) return null;
      for (const device of devices) {
        const { said } = device;
        const book = said?.plays && said.book ? lib.books[said.book] : undefined;
        if (book && !(no?.id === device.id && no.book === book.id)) return { device, book };
      }
      return null;
    },
  );
  // The same one is no news, though it says something every second.
  const calm = derived<typeof offer, Playing | null>(offer, (next, set) => {
    if (next?.device.id !== shown?.device.id || next?.book !== shown?.book || next?.device.name !== shown?.device.name) set((shown = next));
  }, null);

  const stop = links.devices.subscribe((devices) => {
    const no = get(dismissed);
    if (!no) return;
    const said = devices.find((d) => d.id === no.id)?.said;
    if (said?.plays && said.book === no.book) pausedSince = null;
    else if (said?.plays) dismissed.set(null);
    else if (pausedSince === null) pausedSince = Date.now();
    else if (Date.now() - pausedSince > ANEW_MS) dismissed.set(null);
  });

  return {
    offer: calm,
    async here({ device, book }) {
      const answer = await links.ask(device.id, { do: 'pause' });
      const said = answer?.said;
      const at = said?.book === book.id ? placeOfSpeech(said, deps.entry(book.id)) : null;
      if (!answer?.ok || !at) throw new NoAnswerError(device.name);
      try {
        const opened = await deps.open(book, at);
        if (opened.kind === 'superseded') return;
      } catch (err) {
        void links.ask(device.id, { do: 'play', book: book.id });
        throw err;
      }
      deps.show(book);
      await deps.play(book.id);
    },
    dismiss() {
      const now = get(offer);
      if (now) dismissed.set({ id: now.device.id, book: now.book.id });
      pausedSince = null;
    },
    stop,
  };
}

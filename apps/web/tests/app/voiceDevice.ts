/**
 * Plan 4.3 Task 5: a device with a narrated ebook: a real controller, sync engine and reading place over one Drive in
 * memory, and a player whose sound runs with the (fake) clock.
 */
import { vi } from 'vitest';
import { createVoice, heldPage, type Voice, type VoiceState } from '../../src/app/voice';
import type { OpenedBook } from '../../src/app/reading';
import type { IndexEntry } from '../../src/core/library';
import { heldKey, ReadingPlace, type PlaceState } from '../../src/core/reading/readingPlace';
import { toFilePlace, toTextPlace, type TextPlace } from '../../src/core/reading/units';
import type { FilePlace } from '../../src/core/sync/place';
import type { Book } from '../../src/core/types';
import { twoChapters } from '../fakes/narration';
import { BOOK, device, Kv, type Drive, type Player } from '../core/player/placeDevices';

export const n = twoChapters();
export const PAGE = 500; // ten sentences
export const textBook = { id: BOOK, title: BOOK, epub: { fileId: 'E' } } as unknown as Book;
export const entry: IndexEntry = { bookId: BOOK, partsKey: 'E', meta: { title: BOOK }, ebook: { narrated: true }, parts: n.parts.parts, chapters: n.chapters };
export const filed = (chapter: number, unit: number): FilePlace => toFilePlace({ chapter, unit }, 'E', n.table.chapters);

/** Its sound runs with the clock, and is told four times a second, as a browser does. */
function run(player: Player, lengths: number[]): { rate: number } {
  const p = player as unknown as { ms: number; part: number; state: string; where: unknown; play(): Promise<void>; pause(): void; seek(part: number, ms: number): Promise<void>; setRate(r: number): void; emit(s: string): void; hear(part: number, min: number): void };
  const own = { rate: 1 };
  let since = 0;
  let ticks: ReturnType<typeof setInterval> | undefined;
  const count = (): void => {
    if (p.state !== 'playing') return;
    p.ms += (Date.now() - since) * own.rate;
    since = Date.now();
    while (p.ms >= lengths[p.part]!) {
      if (p.part === lengths.length - 1) {
        p.ms = lengths[p.part]!;
        clearInterval(ticks);
        return p.emit('ended');
      }
      p.ms -= lengths[p.part++]!;
    }
  };
  const [play, pause] = [p.play.bind(p), p.pause.bind(p)];
  p.where = () => (count(), { partIndex: p.part, offsetMs: p.ms });
  p.play = async () => {
    since = Date.now();
    clearInterval(ticks);
    ticks = setInterval(() => (count(), p.state === 'playing' ? p.hear(p.part, p.ms / 60_000) : clearInterval(ticks)), 250);
    await play();
  };
  p.pause = () => {
    count();
    clearInterval(ticks);
    if (p.state === 'playing') p.hear(p.part, p.ms / 60_000);
    pause();
  };
  p.seek = async (part, ms) => void (count(), (since = Date.now()), Object.assign(p, { part, ms }));
  p.setRate = (r) => void (count(), (own.rate = r));
  return own;
}

export function voiceDevice(drive: Drive, id: string, { follow = true, around = undefined as ((voice: Voice) => Voice & { stop(): void }) | undefined } = {}) {
  const kv = new Kv();
  const d: ReturnType<typeof device> = device(drive, id, { narration: n, follow, kv, heldPage: (bookId) => heldPage(bookId, { local: kv, sync: d.sync, deviceName: id }) });
  const sound = run(d.player, n.parts.parts.map((p) => p.durationMs));
  let inLibrary = textBook;
  let gets: Promise<unknown> = Promise.resolve();
  let isKnown = true;
  const own = createVoice({
    controller: d.controller,
    reading: { narrationOf: async () => (await gets, n), heard: () => (isKnown ? n : undefined) },
    sync: d.sync,
    local: d.kv,
    openBook: async (book, opts) => ((await d.controller.openHere(book, entry, opts!.at!)) ? { kind: 'none' } : { kind: 'superseded' }),
    book: () => inLibrary,
  });
  const voice = around?.(own) ?? own;
  let state!: VoiceState;
  voice.state.subscribe((s) => (state = s));
  let placeState!: PlaceState;
  /** The page on the screen. */
  let page: TextPlace = { chapter: 0, unit: 0 };
  let place: ReadingPlace | null = null;
  let began: FilePlace | null = null;
  let detach: (() => void) | null = null;
  const self = {
    ...d,
    voice,
    sound,
    state: () => state,
    playing: () => d.state().playing,
    place: () => place!,
    placeState: () => placeState,
    page: () => page,
    isOpen: () => place !== null,
    /** A newer version of the EPUB is found in Drive. */
    replaced: (book: Book) => void (inLibrary = book),
    /** The narration of the book as it is in Drive now has not been read. */
    unread: () => void (isKnown = false),
    /** The narration takes until this to be read. */
    slowly: (p: Promise<unknown>) => void (gets = p),
    held: () => d.kv.map.get(heldKey(BOOK)) as { place: FilePlace; at: string } | undefined,
    /** What this device would open at. A held page is dropped at the next opening when something was heard after it. */
    stored(): TextPlace {
      const [held, record] = [self.held(), d.local()];
      const mine = record?.deviceId === id ? record : record?.pendingConflict?.find((e) => e.deviceId === id);
      const isLate = held && !(mine && Date.parse(mine.listenedAt!) > Date.parse(held.at));
      return toTextPlace(isLate ? held.place : (mine ?? record), 'E', n.table.chapters);
    },
    async read(): Promise<void> {
      await self.begin();
      self.join();
    },
    /** The reader looks up its place; the voice doesn't know of it yet. */
    async begin(): Promise<void> {
      await d.controller.savesDone().catch(() => {});
      const opening = new ReadingPlace({
        sync: d.sync,
        local: d.kv,
        bookId: BOOK,
        follow: () => follow,
        parts: () => n.parts,
        goTo: async (p) => void (page = pageWith(toTextPlace(p, 'E', n.table.chapters))),
        reachable: async () => !d.net.offline,
        now: () => Date.now(),
      });
      const start = await opening.start(undefined, { resting: d.controller.isPlaying(BOOK) });
      opening.state.subscribe((s) => (placeState = s));
      page = pageWith(start ? toTextPlace(start, 'E', n.table.chapters) : { chapter: 0, unit: 0 });
      place = opening;
      began = start;
    },
    join(): void {
      const [opening, start] = [place!, began];
      detach = voice.attach({ book: textBook, place: opening, start } as unknown as OpenedBook, () => ({ place: page, end: { ...page, unit: page.unit + PAGE } }));
    },
    close(): void {
      detach?.();
      place?.stop();
      detach = place = null;
    },
    /** Looks at a page; `turn` also reads it. */
    look: (chapter: number, unit: number) => void (page = { chapter, unit }),
    async turn(chapter: number, unit: number): Promise<void> {
      page = { chapter, unit };
      await Promise.all([place!.turned({ place: filed(chapter, unit), atEnd: false }), vi.advanceTimersByTimeAsync(0)]);
    },
  };
  return self;
}

const pageWith = (p: TextPlace): TextPlace => ({ chapter: p.chapter, unit: Math.floor(p.unit / PAGE) * PAGE });

/** Plays from the page on; Drive's answer needs the clock. */
export async function listen(d: ReturnType<typeof voiceDevice>, ms = 0): Promise<void> {
  const played = d.voice.play();
  await vi.advanceTimersByTimeAsync(ms);
  await played;
}

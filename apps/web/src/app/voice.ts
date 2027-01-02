/**
 * The voice of a narrated ebook and its page (plan 4.3 Task 5): who has the place, and which sentence is spoken.
 *
 * There is one player. While it speaks, the place is the voice's, whatever page is looked at. Paused, it is the
 * page's while the reader is open, and the player stands back (`PlayerController.park`). The one that hasn't the
 * place writes nothing and asks Drive nothing.
 */
import { writable, type Readable } from 'svelte/store';
import { speedStep } from '../core/library/bookSound';
import { partsKeyOf } from '../core/library/index';
import type { Narration, Sentence } from '../core/reading/narration';
import { heldKey, type ReadPage } from '../core/reading/readingPlace';
import { isHeard, toFilePlace, type TextPlace } from '../core/reading/units';
import type { PlayerController } from '../core/player/controller';
import type { FilePlace } from '../core/sync/place';
import { listenedAtOf, timeOf, type ConflictEntry } from '../core/sync/records';
import type { SyncEngine } from '../core/sync/syncEngine';
import type { Book } from '../core/types';
import type { KeyValueStore } from '../platform/types';
import type { AppContext } from '../ui/stores/app';
import type { BookSound } from './bookSound';
import type { OpenedBook, Reading, Unreadable } from './reading';

/**
 * `over`: nothing more is spoken from this page on. `sound`: it can't be played. `changed`: the page is an older version
 * of the book. `phone`: the phone whose voice it goes along with doesn't answer.
 */
export type VoiceStatus = 'ready' | 'getting' | 'over' | 'sound' | 'changed' | 'phone' | Unreadable;

export interface VoiceState {
  /** The book whose page is open; null without one. */
  bookId: string | null;
  playing: boolean;
  /** The one that is spoken, or was last: Play goes on with it while the page shows it. */
  sentence: Sentence | null;
  status: VoiceStatus;
  speed: number;
}

export interface Voice {
  state: Readable<VoiceState>;
  /** The reader shows this book. `page`: what it shows. The function it gives says that the reader closes. */
  attach(opened: OpenedBook, page: () => { place: TextPlace; end: TextPlace } | null): () => void;
  /** Speaks from the page on: from the exact moment heard last when that is on it. Never rejects; `status` says why not. */
  play(): Promise<void>;
  /** Speaks from the sentence that holds this place, or from the next one after it, also when it speaks already. */
  playFrom(place: TextPlace): Promise<void>;
  /**
   * The player can be shown: it has this book, paused, and stands where Play would start once the reader has closed.
   * Never rejects; when it is false, `status` says why, unless something else was asked for meanwhile.
   */
  ready(): Promise<boolean>;
  pause(): void;
  /** To the next sentence, or back: in a sentence that has gone on for a moment, to its start. Gives where it went, if anywhere. */
  skip(by: 1 | -1): Promise<Sentence | null>;
  /** For this book. While it isn't in the player, it counts from the next Play on. */
  setSpeed(rate: number): void;
  /** Plan 4.5: the place has come back from the native part. The page has it again, or goes along with what plays. */
  back(): Promise<void>;
  /** The sentence spoken now, while this book plays. */
  spokenNow(bookId: string): Sentence | null;
  /** Only where another device can be the voice (`following.ts`). `want`: the book that is opened next goes along at once. */
  phone?: { state: Readable<PhoneState>; follow(): void; want(): void; leave(): void };
}

export interface PhoneState {
  name: string;
  /** The page goes along with it, or would if it weren't paused. */
  follows: boolean;
  /** It reads this book aloud, and the page doesn't go along. `asks`: the reader hasn't said yet that it shouldn't. */
  offers: 'asks' | 'quietly' | null;
  /** It was followed, and can't be heard any more. */
  lost: boolean;
}

export interface VoiceDeps {
  controller: PlayerController;
  reading: Pick<Reading, 'narrationOf' | 'heard'>;
  sync: Pick<SyncEngine, 'standing' | 'save'>;
  local: KeyValueStore;
  openBook: AppContext['openBook'];
  book(bookId: string): Book | undefined;
  /** Plan 4.5: while the native part has the place, the page doesn't get it. `back` rejects when that takes long. */
  away?: { isAway(): boolean; back(): Promise<unknown> };
  /** A book can have one speed for listening and one for reading along, which counts while its page is open. */
  speeds?: Pick<BookSound, 'readAlong' | 'speedOf' | 'chooseSpeed'>;
}

/** How long Play waits for Drive to say where the book is, as in the player. */
const LOOK_MS = 2000;
/** The storage of the device can fail for a moment. */
const SAVE_AGAIN_MS = [0, 200, 1000];
/** So far into a sentence, "previous" says it again. */
const AGAIN_MS = 1500;
/** The sound's clock and the timer's differ a little. */
const LEAST_WAIT_MS = 15;

interface Page {
  place: TextPlace;
  end: TextPlace;
}

interface Attached {
  bookId: string;
  opened: OpenedBook;
  page(): Page | null;
  /** `ReadingPlace.moves` when the voice stopped: as long as that is so, nothing was read since. */
  stoppedAt: number | null;
  /** The native part had the place since the page had it last. */
  wasAway: boolean;
  /** The reader closes for the player, which is to have the place then, also of pages that Drive hasn't been asked about. */
  toPlayer: boolean;
}

const isBefore = (a: TextPlace, b: TextPlace): boolean => a.chapter < b.chapter || (a.chapter === b.chapter && a.unit < b.unit);

/** Whether any of it is on the page. */
export function isOn(s: Sentence, page: { place: TextPlace; end: TextPlace }): boolean {
  const end = { chapter: s.place.chapter, unit: s.place.unit + s.units };
  return isBefore(s.place, page.end) && isBefore(page.place, end);
}

export function createVoice(deps: VoiceDeps): Voice & { stop(): void } {
  const { controller, reading, sync, local } = deps;
  let now: VoiceState = { bookId: null, playing: false, sentence: null, status: 'ready', speed: 1 };
  const store = writable(now);
  const set = (change: Partial<VoiceState>): void => {
    const next = { ...now, ...change };
    if (next.bookId === now.bookId && next.playing === now.playing && next.sentence?.index === now.sentence?.index && next.status === now.status && next.speed === now.speed) return;
    store.set((now = next));
  };

  const isGetting = (): boolean => now.status === 'getting';

  let attached: Attached | null = null;
  /** Where Play goes on, while the page still shows it. */
  let cursor: { sentence: Sentence; ms: number } | null = null;
  /** Counts what ends a Play that is still on its way. */
  let calls = 0;
  let speaking: string | null = null;
  let speed = 1;
  /** The player takes the speed of the stored place first. */
  let opening = false;

  /** Changes of who has the place, one after another. */
  let turn: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(job: () => Promise<T>): Promise<T> => {
    const run = turn.then(job);
    turn = run.catch(() => {});
    return run;
  };

  /** Until the place is the screens' again. */
  async function here(at: Attached): Promise<void> {
    while (deps.away?.isAway()) {
      at.wasAway = true;
      await deps.away.back().catch(() => {}); // it goes on trying
    }
  }

  const narration = (): Narration | undefined => (attached ? reading.heard(attached.bookId) : undefined);
  const plays = (bookId: string): boolean => speaking === bookId;

  // ---- which sentence, by one timer for each
  let timer: ReturnType<typeof setTimeout> | undefined;
  function follow(): void {
    clearTimeout(timer);
    const n = narration();
    if (!attached || !n || !plays(attached.bookId)) return;
    const { partIndex, offsetMs } = controller.exactly();
    set({ sentence: n.at(partIndex, offsetMs) });
    const next = n.nextIn(partIndex, offsetMs);
    if (next !== null) timer = setTimeout(follow, Math.max(LEAST_WAIT_MS, (next - offsetMs) / speed));
  }
  /** Whether the sound isn't where the timer reckons with it: after a jump, or a file later. */
  function strayed(): boolean {
    const { partIndex, offsetMs } = controller.exactly();
    return narration()?.at(partIndex, offsetMs)?.index !== now.sentence?.index;
  }

  const unsubscribe = controller.state.subscribe((s) => {
    const was = speaking;
    const hadSpeed = speed;
    speaking = s.playing ? s.bookId : null;
    speed = s.speed;
    if (!attached) return;
    const { bookId, opened } = attached;
    if (s.bookId === bookId && !opening) {
      opened.place.speed = s.speed;
      set({ speed: s.speed });
    }
    if (plays(bookId)) {
      if (was !== bookId) {
        set({ playing: true, status: 'ready' });
        void attached.opened.place.spoken();
        follow();
      } else if (hadSpeed !== speed || strayed()) follow();
    } else if (was === bookId) {
      clearTimeout(timer);
      cursor = null; // what is chosen from here on counts, and not where it stopped
      set({ playing: false });
      const at = attached;
      at.opened.place.silent();
      at.stoppedAt = at.opened.place.moves;
      void inTurn(() => handToPage(at));
    }
  });

  /** The voice has stopped: its last place is stored, then the page goes on from there. */
  async function handToPage(at: Attached): Promise<void> {
    await here(at);
    const lost = await unsaved();
    await here(at);
    if (attached !== at || plays(at.bookId)) return;
    await parkFor(at, lost);
  }

  /** The place is the page's from now on, whatever the player has. Without this the page would count for nothing any more. */
  async function parkFor(at: Attached, heard?: ReadPage): Promise<void> {
    const { wasAway } = at;
    if (controller.currentBookId === at.bookId) {
      if (!cursor) remember(at);
      controller.park(goOn, () => standsAt(at), sought);
    }
    at.wasAway = false;
    await handBack(at, wasAway, heard);
  }

  /** `follow`: the page goes after the voice, and that is no turn of the reader's. */
  async function handBack(at: Attached, follow: boolean, heard?: ReadPage): Promise<void> {
    const { place } = at.opened;
    const isOnward = at.stoppedAt === place.moves;
    await place.takeBack(heard, { follow });
    if (follow && isOnward) at.stoppedAt = place.moves;
  }

  /** Where Play would start for the page, as `play` has it. After the last words it is the page itself: nothing plays from there. */
  function standsAt(at: Attached): FilePlace | null {
    const n = reading.heard(at.bookId);
    const page = at.page();
    if (!n || !page) return null;
    const from = startFor(n, page, at.stoppedAt === at.opened.place.moves);
    return from ? n.placeAt(from.sentence.file, from.ms) : toFilePlace(page.place, n.epubId, n.table.chapters);
  }

  /** `onward`: the page was only looked at since the voice stopped. */
  function startFor(n: Narration, page: Page, onward: boolean): typeof cursor {
    return cursor && (onward || isOn(cursor.sentence, page)) ? cursor : startOf(n.startingOn(page.place, page.end));
  }

  async function back(): Promise<void> {
    const at = attached;
    if (!at) return;
    at.wasAway = true;
    await inTurn(async () => {
      await here(at);
      if (attached !== at || !at.wasAway) return;
      if (plays(at.bookId)) {
        at.wasAway = false;
        await at.opened.place.spoken();
        return follow();
      }
      let wasHeard = false;
      if (controller.currentBookId === at.bookId) {
        const { record } = await sync.standing(at.bookId);
        if (attached !== at || plays(at.bookId)) return;
        // It was listened to outside: that is where Play goes on.
        wasHeard = !!record && isHeard(record) && controller.isAt(record);
        controller.park(goOn, () => standsAt(at), sought);
      }
      at.wasAway = false;
      await handBack(at, true);
      if (wasHeard && attached === at && !at.opened.place.holds) {
        remember(at);
        at.stoppedAt = at.opened.place.moves;
      }
    });
  }

  /** The player's place is stored; or it can't be, and this is it. */
  async function unsaved(): Promise<ReadPage | undefined> {
    for (const wait of SAVE_AGAIN_MS) {
      if (wait) await new Promise((r) => setTimeout(r, wait));
      await controller.savesDone().catch(() => {});
      const place = controller.unsaved;
      if (!place) return undefined;
      if (wait === SAVE_AGAIN_MS.at(-1)) return { place, atEnd: false };
    }
  }

  function stand(at: typeof cursor): void {
    cursor = at;
    set({ sentence: at?.sentence ?? null });
  }

  function remember(at: Attached): void {
    const n = reading.heard(at.bookId);
    if (!n) return;
    const { partIndex, offsetMs } = controller.exactly();
    const sentence = n.at(partIndex, offsetMs);
    // At the very end there is nothing after it to go on with.
    const isOver = !!sentence && offsetMs >= sentence.endMs && !n.sentence(sentence.index + 1);
    stand(sentence && { sentence, ms: isOver ? sentence.beginMs : offsetMs });
  }

  /** The page of this book has opened, or the last one has closed: the speed of that counts, if the book has two. */
  function changeSpeed(reading: OpenedBook | null, bookId: string): void {
    deps.speeds?.readAlong(reading && bookId);
    const own = deps.speeds?.speedOf(bookId) ?? null;
    if (own === null) return;
    if (reading) reading.place.speed = own;
    if (controller.currentBookId === bookId && own !== speed) controller.setSpeed(own);
  }

  function attach(opened: OpenedBook, page: Attached['page']): () => void {
    const bookId = opened.book.id;
    if (attached && attached.bookId !== bookId) changeSpeed(null, attached.bookId);
    changeSpeed(opened, bookId);
    const at: Attached = (attached = { bookId, opened, page, stoppedAt: null, wasAway: false, toPlayer: false });
    calls++;
    cursor = null;
    set({ bookId, playing: plays(bookId), sentence: null, status: 'ready', speed: controller.currentBookId === bookId ? speed : opened.place.speed });
    if (plays(bookId)) {
      void opened.place.spoken();
      follow();
    } else {
      void inTurn(async () => {
        await here(at);
        const isHere = controller.currentBookId === bookId;
        const lost = isHere ? await unsaved() : undefined;
        if (attached !== at || plays(bookId)) return;
        if (controller.currentBookId === bookId) {
          // Not when the book was read on since, here or elsewhere.
          if (opened.start && controller.isAt(opened.start)) remember(at);
          controller.park(goOn, () => standsAt(at), sought);
        }
        // It spoke when the page's place was looked up, and has stopped since.
        const follow = at.wasAway;
        at.wasAway = false;
        await opened.place.takeBack(lost, { follow });
      });
    }
    return () => {
      if (attached !== at) return;
      const stood = standsAt(at);
      attached = null;
      calls++;
      changeSpeed(null, at.bookId);
      clearTimeout(timer);
      set({ bookId: null, playing: false, sentence: null, status: 'ready' });
      void inTurn(() => leave(at, stood));
    };
  }

  /** The reader has closed, and the player isn't speaking: it stands where the page was. */
  async function leave(at: Attached, stood: FilePlace | null): Promise<void> {
    await here(at);
    const { bookId, opened } = at;
    const isOver = (): boolean => attached?.bookId === bookId || plays(bookId) || controller.currentBookId !== bookId || controller.isSwitching;
    if (isOver()) return;
    // Until the player is there, and if it can't get there: the next Play opens the book anew.
    controller.park(() => void anew(bookId), () => stood);
    await opened.place.done();
    const n = reading.heard(bookId);
    const known = controller.opened;
    if (!n || !known || isOlder(at)) return;
    if (opened.place.holds) {
      // Whether the page counts is still to be told by Drive. In the player the rules are those of an audiobook.
      if (!at.toPlayer) return;
      await takeHeldPage(bookId, { local, sync }).catch(() => {});
      if (isOver() || (await local.get(heldKey(bookId)).catch(() => true))) return;
    }
    const { record } = await sync.standing(bookId);
    if (isOver()) return;
    // Nothing is stored of a book that was only opened: the player stands at its page, and that is no place yet.
    const to = record ?? (at.toPlayer ? stood : null);
    if (to) await controller.openHere(known.book, known.entry, to).catch(() => {});
  }

  async function anew(bookId: string): Promise<void> {
    const book = deps.book(bookId);
    if (!book) return;
    const result = await deps.openBook(book).catch(() => null);
    if (result && result.kind !== 'superseded') await controller.playOpened(bookId);
  }

  /** Play on headphones or the lock screen: whoever only looked around while it spoke goes on where it stopped. */
  function goOn(): void {
    void play(true);
  }

  /** Another device asked for this place while the page here rests: the next Play from outside starts there. */
  async function sought(partIndex: number, ms: number): Promise<void> {
    const at = attached;
    const n = at && (await reading.narrationOf(at.bookId).catch(() => null));
    if (!n || attached !== at || plays(at.bookId)) return;
    const sentence = n.at(partIndex, ms);
    if (!sentence) return;
    stand({ sentence, ms });
    at.stoppedAt = at.opened.place.moves;
  }

  /** The sentence that holds it, else the next. */
  const holding = (n: Narration, place: TextPlace): Sentence | null => n.startingOn(place, { ...place, unit: place.unit + 1 });

  async function playFrom(place: TextPlace): Promise<void> {
    const at = attached;
    if (!at) return;
    if (now.status === 'getting') pause(); // it was to begin elsewhere
    if (!plays(at.bookId)) return play(false, place);
    const n = reading.heard(at.bookId);
    if (!n) return set({ status: 'changed' }); // the book was replaced while it speaks
    const to = holding(n, place);
    if (!to) return set({ status: 'over' });
    await controller.seekPlace(n.placeOf(to));
    follow();
  }

  const play = (fromOutside = false, wanted?: TextPlace): Promise<void> => begin({ fromOutside, wanted });

  async function ready(): Promise<boolean> {
    const at = attached;
    if (!at) return false;
    at.toPlayer = false;
    await begin({ silent: true });
    return attached === at && at.toPlayer;
  }

  /** `silent`: all but the sound. */
  async function begin({ fromOutside = false, wanted, silent = false }: { fromOutside?: boolean; wanted?: TextPlace; silent?: boolean }): Promise<void> {
    const at = attached;
    if (!at || plays(at.bookId) || now.status === 'getting') return;
    const { bookId, opened } = at;
    const call = ++calls;
    const isOff = (): boolean => call !== calls || attached !== at;
    set({ status: 'getting' });
    try {
      const n = await reading.narrationOf(bookId);
      if (isOff()) return;
      if (isOlder(at)) return set({ status: 'changed' });
      if (!opened.place.asks) await opened.place.answered(LOOK_MS);
      // Whoever listens on from here has said that this is the place.
      if (opened.place.asks && !silent) await opened.place.stayHere();
      if (isOff()) return;
      await inTurn(async () => {
        const page = at.page();
        if (isOff() || !page) return;
        // Asked only now: Drive's answer can have moved the page.
        const onward = fromOutside && at.stoppedAt === opened.place.moves;
        const from = wanted ? startOf(holding(n, wanted)) : startFor(n, page, onward);
        if (!from) return set({ status: 'over' });
        // It has the book: it goes to the page when the reader closes.
        if (silent && controller.currentBookId === bookId && controller.opened && !controller.isSwitching) return void (at.toPlayer = true);
        const book = deps.book(bookId);
        if (!book) return;
        await opened.place.rest();
        try {
          const pace = now.speed;
          opening = true;
          const { kind } = await deps.openBook(book, { at: n.placeAt(from.sentence.file, from.ms) }).finally(() => (opening = false));
          if (kind === 'superseded' || isOff()) return;
          if (speed !== pace) controller.setSpeed(pace);
          set({ sentence: from.sentence });
          if (silent) return void (at.toPlayer = true);
          await controller.togglePlay(true, true); // the page has asked Drive
        } finally {
          if (!plays(bookId) && attached === at) {
            stand(from);
            if (controller.currentBookId === bookId) controller.park(goOn, () => standsAt(at), sought);
            await opened.place.takeBack();
          }
        }
      });
    } catch (err) {
      const isRefused = (err as { name?: string }).name === 'NotAllowedError'; // the browser wants another tap
      if (!isOff() && !isRefused) set({ status: err instanceof Error && 'why' in err ? (err.why as Unreadable) : 'sound' });
    } finally {
      if (call === calls && attached === at && isGetting()) set({ status: 'ready' });
    }
  }

  /** The book was replaced in Drive since it was opened: its chapters may not be those of the new narration. */
  function isOlder({ bookId, opened }: Attached): boolean {
    const book = deps.book(bookId);
    return !!book && partsKeyOf(book) !== partsKeyOf(opened.book);
  }

  const startOf = (sentence: Sentence | null): typeof cursor => sentence && { sentence, ms: sentence.beginMs };

  function pause(): void {
    calls++;
    if (now.status === 'getting') set({ status: 'ready' });
    void controller.pausePlaying().catch(() => {}); // a place that could not be stored is tried again
  }

  /** Paused: Play goes on from there, and it is the place in the book. */
  async function standOn(at: Attached, n: Narration, to: Sentence): Promise<Sentence> {
    stand(startOf(to));
    await at.opened.place.turned({ place: toFilePlace(to.place, n.epubId, n.table.chapters), atEnd: false }).catch(() => {});
    return to;
  }

  async function skip(by: 1 | -1): Promise<Sentence | null> {
    const at = attached;
    if (!at || now.status === 'getting') return null;
    if (plays(at.bookId)) {
      const n = reading.heard(at.bookId);
      if (!n) return null;
      const { partIndex, offsetMs } = controller.exactly();
      const current = n.at(partIndex, offsetMs);
      if (!current) return null;
      const to = by < 0 && offsetMs - current.beginMs > AGAIN_MS ? current : n.sentence(current.index + by);
      if (!to) return null;
      await controller.seekPlace(n.placeOf(to));
      follow();
      return to;
    }
    const call = ++calls;
    set({ status: 'getting' });
    try {
      const n = await reading.narrationOf(at.bookId);
      const page = at.page();
      if (call !== calls || attached !== at || !page) return null;
      if (isOlder(at)) return set({ status: 'changed' }), null;
      const current = cursor && isOn(cursor.sentence, page) ? cursor : null;
      const first = n.startingOn(page.place, page.end);
      const to = current
        ? by < 0 && current.ms - current.sentence.beginMs > AGAIN_MS
          ? current.sentence
          : n.sentence(current.sentence.index + by)
        : by > 0 ? first : first && n.sentence(first.index - 1);
      if (!to) {
        set({ status: by > 0 ? 'over' : 'ready' });
        return null;
      }
      return await standOn(at, n, to);
    } catch (err) {
      if (attached === at) set({ status: err instanceof Error && 'why' in err ? (err.why as Unreadable) : 'sound' });
      return null;
    } finally {
      if (attached === at && isGetting()) set({ status: 'ready' });
    }
  }

  return {
    state: { subscribe: store.subscribe },
    attach,
    play: () => play(),
    playFrom,
    ready,
    pause,
    skip,
    back,
    setSpeed(wanted) {
      if (!attached) return;
      const rate = speedStep(wanted); // as the player will have it
      const { bookId, opened } = attached;
      const was = now.speed;
      opened.place.speed = rate;
      if (controller.currentBookId === bookId) controller.setSpeed(rate);
      else set({ speed: rate });
      deps.speeds?.chooseSpeed(bookId, rate, was);
    },
    spokenNow(bookId) {
      if (!plays(bookId)) return null;
      const { partIndex, offsetMs } = controller.exactly();
      return reading.heard(bookId)?.at(partIndex, offsetMs) ?? null;
    },
    stop() {
      clearTimeout(timer);
      unsubscribe();
    },
  };
}

interface HeldPage {
  place: FilePlace;
  finished: boolean;
  at: string;
  over?: unknown;
}

/**
 * A page of this device that its reader was asked about, and hasn't answered: the sync engine takes another device's
 * place for settled, so the player asks. The note goes when the book is opened for reading after something was heard.
 */
export async function heldPage(bookId: string, { local, sync, deviceName }: Pick<VoiceDeps, 'local'> & { sync: Pick<SyncEngine, 'standing' | 'deviceId'>; deviceName: string }): Promise<ConflictEntry | null> {
  const held = await local.get<HeldPage>(heldKey(bookId)).catch(() => undefined);
  if (!held?.over || !held.place?.partFileId) return null;
  const { record } = await sync.standing(bookId);
  const { deviceId } = sync;
  if (record?.deviceId === deviceId && timeOf(listenedAtOf(record)) >= timeOf(held.at)) return null;
  return { ...held.place, deviceId, deviceName, listenedAt: held.at, offline: true };
}

/**
 * Before a narration is opened from Home or the library: pages that were turned here without a connection count as heard
 * on this device then. Drive hasn't been asked about them; from here on the rules are those of an audiobook.
 */
export async function takeHeldPage(bookId: string, { local, sync }: Pick<VoiceDeps, 'local' | 'sync'>): Promise<void> {
  const held = await local.get<HeldPage>(heldKey(bookId)).catch(() => undefined);
  if (!held?.place?.partFileId) return;
  const { record } = await sync.standing(bookId);
  if (record && timeOf(listenedAtOf(record)) > timeOf(held.at)) return;
  if (held.over) return; // read on elsewhere, and nobody has said which counts: `heldPage`
  await sync.save({ bookId, ...held.place, speed: record?.speed ?? 1, finished: held.finished, listenedAt: held.at });
  await local.del(heldKey(bookId));
}

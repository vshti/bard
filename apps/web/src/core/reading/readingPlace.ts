/**
 * Which page counts as the reader's place (plan 4.2 Task 3).
 *
 * An e-reader wakes without a connection. The pages turned then are later than
 * what the phone read meanwhile, but only by the clock: until Drive has been
 * asked they are held on this device, and don't go to the sync engine. Once
 * Drive answers they count at once, unless the book was read on elsewhere. Then
 * the reader decides, and never finds the page moved under a page they turned.
 */
import { writable, type Readable } from 'svelte/store';
import type { KeyValueStore } from '../../platform/types';
import { pickLatest } from '../sync/latest';
import { bookMsOf, equalPlace, filePlaceOf, samePlace, type BookParts, type FilePlace } from '../sync/place';
import {
  entryOf, listenedAtOf, NEVER_LISTENED, sortEntries, timeOf,
  type ConflictEntry, type OpenResult, type PendingOpenResult, type ProgressRecord,
} from '../sync/records';
import { onceStored, type SyncEngine } from '../sync/syncEngine';

export interface ReadPage {
  place: FilePlace;
  /** The last page of the book. */
  atEnd: boolean;
}

export type PlaceBar =
  /** Bard went to a newer place. Goes by itself after a while. */
  | { kind: 'moved'; toMs: number; deviceName?: string; /** What was heard on this device. */ heard?: true }
  /** The book was read on elsewhere. Stays until answered. */
  | { kind: 'elsewhere'; toMs: number; deviceName?: string }
  | null;

export interface PlaceState {
  drive: 'asking' | 'offline' | 'asked';
  bar: PlaceBar;
}

export interface ReadingPlaceDeps {
  sync: Pick<SyncEngine, 'deviceId' | 'open' | 'save' | 'resolve' | 'adopt' | 'answered' | 'lookFailed' | 'onConflict' | 'later' | 'standing' | 'flush'>;
  local: KeyValueStore;
  bookId: string;
  /** "Continue from my last position": off, and Bard asks before it moves. */
  follow(): boolean;
  parts(): BookParts;
  /** Moves the page; writes nothing. */
  goTo(p: FilePlace): Promise<void>;
  /** Whether Drive answers at all, quickly. */
  reachable(signal: AbortSignal): Promise<boolean>;
  now(): number;
  /** Plan 4.5: a page is held on the disk now, or no longer. */
  onHeld?(): void;
}

const HELD_PREFIX = 'reading-held/';
export const heldKey = (bookId: string): string => HELD_PREFIX + bookId;

/** A page turned before Drive was asked. */
interface Held {
  place: FilePlace;
  finished: boolean;
  at: string;
  /** The place kept here when the first of these pages was turned: they go on from that. Null: there was none. */
  on: (FilePlace & { deviceId: string; listenedAt: string }) | null;
  /** A place elsewhere that the reader hasn't said anything about yet, and that the sync engine takes for settled. */
  over?: ConflictEntry;
  /**
   * The page came here with the voice of another device, which keeps the place itself. `still`: no page was turned since,
   * and so there is nothing to store.
   */
  along?: { deviceId: string; place: FilePlace; listenedAt: string; still: boolean };
}

/** The page that is held for a book, unless the reader still has to say whether it counts. */
export async function heldIn(local: KeyValueStore, bookId: string): Promise<{ place: FilePlace; at: string } | null> {
  const held = await local.get<Held>(heldKey(bookId)).catch(() => undefined);
  return held && isPlace(held.place) && !held.over ? { place: held.place, at: held.at } : null;
}

interface Question {
  entry: ConflictEntry;
  /** What the sync engine asks; null: only `Held.over` knows of it. */
  asks: PendingOpenResult | null;
}

/** After waking, Drive is tried this long after the start, then every minute. */
const TRIES_MS = [0, 1000, 2000, 4000, 8000, 15_000];
const LATER_MS = 60_000;
const REACH_MS = 3000;
const OFFLINE_MS = 30_000;
const MOVED_MS = 15_000;
/** Nobody reads one page this long: the device slept, and said nothing. */
const ASLEEP_MS = 5 * 60_000;
/** The place that another device stores when it stops is as late as this before what it said last. */
const ALONG_LATE_MS = 3000;

export class ReadingPlace {
  private readonly store = writable<PlaceState>({ drive: 'asking', bar: null });
  readonly state: Readable<PlaceState> = { subscribe: this.store.subscribe };

  private held: Held | null = null;
  /** Drive has answered since the start or the last waking, and there is no question. */
  private settled = false;
  /** A page was turned, or looked up elsewhere in the book, since then: from now on it doesn't move by itself. */
  private touched = false;
  private question: Question | null = null;
  /** Where Undo goes. */
  private before: ReadPage | null = null;
  /** What this device had stored for the book: pages held from now on go on from that. */
  private base: Held['on'] = null;
  /** The page on the screen that counts, and whether it was one of this device's. */
  private shown: FilePlace | null = null;
  /** It is the last one of the book. */
  private shownEnd = false;
  private hadOwn = false;
  /** Pages were turned, or a question answered, since the start or the last waking. */
  private hasRead = false;
  private lastMs = 0;
  /** Of its narration; stored with the next page. */
  speed = 1;

  /** Every step that weighs or answers, one after another. It can wait for Drive. */
  private queue: Promise<unknown> = Promise.resolve();
  /** The writes of `Held`, which never wait for that. */
  private notes: Promise<unknown> = Promise.resolve();
  private turns = 0;
  /** Counts what makes another page the one that is read: a turn, a look elsewhere, a move by Bard. Not a turn while the voice speaks. */
  moves = 0;
  /** Bard is moving the page; what was turned just before that doesn't count. */
  private moving = false;
  private activeAt = 0;
  private sleeping = false;
  /** The disk's copy of `held`, as this window left or found it. */
  private noted: string | null = null;
  /** Counts the answers: what Drive said before one is out of date. */
  private answers = 0;
  private stopped = false;
  /** Plan 4.3: the voice has the place. */
  private resting = false;
  /** Turned to while the voice was getting ready, or since it stopped: it counts if nothing is spoken after it. `held`: what was held before. */
  private missed: { page: ReadPage; at: string; held: Held | null } | null = null;
  private speaks = false;

  private wakes = 0;
  private wokeAt = 0;
  private tries = 0;
  private looking = false;
  private lookTimer: ReturnType<typeof setTimeout> | null = null;
  private offlineTimer: ReturnType<typeof setTimeout> | null = null;
  private movedTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly unsubscribe: () => void;

  constructor(private readonly deps: ReadingPlaceDeps) {
    this.unsubscribe = deps.sync.onConflict((bookId) => {
      // Both read on without knowing of each other. The page here was turned, so it doesn't move.
      if (bookId !== deps.bookId || this.stopped || this.resting) return;
      this.settled = false;
      this.touched = true;
      this.look(true);
    });
  }

  /**
   * When the book was read or heard last before it was opened, or before the device woke: here, or elsewhere as far as
   * that is known. Null: never.
   */
  get readBefore(): number | null {
    return this.lastMs > timeOf(NEVER_LISTENED) ? this.lastMs : null;
  }
  private readAt(at: string | undefined): void {
    if (at) this.lastMs = Math.max(this.lastMs, timeOf(at));
  }

  /**
   * The page to show now, without asking Drive; `known` is what the library
   * shows for the book. Drive is asked from now on, unless the voice has the place (`resting`). Null: the first page.
   */
  async start(known?: FilePlace, { resting = false } = {}): Promise<FilePlace | null> {
    const { local, bookId, sync } = this.deps;
    this.held = (await local.get<Held>(heldKey(bookId)).catch(() => undefined)) ?? null;
    if (this.held && !isPlace(this.held.place)) this.held = null;
    this.noted = this.held && JSON.stringify(this.held);
    this.readAt(this.held?.at);
    this.resting = resting;
    const { record } = await sync.standing(bookId);
    this.know(record);
    await this.dropOutdated(record);
    this.hadOwn = !!(this.held || record);
    const place = this.held?.place ?? this.ownPlace(record) ?? known;
    this.shown = place ? filePlaceOf(place) : null;
    this.shownEnd = (this.held ?? (place === record ? record : null))?.finished ?? false;
    this.woke();
    return this.shown;
  }

  /**
   * Plan 4.3: the voice has the place from now on. Pages turned while it speaks are not the reader's place, Drive isn't
   * asked, and no bar shows. A page that is held stays on the disk until the voice has stored a later place.
   */
  rest(): Promise<void> {
    if (this.stopped || this.resting) return Promise.resolve();
    this.resting = true;
    this.settled = false;
    this.wakes++; // what Drive says to a question before this is of no use any more
    for (const timer of [this.lookTimer, this.offlineTimer, this.movedTimer]) clearTimeout(timer ?? undefined);
    this.lookTimer = null;
    this.before = null;
    this.set({ bar: null, drive: 'asked' });
    // What was under way ends first, so that it isn't stored over the voice's place.
    return this.run(async () => void (this.question = null));
  }

  /** The voice speaks: the pages turned while it got ready are none. */
  spoken(): Promise<void> {
    const rests = this.rest();
    this.speaks = true;
    const { missed } = this;
    if (!missed) return rests;
    this.missed = null;
    this.held = missed.held;
    return Promise.all([rests, this.note().catch(() => {})]).then(() => {});
  }

  /** The voice has stopped: what is turned from now on is later than what was heard. */
  silent(): void {
    this.speaks = false;
  }

  /**
   * The voice has stopped, and its place is stored: the page has it again, from there on. Drive is asked, as after
   * waking. `heard`: the place of the voice, if it could not be stored. `follow`: Bard was off the screen meanwhile, so
   * the page goes where the voice came to.
   */
  takeBack(heard?: ReadPage, { follow = false } = {}): Promise<void> {
    if (this.stopped || !(this.resting || heard)) return Promise.resolve();
    return this.run(async () => {
      if (!this.resting) return this.heardBefore(heard);
      const { record } = await this.deps.sync.standing(this.deps.bookId);
      if (this.stopped) return;
      this.resting = false;
      const before = this.shown && { place: this.shown, atEnd: this.shownEnd };
      const { missed, base } = this;
      this.missed = null;
      if (missed) this.held = missed.held;
      this.know(record);
      await this.dropOutdated(record);
      this.hadOwn = !!(this.held || record);
      const own = this.ownPlace(record);
      const place = this.held?.place ?? own;
      if (place) this.shown = filePlaceOf(place);
      this.shownEnd = (this.held ?? (place === record ? record : null))?.finished ?? false;
      this.speaks = false;
      const page = missed?.page ?? heard;
      const book = this.deps.parts();
      // A page turned before Bard knew how far the voice had come, off the screen: that comes first, and the page can be had back.
      const isNews = follow && !!missed && !!own && !this.held && !(base && equalPlace(base, own)) && ![before?.place, missed.page.place].some((p) => p && samePlace(p, own, book));
      if (isNews && (await this.goTo(own, this.shownEnd).then(() => true, () => false))) {
        await this.note().catch(() => {}); // the page is on the disk
        this.announce('finished' in own ? entryOf(own) : own, missed.page, own.deviceId === this.deps.sync.deviceId);
      } else if (page) {
        this.shown = page.place;
        this.shownEnd = page.atEnd;
        await this.hold(page, missed?.at ?? new Date(this.deps.now()).toISOString()).catch(() => {});
      } else if (follow && place && !(before && equalPlace(before.place, place))) {
        await this.goTo(place, this.shownEnd).catch(() => {});
        // Off the screen Bard goes to a newer place by itself: the way back is offered now.
        if (before && own && !this.held && own.deviceId !== this.deps.sync.deviceId) this.announce('finished' in own ? entryOf(own) : own, before);
      }
      this.sleeping = false;
      this.wokeAt = 0;
      this.woke();
    });
  }

  /** What was heard before the book was opened here couldn't be stored, so the page opened at an older place. */
  private async heardBefore(heard: ReadPage | undefined): Promise<void> {
    if (!heard || this.stopped || this.turns > 0) return;
    await this.goTo(heard.place, heard.atEnd).catch(() => {});
    if (this.turns > 0) return;
    this.shown = heard.place;
    this.shownEnd = heard.atEnd;
    this.touched = true;
    this.settled = false;
    await this.hold(heard, new Date(this.deps.now()).toISOString()).catch(() => {});
    this.wokeAt = 0;
    this.woke();
  }

  /**
   * The page went along with the voice of another device, which has stopped, or isn't heard here any more: the page has
   * the place again, from there on. That device stores what was heard; here it is only kept until Drive has it, so that
   * the book opens there without a connection too. Also as the book closes.
   */
  along({ place, deviceId, listenedAt }: { place: FilePlace; deviceId: string; listenedAt: string }): Promise<void> {
    if (!this.resting) return Promise.resolve();
    return this.run(async () => {
      if (!this.resting) return;
      const { record } = await this.deps.sync.standing(this.deps.bookId);
      this.resting = false;
      this.speaks = false;
      this.know(record);
      this.hadOwn = true;
      const { missed } = this;
      this.missed = null;
      const at = new Date(this.deps.now()).toISOString();
      this.shown = filePlaceOf(place);
      this.shownEnd = false;
      this.held = { place: this.shown, finished: false, at, on: { ...this.shown, deviceId, listenedAt }, along: { deviceId, place: this.shown, listenedAt, still: true } };
      if (missed) {
        this.shown = missed.page.place;
        this.shownEnd = missed.page.atEnd;
        await this.hold(missed.page, missed.at).catch(() => {});
      } else await this.note().catch(() => {});
      this.sleeping = false;
      this.wokeAt = 0;
      this.woke();
    });
  }

  /** Counts the pages that the reader turned to or looked up. */
  get read(): number {
    return this.turns;
  }

  /** Pages that the reader turned wait here for Drive's answer. */
  get holdsRead(): boolean {
    return !!this.held && !this.held.along?.still;
  }

  /** Waits for Drive's answer, no longer than this; and for what the reader has to say, not at all. */
  answered(limitMs: number): Promise<void> {
    if (this.settled || this.question) return this.run(async () => {});
    return new Promise((resolve) => {
      let stop = (): void => {};
      const timer = setTimeout(end, limitMs);
      function end(): void {
        clearTimeout(timer);
        stop();
        resolve();
      }
      let first = true;
      stop = this.state.subscribe((s) => {
        if (!first && (s.drive !== 'asking' || s.bar)) queueMicrotask(end);
        first = false;
      });
    });
  }

  /** Another device's place waits for the reader's word. */
  get asks(): boolean {
    return this.question !== null;
  }

  /** Pages wait on this device for Drive's answer. */
  get holds(): boolean {
    return this.held !== null;
  }

  /** Everything given to it so far is stored. */
  async done(): Promise<void> {
    await this.run(async () => {});
    await this.notes;
  }

  /** What this device has stored: in an open question the record itself can be another device's. */
  private ownPlace(record: ProgressRecord | null): ProgressRecord | ConflictEntry | null {
    const { deviceId } = this.deps.sync;
    if (!record?.pendingConflict?.length || record.deviceId === deviceId) return record;
    return sortEntries(record.pendingConflict.filter((e) => e.deviceId === deviceId))[0] ?? record;
  }

  /** What was heard here since is later than a page that is still held. */
  private async dropOutdated(record: ProgressRecord | null): Promise<void> {
    const own = this.ownPlace(record);
    if (!this.held || own?.deviceId !== this.deps.sync.deviceId) return;
    const since = timeOf('finished' in own ? listenedAtOf(own) : own.listenedAt) - timeOf(this.held.at);
    // The answer to an open question can be this very page.
    if (since < 0 || (since === 0 && !this.held.over)) return;
    this.held = null;
    await this.note();
  }

  /**
   * The reader turned to this page. It is stored on the device when this resolves.
   * While Bard moves the page there are no turns: the page's own view sees to that.
   */
  turned(page: ReadPage): Promise<void> {
    if (this.stopped || this.moving) return Promise.resolve();
    const now = this.deps.now();
    if (this.resting) {
      if (this.speaks) return Promise.resolve();
      this.moves++;
      // On the disk too: the book can be closed before anything is spoken.
      const at = new Date(now).toISOString();
      this.missed = { page, at, held: this.missed ? this.missed.held : this.held };
      return this.hold(page, at);
    }
    const since = now - this.activeAt; // below 0: the clock was set back
    if (since > ASLEEP_MS || since < 0) this.woke();
    this.activeAt = now;
    this.hasRead = true;
    this.turns++;
    this.moves++;
    this.touched = true;
    this.shown = page.place;
    this.shownEnd = page.atEnd;
    const at = new Date(now).toISOString();
    if (!this.settled) return this.hold(page, at);
    return this.run(async () => {
      if (this.settled) {
        await this.save(page);
        if (this.held?.along) {
          this.held = null;
          await this.note();
        }
      }
      // Asleep or in a conflict since: held, unless a later page already is.
      else if (!this.held) await this.hold(page, at);
    });
  }

  /** The reader looks at another part of the book. That is no place, but the page doesn't move by itself any more. */
  jumped(): void {
    this.touched = true;
    if (!this.speaks) this.moves++;
    this.turns++;
  }

  /** The device was asleep, or Bard out of sight: another device may have read on. */
  woke(): void {
    if (this.stopped || this.resting) return;
    const now = this.deps.now();
    // Two events tell of one waking.
    if (!this.settled && !this.sleeping && this.wakes > 0 && now >= this.wokeAt && now - this.wokeAt < 1000) return;
    this.wakes++;
    this.hasRead = false;
    this.readAt(this.base?.listenedAt);
    this.readAt(this.held?.at);
    this.sleeping = false;
    this.wokeAt = this.activeAt = now;
    this.settled = false;
    if (!this.question) this.touched = !!this.held;
    this.tries = 0;
    this.set({ drive: 'asking' });
    clearTimeout(this.offlineTimer ?? undefined);
    this.offlineTimer = setTimeout(() => this.set({ drive: 'offline' }), OFFLINE_MS);
    this.look(true);
  }

  /** Bard is out of sight: Drive isn't asked until `woke`. */
  asleep(): void {
    if (this.resting) return;
    this.sleeping = true;
    clearTimeout(this.lookTimer ?? undefined);
    this.lookTimer = null;
    clearTimeout(this.offlineTimer ?? undefined);
  }

  /** The device says that it has a connection. Often too early, but worth a try. */
  online(): void {
    if (!this.settled && !this.question && !this.stopped && !this.resting) this.look(true);
  }

  stop(): void {
    this.stopped = true;
    this.unsubscribe();
    for (const timer of [this.lookTimer, this.offlineTimer, this.movedTimer]) clearTimeout(timer ?? undefined);
  }

  dismiss(): void {
    if (this.bar?.kind === 'moved') this.set({ bar: null });
  }

  /** Back to the page before Bard's move. */
  undo(): Promise<void> {
    const { before } = this;
    if (!before) return Promise.resolve();
    this.before = null;
    return this.takeAnswer(async () => {
      const { settled } = this;
      this.settled = false;
      this.set({ bar: null });
      await this.goTo(before.place, before.atEnd);
      // Only here, not on the disk: that waits until the answer is stored.
      this.held = null;
      let record: ProgressRecord;
      try {
        record = await onceStored((stored) => this.deps.sync.resolve(this.deps.bookId, before.place, {}, stored));
      } catch (err) {
        // The page stays, as one that was turned to.
        this.touched = true;
        if (!this.held) await this.hold(before, new Date(this.deps.now()).toISOString()).catch(() => {});
        throw err;
      }
      this.know(record);
      if (record.finished !== before.atEnd && !this.held) await this.save(before);
      if (settled) await this.settle(null);
      else if (!this.held) await this.note();
    });
  }

  /** The other device's place. Undo leads back. */
  goThere(): Promise<void> {
    const { question } = this;
    if (!question) return Promise.resolve();
    return this.answer(question, async () => {
      const { sync, bookId } = this.deps;
      const { entry, asks } = question;
      const here = this.here();
      const { held } = this;
      await this.goTo(entry, asks?.kind === 'other-device' && asks.remote.finished);
      if (here) this.announce(entry, here);
      else this.set({ bar: null });
      // Turned to since; else the page that was left, which no longer counts.
      this.held = null;
      try {
        if (asks?.kind === 'other-device') {
          await sync.answered(bookId, undefined, asks, { there: asks.remote });
        } else {
          const { record } = await sync.standing(bookId);
          if (asks || !record || !equalPlace(record, entry)) {
            // The choice is kept before Drive has answered: after that, the page must not come back.
            await this.note();
            const stored = await onceStored((done) => sync.resolve(bookId, entry, asks ? { asked: asks } : {}, done));
            // Finished was the page that was left.
            if (stored.finished && here?.atEnd && !this.held) await this.save({ place: filePlaceOf(entry), atEnd: false });
          }
        }
      } catch (err) {
        this.held ??= held;
        await this.note().catch(() => {});
        throw err;
      }
      await this.settle(null);
    });
  }

  /** The page here counts, however old the other place is. */
  stayHere(): Promise<void> {
    const { question } = this;
    if (!question) return Promise.resolve();
    return this.answer(question, async () => {
      const { sync, bookId } = this.deps;
      const here = this.here();
      const { held } = this;
      this.set({ bar: null });
      if (here && question.asks) {
        const { asks } = question;
        const record = await onceStored((stored) => sync.resolve(bookId, here.place, { asked: asks }, stored));
        if (record.finished !== here.atEnd) await this.save(here);
      } else if (here) {
        await this.save(here, sync.later(bookId, this.deps.now()));
      }
      await this.settle(held);
    });
  }

  // ---------------------------------------------------------------- storing

  /** The page of this device that counts: turned last, or shown. */
  private here(): ReadPage | null {
    if (this.held) return { place: this.held.place, atEnd: this.held.finished };
    return this.shown ? { place: this.shown, atEnd: this.shownEnd } : null;
  }

  /** Keeps a page until Drive has answered. In step at once; on the disk when this resolves. */
  private hold({ place, atEnd }: ReadPage, at: string): Promise<void> {
    const on = this.held ? this.held.on : this.base;
    const over = this.held?.over ?? (this.question && !this.question.asks ? this.question.entry : undefined);
    const along = this.held?.along;
    this.held = { place, finished: atEnd, at, on, ...(over ? { over } : {}), ...(along ? { along: { ...along, still: false } } : {}) };
    return this.note();
  }

  /** Brings the disk in step with `held`. */
  private note(): Promise<void> {
    const { local, bookId } = this.deps;
    const { held } = this;
    const key = heldKey(bookId);
    const done = this.notes.then(async () => {
      if (held) {
        await local.set(key, held);
        this.noted = JSON.stringify(held);
        return;
      }
      // Another window of Bard may hold a page of its own there.
      const there = await local.get<Held>(key);
      if (there && JSON.stringify(there) === this.noted) await local.del(key);
    });
    this.notes = done.then(() => this.deps.onHeld?.()).catch(() => {});
    return done;
  }

  private know(record: ProgressRecord | undefined | null): void {
    if (record) this.speed = record.speed;
    if (record && this.shown && equalPlace(record, this.shown)) this.shownEnd = record.finished;
    this.base = record ? { ...filePlaceOf(record), deviceId: record.deviceId, listenedAt: listenedAtOf(record) } : null;
    if (record && (!this.hasRead || record.deviceId !== this.deps.sync.deviceId)) this.readAt(listenedAtOf(record));
  }

  private async save({ place, atEnd }: ReadPage, listenedAt?: string): Promise<ProgressRecord> {
    const record = await this.deps.sync.save({
      bookId: this.deps.bookId,
      ...filePlaceOf(place),
      speed: this.speed,
      finished: atEnd,
      ...(listenedAt ? { listenedAt } : {}),
    });
    this.know(record);
    return record;
  }

  /**
   * Nothing is open any more: pages turned from now on count at once, and so
   * does one that was turned while the answer was stored. `done` is the page
   * that the answer was about.
   */
  private async settle(done: Held | null): Promise<void> {
    this.question = null;
    this.settled = true;
    const { held } = this;
    if (held && held !== done) await this.save({ place: held.place, atEnd: held.finished });
    else this.know((await this.deps.sync.standing(this.deps.bookId)).record);
    if (this.held !== held) return;
    this.held = null;
    await this.note();
  }

  // ---------------------------------------------------------------- asking

  /** Asks Drive now, or as the next try. */
  private look(now: boolean): void {
    clearTimeout(this.lookTimer ?? undefined);
    this.lookTimer = null;
    if (this.stopped || this.resting) return;
    const since = Math.max(0, this.deps.now() - this.wokeAt);
    const next = TRIES_MS[this.tries];
    const wait = now ? 0 : next === undefined ? LATER_MS : Math.max(0, next - since);
    this.lookTimer = setTimeout(() => void this.lookOnce(), wait);
  }

  private async lookOnce(): Promise<void> {
    this.lookTimer = null;
    if (this.looking) return; // it looks again when it finds that something has changed
    this.looking = true;
    this.tries++;
    const { wakes, answers } = this;
    let answered = false;
    let outdated = false;
    try {
      const { sync, bookId } = this.deps;
      if (await this.reaches()) {
        const result = await sync.open(bookId);
        if (!this.stopped && wakes === this.wakes && !sync.lookFailed(bookId)) {
          await this.run(async () => {
            outdated = answers !== this.answers;
            if (!outdated) await this.weigh(result);
          });
          answered = !outdated;
        }
      }
    } catch {
      // Drive changed while it was weighed, or can't be reached: the next try.
    } finally {
      this.looking = false;
    }
    if (this.stopped || this.resting) return;
    if (answered && wakes === this.wakes) {
      clearTimeout(this.offlineTimer ?? undefined);
      this.set({ drive: 'asked' });
      // What didn't get through before goes up now that Drive answers; no event may tell of that.
      void this.deps.sync.flush();
      // A conflict was found meanwhile, by an upload.
      if (!this.settled && !this.question && !this.lookTimer) this.look(false);
    } else if (!this.lookTimer) {
      if (wakes !== this.wakes || outdated) this.look(true);
      else if (this.lookWanted) this.look(false);
    }
  }

  /** Out of sight nothing is asked. */
  private get lookWanted(): boolean {
    return !this.sleeping && (typeof document === 'undefined' || document.visibilityState !== 'hidden');
  }

  private async reaches(): Promise<boolean> {
    const giveUp = new AbortController();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        giveUp.abort();
        resolve(false);
      }, REACH_MS);
      this.deps.reachable(giveUp.signal).then(resolve, () => resolve(false)).finally(() => clearTimeout(timer));
    });
  }

  /** What Drive's answer means for the page here. Runs in the queue. */
  private async weigh(result: OpenResult): Promise<void> {
    if (this.stopped || this.resting) return;
    const pending = result.kind === 'conflict' || result.kind === 'other-device' ? result : null;
    const came = await this.weighAlong(pending ? this.elsewhere(pending) : result.kind === 'ok' ? entryOf(result.record) : undefined);
    if (pending) return this.weighQuestion(pending, came);
    if (result.kind === 'ok') {
      const { record } = result;
      this.speed = record.speed;
      const elsewhere = this.readElsewhere(record);
      if (elsewhere) return this.ask({ entry: elsewhere, asks: null });
      if (!this.held && !this.touched && !(this.shown && equalPlace(record, this.shown))) {
        await this.goTo(record, record.finished);
      }
    }
    await this.finishAsking();
  }

  /** Where the voice was that the page went along with. */
  private isAlong(there: ConflictEntry | undefined): boolean {
    const { along } = this.held ?? {};
    if (!along || !there) return false;
    return samePlace(there, along.place, this.deps.parts()) || (there.deviceId === along.deviceId && timeOf(there.listenedAt) <= timeOf(along.listenedAt));
  }

  /** The device with that voice has stored the place by now, or a later one: it is the one that counts. Until then Drive is asked again, for a while. Gives the page's place, if that is settled. */
  private async weighAlong(there: ConflictEntry | undefined): Promise<FilePlace | null> {
    const { along } = this.held ?? {};
    if (!along) return null;
    const isLate = !!there && timeOf(there.listenedAt) >= timeOf(along.listenedAt) - ALONG_LATE_MS;
    if (!isLate && this.tries < TRIES_MS.length) throw new Error('The other device has not stored it yet');
    if (!isLate || !along.still) return null;
    this.held = null;
    this.touched = false;
    await this.note();
    return along.place;
  }

  private elsewhere(pending: PendingOpenResult): ConflictEntry | undefined {
    return pending.kind === 'other-device' ? entryOf(pending.remote) : sortEntries(pending.entries.filter((e) => e.deviceId !== this.deps.sync.deviceId))[0];
  }

  /** The place in `record`, if it is not what the pages held here went on from: nobody asked about it yet. */
  private readElsewhere(record: ProgressRecord): ConflictEntry | null {
    const book = this.deps.parts();
    const { held } = this;
    const known = held?.over ?? (this.question && !this.question.asks ? this.question.entry : undefined);
    const newer = known && timeOf(known.listenedAt) >= timeOf(listenedAtOf(record)) ? known : null;
    if (newer && !(held && samePlace(newer, held.place, book))) return newer;
    if (listenedAtOf(record) === NEVER_LISTENED) return null;
    const isOwn = record.deviceId === this.deps.sync.deviceId;
    if (!isOwn) this.readAt(listenedAtOf(record));
    if (!held) {
      // The first look on a new device, while the reader leafs through the book.
      const far = !this.shown || !samePlace(record, this.shown, book);
      return this.touched && !isOwn && !this.hadOwn && far ? entryOf(record) : null;
    }
    if (samePlace(record, held.place, book) || this.isAlong(entryOf(record))) return null;
    if (held.on && (samePlace(record, held.on, book) || (held.on.deviceId === record.deviceId && held.on.listenedAt === listenedAtOf(record)))) return null;
    // Another window of this device: the later one counts.
    if (isOwn && timeOf(listenedAtOf(record)) <= timeOf(held.at)) return null;
    return entryOf(record);
  }

  private async weighQuestion(pending: PendingOpenResult, came: FilePlace | null): Promise<void> {
    const { sync, bookId } = this.deps;
    const book = this.deps.parts();
    const mine = pending.kind === 'other-device' ? pending.local : pending.entries.find((e) => e.deviceId === sync.deviceId);
    const { latest } = pickLatest(pending, sync.deviceId, book);
    const there = this.elsewhere(pending);
    this.readAt(there?.listenedAt);
    const isThere =
      pending.kind === 'other-device'
        ? !pending.local || timeOf(listenedAtOf(pending.remote)) > timeOf(listenedAtOf(pending.local))
        : latest.deviceId !== sync.deviceId;
    if (pending.kind === 'other-device') this.speed = (isThere ? pending.remote : pending.local)?.speed ?? this.speed;

    const here = this.held?.place ?? came ?? mine;
    const near = this.isAlong(there) || (!!there && !!here && samePlace(there, here, book));
    // Both read on without knowing of each other, and one of them is here: not for Bard to say.
    const crossed = !!mine && !!there && !near && (pending.kind === 'conflict' || !isThere);
    if (there && !near && (crossed || pending.chosen || (isThere && (this.touched || this.held || !this.deps.follow())))) {
      return this.ask({ entry: there, asks: pending });
    }

    const { turns } = this;
    const before = this.here();
    const { held } = this;
    if (pending.kind === 'other-device' && isThere) {
      await onceStored((stored) => sync.adopt(pending.remote, stored));
    } else {
      const own = pending.kind === 'other-device' ? pending.local : null;
      const opts = { listenedAt: latest.listenedAt, ...(own ? { speed: own.speed, finished: own.finished } : {}) };
      await onceStored((stored) => sync.resolve(bookId, latest, opts, stored));
    }
    if (isThere && !held) {
      // Stored, but a page was turned while that took place: it stays, and the reader is asked after all.
      if (turns !== this.turns) return this.ask({ entry: latest, asks: null });
      await this.goTo(latest, pending.kind === 'other-device' && pending.remote.finished);
      if (!near && this.hadOwn && before) this.announce(latest, before);
    }
    await this.finishAsking();
  }

  /** Nothing newer elsewhere: the pages held until now count. */
  private async finishAsking(): Promise<void> {
    const { sync, bookId } = this.deps;
    const { held } = this;
    // The other device will store it. Nothing was read here that it doesn't know.
    if (held?.along?.still) {
      this.settled = true;
      return;
    }
    if (held) {
      const { record } = await sync.standing(bookId);
      // Later than the place they went on from, also if a clock is wrong. Only another window of this device can be later still.
      const ofWindow = record?.deviceId === sync.deviceId && !(held.on?.deviceId === record.deviceId && held.on.listenedAt === listenedAtOf(record));
      const saved = await this.save({ place: held.place, atEnd: held.finished }, record && !ofWindow ? sync.later(bookId, timeOf(held.at)) : held.at);
      // Another window of this device has read on, and its page stayed.
      if (!samePlace(saved, held.place, this.deps.parts())) return this.ask({ entry: entryOf(saved), asks: null });
    }
    const wasAsked = this.question !== null;
    await this.settle(held);
    this.hadOwn = true;
    if (wasAsked && this.bar?.kind === 'elsewhere') this.set({ bar: null });
  }

  private async ask(question: Question): Promise<void> {
    this.question = question;
    this.settled = false;
    this.touched = true;
    // The sync engine takes this one for settled: only this note remembers it, and the page here.
    if (!question.asks) {
      const here = this.hadOwn ? this.here() : null;
      const held = this.held ?? (here && { place: here.place, finished: here.atEnd, at: this.base?.listenedAt ?? new Date(this.deps.now()).toISOString(), on: this.base });
      if (held) {
        this.held = { ...held, over: question.entry };
        await this.note();
      }
    }
    clearTimeout(this.movedTimer ?? undefined);
    this.before = null;
    this.set({ bar: { kind: 'elsewhere', ...this.shownAs(question.entry) } });
  }

  private answer(question: Question, store: () => Promise<void>): Promise<void> {
    return this.takeAnswer(async () => {
      if (this.question === question) await store(); // else answered, or another question by now
    });
  }

  /** What the reader tapped. If it can't be stored Drive is asked again, and then maybe the reader. */
  private takeAnswer(job: () => Promise<void>): Promise<void> {
    this.hasRead = true;
    return this.run(async () => {
      try {
        await job();
      } catch {
        this.look(true);
      } finally {
        this.answers++;
      }
    });
  }

  // ---------------------------------------------------------------- the screen

  /** Rejects when the page can't be shown: then the one on the screen stays, and counts. */
  private async goTo(p: FilePlace, atEnd: boolean): Promise<void> {
    if (this.stopped) return;
    const place = filePlaceOf(p);
    this.moving = true;
    try {
      await this.deps.goTo(place);
      this.moves++;
      this.shown = place;
      this.shownEnd = atEnd;
      this.touched = false;
    } finally {
      this.moving = false;
    }
  }

  private announce(entry: ConflictEntry, before: ReadPage, isHeard = false): void {
    this.before = before;
    this.set({ bar: { kind: 'moved', ...this.shownAs(entry), ...(isHeard ? { heard: true as const } : {}) } });
    clearTimeout(this.movedTimer ?? undefined);
    this.movedTimer = setTimeout(() => {
      this.before = null;
      this.dismiss();
    }, MOVED_MS);
  }

  private shownAs(entry: ConflictEntry): { toMs: number; deviceName?: string } {
    const toMs = bookMsOf(entry, this.deps.parts().parts);
    return entry.deviceId === this.deps.sync.deviceId || !entry.deviceName ? { toMs } : { toMs, deviceName: entry.deviceName };
  }

  private bar: PlaceBar = null;

  private set(change: Partial<PlaceState>): void {
    if (this.stopped) return;
    if (change.bar !== undefined) this.bar = change.bar;
    this.store.update((s) => ({ ...s, ...change }));
  }

  private run<T>(job: () => Promise<T>): Promise<T> {
    const done = this.queue.then(job);
    this.queue = done.catch(() => {});
    return done;
  }
}

function isPlace(p: Partial<FilePlace> | undefined): p is FilePlace {
  return typeof p?.partFileId === 'string' && Number.isFinite(p.partOffsetMs) && Number.isFinite(p.bookPositionMs);
}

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
  | { kind: 'moved'; toMs: number; deviceName?: string }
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
  private hadOwn = false;
  private speed = 1;

  /** Every step that weighs or answers, one after another. It can wait for Drive. */
  private queue: Promise<unknown> = Promise.resolve();
  /** The writes of `Held`, which never wait for that. */
  private notes: Promise<unknown> = Promise.resolve();
  private turns = 0;
  /** Bard is moving the page; what was turned just before that doesn't count. */
  private moving = false;
  private activeAt = 0;
  private stopped = false;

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
      if (bookId !== deps.bookId || this.stopped) return;
      this.settled = false;
      this.touched = true;
      this.look(true);
    });
  }

  /**
   * The page to show now, without asking Drive; `known` is what the library
   * shows for the book. Drive is asked from now on. Null: the first page.
   */
  async start(known?: FilePlace): Promise<FilePlace | null> {
    const { local, bookId, sync } = this.deps;
    this.held = (await local.get<Held>(heldKey(bookId)).catch(() => undefined)) ?? null;
    if (this.held && !isPlace(this.held.place)) this.held = null;
    const { record } = await sync.standing(bookId);
    this.know(record);
    this.hadOwn = !!(this.held || record);
    this.speed = record?.speed ?? 1;
    const place = this.held?.place ?? record ?? known;
    this.shown = place ? filePlaceOf(place) : null;
    this.activeAt = this.deps.now();
    this.woke();
    return this.shown;
  }

  /** The reader turned to this page. It is stored on the device when this resolves. */
  turned(page: ReadPage): Promise<void> {
    if (this.stopped || this.moving) return Promise.resolve();
    const now = this.deps.now();
    if (now - this.activeAt > ASLEEP_MS) this.woke();
    this.activeAt = now;
    this.turns++;
    this.touched = true;
    this.shown = page.place;
    const at = new Date(now).toISOString();
    if (!this.settled) return this.hold(page, at);
    return this.run(async () => {
      if (this.settled) await this.save(page);
      // Asleep or in a conflict since: held, unless a later page already is.
      else if (!this.held) await this.hold(page, at);
    });
  }

  /** The reader looks at another part of the book. That is no place, but the page doesn't move by itself any more. */
  jumped(): void {
    this.touched = true;
    this.turns++;
  }

  /** The device was asleep, or Bard out of sight: another device may have read on. */
  woke(): void {
    if (this.stopped) return;
    // Two events tell of one waking.
    if (!this.settled && this.wakes > 0 && this.deps.now() - this.wokeAt < 1000) return;
    this.wakes++;
    this.wokeAt = this.deps.now();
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
    clearTimeout(this.lookTimer ?? undefined);
    this.lookTimer = null;
    clearTimeout(this.offlineTimer ?? undefined);
  }

  /** The device says that it has a connection. Often too early, but worth a try. */
  online(): void {
    if (!this.settled && !this.question && !this.stopped) this.look(true);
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
    return this.run(async () => {
      const { settled } = this;
      this.settled = false;
      // Only here, not on the disk: that waits until the answer is stored.
      this.held = null;
      this.set({ bar: null });
      await this.goTo(before.place);
      this.know(await onceStored((stored) => this.deps.sync.resolve(this.deps.bookId, before.place, {}, stored)));
      if (before.atEnd && !this.held) await this.save(before);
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
      // Only here, not on the disk: that waits until the answer is stored.
      this.held = null;
      if (here) this.announce(entry, here);
      else this.set({ bar: null });
      await this.goTo(entry);
      if (asks?.kind === 'other-device') {
        await sync.answered(bookId, undefined, asks, { there: asks.remote });
      } else {
        const { record } = await sync.standing(bookId);
        if (asks || !record || !equalPlace(record, entry)) {
          await onceStored((stored) => sync.resolve(bookId, entry, asks ? { asked: asks } : {}, stored));
        }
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
        if (record.finished !== here.atEnd && held) await this.save(here);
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
    return this.shown ? { place: this.shown, atEnd: false } : null;
  }

  /** Keeps a page until Drive has answered. In step at once; on the disk when this resolves. */
  private hold({ place, atEnd }: ReadPage, at: string): Promise<void> {
    const on = this.held ? this.held.on : this.base;
    const over = this.held?.over ?? (this.question && !this.question.asks ? this.question.entry : undefined);
    this.held = { place, finished: atEnd, at, on, ...(over ? { over } : {}) };
    return this.note();
  }

  /** Brings the disk in step with `held`. */
  private note(): Promise<void> {
    const { local, bookId } = this.deps;
    const { held } = this;
    const done = this.notes.then(() => (held ? local.set(heldKey(bookId), held) : local.del(heldKey(bookId))));
    this.notes = done.catch(() => {});
    return done;
  }

  private know(record: ProgressRecord | undefined | null): void {
    this.base = record ? { ...filePlaceOf(record), deviceId: record.deviceId, listenedAt: listenedAtOf(record) } : null;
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
    if (this.stopped) return;
    const since = this.deps.now() - this.wokeAt;
    const next = TRIES_MS[this.tries];
    const wait = now ? 0 : next === undefined ? LATER_MS : Math.max(0, next - since);
    this.lookTimer = setTimeout(() => void this.lookOnce(), wait);
  }

  private async lookOnce(): Promise<void> {
    this.lookTimer = null;
    if (this.looking) return; // it looks again when it finds that something has changed
    this.looking = true;
    this.tries++;
    const { wakes } = this;
    let answered = false;
    try {
      const { sync, bookId } = this.deps;
      if (await this.reaches()) {
        const result = await sync.open(bookId);
        if (!this.stopped && wakes === this.wakes && !sync.lookFailed(bookId)) {
          await this.run(() => this.weigh(result));
          answered = true;
        }
      }
    } catch {
      // Drive changed while it was weighed, or can't be reached: the next try.
    } finally {
      this.looking = false;
    }
    if (this.stopped) return;
    if (answered && wakes === this.wakes) {
      clearTimeout(this.offlineTimer ?? undefined);
      this.set({ drive: 'asked' });
      // What didn't get through before goes up now that Drive answers; no event may tell of that.
      void this.deps.sync.flush();
      // A conflict was found meanwhile, by an upload.
      if (!this.settled && !this.question && !this.lookTimer) this.look(false);
    } else if (!this.lookTimer) {
      if (wakes !== this.wakes) this.look(true);
      else if (this.lookWanted) this.look(false);
    }
  }

  /** Out of sight nothing is asked. */
  private get lookWanted(): boolean {
    return typeof document === 'undefined' || document.visibilityState !== 'hidden';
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
    if (this.stopped) return;
    const pending = result.kind === 'conflict' || result.kind === 'other-device' ? result : null;
    if (pending) return this.weighQuestion(pending);
    if (result.kind === 'ok') {
      const { record } = result;
      this.speed = record.speed;
      const elsewhere = this.readElsewhere(record);
      if (elsewhere) return this.ask({ entry: elsewhere, asks: null });
      if (!this.held && !this.touched && !(this.shown && equalPlace(record, this.shown))) {
        await this.goTo(record);
      }
    }
    await this.finishAsking();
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
    if (!held) {
      // The first look on a new device, while the reader leafs through the book.
      const far = !this.shown || !samePlace(record, this.shown, book);
      return this.touched && !isOwn && !this.hadOwn && far ? entryOf(record) : null;
    }
    if (samePlace(record, held.place, book)) return null;
    if (held.on && (samePlace(record, held.on, book) || (held.on.deviceId === record.deviceId && held.on.listenedAt === listenedAtOf(record)))) return null;
    // Another window of this device: the later one counts.
    if (isOwn && timeOf(listenedAtOf(record)) <= timeOf(held.at)) return null;
    return entryOf(record);
  }

  private async weighQuestion(pending: PendingOpenResult): Promise<void> {
    const { sync, bookId } = this.deps;
    const book = this.deps.parts();
    const mine = pending.kind === 'other-device' ? pending.local : pending.entries.find((e) => e.deviceId === sync.deviceId);
    const { latest } = pickLatest(pending, sync.deviceId, book);
    const there: ConflictEntry | undefined =
      pending.kind === 'other-device' ? entryOf(pending.remote) : sortEntries(pending.entries.filter((e) => e.deviceId !== sync.deviceId))[0];
    const isThere =
      pending.kind === 'other-device'
        ? !pending.local || timeOf(listenedAtOf(pending.remote)) > timeOf(listenedAtOf(pending.local))
        : latest.deviceId !== sync.deviceId;
    if (pending.kind === 'other-device') this.speed = (isThere ? pending.remote : pending.local)?.speed ?? this.speed;

    const here = this.held?.place ?? mine;
    const near = !!there && !!here && samePlace(there, here, book);
    // Both read on without knowing of each other, and one of them is here: not for Bard to say.
    const crossed = pending.kind === 'conflict' && !!mine && !!there && !near;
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
      if (!near && this.hadOwn && before) this.announce(latest, before);
      await this.goTo(latest);
    }
    await this.finishAsking();
  }

  /** Nothing newer elsewhere: the pages held until now count. */
  private async finishAsking(): Promise<void> {
    const { sync, bookId } = this.deps;
    const { held } = this;
    if (held) {
      const { record } = await sync.standing(bookId);
      // Later than the place they went on from, also if that device's clock is ahead.
      const isOwn = !record || record.deviceId === sync.deviceId;
      const saved = await this.save({ place: held.place, atEnd: held.finished }, isOwn ? held.at : sync.later(bookId, timeOf(held.at)));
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
    // The sync engine takes this one for settled: only this note remembers it.
    if (this.held && !question.asks) {
      this.held = { ...this.held, over: question.entry };
      await this.note();
    }
    clearTimeout(this.movedTimer ?? undefined);
    this.before = null;
    this.set({ bar: { kind: 'elsewhere', ...this.shownAs(question.entry) } });
  }

  /** The reader's answer. If it can't be stored Drive is asked again, and then maybe the reader. */
  private answer(question: Question, store: () => Promise<void>): Promise<void> {
    return this.run(async () => {
      if (this.question !== question) return; // answered, or another question by now
      try {
        await store();
      } catch (err) {
        this.look(true);
        throw err;
      }
    }).catch(() => {});
  }

  // ---------------------------------------------------------------- the screen

  private async goTo(p: FilePlace): Promise<void> {
    if (this.stopped) return;
    this.shown = filePlaceOf(p);
    this.touched = false;
    this.moving = true;
    try {
      await this.deps.goTo(this.shown);
    } finally {
      this.moving = false;
    }
  }

  private announce(entry: ConflictEntry, before: ReadPage): void {
    this.before = before;
    this.set({ bar: { kind: 'moved', ...this.shownAs(entry) } });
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

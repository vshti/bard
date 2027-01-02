/**
 * Plan 3.1: who keeps the place. While Android shows Bard, the screens do: the
 * controller saves and the sync engine sends. Otherwise the native part does.
 * This runs the change between the two. Never both, and in doubt neither sends.
 *
 * Android can stop the web code at any moment, so nothing here trusts what was
 * true before a wait: `owns` asks the native part, which takes over by itself
 * 15 s after Bard left the screen.
 */
import { get } from 'svelte/store';
import type { Bedtime } from '../../app/bedtime';
import { recheckOpenBook } from '../../app/lifecycle';
import type { ControllerState, PositionMove, Session } from '../../core/player/controller';
import { SHOW_WHILE_PLAYING_MS } from '../../core/player/moveNotice';
import { partsKeyOf } from '../../core/library/index';
import type { Narration } from '../../core/reading/narration';
import { isHeard } from '../../core/reading/units';
import { bookMsIn, equalPlace, filePlaceOf, type BookParts, type FilePlace, type Place } from '../../core/sync/place';
import { entryOf, isReset, listenedAtOf, type ConflictEntry, type PendingOpenResult, type ProgressRecord } from '../../core/sync/records';
import { isEbook } from '../../core/types';
import { effectsOf } from '../../core/library/bookSound';
import { bookEdges, bookSounds, controllerState, indexEntries, library, openResult, placeAway, placeHeld, positionMove, settings, type AppContext } from '../../ui/stores/app';
import { bedtime, bedtimeOffUntil, pauseOnUnplug, resumeAfterCall, shakeToExtend, sleepAtScene, lockLines } from '../../ui/stores/playerPrefs';
import type { Handover } from '../types';
import type { BardNative, GivenBack, Handoff, NativeAwake, NativeReturn, NativeSpot, PhoneSettings } from './bridge';
import { codeOf } from './nativeLink';
import { readReturn } from './nativeReturn';
import { packNarration } from './packNarration';

/** The native part takes over by itself this long after Bard left the screen. */
export const TAKEOVER_MS = 15_000;
/** How long after leaving an upload may still end. */
export const SETTLE_MS = 12_000;
/** A Play or an answer under way when Bard leaves gets this much of that. */
const FINISH_MS = 5_000;
/** And a book opened during that, this much more. */
const LATE_OPEN_MS = 1_000;
/** The last hand-off must be there by then, or the native part goes on from the one before. */
const HAND_OVER_MS = 14_000;
/** How long a native call may take; `takeBack` waits up to 2 s for a look in Drive there, then up to 5 s for an upload. */
const CALL_MS = 10_000;
/** How long the first screen waits for the place. */
const START_MS = 6_000;
const OWNER_MS = 2_000;
const RETRY_MS = 2_000;
/** So often `returned` is asked at once when something newer comes instead; then every `RETRY_MS`. */
const AT_ONCE = 3;
/** How long signing out waits for the place, and then for its upload. */
const SIGN_OUT_MS = 5_000;
/** How long a start waits for the files of a book that plays already, when they aren't known here. */
const FILES_MS = 2_000;
/** And for the narration of an ebook, which is read out of the device's storage. */
const NARRATION_MS = 8_000;
/** So long the page of an ebook has for storing its place, when Bard leaves. */
const PAGE_MS = 2_000;
/** An Undo is offered again for this long, unless its bar was on screen long enough. */
const MOVE_KEPT_MS = 7 * 24 * 60 * 60_000;
/** While its bar shows, how long that was is stored this often. */
const NOTE_SHOWN_MS = 3_000;
/** So many parts of native returns that can't be read are kept. */
const UNREADABLE_KEPT = 5;
/** After the return, a look in Drive goes before the flush for at most this long. */
const LOOK_FIRST_MS = 5_000;

/** Where an Undo for a book is kept: Android may close Bard before anybody saw the bar. */
const moveKey = (bookId: string): string => `moved/${bookId}`;
interface KeptMove {
  move: PositionMove;
  /** When it was made, or for a `cut` one: when it was stored. */
  atMs: number;
  /** How long its bar was on screen while playing, in all pages together. */
  shownMs?: number;
  /** The choice is stored, and the native part has it as `goTo`: it needs no Undo. */
  handed?: true;
  /** The user has closed or used its bar, but the native part may still give the move again. */
  done?: true;
  /**
   * R22: it came with listening that Drive lacked, so native did not move again, and Bard doesn't either: it
   * asks. That outlasts the bar, until the place here is settled. These are the times of the places that native
   * knew in Drive: what it went to is no news.
   */
  asks?: string[];
}
/** The places in a record, with their times. */
const timesOf = (r: ProgressRecord): ConflictEntry[] => [entryOf(r), ...(r.pendingConflict ?? [])];
/** The last `goTo.n` that was given out. The next one is at least the time now, should this get lost: native keeps the highest. */
const CHOICE_KEY = 'handover/choice';
/** Where a part of a native return goes that can't be read: nothing is thrown away. */
const UNREADABLE = 'unreadable/';
const unreadableKey = (atMs: number): string => `${UNREADABLE}${atMs}`;

/** Whether both lead back to the same place from the same one; a choice cut short is one more reason to offer it. */
const sameMove = ({ cut: _a, ...a }: PositionMove, { cut: _b, ...b }: PositionMove): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * - `taking`: the place is native, and Bard asks for it.
 * - `stored`: it is taken and stored; the native part has yet to accept that, or gives something newer. Nothing is sent.
 * - `here`: it is ours.
 * - `leaving`: Bard is off screen, and has up to 15 s.
 * - `away`: it is native.
 */
type Phase = 'taking' | 'stored' | 'here' | 'leaving' | 'away';

/** The storage of the phone fails: the native part's, or the page's own, which throws nothing but these. */
/** Plan 6.2: null when one of the places has no file, as in a record of an older Bard. */
function awakeOf(awake: Session['awake']): NativeAwake | null {
  const spotOf = (p?: FilePlace): NativeSpot | null => (p?.partFileId ? { fileId: p.partFileId, offsetMs: p.partOffsetMs ?? 0 } : null);
  const [set, touched] = [spotOf(awake?.set), spotOf(awake?.touched)];
  return set && touched && { set, touched };
}

/** So many tries in a row that the listener hears of it: a few seconds of them are no news. */
const HELD_AFTER = 4;

const nightOf = ({ isOn, from, to, minutes }: Bedtime, notBeforeMs: number): PhoneSettings['bedtime'] => (isOn ? { from, to, minutes, notBeforeMs } : null);

const isDisk = (e: unknown): boolean => codeOf(e) === 'disk' || e instanceof DOMException;

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Rejects when `p` takes longer. */
function within<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('no answer in time')), ms);
    p.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

export function createHandover({ ctx, native }: { ctx: AppContext; native: BardNative }): Handover {
  const { controller, sync, local } = ctx;
  let phase: Phase = 'taking';
  let shown = true;
  let leftAtMs = 0;
  /** Counts how often Bard left the screen: what was given back before that is no longer all there is. */
  let visits = 0;
  let disposed = false;
  /** Counts how often the controller let go: an answer from before that is about another hold. */
  let holds = 0;
  /** The controller has the place, so books may be opened. */
  let usable = false;
  let failures = 0;
  /** Ends the wait before the next try. */
  let hurry: () => void = () => {};
  /** The last answer of the native part that is stored, for `returned`. */
  let given = 0;
  /** The book that was open once that was stored: another one since is the user's doing. */
  let openThen: string | null = null;
  /** What `attach` left to do, for when the native part has heard that all is stored. */
  let rest: (() => Promise<void>) | null = null;
  /** How often the native part had something newer in this return. */
  let newerTimes = 0;
  /** What the last answer said that is not to be handled twice in a return. */
  let lastMoved = '';
  let lastUnreadable = '';
  let waiters: Array<{ resolve: (visits: number) => void; reject: (e: Error) => void }> = [];

  /** Resolves when Bard comes, goes, or the place changes hands. */
  let changed: Promise<void>;
  let change!: () => void;
  const renew = (): void => void (changed = new Promise((resolve) => (change = resolve)));
  renew();
  const orChange = (p: Promise<unknown>): Promise<unknown> => Promise.race([p, changed]);
  /** A native answer; rejects when it is late, or when Bard has come or gone meanwhile. */
  const answer = <T>(p: Promise<T>): Promise<T> => {
    const moved = changed.then((): T => {
      throw new Error('no longer wanted');
    });
    return Promise.race([within(p, CALL_MS), moved]);
  };
  const notify = (): void => {
    const tell = change;
    renew();
    tell();
  };

  /** Never with details: they could name a book. */
  const report = (what: string): void => console.warn(`bard handover: ${what} failed, trying again`);

  // ------------------------------------------------------------ who owns it

  const active = (): boolean => phase === 'here' || phase === 'leaving';

  /** Bard let go too late, or never heard that it left the screen. */
  function overtaken(): void {
    phase = 'away';
    usable = false;
    holds++;
    void controller.detach(!shown); // what the user asks for on screen still counts
    notify();
    kick();
  }

  /**
   * The native part's own word; null when there is none in time. By the clock
   * too: a page that was stopped can get an answer from long ago before its
   * timer runs. A yes that is younger holds, as the native part gives 15 s.
   */
  async function ask(limitMs: number): Promise<boolean | null> {
    const fromMs = Date.now();
    try {
      const ours = await within(native.mayWrite(), limitMs);
      return Date.now() - fromMs > limitMs ? null : ours;
    } catch {
      return null;
    }
  }

  /** For an upload. */
  async function mayWrite(): Promise<boolean> {
    if (!active()) return false;
    const ours = await ask(CALL_MS);
    if (ours === false && active()) overtaken();
    return ours === true && active();
  }

  /** For a save on the phone. */
  async function owns(): Promise<boolean> {
    if (phase === 'stored') return true;
    if (!active()) return false;
    // No answer is not a no. What is saved carries the time it was heard, so
    // it can't replace anything heard natively since; and nothing is sent.
    if ((await ask(OWNER_MS)) === false && active()) overtaken();
    return active();
  }

  async function mayCommand(): Promise<boolean> {
    if (phase === 'taking' || phase === 'away') return false;
    const hold = holds;
    const asked: Phase = phase;
    const ours = await ask(OWNER_MS);
    if (hold !== holds) return false;
    // Before `returned` it says no, but any answer shows that the web code is
    // awake and Bard on screen: that it left would have arrived first.
    if (asked === 'stored' ? ours !== null && shown : ours) return true;
    overtaken();
    return false;
  }

  // --------------------------------------------------------------- hand-off

  /** Each refresh counts one up; hand-offs go one at a time, so an older one never arrives last. */
  let wanted = 0;
  let delivered = 0;
  let delivering: Promise<void> | null = null;
  /** The last hand-off that arrived, to leave out one that is the same. */
  let last = '';
  /** The book of the hand-off that the native part had when it gave the place back. Once a book is open here, that one is handed over. */
  let handedBook: string | null = null;
  /** The book that the native part goes on from: of the last hand-off that arrived, or of what it gave back. */
  let theirBook: string | null = null;
  /** Books that the native part can go on with by itself, each with what it knows of them: '' for what it was not told here. */
  const shelf = new Map<string, string>();
  /** What became of those here goes there too, as with a book that isn't open. */
  async function deliverShelf(): Promise<void> {
    for (const bookId of [...shelf.keys()]) {
      if (bookId === theirBook) continue; // the hand-off has it
      const progress = await sync.progressFor(bookId);
      const text = JSON.stringify(progress);
      if (!progress || text === shelf.get(bookId) || !(await owns())) continue;
      await within(native.putProgress(bookId, progress), CALL_MS);
      if (progress.record) shelf.set(bookId, text);
      else shelf.delete(bookId); // forgotten there too
    }
  }
  /** The book whose `goTo` the native part has. */
  let headed: string | null = null;

  function refresh(): void {
    wanted++;
    if (active()) delivering ??= deliver();
  }

  async function deliver(): Promise<void> {
    while (delivered !== wanted && active() && !disposed) {
      const turn = wanted;
      const visit = visits;
      try {
        const handoff = await makeHandoff();
        // Without an open book it still has to hear that its book was forgotten, or sent: it would send it again.
        const progress = handoff || !handedBook ? null : await sync.progressFor(handedBook);
        const text = JSON.stringify(handoff ?? progress);
        if (progress && text !== last && (await owns())) {
          await within(native.putProgress(handedBook!, progress), CALL_MS);
          if (visit === visits) last = text;
        }
        if (handoff && text !== last && (await owns())) {
          await within(native.putHandoff(handoff), CALL_MS);
          const { goTo, record } = handoff;
          if (record) void markArrived(record);
          // Only when it is the stored place too: else a goTo that is withdrawn would take the choice with it.
          if (theirBook && theirBook !== handoff.book.id) shelf.set(theirBook, '');
          theirBook = handoff.book.id;
          shelf.delete(theirBook);
          const arrived = !!goTo && !!record && equalPlace(goTo, record) && (await ask(OWNER_MS)) === true;
          headed = arrived ? handoff.book.id : null;
          if (arrived) markHanded(handoff.book.id);
          if (visit === visits) last = text;
        }
        await deliverShelf();
        delivered = turn;
      } catch {
        report('a hand-off');
        await pause(RETRY_MS);
      }
    }
    delivering = null;
  }

  /** So that a later return can tell which places here the native part never had. */
  async function markArrived(record: ProgressRecord): Promise<void> {
    if ((await ask(OWNER_MS)) === true) await sync.handed(record).catch(() => {});
  }

  /** The choice that got the last number: the controller keeps the object as long as it is the same one. */
  let numbered: { place: FilePlace; n: number } | null = null;
  async function numberOf(place: FilePlace): Promise<number> {
    if (numbered?.place !== place) {
      const n = Math.max(((await local.get<number>(CHOICE_KEY)) ?? 0) + 1, Date.now());
      await local.set(CHOICE_KEY, n); // first: a number is never given out twice
      numbered = { place, n };
    }
    return numbered.n;
  }

  /**
   * The place of an ebook is a page, and the player stands paused at the first words after it, or at the last ones of
   * all. That is no place of a listener: the native part has to go by the page, as something to go to. The same object
   * as long as the record is the same one, and the player was not sent anywhere since: that makes the last `goTo` void.
   */
  let page: { of: string; place: FilePlace } | null = null;
  function pageIn(record: ProgressRecord | null, sent: number): FilePlace | null {
    const raw = record && ctx.books.rawBook(record.bookId);
    if (!raw || !isEbook(raw) || !record.partFileId || isHeard(record) || get(controllerState)?.playing) return null;
    const of = `${record.bookId} ${listenedAtOf(record)} ${record.partFileId} ${record.partOffsetMs} ${sent}`;
    if (page?.of !== of) page = { of, place: filePlaceOf(record as FilePlace) };
    return page.place;
  }

  /** A page turned without a connection, which no record has yet: later than all that is stored. */
  let heldThere: { of: string; place: FilePlace } | null = null;
  async function heldIn(record: ProgressRecord | null, bookId: string): Promise<FilePlace | null> {
    const raw = ctx.books.rawBook(bookId);
    if (!raw || !isEbook(raw) || get(controllerState)?.playing) return null;
    const held = await ctx.reading.heldOf(bookId);
    if (!held || (record && Date.parse(listenedAtOf(record)) >= Date.parse(held.at))) return null;
    const of = JSON.stringify([bookId, held]);
    if (heldThere?.of !== of) heldThere = { of, place: filePlaceOf(held.place) };
    return heldThere.place;
  }

  /** The narration of the open ebook, and the version of the book that it is of. The library can have another one by now. */
  let narrated: { of: BookParts; narration: Narration; key: string } | null = null;
  /** The last one that the native part got. */
  let tableThere = '';
  /** Null for an audiobook. Without the narration of an ebook, what the native part gets has a name for it that leads nowhere: it doesn't play then. */
  async function narrationKey(book: BookParts, bookId: string, isInside: boolean): Promise<string | null> {
    if (!isInside) return null;
    if (narrated?.of !== book) {
      const narration = ctx.reading.heard(bookId);
      const raw = ctx.books.rawBook(bookId);
      if (narration?.parts !== book || !raw) return 'none';
      narrated = { of: book, narration, key: partsKeyOf(raw) };
    }
    const { narration, key } = narrated;
    if (tableThere !== key) {
      await within(native.putNarration(packNarration(narration, key)), CALL_MS);
      tableThere = key;
    }
    return key;
  }

  async function makeHandoff(): Promise<Handoff | null> {
    const session = controller.session;
    if (!session) return null;
    const { record, base, unsent, question, latestAt, forgottenAt } = await sync.handOver(session.bookId);
    const now = controller.session;
    if (now?.bookId !== session.bookId) return makeHandoff();
    const place = now.goTo ?? (await heldIn(record, session.bookId)) ?? pageIn(record, now.sent); // it may have been reached since
    // Where the voice was last, there is nothing to go to.
    const isThere = !!place && !!record && isHeard(record) && equalPlace(place, filePlaceOf(record as FilePlace));
    const goTo = place && !isThere ? { ...place, n: await numberOf(place) } : null;
    const { bookId: id, title, author, book, sources, speed, sleep, awake, played, undecided } = session;
    const narration = await narrationKey(book, id, sources.some((s) => s.inside));
    const { skipBackMs, skipForwardMs, followLastPosition } = get(settings);
    const { skipSilence, volumeBoost, calmLoud } = effectsOf(get(bookSounds)[id], get(settings));
    const totalMs = book.parts.reduce((sum, p) => sum + p.durationMs, 0);
    return {
      v: 1,
      device: { id: ctx.device.id, name: ctx.device.name },
      book: {
        id,
        title,
        author,
        read: book.read,
        whole: book.whole !== false,
        narration,
        parts: book.parts.map(({ fileId, durationMs }, i) => {
          const { inside, uneven } = sources[i]?.fileId === fileId ? sources[i]! : {};
          return { fileId, durationMs, ...(inside ? { inside } : {}), ...(uneven ? { uneven } : {}) };
        }),
        chapters: session.chapters.map(({ title, startMs }, i, all) => ({
          title,
          startMs,
          endMs: all[i + 1]?.startMs ?? totalMs,
        })),
        scenes: [...session.scenes],
        ...played,
      },
      record,
      base,
      unsent,
      question: question || undecided,
      goTo,
      latestAt,
      forgottenAt,
      speed,
      sleep,
      awake: sleep && awakeOf(awake),
      settings: {
        skipBackMs,
        skipForwardMs,
        skipSilence,
        volumeBoost,
        calmLoud,
        waitForScene: get(sleepAtScene),
        followLastPosition,
        // Of this phone, so not in the synced settings; `tellPhone` brings their changes.
        resumeAfterCall: get(resumeAfterCall),
        pauseOnUnplug: get(pauseOnUnplug),
      },
    };
  }

  // ------------------------------------------------- the settings of the phone

  /** What native has of them. Not with the hand-off: there is none without an open book, or while the place is native. */
  let toldPhone = '';
  let tellingPhone = false;
  async function tellPhone(): Promise<void> {
    if (tellingPhone) return;
    tellingPhone = true;
    let failed = false;
    // Off screen another try can wait: `tellPhone` runs again when Bard is back.
    while (!disposed && (shown || !failed)) {
      const phone = { resumeAfterCall: get(resumeAfterCall), pauseOnUnplug: get(pauseOnUnplug), shake: get(shakeToExtend), bedtime: nightOf(get(bedtime), get(bedtimeOffUntil)), lines: get(lockLines) };
      const text = JSON.stringify(phone);
      if (text === toldPhone) break;
      try {
        await within(native.setPhone(phone), CALL_MS);
        toldPhone = text;
        failed = false;
      } catch {
        toldPhone = '';
        failed = true;
        report('a setting of the phone');
        await pause(RETRY_MS);
      }
    }
    tellingPhone = false;
  }

  // ----------------------------------------------------------------- moves

  /** One write or read of a kept move at a time. */
  let moveChain: Promise<unknown> = Promise.resolve();
  const inMoves = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = moveChain.then(fn);
    moveChain = run.catch(() => report('keeping an Undo'));
    return run;
  };

  /** A place as the bar shows it: for an ebook in the time of its sound, as the player does. */
  function shownMsOf(bookId: string, place: Place): number {
    const parts = ctx.reading.heard(bookId)?.parts;
    return parts ? bookMsIn(place, parts) : place.bookPositionMs;
  }

  function moveOf({ bookId, moved }: NativeReturn): PositionMove | null {
    if (!moved) return null;
    const { from, toMs, deviceName } = moved;
    const previous = from && {
      ...filePlaceOf(from),
      deviceId: sync.deviceId,
      deviceName: ctx.device.name,
      listenedAt: from.listenedAt,
    };
    return { bookId, toMs: shownMsOf(bookId, { bookPositionMs: toMs }), deviceName, previous };
  }

  async function keepMove(move: PositionMove, asks?: string[]): Promise<KeptMove> {
    const before = await local.get<KeptMove>(moveKey(move.bookId));
    // The same one again, except when the user chose it just now and was cut short.
    const goesOn = !!before && sameMove(before.move, move) && (!move.cut || !!before.move.cut);
    const kept: KeptMove = {
      move,
      atMs: goesOn ? before.atMs : Date.now(),
      shownMs: goesOn ? (before.shownMs ?? 0) : 0,
      ...(move.cut && headed === move.bookId ? { handed: true } : {}),
      ...(goesOn && before.done ? { done: true } : {}),
      ...(asks ? { asks } : goesOn && before.asks ? { asks: before.asks } : {}),
    };
    await local.set<KeptMove>(moveKey(move.bookId), kept);
    return kept;
  }

  /** The move is as it was, but only now there is listening with it. Its bar was shown, or used, already. */
  async function addAsks(move: PositionMove, asks: string[]): Promise<void> {
    const before = await local.get<KeptMove>(moveKey(move.bookId));
    await local.set<KeptMove>(moveKey(move.bookId), { ...(before ?? { move, atMs: Date.now(), done: true }), asks });
  }

  /** What is stored of `controller.moveShownMs`. */
  let noted = 0;
  function noteShown(always: boolean): void {
    const move = bar;
    const shownMs = controller.moveShownMs;
    if (!move?.previous || shownMs === noted || (!always && shownMs - noted < NOTE_SHOWN_MS)) return;
    noted = shownMs;
    void inMoves(async () => {
      const kept = await local.get<KeptMove>(moveKey(move.bookId));
      if (kept && sameMove(kept.move, move)) await local.set<KeptMove>(moveKey(move.bookId), { ...kept, shownMs });
    }).catch(() => {});
  }

  function markHanded(bookId: string): void {
    void inMoves(async () => {
      const kept = await local.get<KeptMove>(moveKey(bookId));
      if (kept?.move.cut) await local.set<KeptMove>(moveKey(bookId), { ...kept, handed: true });
    }).catch(() => {});
  }

  let bar: PositionMove | null = null;
  /** Its bar is gone; the move goes too, but not before an Undo has got there. */
  let answered: string | null = null;
  /** Being deleted. */
  let dropping: string | null = null;
  function onMove(move: PositionMove | null): void {
    const before = bar;
    bar = move;
    noted = controller.moveShownMs;
    if (move?.previous) {
      answered = null;
      void inMoves(() => keepMove(move)).catch(() => {});
    } else if (!move && before?.previous && controller.currentBookId === before.bookId) {
      // Undone, closed or seen for long enough; not when another book took its place, or by a late timer.
      answered = before.bookId;
      dropAnswered();
    }
  }

  function dropAnswered(): void {
    const bookId = answered;
    if (bookId === null || controller.isChoosing(bookId)) return;
    answered = null;
    dropping = bookId;
    void inMoves(async () => {
      if (!(await owns())) return;
      const kept = await local.get<KeptMove>(moveKey(bookId));
      if (kept && (phase === 'stored' || (await stillAsks(kept)))) await local.set<KeptMove>(moveKey(bookId), { ...kept, done: true });
      else await local.del(moveKey(bookId));
    })
      .catch(() => {})
      .finally(() => (dropping = null));
  }

  /** The bar of the open book, if one was never answered. */
  function showKeptMove(): void {
    void inMoves(async () => {
      const bookId = controller.currentBookId;
      if (bookId === null || get(positionMove)) return;
      const kept = await local.get<KeptMove>(moveKey(bookId));
      if (!kept || kept.done || !usable || get(positionMove) || controller.currentBookId !== bookId) return;
      if (answered === bookId || dropping === bookId || controller.isChoosing(bookId)) return; // its Undo is just getting there
      const { cut, ...move } = kept.move;
      const { atMs, shownMs = 0, handed } = kept;
      // Not when the book was listened to since: the native part may just have played on, with nobody looking.
      const seen = shownMs >= SHOW_WHILE_PLAYING_MS || Date.now() - atMs > MOVE_KEPT_MS;
      if (seen && (await stillAsks(kept))) await local.set<KeptMove>(moveKey(bookId), { ...kept, done: true });
      else if (seen || (cut && (handed || isThere(move)))) await local.del(moveKey(bookId));
      else controller.showMove(move, shownMs);
    }).catch(() => {});
  }

  /** Whether the place here is still not settled in Drive; after that a move is like any other. */
  async function stillAsks({ asks, atMs, move: { bookId } }: KeptMove): Promise<boolean> {
    if (!asks || Date.now() - atMs > MOVE_KEPT_MS) return false;
    if ((await local.get(`syncq/progress/${bookId}.json`)) !== undefined) return true;
    return !!(await local.get<ProgressRecord>(`progress/${bookId}`))?.pendingConflict?.length;
  }

  /**
   * R22: following would put the place here in the bar, over the one that a move of the native part left. When
   * that can't be read, it could be there.
   */
  async function mustAsk(question: PendingOpenResult, bookId: string): Promise<boolean> {
    try {
      const kept = await inMoves(() => local.get<KeptMove>(moveKey(bookId)));
      if (!kept?.asks) return false;
      const places = question.kind === 'conflict' ? question.entries : timesOf(question.remote);
      const isNew = places.some((p) => p.deviceId !== sync.deviceId && !kept.asks!.includes(p.listenedAt));
      // Also when it is older than the place here: native may have met it, and played on as it could not follow.
      return isNew && (question.kind === 'conflict' || (await stillAsks(kept)));
    } catch {
      return true;
    }
  }

  /** The native part has accepted, so it won't give an answered move again. */
  function dropDone(): void {
    void inMoves(async () => {
      for (const key of await local.keys(moveKey(''))) {
        const kept = await local.get<KeptMove>(key);
        if (kept?.done && !(await stillAsks(kept)) && phase === 'here') await local.del(key);
      }
    }).catch(() => {});
  }

  const isThere = ({ previous }: PositionMove): boolean => previous !== null && controller.isAt(previous);

  /** A choice that was cut short needs no Undo when the player is there after all. */
  function settleCut(handed: string | null): void {
    const move = get(positionMove);
    if (move?.cut && (handed === move.bookId || isThere(move))) controller.dismissMove();
  }

  // ----------------------------------------------------- back on the screen

  async function takeHold(): Promise<void> {
    const visit = visits;
    const hold = holds;
    const stale = (): boolean => visit !== visits || hold !== holds || !shown || disposed;
    try {
      if (phase !== 'stored') {
        phase = 'taking';
        rest = null;
        newerTimes = 0;
        if (!(await store(await answer(native.takeBack()), false, stale))) return;
        usable = true;
        placeAway.set(null);
        const ready = waiters;
        waiters = [];
        for (const w of ready) w.resolve(visits);
        showKeptMove();
      }
      // Until nothing was heard natively between an answer and its confirmation.
      for (;;) {
        const newer = await answer(native.returned(given));
        if (stale()) return await dropHold();
        if (!newer) break;
        if (!(await store(newer, true, stale))) return;
        if (++newerTimes < AT_ONCE) continue;
        // Nothing is lost by it, as both sides save: the book can be used, and it is asked again later.
        void finishReturn();
        notify();
        await orChange(pause(RETRY_MS));
        return;
      }
      failures = 0;
      placeHeld.set(null);
      phase = 'here';
      tookAtMs = Date.now();
      dropDone();
      last = ''; // the native part goes on from its own places until it has a new one
      // The next hand-off may go before this ends. Its `goTo` is only a place that is still to be gone to.
      const done = finishReturn();
      refresh();
      notify();
      void done.then(pageBack).then(afterReturn);
    } catch (e) {
      if (stale()) return dropHold();
      failures++;
      if (!usable) {
        await dropHold();
        if (failures > 1) {
          placeAway.set(isDisk(e) ? 'disk' : 'late');
          const waiting = waiters;
          waiters = [];
          for (const w of waiting) w.reject(new Error('The place is not back from the player yet.'));
        }
      } else if (failures >= HELD_AFTER) placeHeld.set(isDisk(e) ? 'disk' : 'late');
      report('taking the place back');
      if (usable) void finishReturn(); // stored, only not confirmed: the book can be used
      notify();
      await orChange(Promise.race([pause(RETRY_MS), new Promise<void>((resolve) => (hurry = resolve))]));
    }
  }

  /** Stores what came back, and gives the controller its book; false when that is out of date. `again`: one more answer of this return. */
  async function store(back: GivenBack, again: boolean, stale: () => boolean): Promise<boolean> {
    const { place, unreadable } = readReturn(back.place);
    const anew = !again || mustAttach(place);
    // Where a place of the sound is in the text: without it two places of an ebook can't be compared.
    if (place && (place.kept || place.known || place.live)) await narrationHere(place.bookId);
    if (stale()) return again ? (await dropHold(), false) : false;
    handedBook = place?.bookId ?? null;
    const unread = JSON.stringify(unreadable);
    if (unreadable !== null && !(again && unread === lastUnreadable)) {
      // Asking again would give the same. What can be read counts; the rest is kept for a later Bard.
      await local.set(unreadableKey(Date.now()), unreadable);
      void dropUnreadable().catch(() => {});
      console.warn('bard handover: a part of what came back could not be read, and was set aside');
    }
    lastUnreadable = unread;
    for (const other of back.others ?? []) {
      await storeOther(other, again);
      if (stale()) return again ? (await dropHold(), false) : false;
    }
    for (const bookId of back.shelf ?? []) shelf.set(bookId, '');
    const moved = JSON.stringify(place?.moved ?? null);
    const native = place && moveOf(place);
    const isSame = again && moved === lastMoved;
    let move = isSame ? null : native;
    let kept: KeptMove | null = null;
    const asks = place?.kept && place.moved?.from ? (place.known ? timesOf(place.known.record).map((p) => p.listenedAt) : []) : undefined;
    // First: it may be the only copy of the place that was left.
    const keep = async (m: PositionMove): Promise<void> => void (kept = await inMoves(() => keepMove(m, asks)));
    if (move?.previous) await keep(move);
    else if (isSame && native && asks) await inMoves(() => addAsks(native, asks));
    // Plan 3.2: it ended without the screens, whose controller would have seen to its download.
    const ended =
      place &&
      (place.kept?.finished || place.moved?.from?.finished || (!place.kept && !!place.known?.heard && place.known.record.finished)) &&
      !(await local.get<ProgressRecord>(`progress/${place.bookId}`))?.finished;
    if (place) {
      await sync.takeBack(place, {
        again,
        leaving: async (left, to) => {
          move = { bookId: place.bookId, toMs: shownMsOf(place.bookId, to), deviceName: ctx.device.name, previous: entryOf(left) };
          await keep(move);
        },
      });
    }
    if (stale()) return again ? (await dropHold(), false) : false;
    given = back.id;
    lastMoved = moved;
    if (ended && get(settings).autoDeleteFinished) void ctx.downloads.remove(place.bookId).catch(() => {});
    phase = 'stored';
    tookAtMs = Date.now();
    if (anew) {
      rest = await attach(place);
      openThen = controller.currentBookId;
      theirBook = place?.bookId ?? null;
    } else await controller.saveIfChanged(); // it hears the same player, and may be further
    if (stale()) return await dropHold(), false;
    const { done, shownMs } = (kept ?? {}) as Partial<KeptMove>;
    const shows = !!move && !!bar && sameMove(bar, move);
    if (move && !done && !shows) controller.showMove(move, shownMs);
    return true;
  }

  /** Places in a book that the native part went on from. It may be open here, but it is not in the player. */
  async function storeOther(raw: unknown, again: boolean): Promise<void> {
    const { place, unreadable } = readReturn(raw);
    if (unreadable !== null && !again) await local.set(unreadableKey(Date.now()), unreadable);
    if (!place) return;
    const { bookId, kept, known, moved } = place;
    await narrationHere(bookId);
    const asks = kept && moved?.from ? (known ? timesOf(known.record).map((p) => p.listenedAt) : []) : undefined;
    const move = moveOf(place);
    if (move?.previous) await inMoves(() => keepMove(move, asks));
    await sync.takeBack(place, {
      again,
      leaving: async (left, to) => {
        await inMoves(() => keepMove({ bookId, toMs: shownMsOf(bookId, to), deviceName: ctx.device.name, previous: entryOf(left) }));
      },
    });
  }

  /** Whether a newer answer has a player the controller has not taken hold of, and the user has not opened another book since. */
  function mustAttach(place: NativeReturn | null): boolean {
    if (controller.currentBookId !== openThen) return false;
    return rest !== null || (!!place?.live?.playing && !controller.plays(place.live.fileIds));
  }

  async function dropUnreadable(): Promise<void> {
    const timeOfKey = (key: string): number => Number(key.slice(UNREADABLE.length));
    const keys = (await local.keys(UNREADABLE)).sort((a, b) => timeOfKey(b) - timeOfKey(a));
    for (const key of keys.slice(UNREADABLE_KEPT)) await local.del(key);
  }

  /** The place is native after all: nothing was confirmed, or Bard has left again. */
  async function dropHold(): Promise<void> {
    usable = false;
    rest = null;
    holds++;
    // First: what was heard since `attach` can still be saved.
    await controller.detach(!shown); // a tap still counts at the next try
    if (phase === 'stored') phase = 'taking';
  }

  /** What had to wait until the native part knows that its place is stored: reading the folder, opening the book. */
  async function finishReturn(): Promise<void> {
    const todo = rest;
    const cut = headed;
    rest = null;
    await todo?.().catch(() => {});
    settleCut(cut);
  }

  /** Gives the controller the book that plays, or else the one that is open on screen. */
  async function attach(place: NativeReturn | null): Promise<(() => Promise<void>) | null> {
    const open = controller.currentBookId;
    const live = place?.live ?? null;
    // The open book, though the last hand-off that arrived was of the one before: then only the player knows its place.
    const later = live !== null && open !== null && open !== place!.bookId && controller.plays(live.fileIds);
    // It had the open book, and went on with another one: that is the one the listener wants.
    const switched = live !== null && open !== null && open === theirBook && open !== place!.bookId;
    const bookId = live && !later && (live.playing || open === null || switched) ? place!.bookId : open;
    if (bookId === null) {
      controller.resume();
      return null;
    }
    const found = bookId === open ? controller.opened : await fromLibrary(bookId);
    if (found) return controller.attach(found.book, found.entry, later || bookId === place?.bookId ? live : null);
    if (live?.playing) {
      // Nobody would keep the place of this sound any more. The next try gets where it stopped.
      await within(native.pause(), CALL_MS);
      throw new Error('not in the library');
    }
    controller.resume();
    return null;
  }

  async function fromLibrary(bookId: string): Promise<ReturnType<typeof opened>> {
    const raw = ctx.books.rawBook(bookId);
    if (raw && isEbook(raw) && !(await narrationHere(bookId))) return null;
    const entry = raw && (await within(ctx.index.ensure(raw), FILES_MS).catch(() => null));
    if (!entry) return null;
    ctx.books.opened(entry);
    return opened(bookId);
  }

  /** Whether what is known of this book is enough for its places: of an ebook that is its narration. */
  async function narrationHere(bookId: string): Promise<boolean> {
    const raw = ctx.books.rawBook(bookId);
    if (!raw || !isEbook(raw) || ctx.reading.heard(bookId)) return true;
    return within(ctx.reading.narrationOf(bookId), NARRATION_MS).then(() => true, () => false);
  }

  function opened(bookId: string): typeof controller.opened {
    const book = get(library).books[bookId];
    const entry = get(indexEntries)[bookId];
    return book && entry ? { book, entry } : null;
  }

  /** The page of the open ebook has its place again, or goes along with what plays. */
  async function pageBack(): Promise<void> {
    await ctx.voice.back().catch(() => {});
    await ctx.reading.back().catch(() => {});
  }

  /** What coming back to the screen does on the web too. */
  async function afterReturn(): Promise<void> {
    void ctx.syncEdits();
    // With a question up, it may lack the place that has just come back.
    const look = get(openResult) ? controller.recheck() : recheckOpenBook(ctx);
    // The look first: it settles what a flush would have to record as a conflict.
    await Promise.race([look.catch(() => {}), pause(LOOK_FIRST_MS)]);
    // The engine can't see the gate open, so what waited goes now.
    await ctx.requestFlush();
  }

  // --------------------------------------------------------- off the screen

  async function letGo(): Promise<void> {
    if (phase === 'here') {
      phase = 'leaving';
      const visit = visits;
      const left = (ms: number): number => Math.max(0, leftAtMs + ms - Date.now());
      // Heard too late, as the web code was stopped. At once: what the player said since is waiting too.
      if (left(TAKEOVER_MS) === 0) return overtaken();
      void controller.saveIfChanged().catch(() => {});
      await orChange(controller.finishing(Math.min(FINISH_MS, left(SETTLE_MS))));
      usable = false;
      await orChange(controller.finishing(Math.min(LATE_OPEN_MS, left(SETTLE_MS)))); // a book opened meanwhile
      // From here on a headset gets its answer from the native part, though that has to wait for the place.
      await orChange(within(native.letGo(), OWNER_MS).catch(() => {}));
      await orChange(controller.finishing(Math.min(LATE_OPEN_MS, left(SETTLE_MS)))); // a headset's Play just before
      holds++;
      await controller.detach();
      // The page of an ebook stores its place, and what is turned from now on waits until Bard is back.
      await orChange(within(ctx.reading.away(), PAGE_MS).catch(() => {}));
      const gone = (): boolean => !shown && visit === visits && phase === 'leaving' && !disposed;
      if (gone()) {
        void ctx.requestFlush();
        await orChange(sync.settled(left(SETTLE_MS)));
      }
      if (gone()) {
        refresh();
        const turn = wanted;
        while (gone() && delivered < turn && left(HAND_OVER_MS) > 0) {
          await orChange(Promise.race([delivering ?? Promise.resolve(), pause(left(HAND_OVER_MS))]));
        }
        // Without it the native part waits out its 15 s, and goes on from the hand-off before.
        if (gone() && delivered >= turn && (await owns()) && gone()) {
          phase = 'away';
          native.leave().catch(() => {}); // then it takes over by itself
        }
      }
    } else {
      // Bard left while it was taking the place back: the native part still has everything.
      await dropHold();
      if (!shown) native.leave().catch(() => {});
    }
    phase = 'away';
    notify();
  }

  // ------------------------------------------------------------------ wiring

  /** One step at a time, until what is on the screen and who has the place agree. */
  let running = false;
  /** When the place was taken back last. */
  let tookAtMs = -Infinity;
  function kick(): void {
    if (running || disposed) return;
    running = true;
    void (async () => {
      while (!disposed) {
        const early = tookAtMs + RETRY_MS - Date.now();
        if (shown && phase === 'away' && early > 0) {
          // The native part takes the place away as soon as it has given it: not in a tight circle.
          tookAtMs = -Infinity;
          await orChange(pause(early));
        } else if (shown && phase !== 'here') await takeHold();
        else if (!shown && phase !== 'away') await letGo();
        else break;
      }
      running = false;
    })();
  }

  let started = false;
  const stopListening = native.onScreen((e) => {
    if (e.shown && shown) return;
    if (!e.shown) {
      leftAtMs = e.atMs;
      visits++;
      tookAtMs = -Infinity;
    } else if (phase === 'away' || phase === 'taking') {
      void controller.detach(); // a tap that found nobody is not from this visit
    }
    shown = e.shown;
    controller.setOnScreen(shown);
    if (shown) void tellPhone();
    else {
      noteShown(true);
      placeAway.set(null); // it is where it belongs
      placeHeld.set(null);
    }
    notify();
    if (started) kick();
  });

  /** The timer that the notification shows. */
  let slept = 'null';
  function tellSleep(session: Session | null): void {
    const sleep = JSON.stringify(session?.sleep ?? null);
    if (sleep === slept) return;
    slept = sleep;
    native.setSleep(session?.sleep ?? null).catch(() => (slept = '')); // the next change tells it again
  }

  let before: Session | null = null;
  function onState({ playing }: ControllerState): void {
    dropAnswered();
    noteShown(!playing);
    const session = controller.session;
    tellSleep(session);
    const keys = Object.keys(session ?? {}) as Array<keyof Session>;
    const same = (key: keyof Session): boolean =>
      key === 'sleep' ? JSON.stringify(session?.sleep) === JSON.stringify(before?.sleep) : session?.[key] === before?.[key];
    if (!!session === !!before && keys.every(same)) return;
    const opened = session?.bookId !== before?.bookId || session?.undecided !== before?.undecided;
    before = session;
    refresh();
    if (opened && session && !session.undecided) showKeptMove();
  }

  sync.setUploadGate(mayWrite);
  void controller.detach(); // until the place is back
  const stops = [
    stopListening,
    native.onGiven(() => controller.listen()),
    controller.state.subscribe(onState),
    controller.decision.subscribe(refresh),
    controller.moved.subscribe(onMove),
    settings.subscribe(refresh),
    bookSounds.subscribe(refresh),
    bookEdges.subscribe(refresh),
    sleepAtScene.subscribe(refresh),
    pauseOnUnplug.subscribe(() => void tellPhone()),
    resumeAfterCall.subscribe(() => void tellPhone()),
    shakeToExtend.subscribe(() => void tellPhone()),
    lockLines.subscribe(() => void tellPhone()),
    bedtime.subscribe(() => void tellPhone()),
    bedtimeOffUntil.subscribe(() => void tellPhone()),
    sync.onDriveSeen(() => {
      refresh();
      dropDone(); // one that had to ask until now
    }),
    sync.onChange((c) => {
      // An Undo from before a reset would bring the old place back.
      if (c.kind === 'forget' || (c.kind === 'progress' && isReset(c.record))) {
        const bookId = c.kind === 'forget' ? c.bookId : c.record.bookId;
        void inMoves(() => local.del(moveKey(bookId))).catch(() => {});
      }
      refresh();
    }),
  ];

  async function allBack(): Promise<boolean> {
    const until = Date.now() + SIGN_OUT_MS;
    while (phase !== 'here' && !disposed && Date.now() < until) await orChange(pause(until - Date.now()));
    return phase === 'here';
  }

  return {
    async start() {
      started = true;
      const first = changed;
      kick();
      await Promise.race([first, pause(START_MS)]);
    },
    ready: () => (usable ? Promise.resolve(visits) : new Promise((resolve, reject) => waiters.push({ resolve, reject }))),
    isReady: () => usable,
    owns,
    mayCommand,
    mustAsk,
    allBack,
    tryAgain: () => hurry(),
    pageHeld: refresh,
    async beforeSignOut() {
      await allBack();
      const playing = get(controllerState)?.playing;
      if (playing) await Promise.race([controller.togglePlay(), pause(OWNER_MS)]).catch(() => {});
      await Promise.race([controller.savesDone(), pause(OWNER_MS)]).catch(() => {});
      void ctx.requestFlush();
      await sync.settled(SIGN_OUT_MS);
      tableThere = ''; // it goes with the account
    },
    dispose() {
      disposed = true;
      placeAway.set(null);
      placeHeld.set(null);
      for (const stop of stops) stop();
      notify();
    },
  };
}

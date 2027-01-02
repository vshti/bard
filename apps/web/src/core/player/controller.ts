/**
 * PlayerController (plan Task 13, with Addenda A12/A13).
 *
 * Owns one open book at a time and mediates between the platform player
 * (Task 12), the progress sync engine (Task 8) and the UI. Where the book is
 * is a part and an offset, as the player reports them (plan 1.6.1); the time
 * in the book is worked out from that by `core/sync/place.ts` and `Timeline`.
 *
 * Behaviour pinned by the plan and the Global Constraints:
 *
 * - Progress is saved every 20 s while playing, on pause, on chapter
 *   change, and via the public `saveNow` (wired to visibilitychange /
 *   pagehide by Task 15).
 * - Resuming after a pause rewinds by `rewindAmountMs` (A13: a fresh
 *   open measures the pause from the opened record's `updatedAt`).
 * - `state: 'ended'` (last part finished) marks the book finished, saves,
 *   and fires the optional `onFinished` hook (A13, e.g. to drop the
 *   download).
 * - Sleep timers: a minute countdown pauses playback at zero; an
 *   end-of-chapter timer pauses when the current chapter ends. In both
 *   cases the volume fades linearly to 0 over the last 10 s before the
 *   pause (A12) and is restored to the user level afterwards; platforms
 *   that cannot set volume (iOS web) simply pause.
 */
import type { Readable } from 'svelte/store';
import { isHeard } from '../reading/units';
import type { IndexEntry } from '../library';
import { playedPart, PLAYS_ALL, type Edges, type PlayedPart } from '../library/edges';
import { pickLatest, withOwn, withReturned } from '../sync/latest';
import {
  entryOf,
  isReset,
  listenedAtOf,
  NEVER_LISTENED,
  sortEntries,
  timeOf,
  type ConflictEntry,
  type OpenResult,
  type PendingOpenResult,
  type ProgressRecord,
} from '../sync/records';
import {
  bookMsAt,
  bookMsIn,
  equalPlace,
  filePlaceOf,
  findIn,
  partsOfEntry,
  placeDistance,
  samePlace,
  type BookParts,
  type FilePlace,
  type Place,
} from '../sync/place';
import { onceStored, RemoteMovedError, type SavedPosition, type SyncEngine } from '../sync/syncEngine';
import { Timeline } from '../timeline';
import type { Book, BookChapter } from '../types';
import type { NativeReturn } from '../../platform/capacitor/bridge';
import type { PlatformPlayer, PlaySource, PlayerState } from '../../platform/types';
import { askFirst } from './askFirst';
import {
  previousChapterTarget,
  rewindAmountMs,
  toSentence,
  sceneEnd,
  sceneStart,
  MOST_TO_SCENE_MS,
  SCENE_LOOK_MS,
  TO_SCENE_FROM_MS,
  untilSentenceEnd,
  type Settings,
  type SleepTimer,
} from './rules';
import { MoveNotice, type PositionMove } from './moveNotice';
import type { Nap } from './nap';

/** Global Constraints line 50: save every 20 s while playing. */
const SAVE_INTERVAL_MS = 20_000;

/** A12: the volume fades linearly to 0 over the last 10 s before a sleep pause. */
const SLEEP_FADE_MS = 10_000;
/** After a timer has run out, a player may tell of a moment more. */
const STOPPING_MS = 3_000;
/** Plan 3.2: what a shake adds to the sleep timer. */
const SHAKE_MINUTES = 10;

/** Plan 1.5 Task 2 (R1): how often an answer Drive has overtaken is given anew. */
const ANSWER_RETRIES = 2;

/** m2: a re-checked position this close is where the player already is. */
const NO_MOVE_MS = 1_000;

/** Final review (R21): how long Play waits for one more look at Drive. */
const PLAY_LOOK_MS = 2_000;

/** With newer listening found by then, how much longer: a tap still counts for about 5 s. */
const PLAY_FOLLOW_MS = 3_000;

/** Plan 1.6 Task 0: after a longer pause, Play wants a look at Drive no older than this. */
const FRESH_MS = 60_000;

/** Plan 3.1: a native player as it is found. */
type Live = NonNullable<NativeReturn['live']>;
const NO_SCENES: readonly number[] = [];

/** Plan 3.1: what the native part needs to know of the open book, besides its record. */
export interface Session {
  bookId: string;
  title: string;
  author: string;
  book: BookParts;
  sources: PlaySource[];
  chapters: BookChapter[];
  /** Where its scenes begin, as time in the book. Empty when that isn't known. */
  scenes: readonly number[];
  speed: number;
  sleep: Live['sleep'];
  awake: Pick<Nap, 'set' | 'touched'> | null;
  /** Without the opening and the credits. */
  played: PlayedPart;
  /** No place is known yet, or a question is up. */
  undecided: boolean;
  /** Counts how often the player was sent to a place. */
  sent: number;
  /** Stored or chosen, but the player was not moved there yet. */
  goTo: FilePlace | null;
}

/** Plan 3.1: between `detach` and `attach` the place is not the controller's. */
interface Hold {
  /** Whether the place was known when it began. */
  known: boolean;
  over: Promise<void>;
  end: () => void;
  /** The last the player said since `listen`. `listenedAt`: what `spot` counts as, once there was a try to store it. */
  heard: { spot?: Spot; atMs?: number; listenedAt?: string; state?: PlayerState } | null;
  /** Something plays that nobody has taken hold of yet: `heard` is all there is of it. */
  loose?: { bookId: string; title: string; live: Live; record: ProgressRecord | null; files: BookParts };
  /** What the user asked for meanwhile. */
  wants: { play?: boolean; speed?: number; sleep?: { timer: SleepTimer } };
}

/** A place without its time in the book, which its file tells. */
const placeIn = ({ fileId, offsetMs }: NonNullable<Live['awake']>['set']): FilePlace => ({ partFileId: fileId, partOffsetMs: offsetMs, bookPositionMs: 0 });

function untilEnd(): Pick<Hold, 'over' | 'end'> {
  let end!: () => void;
  const over = new Promise<void>((resolve) => (end = resolve));
  return { over, end };
}

/** Plan 3.1: with a hand-over, what the bar was shown for is counted in steps of this. */
const NOTICE_STEP_MS = 1_000;

/** A time longer ago than any other. */
const NEVER = -Infinity;
/** Play this close to the start of a book begins it. */
const AT_START_MS = 1_000;
/** Longer than from one report of the player to the next it is a jump, and no listening. */
const MOST_BETWEEN_MS = 5_000;
/** Of the last file, played after the credits are left out: at its very end some browsers would start it anew. */
const LAST_MOMENT_MS = 300;
/** So close to its end a book counts as heard to the end. */
const AT_END_MS = 1_000;

/** What the UI subscribes to (plan Task 13 interface). */
export interface ControllerState {
  bookId: string | null;
  bookMs: number;
  totalMs: number;
  chapterIndex: number;
  playing: boolean;
  speed: number;
  sleepRemainingMs: number | null;
  /** Plan 1.2 Task 9 (M4): the active sleep timer, so the sheet can mark it. */
  sleep?: SleepTimer;
  /** The timer of minutes waits for the end of the scene. */
  sleepsAtScene?: true;
  /**
   * Plan 1.1 Task 3: an other-device/conflict prompt is pending. No position
   * is known yet, so play and saving are refused until the user chooses.
   * Plan 1.5: also while the controller answers by itself (then `decision` is null).
   */
  awaitingDecision: boolean;
  /** Plan 3.1: the player could not load the book, and nothing is on its way that would: only opening it again helps. */
  stuck?: true;
  /** Plan 4.3: nothing is spoken from the place on: it is a page after the narration. */
  over?: true;
}

export type { PendingOpenResult, PositionMove };

/**
 * Final review: names the open a position choice belongs to. `choose` with
 * a token that a later open (or another book) has overtaken does nothing.
 */
export interface DecisionToken {
  bookId: string;
  gen: number;
  /** What was on screen, how many answers the user had given, and where the player was. */
  question: PendingOpenResult | null;
  answers: number;
  at: Spot;
}

type ConflictQuestion = Extract<PendingOpenResult, { kind: 'conflict' }>;

/**
 * Plan 1.2 Task 2 (C1): `open()` result. `superseded` is controller-only: a
 * later `open()` started before this one finished, so this one changed
 * nothing and its caller must not act on it (no navigation, no prompt).
 */
export type ControllerOpenResult = OpenResult | { kind: 'superseded' };

/** `open()` failed as this device could not store the place of the book that is open. That one stays open. */
export class PlaceNotSavedError extends Error {
  constructor(
    /** Of the book that is open. */
    readonly title: string,
    options?: ErrorOptions,
  ) {
    super('The place of the open book could not be stored.', options);
    this.name = 'PlaceNotSavedError';
  }
}

/** What `choose` needs from a progress record or a conflict choice. */
export interface PositionChoice extends Place {
  speed?: number;
  finished?: boolean;
  updatedAt?: string;
  /**
   * What sync holds for this position, when the caller has it: its
   * `listenedAt` goes with later saves of the place (final review, C1).
   */
  record?: ProgressRecord;
}

/** Plan 1.6.1: the files of the open book as Drive has them now. */
export interface FreshParts {
  entry: IndexEntry;
  /** The player uses this entry from now on. */
  opened: () => void;
}

/** A part and an offset in it; the offset may be past a guessed length. */
interface Spot {
  partIndex: number;
  offsetMs: number;
}

/** Real lengths may be this much off; further past its length, a file's length was a guess. */
const PAST_LENGTH_MS = 1_000;
/** How long before the end of a file the place in one that is gone may be. */
const BEFORE_END_MS = 10_000;

const START: FilePlace = { partFileId: '', partOffsetMs: 0, bookPositionMs: 0 };

const sameSpot = (a: Spot, b: Spot): boolean => a.partIndex === b.partIndex && a.offsetMs === b.offsetMs;

export interface ControllerDeps {
  player: PlatformPlayer;
  sync: SyncEngine;
  settings: () => Settings;
  /** Media sources for a book: `/stream/…` or `/local/…` per download state (Task 15). */
  sourcesFor(bookId: string, entry: IndexEntry): PlaySource[];
  /** Plan 4.3: the same files for telling places apart; those of an ebook know its text too. */
  partsFor?(bookId: string, entry: IndexEntry): BookParts;
  /**
   * Plan 1.6.1: a place is in a file the open book doesn't have, so the list
   * may be old. Null when Drive could not tell.
   */
  lookAgain?(bookId: string): Promise<FreshParts | null>;
  now?: () => number;
  /** A13: called after `markFinished(true)`; Task 15 uses it to remove downloads. */
  onFinished?: (bookId: string) => void;
  /** Whether the last place could be stored on this device. Called when that changes. */
  onStored?: (isStored: boolean) => void;
  /** Plan 3.2: a shake gave the sleep timer more; it has `leftMs` now. */
  onExtended?: (leftMs: number) => void;
  /** Plan 6.2: the sleep timer ran out, and stopped what played. */
  onSlept?: (nap: Nap) => void;
  /** Asked while it plays without a sleep timer: the minutes of one that starts by itself now. */
  bedtime?: () => number | null;
  /** The listener wants no sleep timer. */
  onSleepOff?: () => void;
  /** Whether a timer of minutes waits for the end of the scene. Absent: it does. */
  waitsForScene?: () => boolean;
  /** After days away it starts at the beginning of the scene, and not here any more. */
  onSceneStart?: (from: { bookMs: number; place: FilePlace }) => void;
  /** Plan 1.1 Task 7: lock-screen artwork (`CoverCache.getCoverUrl`). */
  artworkFor?: (bookId: string) => Promise<string | null>;
  /**
   * Plan 3.1, only with a hand-over: whether the place is the controller's.
   * Asked at the moment it acts by itself: a timer or an answer from Drive can
   * be late by minutes, as Android stops the web code in the background.
   */
  ownsPlace?: () => Promise<boolean>;
  /** Plan 3.1 (R12), with `ownsPlace`: the same for commands to the player and looks in Drive, which need a real yes. */
  mayCommand?: () => Promise<boolean>;
  /**
   * Plan 3.1 (R22): whether to ask this, though following is on. The bar can
   * hold one place, and following would put another in the place of the one it
   * has now.
   */
  mustAsk?: (question: PendingOpenResult, bookId: string) => Promise<boolean>;
  /** Plan 4.3: a page of this device that waits for its reader's word on another device's place. */
  heldPage?: (bookId: string) => Promise<ConflictEntry | null>;
  /** The speed of a book that has one of its own, whatever a place says: a narrated ebook's place has that of listening or of reading along. */
  speedOf?: (bookId: string) => number | null;
  /** How long the opening and the credits are that are left out. */
  edgesOf?: (bookId: string) => Edges;
}

/** Waits for `p`, which never rejects, but no longer than `ms`. */
function within(p: Promise<unknown>, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    void p.then(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}

export class PlayerController {
  /** Live playback state for the UI (hand-rolled store; compatible with svelte/store). */
  readonly state: Readable<ControllerState>;
  /**
   * Plan 1.2 Task 2: the pending "which position?" decision for the open
   * book, owned here alone. `requestDecision` raises it, `choose` ends it.
   */
  readonly decision: Readable<PendingOpenResult | null>;
  /** Plan 1.5 Task 2: the last move Bard made by itself, for the "Moved to" bar. */
  readonly moved: Readable<PositionMove | null>;

  private readonly subs = new Set<(s: ControllerState) => void>();
  private readonly decisionSubs = new Set<(d: PendingOpenResult | null) => void>();
  private pendingDecision: PendingOpenResult | null = null;
  /**
   * C1: bumped by `overtake()`; what has a stale one stops at its next await. An `open()` does it twice: when it is
   * asked for, and when its book takes the place of the last one, as until then what is done is about that one.
   */
  private openGen = 0;
  private readonly notice: MoveNotice;
  /**
   * Plan 1.5 Task 2 (R5): per book, the last of the answers in progress; the
   * next one starts after it.
   */
  private readonly answering = new Map<string, Promise<unknown>>();
  /** A re-check waiting for its turn: it looks afresh, so later questions join it. */
  private waiting: { gen: number; run: Promise<void> } | null = null;
  /** The user's answer being applied; looks and Undo for the same book wait for it. `run` never rejects. */
  private choosing: { bookId: string | null; run: Promise<void> } | null = null;
  /** Counts the user's answers: what was found before one is not applied after it. */
  private answers = 0;
  /** Counts loads: a seek that ends after one was in the place before it. */
  private loads = 0;
  /** Plan 3.1: `OpenResult.returns` of what the player stands on. */
  private returns = 0;
  /** R4: an answer failed during playback; the next pause tries again. */
  private unanswered = false;
  /** R21: a Play that looks at Drive first; cleared when it starts or is called off. */
  private starting: object | null = null;
  /** R21: when the browser last refused to start, as it may after such a look; the next Play soon after starts at once. */
  private refusedAtMs = NEVER;
  /**
   * Plan 1.6 Task 0: when this book was last paused here, or opened if it has
   * not played since. Unlike `pausedAtMs`, never a record's time, and kept
   * when a start is refused.
   */
  private idleSinceMs = NEVER;
  /** Plan 1.6 Task 0: when the last look that Drive answered for the open book began. */
  private lookedAtMs = NEVER;
  /** R13: the finished flag was changed here, and Drive was not yet seen to agree. */
  private finishedHere = false;
  /** So too, while the question that is up was there. */
  private markedAsAsked = false;

  private isGuest = false;
  private readonly player: PlatformPlayer;
  private readonly sync: SyncEngine;
  private readonly getSettings: () => Settings;
  private readonly sourcesFor: (bookId: string, entry: IndexEntry) => PlaySource[];
  private readonly partsFor: (bookId: string, entry: IndexEntry) => BookParts;
  private readonly now: () => number;
  private readonly onFinished?: (bookId: string) => void;
  private readonly bedtime?: () => number | null;
  private readonly onSleepOff?: () => void;
  private readonly waitsForScene: () => boolean;
  private readonly onSceneStart?: (from: { bookMs: number; place: FilePlace }) => void;
  private readonly onStored?: (isStored: boolean) => void;
  private readonly onExtended?: (leftMs: number) => void;
  private readonly onSlept?: (nap: Nap) => void;
  private readonly artworkFor?: (bookId: string) => Promise<string | null>;
  private readonly lookAgain?: (bookId: string) => Promise<FreshParts | null>;
  private readonly ownsPlace?: () => Promise<boolean>;
  private readonly mayCommand?: () => Promise<boolean>;
  private readonly heldPage?: (bookId: string) => Promise<ConflictEntry | null>;
  private readonly mustAsk?: (question: PendingOpenResult, bookId: string) => Promise<boolean>;
  private readonly speedOf?: (bookId: string) => number | null;
  private readonly edgesOf?: (bookId: string) => Edges;
  /** Plan 3.1: `Session.goTo`. */
  private goTo: FilePlace | null = null;
  /** An Undo that has yet to be applied, and found the place known. */
  private undoing = false;
  /** An Undo or answer of the user's under way, as the move that leads back to what they chose. */
  private chosenMove: PositionMove | null = null;
  /** Plan 3.1: set while the place is not the controller's. */
  private hold: Hold | null = null;
  /** The Play under way, to its end; settles without rejecting. */
  private playStarted: Promise<void> = Promise.resolve();
  /** The latest `open`. */
  private opening: Promise<unknown> = Promise.resolve();
  /** When the player came to `at`. */
  private atSinceMs = 0;
  /** Media Session text for the open book (plan 1.1 Task 7). */
  private bookTitle = '';
  private author = '';
  private artworkUrl: string | undefined;
  /** The last question for artwork; the answer to an older one is dropped. */
  private artworkAsked: object | null = null;
  /** Plan 1.6 Task 3: what `open` was given, until it takes over from the previous book. */
  private incoming: { book: Book; entry: IndexEntry } | null = null;
  /** What an `open` under way is storing the last place of (`saveHeard`): a later tap must see to it too. */
  private storing: Hold | null = null;
  /** The book was tapped, and a question about its place came before the sound. */
  private playsOnceAnswered = false;
  /** Counts the calls of `pausePlaying`: a Play that began before one makes no sound after it. */
  private callsOff = 0;
  /** Plan 4.3: the place of the open book is the page's now. What to do when Play is pressed elsewhere than there. */
  private parked: (() => void) | null = null;
  private parkedSeek: ((partIndex: number, offsetMs: number) => void) | null = null;
  /** Plan 4.5: where Play would start then. */
  private startsAt: (() => FilePlace | null) | null = null;
  /** How often the player was sent to a place. */
  private sent = 0;
  /** The last of them: the same object as long as it is the same place. */
  private pageGoTo: FilePlace | null = null;
  /** A look was asked for while `incoming` was set. */
  private lookSkipped = false;

  private bookId: string | null = null;
  private timeline: Timeline | null = null;
  private chapters: BookChapter[] = [];
  private sources: PlaySource[] = [];
  private book: BookParts = { parts: [], read: true };
  /** What the open book was opened with. */
  private openedWith: { book: Book; entry: IndexEntry } | null = null;
  /** Where the player is, as it reports it. */
  private at: Spot = { partIndex: 0, offsetMs: 0 };
  /** `at` as a time in the book, for the screens. */
  private currentBookMs = 0;
  /**
   * Plan 1.6 Task 0: where the player was before an auto-rewind that has not
   * been played yet. Until sound starts that is still the place here (`place`).
   */
  private rewoundFrom: Spot | null = null;
  private isStored = true;
  /**
   * Plan 1.6.1: the recorded place, when its file isn't in the book and the
   * player stands at about the same time instead. Until that is heard or the
   * user moves, this stays the place here: nobody reached the other one.
   */
  private lost: FilePlace | null = null;
  private chapterIndex = 0;
  private playing = false;
  private speed = 1;
  /** The player is faster than `speed` for now. */
  private hurried = false;
  private finished = false;
  /** Finding #6: false while a prompt decides where this book resumes. */
  private positionKnown = true;
  /** The player has the open book's files. */
  private isLoaded = false;
  /** The last load failed; only of interest while no place is known. */
  private loadFailed = false;
  /** Plan 1.1 Task 4: skip re-saving an identical record (lifecycle saves fire often). */
  private lastSavedKey: string | null = null;
  /** The record sync holds for the place in the player, once saved, opened or followed. */
  private lastRecord: ProgressRecord | null = null;
  /**
   * Web: the place last given to sync as heard just then, and when that was. Should that save fail, the next one is
   * no new listening. Null once the player has moved on.
   */
  private firstTry: (FilePlace & { listenedAt: string }) | null = null;
  /** The latest save; settles without rejecting. */
  private saving: Promise<void> = Promise.resolve();
  private lastPlayerState: PlayerState = 'idle';
  /** Wall-clock time playback paused at; drives the auto-rewind (A13). */
  private pausedAtMs: number | null = null;
  private saveTimer: ReturnType<typeof setInterval> | null = null;

  private sleep: SleepTimer = null;
  /** Minutes timers: wall-clock end time. */
  private sleepEndsAtMs: number | null = null;
  /** End-of-chapter timers: book-time at which the tracked chapter ends. */
  private sleepEndMs: number | null = null;
  private sleepTicker: ReturnType<typeof setInterval> | null = null;
  /** The timer of minutes ends with a sentence already. */
  private endsWithSentence = false;
  /** Where in the book the timer of minutes ends, once it waits for a scene. */
  private sceneEndMs: number | null = null;
  private known: { bookId: string; scenes: readonly number[] } | null = null;
  private sleptAtMs = NEVER;
  /** Plan 6.2: with a timer, where it was set and where the listener last did something. */
  private awake: Pick<Nap, 'set' | 'touched'> | null = null;

  /** A12: user-chosen volume; a sleep fade is a transient multiple of it. */
  private userVolume = 1;
  /** True while a sleep fade is driving the volume below the user level. */
  private fadingVolume = false;

  constructor(deps: ControllerDeps) {
    this.player = deps.player;
    this.sync = deps.sync;
    this.getSettings = deps.settings;
    this.sourcesFor = deps.sourcesFor;
    this.partsFor = deps.partsFor?.bind(deps) ?? ((_, entry) => partsOfEntry(entry));
    this.now = deps.now ?? (() => Date.now());
    this.onFinished = deps.onFinished;
    this.onStored = deps.onStored;
    this.onExtended = deps.onExtended;
    this.onSlept = deps.onSlept;
    this.bedtime = deps.bedtime;
    this.onSleepOff = deps.onSleepOff;
    this.waitsForScene = deps.waitsForScene ?? (() => true);
    this.onSceneStart = deps.onSceneStart;
    this.artworkFor = deps.artworkFor;
    this.lookAgain = deps.lookAgain?.bind(deps);
    this.ownsPlace = deps.ownsPlace;
    this.mustAsk = deps.mustAsk?.bind(deps);
    this.speedOf = deps.speedOf;
    this.edgesOf = deps.edgesOf;
    this.heldPage = deps.heldPage?.bind(deps);
    if (deps.mayCommand) {
      this.mayCommand = async () => {
        const gen = this.openGen;
        if (await deps.mayCommand!()) return true;
        if (gen === this.openGen) this.letGo();
        return false;
      };
      this.player = askFirst(deps.player, this.mayCommand);
    }
    this.notice = new MoveNotice(this.now, deps.ownsPlace && NOTICE_STEP_MS);
    this.moved = this.notice.store;

    this.player.on('position', (partIndex, offsetMs, atMs = this.now()) => {
      const spot = { partIndex, offsetMs };
      if (!this.hold) this.onPosition(spot, atMs);
      else if (this.hold.heard) Object.assign(this.hold.heard, { spot, atMs, listenedAt: undefined });
    });
    this.player.on('state', (s) => {
      if (!this.hold) this.onPlayerState(s);
      else if (this.hold.heard) this.hold.heard.state = s;
    });
    // Plan 1.1 Task 7 (#11): lock screen / headphones / car controls.
    // Plan 1.2 Task 2 (m13): every handler is a no-op while no position is known.
    const gated = (fn: () => void) => () => {
      if (this.positionKnown && !this.parked) fn();
    };
    this.player.setActionHandlers({
      play: () => {
        if (this.hold) this.want({ play: true });
        else if (this.positionKnown && !this.playing) void this.togglePlay();
      },
      pause: () => {
        if (this.hold) return this.want({ play: false });
        this.starting = null;
        if (this.positionKnown && this.playing) this.player.pause();
      },
      seekBackward: gated(() => void this.skip(-this.getSettings().skipBackMs)),
      seekForward: gated(() => void this.skip(this.getSettings().skipForwardMs)),
      // screens.html §6: previous/next track buttons skip, they don't jump chapters.
      previousTrack: gated(() => void this.skip(-this.getSettings().skipBackMs)),
      nextTrack: gated(() => void this.skip(this.getSettings().skipForwardMs)),
      seekTo: (partMs, partIndex = this.at.partIndex) => {
        if (this.parked) return this.parkedSeek?.(partIndex, Math.max(0, partMs));
        if (!this.timeline || !this.positionKnown) return;
        void this.moveTo({ partIndex, offsetMs: Math.max(0, partMs) }, null);
      },
      setSleep: (t) => this.setSleepTimer(t),
      extendSleep: () => {
        this.extendSleep(SHAKE_MINUTES);
        const left = this.sleepRemainingMs();
        if (left !== null) this.onExtended?.(left);
      },
    });

    this.state = {
      subscribe: (run) => {
        this.subs.add(run);
        run(this.snapshot());
        return () => {
          this.subs.delete(run);
        };
      },
    };
    this.decision = {
      subscribe: (run) => {
        this.decisionSubs.add(run);
        run(this.pendingDecision);
        return () => {
          this.decisionSubs.delete(run);
        };
      },
    };
  }

  /** A12: the UI hides the volume slider when this is false (iOS web). */
  get canSetVolume(): boolean {
    return this.player.canSetVolume;
  }

  /** A player with no volume slider may still fade out for the sleep timer. */
  private get canFade(): boolean {
    return this.player.canFade ?? this.player.canSetVolume;
  }

  // -------------------------------------------- hand-over (plan 3.1, Android)

  /**
   * The place is no longer the controller's: from here until `attach` (or
   * `resume`, or `open`) it saves nothing, looks for nothing, gives the player
   * no command and ignores what that says. Resolves once the last place is
   * stored; never rejects, as the native part has that place too. When it had
   * let go already, `forget` drops what the user asked for since.
   */
  async detach(forget = true): Promise<void> {
    if (this.hold) {
      // A new one: what `attach` left to do is off.
      this.hold = { ...this.hold, heard: null, loose: undefined, ...(forget ? { wants: {} } : {}) };
      this.pushState();
    } else {
      const { fadingVolume } = this;
      this.hurry(null); // or the native part has that as the speed
      const last = this.saveIfChanged().catch(() => {});
      this.letGo();
      if (fadingVolume && this.canFade) this.player.setVolume(this.userVolume);
      await last;
    }
    await this.saving;
  }

  private letGo(): void {
    if (this.hold) return;
    this.storing = null; // the native part has that place, and newer ones
    this.hold = { known: this.positionKnown, ...untilEnd(), heard: null, wants: {} };
    const { chosenMove } = this;
    this.overtake();
    this.positionKnown = false;
    this.fadingVolume = false;
    this.hurried = false;
    this.stopSaveTicker();
    this.stopSleepTicker();
    this.notice.setPlaying(false);
    if (chosenMove) this.notice.set({ ...chosenMove, cut: true });
    this.pushState();
  }

  /** What is under way stops at its next step. */
  private overtake(): number {
    this.starting = null;
    this.playsOnceAnswered = false;
    this.chosenMove = null;
    this.undoing = false;
    return ++this.openGen;
  }

  /** The user's tap on a book, their Play and the answers under way, for `limitMs` at most: they still count when Bard leaves the screen. */
  finishing(limitMs: number): Promise<void> {
    const answer = this.bookId === null ? undefined : this.answering.get(this.bookId);
    const all = [this.opening, this.playStarted, answer, this.choosing?.run].map((p) => Promise.resolve(p).catch(() => {}));
    return within(Promise.all(all), limitMs);
  }

  /** What the player says from now on is newer than the `live` that `attach` will get. */
  listen(): void {
    if (this.hold) this.hold.heard = {};
  }

  /** There is nothing to take hold of. */
  resume(): void {
    this.hold?.end();
    this.hold = null;
    this.pushState();
  }

  /**
   * Takes hold of a book that the native part went on with, after the engine
   * has stored what came back. The player is left alone: it knows better. Only
   * when it has nothing loaded (`live` is null), other files than this device
   * can find, or stands paused where nothing was stored, the book is opened as
   * usual. Resolves once the place heard now is stored; rejects if it can't be.
   *
   * Never asks Drive: that is in the function it returns, for when the native
   * part has heard that its place is stored. Until then the controller has let
   * go, and only listens; opening another book ends that.
   */
  async attach(book: Book, entry: IndexEntry, live: Live | null): Promise<(() => Promise<void>) | null> {
    this.letGo();
    return this.takeHold(this.hold!, book, entry, live);
  }

  private async takeHold(
    hold: Hold,
    book: Book,
    entry: IndexEntry,
    live: Live | null,
    fresh?: FreshParts | null,
  ): Promise<(() => Promise<void>) | null> {
    const same = this.bookId === book.id;
    const { record, returns } = await this.sync.standing(book.id);
    const fits = (parts: Array<{ fileId: string }>): boolean =>
      parts.length === live?.fileIds.length && parts.every((p, i) => p.fileId === live.fileIds[i]);
    const kept = same && !!live && this.plays(live.fileIds);
    if (this.hold !== hold) return null;
    // Heard on from there since: only the stored place itself is still to be gone to.
    const stored = same && record ? this.inFiles(record) : null;
    if (this.goTo && !(stored && equalPlace(stored, this.goTo))) {
      this.goTo = null;
      this.pushState();
    }
    const loose = live?.playing ? { bookId: book.id, title: entry.meta.title || book.title, live, record, files: this.partsFor(book.id, entry) } : undefined;
    if (live && !kept && !fits(entry.parts) && fresh === undefined) {
      hold.loose = loose;
      return async () => {
        const found = (await this.lookAgain?.(book.id).catch(() => null)) ?? null;
        if (this.hold !== hold) return;
        const rest = await this.takeHold(hold, book, found?.entry ?? entry, live, found);
        await rest?.();
      };
    }
    if (same && this.parked && !live?.playing) return this.stayParked(hold, record, kept ? live : null);
    const files = kept ? this.book : this.partsFor(book.id, entry);
    const spot: Spot = { partIndex: live?.partIndex ?? 0, offsetMs: live?.offsetMs ?? 0 };
    const question = same ? this.pendingDecision : null;
    const waits = question !== null && !live?.playing;
    // The recorded file is gone, and the player still stands where it was put instead.
    const lost = kept && this.lost && record && equalPlace(this.lost, record) && sameSpot(spot, this.at) ? this.lost : null;
    const cutShort = same && !hold.known;
    const apart = placeDistance(record ?? START, { ...START, partFileId: live?.fileIds[spot.partIndex] ?? '', partOffsetMs: spot.offsetMs }, files);
    const stands = lost !== null || (apart !== null && apart <= NO_MOVE_MS);

    if (!live || (!kept && !fits(entry.parts)) || (!live.playing && !waits && (cutShort || !stands))) {
      hold.loose = loose;
      // Bard may be gone again before the book is open, which can take Drive's time.
      const elsewhere = live && !live.playing && !stands && record && apart !== null && fits(entry.parts);
      return async () => {
        if (this.hold !== hold || (this.mayCommand && !(await this.mayCommand())) || this.hold !== hold) return;
        const playing = hold.heard?.state ? hold.heard.state === 'playing' : !!live?.playing;
        // As after a tap on the book: the screens show what went wrong. What came back is stored.
        const opened = await this.openAt(book, entry, elsewhere ? record : null).catch(() => null);
        if (opened?.kind === 'superseded') return; // another one was tapped: it is not to be paused
        fresh?.opened();
        this.grant({ play: playing, ...hold.wants });
      };
    }

    if (!kept) {
      this.useParts(book.id, entry);
      fresh?.opened();
    }
    if (!same) {
      this.bookId = book.id;
      this.setNames(book, entry);
      this.artworkUrl = undefined;
      void this.loadArtwork(book.id);
      if (this.notice.current?.bookId !== book.id) this.notice.set(null);
    }
    this.hold = null;
    this.goTo = null;
    this.unpark();
    this.lastRecord = record;
    this.playing = live.playing;
    this.lastPlayerState = live.playing ? 'playing' : 'paused';
    this.finished = record?.finished ?? live.finished;
    this.finishedHere = false;
    this.speed = live.speed;
    this.rewoundFrom = null;
    this.lost = lost;
    this.pausedAtMs = live.playing ? null : live.pausedAtMs;
    this.idleSinceMs = live.pausedAtMs ?? NEVER;
    this.lookedAtMs = live.lookedAtMs ?? NEVER;
    this.refusedAtMs = NEVER;
    // What the engine has is where a paused player stands, give or take a moment nobody heard.
    const found = record && !live.playing && !lost ? findIn(record, this.book) : null;
    const at = found && !found.gone ? { partIndex: found.partIndex, offsetMs: found.offsetMs } : spot;
    const chapter = this.timeline!.chapterAt(this.bookMsOfSpot(at));
    this.chapterIndex = chapter.index; // not a change of chapter
    this.takeSleep(live, this.bookMsOfSpot(at));
    this.publishMetadata();
    if (!waits) {
      this.setDecision(null);
      // Two places are still not settled: the next pause asks, as sound must not stop for it.
      this.unanswered = live.playing && (question !== null || !!record?.pendingConflict?.length);
      this.returns = returns;
      this.positionKnown = true;
    }
    this.noteSpot(at);
    this.touched(); // Bard is on the screen again
    this.atSinceMs = this.heardNow();
    const saved = this.atRecordedPlace() && live.speed === (record?.speed ?? 1) && this.finished === (record?.finished ?? false);
    this.lastSavedKey = saved ? this.saveKey() : null;
    if (live.playing) this.startSaveTicker();
    this.notice.setPlaying(live.playing);
    this.pushState();
    hold.end();
    const { heard } = hold;
    if (heard?.spot) this.onPosition(heard.spot, heard.atMs ?? this.now());
    if (heard?.state && heard.state !== this.lastPlayerState) this.onPlayerState(heard.state);
    this.grant(hold.wants);
    this.speedAgain(hold);
    await this.saveIfChanged();
    return null;
  }

  /** Plan 4.5: the page of an ebook had the place when Bard left the screen, and nothing plays: it has it again. `live`: the player as it is; null: Play has to load the book. */
  private stayParked(hold: Hold, record: ProgressRecord | null, live: Live | null): null {
    this.hold = null;
    this.goTo = null;
    this.positionKnown = true;
    this.pageGoTo = null; // the native part may have been there: the same page again is a new choice
    this.lastRecord = record;
    this.finished = record?.finished ?? this.finished;
    this.lastPlayerState = 'paused';
    this.idleSinceMs = live?.pausedAtMs ?? this.idleSinceMs;
    if (live) {
      this.speed = live.speed;
      this.noteSpot(live);
    } else this.isLoaded = false;
    this.pushState();
    hold.end();
    this.grant(hold.wants);
    this.speedAgain(hold);
    return null;
  }

  /** What was heard of a player that nobody took hold of, before it is loaded with something else. */
  private async saveHeard({ loose, heard }: Hold): Promise<void> {
    const partFileId = loose?.live.fileIds[heard?.spot?.partIndex ?? -1];
    if (!loose || !heard?.spot || partFileId === undefined) return;
    const { record, live, bookId, files } = loose;
    const partOffsetMs = heard.spot.offsetMs;
    // The file and its offset count; the time in the book is only as good as what was stored last.
    const since = record?.partFileId === partFileId ? partOffsetMs - record.partOffsetMs : 0;
    const last = record?.bookPositionMs ?? 0;
    // An ebook's is the time in its text; without the narration at hand the last one is nearest.
    const place = files.stored?.({ partFileId, partOffsetMs, bookPositionMs: last }) ?? {
      partFileId, partOffsetMs, bookPositionMs: isHeard({ partFileId }) ? last : Math.max(0, last + since),
    };
    // Kept for the next try, should this one fail: later listening elsewhere may be known by then.
    const listenedAt = (heard.listenedAt ??= this.sync.later(bookId, heard.atMs ?? 0));
    await this.sync.save({ bookId, ...place, speed: live.speed, finished: record?.finished ?? false, listenedAt });
  }

  private want(wants: Hold['wants']): void {
    if (this.hold) Object.assign(this.hold.wants, wants);
    this.pushState();
  }

  private grant({ play, speed, sleep }: Hold['wants']): void {
    if (this.hold) return; // Bard has left the screen again
    if (speed !== undefined) this.setSpeed(speed);
    if (sleep) this.setSleepTimer(sleep.timer);
    if (play !== undefined && play !== this.playing) void this.togglePlay().catch(() => {});
  }

  /** Where the scenes of a book begin, as time in it. */
  setScenes(bookId: string, scenes: readonly number[]): void {
    this.known = { bookId, scenes };
    if (bookId === this.bookId) this.pushState();
  }
  private get scenes(): readonly number[] {
    return this.known && this.known.bookId === this.bookId ? this.known.scenes : NO_SCENES;
  }

  /** The sleep timer as it runs natively. */
  private takeSleep({ sleep, awake, nightOff }: Live, bookMs: number): void {
    if (nightOff) this.onSleepOff?.();
    this.stopSleepTicker();
    const before = this.sleep;
    this.sleep = null;
    this.sleepEndsAtMs = null;
    this.sleepEndMs = null;
    this.endsWithSentence = false;
    this.sceneEndMs = null;
    if (awake) this.awake = { set: placeIn(awake.set), touched: placeIn(awake.touched) };
    if (!sleep) this.awake = null;
    if (!sleep) return;
    if (sleep.kind === 'minutes') {
      const minutes = Math.max(1, Math.ceil((sleep.endsAtMs - this.now()) / 60_000));
      this.sleep = before?.kind === 'minutes' ? before : { kind: 'minutes', minutes };
      this.sleepEndsAtMs = sleep.endsAtMs;
      this.sleepTicker = setInterval(this.sleepTick, 1_000);
    } else {
      this.sleep = sleep;
      this.aimSleep(bookMs);
    }
    // A fade may be under way there; from here on it is this one's.
    this.fadingVolume = true;
    this.restoreVolume();
  }

  /** Resolves once the place is the controller's; at once if it is. */
  private async held(): Promise<void> {
    while (this.hold) await this.hold.over;
  }

  /** Whether the controller may act by itself now. If not, it has let go. Never asked on the web. */
  private async mine(): Promise<boolean> {
    if (!this.ownsPlace || (await this.ownsPlace())) return true;
    this.letGo();
    return false;
  }

  /** The open book for the native part; null without one. */
  get session(): Session | null {
    const { bookId, bookTitle: title, author, book, chapters, speed, sleepEndsAtMs } = this;
    if (bookId === null) return null;
    let sleep: Session['sleep'] = null;
    if (this.sleep?.kind === 'endOfChapter') sleep = this.sleep;
    else if (this.sleep && sleepEndsAtMs !== null) sleep = { kind: 'minutes', endsAtMs: sleepEndsAtMs };
    const undecided = !(this.hold?.known ?? this.positionKnown);
    return { bookId, title, author, book, sources: this.sources, chapters, scenes: this.scenes, speed, sleep, awake: this.awake, played: this.played, undecided, sent: this.sent, goTo: this.parked ? this.goToOfPage() : this.goTo };
  }

  private goToOfPage(): FilePlace | null {
    const place = this.startsAt?.() ?? null;
    if (!place) return (this.pageGoTo = null);
    if (!this.pageGoTo || !equalPlace(place, this.pageGoTo)) this.pageGoTo = place;
    return this.pageGoTo;
  }

  /** What the open book was opened with; null without one. */
  get opened(): { book: Book; entry: IndexEntry } | null {
    return this.openedWith;
  }

  /** Whether these are the files of the open book, as the player got them. */
  plays(fileIds: string[]): boolean {
    return this.sources.length === fileIds.length && this.sources.every((s, i) => s.fileId === fileIds[i]);
  }

  /** Whether it plays from these very addresses: a new version of an ebook has its sound elsewhere, under the same names. */
  private isFrom(sources: PlaySource[]): boolean {
    return this.sources.length === sources.length && this.sources.every((s, i) => s.fileId === sources[i]!.fileId && s.url === sources[i]!.url);
  }

  /** Where the player would stand for a recorded place, in the files it has. */
  private inFiles(place: Place): FilePlace {
    const { partIndex, offsetMs } = findIn(place, this.book);
    return this.placeOf({ partIndex, offsetMs });
  }

  /** Sets `Session.goTo`: from here on a native player starts at `place`. The same object as long as it is the same choice. */
  private headFor(place: Place): void {
    const goTo = this.inFiles(place);
    if (!this.goTo || !equalPlace(goTo, this.goTo)) this.goTo = goTo;
    this.pushState();
  }

  /** Now, as a time of listening to the open book. */
  private heardNow(atMs = this.now()): number {
    return timeOf(this.sync.later(this.bookId!, atMs));
  }

  /** Whether an Undo or answer of the user's for this book is under way. */
  isChoosing(bookId: string): boolean {
    return this.chosenMove?.bookId === bookId;
  }

  /** Shows the bar for a move made elsewhere, or before a restart, if its book is open. */
  showMove(move: PositionMove, shownMs = 0): void {
    if (move.bookId === this.bookId && !this.parked) this.notice.set(move, shownMs);
  }

  /** How long the bar on screen was shown while playing. */
  get moveShownMs(): number {
    return this.notice.shownMs;
  }

  /** Plan 3.1: Android shows Bard, or no longer does. */
  setOnScreen(shown: boolean): void {
    this.notice.setVisible(shown);
  }

  // ------------------------------------------------------------- visualizer

  /** Plan 1.3 Task 4: turn the visualizer on/off; no-op when the platform lacks it. */
  setVisualizer(on: boolean): void {
    this.player.setVisualizer?.(on);
  }

  /** Plan 1.3 Task 4: fill `into` with frequency data; returns sampleRate or 0. */
  readFrequency(into: Uint8Array): number {
    return this.player.readFrequency?.(into) ?? 0;
  }

  // ---------------------------------------------------------------- volume

  /** The level the user chose (0–1); a sleep fade does not change it. */
  get volume(): number {
    return this.userVolume;
  }

  /** A12: sets the playback volume (0–1); a no-op where volume can't be set. */
  setVolume(v: number): void {
    if (!this.canSetVolume) return;
    this.userVolume = Math.min(Math.max(v, 0), 1);
    if (!this.fadingVolume) this.player.setVolume(this.userVolume);
  }

  /** A12: returns the volume to the user level after a sleep pause. */
  restoreVolume(): void {
    if (!this.fadingVolume) return;
    this.fadingVolume = false;
    if (this.canFade) this.player.setVolume(this.userVolume);
  }

  /**
   * A12: fades the volume linearly toward 0 across the last
   * `SLEEP_FADE_MS` before a sleep pause; outside the window (e.g. after
   * the timer was extended) the user level is restored.
   */
  private fadeVolume(remainingMs: number): void {
    if (!this.canFade) return;
    if (remainingMs > SLEEP_FADE_MS) {
      this.restoreVolume();
      return;
    }
    this.fadingVolume = true;
    this.player.setVolume((this.userVolume * Math.max(0, remainingMs)) / SLEEP_FADE_MS);
  }

  // ---------------------------------------------------------------- open

  /**
   * Opens a book: loads its position from sync and primes the player.
   * `other-device` / `conflict` results raise the decision (no seek, no
   * saving) until `choose` is called. With `followLastPosition` on they are
   * answered here, and the result is `ok` unless that failed.
   *
   * C1: each call takes a generation; after every await, a call that a
   * later `open()` has overtaken returns `superseded` and touches nothing.
   */
  open(book: Book, entry: IndexEntry): Promise<ControllerOpenResult> {
    return this.openAt(book, entry, null);
  }

  /**
   * Plan 4.3: opens an ebook's narration at the place its reader is at, without a look in Drive: the page has done
   * that. The place is the player's again, but nothing is stored before something else is heard. Of the book that is
   * open already nothing is loaded anew. False when another opening overtook it, or it can't get there.
   */
  async openHere(book: Book, entry: IndexEntry, place: Place): Promise<boolean> {
    const isThere = this.bookId === book.id && !this.hold && !this.incoming && this.isLoaded && this.isFrom(this.sourcesFor(book.id, entry));
    if (!isThere) {
      const run = this.openNow(book, entry, null, place);
      this.opening = run;
      return (await run).kind !== 'superseded';
    }
    const gen = this.overtake();
    this.answers++;
    this.setDecision(null);
    this.notice.set(null);
    const { record } = await this.sync.standing(book.id);
    if (gen !== this.openGen) return false;
    this.goTo = this.lost = this.pausedAtMs = this.rewoundFrom = null;
    this.positionKnown = true;
    this.finished = record?.finished ?? false;
    const { partIndex, offsetMs } = findIn(place, this.book);
    if (!sameSpot(this.at, { partIndex, offsetMs })) {
      // Until it is there, the place stays with the page: what is stored meanwhile would be the old spot.
      const got = await this.moveTo({ partIndex, offsetMs }, null, true);
      if (gen !== this.openGen || !got) return false;
    }
    this.unpark();
    this.lastRecord = record;
    this.lastSavedKey = this.saveKey();
    this.pushState();
    return true;
  }

  /**
   * Plan 4.3: an ebook's page has the place from now on. The player stands paused and says nothing of its own place
   * until `openHere` or `open`; Play on headphones or the lock screen is `onPlay`. `startsAt`: the place that this
   * would start at, for a native player that does it while Bard is off the screen; null where that isn't known.
   */
  park(onPlay: () => void, startsAt: (() => FilePlace | null) | null = null, onSeek: ((partIndex: number, offsetMs: number) => void) | null = null): void {
    // The tap on another book goes on.
    if (this.playing || this.bookId === null || this.incoming) return;
    this.overtake();
    this.parked = onPlay;
    this.parkedSeek = onSeek;
    this.startsAt = startsAt;
    this.stopSaveTicker();
    this.setDecision(null);
    this.notice.set(null);
  }

  /** The open book's place is its page's. */
  get isParked(): boolean {
    return this.parked !== null;
  }

  private unpark(): void {
    this.parked = this.parkedSeek = this.startsAt = this.pageGoTo = null;
  }

  /** The place that was heard last, if storing it has failed. */
  get unsaved(): FilePlace | null {
    const isSaved = !this.positionKnown || !!this.parked || this.bookId === null || !this.timeline || this.lastSavedKey === this.saveKey();
    return isSaved ? null : this.place();
  }

  /** Where the sound is at this moment, not at its last report. */
  exactly(): { partIndex: number; offsetMs: number } {
    return this.player.where?.() ?? this.at;
  }

  /** `apart`: the player has this book loaded elsewhere than at this stored place. Until it is there, that is `Session.goTo`. */
  private openAt(book: Book, entry: IndexEntry, apart: ProgressRecord | null): Promise<ControllerOpenResult> {
    const run = this.openNow(book, entry, apart);
    this.opening = run;
    return run;
  }

  private async openNow(book: Book, entry: IndexEntry, apart: ProgressRecord | null, here: Place | null = null): Promise<ControllerOpenResult> {
    const hold = this.hold ?? this.storing;
    hold?.end();
    this.hold = null;
    const asked = this.overtake();
    const incoming = (this.incoming = { book, entry });
    let left = false;
    try {
      if (hold?.loose) {
        this.storing = hold;
        try {
          await this.saveHeard(hold);
        } catch (err) {
          if (asked === this.openGen) {
            // As before the tap: the player is heard on, and the next tap tries again.
            this.hold = Object.assign(hold, untilEnd());
            throw new PlaceNotSavedError(hold.loose.title, { cause: err });
          }
        } finally {
          if (asked === this.openGen) this.storing = null;
        }
        if (asked !== this.openGen) return { kind: 'superseded' };
      }
      // m1: the previous book never plays behind a prompt, and its `ended`
      // can't mark the new book finished. Its position is saved first.
      if (this.bookId !== null) {
        const paused: unknown = this.player.pause();
        if (this.mayCommand) await paused;
        await this.savesEnded(); // the pause event's, mostly; one that failed is made again below
        if (asked !== this.openGen) return { kind: 'superseded' };
        try {
          await this.saveIfChanged();
        } catch (err) {
          if (asked === this.openGen) throw new PlaceNotSavedError(this.bookTitle, { cause: err });
        }
        if (asked !== this.openGen) return { kind: 'superseded' };
      }
      left = true;
    } finally {
      if (this.incoming === incoming) {
        this.incoming = null;
        const look = this.lookSkipped;
        this.lookSkipped = false;
        if (look && !left) void this.recheck();
      }
    }
    const gen = this.overtake(); // a tap on the last book meanwhile, or its last save
    ({ book, entry } = incoming); // renamed meanwhile
    this.unpark();
    this.stopSaveTicker();
    this.restoreVolume(); // A12: never carry a sleep fade across books
    this.awake = null;
    this.setDecision(null);

    if (this.bookId !== book.id) {
      this.goTo = null; // else it ends when the player is loaded
      this.sceneEndMs = null;
      if (this.sleep?.kind === 'endOfChapter') this.sleep = { kind: 'endOfChapter' }; // the other book's chapter means nothing here
    }
    this.bookId = book.id;
    this.useParts(book.id, entry);
    this.at = { partIndex: 0, offsetMs: 0 };
    this.currentBookMs = 0;
    this.rewoundFrom = null;
    this.lost = null;
    this.chapterIndex = 0;
    this.playing = false;
    this.finished = false;
    this.pausedAtMs = null;
    this.refusedAtMs = NEVER;
    this.idleSinceMs = this.now();
    this.lookedAtMs = NEVER;
    this.lastPlayerState = 'idle';
    this.positionKnown = false;
    this.isLoaded = this.loadFailed = false;
    this.lastSavedKey = null;
    this.lastRecord = null;
    this.firstTry = null;
    this.unanswered = false;
    this.finishedHere = false;
    this.returns = 0;
    if (this.notice.current?.bookId !== book.id || this.notice.current.missing) this.notice.set(null);
    this.notice.setPlaying(false);
    this.setNames(book, entry);
    this.artworkUrl = undefined;
    this.publishMetadata();
    if (apart) this.headFor(apart);
    else this.pushState();
    void this.loadArtwork(book.id);

    if (here) {
      const { record } = await this.sync.standing(book.id);
      if (gen !== this.openGen) return { kind: 'superseded' };
      this.useSpeed(this.speedFor(record?.speed ?? 1));
      this.finished = record?.finished ?? false;
      if (!(await this.loadPosition(here, gen))) return { kind: 'superseded' };
      this.lastRecord = record;
      this.lastSavedKey = this.saveKey();
      this.pushState();
      return record ? { kind: 'ok', record } : { kind: 'none' };
    }
    // Also after an answer that is still being applied: it was given before this.
    if (this.getSettings().followLastPosition || this.answering.has(book.id) || this.choosing?.bookId === book.id) {
      const settled = await this.inTurn(book.id, () => this.settle(book.id, null, gen));
      if (settled.kind !== 'superseded') this.pushState();
      return settled;
    }
    const result = await this.look(book.id, gen);
    if (gen !== this.openGen) return { kind: 'superseded' };
    if (result.kind === 'none') {
      this.useSpeed(this.speedFor(1));
      if (!(await this.loadPosition(START, gen))) return { kind: 'superseded' };
    } else if (result.kind === 'ok') {
      this.finished = result.record.finished;
      this.useSpeed(this.speedFor(result.record.speed));
      // A13: a fresh open measures the pause from the record's updatedAt,
      // so resuming a stale position rewinds immediately.
      const t = Date.parse(result.record.updatedAt);
      this.pausedAtMs = Number.isNaN(t) ? null : t;
      if (!(await this.loadPosition(result.record, gen))) return { kind: 'superseded' };
      this.lastRecord = result.record;
    } else {
      // 'other-device' / 'conflict': no seek and no saving until `choose`.
      this.ask(result);
    }
    if (result.kind === 'ok' || result.kind === 'none') {
      this.returns = result.returns ?? 0;
      // The opened position is already what sync holds: not a change to save.
      this.lastSavedKey = this.saveKey();
    }
    this.pushState();
    return result;
  }

  private useParts(bookId: string, entry: IndexEntry): void {
    if (this.openedWith) this.openedWith = { ...this.openedWith, entry };
    this.sources = this.sourcesFor(bookId, entry);
    this.timeline = new Timeline(entry.parts, entry.chapters);
    this.chapters = entry.chapters;
    this.book = this.partsFor(bookId, entry);
  }

  private setNames(book: Book, entry: IndexEntry): void {
    this.openedWith = { book, entry };
    this.bookTitle = entry.meta.title || book.title;
    this.author = entry.meta.author ?? '';
  }

  /**
   * Plan 1.6 Task 3: the open book has new names or a new cover. Takes over
   * those and nothing else: no time, no part, no save. Ignored for any other
   * book, and when the chapters aren't the same ones. Resolves once the
   * artwork is in place too; never rejects.
   */
  async updateDetails(book: Book, entry: IndexEntry): Promise<void> {
    const renamed = (chapters: BookChapter[]): BookChapter[] =>
      chapters.map((c, i) => ({ ...c, title: entry.chapters[i].title }));
    const { incoming } = this;
    if (incoming?.book.id === book.id && incoming.entry.chapters.length === entry.chapters.length) {
      incoming.book = { ...incoming.book, title: book.title };
      incoming.entry = { ...incoming.entry, meta: entry.meta, chapters: renamed(incoming.entry.chapters) };
    }
    if (this.bookId !== book.id || this.chapters.length !== entry.chapters.length) return;
    this.setNames(book, entry);
    this.chapters = renamed(this.chapters);
    this.publishMetadata();
    this.pushState(); // plan 3.1: the names are handed over too
    await this.loadArtwork(book.id);
  }

  /**
   * The open book has other chapters now, in the same files: some were found in it, or taken away. Takes over those and
   * nothing else. Ignored for any other book, and for other files.
   */
  renewChapters(book: Book, entry: IndexEntry): void {
    const isSame = (parts: Array<{ fileId: string; durationMs: number }>): boolean =>
      parts.length === entry.parts.length && parts.every((p, i) => p.fileId === entry.parts[i]!.fileId && p.durationMs === entry.parts[i]!.durationMs);
    const { incoming } = this;
    if (incoming?.book.id === book.id && isSame(incoming.entry.parts)) incoming.entry = { ...incoming.entry, chapters: entry.chapters };
    if (this.bookId !== book.id || !this.timeline || !isSame(this.book.parts)) return;
    this.setNames(book, entry);
    this.timeline = new Timeline(entry.parts, entry.chapters);
    this.chapters = entry.chapters;
    // Not a change of the chapter: nothing is saved for it.
    this.chapterIndex = this.timeline.chapterAt(this.currentBookMs).index;
    // Its number was one of the old list. Where it ends stays.
    if (this.sleep?.kind === 'endOfChapter') this.sleep = { kind: 'endOfChapter' };
    this.publishMetadata();
    this.pushState();
  }

  /**
   * Plan 1.2 Task 2: the "which position?" question for the open book. A
   * result for any other book (a late conflict, a stale re-check) is ignored.
   *
   * Plan 1.5 Task 2: with `followLastPosition` on, the newest listening
   * answers it (`settle`); otherwise, or while a prompt already shows, the
   * user does. Never rejects, so callers need not await it.
   *
   * `token`: from before Drive was asked. When the user has answered since,
   * `result` may be what they answered: Drive is asked again.
   */
  requestDecision(result: PendingOpenResult, token?: DecisionToken): Promise<void> {
    if (this.parked) return Promise.resolve();
    const bookId = result.kind === 'conflict' ? result.record.bookId : result.remote.bookId;
    if (this.bookId === null || bookId !== this.bookId || this.hold) return Promise.resolve();
    if (this.incoming) return this.recheck();
    const answered = token !== undefined && token.answers !== this.answers;
    if (answered || this.choosing?.bookId === bookId || this.answering.has(bookId)) return this.recheck();
    if (this.pendingDecision || this.isUsers(result)) {
      this.ask(result);
      return Promise.resolve();
    }
    const gen = this.openGen;
    return this.inTurn(bookId, () => this.settle(bookId, result, gen)).then(
      () => {},
      () => {},
    );
  }

  /** Whether only the user may answer: following is off, or this follows from an answer of theirs (R10). */
  private isUsers(question: PendingOpenResult): boolean {
    return !!question.chosen || !this.getSettings().followLastPosition;
  }

  /**
   * Plan 1.5 Task 2: looks in Drive again for the open book and settles what
   * it finds — after the answer in progress, if there is one (R5), so nothing
   * is weighed against a position that is just changing. Never rejects.
   */
  recheck(): Promise<void> {
    const bookId = this.bookId;
    if (this.incoming) this.lookSkipped = true; // needed only if that book does not open
    if (this.parked || bookId === null || this.hold || this.incoming) return Promise.resolve();
    const gen = this.openGen;
    if (this.waiting?.gen === gen) return this.waiting.run;
    const mustWait = this.answering.has(bookId);
    const run = this.inTurn(bookId, async () => {
      if (this.waiting?.gen === gen) this.waiting = null;
      if (gen === this.openGen) await this.settle(bookId, null, gen);
    }).catch(() => {});
    if (mustWait) this.waiting = { gen, run };
    return run;
  }

  /** Plan 4.3: a page read here without a connection, that the reader has yet to weigh against another device's, is part of the question. */
  private async withHeld(result: OpenResult): Promise<OpenResult> {
    if (result.kind === 'none') return result;
    const record = result.kind === 'other-device' ? result.remote : result.record;
    const page = await this.heldPage?.(record.bookId);
    if (!page) return result;
    const { version, returns, chosen } = result as Partial<PendingOpenResult>;
    const places = result.kind === 'conflict' ? result.entries : [entryOf(record), ...(result.kind === 'other-device' && result.local ? [entryOf(result.local)] : [])];
    if (places.some((p) => samePlace(p, page, this.book))) return result;
    return { kind: 'conflict', record, entries: sortEntries([...places, page]), version, returns, chosen };
  }

  /** Asks Drive where the book is, and remembers when, if Drive answered: `open` falls back to the local copy. */
  private async look(bookId: string, gen: number): Promise<OpenResult> {
    // Not the controller's: it has let go, so the caller finds itself overtaken.
    if (this.mayCommand && !(await this.mayCommand())) return { kind: 'none' };
    const began = this.now();
    const result = await this.withHeld(await this.sync.open(bookId));
    if (this.mayCommand && gen === this.openGen) await this.mayCommand();
    if (gen === this.openGen && !this.sync.lookFailed(bookId)) this.lookedAtMs = began;
    return result;
  }

  /** Runs `fn` after every earlier answer for this book; at once if there is none. */
  private inTurn<T>(bookId: string, fn: () => Promise<T>): Promise<T> {
    const before = this.answering.get(bookId);
    const run = before ? before.then(fn) : fn();
    const done: Promise<unknown> = run
      .catch(() => {})
      .then(() => {
        if (this.answering.get(bookId) === done) this.answering.delete(bookId);
      });
    this.answering.set(bookId, done);
    return run;
  }

  /**
   * Plan 1.5 Task 2: finds where the open book resumes, and answers any
   * question about it with the newest listening. `question` is one already in
   * hand; without it Drive is asked first. Runs only `inTurn`.
   *
   * - Playing: this device is the newest. Its place is recorded; nothing pauses
   *   or jumps, not even on failure (R4).
   * - Not playing: the gate closes, the answer is recorded, then loaded. When
   *   that fails, the prompt asks. Recorded means stored and queued here: the
   *   upload may take for ever, and the book must open (N2).
   * - Drive moved meanwhile (R1): asked again and weighed afresh.
   */
  private async settle(
    bookId: string,
    question: PendingOpenResult | null,
    gen: number,
  ): Promise<ControllerOpenResult> {
    const result = await this.settleOnce(bookId, question, gen);
    // Plan 3.1: Undo is refused until the player stands on what came back.
    if (result.kind === 'ok' || result.kind === 'none') this.returns = result.returns ?? 0;
    return result;
  }

  private async settleOnce(
    bookId: string,
    question: PendingOpenResult | null,
    gen: number,
  ): Promise<ControllerOpenResult> {
    const overtaken = { kind: 'superseded' } as const;
    let result: OpenResult | null = question;
    let asked = question;
    /** The gate was closed here, over a place the player still has loaded. */
    let placed = false;
    /** The question that was on screen before what Drive says now took its place. */
    let closed: PendingOpenResult | null = null;
    /** Where this device was before any move. */
    let home: ConflictEntry | null = null;
    /** Stored, but Bard left the screen before the player went there: Undo must still be offered. */
    const cutShort = (record: ProgressRecord): typeof overtaken => {
      if (this.hold && this.bookId === bookId) {
        this.headFor(record);
        this.announce(bookId, record, home);
      }
      return overtaken;
    };
    for (let tries = 0; ; tries++) {
      try {
        if (this.choosing?.bookId === bookId) await this.choosing.run;
        // An Undo waits for this to end: whatever would be found, it goes there.
        if (gen !== this.openGen || this.undoing) return overtaken;
        const { answers } = this;
        if (!result) {
          await this.savesDone();
          result = await this.look(bookId, gen);
          if (gen !== this.openGen || this.undoing) return overtaken;
          if (answers !== this.answers) {
            // Found before the user answered: that must not go over the answer.
            result = null;
            tries--;
            continue;
          }
          const before = this.pendingDecision;
          if (before && this.sync.lookFailed(bookId) && result.returns !== before.returns) {
            result = withReturned(before, result, this.sync.deviceId, this.book) ?? result;
          }
        }
        const pending = result.kind === 'conflict' || result.kind === 'other-device' ? result : null;
        // Asked about before, but it is settled: that question goes, or it could be
        // answered without a place that came back since (plan 3.1).
        const old = this.pendingDecision;
        if (old && !pending && (!this.sync.lookFailed(bookId) || result.returns !== old.returns)) {
          // It offered this device's place, maybe the only one to do so: Undo does now.
          home ??= pickLatest(old, this.sync.deviceId, this.book).previous;
          closed = old;
          this.playsOnceAnswered = false;
          this.setDecision(null);
        }
        if (this.pendingDecision || (pending && this.isUsers(pending))) {
          if (pending) this.ask(pending, result !== question);
          return result;
        }
        if (pending && this.mustAsk) {
          const must = await this.mustAsk(pending, bookId);
          if (gen !== this.openGen || this.undoing) return overtaken;
          if (answers !== this.answers) {
            result = null;
            tries--;
            continue;
          }
          if (must) {
            if (this.playing) this.unanswered = true; // R4: nothing pauses. The pause asks.
            else this.ask(pending, result !== question);
            return result;
          }
        }
        if (pending) asked = pending;

        if (this.playing && this.positionKnown) {
          if (pending) await this.recordPlace(bookId, gen);
          else {
            if (result.kind === 'ok') this.takeFinished(result.record);
            await this.saveReached();
          }
          return gen === this.openGen ? result : overtaken;
        }

        if (!pending) {
          if (result.kind !== 'ok') {
            // 'none': a new book, or one just forgotten elsewhere.
            if (placed) this.reopenGate();
            else if (!this.positionKnown) {
              this.useSpeed(this.speedFor(1));
              if (!(await this.loadPosition(START, gen))) return overtaken;
              this.lastSavedKey = this.saveKey();
            }
            return result;
          }
          const { record } = result;
          /** Moved or changed here while Drive was asked. */
          const unsaved = this.positionKnown && this.saveKey() !== this.lastSavedKey;
          if (this.isAt(record)) {
            this.takeFinished(record);
            if (!unsaved) {
              const speed = this.speedFor(record.speed);
              if (speed !== this.speed) this.useSpeed(speed);
              // What sync holds now: nothing to save, unless a mark made here differs.
              if (this.finished === record.finished) this.lastSavedKey = this.saveKey();
            }
            return result;
          }
          const own = this.lastRecord;
          // C1: a new speed or finished mark is not listening; only another place is.
          const movedHere = this.positionKnown && !this.atRecordedPlace();
          if (movedHere || (own && timeOf(listenedAtOf(own)) > timeOf(listenedAtOf(record)))) {
            // This device's place is newer after all: it stays, and is saved over the copy just read.
            this.takeFinished(record);
            if (!this.positionKnown) this.reopenGate();
            await this.saveNow();
            return result;
          }
          if (this.positionKnown) {
            placed = true;
            this.closeGate();
          }
          if (own) home ??= entryOf(own);
          // A13: a plain open measures the pause from the record's updatedAt.
          if (!(await this.arrive(record, asked ? listenedAtOf(record) : record.updatedAt, placed, gen))) return cutShort(record);
          this.announce(bookId, record, home);
          return result;
        }

        let weighed = pending;
        if (this.positionKnown) {
          // A place sought while paused is not saved yet: it counts too.
          const saved = this.savesDone();
          placed = true;
          this.closeGate();
          await saved;
          if (gen !== this.openGen) return overtaken;
        }
        if (this.lastRecord) weighed = asked = withOwn(pending, this.lastRecord, this.sync.deviceId, this.book);

        const { latest, previous } = pickLatest(weighed, this.sync.deviceId, this.book);
        // Asked again: a place of this device that came back since is where it was (plan 3.1).
        if (!home || previous?.deviceId === this.sync.deviceId) home = previous ?? home ?? latest;
        // Plan 3.1: it came back after the player had moved to later listening. Undo goes to it from now on.
        const cameBack = (pending.returns ?? 0) !== this.returns;
        if (cameBack && pending.kind === 'other-device' && pending.local && weighed !== pending) home = entryOf(pending.local);
        let record: ProgressRecord;
        if (weighed.kind === 'other-device' && (!weighed.local || previous)) {
          const { remote } = weighed;
          const { deviceId, deviceName } = remote;
          // Still that device's listening, also when a mark of ours went on it.
          record = { ...(await onceStored((stored) => this.sync.adopt(remote, stored))), deviceId, deviceName };
        } else {
          const local = weighed.kind === 'other-device' ? weighed.local : null;
          const opts = {
            listenedAt: latest.listenedAt,
            // The local copy may be one adopted from another device; it is still ours to keep.
            ...(local ? { speed: local.speed, finished: local.finished } : {}),
          };
          record = await onceStored((stored) => this.sync.resolve(bookId, latest, opts, stored));
        }
        const to = { ...record, deviceName: latest.deviceName };
        if (gen !== this.openGen) return cutShort(to);
        if (!(await this.arrive(record, listenedAtOf(record), placed, gen))) return cutShort(to);
        this.announce(bookId, to, home);
        return { kind: 'ok', record, returns: weighed.returns };
      } catch (err) {
        if (gen !== this.openGen) return overtaken;
        this.lookedAtMs = NEVER; // what it found was not taken over
        if (err instanceof RemoteMovedError && tries < ANSWER_RETRIES) {
          result = null;
          continue;
        }
        if (this.positionKnown && (this.playing || asked)) {
          // The gate stayed open: playing, at least until a moment ago (R4).
          // The question is still recorded in Drive; the pause asks it again.
          if (this.playing) this.unanswered = true;
          else void this.recheck();
          return asked ?? overtaken;
        }
        if (asked) {
          this.ask(asked);
          return asked;
        }
        if (closed) {
          this.ask(closed); // that place did not load either
          return closed;
        }
        if (placed) this.reopenGate();
        throw err;
      }
    }
  }

  /** Playing: records the place being heard as the newest listening, then what was heard meanwhile. */
  private async recordPlace(bookId: string, gen: number): Promise<void> {
    const here = this.currentPlace();
    if (!here) return;
    const chosen = { ...here, deviceId: this.sync.deviceId };
    // Plan 3.1: not now, as this may run long after the last sound that was heard here.
    const heardMs = this.ownsPlace ? this.atSinceMs : this.heardNow();
    const opts = { listenedAt: new Date(heardMs).toISOString(), speed: here.speed, finished: here.finished };
    const record = await onceStored((stored) => {
      const uploaded = this.sync.resolve(bookId, chosen, opts, stored);
      // N2: what is heard until the upload ends is saved then, not up to 20 s later.
      void uploaded.then(() => (gen === this.openGen ? this.saveIfChanged() : undefined)).catch(() => {});
      return uploaded;
    });
    // With another book open the last place was saved on the way out, and the engine kept it.
    if (gen !== this.openGen) return;
    // Finished elsewhere stays finished, unless it was just changed here.
    if (this.finished === here.finished) this.finished = record.finished;
    await this.saveNow();
  }

  /**
   * R13: a finished mark set or removed elsewhere is taken over, unless it was
   * changed here and Drive does not have that change yet.
   */
  private takeFinished(record: ProgressRecord): void {
    if (record.finished === this.finished) this.finishedHere = false;
    else if (!this.finishedHere) this.finished = record.finished;
  }

  /**
   * Puts the player at a recorded position; false when a later `open()`
   * overtook it. If the load fails, speed and finished stay those of the place
   * the player is still at.
   */
  private async arrive(record: ProgressRecord, pausedAt: string, placed: boolean, gen: number): Promise<boolean> {
    const { finished, speed, pausedAtMs } = this;
    this.finished = record.finished;
    this.useSpeed(this.speedFor(record.speed));
    if (placed && placeDistance(record, this.place(), this.book) === 0) {
      this.reopenGate(); // already there
    } else {
      const t = Date.parse(pausedAt);
      this.pausedAtMs = Number.isNaN(t) ? null : t;
      this.headFor(record);
      try {
        if (!(await this.loadPosition(record, gen))) return false;
      } catch (err) {
        if (gen === this.openGen) {
          this.goTo = null;
          this.finished = finished;
          this.pausedAtMs = pausedAtMs;
          this.useSpeed(speed);
        }
        throw err;
      }
    }
    this.finishedHere = false;
    // This position is what sync holds: not a change to save.
    this.lastRecord = record;
    this.lastSavedKey = this.saveKey();
    return true;
  }

  private announce(bookId: string, to: ProgressRecord, home: ConflictEntry | null): void {
    if (!home || samePlace(home, to, this.book)) return;
    const missing = this.lost ? this.notice.current?.missing : undefined;
    const toMs = bookMsIn(to, this.book);
    this.notice.set({ bookId, toMs, deviceName: to.deviceName, previous: home, ...(missing ? { missing } : {}) });
  }

  /** Until it reopens nothing is saved and play is refused. */
  private closeGate(): void {
    this.positionKnown = false;
    this.stopSaveTicker();
    this.pushState();
  }

  /** Back to the place the player still has loaded. */
  private reopenGate(): void {
    if (this.timeline) {
      // A failed load may have primed these for elsewhere.
      const chapter = this.timeline.chapterAt(this.currentBookMs);
      this.chapterIndex = chapter.index;
      this.aimSleep(this.currentBookMs);
      this.publishMetadata();
    }
    this.positionKnown = true;
    this.loadFailed = false;
    this.pushState();
  }

  /** Plan 1.5 Task 2: closes the "Moved to" bar. */
  dismissMove(): void {
    this.notice.set(null);
  }

  /**
   * Plan 1.5 Task 2: returns to where this device was before the last move.
   * The user's own choice, so it counts as listening now and the other
   * devices follow it. It is stored at the tap, whatever look is still under
   * way: Bard can be gone the next moment. Like `choose`, it is applied once
   * Drive was read, or could not be: the upload may take for ever. If it fails, the player stays usable where it is
   * and the bar comes back.
   */
  async undoMove(): Promise<void> {
    const move = this.notice.current;
    if (this.hold) {
      await this.held();
      if (this.notice.current !== move) return;
    }
    if (!move?.previous || move.bookId !== this.bookId) return;
    const { bookId, previous } = move;
    const { openGen: gen, returns } = this;
    const at = new Date(this.now()).toISOString();
    this.chosenMove = move;
    this.notice.set(null); // a second click finds nothing to undo
    this.starting = null;
    const resume = this.playing;
    let placed = false;
    // The gate first: the pause below must not save the place being left.
    const leave = (): void => {
      placed ||= this.positionKnown;
      this.closeGate();
      if (this.playing) this.player.pause();
    };
    leave();
    this.answers++; // what a look under way finds was found before this
    this.undoing = placed;
    const storing = onceStored((stored) => this.sync.resolve(bookId, previous, { asked: { returns }, at }, stored));
    storing.catch(() => {});
    this.headFor(previous);
    const over = (): void => {
      if (gen !== this.openGen) return;
      this.chosenMove = this.goTo = null;
      this.pushState();
    };
    await this.inTurn(bookId, async () => {
      if (this.choosing?.bookId === bookId) await this.choosing.run;
      if (gen === this.openGen) {
        this.undoing = false;
        // An answer that ran first may have reopened it, and gone elsewhere.
        leave();
        this.headFor(previous);
      }
      try {
        const record = await storing;
        if (gen !== this.openGen) return; // recorded, but another open has the player
        this.setDecision(null);
        if (!(await this.arrive(record, resume ? '' : previous.listenedAt, false, gen))) return;
        over();
        if (!this.lost) this.notice.set(null);
      } catch (err) {
        over();
        if (gen !== this.openGen || this.pendingDecision || !placed) return;
        this.reopenGate();
        if (!this.notice.current) this.notice.set(move); // or it has moved again since
        if (err instanceof RemoteMovedError) {
          // Plan 3.1: listening came back that this bar knew nothing of. It decides.
          void this.recheck();
          return;
        }
      }
      // A browser may refuse to start again by itself; then it stays paused here.
      if (resume) await this.player.play().catch(() => {});
    });
  }

  /**
   * Plan 3.1: the answer was refused, as a place came back that its question
   * did not have. Looks again, and asks with that place in it, whatever the
   * setting: the user was choosing. The old question stays up until then.
   */
  private async askAgain(): Promise<void> {
    const { bookId, openGen: gen } = this;
    if (bookId === null) return;
    await this.inTurn(bookId, async () => {
      if (gen === this.openGen && this.pendingDecision) await this.settle(bookId, null, gen);
    });
  }

  /**
   * Raises the prompt: pauses, and refuses saves and play until `choose`.
   * `fresh`: Drive was asked after the question on screen came up.
   */
  private ask(result: PendingOpenResult, fresh = false): void {
    // Final review: answering an other-device prompt would leave Drive's
    // pending conflict unresolved; the conflict stays the question. Unless
    // Drive has none any more: then only the new question knows every place.
    if (!fresh && this.pendingDecision?.kind === 'conflict' && result.kind === 'other-device') return;
    this.positionKnown = false;
    if (this.playing) this.player.pause();
    this.stopSaveTicker();
    this.setDecision(result);
    this.pushState();
  }

  /**
   * Plan 1.2 Task 2: the one way a chosen position is applied — "Resume
   * there", "Stay here", a conflict entry (`chooseEntry`), or a foreground
   * re-check. Speed, finished state and pause start come first, then the
   * position; the decision ends and the gate opens (plan 1.1 #20).
   *
   * With a `token` from before a wait, nothing happens when what was chosen
   * from is no longer there: another question, another answer, or the user
   * moved on in the book.
   */
  async choose(choice: PositionChoice, token?: DecisionToken): Promise<void> {
    if (this.hold) {
      token ??= this.decisionToken() ?? undefined;
      await this.held();
    }
    if (!token || this.isCurrent(token)) await this.answer(choice);
  }

  /** A place of the conflict on screen. Applied as soon as it is stored, so no upload can end after later listening. */
  async chooseEntry(entry: ConflictEntry): Promise<void> {
    const question = this.pendingDecision;
    if (this.hold) {
      await this.held();
      if (this.pendingDecision !== question) return;
    }
    if (question?.kind !== 'conflict') return;
    await this.answer({ ...question.record, ...entry, updatedAt: entry.listenedAt }, question);
  }

  private isCurrent({ bookId, gen, question, answers, at }: DecisionToken): boolean {
    if (bookId !== this.bookId || gen !== this.openGen) return false;
    if (question !== this.pendingDecision || answers !== this.answers) return false;
    return question !== null || sameSpot(at, this.at);
  }

  private async answer(choice: PositionChoice, conflict?: ConflictQuestion): Promise<void> {
    if (!this.timeline) return;
    this.answers++;
    const gen = this.openGen;
    const at = new Date(this.now()).toISOString();
    if (this.ownsPlace && choice.partFileId) {
      const { bookPositionMs, partFileId, partOffsetMs = 0, record } = choice;
      const { deviceId = this.sync.deviceId, deviceName = '' } = record ?? {};
      const previous = { bookPositionMs, partFileId, partOffsetMs, deviceId, deviceName, listenedAt: record ? listenedAtOf(record) : at };
      this.chosenMove = { bookId: this.bookId!, toMs: this.currentBookMs, deviceName: this.lastRecord?.deviceName ?? '', previous };
    }
    const applying = this.applyAnswer(choice, at, conflict);
    const run = applying.then(
      () => {},
      () => {},
    );
    const choosing = (this.choosing = { bookId: this.bookId, run });
    let refused = false;
    try {
      refused = await applying;
    } finally {
      if (this.choosing === choosing) {
        this.choosing = null;
        if (gen === this.openGen) this.chosenMove = this.goTo = null;
      }
    }
    if (refused) await this.askAgain();
    if (this.playsOnceAnswered && gen === this.openGen && !this.pendingDecision) {
      this.playsOnceAnswered = false;
      void this.playOpened(this.bookId!);
    }
  }

  /**
   * `conflict`: the question the choice, made `at` that time, is still to be
   * stored for. True when it was refused, and the question is back.
   */
  private async applyAnswer(choice: PositionChoice, at: string, conflict?: ConflictQuestion): Promise<boolean> {
    const question = this.pendingDecision;
    let record = choice.record ?? null;
    this.setDecision(null);
    const gen = this.openGen;
    const { finished, speed, pausedAtMs } = this;
    // Placing it may take a look at Drive: until then nothing plays, and nothing is saved.
    const wasOpen = this.positionKnown;
    if (wasOpen) this.closeGate();
    if (choice.partFileId) this.headFor(choice);
    // A mark from before the question that is still to be sent comes back with the stored answer.
    if (choice.finished !== undefined && !this.markedAsAsked) this.finished = choice.finished;
    if (choice.speed !== undefined) this.useSpeed(this.speedFor(choice.speed));
    const t = choice.updatedAt ? Date.parse(choice.updatedAt) : NaN;
    this.pausedAtMs = Number.isNaN(t) ? null : t;
    /** The question stays up: the answer was not stored. */
    const reask = (): void => {
      this.goTo = null;
      this.useSpeed(speed);
      Object.assign(this, { finished, pausedAtMs });
      this.setDecision(question);
    };
    if (conflict) {
      const { bookPositionMs, partFileId = '', partOffsetMs = 0 } = choice;
      const place = { bookPositionMs, partFileId, partOffsetMs };
      try {
        record = await onceStored((stored) => this.sync.resolve(conflict.record.bookId, place, { asked: conflict, at }, stored));
      } catch (err) {
        if (gen === this.openGen) reask();
        if (err instanceof RemoteMovedError) return gen === this.openGen;
        throw err;
      }
      if (gen !== this.openGen) return false;
    }
    if (question?.kind === 'other-device') {
      // R12: before the gate opens, so the next save builds on Drive's version.
      // R15: "Stay here" is stored with it; the two places are never the same.
      const { local, remote } = question;
      // R10: so is going back to the older of the two, a choice made now as in `resolve`.
      const older = local && timeOf(listenedAtOf(local)) > timeOf(listenedAtOf(remote)) ? remote : undefined;
      const own = [local, older].find((r) => r && equalPlace(r, choice)) ?? undefined;
      const there = !own && equalPlace(remote, choice) ? remote : undefined;
      // Only with a hand-over, or for this device's own place: elsewhere the next save does this.
      // So too when the book was finished here, which the other device can't know.
      const now = this.ownsPlace || remote.deviceId === this.sync.deviceId || (!!local?.finished && !remote.finished);
      let stored: ProgressRecord | null = null;
      try {
        stored = await this.sync.answered(remote.bookId, own, question, { at, there: now ? there : undefined });
      } catch (err) {
        if (err instanceof RemoteMovedError && gen === this.openGen) {
          reask();
          return true;
        }
      }
      if (gen !== this.openGen) {
        // The book was opened again before the player got there, so no save comes: the answer would be lost.
        if (there && !now) await this.sync.answered(remote.bookId, undefined, question, { at, there }).catch(() => {});
        return false;
      }
      record = own ? stored : (stored ?? there ?? record);
      if (stored) this.finished = stored.finished;
    }
    try {
      if (await this.loadPosition(choice, gen)) {
        this.lastRecord = record;
        if (question) this.returns = question.returns ?? 0;
      }
    } catch (err) {
      if (wasOpen && gen === this.openGen) {
        this.useSpeed(speed);
        Object.assign(this, { finished, pausedAtMs });
        this.reopenGate();
      }
      throw err;
    }
    return false;
  }

  /** Final review: the token a later `choose` for the current open must carry. */
  decisionToken(): DecisionToken | null {
    const { bookId, openGen: gen, pendingDecision: question, answers, at } = this;
    return bookId === null ? null : { bookId, gen, question, answers, at };
  }

  /** The open book's id, or null. */
  get currentBookId(): string | null {
    return this.bookId;
  }

  /**
   * Loads a recorded place into the player. The gate opens only once it is in
   * position, so a save in the meantime can't write 0. Returns false when a
   * later `open()` overtook this load (C1).
   *
   * Plan 1.6.1: when the file isn't in the book, Drive is asked for the book's
   * files again; if it isn't there either, about the same time in the book it is.
   */
  private async loadPosition(place: Place, gen: number): Promise<boolean> {
    const { bookId } = this;
    if (!this.timeline || bookId === null) return false;
    let missing: PositionMove['missing'];
    let fresh: FreshParts | null = null;
    if (place.partFileId && findIn(place, this.book).gone) {
      fresh = (await this.lookAgain?.(bookId).catch(() => null)) ?? null;
      if (gen !== this.openGen) return false;
      if (findIn(place, fresh ? this.partsFor(bookId, fresh.entry) : this.book).gone) missing = fresh ? 'gone' : 'unknown';
    }
    if (this.mayCommand && (!(await this.mayCommand()) || gen !== this.openGen)) return false;
    const { sources, timeline, chapters, book } = this;
    if (fresh) this.useParts(bookId, fresh.entry);
    const found = findIn(place, this.book);
    const { partIndex } = found;
    // Plan 4.3: from a page the voice starts where it was read to, however long ago.
    if (this.book.translate && place.partFileId && !this.book.parts.some((p) => p.fileId === place.partFileId)) this.pausedAtMs = null;
    const offsetMs = missing ? this.beforeEnd(partIndex, found.offsetMs) : found.offsetMs;
    const bookMs = bookMsAt(partIndex, offsetMs, this.book.parts);
    const chapter = this.timeline.chapterAt(bookMs);
    this.aimSleep(bookMs);
    // Prime the chapter index so opening does not count as a chapter change.
    this.chapterIndex = chapter.index;
    this.publishMetadata();
    try {
      this.sent++;
      await this.player.load(this.sources, partIndex, offsetMs);
    } catch (err) {
      if (gen === this.openGen) {
        Object.assign(this, { sources, timeline, chapters, book, loadFailed: true });
        this.pushState();
      }
      throw err;
    }
    if (gen !== this.openGen) return false;
    fresh?.opened();
    this.loads++;
    this.isLoaded = true;
    this.rewoundFrom = null;
    this.lost = missing
      ? { partFileId: place.partFileId ?? '', partOffsetMs: place.partOffsetMs ?? 0, bookPositionMs: place.bookPositionMs }
      : null;
    this.goTo = null;
    this.noteSpot({ partIndex, offsetMs });
    this.positionKnown = true;
    this.loadFailed = false;
    if (missing) this.notice.set({ bookId, toMs: bookMs, deviceName: '', previous: null, missing });
    else if (this.notice.current?.missing) this.notice.set(null);
    this.pushState();
    return true;
  }

  private setDecision(d: PendingOpenResult | null): void {
    if (this.pendingDecision === d) return;
    if (!this.pendingDecision) this.markedAsAsked = false;
    this.pendingDecision = d;
    for (const run of [...this.decisionSubs]) run(d);
  }

  // ------------------------------------------------------------ transport

  /**
   * While the place is with the native part, a tap shows at once and counts when it is back. `looked`: Drive was asked.
   * `fromPage`: the page can begin inside the last sentence, which is wanted.
   */
  async togglePlay(looked = false, fromPage = false): Promise<void> {
    if (this.hold && this.bookId !== null) return this.want({ play: !this.shownPlaying });
    if (this.bookId === null) return;
    if (this.parked) return this.parked();
    if (!this.positionKnown) return;
    if (this.playing) return this.pausePlayer();
    if (this.starting) return; // a second tap while the first one looks
    if (this.isPastSound && !fromPage) return; // its last sentence would be the place then
    const run = this.startPlaying(!looked && this.looksBeforePlay());
    this.playStarted = run.catch(() => {});
    return run;
  }

  /** Pauses, also a Play that is still on its way, and stores the place. While the place is native, that comes with it. */
  async pausePlaying(): Promise<void> {
    this.starting = null;
    this.playsOnceAnswered = false;
    this.callsOff += 1;
    if (this.hold) this.want({ play: false });
    else if (this.bookId !== null) await this.pausePlayer();
    await this.savesDone();
  }

  private async pausePlayer(): Promise<void> {
    const paused: unknown = this.player.pause();
    if (this.mayCommand) await paused;
    if (this.hold) this.want({ play: false }); // no answer who has the player: it counts once there is one
  }

  /**
   * Plays the open book, as a tap on it asks for. A question about its place is answered first. At the very end of
   * the book it stays there: the last file would begin anew, and that would be its place. It is only shown, too, when
   * its file is missing: sound would replace that place. When Drive couldn't say where the book is, it is asked once
   * more; without an answer the book plays from the place here (owner, 2026-12-26). Never rejects.
   */
  async playOpened(bookId: string): Promise<void> {
    if (bookId !== this.bookId || this.incoming || this.starting || this.shownPlaying) return;
    if (this.pendingDecision) {
      this.playsOnceAnswered = true;
      return;
    }
    if (this.lost || this.isAtEnd() || this.isPastSound) return;
    const looks = this.sync.lookFailed(bookId) && !this.isOffline();
    if (looks) {
      const { openGen: gen, playStarted, callsOff } = this;
      await this.lookFirst();
      if (callsOff !== this.callsOff) return; // its folder was removed meanwhile
      if (playStarted !== this.playStarted || gen !== this.openGen || this.starting || this.shownPlaying) return;
      if (this.pendingDecision) this.playsOnceAnswered = true;
      if (!this.positionKnown || this.lost) return;
    }
    await this.togglePlay(looks).catch(() => {}); // a browser may want a tap of its own for sound: Play is there
  }

  /** Plan 4.3: the place is a page after the last spoken words. The player stands at those, and hasn't been moved since. */
  private get isPastSound(): boolean {
    return !!this.lastRecord && !!this.book.over?.(this.lastRecord) && this.atRecordedPlace();
  }

  /** A place beyond the length of its file means a length guessed too short: there is more to hear, unless it was heard out. */
  private isAtEnd(): boolean {
    const length = this.book.parts[this.at.partIndex]?.durationMs;
    if (!length) return false; // nobody knows
    const past = this.at.offsetMs - length;
    return (past <= PAST_LENGTH_MS || this.finished) && this.currentBookMs >= (this.timeline?.totalMs ?? Infinity) - AT_END_MS;
  }

  /**
   * Whether this book is heard, and no other one is being opened. After Bard was away, `playing` is what was true
   * before: until the book is taken hold of or opened, what the native part gave back counts.
   */
  isPlaying(bookId: string): boolean {
    const plays = this.hold ? (this.hold.wants.play ?? !!this.hold.loose) : this.playing;
    return bookId === this.bookId && !this.incoming && plays;
  }

  /** Another book, or the same one anew, is about to take the place of the open one. */
  get isSwitching(): boolean {
    return this.incoming !== null;
  }

  /** Play was pressed, and is still on its way to a sound. */
  get isStarting(): boolean {
    return this.starting !== null;
  }

  private get shownPlaying(): boolean {
    return this.hold?.wants.play ?? this.playing;
  }

  private async startPlaying(looks: boolean): Promise<void> {
    const { bookId, callsOff } = this;
    this.refusedAtMs = NEVER;
    this.playsOnceAnswered = false;
    if (looks) {
      const start = (this.starting = {});
      await this.lookFirst();
      if (this.starting !== start) return; // called off, or another book opened
      this.starting = null;
      if (!this.positionKnown || this.playing) return;
    }
    const from = this.currentBookMs;
    if (this.pausedAtMs !== null) {
      const pausedMs = this.now() - this.pausedAtMs;
      this.pausedAtMs = null;
      const rewind = rewindAmountMs(pausedMs);
      const scene = pausedMs >= TO_SCENE_FROM_MS && this.timeline ? sceneStart(this.scenes, from) : null;
      const place = scene === null ? null : this.place();
      if (rewind > 0) await this.moveTo(scene === null ? this.rewound(rewind) : this.timeline!.locate(scene), this.rewoundFrom ?? this.at);
      if (place && bookId === this.bookId && this.currentBookMs === scene) this.onSceneStart?.({ bookMs: from, place });
    }
    // Without one, no wait: the sound has to start inside the tap.
    const passes = this.passOpening(from);
    if (passes) await passes;
    if (callsOff !== this.callsOff) return;
    if (this.hold) return this.want({ play: true });
    if (this.incoming || bookId !== this.bookId) return; // another one was tapped
    try {
      await this.player.play();
      if (this.hold && callsOff === this.callsOff) this.want({ play: true });
    } catch (err) {
      if (callsOff !== this.callsOff) return; // the pause ended it
      if ((err as { name?: unknown } | null)?.name === 'NotAllowedError') this.refusedAtMs = this.now();
      throw err;
    }
  }

  private get played(): PlayedPart {
    return playedPart((this.bookId !== null && this.edgesOf?.(this.bookId)) || PLAYS_ALL, this.book);
  }

  /** Play at the start of the book begins after its opening, and a rewind from later on ends there. Who goes into it while it plays hears it. */
  private passOpening(cameFromMs: number): Promise<unknown> | null {
    const { fromMs } = this.played;
    if (fromMs === null || !this.timeline || this.currentBookMs >= fromMs) return null;
    if (this.currentBookMs >= AT_START_MS && cameFromMs < fromMs) return null;
    return this.moveTo(this.timeline.locate(fromMs), this.rewoundFrom ?? this.at, true);
  }

  /** The sound has just come to the credits. */
  private entersCredits(spot: Spot): boolean {
    const { toMs } = this.played;
    if (toMs === null || !this.playing || !this.positionKnown) return false;
    const nowMs = this.bookMsOfSpot(spot);
    return this.currentBookMs < toMs && nowMs >= toMs && nowMs - this.currentBookMs <= MOST_BETWEEN_MS;
  }

  /** On to the end of the book, which ends as if it was heard: its last file does, or an end-of-chapter timer. */
  private async passCredits(): Promise<void> {
    const partIndex = this.book.parts.length - 1;
    const { awake } = this; // nobody did this
    await this.moveTo({ partIndex, offsetMs: Math.max(0, this.book.parts[partIndex]!.durationMs - LAST_MOMENT_MS) }, null, true);
    if (this.awake) this.awake = awake;
  }

  /**
   * Final review: a look at Drive is still running (R24), or the last one for
   * this book failed (R21), so newer listening may be waiting there. Plan 1.6
   * Task 0: or the book was paused for a while and nobody looked since, as on
   * a locked iPad. Not when the browser knows it is offline.
   */
  private looksBeforePlay(): boolean {
    if (this.bookId === null || !this.getSettings().followLastPosition) return false;
    const recent = (ms: number): boolean => this.now() - ms <= FRESH_MS;
    if (recent(this.refusedAtMs)) return false;
    if (this.isOffline()) return false;
    if (this.answering.has(this.bookId) || this.sync.lookFailed(this.bookId)) return true;
    return !recent(this.idleSinceMs) && !recent(this.lookedAtMs);
  }

  private isOffline(): boolean {
    return typeof navigator !== 'undefined' && navigator.onLine === false;
  }

  /**
   * The look under way, or a new one, for at most `PLAY_LOOK_MS`. When it found newer listening and is
   * still recording that, `PLAY_FOLLOW_MS` more: the old place must not play.
   */
  private async lookFirst(): Promise<void> {
    const running = this.bookId === null ? undefined : this.answering.get(this.bookId);
    const look = running ?? this.recheck();
    await within(look, PLAY_LOOK_MS);
    if (!this.positionKnown) await within(look, PLAY_FOLLOW_MS);
  }

  async skip(deltaMs: number): Promise<void> {
    if (!this.timeline || !this.positionKnown) return;
    await this.moveTo(this.onSentence(this.spotAfter(deltaMs), deltaMs), null);
  }

  /** In a narrated ebook a skip lands on the start of a sentence, when one is near. */
  private onSentence({ partIndex, offsetMs }: Spot, deltaMs: number): Spot {
    const after = deltaMs < 0 ? null : partIndex === this.at.partIndex ? this.at.offsetMs : -1;
    const fileId = this.book.parts[partIndex]?.fileId ?? '';
    return { partIndex, offsetMs: this.book.skipTo?.(fileId, offsetMs, after) ?? offsetMs };
  }

  private rewound(ms: number): Spot {
    const { partIndex, offsetMs } = this.spotAfter(-ms);
    const start = this.book.sentenceStart?.(this.book.parts[partIndex]?.fileId ?? '', offsetMs);
    return { partIndex, offsetMs: toSentence(ms, offsetMs, start) };
  }

  /**
   * The spot this much later (or earlier). While a length is a guess, or turns
   * out too short, nobody knows where the next file or the end of the one
   * before is, so it stays in this file; past its real end the player decides.
   */
  private spotAfter(deltaMs: number): Spot {
    const { partIndex } = this.at;
    // The audio stands earlier when its file turned out shorter than the place.
    const real = this.player.where?.();
    const offsetMs = real?.partIndex === partIndex ? Math.min(this.at.offsetMs, real.offsetMs) : this.at.offsetMs;
    const target = offsetMs + deltaMs;
    const length = this.book.parts[partIndex]?.durationMs ?? 0;
    const known = this.book.read && offsetMs <= length;
    if (!known || (target >= 0 && target < length)) return { partIndex, offsetMs: Math.max(0, target) };
    return this.timeline?.locate(this.currentBookMs + deltaMs) ?? this.at;
  }

  /** Seeks within the loaded book (scrubbers). A no-op while a decision is pending. */
  async seekBook(ms: number): Promise<void> {
    if (this.timeline) await this.moveTo(this.timeline.locate(ms), null);
  }

  /**
   * Plan 1.6.1: seeks to a bookmark. When its file isn't in the open book, to
   * about the same time, and says so. The folder isn't looked at again, so the
   * file can't be called gone: opening the book again finds one that is new.
   * True once it is there.
   */
  async seekPlace(place: Place): Promise<boolean> {
    const { bookId } = this;
    if (bookId === null || !this.positionKnown) return false;
    const { gone, partIndex, offsetMs } = findIn(place, this.book);
    if (!gone) return this.moveTo({ partIndex, offsetMs }, null);
    const spot = { partIndex, offsetMs: this.beforeEnd(partIndex, offsetMs) };
    const arrived = await this.moveTo(spot, null);
    // A bookmark from an older Bard has only a time: no file is missing.
    if (!arrived || !place.partFileId || this.bookId !== bookId) return arrived;
    this.notice.set({ bookId, toMs: this.bookMsOfSpot(spot), deviceName: '', previous: null, missing: 'unknown' });
    return true;
  }

  /** A linked device wants it there. While an ebook's page has the place, that goes along. */
  async seekFromOutside(partIndex: number, offsetMs: number): Promise<void> {
    if (this.parked) this.parkedSeek?.(partIndex, offsetMs);
    else if (this.timeline && this.positionKnown) await this.moveTo({ partIndex, offsetMs }, null);
  }

  /** An offset, but never at the very end, where the book would count as finished without being heard. */
  private beforeEnd(partIndex: number, offsetMs: number): number {
    const length = this.book.parts[partIndex]?.durationMs ?? 0;
    return Math.min(offsetMs, length - Math.min(BEFORE_END_MS, length / 2));
  }

  /** Plan 1.6.1: the file and offset of a time in the open book, for a bookmark. */
  placeAt(bookMs: number): FilePlace {
    const spot = bookMs === this.currentBookMs ? this.at : (this.timeline?.locate(bookMs) ?? this.at);
    return this.placeOf(spot);
  }

  /** `rewoundFrom`: for an auto-rewind, the spot it leaves; null for a move the user made. True once it is there. */
  private async moveTo(target: Spot, rewoundFrom: Spot | null, quietly = false): Promise<boolean> {
    const { loads, timeline } = this;
    if (!timeline || !this.positionKnown) return false;
    // Re-target an end-of-chapter sleep timer at the chapter being seeked to,
    // so seeking never trips the fire check below.
    this.aimSleep(this.bookMsOfSpot(target));
    try {
      this.sent++;
      await this.player.seek(target.partIndex, target.offsetMs);
    } catch {
      // Plan 3.1: it stays where it is. If it gets there after all, the player says so.
      this.aimSleep(this.currentBookMs);
      this.pushState();
      return false;
    }
    // Another book, or later listening, was loaded meanwhile, or is about to be.
    if (loads !== this.loads || timeline !== this.timeline || this.hold) return false;
    this.rewoundFrom = rewoundFrom; // before `noteSpot`: a new chapter saves
    if (!rewoundFrom) this.lost = null;
    this.noteSpot(target, undefined, quietly);
    this.touched();
    return true;
  }

  async nextChapter(): Promise<void> {
    if (!this.timeline || !this.positionKnown) return;
    const { index, endMs } = this.timeline.chapterAt(this.currentBookMs);
    const target = index + 1 < this.chapters.length ? endMs : this.timeline.totalMs;
    await this.seekBook(target);
  }

  async previousChapter(): Promise<void> {
    if (!this.timeline || !this.positionKnown) return;
    const { index, startMs } = this.timeline.chapterAt(this.currentBookMs);
    if (index === 0) {
      await this.seekBook(0);
      return;
    }
    const prevStart = this.chapters[index - 1].startMs;
    await this.seekBook(previousChapterTarget(this.currentBookMs, startMs, prevStart));
  }

  // --------------------------------------------------------------- speed

  /** Clamps to 0.5–3.0 and rounds to 0.1; the value rides along in saved records. */
  setSpeed(rate: number): void {
    const set = this.useSpeed(rate);
    const { speed } = this;
    if (this.hold) this.want({ speed });
    // No answer who has the player: it counts once there is one.
    else if (this.mayCommand) void Promise.resolve(set).then(() => this.hold && this.want({ speed }));
  }

  /**
   * Plan 6.1: plays faster while a finger is held; null when it lifts. The book's speed stays what it is, and is all
   * that is shown and saved. False when nothing plays that could be faster.
   */
  hurry(rate: number | null): boolean {
    if (rate === null ? !this.hurried : this.hold || !this.playing) return false;
    this.hurried = rate !== null;
    this.player.setRate(rate ?? this.speed);
    return true;
  }

  /** In step with another device, which keeps the place of both (`app/together.ts`). */
  beGuest(on: boolean): void {
    this.isGuest = on;
  }

  /** What the open book plays at, when its place says `recorded`. */
  private speedFor(recorded: number): number {
    return (this.bookId === null ? null : this.speedOf?.(this.bookId)) ?? recorded;
  }

  /** The native part may have gone on at the speed of another device's place. */
  private speedAgain({ wants }: Hold): void {
    const speed = this.speedFor(this.speed);
    if (!this.hold && wants.speed === undefined && speed !== this.speed) this.useSpeed(speed);
  }

  /** The speed of a place, or the user's. Resolves once the player was told, or could not be. */
  private useSpeed(rate: number): unknown {
    const clamped = Math.min(Math.max(rate, 0.5), 3.0);
    this.speed = Math.round(clamped * 10) / 10;
    if (this.hold) return;
    this.hurried = false;
    const set: unknown = this.player.setRate(this.speed);
    this.pushState();
    return set;
  }

  // ---------------------------------------------------------- sleep timer

  setSleepTimer(t: SleepTimer): void {
    if (this.hold) return this.want({ sleep: { timer: t } });
    this.restoreVolume(); // A12: switching timers cancels any in-progress fade
    this.stopSleepTicker();
    this.sleep = t;
    this.sleepEndsAtMs = null;
    this.sleepEndMs = null;
    this.endsWithSentence = false;
    this.sceneEndMs = null;
    this.awake = null;
    this.touched();
    if (t?.kind === 'minutes') {
      this.sleepEndsAtMs = this.now() + t.minutes * 60_000;
      this.sleepTicker = setInterval(this.sleepTick, 1_000);
    } else {
      this.aimSleep(this.currentBookMs);
    }
    if (!t) this.onSleepOff?.();
    this.pushState();
  }

  /** Where in the book a timer of chapters ends when it plays from `bookMs`. */
  private aimSleep(bookMs: number): void {
    if (this.sleep?.kind !== 'endOfChapter' || !this.timeline) return;
    const { index, endMs } = this.timeline.chapterAt(bookMs);
    const last = this.sleep.chapter ?? index;
    this.sleepEndMs = last > index ? (this.chapters[last + 1]?.startMs ?? this.timeline.totalMs) : endMs;
  }

  /** In its last minute a timer of minutes becomes one that ends with the scene, if that is over soon. Then the book says what is left, not the clock. */
  private endWithScene(leftMs: number): void {
    if (!this.playing || this.sleepEndsAtMs === null) return;
    if (this.sceneEndMs === null && leftMs <= SCENE_LOOK_MS && !this.endsWithSentence && this.waitsForScene())
      this.sceneEndMs = sceneEnd(this.scenes, this.currentBookMs, Math.max(0, leftMs) * this.speed);
    if (this.sceneEndMs === null) return;
    const ahead = this.sceneEndMs - this.currentBookMs;
    // The listener went past it, or far back.
    if (ahead < -MOST_BETWEEN_MS || ahead > MOST_TO_SCENE_MS + SCENE_LOOK_MS * this.speed) this.sceneEndMs = null;
    else this.sleepEndsAtMs = this.now() + Math.max(0, ahead) / this.speed;
  }

  /** In a narrated ebook a timer of minutes ends a little later, with the sentence that is spoken then. */
  private endWithSentence(leftMs: number): void {
    if (this.endsWithSentence || this.sceneEndMs !== null || !this.playing || this.sleepEndsAtMs === null) return;
    this.endsWithSentence = true;
    const { sentenceStart, nextSentence, parts } = this.book;
    const file = parts[this.at.partIndex]?.fileId;
    if (!sentenceStart || !nextSentence || !file) return;
    const offsetMs = this.at.offsetMs + leftMs * this.speed;
    this.sleepEndsAtMs += untilSentenceEnd(offsetMs, sentenceStart(file, offsetMs), nextSentence(file, offsetMs)) / this.speed;
  }

  /**
   * Adds minutes to a running timer; a no-op when none is. The end of the chapter becomes a timer of what is left of
   * it and that: who wants more wants to hear more than the chapter.
   */
  extendSleep(minutes: number): void {
    if (this.hold) return;
    if (this.sleep?.kind === 'endOfChapter' && this.sleepEndMs !== null) {
      // With a guessed length nobody knows how much is left.
      const left = this.book.read ? Math.max(0, this.sleepEndMs - this.currentBookMs) / this.speed : 0;
      const { awake } = this;
      this.setSleepTimer({ kind: 'minutes', minutes: minutes + left / 60_000 });
      if (awake && this.awake) this.awake.set = awake.set;
      return;
    }
    if (this.sleep?.kind !== 'minutes' || this.sleepEndsAtMs === null) return;
    this.restoreVolume();
    this.sleepEndsAtMs += minutes * 60_000;
    this.endsWithSentence = false;
    this.sceneEndMs = null;
    this.touched();
    this.pushState();
  }

  /** Plan 6.2: somebody is there and awake. For the time after the sleep timer has run out. */
  touched(): void {
    if (!this.sleep || this.hold || this.bookId === null || !this.positionKnown || !this.timeline) return;
    const here = this.place();
    this.awake = { set: this.awake?.set ?? here, touched: here };
  }

  /** The timer has run out. Called before the pause. */
  private slept(): void {
    this.sleptAtMs = this.now();
    if (this.awake && this.playing && this.bookId !== null) this.onSlept?.({ bookId: this.bookId, ...this.awake, stopped: this.place() });
    this.awake = null;
  }

  private readonly sleepTick = (): void => {
    const due = this.sleepEndsAtMs !== null && this.sleepEndsAtMs - this.now() <= SCENE_LOOK_MS;
    if (!this.mayCommand || !due) return this.sleepStep();
    // Late, it could stop what plays natively, with a timer that was set anew there.
    void this.mayCommand().then((may) => {
      if (may && !this.hold) this.sleepStep();
    });
  };

  private readonly sleepStep = (): void => {
    if (this.sleep?.kind !== 'minutes' || this.sleepEndsAtMs === null) return;
    this.endWithScene(this.sleepEndsAtMs - this.now());
    if (this.sleepEndsAtMs - this.now() <= SLEEP_FADE_MS) this.endWithSentence(this.sleepEndsAtMs - this.now());
    const remaining = this.sleepEndsAtMs - this.now();
    if (remaining <= 0) {
      this.stopSleepTicker();
      this.sleep = null;
      this.sleepEndsAtMs = null;
      this.sceneEndMs = null;
      this.slept();
      this.player.pause();
      this.restoreVolume(); // A12: back to the user level after the pause
    } else {
      this.fadeVolume(remaining);
    }
    this.pushState();
  };

  private stopSleepTicker(): void {
    if (this.sleepTicker !== null) {
      clearInterval(this.sleepTicker);
      this.sleepTicker = null;
    }
  }

  // -------------------------------------------------------------- finish

  async markFinished(finished: boolean): Promise<void> {
    if (this.bookId === null) return;
    const { bookId } = this;
    const firstPart = this.sources[0]?.fileId;
    if (this.hold) {
      await this.held();
      if (this.bookId !== bookId) return this.sync.setFinished(bookId, finished, firstPart);
    }
    if (this.parked) {
      this.finished = finished;
      await this.sync.setFinished(bookId, finished, '');
      if (finished) this.onFinished?.(bookId);
      return;
    }
    const { openGen: gen } = this;
    while (!this.positionKnown && this.answering.has(bookId)) {
      // Plan 1.5 Task 2: nothing can be saved yet, and the answer brings its own flag.
      await this.answering.get(bookId);
      if (gen !== this.openGen) return this.sync.setFinished(bookId, finished, firstPart);
    }
    this.finished = finished;
    this.finishedHere = true;
    this.markedAsAsked = !!this.pendingDecision;
    // While a question is up no place is saved, but the mark must not wait for its answer.
    if (this.isGuest || (!this.positionKnown && this.pendingDecision)) await this.sync.setFinished(bookId, finished, firstPart);
    else await this.saveNow();
    if (finished && this.onFinished) this.onFinished(bookId);
  }

  // --------------------------------------------------------------- saving

  /** Writes the current position to sync immediately (also used on a timer). */
  async saveNow(): Promise<void> {
    // Finding #6: never save a position the user didn't reach.
    if (!this.positionKnown || this.parked || this.isGuest) return;
    const save = this.currentPlace();
    if (!save) return;
    // Before the save: sync may learn of later listening elsewhere until it fails.
    if (save.listenedAt === undefined) {
      this.firstTry = { ...filePlaceOf(save), listenedAt: this.sync.later(save.bookId, this.now()) };
    }
    const gen = this.openGen;
    const key = (this.lastSavedKey = this.saveKey());
    const run = this.ownsPlace ? this.saveIfMine(save) : this.sync.save(save);
    this.saving = run.then(
      (record) => {
        this.noteStored(true);
        // Another place in it: newer listening stayed; the player is not there.
        const here = !!record && equalPlace(record, save);
        if (gen === this.openGen && here) this.lastRecord = record;
      },
      () => {
        // Not saved after all. By the key: a tap on another book changes `openGen` before this place is stored.
        if (this.lastSavedKey === key) this.lastSavedKey = null;
        this.noteStored(false);
      },
    );
    await run;
  }

  private noteStored(isStored: boolean): void {
    if (isStored === this.isStored) return;
    this.isStored = isStored;
    this.onStored?.(isStored);
  }

  /** The same where nothing of a new book may have been heard yet: its start is no place then. */
  private async saveReached(): Promise<void> {
    if (this.lastRecord || !this.atRecordedPlace()) await this.saveNow();
  }

  /** Until no save is on its way. They go to this device's storage only, never to Drive. */
  private async savesEnded(): Promise<void> {
    let last: Promise<void>;
    do await (last = this.saving);
    while (last !== this.saving);
  }

  private async saveIfMine(save: SavedPosition): Promise<ProgressRecord | null> {
    if (await this.mine()) return this.sync.save(save);
    return null;
  }

  private currentPlace(): SavedPosition | null {
    if (this.bookId === null || !this.timeline) return null;
    const place = this.place();
    if (!place.partFileId && !isReset(this.lastRecord ?? undefined)) return null;
    // C1: the time belongs to this player's place, whatever heads the local record by now.
    const recordedAt = this.lastRecord ? listenedAtOf(this.lastRecord) : NEVER_LISTENED;
    // Plan 3.1: the save may be late by minutes, and must not pass for newer than what was heard natively since.
    const tried = this.firstTry && equalPlace(this.firstTry, place) ? this.firstTry.listenedAt : undefined;
    const heardAt = this.ownsPlace ? new Date(this.atSinceMs).toISOString() : tried;
    const listenedAt = this.atRecordedPlace() ? recordedAt : heardAt;
    return {
      bookId: this.bookId,
      ...place,
      speed: this.speed,
      finished: this.finished,
      ...(listenedAt !== undefined ? { listenedAt } : {}),
    };
  }

  /** The place to save and compare: the player's, but an auto-rewind counts only once it plays. */
  private place(): FilePlace {
    // So does the start of a book that was reset, which names no file: saved with one it would pass for begun.
    if (this.lastRecord && isReset(this.lastRecord) && this.atRecordedPlace()) return filePlaceOf(this.lastRecord);
    // Plan 4.3: a page stays the place until something else is heard: the player only stands at the sentence nearest to it.
    if (this.book.translate && this.lastRecord?.partFileId && this.atRecordedPlace()) return filePlaceOf(this.lastRecord);
    return this.lost ?? this.placeOf(this.rewoundFrom ?? this.at);
  }

  private placeOf({ partIndex, offsetMs }: Spot): FilePlace {
    const place = {
      partFileId: this.sources[partIndex]?.fileId ?? '',
      partOffsetMs: offsetMs,
      bookPositionMs: this.bookMsOfSpot({ partIndex, offsetMs }),
    };
    return this.book.stored?.(place) ?? place;
  }

  private bookMsOfSpot({ partIndex, offsetMs }: Spot): number {
    return bookMsAt(partIndex, offsetMs, this.book.parts);
  }

  /** Whether the player is still where sync last knew it; a book without a record starts at 0. */
  private atRecordedPlace(): boolean {
    if (this.lost) return !!this.lastRecord && equalPlace(this.lost, this.lastRecord);
    const { gone, ...recorded } = findIn(this.lastRecord ?? START, this.book);
    return !gone && sameSpot(recorded, this.rewoundFrom ?? this.at);
  }

  /** Plan 4.3: a place as a time in the open book, as the player counts. */
  msOf(place: Place): number {
    return bookMsIn(place, this.book);
  }

  /** Whether the open book is at this place already, give or take a second (m2). */
  isAt(place: Place): boolean {
    if (!this.positionKnown) return false;
    const apart = placeDistance(place, this.place(), this.book);
    return apart !== null && apart <= NO_MOVE_MS;
  }

  /** Everything a save records, to tell whether anything changed since. */
  private saveKey(): string {
    const { partFileId, partOffsetMs } = this.place();
    return `${this.bookId}|${partFileId}@${partOffsetMs}|${this.speed}|${this.finished}`;
  }

  /** Saves what changed, if the gate is open, and waits for the saves on their way. */
  async savesDone(): Promise<void> {
    await this.saveIfChanged();
    await this.saving;
  }

  /**
   * Plan 1.1 Task 4: lifecycle saves (page hide) fire often; skip them when
   * nothing changed since the last save, so an idle tab doesn't rewrite its
   * record (and race other devices) every time it is hidden.
   */
  async saveIfChanged(): Promise<void> {
    if (this.bookId === null || !this.timeline || !this.positionKnown) return;
    if (this.saveKey() === this.lastSavedKey) return;
    await this.saveNow();
  }

  private startSaveTicker(): void {
    if (this.saveTimer !== null || !this.positionKnown) return;
    this.saveTimer = setInterval(() => {
      void this.saveNow().catch(() => {});
    }, SAVE_INTERVAL_MS);
  }

  private stopSaveTicker(): void {
    if (this.saveTimer !== null) {
      clearInterval(this.saveTimer);
      this.saveTimer = null;
    }
  }

  // ------------------------------------------------------------- internals

  private onPosition(spot: Spot, atMs: number): void {
    if (!this.timeline) return;
    if (!this.rewoundFrom && !sameSpot(spot, this.at)) this.lost = null;
    const ends = this.entersCredits(spot);
    if (ends && this.sleep?.kind === 'endOfChapter') {
      // The book must end by itself, or it would not count as finished.
      this.sleep = null;
      this.sleepEndMs = null;
      this.slept();
      this.restoreVolume();
    }
    this.noteSpot(spot, atMs);
    if (ends) return void this.passCredits();
    // Not while the sound still stops for the last timer.
    if (this.sleep || !this.playing || !this.positionKnown || this.now() - this.sleptAtMs < STOPPING_MS) return;
    const minutes = this.bedtime?.();
    if (minutes) this.setSleepTimer({ kind: 'minutes', minutes });
  }

  /**
   * Registers where the player is: fires an end-of-chapter sleep
   * timer if its chapter just ended, saves on chapter change, and pushes
   * state. Called from position events and after seeks.
   */
  private noteSpot(spot: Spot, atMs?: number, quietly = false): void {
    if (this.ownsPlace && !sameSpot(spot, this.at)) this.atSinceMs = this.heardNow(atMs);
    this.at = spot;
    if (this.firstTry && !equalPlace(this.firstTry, this.place())) this.firstTry = null;
    const bookMs = (this.currentBookMs = this.bookMsOfSpot(spot));
    if (
      this.sleep?.kind === 'endOfChapter' &&
      this.sleepEndMs !== null &&
      bookMs >= this.sleepEndMs
    ) {
      // Natural playback crossed the end of the tracked chapter.
      this.sleep = null;
      this.sleepEndMs = null;
      this.slept();
      this.player.pause();
      this.restoreVolume(); // A12: back to the user level after the pause
    } else if (this.sleep?.kind === 'endOfChapter' && this.sleepEndMs !== null) {
      // A12: fade as the tracked chapter end approaches.
      // Plan 1.6.1: a file that plays on past its guessed length keeps its
      // sound; the timer ends with the file.
      const over = spot.offsetMs - (this.book.parts[spot.partIndex]?.durationMs ?? 0);
      this.fadeVolume(over > PAST_LENGTH_MS ? Infinity : this.sleepEndMs - bookMs);
    }
    if (this.timeline) {
      const { index } = this.timeline.chapterAt(bookMs);
      if (index !== this.chapterIndex) {
        this.chapterIndex = index;
        if (!quietly) void this.saveNow().catch(() => {}); // Global Constraints: save on chapter change
        this.publishMetadata();
      }
    }
    this.pushState();
  }

  /** Lock-screen metadata: chapter title, author, book title, artwork. */
  private publishMetadata(): void {
    if (this.bookId === null) return;
    this.player.setMetadata({
      title: this.chapters[this.chapterIndex]?.title || this.bookTitle,
      artist: this.author,
      album: this.bookTitle,
      ...(this.artworkUrl ? { artworkUrl: this.artworkUrl } : {}),
      ...(this.ownsPlace ? { bookId: this.bookId } : {}),
    });
  }

  private async loadArtwork(bookId: string): Promise<void> {
    if (!this.artworkFor) return;
    const asked = (this.artworkAsked = {});
    const url = await this.artworkFor(bookId).catch(() => null); // artwork is best-effort
    if (this.artworkAsked !== asked || this.bookId !== bookId) return;
    if ((url ?? undefined) === this.artworkUrl) return;
    this.artworkUrl = url ?? undefined;
    this.publishMetadata();
  }

  private onPlayerState(s: PlayerState): void {
    const prev = this.lastPlayerState;
    const wasPlaying = this.playing;
    this.lastPlayerState = s;
    switch (s) {
      case 'playing':
        if (!this.positionKnown && this.bookId !== null && this.answering.has(this.bookId)) {
          // Plan 1.5 Task 2: started from outside (headphones) while an answer
          // is on its way; play is refused until the position is known.
          this.player.pause();
          break;
        }
        if (this.parked) {
          // Started by something that doesn't ask: from the page it is to be.
          this.player.pause();
          this.parked();
          break;
        }
        this.playing = true;
        // It plays: from here on a rewound place counts. `lost` waits for sound: the audio may still fail.
        this.rewoundFrom = null;
        this.pausedAtMs = null; // the pause (and its rewind budget) is spent
        if (!wasPlaying) this.touched();
        this.startSaveTicker();
        if (!this.isStored) void this.saveNow().catch(() => {});
        break;
      case 'paused':
        this.playing = false;
        this.stopSaveTicker();
        this.restoreVolume(); // A12: a manual pause cancels any sleep fade
        if (prev === 'playing' || (prev === 'loading' && wasPlaying)) {
          // A real pause, also while the next file loads (not the
          // loading→paused transition right after a load, which must keep
          // A13's record-based pause start).
          this.pausedAtMs = this.now();
          (prev === 'playing' ? this.saveNow() : this.saveReached()).catch(() => {}); // tried again by the next save
          // Global Constraints: save on pause
        }
        break;
      case 'ended':
        this.playing = false;
        this.stopSaveTicker();
        if (this.book.whole === false) void this.saveNow().catch(() => {}); // the rest is there to be read
        else void this.markFinished(true);
        break;
      case 'error':
        this.playing = false;
        this.stopSaveTicker();
        // Plan 1.2 Task 6 (m17): keep what was heard. The player emits no
        // position on error, so this is the last good tick.
        void this.saveNow().catch(() => {});
        break;
      case 'loading':
      case 'idle':
        // Between parts or initial load: keep the playing flag and the
        // save ticker so part switches don't reset the 20 s cadence.
        break;
    }
    if (wasPlaying && !this.playing) this.idleSinceMs = this.now();
    this.notice.setPlaying(this.playing);
    if (this.unanswered && !this.playing) {
      // R4: the question an answer failed on during playback.
      this.unanswered = false;
      void this.recheck();
    }
    this.pushState();
  }

  private snapshot(): ControllerState {
    const stuck = this.loadFailed && !this.positionKnown && !this.hold && !this.pendingDecision;
    return {
      bookId: this.bookId,
      bookMs: this.currentBookMs,
      totalMs: this.timeline?.totalMs ?? 0,
      chapterIndex: this.chapterIndex,
      playing: this.shownPlaying,
      speed: this.speed,
      sleepRemainingMs: this.sleepRemainingMs(),
      sleep: this.sleep,
      ...(this.sceneEndMs !== null ? { sleepsAtScene: true as const } : {}),
      awaitingDecision: this.bookId !== null && !(this.hold?.known ?? this.positionKnown),
      ...(stuck ? { stuck } : {}),
      ...(this.positionKnown && !this.shownPlaying && !this.parked && this.isPastSound ? { over: true as const } : {}),
    };
  }

  private sleepRemainingMs(): number | null {
    if (this.sleep?.kind !== 'minutes' || this.sleepEndsAtMs === null) return null;
    return Math.max(0, this.sleepEndsAtMs - this.now());
  }

  private pushState(): void {
    const snap = this.snapshot();
    for (const run of [...this.subs]) run(snap);
  }
}
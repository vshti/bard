/** The native part of the Android app, as the screens see it. The only import of Capacitor. */
import { CapacitorHttp, registerPlugin, SystemBars, SystemBarsStyle } from '@capacitor/core';
import type { Uneven } from '../../core/media/uneven';
import type { Heard } from '../../core/stats/listening';
import type { FilePlace } from '../../core/sync/place';
import type { ProgressRecord } from '../../core/sync/records';
import type { Along, Ears, Inside, PhoneAsk, PhoneSpeech, PlayerState, PlayerTrouble, Silence, ToHear, Voice, Watch } from '../types';
import type { MarkThere } from '../../app/marksElsewhere';

/** A place to go to. `n` counts the choices made on this phone: it only goes up, and is in local storage. */
export interface ChosenPlace extends FilePlace {
  n: number;
}

/** What of a hand-off changes without the book being open on the page. */
export type Progress = Pick<Handoff, 'record' | 'base' | 'unsent' | 'question' | 'latestAt' | 'forgottenAt'>;

/** What the listener chose for this phone alone. */
export interface PhoneSettings {
  resumeAfterCall: boolean;
  pauseOnUnplug: boolean;
  /** A shake adds to the sleep timer. */
  shake: boolean;
  /** A sleep timer starts by itself between these minutes after midnight, of the phone's time, once `notBeforeMs` is over. */
  bedtime: { from: number; to: number; minutes: number; notBeforeMs: number } | null;
}

/** What the native part needs to go on alone with a book. `Handoff.kt` has the same names. */
export interface Handoff {
  v: 1;
  device: { id: string; name: string };
  book: {
    id: string;
    title: string;
    author: string;
    /** False when any length is a guess. */
    read: boolean;
    /** False when much of an ebook comes after its narration: hearing that to the end does not finish the book. */
    whole: boolean;
    /** Of an ebook: the `key` of its narration, which came by `putNarration`. Its `parts` are the sounds. */
    narration: string | null;
    parts: { fileId: string; durationMs: number; inside?: Inside; uneven?: Uneven }[];
    chapters: { title: string; startMs: number; endMs: number }[];
    /** Where its scenes begin, in the book's time. Empty when that isn't known. */
    scenes?: number[];
    /** Without the opening and the credits, in the book's time (`PlayedPart`). Null: from its start, and to its end. */
    fromMs?: number | null;
    toMs?: number | null;
  };
  /** The engine's local copy. */
  record: ProgressRecord | null;
  /** The Drive version the next write builds on. */
  base: string | null;
  /** `record` holds something Drive lacks. */
  unsent: boolean;
  /** A question about the place is unanswered: nothing is sent. */
  question: boolean;
  /**
   * A place that is stored, or just chosen by the user, and that the player was
   * not moved to yet; null at any other time, also when `record` is behind the
   * player. Until it is followed, `live` still says where the player really is.
   *
   * The native part follows it once (ruling R16). It keeps one number on disk
   * for all books, `done`: the highest `n` it followed or that became void.
   * That stays past `returned`, a new hand-off and a restart; without a stored
   * number it is 0. No clock is asked.
   *
   * - `n > done`: before it plays, or at once if sound plays when it takes the
   *   place over, it loads that place and sets `done = n`, on disk before the
   *   sound. It saves nothing for the place it leaves. This comes before its
   *   own look in Drive on Play.
   * - `n <= done`: it does as if `goTo` were null. So a hand-off that comes
   *   twice, or late, takes nobody back.
   * - Void, so `done = n` without going there: the player is loaded or sought
   *   by anyone else after this hand-off (the screens, a headset), or a
   *   hand-off with another `n` or none takes its place. One that was ignored
   *   (see `putHandoff`) takes no place, so it voids nothing.
   *
   * With no `goTo` to follow, and nothing loaded, Play loads `book` at `kept`,
   * else at the `goTo` it followed, if nothing was heard, loaded or sought
   * since, else at `known`, else at `record`, else at the start.
   * That is the last place heard, by the rule at `BardNative`, or chosen: a
   * place that was only followed is no listening, so it is not in `kept`. The
   * same when it is paused in files that are not those of `book` (Bard was
   * opening it), but not between `takeBack` and leaving the screen: then the
   * user may be opening another book, and Play plays what is loaded.
   */
  goTo: ChosenPlace | null;
  /**
   * The latest time of listening known for this book, whoever's; null when
   * there is none. Every `listenedAt` this phone writes is later than every
   * time it knows for the book, on either side (ruling R17), as its clock can
   * be set back. So the native part writes the latest of: now, this + 1 ms, the
   * `listenedAt` of every record it read in Drive since + 1 ms, and its own
   * last one + 1 ms. It keeps that latest time on disk, per book, until a new
   * hand-off of the book brings one that is as late or later. The screens do
   * the same, and count what `takeBack` gave them.
   */
  latestAt: string | null;
  /**
   * The listener deleted the progress of this book then, in ms, and the
   * screens have stored none since; null when there is a `record`, or when
   * they never did. The next one is always another number, and never earlier
   * than the `listenedAt` of the record that was deleted. What the player
   * heard before the native part got this one is deleted too: it must not be
   * stored when the native part takes over. The order tells, not the time.
   * Without it, a place that the screens have no `record` for is listening
   * they failed to store, and is kept.
   */
  forgottenAt: number | null;
  speed: number;
  sleep: { kind: 'minutes'; endsAtMs: number } | { kind: 'endOfChapter'; chapter?: number } | null;
  /** Plan 6.2: with a sleep timer, where it was set and where somebody last did anything. */
  awake?: NativeAwake | null;
  settings: {
    skipBackMs: number;
    skipForwardMs: number;
    skipSilence: boolean;
    volumeBoost: boolean;
    calmLoud: boolean;
    /** A sleep timer of minutes ends with the scene. */
    waitForScene?: boolean;
    followLastPosition: boolean;
  } & Omit<PhoneSettings, 'shake' | 'bedtime'>; // these count only until `setPhone` was heard once
}

/** A place listened to natively. */
export interface KeptPlace extends FilePlace {
  speed: number;
  finished: boolean;
  listenedAt: string;
  /** The Drive version it was listened on top of. */
  base: string | null;
}

/**
 * What the native part gives back. It repeats all of it until `returned`
 * accepts. `known` and `kept` hold every place it saved, also that of a player
 * which is paused now.
 */
export interface NativeReturn {
  /** The book of the last hand-off. */
  bookId: string;
  /**
   * What the native part last wrote to Drive, or moved to there, since the
   * screens owned the place. `heard`: the place in it was listened to natively
   * in that time. False when it only sent the `record` it was handed, or moved
   * to a place of another device: the screens may hold a later one, which it
   * was never told of.
   */
  known: { record: ProgressRecord; version: string; heard: boolean } | null;
  /** Listened to natively since the screens owned the place, and since `known`; not in Drive yet. */
  kept: KeptPlace | null;
  /**
   * A move the native part made by itself: `from` is what Undo goes back to,
   * the last place before it. That is no longer in `kept`, which is null until
   * something is heard at the new place. After another move before `returned`
   * accepts, `from` stays the first one there was, and `toMs` and `deviceName`
   * are the new ones. If that first one was null, what was heard since becomes it.
   *
   * A move never drops a place that is not in Drive (R22). With a `from` there
   * is no room for `kept`, so then the native part does not move: it plays on
   * from `kept` and sends nothing for this book until the next hand-off. All of
   * it comes back here, and the screens find the newer place in Drive, as it is
   * on another version than `kept.base`. They ask then, also with
   * `followLastPosition`, as the bar has room for `from` only.
   */
  moved: { from: KeptPlace | null; toMs: number; deviceName: string } | null;
  /** The player as it is now; null when it has nothing loaded. */
  live: {
    /** The loaded files, in order: `partIndex` counts in this list, not in what the library holds by now. */
    fileIds: string[];
    partIndex: number;
    offsetMs: number;
    playing: boolean;
    speed: number;
    finished: boolean;
    sleep: Handoff['sleep'];
    pausedAtMs: number | null;
    lookedAtMs: number | null;
    /** As in the hand-off. */
    awake?: NativeAwake | null;
    /** The sleep timer was switched off there: none starts by itself tonight. */
    nightOff?: true;
  } | null;
}

/** An answer with all that the native part has. */
export interface GivenBack {
  id: number;
  place: NativeReturn | null;
  /**
   * The same for books that were the native part's before that one: it went on with another by itself, as somebody asked
   * for it by voice. Never with a `live`. Absent when there are none.
   */
  others?: NativeReturn[];
  /**
   * The books, beside the one of `place`, that it can go on with by itself: the last few that were handed over. What
   * becomes of their places here has to go there too, by `putProgress`. Absent when there are none.
   */
  shelf?: string[];
}

/**
 * The native part's side of the hand-over (`handover.ts` is the other). Calls
 * and events keep their order: an event sent before an answer arrives before it.
 *
 * It owns the place from its own start until `returned` accepts, and again from
 * `leave` or 15 s after Bard left the screen. As the owner it saves on the
 * phone, as `kept`: every 15 s of playing, and on a pause, a seek, a change of
 * part, the sleep timer, the end and a stop, also when the screens asked for
 * it. Not on a load, which is not listening. What it saves must be of the book
 * in the last hand-off, so it compares the loaded files.
 *
 * The rule everything rests on (R18): while the screens own the place, the
 * native part holds no `kept`, no `known` and no `moved`. So whatever it holds
 * was heard after the last hand-off that reached it, and after all that the
 * screens stored before it took over. The screens go by that order, not by the
 * times, which clocks can upset. And `record` in its hand-off is never older
 * than the last place it gave back (R18a, at `returned`).
 */
export interface BardNative {
  /**
   * The narration of an ebook, as `packNarration` writes it. It comes before the hand-off that names it, and is kept
   * beside that one, as it is too large to go along with every place.
   */
  putNarration(table: string): Promise<void>;
  /**
   * Replaces what it goes on from. Resolves once that is on disk. Rejects when
   * it can't be stored; the native part goes on from it all the same, as long
   * as its process lives. While the native part owns the place it is ignored:
   * it resolves too, but changes nothing, also not `done`.
   */
  putHandoff(handoff: Handoff): Promise<void>;
  /**
   * For a book that isn't open on the page: the listener forgot it, or the
   * screens have sent it. Takes the place of the same fields in the hand-off,
   * if that is of this book and the screens own the place; resolves too when
   * not. Without a `record` and with nothing of the book loaded, the whole
   * hand-off goes, title and all. Rejects as `putHandoff` does.
   *
   * An `unsent` record that is later than this `record`, or than `forgottenAt`,
   * stays, and all of the hand-off with it: the page has lost it, so it can be
   * the only copy. Not when an entry in this record's `pendingConflict` is that
   * very place (device, time, file and offset). A later entry of another device
   * says nothing about it.
   */
  putProgress(bookId: string, progress: Progress): Promise<void>;
  /**
   * Stored beside the hand-off, whoever owns the place and also without a book: it changes nothing about a place.
   * From then on it counts, not what a hand-off says, and signing out leaves it. Rejects when it can't be stored; it
   * counts all the same, as long as the process of the native part lives.
   */
  setPhone(phone: PhoneSettings): Promise<void>;
  /** The screens are done, so it needn't wait the 15 s. Means nothing when Bard is on screen again. */
  leave(): Promise<void>;
  /**
   * Whether the screens own the place, so may save and send it. Asked before
   * every player command too, so it must be quick and wait for nothing.
   */
  mayWrite(): Promise<boolean>;
  /**
   * Stops sending until Bard has left the screen, and gives what it has;
   * `place` is null without a hand-off. It stays the owner and goes on saving
   * on the phone until `returned` accepts. Rejects while Bard is not on screen,
   * and while what it would give can't be stored or read, as on a full disk: a
   * place given only from memory could be followed by an older one after a
   * restart.
   *
   * After a late Play it waits for the look in Drive, 2 s at most: what that
   * finds is in the answer, and the player is there. A new Play meanwhile has
   * 2 s of its own.
   *
   * A late Play between this answer and `returned` can't look any more. It
   * waits, and is the screens' as soon as `returned` accepts, or after 2 s plays
   * from where the player is.
   *
   * `id` names exactly this state of `known`, `kept` and `moved`. An id is never
   * given twice, also not after a restart of the service: the last one is on
   * disk.
   */
  takeBack(): Promise<GivenBack>;
  /**
   * The screens have stored what they got as `id`.
   *
   * - It accepts, with null, when it has saved nothing, moved nowhere and
   *   written nothing since it gave `id`. In one step on disk, all or nothing:
   *   `record` in its hand-off becomes what was given back: `known.record` (or
   *   the old `record`) with the place, `speed`, `finished` and `listenedAt` of
   *   `kept` as this device's, or without a `kept`, `known.record`. `base`
   *   becomes `kept.base`, else `known.version`, and `unsent` false, as the
   *   screens have it queued. With a `kept`, `updatedAt` is now; a record that is
   *   there keeps its `pendingConflict`, and without one it makes one, with
   *   `schemaVersion` 1 and `bookId` of the hand-off. Without either, all three stay. `kept`,
   *   `known` and `moved` are gone, and the screens own the place.
   * - Otherwise, so also for an id it doesn't know, as after a restart, it is
   *   the owner, still or again, and answers as `takeBack` does: all it has now, and a new id. The screens
   *   store that and confirm again.
   * - The id it accepted last is accepted again, and changes nothing, as long
   *   as the screens still own the place: the first answer may have got lost.
   * - While Bard is not on screen, or when it can't store that, it rejects. It drops nothing and stays the
   *   owner, or takes over as after any leaving; a later `takeBack` gives all
   *   of it again, and the screens recognise what they have stored.
   */
  returned(id: number): Promise<GivenBack | null>;
  /** Stops the sound, and saves its place as the owner. */
  pause(): Promise<void>;
  /** The sleep timer of the screens, for the notification. While they own the place it ends nothing. */
  setSleep(sleep: Handoff['sleep']): Promise<void>;
  /**
   * The controller lets go of the player before the place itself changes hands: from here on native itself does
   * what a headset asks for. An action that was sent before arrives before the answer.
   */
  letGo(): Promise<void>;
  /** Android shows Bard, or no longer does; `atMs` is when, as the event can come late. Returns the way to stop. */
  onScreen(cb: (e: { shown: boolean; atMs: number }) => void): () => void;
  /**
   * The player was taken down for an answer of `takeBack` or `returned` that is on its way: what the player says
   * after this is newer than the `live` in it, and may arrive before it.
   */
  onGiven(cb: () => void): () => void;
}

/** Why the player stopped by itself. `Trouble.kt` has the same names. */
export type Trouble = PlayerTrouble;

export type DownloadWaits = 'wifi' | 'connection' | 'turn';
export type DownloadWhy = 'signin' | 'full' | 'gone' | 'changed' | 'other';

/** How a download goes. `done` and `total` in bytes. `DownloadCalls.kt` has the same names. */
export interface NativeDownload {
  bookId: string;
  state: 'downloading' | 'done' | 'none' | 'error';
  done?: number;
  total?: number;
  waits?: DownloadWaits | null;
  why?: DownloadWhy;
}

/** A file on the phone, as Drive listed it when it was asked for. */
export interface DownloadedPart {
  fileId: string;
  size: number;
  md5: string | null;
  modified: string | null;
}

/** All downloads there are. `freeBytes`: what more of them fits; some room is left to the phone. */
export interface NativeDownloads {
  whole: { bookId: string; parts: DownloadedPart[]; bytes: number }[];
  loading: NativeDownload[];
  freeBytes: number;
}

/** What the page hears of the native part, in the order in which it happened. */
export type NativeEvent =
  | ({ type: 'download' } & NativeDownload)
  /** The notification of a download was tapped. */
  | { type: 'openDownloads' }
  /** Bard's website handed over a Google key that was scanned (`core/setup/code.ts`). Anybody can have made it. */
  | { type: 'openSetup'; code: string }
  /** Another app has shared files with Bard; `sharedFiles` has them. */
  | { type: 'shared' }
  /** A volume key, while `setPageKeys` is on: 1 is on, -1 is back. `hold`: it is held, said again and again, or no longer. */
  | { type: 'pageKey'; by: number; hold?: 'on' | 'over' }
  | { type: 'screen'; shown: boolean; atMs: number }
  /** What the phone says that `callPhone` called. Null: it is gone. */
  | { type: 'phone'; said: PhoneSpeech | null }
  /** A watch has set a bookmark; `marks` has it. */
  | { type: 'marks' }
  /** What `hearVoice` asked for. */
  | { type: 'voice'; said: PhoneSpeech }
  /** `atMs` is when that place was heard; 0 for one that was only gone to. */
  | { type: 'position'; partIndex: number; offsetMs: number; atMs: number }
  /** `wants`: Play was asked for, and no pause since; also while it loads. */
  | { type: 'state'; state: PlayerState; wants: boolean; trouble: Trouble | null }
  | { type: 'partEnded'; partIndex: number }
  | { type: 'given' }
  /** It plays, but nothing is heard; null once there is sound, or when it no longer plays. */
  | { type: 'silence'; why: Silence | null }
  /** What went wrong before the page listened. */
  | { type: 'trouble'; trouble: Trouble }
  /** Android's Back: `actOnBack` with this `id` goes before anything is done for it. */
  | { type: 'back'; id: number }
  /** The widget was tapped: Bard is to show this book in the player. It plays, or rests, as before. */
  | { type: 'openPlayer'; bookId: string }
  /** How much of the new version is here, 0 to 1. */
  | { type: 'update'; part: number }
  /** One of the last books in the menu of Bard's icon was tapped: Bard is to go on with it. */
  | { type: 'openBook'; bookId: string }
  /** Somebody asked for this book by voice, while the player is the screens': they are to play it. */
  | { type: 'startBook'; bookId: string }
  /** Somebody pressed a button elsewhere, and the player is the screens'. */
  | { type: 'action'; action: 'play'; atMs: number }
  | { type: 'action'; action: 'pause'; atMs: number }
  | { type: 'action'; action: 'back'; atMs: number }
  | { type: 'action'; action: 'forward'; atMs: number }
  | { type: 'action'; action: 'seek'; partIndex: number; offsetMs: number; atMs: number }
  | { type: 'action'; action: 'sleep'; sleep: Handoff['sleep']; atMs: number }
  /** The phone was shaken while a sleep timer ran. */
  | { type: 'action'; action: 'extendSleep'; atMs: number };

/** The colours of a cover for the widget, each as `#rrggbb`. */
export interface CoverTint {
  tint1: string;
  tint2: string;
  accent: string;
  accentOn: string;
}

/** Plan 6.2: the sleep timer ran out while the native part had the place. Its places are files and offsets. */
export interface NativeNap {
  bookId: string;
  set: NativeSpot;
  touched: NativeSpot;
  stopped: NativeSpot;
}
export type NativeAwake = Pick<NativeNap, 'set' | 'touched'>;
export interface NativeSpot {
  fileId: string;
  offsetMs: number;
}

/** Plan 9: what was heard while the native part had the place, for the statistics. `Heard` in `core/stats/listening.ts`. */
export type NativeHeard = Heard;

/** Why the native part rejects a call, as the `code` of the error. It never says more. */
export type NativeCode = 'refused' | 'not-on-screen' | 'disk' | 'bad-call' | 'failed' | 'needs-ui' | 'network';

interface NotOver {
  over?: undefined;
}
export interface IsOver {
  over: true;
  why: string | null;
}

/**
 * The plugin as it is; `Calls.kt` and `Stage.kt` are the other side, and `NativeLink` the only user. Every command
 * to the player rejects with `refused` while the player is not the page's.
 */
export interface BardPlugin {
  /**
   * Bard's page is there, and `cb` gets every event from now on. One page listens at a time: an earlier one is
   * gone, and with it its place.
   */
  listen(options: Record<string, never>, cb: (e: NativeEvent | null) => void): Promise<string>;

  /** `inside`: for the sounds of an ebook, by their names in `fileIds`. `uneven`: likewise, for the MP3s that have it. */
  load(options: { fileIds: string[]; partIndex: number; offsetMs: number; inside?: Record<string, Inside>; uneven?: Record<string, Uneven> }): Promise<void>;
  play(): Promise<void>;
  pause(): Promise<void>;
  seek(options: { partIndex: number; offsetMs: number }): Promise<void>;
  setRate(options: { rate: number }): Promise<void>;
  /** Plan 6.3: a sentence, by a player of its own. Resolves once it is over, or was stopped, also by the next one. */
  playClip(options: { fileId: string; inside: Inside; beginMs: number; endMs: number; rate: number; volume: number }): Promise<void>;
  stopClip(): Promise<void>;
  /** Gives it once. */
  takeNap(): Promise<{ nap: NativeNap | null }>;
  /** All that is kept, the oldest first. It stays until `dropHeard` is called with `upTo`. */
  heard(): Promise<{ heard: NativeHeard[]; upTo: number }>;
  dropHeard(options: { upTo: number }): Promise<void>;
  /** Bookmarks from a watch, which stay likewise. */
  marks(): Promise<{ marks: MarkThere[]; upTo: number }>;
  dropMarks(options: { upTo: number }): Promise<void>;
  watch(): Promise<Watch>;
  setWatch(options: { on: boolean }): Promise<void>;
  allowWatch(options: { code: string }): Promise<{ allowed: boolean }>;
  forgetWatches(): Promise<void>;
  voice(): Promise<Voice>;
  setVoice(options: { on: boolean }): Promise<void>;
  learnPress(): Promise<void>;
  allowMicrophone(): Promise<{ allowed: boolean }>;
  setVolume(options: { volume: number }): Promise<void>;
  setEffects(options: { skipSilence: boolean; volumeBoost: boolean; calmLoud: boolean }): Promise<void>;
  setSleep(options: { sleep: Handoff['sleep'] }): Promise<void>;

  mayWrite(): Promise<{ ours: boolean }>;
  putNarration(options: { table: string }): Promise<void>;
  putHandoff(options: { handoff: Handoff }): Promise<void>;
  putProgress(options: { bookId: string; progress: Progress }): Promise<void>;
  setPhone(options: PhoneSettings): Promise<void>;
  letGo(): Promise<void>;
  leave(): Promise<void>;
  /**
   * Whether that Back is still the page's to act on, once. False when it was not asked within a second: then Bard has
   * gone to the background, as if there were no page.
   */
  actOnBack(options: { id: number }): Promise<{ act: boolean }>;
  /** Puts Bard in the background, as Home does. Nothing ends. */
  leaveScreen(): Promise<void>;
  takeBack(): Promise<GivenBack>;
  returned(options: { id: number }): Promise<{ back: GivenBack | null }>;
  /** For the notification. Null: the book has none any more. */
  putCover(options: { bookId: string; base64: string | null; tint: CoverTint | null }): Promise<void>;

  /** For the menu of Bard's icon, the last one first. They stay until the next ones, or until signing out. */
  putLastBooks(options: { books: Array<{ bookId: string; title: string; base64: string | null }> }): Promise<void>;
  /** Android asks the listener whether the button may go into Quick Settings. Null: it can't be asked. */
  addPlayButton(): Promise<{ added: boolean | null }>;

  version(): Promise<{ version: string }>;
  /** The newer version there is, or null. What goes wrong with an update has an `UpdateTrouble` as its code. */
  checkUpdate(): Promise<{ version: string | null }>;
  /** Asks first whether Bard may install it. Tells `update` on its way. */
  loadUpdate(): Promise<void>;
  /** Android ends Bard for it, so it only answers when that went wrong. */
  installUpdate(): Promise<void>;

  /**
   * Plan 6.4: a PDF in pieces, in their order, and then its pages as pictures. Native has one at a time: the first
   * piece of another `doc` takes its place, and what is asked of an earlier one rejects.
   */
  putPdf(options: { doc: number; first: boolean; base64: string }): Promise<void>;
  openPdf(options: { doc: number }): Promise<{ pages: number }>;
  pdfPage(options: { doc: number; page: number; width: number }): Promise<{ base64: string }>;
  closePdf(options: { doc: number }): Promise<void>;

  /** A file in pieces, in their order, and then the listener chooses where it goes. `saved`: false when they didn't. */
  putFile(options: { first: boolean; base64: string }): Promise<void>;
  saveFile(options: { name: string; type: string }): Promise<{ saved: boolean }>;

  /** What another app has shared last, until `dropShared` or the end of Bard; without any `files` is empty. `id`: which ones. */
  sharedFiles(): Promise<{ id: number; files: Array<{ name: string; size: number }> }>;
  /** A piece of one of them. Rejects when it can't be read. Earlier ones are there until they are dropped. */
  readShared(options: { id: number; file: number; at: number; length: number }): Promise<{ base64: string }>;
  dropShared(o: { id: number }): Promise<void>;

  /** Queues the book, or tries it again. The rest comes as events. `byItself`: only on Wi-Fi, after what was asked for. */
  download(options: {
    bookId: string;
    title: string;
    byItself?: boolean;
    parts: { fileId: string; size: number; md5?: string; modified?: string }[];
  }): Promise<void>;
  /** Ends it, and deletes what is there of it. */
  cancelDownload(options: { bookId: string }): Promise<void>;
  /** Resolves once the files are gone. */
  removeDownload(options: { bookId: string }): Promise<void>;
  setDownloads(options: { wifiOnly: boolean }): Promise<void>;
  downloads(): Promise<NativeDownloads>;

  along(): Promise<Along>;
  setTells(options: { on: boolean }): Promise<void>;
  /** Again and again, until `leavePhone` or until Bard leaves the screen. */
  callPhone(options: { address: string }): Promise<void>;
  leavePhone(): Promise<void>;
  askPhone(options: PhoneAsk): Promise<{ asked: boolean }>;
  allowPaired(): Promise<{ allowed: boolean }>;
  /** Events of the type `voice`, at once and until it is off, also while Bard is off the screen. */
  hearVoice(options: { on: boolean }): Promise<void>;
  /** As from a button of the notification. The next `voice` tells what became of it. */
  askVoice(options: PhoneAsk): Promise<void>;
  /** Whether Bard may talk to other devices in the same network. Asks the listener, once or twice. */
  nearby(): Promise<{ allowed: boolean }>;
  allowNearby(): Promise<{ allowed: boolean }>;
  openAndroid(options: { what: 'bluetooth' | 'app' }): Promise<void>;

  /** `listen/Scribe.kt`: the text of an audiobook. Without any `ears` this device can't write it. */
  scribe(): Promise<Ears>;
  /** Both tell `cb` what comes, and then once `over`. `why`: a `ScribeTrouble`. The one before stops. */
  loadModel(options: Record<string, never>, cb: (news: ({ part: number } & NotOver) | IsOver | null) => void): Promise<string>;
  writeDown(options: ToHear, cb: (news: ({ toMs: number; words: Array<[ms: number, word: string, sure: number]>; again?: true } & NotOver) | IsOver | null) => void): Promise<string>;
  /** What comes after these. It is heard without the page, and kept until `restScribe`. */
  lineUp(options: { files: ToHear[] }): Promise<void>;
  stopWriting(): Promise<void>;
  /** Gives the memory back, too. */
  restScribe(): Promise<void>;
  removeModel(): Promise<void>;

  /** Who made this device, as Android says it. */
  device(): Promise<{ maker: string }>;
  /** Plan 8: kept locked with a key that Android has and gives nobody. Without one: `key` is missing or null. */
  geminiKey(): Promise<{ key?: string | null }>;
  /** Null: forgets it. Rejects when it can't be kept. */
  setGeminiKey(options: { key: string | null }): Promise<void>;
  /** Volume keys come as `pageKey` and leave the volume alone, for as long as Bard is in front. */
  setPageKeys(options: { on: boolean }): Promise<void>;
  /** How bright the screen is, from 0 to 1. */
  screenLight(): Promise<{ light: number }>;
  /** For as long as Bard is in front, and until it ends. -1: as bright as Android wants it. */
  setScreenLight(options: { light: number }): Promise<void>;
  /** A web page over the lower part of the screen; over all of it where the browser can't. Rejects without a browser. */
  openPanel(options: { url: string; dark: boolean }): Promise<void>;

  /**
   * `adds`: Google lets Bard put new files into Drive. `key`: the end of the listener's own Client ID. `old`: signed in as
   * before 2027, with the key that came with the app, and not yet with one of their own.
   */
  isSignedIn(): Promise<{ signedIn: boolean; adds: boolean; key?: string | null; old: boolean }>;
  /** Another key signs out the one before it. The old sign-in stays. Rejects with `disk` when it can't be kept. */
  setGoogleKey(options: { id: string; secret: string }): Promise<void>;
  /** For the listener's other devices, when they ask for it. */
  googleKey(): Promise<{ id?: string | null; secret?: string | null }>;
  /**
   * `force` replaces a token Drive refused. Rejects with code `needs-ui` (sign
   * in again) or `network` (try later). Keep the token in memory only.
   */
  getToken(options: { force: boolean }): Promise<{ token: string }>;
  /** Opens Google's page in the browser, and answers when that came back. `why` is for `signInErrors.ts`. `add`: for new files too. */
  signIn(options: { add: boolean }): Promise<{ granted: boolean; why?: string | null }>;
  /** While `signIn` waits. */
  openSignInAgain(): Promise<void>;
  /** `signIn` then answers with `given_up`. */
  giveUpSignIn(): Promise<void>;
  /**
   * Stops the sound, and deletes the hand-off, the cover, the token and all else native has about the account and
   * its books. Places that the screens never got stay until `returned` accepts them. Rejects with `disk` when some
   * of it may be left: nobody is signed in then, but after a restart of the process somebody may be again.
   */
  signOut(): Promise<void>;
}

export const Bard = registerPlugin<BardPlugin>('Bard');

/** Android's own signs over a dark page are light, and the other way round. */
export const setBarStyle = (dark: boolean): Promise<void> => SystemBars.setStyle({ style: dark ? SystemBarsStyle.Dark : SystemBarsStyle.Light });
export const hideBars = (hidden: boolean): void => void (hidden ? SystemBars.hide() : SystemBars.show()).catch(() => {});

/** Asks for a picture with the phone's own network code. `data` is base64. */
export const getPicture = (url: string, limitMs: number): Promise<{ status: number; headers: Record<string, string>; data: unknown }> =>
  CapacitorHttp.get({ url, responseType: 'blob', connectTimeout: limitMs, readTimeout: limitMs });

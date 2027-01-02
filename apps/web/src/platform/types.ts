/**
 * Platform interface contracts, shared by the core and every platform
 * implementation (web today; Tauri and Capacitor in Plans 2–3).
 *
 * Each task adds its own interfaces here when it implements them:
 * Task 5 `KeyValueStore`; Task 10 `Credentials`, `AuthState`, `Auth`;
 * Task 12 `PlaySource`, `MediaMeta`, `PlayerState`, `PlatformPlayer`;
 * Task 14 `DownloadStatus`, `Downloads`.
 *
 * `TokenProvider` lives in `core/drive/driveClient.ts` (Task 4); Task 10
 * imports it from there.
 */

import type { MakePeer } from '../core/link/meeting';
import type { Incoming } from '../core/library/adding';
import type { Uneven } from '../core/media/uneven';
import type { Readable } from 'svelte/store';
import type { TokenProvider } from '../core/drive/driveClient';
import type { PendingOpenResult } from '../core/sync/records';
import type { SleepTimer } from '../core/player/rules';
import type { Book } from '../core/types';

/**
 * Local key-value cache (Task 5). IndexedDB on web; Tauri/Capacitor
 * implementations follow in Plans 2–3. Keys are opaque strings; values are
 * structured-cloneable (progress records, cached library trees, tokens).
 */
export interface KeyValueStore {
  get<T>(key: string): Promise<T | undefined>;
  set<T>(key: string, v: T): Promise<void>;
  del(key: string): Promise<void>;
  keys(prefix: string): Promise<string[]>;
}

/** Plan 8: one secret of the user's on this device, as safe as the device can keep it. Never synced. */
export interface SecretStore {
  read(): Promise<string | null>;
  /** Null: forgets it. */
  write(secret: string | null): Promise<void>;
}

/** The user's own OAuth client (Task 10), entered in Setup. Stored where the device keeps secrets, never in a URL. */
export interface Credentials {
  clientId: string;
  clientSecret: string;
}

/**
 * Auth lifecycle (Task 10). `expired` means a refresh came back
 * `invalid_grant`: the UI shows a "Sign in again" banner, local data is
 * kept, and only an explicit sign-in clears it.
 */
export type AuthState = 'no-credentials' | 'signed-out' | 'signed-in' | 'expired';

/** Auth for the core (Task 10). `getToken` satisfies the Drive client's `TokenProvider`. */
export interface Auth extends TokenProvider {
  state(): AuthState;
  subscribe(fn: (s: AuthState) => void): () => void;
  setCredentials(c: Credentials): Promise<void>;
  /** `add`: asks for `mayAdd` too. Where it was given before, every sign-in does. */
  signIn(opts?: { add?: boolean }): Promise<void>;
  completeSignIn(url: string): Promise<void>;
  /** Whether Google lets Bard put new files into Drive (`drive.file`), which it asks for only once the listener wants that. */
  mayAdd(): Promise<boolean>;
  signOut(): Promise<void>;
  /** Plan 1.2 Task 13 (M9): the last four characters of the stored Client ID, for Settings. */
  clientIdSuffix(): Promise<string | null>;
  /** Reads the stored sign-in again; subscribers hear of a change. */
  reload(): Promise<void>;
  /** Where `signIn` goes on in the user's browser while the app waits for it: the browser again, or an end to that, and `signIn` rejects. */
  readonly inBrowser?: { openAgain(): void; giveUp(): void };
  /** Signed in as Bard for Android did before 2027, with a key that came with the app. That goes on until `signIn` with their own. */
  isOldWay?(): boolean;
  /** The key as one text, for Setup on another device that takes the same one (`splitKey`). */
  keyText?(): Promise<string | null>;
}

/** One media part of a book, addressed by its Drive file id (Task 12). */
export interface PlaySource {
  fileId: string;
  url: string;
  /** Plan 4.5: a sound inside an ebook. */
  inside?: Inside;
  /** Of an MP3 whose times the player would only guess. */
  uneven?: Uneven;
}

/** Where a sound lies in the EPUB `fileId`, which is `of` bytes long. `packed`: with deflate, in so many bytes; `size` is what it is unpacked. */
export interface Inside {
  fileId: string;
  at: number;
  size: number;
  packed: number | null;
  of: number;
}

/** Media Session metadata for the book being played (Task 12). */
export interface MediaMeta {
  title: string;
  artist: string;
  album: string;
  artworkUrl?: string;
  /** Plan 3.1: whose cover that is. */
  bookId?: string;
}

/** Player lifecycle states (Task 12). */
export type PlayerState = 'idle' | 'loading' | 'playing' | 'paused' | 'ended' | 'error';

/** Plan 3.1: why a player stopped by itself. Play tries again after any of them. */
export type PlayerTrouble =
  | 'NoConnection'
  | 'SignInNeeded'
  | 'FileChanged'
  | 'CantPlay'
  /** Its own data on this phone can't be read. */
  | 'PhoneFile';

/** Plan 3.1: it plays, but nothing is heard: the sound is still on its way, or another app has it. */
export type Silence = 'waiting' | 'held';

/** OS media-key / lock-screen action handlers (Task 12). `seekTo` is a time in ms in this part, or in the one that plays. */
export interface PlayerActionHandlers {
  play(): void;
  pause(): void;
  seekBackward(): void;
  seekForward(): void;
  previousTrack(): void;
  nextTrack(): void;
  seekTo(ms: number, partIndex?: number): void;
  /** Plan 3.1: the sleep button of the notification. */
  setSleep?(t: SleepTimer): void;
  /** Plan 3.2: the phone was shaken. */
  extendSleep?(): void;
}

/** Plan 6.3: a piece of one sound. */
export interface Clip {
  source: PlaySource;
  beginMs: number;
  endMs: number;
  rate: number;
  volume: number;
}

/** Plan 6.3: plays a sentence beside the player, which stays where it is. */
export interface ClipPlayer {
  /** Resolves once it is over, or was stopped, also by the next one. Rejects when it can't be played. */
  play(clip: Clip): Promise<void>;
  stop(): void;
}

/** Platform audio player (Task 12). Implemented by `WebPlayer` on web. */
export interface PlatformPlayer {
  load(sources: PlaySource[], partIndex: number, offsetMs: number): Promise<void>;
  play(): Promise<void>;
  pause(): void;
  seek(partIndex: number, offsetMs: number): Promise<void>;
  /** Plan 1.6.1: where the audio really stands; null while that isn't known. */
  where?(): { partIndex: number; offsetMs: number } | null;
  setRate(rate: number): void;
  /** No-op on iOS web, where `HTMLMediaElement.volume` is read-only (A12). */
  setVolume(v: number): void;
  /** False on iOS web (A12): the volume slider is hidden there. */
  readonly canSetVolume: boolean;
  /** Whether the sleep timer can fade the sound out; `canSetVolume` when not said. */
  readonly canFade?: boolean;
  /** Whether `readFrequency` can give the player screen something to draw; yes when not said. */
  readonly canVisualize?: boolean;
  setMetadata(m: MediaMeta): void;
  setActionHandlers(h: PlayerActionHandlers): void;
  /** `atMs`: when that was heard, where the event can come late; 0 when it was only gone to (plan 3.1). */
  on(ev: 'position', cb: (partIndex: number, offsetMs: number, atMs?: number) => void): () => void;
  on(ev: 'state', cb: (s: PlayerState) => void): () => void;
  on(ev: 'partEnded', cb: (partIndex: number) => void): () => void;
  /** Plan 3.1: why it stopped by itself, with each state; null when it did not. */
  onTrouble?(cb: (t: PlayerTrouble | null) => void): () => void;
  /** Plan 3.1: whenever sound comes or goes while it plays; null when there is sound. */
  onSilence?(cb: (why: Silence | null) => void): () => void;
  /** Plan 1.3 Task 4: turn the visualizer on/off; no-op on platforms without Web Audio. */
  setVisualizer?(on: boolean): void;
  /** Plan 1.3 Task 4: fill `into` with frequency data; returns sampleRate or 0. */
  readFrequency?(into: Uint8Array): number;
}

/**
 * Plan 3.1: on a platform where another part of Bard plays and keeps the place
 * while Bard is off screen. It decides when the screens may save and send one.
 */
export interface Handover {
  /** Takes the place back for the first time. Resolves when that is done, or has failed once: it goes on trying. */
  start(): Promise<void>;
  /**
   * Resolves once the place is back, so a book may be opened, with how often
   * Bard has left the screen so far. Rejects when that keeps failing.
   */
  ready(): Promise<number>;
  /** Whether it is back, so that `ready` need not be waited for. */
  isReady(): boolean;
  /** Whether the screens own the place right now. Asks the other part, as what was true earlier may not be. */
  owns(): Promise<boolean>;
  /**
   * Whether the screens may command the player, or look for a place to put it
   * at. Unlike `owns`, no answer is a no: then the place is taken back again.
   */
  mayCommand(): Promise<boolean>;
  /** Whether following the answer to this would drop the only copy of a place that was left. */
  mustAsk(question: PendingOpenResult, bookId: string): Promise<boolean>;
  /** Resolves once the other part has nothing left that the screens lack, with true; or with false after a few seconds. */
  allBack(): Promise<boolean>;
  /** The listener wants the place back now: the next try doesn't wait. */
  tryAgain(): void;
  /** Plan 4.5: a page of an ebook is kept on this device only, until Drive has been asked; or no longer. */
  pageHeld(): void;
  /**
   * Before signing out: takes back what was heard elsewhere, stops the sound and stores its place. Sends it too if
   * that goes fast. What can't be sent stays stored on this device until the next sign-in, as on the web.
   */
  beforeSignOut(): Promise<void>;
  dispose(): void;
}

/** Plan 3.1: Android's Back, which is no Back of the browser's. */
export interface BackButton {
  /** `cb` hears of each press until what this returns is called. While nobody does, Bard goes to the background. */
  handle(cb: () => void): () => void;
  /** Bard goes to the background, as with Home. Nothing ends. */
  leaveScreen(): void;
}

/** Plan 4.5: Android's own signs over the top and the bottom of the page. `dark`: the page is, so they are light. */
/** Plan 4b: volume keys, on Android, while the page takes them. */
export interface PageKeys {
  take(on: boolean): void;
  /** `by`: 1 on, -1 back. `hold`: not a press, but that it is still held, or no longer. Returns the way to stop. */
  handle(cb: (by: number, hold?: 'on' | 'over') => void): () => void;
}
export type SystemBarsOver = (dark: boolean) => void;
/** The light of the screen, from 0 to 1, for as long as Bard is in front. Only on Android. */
export interface ScreenLight {
  now(): Promise<number>;
  /** Null: the device's own again. */
  set(light: number | null): void;
}
/** They go while a book is read, and come back with its buttons. */
export type HideSystemBars = (hidden: boolean) => void;

/** Files that another app has shared with Bard. */
export interface SharedFiles {
  /** The last ones that aren't dropped: they outlive the page, but not the app. */
  now(): Promise<Share | null>;
  onNew(cb: () => void): () => void;
}
export interface Share {
  files: Incoming[];
  /** They are of no more use. */
  drop(): void;
}

/** Taps on what Android shows of Bard outside of it: its widget (plan 3.3), the notification of a download (plan 3.2), and the menu of its icon; and what is asked for by voice. */
export interface OutsideTaps {
  /** `on` hears what to show, also of a tap from before, until what this returns is called. */
  handle(on: { book: (bookId: string) => void; goOn: (bookId: string) => void; listen: (bookId: string) => void; downloads: () => void; setup: (code: string) => void }): () => void;
}
export type UpdateTrouble = 'offline' | 'full' | 'not-allowed' | 'failed';
/** An app that brings its own new versions. What goes wrong has an `UpdateTrouble` as its `code`, or is one. */
export interface AppUpdates {
  version(): Promise<string>;
  /** The newer version there is; null for none. */
  check(): Promise<string | null>;
  /** Loads the one that `check` found; `came` hears how much of it is here, 0 to 1. */
  load(came: (part: number) => void): Promise<void>;
  /** Puts it in the place of this one, which ends. It only comes back when that went wrong. */
  install(): Promise<void>;
}

/** The menu of Bard's icon: the last books, the newest first. `cover` is an address of the page. */
export type PutLastBooks = (books: Array<{ bookId: string; title: string; cover: string | null }>) => Promise<void>;
/** Puts Play and Pause into Quick Settings, which asks the listener. Null: only they can, in Quick Settings itself. */
export type AddPlayButton = () => Promise<boolean | null>;

/** Plan 2.3: `drag` moves the window with the pointer that is down; `maximize` also takes it back. */
export type WindowAct = 'drag' | 'minimize' | 'maximize' | 'close';
/** Plan 2.3: the open book, for a small player outside the page. The place is in the book, as are the chapter's ends. */
export interface TrayNow {
  bookId: string;
  title: string;
  author: string;
  chapter: string;
  cover: string | null;
  startMs: number;
  endMs: number;
  bookMs: number;
  playing: boolean;
  /** A question about the place is open. */
  locked: boolean;
  skipBackMs: number;
  skipForwardMs: number;
  sleep: SleepTimer;
  sleepRemainingMs: number | null;
  /** How much text it shows; null for a book of sound alone. */
  text: TrayText | null;
  /** Of a narrated ebook, once they are here. */
  lines: TrayLines | null;
  /** What was just said, while it is asked for. */
  said: TraySaid | null;
  /** The listener's own choice for the Listen screen. */
  background: 'cover' | 'cover-dark' | 'minimal';
  /** The cover is behind the lines too. */
  coverBehindText: boolean;
}
export interface TraySaid {
  /** Up to the one that is read; none while they are on their way. */
  sentences: Array<{ index: number; text: string }>;
  /** The one that is said again. */
  saying: number | null;
  /** The last one that was tapped can't be played. */
  mute: boolean;
  /** The text couldn't be had; Bard tries again. */
  failed: boolean;
}
/** Of a narrated ebook: the sentence that is read between its neighbours, that one alone, or no text. */
export type TrayText = 'three' | 'one' | 'none';
/** Plan 2.4: the sentence that is read aloud, and those around it. */
export interface TrayLines {
  index: number;
  before: string;
  now: string;
  after: string;
  /** How much of `now` was read, 0 to 1. */
  part: number;
}
export type TrayAsk = { do: 'toggle' | 'back' | 'forward' } | { do: 'seek'; bookId: string; bookMs: number } | { do: 'sleep'; timer: SleepTimer } | { do: 'text'; show: TrayText } | { do: 'cover'; behindText: boolean } | { do: 'said'; open: boolean } | { do: 'again'; bookId: string; index: number };

export interface Habits {
  /** Closing the window leaves Bard beside the clock. */
  keepInTray: boolean;
  startWithWindows: boolean;
}

/** `left`: how many books couldn't move there from the one before. */
export interface DownloadsFolder {
  path: string;
  left: number;
}

/** Plan 2.1: what only an app in a window of its own has (Windows). */
export interface Desktop {
  /** Where downloads lie on this computer. */
  downloadsFolder(): Promise<DownloadsFolder>;
  /** Asks the listener for another one. Resolves with where they lie then. */
  chooseDownloadsFolder(): Promise<DownloadsFolder>;
  /** The app waits a few seconds for `save` before it ends. */
  beforeQuit(save: () => Promise<void>): () => void;
  /** Plan 2.3: the window has no title bar but the page's own. */
  actOnWindow(act: WindowAct): void;
  onMaximized(cb: (maximized: boolean) => void): () => void;
  tray(now: Readable<TrayNow | null>, act: (ask: TrayAsk) => void): () => void;
  habits(): Promise<Habits>;
  setKeepInTray(on: boolean): Promise<void>;
  setStartWithWindows(on: boolean): Promise<void>;
}

/** Why the text of an audiobook isn't written down. */
export type ScribeTrouble = 'stopped' | 'offline' | 'signin' | 'wifi' | 'gone' | 'full' | 'unknown' | 'model' | 'card' | 'failed';

/** What listens: on the graphics card, or on the processor. */
export type EarName = 'card' | 'processor' | 'parakeet';
export interface Ear {
  name: EarName;
  /** What is loaded for it, and what it takes on this PC then. */
  bytes: number;
  room: number;
  isHere: boolean;
}
export interface Ears {
  /** None: this device is too weak for it. */
  ears: Ear[];
  /** The graphics card, if it is strong enough. */
  card: string | null;
}

/** A file of an audiobook, to be heard from `fromMs` on. */
export interface ToHear {
  bookId: string;
  title: string;
  fileId: string;
  size: number;
  fromMs: number;
}

/** In the apps for Windows and Android: listens to a book and says what words are in it. All of it rejects with a `ScribeTrouble`. */
export interface Scribe {
  /** On a phone or a tablet, where one book after another would be too much. */
  isMobile?: true;
  state(): Promise<Ears>;
  /** What was loaded before stays. `came`: how much is here, 0 to 1. */
  loadModel(ear: EarName, came: (part: number) => void): Promise<void>;
  removeModel(ear: EarName): Promise<void>;
  /**
   * Resolves at the end of the file, after the last `heard`. One at a time: the one before stops.
   * `names`: those it may hear, the most frequent first.
   */
  writeDown(file: { bookId: string; fileId: string; size: number; ext: string; title: string; fromMs: number; names: string[]; ear: EarName }, heard: (piece: { toMs: number; words: Array<[ms: number, word: string, sure: number]>; again?: true }) => void): Promise<void>;
  /**
   * All that will be asked for, in order. A phone halts the page soon after its screen goes off: then it goes on with
   * these alone, and tells them at once, marked `again`, when they are asked for.
   */
  lineUp?(files: ToHear[]): void;
  /** The one that loads or writes rejects soon. */
  stop(): void;
  /** Gives the memory back. */
  rest(): void;
}

/** Keeps the screen on (plan 1.5 Task 4). `createScreenLock` on web. */
export interface ScreenLock {
  /** False where the platform cannot do it: the button is hidden there. */
  readonly supported: boolean;
  /** Wanted or not. Asks again by itself when the page becomes visible. */
  set(on: boolean): void;
  dispose(): void;
}

/** Download lifecycle states (Task 14). */
export type DownloadStatus =
  | { state: 'none' }
  | { state: 'downloading'; bytesDone: number; bytesTotal: number; waits?: 'wifi' | 'connection' | 'turn' }
  /** `textOnly`: of an ebook, without its narration. */
  | { state: 'done'; bytes: number; textOnly?: true }
  | { state: 'error'; message: string; why?: 'signin' | 'full' | 'gone' | 'changed' };

/** One downloadable file in the injected filesystem (Task 14). */
export interface FileSink {
  /** Bytes currently stored (0 for a new file). */
  size(): Promise<number>;
  /** The file's current full contents. */
  read(): Promise<Uint8Array>;
  /** Write bytes at byte offset `at`; durable once it resolves (plan 1.1 Task 5). */
  write(data: Uint8Array, at: number): Promise<void>;
  /** Cut (or zero-extend) the file to `size` bytes. */
  truncate(size: number): Promise<void>;
  /** Delete the file. */
  delete(): Promise<void>;
}

/**
 * Filesystem injected into `WebDownloads` (Task 14). The real implementation
 * is OPFS (`navigator.storage.getDirectory()`); tests inject an in-memory
 * fake. Paths are slash-separated and relative to the filesystem root, e.g.
 * `books/<bookId>/<fileId>`.
 */
export interface FileSinkFactory {
  /** Open a sink for `path`, creating the file and parent dirs as needed. */
  open(path: string): Promise<FileSink>;
  /** Delete a file or directory (recursively); a missing path is a no-op. */
  remove(path: string): Promise<void>;
  /** All file paths under `dir`, relative to `dir`, recursively. */
  list(dir: string): Promise<string[]>;
}

/** Book download manager (Task 14). Implemented by `WebDownloads` on web. */
export interface Downloads {
  /**
   * `narration`, of an ebook: with all of its sound. As before when it isn't said. `byItself`: nobody asked for it, so
   * it waits for Wi-Fi in any case, where the device can tell, and for what was asked for.
   */
  download(book: Book, how?: { narration?: boolean; byItself?: boolean }): Promise<void>;
  cancel(bookId: string): void;
  remove(bookId: string): Promise<void>;
  status(bookId: string): DownloadStatus;
  subscribe(fn: (bookId: string, s: DownloadStatus) => void): () => void;
  usage(): Promise<{ perBook: Record<string, number>; totalBytes: number; quotaBytes: number | null }>;
  isDownloaded(bookId: string): boolean;
  /** Reads what is already stored; `isDownloaded` and `hasPart` answer from it. */
  hydrate(): Promise<void>;
  /** Whether this file is here whole: a book may have got a new one since it was downloaded. */
  hasPart(bookId: string, fileId: string): boolean;
  /** False where the platform cannot keep books. */
  readonly available: boolean;
  /** Plan 4.5: it can keep an ebook's EPUB, and with it the narration. */
  readonly narration: boolean;
  /** The connection is back. */
  online?(): void;
}

/** Plan 6.4: a PDF whose pages the platform draws. One at a time: another one takes its place. */
export interface PdfPages {
  count: number;
  /** A picture of the page, from 0 on, so many pixels wide. */
  page(index: number, width: number): Promise<Blob>;
  close(): void;
}

/**
 * What the player of the paired phone does, as it says it: at least every second while there is sound, and every few
 * seconds in any case. Without a book open there it only says that it is there. `Teller.kt` has the same names.
 */
export interface PhoneSpeech {
  v: number;
  book?: string;
  /** The sound that plays, as in a place: that of an ebook is one inside it. */
  file?: string;
  ms?: number;
  rate?: number;
  /** Play was asked for, and no pause since. */
  plays?: boolean;
  /** It is heard: false while it loads. */
  sounds?: boolean;
  /** The id that its places have in Drive. */
  device?: string;
  /** By the phone's clock. */
  at?: number;
}

export type PhoneAsk = { do: 'pause' } | { do: 'play'; book: string } | { do: 'seek'; book: string; file: string; ms: number };

/** What a platform has for talking to the listener's other devices. */
export interface LinkParts {
  makePeer: MakePeer;
  /** Bard's website, not one of its apps. */
  web?: boolean;
  /** Where another part of Bard plays and keeps the place while Bard is off the screen. */
  teller?: VoiceTeller;
  /** Only where the system has to be asked: may Bard talk to others in the same network? */
  permission?: { isAllowed(): Promise<boolean>; ask(): Promise<boolean>; openSettings(): Promise<void> };
}

/** The player of this device as a linked one hears of it, and what that one may ask for. */
export interface VoiceTeller {
  plays: Readable<boolean>;
  /** How it stands now, and then every second while there is sound, every few seconds otherwise, and at each change. */
  hear(cb: (said: PhoneSpeech) => void): () => void;
  /** `said`: how it stands after it. */
  ask(what: PhoneAsk): Promise<{ ok: boolean; said: PhoneSpeech }>;
}

export interface PairedDevice {
  address: string;
  name: string;
}

export interface Along {
  /** `none`: this device has no Bluetooth. `not-allowed`: Bard may not see the paired devices. */
  state: 'none' | 'not-allowed' | 'off' | 'on';
  /** This device lets a paired one read along with what it plays. */
  tells: boolean;
  /** Only when it is on. */
  paired: PairedDevice[];
}

/** A Garmin watch that is Bard's remote. */
export interface Watch {
  on: boolean;
  /** So many are let in. */
  watches: number;
  /** What a watch shows that asks to be let in. */
  code: string | null;
}

/** Only on Android. */
export interface WatchLink {
  look(): Promise<Watch>;
  set(on: boolean): Promise<void>;
  /** The watch that shows `code`. False when it no longer asks. */
  allow(code: string): Promise<boolean>;
  /** None is let in any more. */
  forget(): Promise<void>;
}

/** Why nothing was understood: `Deaf` in `PhoneEar.kt` says what each means. */
export type VoiceTrouble = 'closed' | 'noMicrophone' | 'quiet' | 'noWords' | 'noSpeech';

/** Commands by voice, which a press on glasses or headphones begins. */
export interface Voice {
  /** This Android is new enough. */
  can: boolean;
  on: boolean;
  /** Android lets Bard record. */
  allowed: boolean;
  /** Bard waits for the press that it should know from now on. */
  learns: boolean;
  /** Whether the phone turns speech into words by itself. `unknown` shows at the first try. */
  speech: 'unknown' | 'ready' | 'loads' | 'missing';
  /** The press it knows, and on what. */
  key: 'previous' | 'next' | 'rewind' | 'forward' | null;
  device: string | null;
  /** Right now. */
  listens: boolean;
  /** What came of the last time. `did` is what Bard answered; null where one hears it by itself. */
  last: { atMs: number; words: string | null; understood: boolean; did: string | null; trouble: VoiceTrouble | null; microphone: string | null; loudest: number } | null;
}

/** Only on Android. */
export interface VoiceLink {
  look(): Promise<Voice>;
  set(on: boolean): Promise<void>;
  learn(): Promise<void>;
  /** Android asks the listener. False when it doesn't let Bard. */
  allow(): Promise<boolean>;
  openSettings(what: 'bluetooth' | 'app'): Promise<void>;
}

/** Only on Android: the page here goes along with the voice on a paired phone, over Bluetooth and without a network. */
export interface PhoneLink {
  look(): Promise<Along>;
  /** Android asks the listener, unless it is allowed already. */
  allow(): Promise<boolean>;
  setTells(on: boolean): Promise<void>;
  /** From now on, again and again until `leave`: `onSpeech` tells when it is there. */
  call(address: string): Promise<void>;
  leave(): Promise<void>;
  /** False when nobody is there to hear it. */
  ask(what: PhoneAsk): Promise<boolean>;
  /** Null: it was there, and is gone. */
  onSpeech(cb: (said: PhoneSpeech | null) => void): () => void;
  /** Android's own settings: `app` is what Bard may do. */
  openSettings(what: 'bluetooth' | 'app'): Promise<void>;
}

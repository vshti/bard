/**
 * App stores and the app-context singleton (plan Task 15; plan 1.2 Task 0).
 *
 * The writable stores hold the live state screens read. The composition root
 * lives in `src/app/compose.ts` (web entry: `src/app/web.ts`); lifecycle, the
 * service-worker gate and settings sync have their own `src/app/*` modules,
 * and the pure view helpers live in `src/ui/libraryView.ts`.
 */
import { derived, get, writable, type Readable, type Writable } from 'svelte/store';

// ------------------------------------------------------------------ re-exports
// The UI layer imports its types from here (single import surface, A15).

export type { Book, BookMeta, DriveNode, Library, Overrides, Part, Series } from '../../core/types';
export type { IndexEntry } from '../../core/library/index';
export type { Bookmark, ConflictEntry, OpenResult, ProgressRecord } from '../../core/sync/records';
export type { Settings } from '../../core/sync/settingsStore';
export type { AuthState, DownloadStatus, KeyValueStore, PlaySource } from '../../platform/types';
export type { ControllerState, PositionMove } from '../../core/player/controller';

import type { FilePlace, Place } from '../../core/sync/place';
import { isEbook, type Book, type DriveNode, type Library } from '../../core/types';
import type { IndexEntry } from '../../core/library/index';
import type { Bookmark, OpenResult, ProgressRecord } from '../../core/sync/records';
import type { Settings } from '../../core/sync/settingsStore';
import type { AppDataStore, SyncEngine } from '../../core/sync/syncEngine';
import type {
  Auth,
  AuthState,
  BackButton,
  Desktop,
  PageKeys,
  SystemBarsOver,
  HideSystemBars,
  ScreenLight,
  DownloadStatus,
  Downloads,
  Handover,
  KeyValueStore,
  PlayerTrouble,
  ScreenLock,
  Silence,
  AddPlayButton,
  PhoneLink,
  WatchLink,
  VoiceLink,
  AppUpdates,
  LinkParts,
  PutLastBooks,
  SharedFiles,
  OutsideTaps,
  PdfPages,
} from '../../platform/types';
import {
  PlaceNotSavedError,
  type ControllerOpenResult,
  type ControllerState,
  type PendingOpenResult,
  type PlayerController,
  type PositionMove,
} from '../../core/player/controller';
import type { DriveClient } from '../../core/drive/driveClient';
import type { FolderProblem, LibraryScanner } from '../../core/library/scan';
import type { LibraryRoot } from '../../core/types';
import { rootIdsOf } from '../../core/library/roots';
import type { LibraryIndex } from '../../core/library/index';
import type { CoverCache } from '../../core/library/covers';
import { DEFAULT_SETTINGS } from '../../core/sync/settingsStore';
import { NO_EDGES, type AllEdges } from '../../core/library/edges';
import type { Pairing } from '../../app/pairing';
import { NONE_FOUND, type AllFound } from '../../core/library/foundChapters';
import type { FoundStore } from '../../core/sync/foundStore';
import type { ChapterFinder } from '../../app/chapterFinder';
import type { SpokenAsks } from '../../app/spokenAsks';
import { effectsOf, type Effects, type OwnSound } from '../../core/library/bookSound';
import type { Inside } from '../../app/inside';
import { withoutHidden } from '../../core/library/hidden';
import { countedOnly } from '../../core/library/tried';
import { NOTHING_NEXT, type UpNext } from '../../core/library/upNext';
import { upNextBooks as upNextOf } from '../upNext';
import type { KeepCurrent } from '../../app/keepCurrent';
import type { EdgeStore } from '../../core/sync/edgeStore';
import type { UpNextStore } from '../../core/sync/upNextStore';
import type { ReadingsStore } from '../../core/sync/readingsStore';
import { NO_READINGS, type Readings } from '../../core/library/readings';
import type { BookSound } from '../../app/bookSound';
import type { HiddenStore } from '../../core/sync/hiddenStore';
import type { TriedStore } from '../../core/sync/triedStore';
import type { SettledStore } from '../../core/sync/settledStore';
import type { KeyShare } from '../../app/keyShare';
import type { Links } from '../../app/links';
import type { CarryOn, Playing } from '../../app/carryOn';
import type { Together } from '../../app/together';
import type { SeriesBooks } from '../../app/seriesBooks';
import type { CoverImage, EditStore, PictureSize } from '../../core/sync/editStore';
import type { Adding } from '../../app/adding';
import type { Removing } from '../../app/removing';
import type { AppServices } from '../../app/services';
import type { NapOffer, Naps } from '../../app/naps';
import type { JumpOffer, Jumps } from '../../app/jumps';
import type { Stats } from '../../app/stats';
import type { SayAgain } from '../../app/sayAgain';
import type { Spoken } from '../../app/spoken';
import type { Extras } from '../../app/extras';
import type { Backups } from '../../app/backup';
import type { Reading, Unreadable } from '../../app/reading';
import type { OwnFonts } from '../../app/ownFonts';
import type { Hardcover, Status } from '../../app/hardcover';
import type { Dictionary } from '../../app/dictionary';
import type { Explain, Explaining } from '../../app/explain';
import { isHeard } from '../../core/reading/units';
import type { Voice } from '../../app/voice';
import { bookHash, parseRoute, readerHash } from '../router';
import type { ShownBooks } from '../../app/shownBooks';
import type { KnownTitle } from '../../app/progressView';
/** Plan 1.2 Task 4: components sort conflict entries through the state layer. */
export { isReset, NEVER_LISTENED, sortEntries } from '../../core/sync/records';
export { placeMs } from './place';
import { resetServiceWorker, StreamingUnavailableError } from '../../app/serviceWorker';

export { DEFAULT_SETTINGS };
export { applyTint, applyTintFromBlob, applyBookTint, applyBookTintFromBlob, DEFAULT_TINT, dominantColors, placeholderGradient } from '../theme/coverTint';

import { audioCoverId, type Backgrounds } from '../../core/library/edits';
import type { CoverLook } from '../coverLook';
import type { SignInError } from '../signInErrors';
import type { DeviceIdentity } from '../../app/device';
/** @deprecated import from `src/ui/libraryView` */
export {
  allSeriesBooks,
  bookStatusText,
  bookTotalMs,
  continueBook,
  filterBooks,
  filterSeries,
  orderedSeriesBooks,
  seriesCountText,
  seriesSummary,
  formatBytes,
  formatClock,
  sourcesFor,
  unavailableIds,
  type LibraryState,
} from '../libraryView';
/** @deprecated import from `src/app/device` */
export { defaultDeviceName, loadDeviceIdentity, setDeviceName, type DeviceIdentity } from '../../app/device';
/** @deprecated import from `src/app/lifecycle` */
export { installLifecycle, REFRESH_INTERVAL_MS, startAutoRefresh } from '../../app/lifecycle';
/** @deprecated import from `src/app/progressView` */
export { loadProgressRecords } from '../../app/progressView';
/** @deprecated import from `src/app/serviceWorker` */
export {
  ensureServiceWorker,
  STREAMING_UNAVAILABLE_MESSAGE,
  streamingAvailable,
  StreamingUnavailableError,
  SW_RELOAD_FLAG,
  SW_TIMEOUT_MS,
  waitForServiceWorker,
  type SwEnv,
} from '../../app/serviceWorker';
/** @deprecated import from `src/app/compose` */
export {
  createAutoDelete,
  isNetworkError,
  startAppWith,
  type AppDeps,
  type AppPlayer,
  type PlatformImpl,
  type StartAppOptions,
} from '../../app/compose';
/** @deprecated import from `src/app/web` */
export { startApp } from '../../app/web';

// ------------------------------------------------------------------ stores

const EMPTY_LIBRARY: Library = { rootId: '', books: {}, series: {}, top: [] };

/** All books, the hidden ones too: what plays, downloads or keeps a place needs them. */
export const library: Writable<Library> = writable(EMPTY_LIBRARY);
/** The keys of what the reader said is fine in the library check-up. */
export const settledProblems: Writable<ReadonlySet<string>> = writable(new Set<string>());
/** The ids of the books that the listener hid. */
export const hiddenBooks: Writable<ReadonlySet<string>> = writable(new Set<string>());
/** The ebooks that have an audiobook for their voice, and which: the two are one book, the ebook. */
export const pairedBooks: Writable<ReadonlyMap<string, string>> = writable(new Map<string, string>());
/** The library without them, and without the audiobooks that are the voice of an ebook: whatever lists, finds or suggests books takes this one. */
export const shownLibrary: Readable<Library> = derived([library, hiddenBooks, pairedBooks], ([$library, $hidden, $paired]) =>
  withoutHidden($library, $paired.size > 0 ? new Set([...$hidden, ...$paired.values()]) : $hidden),
);
/** What was chosen for single books: skip silence, the boost, calmer loud scenes, and the two speeds of narrated ebooks. */
export const bookSounds: Writable<Record<string, OwnSound>> = writable({});
/** The openings and credits that the player leaves out, by series or book. */
export const bookEdges: Writable<AllEdges> = writable(NO_EDGES);
/** The chapters that were found in audiobooks without any. `indexEntries` has them already. */
export const foundChapters: Writable<AllFound> = writable(NONE_FOUND);
/** What was hidden a moment ago, for the bar with Undo. */
export const justHidden: Writable<{ ids: string[]; what: string } | null> = writable(null);
/** What was done to several books a moment ago, for the bar that says so. */
export const severalDone: Writable<{ text: string; undo?: () => Promise<void> } | null> = writable(null);
export const indexEntries: Writable<Record<string, IndexEntry>> = writable({});
/** Where the listener is in each book, the tried ones too: what opens a book or keeps its place needs them. */
export const progressByBook: Writable<Record<string, ProgressRecord>> = writable({});
/** The ids of the books that are only tried. */
export const triedBooks: Writable<ReadonlySet<string>> = writable(new Set<string>());
/** The places without those: whatever lists, counts or suggests books takes this one. */
export const countedProgress: Readable<Record<string, ProgressRecord>> = derived([progressByBook, triedBooks], ([$progress, $tried]) => countedOnly($progress, $tried));
/** The "Up next" list as it is stored. */
export const upNext: Writable<UpNext> = writable(NOTHING_NEXT);
/** Its books that show, in the listener's order. */
export const upNextBooks: Readable<Book[]> = derived([shownLibrary, indexEntries, countedProgress, upNext], ([$library, $index, $progress, $upNext]) =>
  upNextOf({ library: $library, index: $index, progress: $progress }, $upNext),
);
/** When books were gone through before they were read again. */
export const readingsBefore: Writable<Readings> = writable(NO_READINGS);
/** The books that Bard downloaded by itself on this device (`app/keepCurrent.ts`). */
export const keptByItself: Writable<ReadonlySet<string>> = writable(new Set<string>());
/** Plan 1.2 Task 5 (M6): last known title per book id, for books no longer in the library. */
export const knownTitles: Writable<Record<string, KnownTitle>> = writable({});
export const downloadedIds: Writable<Set<string>> = writable(new Set());
/** Plan 1.3 Task 7: bumped whenever a bookmark is added anywhere (the tool
 * row's Mark button, a list's own add button). Lists mounted elsewhere — the
 * chapter drawer over the tool row — watch this and reload, because
 * the services keep no shared list of their own. */
export const bookmarksRev: Writable<number> = writable(0);

/** Plan 1.3 fix F5: bumped when the volume changes; the level itself is `controller.volume`. */
export const volumeRev: Writable<number> = writable(0);
/** Plan 2.3: an app in a window of its own, whose title bar the page draws. */
export const desktop: Writable<Desktop | null> = writable(null);
/** Plan 1.6 Task 4: the book in the Edit book sheet (`EditHost`), or null while it is closed. */
export const editingBookId: Writable<string | null> = writable(null);
/** The book whose details lie over the open player or reader. Anywhere else they are a page: `showDetails`. */
export const detailsOf: Writable<string | null> = writable(null);
/** Opens a book's page. Over the player and an ebook it is a sheet, so that they stay as they are. */
export function showDetails(bookId: string): void {
  const { name } = parseRoute(location.hash);
  if (name === 'player' || name === 'read') detailsOf.set(bookId);
  else location.hash = bookHash(bookId);
}
/** The book that was reset last, and its place before that, for the bar with Undo. `tried`: it was only tried. `again`: it is read again, and that reading was kept with this `until`. */
export const resetDone: Writable<{ bookId: string; title: string; place: FilePlace; finished: boolean; tried?: boolean; again?: number } | null> = writable(null);
/** The book that may be deleted from Drive, once the listener has said yes. */
export const deleteOf: Writable<string | null> = writable(null);
/** The audiobook whose text is asked about: whether it is written down, and how far. */
export const spokenOf: Writable<string | null> = writable(null);
/** The book that gets an ebook, or an audiobook, to go with it. */
export const pairingOf: Writable<string | null> = writable(null);
/** A line of an audiobook that is explained, or where the story was. Null inside: on its way. */
export const spokenExplained: Writable<{ explaining: Explaining | null; isRecap: boolean; isMissing: boolean } | null> = writable(null);
/** Plan 5: the book whose status is shown, and the status that is proposed. */
export const statusOf: Writable<{ bookId: string; status?: Status } | null> = writable(null);
/** Plan 4.1 Task 6: the ebook in the sheet that a tap opens (`EbookSheet`), or null while it is closed. */
export const shownEbook: Writable<string | null> = writable(null);
/** The place that the reader goes to once its book is open: a bookmark, or what was found there, which goes so many `units` far. */
export const markToShow: Writable<{ bookId: string; mark: Place; units?: number } | null> = writable(null);
/** Plan 4.3: the narrated ebook that was tapped for the first time (`AskHow`), or null. */
export const askedHow: Writable<string | null> = writable(null);
/** Plan 4.3: the ebook that is getting ready to be heard, or why it can't be. */
export const listenNotice: Writable<{ book: Book; what: 'getting' | Unreadable } | null> = writable(null);
export const authState: Writable<AuthState> = writable('no-credentials');
/** Signed in on Android as before Bard took keys of the listener's own there (`Auth.isOldWay`). */
export const oldSignIn: Writable<boolean> = writable(false);
export const controllerState: Writable<ControllerState | null> = writable(null);
export const settings: Writable<Settings> = writable({ ...DEFAULT_SETTINGS });
/** As one number, which is told only when it changes: the player's state changes all the time. */
const effectsBits = derived([settings, bookSounds, controllerState], ([$settings, $sounds, $st]) => {
  const { skipSilence, volumeBoost, calmLoud } = effectsOf($sounds[$st?.bookId ?? ''], $settings);
  return (skipSilence ? 1 : 0) + (volumeBoost ? 2 : 0) + (calmLoud ? 4 : 0);
});
/** Skip silence, the boost and calmer loud scenes, as the open book has them; without one, as Settings has them. */
export const effectsNow: Readable<Effects> = derived(effectsBits, (bits) => ({ skipSilence: (bits & 1) > 0, volumeBoost: (bits & 2) > 0, calmLoud: (bits & 4) > 0 }));
export const coverUrls: Writable<Record<string, string>> = writable({});
/** Plan 4.3 Task 8: the id of the cover that shows while the book is heard. */
export const heardCover = (urls: Record<string, string>, bookId: string, paired?: ReadonlyMap<string, string>): string =>
  [audioCoverId(bookId), paired?.get(bookId)].find((id) => id !== undefined && urls[id]) ?? bookId;
/** Plan 4.1 Task 5: set together with `coverUrls` when it is known, else a little later. */
export const coverLooks: Writable<Record<string, CoverLook>> = writable({});
/** The books with a background of the user's own, for Home. A new object also when a picture may be there now that wasn't. */
export const bookBackgrounds: Writable<Record<string, Backgrounds>> = writable({});
/** Plan 1.2 Task 13: the last failed sign-in, shown on Setup step 2 until Sign in is pressed again. */
export const signInError: Writable<SignInError | null> = writable(null);

export const downloadStates: Writable<Record<string, DownloadStatus>> = writable({});
/**
 * Plan 1.1 Task 2: whether the last library refresh reached Drive. The
 * cached library stays on screen either way; screens use this to explain
 * why nothing new appears.
 */
/** Plan 1.2 Task 8: 'refreshing' while startup's network work runs. */
export type LibraryStatus = 'ok' | 'refreshing' | 'offline' | 'error';
export const libraryStatus: Writable<LibraryStatus> = writable('ok');
/** Plan 4.1: the library folders that the last refresh couldn't read, by id. Their books stay listed. */
export const folderProblems: Writable<Record<string, FolderProblem>> = writable({});

/** Plan 4.1 Task 7: the library folders whose books are being fetched, by id, with how many folders were listed so far. */
export const folderScans: Writable<Record<string, number>> = writable({});
/** The names that the library folders had when they were picked on this device, by id: some may never answer. */
export const folderNames: Writable<Record<string, string>> = writable({});

export interface LibraryFolder {
  id: string;
  name: string;
  /** Missing for one that was never read. */
  root?: LibraryRoot;
}
/** The chosen library folders, in their order. */
export const libraryFolders: Readable<LibraryFolder[]> = derived(
  [settings, library, folderNames],
  ([$settings, { roots = [] }, $names]) => {
    const chosen = rootIdsOf($settings);
    return (chosen.length > 0 ? chosen : roots.map((r) => r.id)).map((id) => {
      const root = roots.find((r) => r.id === id);
      return { id, name: root?.name ?? $names[id] ?? 'A folder in Google Drive', root };
    });
  },
);

/** Whether a library folder is chosen, also one that couldn't be read yet. */
export const hasLibraryFolder: Readable<boolean> = derived(
  [library, settings],
  ([$library, $settings]) => !!$library.rootId || rootIdsOf($settings).length > 0,
);

/**
 * The pending "which position?" decision (another device moved the position,
 * or two positions conflict). Plan 1.2 Task 2: owned by
 * `controller.decision`; this store only mirrors it (fed by the composition
 * root, like `controllerState`), so nothing in the UI raises or clears it —
 * `ConflictHost` answers through `controller.choose`.
 */
export type { PendingOpenResult };
export const openResult: Writable<PendingOpenResult | null> = writable(null);

/**
 * Plan 1.5 Task 3: the last move Bard made by itself, for the "Moved to …"
 * bar. Mirrors `controller.moved`, as `openResult` mirrors the decision; the
 * bar answers through `services.undoMove` and `dismissMove`.
 */
export const positionMove: Writable<PositionMove | null> = writable(null);

/** Plan 3.1 Task 11: what a platform has. The screens show nothing of what it lacks. */
export interface PlatformFeatures {
  /** Books can be kept on the device. */
  downloads: boolean;
  /** Plan 4.5: an ebook's narration too. */
  ebookSound: boolean;
  /** The player gives something to draw the sound wave from. */
  wave: boolean;
  /** Another part of Bard plays, which has settings for calls and headphones. */
  phoneSettings: boolean;
  /** Plan 2.1: Bard is an app on a computer. */
  desktop?: boolean;
}
export const WEB_FEATURES: PlatformFeatures = { downloads: true, ebookSound: false, wave: true, phoneSettings: false };
const ANDROID_FEATURES: PlatformFeatures = { downloads: true, ebookSound: true, wave: false, phoneSettings: true };
const WINDOWS_FEATURES: PlatformFeatures = { ...WEB_FEATURES, ebookSound: true, desktop: true };
/** Set by the composition root. Before that by the build, so that nothing shows for a moment that then goes. */
export const platformHas: Writable<PlatformFeatures> = writable(
  import.meta.env.MODE.startsWith('android') ? ANDROID_FEATURES : import.meta.env.MODE.startsWith('windows') ? WINDOWS_FEATURES : WEB_FEATURES,
);

// Plan 3.1 Task 11: what can go wrong where another part of Bard plays. `PhoneNotices` says it.
/** Why the player stopped by itself; null once it plays on, or was told to. */
export const playerTrouble: Writable<PlayerTrouble | null> = writable(null);
/** The place does not come back from the player, so no book can be opened. `disk`: this phone can't store or read it. */
export const placeAway: Writable<'late' | 'disk' | null> = writable(null);
/**
 * The place is back, but the player doesn't confirm that it gave it. Books play, and places are stored here; to the
 * other devices they go only once it does. `disk`: it can't store that.
 */
export const placeHeld: Writable<'late' | 'disk' | null> = writable(null);
/** The last place in the open book could not be stored on this device. */
export const placeUnsaved: Writable<boolean> = writable(false);
/** The last book the listener opened, when that failed. `unsavedIn`: because the place in the open book, of that title, can't be stored. */
export const openFailed: Writable<{ book: Book; unsavedIn?: string } | null> = writable(null);
export const signOutState: Writable<'idle' | 'busy' | 'failed'> = writable('idle');
/** Play was asked for, but nothing is heard; null again in a pause. */
export const silence: Writable<Silence | null> = writable(null);
/** Plan 3.2: what the sleep timer has since a shake just now. The player says it and takes it away. */
export const sleepExtended: Writable<number | null> = writable(null);
/** Plan 6.2: the way back after the sleep timer ran out. */
export const napOffer: Writable<NapOffer | null> = writable(null);
/** The way back after a jump in the open book. */
export const jumpOffer: Writable<JumpOffer | null> = writable(null);
/** So long nothing is said of that: a start or a seek is no silence. */
const SILENCE_SHOWS_MS = 600;
/** What to show in place of a chapter while Play has brought no sound; empty otherwise. */
export const silenceText: Readable<string> = derived(
  silence,
  (why, set) => {
    if (!why) return set('');
    const timer = setTimeout(() => set(why === 'held' ? 'Another app has the sound' : 'Waiting for sound…'), SILENCE_SHOWS_MS);
    return () => clearTimeout(timer);
  },
  '',
);

// ------------------------------------------------------------------ app context

export interface AppContext {
  local: KeyValueStore;
  auth: Auth;
  drive: DriveClient;
  remote: AppDataStore;
  scanner: LibraryScanner;
  index: LibraryIndex;
  covers: CoverCache;
  sync: SyncEngine;
  downloads: Downloads;
  controller: PlayerController;
  /** Plan 4.2: the ebook that is open for reading. */
  reading: Reading;
  /** Plan 4.3.1: the reader's own font files. */
  fonts?: OwnFonts;
  /** Plan 4.4: what words mean. */
  dictionary?: Dictionary;
  /** Plan 8: what a sentence means, by the reader's own key for Gemini or Claude. */
  explain?: Explain;
  /** Plan 5: the books at hardcover.app. */
  hardcover?: Hardcover;
  /** Plan 5: only in an app: a picture that its site gives to no other page. */
  nativePicture?: typeof fetch;
  /** Plan 4.3: the narration of the ebook that is open for reading. */
  voice: Voice;
  /** Plan 6.2: the way back after the sleep timer ran out. */
  naps: Naps;
  /** The way back after a jump in the open book. */
  jumps: Jumps;
  /** Plan 9: what is listened to and read. */
  stats: Stats;
  /** Plan 6.3: a sentence of a narrated ebook, once more. */
  sayAgain: SayAgain;
  /** The text of audiobooks. */
  spoken: Spoken;
  /** Whether the scenes of the audiobook in the player are known. */
  scenes: Readable<boolean>;
  spokenAsks: SpokenAsks;
  chapterFinder: ChapterFinder;
  foundStore: FoundStore;
  /** Plan 6.4: maps and booklets beside an audiobook. */
  extras: Extras;
  /** Plan 6.4: only on Android, whose web view shows no PDF. */
  readPdf?: (file: Blob) => Promise<PdfPages>;
  /** New books, from this device to Drive. */
  adding?: Adding;
  /** A book's own files, from Drive to its trash. */
  removing?: Removing;
  /** Only where other apps, or the window, bring files (Android). */
  sharedFiles?: SharedFiles;
  /** Everything of the listener's in one file, and back. */
  backups?: Backups;
  /** Plan 3.1: only where another part of Bard plays while it is off screen (Android). */
  handover?: Handover;
  /** Plan 3.1: only on Android. */
  backButton?: BackButton;
  /** Plan 4.5: only on Android, for the reader and the e-ink mode: the rest of Bard is dark. */
  systemBarsOver?: SystemBarsOver;
  /** Plan 4b: only on Android. */
  pageKeys?: PageKeys;
  /** Plan 4b: only on Android: who made this device. */
  maker?: () => Promise<string>;
  /** Only on Android: a web page in a panel over the lower part of the screen. Rejects without a browser. */
  searchOver?: (url: string, dark: boolean) => Promise<void>;
  hideSystemBars?: HideSystemBars;
  /** Only on Android: how bright the screen is. */
  screenLight?: ScreenLight;
  /** Plan 3.3: only on Android. */
  outsideTaps?: OutsideTaps;
  /** Only on Android. */
  putLastBooks?: PutLastBooks;
  addPlayButton?: AddPlayButton;
  /** Only on Android: reading along with a paired phone. */
  phone?: PhoneLink;
  /** Only on Android: a watch as a remote. */
  watch?: WatchLink;
  /** Only on Android: commands by voice. */
  voiceCommands?: VoiceLink;
  /** The listener's other devices. Absent where the browser can't talk to them. */
  links?: Links;
  linkPermission?: LinkParts['permission'];
  /** What plays on one of them, here. */
  carryOn?: CarryOn;
  /** What another linked device plays, here as well and in step. */
  together?: Together;
  /** Keys from one of them for another. */
  keyShare?: KeyShare;
  /** This screen goes along with what plays there: the page of an ebook, or the screen of `SecondScreen.svelte`. */
  showHere?(playing: Playing): void;
  /** Its chapters and lengths, read from its files where this device doesn't know them yet. */
  learnBook?(bookId: string): Promise<void>;
  /** Only in an app of its own (Android, Windows). */
  appUpdates?: AppUpdates;
  /** Plan 2.1: only on Windows. */
  desktop?: Desktop;
  /** Plan 1.5 Task 4: the player screen owns one while it is open. */
  createScreenLock?: (opts: { onRefused: () => void }) => ScreenLock;
  /** Plan 1.6 Task 4: makes a cover of a chosen image. Rejects when it can't be opened. */
  prepareCover(file: Blob, size?: PictureSize): Promise<CoverImage>;
  /** The ids of the chosen library folders; none on first run. */
  getRootIds(): string[];
  /** The first library folder, or null on first run. */
  getRootId(): string | null;
  /** Setup's choice: it becomes the first library folder, in place of the one that was; the rest stay. */
  setRootId(id: string, name?: string): Promise<void>;
  /** Applies the list at once, then stores it. Never empty. `picked`: the name of a new one, to go by until it is read. */
  setRootIds(ids: string[], picked?: Record<string, string>): Promise<void>;
  /**
   * Applies and stores a settings change. Until a remote read has succeeded
   * this session, the change stays local (as a pending diff) so cached or
   * default values can never overwrite Drive (plan 1.1 Task 9, #24).
   */
  persistSettings(next: Settings): Promise<void>;
  /** Reads Drive's settings, applies pending local changes over them, and writes once. */
  syncSettings(): Promise<void>;
  /** Resolves to the library as it shows. `localOnly` (plan 1.2 Task 8): use the cached overrides, no Drive read. */
  buildFromTrees(trees: DriveNode[], opts?: { localOnly?: boolean; old?: string[] }): Promise<Library>;
  /** Builds the library from the cached trees of the chosen folders; false when nothing is cached. */
  loadCachedLibrary(opts?: { localOnly?: boolean }): Promise<boolean>;
  /**
   * Refreshes the cached trees and scans folders that have none (A4); primes covers when changed.
   * `onProgress` counts the folders listed by scans.
   */
  refreshLibrary(onProgress?: (foldersDone: number) => void): Promise<boolean>;
  /**
   * Opens a book in the player; an ebook for its narration. `toLook`: only to look at it, so a book that is open stays as
   * it is, and Drive is not asked. `at`: at this place, which the ebook's reader has, without asking Drive.
   */
  openBook(book: Book, opts?: { toLook?: boolean; at?: Place }): Promise<ControllerOpenResult>;
  /** Something else was tapped: a book that is still on its way to the player does not come to it. */
  dropOpening(): void;
  /** A8: ensure index entries + covers, continue-book first, concurrency 2. */
  primeCovers(): void;
  loadProgress(): Promise<void>;
  /**
   * Plan 1.1 Task 4: flushes queued sync writes, serialized — one flush in
   * flight; a request during a flush runs one more afterwards.
   */
  requestFlush(): Promise<void>;
  /** Plan 1.6 Task 3: the book edits, and the books with and without them. */
  edits: EditStore;
  inside: Inside;
  hidden: HiddenStore;
  tried: TriedStore;
  /** What is fine in the library check-up, whatever Bard finds. */
  settled: SettledStore;
  seriesBooks?: SeriesBooks;
  upNext: UpNextStore;
  readings: ReadingsStore;
  keepCurrent: KeepCurrent;
  sound: BookSound;
  edges: EdgeStore;
  /** Audiobooks with the ebooks of the same books. */
  pairing: Pairing;
  books: ShownBooks;
  /** Reads this device's edits and shows them. Rejects when storage fails. */
  loadEdits(): Promise<void>;
  /**
   * Exchanges the edits, the hidden and the tried books, what books sound like, their openings, the "Up next" list and the earlier readings with Drive, if signed in. Never rejects. Don't wait
   * for it: it lasts as long as its uploads.
   */
  syncEdits(): Promise<void>;
  /**
   * Plan 1.2 Task 8: startup resolves once local state is shown; the SW
   * wait, index/progress loads and the Drive refresh run after. This is
   * that work (tests await it).
   */
  startupNetwork(): Promise<void>;
  /** Plan 1.2 Task 4: every user action a component starts goes through these. */
  services: AppServices;
  /**
   * Settles once startup has decided the service worker (final review):
   * `openBook` waits for it, so an early tap never gets an un-served URL.
   */
  serviceWorkerDecided: Promise<void>;
  /** Plan 1.2 Task 13: this device's identity (the sync engine shares the object). */
  device: DeviceIdentity;
}

let appContext: AppContext | null = null;
/** Release functions for the subscriptions/intervals a boot attached (test isolation). */
const disposers = new Map<string, () => void>();

export function getAppContext(): AppContext | null {
  return appContext;
}

/** Composition root only: publishes the booted context. */
export function setAppContext(ctx: AppContext): void {
  appContext = ctx;
}

/**
 * Composition root only: registers the release function for one named wiring
 * (`conflict`, `settings`, `change`, `lifecycle`, `autoRefresh`), releasing
 * the one a previous boot registered under the same name.
 */
export function replaceDisposer(key: string, dispose: () => void): void {
  disposers.get(key)?.();
  disposers.set(key, dispose);
}

/**
 * Test hook (plan 1.1 Task 0): drop the singleton and release the
 * subscriptions/intervals the previous boot attached to module-level stores,
 * so the next `startAppWith()` rebuilds the graph from scratch.
 */
export function resetAppContext(): void {
  appContext = null;
  resetServiceWorker();
  for (const dispose of disposers.values()) dispose();
  disposers.clear();
}

/** Whether this book is open, with its place. */
export function isReady(book: Book): boolean {
  const state = get(controllerState);
  return state?.bookId === book.id && !state.awaitingDecision;
}

type As = 'read' | 'listen';
const usedKey = (bookId: string): string => `used-as/${bookId}`;

/** Plan 4.3: for the next tap on it, on this device. */
export function noteUse(ctx: Pick<AppContext, 'local'>, bookId: string, as: As): void {
  void ctx.local.set(usedKey(bookId), as).catch(() => {});
}

/** As it was last used here, else as its place was made elsewhere. Null: nobody knows. */
export async function lastUsed(ctx: AppContext, bookId: string): Promise<As | null> {
  const used = await ctx.local.get<unknown>(usedKey(bookId)).catch(() => undefined);
  if (used === 'read' || used === 'listen') return used;
  const record = get(progressByBook)[bookId];
  if (!record?.partFileId) return null;
  return isHeard({ partFileId: record.partFileId }) ? 'listen' : 'read';
}

/** Counts the calls of `openAndShow`: the last one is what the listener wants to see. */
let lastTap = 0;

/**
 * Opens a book from any tile (cover grid, Continue hero), plays it and goes to
 * the player. `plays: false` only shows it, for Android's widget: a book that
 * plays goes on. Other-device / conflict results raise the modal prompt; when
 * no service worker can serve audio the user stays put — the banner says why.
 * An ebook opens for reading; where that can't be, its sheet says why.
 * `at`: goes on from this place of an audiobook or a narration, as from a bookmark in the player.
 */
export async function openAndShow(book: Book, { plays = true, as = undefined as As | undefined, at = undefined as Place | undefined } = {}): Promise<void> {
  const tap = ++lastTap;
  const ctx = getAppContext();
  listenNotice.set(null);
  const wasThere = !!get(library).books[book.id];
  /** Its library folder was removed while it was opening: there is nothing to play or show. */
  const isGone = () => wasThere && !get(library).books[book.id];
  if (isEbook(book)) {
    const entry = get(indexEntries)[book.id];
    if (!ctx || entry?.ebook?.locked) {
      ctx?.dropOpening();
      return shownEbook.set(book.id);
    }
    const how = as ?? (await lastUsed(ctx, book.id)) ?? (entry?.ebook?.narrated ? null : 'read');
    if (tap !== lastTap) return;
    if (how !== 'listen') {
      ctx.dropOpening();
      if (how === null) askedHow.set(book.id);
      else location.hash = readerHash(book.id);
      return;
    }
    listenNotice.set({ book, what: 'getting' });
  }
  if (ctx) {
    // Whoever goes to another screen while the book loads stays there.
    const from = location.hash;
    let left = false;
    const onHashChange = (e: HashChangeEvent): void => {
      // The late notice of a change made before this names the same address.
      if (new URL(e.newURL).hash !== from) left = true;
    };
    window.addEventListener('hashchange', onHashChange);
    try {
      // The controller raises any prompt itself (plan 1.2 Task 2).
      const result = await ctx.openBook(book, { toLook: !plays });
      // C1: a later tap overtook this open; that tap navigates.
      if (result.kind === 'superseded' || tap !== lastTap || isGone()) return;
      if (at && isReady(book)) {
        await ctx.jumps.by(() => ctx.controller.seekPlace(at));
        if (tap !== lastTap || isGone()) return;
      }
      if (plays) void ctx.controller.playOpened(book.id);
      if (isEbook(book)) noteUse(ctx, book.id, 'listen');
    } catch (err) {
      if (err instanceof StreamingUnavailableError) return;
      if (err instanceof Error && 'why' in err && tap === lastTap && isEbook(book)) {
        return listenNotice.set({ book, what: err.why as Unreadable });
      }
      // Plan 3.1: said where the listener is, unless the book is there after all.
      if ((ctx.handover || err instanceof PlaceNotSavedError) && !isReady(book)) return;
      // Other failures: the player screen shows its empty/error state.
    } finally {
      window.removeEventListener('hashchange', onHashChange);
      if (tap === lastTap) listenNotice.update((n) => (n?.what === 'getting' ? null : n));
    }
    if (tap !== lastTap || left || isGone() || location.hash !== from) return;
  }
  location.hash = '#/player';
}

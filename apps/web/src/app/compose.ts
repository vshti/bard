/**
 * Composition root (plan 1.2 Task 0, split out of `ui/stores/app.ts`).
 *
 * `bootstrap()` builds the dependency graph (auth → drive →
 * sync/index/scanner/covers/downloads → controller) from a `PlatformImpl`
 * and pushes results into the stores. `startAppWith()` boots once and primes
 * what the first screen needs. Every platform passes its own implementations:
 * the web's are `webPlatform` (`./web`).
 */
import { EbookDownloads } from './ebookDownloads';
import { createReading } from './reading';
import { createDictionary } from './dictionary';
import { createExplain } from './explain';
import { createHardcover } from './hardcover';
import { createExtras } from './extras';
import { createBackups } from './backup';
import { createNaps, type NapElsewhere } from './naps';
import { dueBedtime, endOfNight, isNight } from './bedtime';
import { bedtime, bedtimeOffUntil, sleepAtScene, soundDelay, voicePhone } from '../ui/stores/playerPrefs';
import { createJumps } from './jumps';
import { createAdding } from './adding';
import { createRemoving } from './removing';
import { createStats, type HeardElsewhere } from './stats';
import { takeMarks, type MarksElsewhere } from './marksElsewhere';
import { createSayAgain } from './sayAgain';
import { listenedAtOf } from '../core/sync/records';
import { createSpoken } from './spoken';
import type { EbookContents } from '../core/spoken/headings';
import { createSpokenAsks } from './spokenAsks';
import { createChapterFinder } from './chapterFinder';
import { FoundStore } from '../core/sync/foundStore';
import { NONE_FOUND } from '../core/library/foundChapters';
import { chapterBody, plainText } from '../core/reading/bookText';
import { isSameTitle } from '../core/spoken/ebook';
import { createOwnFonts } from './ownFonts';
import { createServices, type AppServices } from './services';
import { derived, get } from 'svelte/store';
import { isEbook, type Book, type DriveNode, type EpubFile, type Library, type Overrides } from '../core/types';
import { DEFAULT_SETTINGS, loadOverrides, type Settings } from '../core/sync/settingsStore';
import { buildLibraryOf } from '../core/library/classify';
import { CoverCache } from '../core/library/covers';
import { HARDCOVER_CLIENT_ID } from '../core/hardcover/app';
import { hasOwnNames, LibraryIndex, needsMeasuring, needsReading } from '../core/library/index';
import { isUneven } from '../core/media/uneven';
import { rootIdsOf, withRoots } from '../core/library/roots';
import { LibraryScanner, NothingReadError, type ScanResult } from '../core/library/scan';
import { AuthExpiredError, DriveClient } from '../core/drive/driveClient';
import { PlaceNotSavedError, PlayerController, type ControllerOpenResult, type FreshParts } from '../core/player/controller';
import { EditStore, type CoverImage, type PictureSize } from '../core/sync/editStore';
import type { AudioFile } from '../core/reading/narration';
import { partsOfEntry } from '../core/sync/place';
import { SyncEngine, driveAppDataStore } from '../core/sync/syncEngine';
import type {
  Auth,
  BackButton,
  Desktop,
  Scribe,
  PageKeys,
  SystemBarsOver,
  HideSystemBars,
  ScreenLight,
  Downloads,
  FileSinkFactory,
  Handover,
  KeyValueStore,
  PlatformPlayer,
  PlaySource,
  ScreenLock,
  AddPlayButton,
  PhoneLink,
  WatchLink,
  VoiceLink,
  LinkParts,
  AppUpdates,
  PutLastBooks,
  SharedFiles,
  OutsideTaps,
  PdfPages,
  SecretStore,
  ClipPlayer,
} from '../platform/types';
import { continueBook, narrationSources, progressOf, sourcesFor } from '../ui/libraryView';
import {
  authState,
  oldSignIn,
  desktop,
  signInError,
  bookmarksRev,
  controllerState,
  downloadStates,
  downloadedIds,
  folderNames,
  folderProblems,
  folderScans,
  getAppContext,
  bookBackgrounds,
  hiddenBooks,
  triedBooks,
  countedProgress,
  settledProblems,
  upNext as upNextList,
  bookEdges,
  pairedBooks,
  foundChapters,
  readingsBefore,
  resetDone,
  bookSounds,
  effectsNow,
  indexEntries,
  justHidden,
  isReady,
  lastUsed,
  library,
  shownLibrary,
  libraryStatus,
  jumpOffer,
  napOffer,
  openFailed,
  openResult,
  placeAway,
  placeUnsaved,
  playerTrouble,
  positionMove,
  platformHas,
  progressByBook,
  replaceDisposer,
  setAppContext,
  settings,
  silence,
  sleepExtended,
  type AppContext,
} from '../ui/stores/app';
import { audioCoverId, backgroundsOf, coverOwner } from '../core/library/edits';
import { coverLook, squareCover } from '../ui/coverLook';
import { describeSignInError } from '../ui/signInErrors';
import { loadDeviceIdentity } from './device';
import { installLifecycle, recheckOpenBook, startAutoRefresh } from './lifecycle';
import { loadCachedProgressView, loadProgressView, type KnownTitle } from './progressView';
import { runPool } from './pool';
import { createOpenings } from './openings';
import { createInside } from './inside';
import { HiddenStore } from '../core/sync/hiddenStore';
import { TriedStore } from '../core/sync/triedStore';
import { SettledStore } from '../core/sync/settledStore';
import { createSeriesBooks } from './seriesBooks';
import { UpNextStore } from '../core/sync/upNextStore';
import { ReadingsStore } from '../core/sync/readingsStore';
import { NO_READINGS } from '../core/library/readings';
import { dropUpNext, NOTHING_NEXT } from '../core/library/upNext';
import { createKeepCurrent } from './keepCurrent';
import { EdgeStore } from '../core/sync/edgeStore';
import { edgesOf, NO_EDGES } from '../core/library/edges';
import { PairStore } from '../core/sync/pairStore';
import { NO_PAIRS, type AllPairs } from '../core/pairing/pairs';
import { createPairing } from './pairing';
import { SoundStore } from '../core/sync/soundStore';
import type { Effects } from '../core/library/bookSound';
import { createBookSound } from './bookSound';
import { createShownBooks, type ShownBooks } from './shownBooks';
import { inTime } from '../core/drive/timeLimit';
import { createFollowing } from './following';
import { createVoiceSource } from './voiceSource';
import { nameOfDevice } from '../ui/linked';
import { readerHash, screenHash } from '../ui/router';
import { cardBox, createLinks } from './links';
import { createCarryOn } from './carryOn';
import { createKeyShare, SHARED_KEYS } from './keyShare';
import { createTeller } from './teller';
import { createTogether } from './together';
import type { CardBox } from '../core/link/meeting';
import { eInk } from '../ui/stores/eInk';
import { createVoice, heldPage, takeHeldPage } from './voice';
import { ensureServiceWorker, streamingAvailable, StreamingUnavailableError, type SwResult } from './serviceWorker';
import { createSettingsSync, OVERRIDES_KEY, SETTINGS_KEY } from './settingsSync';

/** So long a page waits for the place that was heard with Bard off the screen. */
const PLACE_BACK_MS = 3000;

/** So long a restored backup may take to show. The rest comes by itself. */
const SHOW_MS = 30_000;

/** Player surface `bootstrap()` needs: platform player + effect toggles. */
export type AppPlayer = PlatformPlayer & {
  setEffects?: (e: Effects) => void;
};

/**
 * The platform-specific pieces of the graph. Everything else (Drive, sync,
 * library, controller) is shared core.
 */
export interface PlatformImpl {
  createStore(): KeyValueStore;
  createAuth(opts: { redirectUri: string; fetchFn?: typeof fetch; navigate?: (url: string) => void }): Auth;
  /** Plan 8: where this device keeps the reader's keys for Gemini and Claude, both in this one secret. */
  geminiKey(): SecretStore;
  createDownloads(drive: DriveClient, fileSinks?: FileSinkFactory): Downloads;
  createPlayer(): AppPlayer;
  /** Plan 6.3: for one sentence at a time, beside the player. */
  createClips(): ClipPlayer;
  /** True where audio URLs are served by a service worker, which a book then waits for. */
  usesServiceWorker: boolean;
  /** Plan 1.5 Task 4: keeps the screen on; without it the player has no such button. */
  createScreenLock?(opts: { onRefused: () => void }): ScreenLock;
  /** Plan 1.6 Task 4: makes a cover of a chosen image. Rejects when it can't be opened. */
  prepareCover(file: Blob, size?: PictureSize): Promise<CoverImage>;
  /** Play sources for a book (default: `/stream/…` or `/local/…` through the service worker). */
  sourcesFor?(book: Book, downloaded: boolean): PlaySource[];
  /** Plan 4.3: the same for the sound inside an ebook. */
  narrationSources?(epub: EpubFile, audio: AudioFile[]): PlaySource[];
  /** Plan 3.1: where another part of Bard plays and keeps the place while Bard is off screen. */
  createHandover?(ctx: AppContext): Handover;
  /** Plan 6.2: where another part of Bard has a sleep timer too. */
  naps?: NapElsewhere;
  /** Plan 9: where another part of Bard plays, and counts, while Bard is off the screen. */
  heard?: HeardElsewhere;
  /** Only on Android: bookmarks that were set without a page. */
  marks?: MarksElsewhere;
  /** Where the cover goes as it is, and the lock screen's square is made there: the widget has the cover's own shape. */
  makesSquareCover?: boolean;
  /** Plan 6.4: only where no page can show a PDF by itself (Android). */
  readPdf?: (file: Blob) => Promise<PdfPages>;
  /** Plan 3.1: only on Android. */
  backButton?: BackButton;
  /** Plan 4.5: only on Android. */
  systemBarsOver?: SystemBarsOver;
  /** Plan 4b: only on Android. */
  pageKeys?: PageKeys;
  /** Plan 4b: only on Android: who made this device. */
  maker?: () => Promise<string>;
  /** Only on Android: a web page in a panel over the lower part of the screen. */
  searchOver?: (url: string, dark: boolean) => Promise<void>;
  hideSystemBars?: HideSystemBars;
  /** Only on Android: how bright the screen is. */
  screenLight?: ScreenLight;
  /** Plan 5: only in an app: a picture that its site gives to no other page. */
  nativePicture?: typeof fetch;
  /** Plan 3.3: only on Android. */
  outsideTaps?: OutsideTaps;
  /** Only on Android. */
  putLastBooks?: PutLastBooks;
  /** Only on Android: what other apps share with Bard. */
  sharedFiles?: SharedFiles;
  addPlayButton?: AddPlayButton;
  /** Only on Android. */
  phone?: PhoneLink;
  /** Only on Android. */
  watch?: WatchLink;
  /** Only on Android. */
  voiceCommands?: VoiceLink;
  /** Absent where the browser can't talk to other devices. */
  links?: LinkParts;
  /** Only in an app of its own (Android, Windows). */
  appUpdates?: AppUpdates;
  /** Plan 2.1: only on Windows. */
  desktop?: Desktop;
  /** In the apps for Windows and Android: writes down what is said in an audiobook. */
  scribe?: Scribe;
  /** It does what other devices ask for: the text of an audiobook (`spokenAsks.ts`). */
  answersAsks?: true;
  /** Gives the listener a file to keep, where they choose. False: they chose nothing. */
  saveFile: (name: string, file: Blob) => Promise<boolean>;
}

/**
 * Optional dependency overrides for `bootstrap()` (plan 1.1 Task 0). The
 * integration harness injects fakes here; production passes nothing and gets
 * the platform's implementations.
 */
export interface AppDeps {
  /** Network for DriveClient + auth (default: global `fetch`). */
  fetchFn?: typeof fetch;
  /** Local key-value store (default: `platform.createStore()`). */
  kv?: KeyValueStore;
  /** Filesystem for downloads (default: the platform's). */
  fileSinks?: FileSinkFactory;
  /** Audio engine (default: `platform.createPlayer()`). */
  player?: AppPlayer;
  /** Where `auth.signIn()` sends the browser (default: `location.assign`). */
  navigate?: (url: string) => void;
  /** Plan 5: the network for hardcover.app (default: the browser's `fetch`). */
  hardcoverFetch?: typeof fetch;
  /** Plan 8: the network for Gemini and Claude (default: the browser's `fetch`). */
  aiFetch?: typeof fetch;
  /** Where linked devices find each other (default: Drive's hidden folder). */
  cards?: CardBox;
  /** Clock for sync record timestamps (default: system clock). */
  now?: () => Date;
}

export interface StartAppOptions {
  deps?: AppDeps;
  platform: PlatformImpl;
  /** OAuth callback URL to exchange during boot (default: `location`'s `?code=`). */
  callbackUrl?: string;
  /** Replaces `ensureServiceWorker()` (the tests have no service worker). */
  awaitReady?: () => Promise<SwResult | void>;
}

export { runPool } from './pool';

const FOLDER_NAMES_KEY = 'library-folder-names';

/**
 * The books in the library now, with their best title (M6's `lastTitle`).
 * An ebook's is the one it has in the library. Without edits: `ShownBooks`
 * lays those over what is remembered, so they can still change, or be reset,
 * once the book has gone.
 */
function currentTitles(books: ShownBooks): Record<string, KnownTitle> {
  const current: Record<string, KnownTitle> = {};
  for (const b of Object.values(books.unedited()?.books ?? {})) {
    const meta = books.rawEntry(b.id)?.meta;
    current[b.id] = { title: (!isEbook(b) && meta?.title) || b.title, ...(meta?.author ? { author: meta.author } : {}) };
  }
  return current;
}

/**
 * A13 glue (Task 17): when the "delete downloads when finished" setting is
 * on, a book the controller marks finished loses its download.
 */
export function createAutoDelete(deps: {
  autoDelete: () => boolean;
  remove: (bookId: string) => Promise<unknown>;
}): (bookId: string) => void {
  return (bookId) => {
    if (deps.autoDelete()) void deps.remove(bookId).catch(() => {});
  };
}

/** `fetch` rejects with a TypeError when the network is unreachable. */
export function isNetworkError(e: unknown): boolean {
  return e instanceof TypeError || (typeof navigator !== 'undefined' && navigator.onLine === false);
}

async function bootstrap(deps: AppDeps, platform: PlatformImpl): Promise<AppContext> {
  const local = deps.kv ?? platform.createStore();
  const auth = platform.createAuth({
    redirectUri: `${location.origin}${import.meta.env.BASE_URL}`,
    fetchFn: deps.fetchFn,
    navigate: deps.navigate,
  });
  // Plan 1.2 Task 8: the auth state comes from the local token store before
  // the first screen (it used to settle as a side effect of the settings read).
  await auth.reload().catch(() => {});
  const drive = new DriveClient(auth, deps.fetchFn);
  const remote = driveAppDataStore(drive);
  const device = await loadDeviceIdentity(local);
  /** The folders last known, for settings that name none. */
  let lastRootIds = await local.get<string>('library-root').then((id) => (id ? [id] : []));
  const sync = new SyncEngine(remote, local, device, deps.now, (bookId) => {
    const entry = books.rawEntry(bookId);
    return entry?.ebook ? ctx.reading.partsOf(bookId) : entry && partsOfEntry(entry);
  });
  const scanner = new LibraryScanner(drive, local);
  const index = new LibraryIndex(remote, local, drive);
  const covers = new CoverCache(drive, remote, local);
  const downloads = new EbookDownloads(platform.createDownloads(drive, deps.fileSinks), {
    local,
    reading: () => ctx.reading,
    byHand: (bookId, what) => keepCurrent.byHand(bookId, what),
    paired: pairedBooks,
  });
  replaceDisposer('ebookDownloads', () => downloads.stopAll());
  const keepCurrent = createKeepCurrent({
    local,
    downloads,
    statusOf: (bookId) => ctx.hardcover?.stateOf(get(ctx.hardcover.links)[bookId], get(countedProgress)[bookId]).shelf?.status,
    isRead: async (bookId) => (await lastUsed(ctx, bookId)) === 'read',
    isOpen: (bookId) => controller.currentBookId === bookId || ctx.reading.isOpen(bookId),
    byDevice: !!platform.createHandover,
    now: () => (deps.now?.() ?? new Date()).getTime(),
  });
  replaceDisposer('keepCurrent', keepCurrent.stop);
  const edits = new EditStore({ remote, local, now: deps.now });
  const hidden = new HiddenStore({ remote, local, now: deps.now });
  const tried = new TriedStore({ remote, local, now: deps.now });
  triedBooks.set(new Set());
  replaceDisposer('tried', tried.onChange((ids) => triedBooks.set(ids)));
  const upNext = new UpNextStore({ remote, local, now: deps.now });
  replaceDisposer('upNext', upNext.watch((all) => upNextList.set(all)));
  upNextList.set(NOTHING_NEXT);
  const readings = new ReadingsStore({ remote, local, now: deps.now });
  replaceDisposer('readings', readings.watch((all) => readingsBefore.set(all)));
  readingsBefore.set(NO_READINGS);
  hiddenBooks.set(new Set());
  justHidden.set(null);
  const settled = new SettledStore({ remote, local, now: deps.now });
  settledProblems.set(new Set());
  replaceDisposer('settled', settled.onChange((keys) => settledProblems.set(keys)));
  replaceDisposer('hidden', hidden.onChange((ids) => hiddenBooks.set(ids)));
  const sounds = new SoundStore({ remote, local, now: deps.now });
  bookSounds.set({});
  const sound = createBookSound({
    store: sounds,
    onChange: (all) => {
      bookSounds.set(all);
      // Chosen on another device. What plays goes on as it is.
      const { currentBookId: bookId } = controller;
      const own = bookId === null ? null : sound.speedOf(bookId);
      const st = get(controllerState);
      if (own !== null && st?.bookId === bookId && !st.playing && st.speed !== own) controller.setSpeed(own);
    },
    send: () => {
      if (auth.state() === 'signed-in') void sounds.sync();
    },
  });
  replaceDisposer('sound', sound.stop);
  const edges = new EdgeStore({ remote, local, now: deps.now });
  bookEdges.set(NO_EDGES);
  replaceDisposer('edges', edges.watch((all) => bookEdges.set(all)));
  const pairStore = new PairStore({ remote, local, now: deps.now });
  let pairs: AllPairs = NO_PAIRS;
  pairedBooks.set(new Map());
  replaceDisposer('pairs', pairStore.watch((all) => (pairs = all)));
  const foundStore = new FoundStore({ remote, local, now: deps.now });
  foundChapters.set(NONE_FOUND);
  const settingsSync = createSettingsSync({ remote, local, settings });

  const player: AppPlayer = deps.player ?? platform.createPlayer();
  const clock = (): Date => deps.now?.() ?? new Date();
  const controller = new PlayerController({
    player,
    sync,
    settings: () => get(settings),
    sourcesFor: (bookId, entry) => {
      const book = get(library).books[bookId];
      if (!book) return [];
      if (book.epub) {
        const audio = ctx.reading.heard(bookId)?.table.audio ?? [];
        const sources = (platform.narrationSources ?? narrationSources)(book.epub, audio);
        // The files of an audiobook that is its voice, which can be here.
        const voice = get(library).books[books.voiceOf(bookId) ?? ''];
        if (!voice) return sources;
        const here = get(downloadedIds).has(voice.id) ? (platform.sourcesFor ?? sourcesFor)(voice, true) : [];
        const entry = get(indexEntries)[voice.id];
        return sources.map((source, i) => {
          const fileId = audio[i]!.fileId!;
          const uneven = entry?.parts.find((p) => p.fileId === fileId)?.uneven;
          const url = downloads.hasPart(voice.id, fileId) ? here.find((s) => s.fileId === fileId)?.url : undefined;
          return { ...source, ...(url ? { url } : {}), ...(isUneven(uneven) ? { uneven } : {}) };
        });
      }
      const sources = platform.sourcesFor ?? sourcesFor;
      const streamed = sources(book, false);
      const local = get(downloadedIds).has(bookId) ? sources(book, true) : null;
      // Plan 1.6.1: the files of `entry`, as the player's times are; the library may have changed since.
      return entry.parts.map(({ fileId, uneven }) => {
        const i = book.parts.findIndex((p) => p.fileId === fileId);
        if (i < 0) return { fileId, url: '' };
        // A file added since the download is streamed.
        const source = local && downloads.hasPart(bookId, fileId) ? local[i]! : streamed[i]!;
        return isUneven(uneven) ? { ...source, uneven } : source;
      });
    },
    partsFor: (bookId, entry) => ctx.reading.heard(bookId)?.parts ?? partsOfEntry(entry),
    artworkFor: (bookId) => books.coverUrl(bookId),
    lookAgain: (bookId) => lookAgain(bookId),
    speedOf: (bookId) => sound.speedOf(bookId),
    edgesOf: (bookId) => edgesOf(get(bookEdges), get(library), bookId),
    heldPage: (bookId) => heldPage(bookId, { local, sync, deviceName: device.name }),
    ...(platform.createHandover
      ? {
          ownsPlace: async () => (await ctx.handover?.owns()) ?? false,
          mayCommand: async () => (await ctx.handover?.mayCommand()) ?? false,
          mustAsk: async (question, bookId) => (await ctx.handover?.mustAsk(question, bookId)) ?? false,
        }
      : {}),
    now: deps.now && (() => deps.now!().getTime()),
    onStored: (isStored) => placeUnsaved.set(!isStored),
    onExtended: (leftMs) => sleepExtended.set(leftMs),
    onSlept: (nap) => naps.ranOut(nap),
    bedtime: () => dueBedtime(get(bedtime), get(bedtimeOffUntil), clock()),
    waitsForScene: () => get(sleepAtScene),
    onSceneStart: (from) => jumps.toScene(from),
    onSleepOff: () => {
      const [night, at] = [get(bedtime), clock()];
      if (night.isOn && isNight(night, at)) bedtimeOffUntil.set(endOfNight(night, at));
    },
    onFinished: createAutoDelete({
      // A13: remove the download when a book is marked finished.
      autoDelete: () => get(settings).autoDeleteFinished,
      remove: (bookId) => downloads.remove(bookId),
    }),
  });
  placeUnsaved.set(false);
  /** The player's names and artwork, in case this is its book. */
  const tellPlayer = (bookId: string): void => {
    const book = get(library).books[bookId];
    const entry = get(indexEntries)[bookId];
    if (book && entry) void controller.updateDetails(book, entry);
  };
  const openings = createOpenings();
  replaceDisposer('openings', openings.stop);
  const books = createShownBooks({ edits, covers, local, look: coverLook, square: platform.makesSquareCover ? undefined : squareCover, ready: openings.over, onCover: tellPlayer, found: () => get(foundChapters), pairs: () => pairs });
  replaceDisposer(
    'found-chapters',
    foundStore.watch((all) => {
      foundChapters.set(all);
      books.foundChanged();
      const { currentBookId: bookId } = controller;
      const [book, entry] = bookId === null ? [] : [get(library).books[bookId], get(indexEntries)[bookId]];
      if (book && entry && !isEbook(book)) controller.renewChapters(book, entry);
    }),
  );
  const showBackgrounds = (): void => bookBackgrounds.set(backgroundsOf(edits.all()));
  bookBackgrounds.set({});
  replaceDisposer(
    'edits',
    edits.onChange((bookIds) => {
      books.editsChanged(bookIds);
      showBackgrounds();
      new Set(bookIds.map(coverOwner)).forEach(tellPlayer);
    }),
  );
  controller.state.subscribe((s) => controllerState.set(s));
  // Plan 1.2 Task 2: the controller owns the decision; the store mirrors it.
  controller.decision.subscribe((d) => openResult.set(d));
  controller.moved.subscribe((m) => positionMove.set(m));
  const naps = createNaps({ controller, state: controller.state, local, elsewhere: platform.naps, onSleptThrough: (...nap) => stats.sleptThrough(...nap) });
  const stats = createStats({
    controller,
    state: controller.state,
    local,
    remote,
    deviceId: device.id,
    now: deps.now,
    // In step with another device, that one counts what both play.
    isOn: () => get(settings).countReading && !(ctx.together && get(ctx.together.state)),
    hasDrive: () => auth.state() === 'signed-in' && navigator.onLine !== false,
    book: (bookId) => get(library).books[bookId],
    entry: (bookId) => get(indexEntries)[bookId],
    heard: (bookId) => ctx.reading.heard(bookId),
    narrationOf: (bookId) => ctx.reading.narrationOf(bookId),
    ...(platform.createHandover ? { isAway: () => ctx.handover?.isReady() !== true } : {}),
    elsewhere: platform.heard,
  });
  replaceDisposer('stats', stats.stop);
  const stopOffer = naps.offer.subscribe((o) => napOffer.set(o));
  replaceDisposer('naps', () => [stopOffer, naps.stop].forEach((stop) => stop()));
  const jumps = createJumps({ controller, state: controller.state, isFinished: (bookId) => get(progressByBook)[bookId]?.finished === true });
  const stopJumpOffer = jumps.offer.subscribe((o) => jumpOffer.set(o));
  replaceDisposer('jumps', () => [stopJumpOffer, jumps.stop].forEach((stop) => stop()));
  const sayAgain = createSayAgain({ controller, state: controller.state, clips: platform.createClips() });
  replaceDisposer('sayAgain', sayAgain.dispose);
  const spoken = createSpoken({
    local,
    remote,
    hasDrive: () => auth.state() === 'signed-in' && navigator.onLine !== false,
    state: controller.state,
    library,
    shown: shownLibrary,
    entries: indexEntries,
    lastHeard: (bookId) => {
      const record = get(progressByBook)[bookId];
      return record && record.bookPositionMs > 0 ? { at: Date.parse(listenedAtOf(record)) || 0, bookMs: record.bookPositionMs } : null;
    },
    now: deps.now ?? (() => new Date()),
    scribe: platform.scribe,
    ebookOf: (bookId) => {
      const { books } = get(library);
      const own = books[pairing.ebookFor(bookId) ?? ''];
      const ebook = own ?? (books[bookId] && Object.values(books).find((b) => isEbook(b) && isSameTitle(b.title, books[bookId]!.title)));
      if (!ebook) return null;
      const contents = async (): Promise<EbookContents> => {
        const { files, chapters, toc } = await ctx.reading.textOf(ebook.id);
        const texts: string[] = [];
        const named: EbookContents['chapters'] = [];
        let length = 0;
        for (const [i, { path, units: count }] of get(chapters).list.entries()) {
          if (!count) continue;
          const { text, units } = plainText(await chapterBody(files, path));
          for (const { title, place } of get(toc)) if (place.chapter === i) named.push({ title, at: length + Math.max(0, units.findIndex((unit) => unit >= place.unit)) });
          texts.push(text);
          length += text.length + 1;
        }
        return { text: texts.join('\n'), chapters: named };
      };
      return { name: ebook.title, contents, text: async () => (await contents()).text };
    },
    onWhole: (bookId, heard) => void chapterFinder.heard(bookId, heard),
  });
  const spokenAsks = createSpokenAsks({
    local,
    remote,
    hasDrive: () => auth.state() === 'signed-in' && navigator.onLine !== false,
    now: deps.now ?? (() => new Date()),
    device,
    library,
    isWhole: async (bookId) => (await spoken.textOf(bookId).catch(() => null))?.whole === true,
    // Only a PC does what others ask for, not every device that could write a text.
    writer: platform.answersAsks ? spoken.writer : undefined,
  });
  replaceDisposer(
    'scenes',
    spoken.now.subscribe((now) => now && controller.setScenes(now.bookId, now.scenes)),
  );
  replaceDisposer('spokenAsks', spokenAsks.stop);
  const chapterFinder = createChapterFinder({
    store: foundStore,
    found: foundChapters,
    entry: (bookId) => books.rawEntry(bookId),
    entries: indexEntries,
    isNamed: (bookId) => Object.values(edits.all()[bookId]?.chapters ?? {}).some((name) => 'value' in name),
    textOf: (bookId) => spoken.wholeOf(bookId),
    written: spoken.books,
    send: () => {
      if (auth.state() === 'signed-in') void foundStore.sync();
    },
  });
  replaceDisposer('spoken', spoken.stop);
  const pairing = createPairing({
    store: pairStore,
    books,
    library,
    progress: progressByBook,
    spoken,
    reading: () => ctx.reading,
    sync,
    entryOf: async (book) => {
      const entry = await index.ensure(books.rawBook(book.id) ?? book);
      books.addEntry(entry);
      return entry;
    },
    hasDrive: () => auth.state() === 'signed-in' && navigator.onLine !== false,
    current: () => {
      const st = get(controllerState);
      return st?.bookId ? { bookId: st.bookId, playing: st.playing || ctx.handover?.isReady() === false } : null;
    },
    rest: async () => {
      await controller.pausePlaying();
      await controller.savesDone();
    },
    goTo: (place) => controller.seekPlace(place).then(() => controller.savesDone()),
    open: (book) => ctx.openBook(book),
    onPaired: (_ebook, audiobook) => {
      if (get(upNextList).books[audiobook.id]) void upNext.change((all, now) => dropUpNext(all, [audiobook.id], now)).catch(() => {});
    },
  });
  replaceDisposer('pairing', pairing.stop);
  /** A place that waits for its audiobook to stop. */
  let played = false;
  replaceDisposer('pairing-rest', controller.state.subscribe((s) => {
    if (played && !s.playing) pairing.soon();
    played = s.playing;
  }));
  const inside = createInside({
    local,
    reading: { textOf: (bookId, how) => ctx.reading.textOf(bookId, how) },
    spoken,
    shown: shownLibrary,
    entries: indexEntries,
    lastUsed: (bookId) => get(progressByBook)[bookId]?.updatedAt ?? '',
  });
  replaceDisposer('inside', inside.stop);
  // Plan 1.1 Task 3: a flush that records a conflict for the open book
  // pauses it and raises the (modal) prompt right away.
  replaceDisposer(
    'conflict',
    sync.onConflict((bookId) => {
      if (controller.currentBookId !== bookId) return;
      // Plan 1.5 Task 2: the controller asks Drive itself, one look at a time.
      if (get(settings).followLastPosition) return void controller.recheck();
      const token = controller.decisionToken() ?? undefined;
      void sync
        .open(bookId)
        .then((result) => {
          if (result.kind === 'conflict' || result.kind === 'other-device') void controller.requestDecision(result, token);
        })
        .catch(() => {});
    }),
  );
  // Task 18: push the effect toggles to the player on every change of them, also by another book
  // (the store is loaded once at bootstrap, so this primes the initial state).
  replaceDisposer(
    'settings',
    effectsNow.subscribe((e) => player.setEffects?.(e)),
  );

  // Plan 1.2 Task 0: `SyncEngine.flush()` is already serialized; one layer.
  let pagesTimer: ReturnType<typeof setTimeout> | undefined;
  const requestFlush = (): Promise<void> => {
    clearTimeout(pagesTimer);
    return sync.flush().catch(() => {});
  };
  replaceDisposer('pages', () => clearTimeout(pagesTimer));
  /** Plan 4.2: whoever turns page after page sends the last one only, unless Bard is about to go. */
  const flushAfterPages = (): void => {
    clearTimeout(pagesTimer);
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') void requestFlush();
    else pagesTimer = setTimeout(() => void requestFlush(), PAGES_REST_MS);
  };

  // Every local write updates the UI's progress map (#10) and goes to Drive (#1).
  replaceDisposer(
    'change',
    sync.onChange((c) => {
      if (c.kind === 'progress') {
        // Another device lists its own.
        const isOurs = (c.record.markedBy ?? c.record.deviceId) === device.id;
        const isNewlyFinished = c.record.finished && !get(progressByBook)[c.record.bookId]?.finished;
        // Undo of a reset only brings back when it was finished.
        const undone = get(resetDone);
        const isBack = undone?.bookId === c.record.bookId && undone.finished && undone.place.bookPositionMs === c.record.bookPositionMs;
        if (isNewlyFinished && isOurs && !isBack && !pairing.isCarrying(c.record.bookId)) stats.finished(c.record.bookId);
        // It shows there no more; gone for good, it doesn't come back when it is begun anew.
        if (isNewlyFinished && get(upNextList).books[c.record.bookId]) void upNext.change((all, now) => dropUpNext(all, [c.record.bookId], now)).catch(() => {});
        progressByBook.update((m) => ({ ...m, [c.record.bookId]: c.record }));
        if (get(countedProgress)[c.record.bookId]) ctx.hardcover?.moved(c.record);
      } else if (c.kind === 'forget') {
        progressByBook.update((m) => {
          if (!(c.bookId in m)) return m;
          const next = { ...m };
          delete next[c.bookId];
          return next;
        });
      }
      if (auth.state() !== 'signed-in') return;
      if (c.kind === 'progress' && books.rawEntry(c.record.bookId)?.ebook) flushAfterPages();
      else void requestFlush();
    }),
  );

  let editsLoaded = false;
  const loadEdits = async (): Promise<void> => {
    await edits.loadLocal();
    if (editsLoaded) return;
    editsLoaded = true;
    showBackgrounds();
    books.editsChanged(Object.keys(edits.all())); // when a first try failed, the books show already
  };

  /**
   * Plan 1.6.1: the book's files as they are in Drive now. Null when that can't
   * be told: offline, signed out, too slow, or the book isn't there any more.
   */
  const lookAgain = async (bookId: string): Promise<FreshParts | null> => {
    if (auth.state() !== 'signed-in' || navigator.onLine === false) return null;
    const look = async (): Promise<FreshParts | null> => {
      // Another refresh may have taken the change in and not shown it yet.
      if (!(await ctx.refreshLibrary())) await ctx.loadCachedLibrary();
      const raw = books.rawBook(bookId);
      if (!raw || isEbook(raw)) return null;
      const entry = await index.ensure(raw);
      return { entry: books.shown(entry), opened: () => books.opened(entry) };
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tooLate = new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), LOOK_AGAIN_MS)));
    return Promise.race([look(), tooLate]).finally(() => clearTimeout(timer));
  };

  /** Replaces the guessed lengths of a book, or the guessed names of an ebook, if its files can be read. Never rejects. */
  const readAgain = async (bookId: string): Promise<void> => {
    const book = books.rawBook(bookId);
    if (!book || auth.state() !== 'signed-in' || navigator.onLine === false) return;
    try {
      const entry = await index.ensureRead(book);
      if (!hasOwnNames(entry)) return;
      books.addEntry(entry);
      await books.showCover(bookId, true);
    } catch {
      // The guess stays.
    }
  };

  /** Builds are numbered as they start: an older one that ends later is dropped. */
  let buildsStarted = 0;
  let buildShown = 0;
  const showTrees = async (build: number, trees: DriveNode[], opts?: { localOnly?: boolean; old?: string[] }): Promise<Library> => {
    // Plan 1.1 Task 9: overrides are cached locally, so an offline build
    // keeps merges/splits; a failed read never means "no overrides".
    let overrides: Overrides;
    try {
      if (opts?.localOnly) throw new Error('local only');
      overrides = await loadOverrides(remote);
      await local.set(OVERRIDES_KEY, overrides);
    } catch {
      overrides = (await local.get<Overrides>(OVERRIDES_KEY)) ?? { schemaVersion: 1, split: [], merge: [] };
    }
    if (build > buildShown) {
      buildShown = build;
      books.setLibrary(buildLibraryOf(trees, overrides, opts?.old));
    }
    return get(library);
  };

  /** C1: bumped by every `openBook` call, before any await. */
  let openTicket = 0;
  /** What `openBook` says of a book that is open already. */
  const standing = async (bookId: string): Promise<ControllerOpenResult> => {
    const { record } = await sync.standing(bookId);
    return record ? { kind: 'ok', record } : { kind: 'none' };
  };

  const ctx: AppContext = {
    // Plan 1.2 Task 4: filled in just below, once the context exists.
    services: undefined as unknown as AppServices,
    startupNetwork: () => Promise.resolve(),
    serviceWorkerDecided: Promise.resolve(),
    device,
    requestFlush,
    local,
    auth,
    drive,
    remote,
    scanner,
    index,
    covers,
    sync,
    downloads,
    controller,
    reading: createReading({
      local,
      drive,
      sync,
      index,
      rawBook: (bookId) => books.rawBook(bookId),
      rawEntry: (bookId) => books.rawEntry(bookId),
      addEntry: (entry) => books.addEntry(entry),
      known: (bookId) => get(progressByBook)[bookId],
      follow: () => get(settings).followLastPosition,
      now: () => (deps.now?.() ?? new Date()).getTime(),
      flush: requestFlush,
      isSpoken: (bookId) => controller.isPlaying(bookId),
      isInPlayer: (bookId) => controller.currentBookId === bookId,
      isAway: () => ctx.handover?.isReady() === false,
      beforeStart: async (bookId) => {
        // What was heard while Bard was off the screen comes first. A page opens without it too, if it can't be had.
        if (ctx.handover) await inTime(() => ctx.handover!.ready(), PLACE_BACK_MS).catch(() => {});
        if (controller.currentBookId === bookId) await controller.savesDone().catch(() => {});
      },
      onClosed: () => downloads.renew(),
      onHeld: () => ctx.handover?.pageHeld(),
      voiceOf: (bookId) => pairing.voiceOf(bookId),
      onNarration: (bookId, { parts, chapters }) => books.setNarration(bookId, { parts: parts.parts, chapters }),
    }),
    fonts: createOwnFonts({ local, remote, mayAsk: () => auth.state() === 'signed-in' && navigator.onLine !== false }),
    dictionary: createDictionary({ local, drive, webFetch: (input, init) => fetch(input, init) }),
    explain: createExplain({
      fetchFn: (input, init) => (deps.aiFetch ?? fetch)(input, init),
      secret: platform.geminiKey(),
      local,
      remote,
      hasDrive: () => auth.state() === 'signed-in' && navigator.onLine !== false,
      now: deps.now ?? (() => new Date()),
    }),
    hardcover: createHardcover({
      clientId: HARDCOVER_CLIENT_ID,
      fetchFn: (input, init) => (deps.hardcoverFetch ?? fetch)(input, init),
      local,
      remote,
      now: deps.now ?? (() => new Date()),
      deviceId: device.id,
      hasDrive: () => auth.state() === 'signed-in' && navigator.onLine !== false,
      records: countedProgress,
      library: shownLibrary, // it asks about books: not about these
      reached: (record) => {
        const entry = get(indexEntries)[record.bookId];
        const { ms, totalMs } = progressOf(entry, record);
        return totalMs > 0 && ms > 0 ? { fraction: Math.min(1, ms / totalMs), ...(entry?.ebook ? {} : { seconds: ms / 1000 }) } : null;
      },
      markFinished: (bookId, finished) => ctx.services.markFinished(bookId, finished),
    }),
    naps,
    jumps,
    stats,
    sayAgain,
    spoken,
    scenes: derived(spoken.now, ($now) => ($now?.scenes.length ?? 0) > 1),
    spokenAsks,
    chapterFinder,
    foundStore,
    extras: createExtras({ local, drive }),
    readPdf: platform.readPdf,
    backups: createBackups({
      remote,
      local,
      deviceName: () => device.name,
      now: deps.now ?? (() => new Date()),
      hasDrive: () => auth.state() === 'signed-in' && navigator.onLine !== false,
      settings: () => get(settings),
      changeSettings: async (next) => {
        await ctx.persistSettings(next);
        await ctx.setRootIds(ctx.getRootIds());
      },
      send: async () => {
        await ctx.handover?.ready();
        await controller.saveIfChanged().catch(() => {});
        await stats.settle().catch(() => {});
        await Promise.all([requestFlush(), ctx.syncEdits(), ctx.hardcover?.sync(), ctx.syncSettings().catch(() => {})]);
      },
      show: async () => {
        await ctx.loadProgress().catch(() => {});
        // Uploads may be among it, which take as long as they take.
        await inTime(() => Promise.all([ctx.syncEdits(), ctx.fonts?.load(), ctx.hardcover?.sync()]), SHOW_MS).catch(() => {});
        await ctx.loadCachedLibrary().catch(() => false);
        await recheckOpenBook(ctx).catch(() => {});
        void ctx.refreshLibrary().catch(() => {});
      },
      saveFile: (name, file) => platform.saveFile(name, file),
    }),
    // Below: it opens books.
    voice: undefined as unknown as AppContext['voice'],
    edits,
    inside,
    hidden,
    tried,
    settled,
    upNext,
    readings,
    keepCurrent,
    sound,
    edges,
    pairing,
    books,
    loadEdits,
    syncEdits: async () => {
      if (auth.state() !== 'signed-in') return;
      await loadEdits().catch(() => {});
      await Promise.all([edits.sync(), hidden.sync(), tried.sync(), settled.sync(), sounds.sync(), edges.sync(), pairStore.sync(), upNext.sync(), readings.sync(), foundStore.sync(), stats.sync()]);
      // Large texts can take a while, and nothing else waits for them.
      void spoken.sync().then(() => {
        pairing.soon();
        void spokenAsks.sync();
        if (platform.scribe && !platform.scribe.isMobile) void chapterFinder.catchUp();
      });
      books.retryCovers();
      showBackgrounds();
    },
    createScreenLock: platform.createScreenLock,
    backButton: platform.backButton,
    systemBarsOver: platform.systemBarsOver,
    pageKeys: platform.pageKeys,
    maker: platform.maker,
    searchOver: platform.searchOver,
    hideSystemBars: platform.hideSystemBars,
    screenLight: platform.screenLight,
    nativePicture: platform.nativePicture,
    outsideTaps: platform.outsideTaps,
    putLastBooks: platform.putLastBooks,
    sharedFiles: platform.sharedFiles,
    adding: createAdding({ drive, library, refresh: () => ctx.refreshLibrary(), screenLock: platform.createScreenLock }),
    removing: createRemoving({
      drive,
      library,
      trees: async () => (await scanner.cached(ctx.getRootIds())).trees,
      refresh: () => ctx.refreshLibrary(),
      onRemoved: async (bookId) => {
        // Its audiobook stays, with the place and the download.
        if (books.voiceOf(bookId) !== undefined) await ctx.pairing.part(bookId).catch(() => {});
        if (ctx.controller.currentBookId === bookId) await ctx.controller.pausePlaying().catch(() => {});
        if (get(downloadedIds).has(bookId)) await ctx.downloads.remove(bookId);
      },
    }),
    addPlayButton: platform.addPlayButton,
    phone: platform.phone,
    watch: platform.watch,
    voiceCommands: platform.voiceCommands,
    appUpdates: platform.appUpdates,
    desktop: platform.desktop,
    prepareCover: platform.prepareCover,
    getRootIds: () => {
      const ids = rootIdsOf(get(settings));
      return ids.length > 0 ? ids : lastRootIds;
    },
    getRootId: () => ctx.getRootIds()[0] ?? null,
    setRootId: async (requested, name) => {
      // A4: never store Drive's `root` alias; resolve it to My Drive's real id.
      const id = requested === 'root' ? (await drive.getFile('root')).id : requested;
      const ids = ctx.getRootIds();
      await ctx.setRootIds([id, ...(ids.includes(id) ? ids.filter((other) => other !== id) : ids.slice(1))], name ? { [id]: name } : {});
    },
    setRootIds: async (ids, picked = {}) => {
      const next = withRoots(get(settings), ids);
      lastRootIds = ids;
      const names = Object.fromEntries(Object.entries({ ...get(folderNames), ...picked }).filter(([id]) => ids.includes(id)));
      folderNames.set(names);
      // Offline write: kept locally; syncSettings sends it later.
      const stored = ctx.persistSettings(next).catch(() => {});
      await local.set('library-root', ids[0]);
      await local.set(FOLDER_NAMES_KEY, names);
      await stored;
    },
    persistSettings: settingsSync.persistSettings,
    syncSettings: settingsSync.syncSettings,
    buildFromTrees: (trees, opts) => showTrees(++buildsStarted, trees, opts),
    loadCachedLibrary: async (opts) => {
      const build = ++buildsStarted; // before the trees are read: a refresh meanwhile has newer ones
      const { trees, old } = await scanner.cached(ctx.getRootIds());
      if (trees.length === 0) return false;
      await showTrees(build, trees, { ...opts, old });
      return true;
    },
    refreshLibrary: async (onProgress) => {
      const rootIds = ctx.getRootIds();
      if (rootIds.length === 0) return false;
      // A folder may have been removed meanwhile.
      const isChosen = (id: string): boolean => ctx.getRootIds().includes(id);
      const tell = (problems: ScanResult['problems']): void =>
        folderProblems.set(Object.fromEntries(Object.entries(problems).filter(([id]) => isChosen(id))));
      const { trees, old, problems, changed } = await scanner.refresh(rootIds, onProgress).catch((e: unknown) => {
        if (!(e instanceof NothingReadError)) throw e;
        // Without a connection or a session it is not about the folders.
        if (isNetworkError(e.cause) || e.cause instanceof AuthExpiredError) throw e.cause;
        tell(e.problems);
        throw e;
      });
      const still = trees.filter((t) => isChosen(t.id));
      tell(problems);
      // Rebuild on changes, and whenever the store doesn't hold these folders yet
      // (first build, or a cache miss at startup): finding #4.
      const shown = get(library).roots?.map((r) => r.id) ?? [];
      if (still.length > 0 && (changed || shown.join() !== still.map((t) => t.id).join())) {
        await ctx.buildFromTrees(still, { old });
        ctx.primeCovers();
      }
      return changed;
    },
    openBook: async (book, { toLook = false, at } = {}) => {
      // Plan 1.1 Task 6: without a service worker no audio URL can load —
      // refuse with the reason instead of failing silently.
      // C1 (found by the plan 1.2 smoke test): the tap order is fixed here,
      // before any await. Otherwise a book that is slow to index reaches
      // the controller after a later tap and overtakes it.
      const ticket = ++openTicket;
      // Final review: since Task 8 the SW wait runs after the first paint;
      // an early tap waits for that decision before handing out a URL.
      await ctx.serviceWorkerDecided;
      if (ticket !== openTicket) return { kind: 'superseded' as const };
      if (platform.usesServiceWorker && !get(streamingAvailable)) throw new StreamingUnavailableError();
      // Plan 1.6 Task 3: the screens hand over edited books; the index never gets one.
      if (ctx.handover) {
        // What the controller knows of the sound is old until the place is back.
        await ctx.handover.ready();
        if (ticket !== openTicket) return { kind: 'superseded' as const };
      }
      // Plan 4.3: it reads the whole book the first time, so what plays goes on until then.
      if (isEbook(books.rawBook(book.id) ?? book)) {
        await ctx.reading.narrationOf(book.id);
        if (!at) await takeHeldPage(book.id, { local, sync });
        if (ticket !== openTicket) return { kind: 'superseded' as const };
      }
      if (controller.isPlaying(book.id)) return standing(book.id); // opening it again would stop it
      if (toLook && isReady(book) && !controller.isSwitching) return standing(book.id);
      const raw = books.rawBook(book.id);
      if (!raw) throw new Error(`${book.id} is not in the library`);
      const found = await index.ensure(raw);
      const entry = controller.currentBookId === book.id ? found : index.opening(found);
      books.addEntry(entry);
      if (ticket !== openTicket) return { kind: 'superseded' as const };
      let visit: number | undefined;
      for (let tries = 1; ; tries++) {
        if (ctx.handover) {
          // Bard may have left the screen meanwhile, and the place with it.
          const now = await ctx.handover.ready();
          if (ticket !== openTicket) return { kind: 'superseded' as const };
          if (tries > 1) {
            // Bard was away: what the listener did there came after this tap.
            if (now !== visit) return { kind: 'superseded' as const };
            // The controller took hold of it, or is opening it: again would stop what plays.
            if (controller.currentBookId === book.id) return standing(book.id);
          }
          visit = now;
        }
        books.opened(entry);
        void books.showCover(book.id); // the others wait for this opening
        // As they show now: an edit may have come meanwhile.
        const shown = [get(library).books[book.id] ?? book, get(indexEntries)[book.id]!] as const;
        const opened = at
          ? controller.openHere(...shown, at).then(async (isThere) => (isThere ? standing(book.id) : { kind: 'superseded' as const }))
          : controller.open(...shown);
        // Plan 1.6.1: a guess is read again behind it, for the next opening. So is an MP3 whose length was never doubted.
        if (tries === 1 && !entry.next && (needsReading(entry) || needsMeasuring(entry, raw))) void readAgain(book.id);
        // Plan 3.1: without another tap, the place was taken away meanwhile. See above, once it is back.
        const result = await opened;
        // Another book was tapped, which may not have come to the controller yet: this one must not play.
        if (ticket !== openTicket) return { kind: 'superseded' as const };
        if (!ctx.handover || result.kind !== 'superseded') return result;
        if (tries === OPEN_TRIES) throw new Error('The player does not say who has it.');
      }
    },
    dropOpening: () => void openTicket++,
    loadProgress: async () => {
      const { records, titles } = await loadProgressView(remote, local, currentTitles(books));
      progressByBook.set(records);
      books.setTitles(titles);
    },
    primeCovers: () => {
      const lib = get(library);
      const cont = continueBook({
        library: get(shownLibrary),
        index: get(indexEntries),
        progress: get(countedProgress),
        downloaded: get(downloadedIds),
      });
      // A8: continue-book first, then everything else, two at a time.
      const ids = [...(cont ? [cont.id] : []), ...Object.keys(lib.books).filter((id) => id !== cont?.id)];
      void runPool(ids, 2, async (bookId) => {
        await openings.over();
        const book = books.rawBook(bookId);
        if (!book) return;
        try {
          books.addEntry(await index.ensure(book), { together: true });
        } catch {
          // No index for this book — it may still have an edited cover.
        }
        await books.showCover(bookId, true); // without one, tiles fall back to placeholders
        if (edits.all()[audioCoverId(bookId)]) await books.showCover(audioCoverId(bookId));
      }).then(() =>
        // Plan 1.6.1: then the guesses, so that no cover waits for them.
        runPool(ids, 2, async (bookId) => {
          const entry = index.all()[bookId];
          if (!entry || entry.next || !needsReading(entry)) return;
          await openings.over();
          await readAgain(bookId);
        }),
      );
    },
  };
  ctx.services = createServices(ctx);
  ctx.handover = platform.createHandover?.(ctx);
  const { openBook } = ctx;
  ctx.openBook = (book, opts) => openings.during(() => openBook(book, opts));
  tellFailedOpens(ctx);
  const voice = (ctx.voice = createVoice({
    controller,
    reading: ctx.reading,
    sync,
    local,
    openBook: (book, opts) => ctx.openBook(book, opts),
    book: (bookId) => get(library).books[bookId],
    speeds: ctx.sound,
    ...(ctx.handover ? { away: { isAway: () => !ctx.handover!.isReady(), back: () => ctx.handover!.ready() } } : {}),
  }));
  replaceDisposer('voice', voice.stop);
  const stopMarks =
    platform.marks &&
    takeMarks({
      elsewhere: platform.marks,
      load: (bookId) => sync.loadBookmarks(bookId),
      save: (bookId, list) => sync.saveBookmarks(bookId, list),
      onAdded: () => {
        bookmarksRev.update((n) => n + 1);
        void requestFlush();
      },
    });
  replaceDisposer('marks', () => stopMarks?.());
  const { links: parts } = platform;
  if (parts) {
    const teller = parts.teller ?? createTeller({ controller, state: controller.state, silence, deviceId: device.id });
    const links = (ctx.links = createLinks({
      box: deps.cards ?? cardBox(drive),
      device,
      makePeer: parts.makePeer,
      teller,
      wanted: derived(settings, (s) => s.linkDevices),
      web: parts.web,
      auth: authState,
      eInk,
    }));
    ctx.linkPermission = parts.permission;
    ctx.carryOn = createCarryOn({
      links,
      library,
      entry: (bookId) => get(indexEntries)[bookId],
      plays: derived(controllerState, (s) => s?.playing === true),
      open: (book, at) => {
        ctx.together?.leave();
        return ctx.openBook(book, { at });
      },
      play: (bookId) => controller.playOpened(bookId),
      show: () => {
        if (!location.hash.startsWith('#/read/')) location.hash = '#/player';
      },
    });
    ctx.together = createTogether({
      links,
      teller,
      library,
      entry: (bookId) => get(indexEntries)[bookId],
      open: (book, at) => ctx.openBook(book, { at }),
      play: (bookId) => controller.playOpened(bookId),
      hurry: (rate) => controller.hurry(rate),
      beGuest: (on) => controller.beGuest(on),
      delayMs: soundDelay,
    });
  }
  if (ctx.links) {
    const { auth, explain } = ctx;
    // Only Bard's apps share one; the website's is of another type, and has its own way (`SetupCode.svelte`).
    const hasGoogle = derived([authState, oldSignIn], ([state, isOld]) => !!auth.inBrowser && !!auth.keyText && state === 'signed-in' && !isOld);
    ctx.keyShare = createKeyShare({
      links: ctx.links,
      has: derived([hasGoogle, explain!.keys], ([google, keys]) => SHARED_KEYS.filter((k) => (k === 'google' ? google : keys[k]))),
      read: async (k) => (k === 'google' ? ((await auth.keyText?.()) ?? null) : explain!.keyText(k)),
    });
  }
  replaceDisposer('keyShare', () => ctx.keyShare?.stop());
  const source = (platform.phone || ctx.links) && createVoiceSource({ links: ctx.links, nameOf: nameOfDevice, phone: platform.phone, paired: voicePhone });
  const following = source && createFollowing({
    own: voice,
    link: source.link,
    phone: source.device,
    reading: ctx.reading,
    plays: () => get(controllerState)?.playing === true,
    pauseOwn: () => void controller.pausePlaying().catch(() => {}),
  });
  if (following) ctx.voice = following;
  if (ctx.links) {
    ctx.showHere = ({ device: { id }, book }) => {
      if (!isEbook(book)) return void (location.hash = screenHash(id));
      source?.want(id);
      following?.phone?.want();
      location.hash = readerHash(book.id);
    };
    ctx.learnBook = async (bookId) => {
      const raw = books.rawBook(bookId);
      if (raw) books.addEntry(await index.ensure(raw));
    };
  }
  replaceDisposer('following', () => {
    following?.stop();
    source?.stop();
  });
  replaceDisposer('carryOn', () => ctx.carryOn?.stop());
  replaceDisposer('together', () => ctx.together?.stop());
  replaceDisposer('links', () => ctx.links?.stop());
  if (ctx.hardcover) ctx.seriesBooks = createSeriesBooks({ ask: ctx.hardcover.ask, links: ctx.hardcover.links, library: shownLibrary, local, now: deps.now ?? (() => new Date()) });
  replaceDisposer('hardcover', () => ctx.hardcover?.stop());
  replaceDisposer('adding', () => ctx.adding?.stop());
  replaceDisposer('removing', () => ctx.removing?.stop());
  playerTrouble.set(null);
  silence.set(null);
  // A new one is newer than a book that did not open. Native says an old one again with every change of state.
  const stopTrouble = player.onTrouble?.((t) => {
    if (t && t !== get(playerTrouble)) openFailed.set(null);
    playerTrouble.set(t);
  });
  replaceDisposer('trouble', stopTrouble ?? (() => {}));
  replaceDisposer('silence', player.onSilence?.((why) => silence.set(why)) ?? (() => {}));
  platformHas.set({
    downloads: downloads.available,
    ebookSound: downloads.narration,
    wave: player.canVisualize ?? true,
    phoneSettings: !!ctx.handover,
    desktop: !!platform.desktop,
  });
  replaceDisposer('reading', () => ctx.reading.close());

  // Auth state → store (covers the auth ctor's initial reload()).
  const tellAuth = (): void => {
    authState.set(auth.state());
    oldSignIn.set(auth.isOldWay?.() === true);
  };
  tellAuth();
  auth.subscribe(tellAuth);

  // Download status → stores.
  downloads.subscribe((bookId, s) => {
    downloadStates.update((m) => ({ ...m, [bookId]: s }));
    if (s.state === 'done') {
      downloadedIds.update((set) => (set.has(bookId) ? set : new Set(set).add(bookId)));
    } else if (s.state === 'none') {
      downloadedIds.update((set) => {
        if (!set.has(bookId)) return set;
        const next = new Set(set);
        next.delete(bookId);
        return next;
      });
    }
  });

  // Plan 1.1 Task 9: start from the local cache; a successful remote read
  // replaces it. Offline, the cache (or defaults) is used, and nothing is
  // written back until a read succeeds.
  // Plan 1.2 Task 8: the remote read (`syncSettings`) runs with startup's network work.
  settings.set({ ...DEFAULT_SETTINGS, ...((await local.get<Settings>(SETTINGS_KEY)) ?? {}) });
  lastRootIds = ctx.getRootIds();
  folderProblems.set({});
  folderScans.set({});
  folderNames.set((await local.get<Record<string, string>>(FOLDER_NAMES_KEY)) ?? {});

  return ctx;
}

/**
 * Plan 3.1: a tapped book that can't be opened is named in `openFailed`, unless the reason is said already. On the web
 * only when the place in the open book is what stops it: other failures show on the player.
 */
function tellFailedOpens(ctx: AppContext): void {
  const { openBook, dropOpening } = ctx;
  let taps = 0;
  /** Where the listener was told. */
  let toldAt = '';
  openFailed.set(null);
  // They go on with another book, or elsewhere: it is no news any more.
  let played = false;
  /** The open book, once it did not load: that is newer than a tap on another one that failed before. */
  let stuck: string | null = null;
  const stopPlays = controllerState.subscribe((st) => {
    const plays = !!st?.playing;
    const stuckNow = st?.stuck ? st.bookId : null;
    if ((plays && !played) || (stuckNow !== null && stuckNow !== stuck)) openFailed.set(null);
    played = plays;
    stuck = stuckNow;
  });
  const onHashChange = (): void => {
    if (location.hash !== toldAt) openFailed.set(null);
  };
  globalThis.window?.addEventListener('hashchange', onHashChange);
  replaceDisposer('failed-opens', () => {
    stopPlays();
    globalThis.window?.removeEventListener('hashchange', onHashChange);
  });
  ctx.dropOpening = () => {
    taps++;
    openFailed.set(null);
    dropOpening();
  };
  ctx.openBook = async (book, opts) => {
    const tap = ++taps;
    openFailed.set(null);
    try {
      return await openBook(book, opts);
    } catch (err) {
      const unsavedIn = err instanceof PlaceNotSavedError ? err.title : undefined;
      if (tap === taps && !get(placeAway) && (ctx.handover || unsavedIn !== undefined)) {
        toldAt = globalThis.location?.hash ?? '';
        openFailed.set({ book, unsavedIn });
      }
      throw err;
    }
  };
}

async function runStartupNetwork(ctx: AppContext, sw: Promise<SwResult | void>): Promise<void> {
  try {
    // Plan 1.2 Task 14 (m3): the page is about to reload; start nothing.
    if ((await sw) === 'reloading') return;
  } catch {
    // Streaming waits on the SW at open time; nothing here depends on it.
  }
  await ctx.syncSettings().catch(() => {});
  if (ctx.auth.state() !== 'signed-in') {
    if (get(libraryStatus) === 'refreshing') libraryStatus.set('ok');
    void ctx.keepCurrent.start(); // it waits for the sign-in
    return;
  }
  void ctx.syncEdits();
  libraryStatus.set('refreshing');
  try {
    await ctx.index.load();
    ctx.books.setEntries(ctx.index.all());
  } catch {
    // Offline: priming will populate entries as books are opened.
  }
  await ctx.loadProgress().catch(() => {});
  let changed = false;
  let failed = false;
  try {
    changed = await ctx.refreshLibrary();
  } catch (e) {
    failed = true;
    // Drive answered, only not with these folders: `folderProblems` says so.
    libraryStatus.set(e instanceof NothingReadError ? 'ok' : isNetworkError(e) ? 'offline' : 'error');
  }
  if (!failed) libraryStatus.set('ok');
  // The first paint used the cached overrides; apply Drive's if they moved.
  if (!changed && !failed) await ctx.loadCachedLibrary().catch(() => false);
  if (!changed) ctx.primeCovers();
  await hydrateDownloads(ctx);
  // The places and what is here are known now.
  void ctx.keepCurrent.start();
  ctx.spoken.start();
  // Plan 5: after the places and the books' lengths, which it sends.
  void ctx.hardcover?.sync();
  // Writes queued while offline or before a relaunch go up now (#1).
  void ctx.requestFlush();
  replaceDisposer(
    'autoRefresh',
    startAutoRefresh(async () => {
      void ctx.syncEdits();
      void ctx.hardcover?.sync();
      await ctx.refreshLibrary();
    }),
  );
}

/** Marks downloaded books after `downloads.hydrate()` restored the manifest. */
async function hydrateDownloads(ctx: AppContext): Promise<void> {
  try {
    await ctx.downloads.hydrate();
  } catch {
    return;
  }
  const downloaded = new Set<string>();
  for (const id of Object.keys(get(library).books)) {
    if (ctx.downloads.isDownloaded(id)) downloaded.add(id);
  }
  downloadedIds.set(downloaded);
}

/** Plan 4.2: a page counts as read here at once, and goes to Drive when no other has followed for so long. */
const PAGES_REST_MS = 3000;
/** How long opening a book may wait for its files to be listed again, like the reads that decide a position. */
const LOOK_AGAIN_MS = 15_000;
/** Plan 3.1: how often a tapped book is opened anew when the native part gave no answer. */
const OPEN_TRIES = 3;

/**
 * Bootstraps once and primes everything the first screen needs: handles the
 * OAuth redirect (`?code=`), loads settings/index/progress, scans or refreshes
 * the library tree, primes covers, and starts the 15-minute refresh schedule.
 *
 * `opts` exists for the integration harness (plan 1.1 Task 0) and other
 * platforms: `deps` injects fakes, `platform` the platform implementations,
 * `callbackUrl` replaces the `location` `?code=` read, and `awaitReady`
 * replaces `ensureServiceWorker()` where the platform uses a service worker.
 */
export async function startAppWith(opts: StartAppOptions): Promise<AppContext> {
  const existing = getAppContext();
  if (existing) return existing;
  desktop.set(opts.platform.desktop ?? null);
  const ctx = await bootstrap(opts.deps ?? {}, opts.platform);
  setAppContext(ctx);

  // OAuth redirect return (plan Task 10): exchange ?code= and clean the URL.
  const callbackUrl =
    opts.callbackUrl ??
    (typeof location !== 'undefined' && new URLSearchParams(location.search).has('code')
      ? location.href
      : undefined);
  const awaitReady = opts.platform.usesServiceWorker
    ? (opts.awaitReady ?? ensureServiceWorker)
    : async (): Promise<void> => {};
  // Plan 1.2 Task 14 (m3): with a code to exchange, settle the SW first. If
  // it reloads the page, return before spending the code: the reloaded page
  // exchanges it (the verifier is still in sessionStorage).
  let swWait: Promise<SwResult | void> | null = null;
  if (callbackUrl) {
    swWait = awaitReady().catch(() => undefined);
    if ((await swWait) === 'reloading') {
      ctx.startupNetwork = () => Promise.resolve();
      return ctx;
    }
  }
  if (callbackUrl) {
    try {
      await ctx.auth.completeSignIn(callbackUrl);
      signInError.set(null);
    } catch (err) {
      // Plan 1.2 Task 13 (owner report): stay signed out, and say why on
      // Setup step 2 instead of swallowing it.
      signInError.set(describeSignInError(err instanceof Error ? err.message : String(err)));
    }
    if (typeof location !== 'undefined') {
      history.replaceState(null, '', `${location.pathname}${location.hash}`);
    }
  }
  authState.set(ctx.auth.state());
  oldSignIn.set(ctx.auth.isOldWay?.() === true);
  libraryStatus.set('ok');
  replaceDisposer('lifecycle', installLifecycle(ctx));
  if (ctx.handover) replaceDisposer('handover', () => ctx.handover?.dispose());

  // Finding #4 / plan 1.2 Task 8: everything the first screen needs comes
  // from local state, before any network call and whatever the auth state —
  // offline and expired sessions still list (and play) downloaded books.
  // Plan 1.6 Task 3: the edits come first, so no original name flashes by.
  await ctx.loadEdits().catch((err: unknown) => console.warn('bard edits: could not read them:', err));
  void ctx.settled.load().catch((err: unknown) => console.warn('bard check-up: could not read what is fine:', err));
  await ctx.hidden.load().catch((err: unknown) => console.warn('bard hidden: could not read which books are:', err));
  await ctx.tried.load().catch((err: unknown) => console.warn('bard: could not read which books are only tried:', err));
  await ctx.upNext.load().catch((err: unknown) => console.warn('bard up next: could not read the list:', err));
  await ctx.readings.load().catch((err: unknown) => console.warn('bard: could not read when books were read before:', err));
  await ctx.sound.load().catch((err: unknown) => console.warn('bard: could not read what books sound like:', err));
  await ctx.edges.load().catch((err: unknown) => console.warn('bard: could not read the openings and credits:', err));
  await ctx.pairing.load().catch((err: unknown) => console.warn('bard: could not read which books are paired:', err));
  await ctx.foundStore.load().catch((err: unknown) => console.warn('bard: could not read which chapters were found:', err));
  void ctx.explain?.load();
  void ctx.seriesBooks?.load().catch(() => {}); // asked again
  void ctx.hardcover?.load().catch((err: unknown) => console.warn('bard hardcover: could not read what is known:', err));
  if (ctx.getRootId()) {
    await ctx.loadCachedLibrary({ localOnly: true }).catch(() => false);
    await ctx.index.loadLocal().catch(() => {});
    ctx.books.setEntries(ctx.index.all());
    // Not waited for: the titles need not wait for the pictures, nor these for Drive.
    void ctx.books.showKeptCovers();
  }
  if (ctx.handover) {
    // Before a place shows, and before anything is sent or looked up.
    await hydrateDownloads(ctx);
    await ctx.handover.start();
  }
  if (ctx.getRootId()) {
    const cached = await loadCachedProgressView(ctx.local, currentTitles(ctx.books)).catch(() => null);
    if (cached) {
      progressByBook.set(cached.records);
      ctx.books.setTitles(cached.titles);
    }
    if (!ctx.handover) await hydrateDownloads(ctx);
  }

  // Plan 1.2 Task 8: the SW wait and all Drive work run after startup.
  if (ctx.auth.state() === 'signed-in') libraryStatus.set('refreshing');
  const sw = swWait ?? awaitReady().catch(() => undefined);
  ctx.serviceWorkerDecided = sw.then(() => undefined);
  const network = runStartupNetwork(ctx, sw);
  ctx.startupNetwork = () => network;
  return ctx;
}

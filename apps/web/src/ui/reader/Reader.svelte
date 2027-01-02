<script lang="ts">
  /**
   * Plan 4.2: an ebook, over the screen it was opened from. The text itself is a `BookView`; this holds what lies
   * around it, and says which pages were read (`ReadingPlace`): those that were turned to, never those looked up.
   */
  import type { PageCount } from '../../app/stats';
  import { unitsAt } from '../../core/stats/heardText';
  import { colourScreen, inSentence, nameOfDevice } from '../linked';
  import { bookKeys } from '../bookKeys';
  import { onDestroy, onMount, tick, untrack } from 'svelte';
  import { get, readable } from 'svelte/store';
  import type { OpenedBook, TocItem, Unreadable } from '../../app/reading';
  import { isOn, type PhoneState, type VoiceState } from '../../app/voice';
  import { NotOnDeviceError } from '../../core/reading/ebookFiles';
  import type { PlaceState } from '../../core/reading/readingPlace';
  import type { Hit } from '../../core/reading/bookText';
  import type { Note } from '../../core/reading/notes';
  import { PAGE_UNITS, pageOf, toFilePlace, toTextPlace, UNIT_MS, type Chapter, type TextPlace } from '../../core/reading/units';
  import type { FilePlace, Place } from '../../core/sync/place';
  import ReadListen from '../components/ReadListen.svelte';
  import HardcoverMark from '../components/hardcover/HardcoverMark.svelte';
  import Sheet from '../components/Sheet.svelte';
  import { dropLeftStep, historyStep } from '../historyStep';
  import { syncSigns } from '../stores/syncSigns';
  import { clearDue, clearEvery, appDark, eInk, isEInk } from '../stores/eInk';
  import { Pace, readerTakesKeys } from '../pageKeys';
  import Icon from '../icons/Icon.svelte';
  import { openLayer } from '../openLayers';
  import { bookPosition, bookUnits, placeAt } from './position';
  import { authState, detailsOf, editingBookId, getAppContext, indexEntries, library, libraryStatus, markToShow, noteUse, progressByBook, statusOf, triedBooks, type Bookmark } from '../stores/app';
  import type { BookView, Slide, createBookView, Shown, Why } from './bookView';
  import { brightness, createSlide, lightOf, slidesBrightness, veilOf } from './brightness';
  import { createBookSearch, type BookSearch } from './bookSearch';
  import { createBookPictures, type BookPictures } from './bookPictures';
  import type { LinkedDevice } from '../../app/links';
  import type { BookPicture } from '../../core/reading/pictures';
  import ScreenClearer from './ScreenClearer.svelte';
  import ContentsSheet from './ContentsSheet.svelte';
  import type { EPUB } from '../../vendor/foliate-js/epub';
  import type { OwnFamily } from './fonts';
  import { defaultLook, draw, dropOwnLook, loadLook, saveLook, type Look } from './look';
  import PageLines from './PageLines.svelte';
  import { isNight, loadThemes, saveThemes, type Theme } from './themes';
  import LookSheet from './LookSheet.svelte';
  import MarksSheet from './MarksSheet.svelte';
  import NavPanel from './NavPanel.svelte';
  import { canDock, loadPanels, mostPanel, NO_PANELS, panelWidth, savePanels, type Panels, type PanelTab } from './panels';
  import PictureView from './PictureView.svelte';
  import PictureList from './PictureList.svelte';
  import PinnedPane from './PinnedPane.svelte';
  import PlaceBar from './PlaceBar.svelte';
  import SearchSheet from './SearchSheet.svelte';
  import SkimSlider from './SkimSlider.svelte';
  import VoiceControls from './VoiceControls.svelte';
  import EndBar from '../components/EndBar.svelte';
  import NoteSheet from './NoteSheet.svelte';
  import { isTyping } from '../keyboard';
  import { googleFor } from '../../core/dictionary/words';
  import WordSheet from './WordSheet.svelte';
  import ExplainSheet from './ExplainSheet.svelte';
  import type { Explaining } from '../../app/explain';
  import { awayText, isLongAgo, LEAST_READ, RECAP_STAYS_TURNS } from './recap';
  import { earlierBooks, hasStory, storyOf } from '../stores/storySoFar';
  import './reader.css';

  let {
    bookId,
    onClose,
    onListen = undefined,
    opener = null,
    createView = undefined,
  }: {
    bookId: string;
    onClose: () => void;
    /** The player opens. The voice goes on if it speaks, and stays paused if not. */
    onListen?: () => void;
    /** Gets the focus when the book closes. */
    opener?: Element | null;
    /** Tests bring their own; the real one comes late, as only the reader needs the engine. */
    createView?: typeof createBookView;
  } = $props();

  const ctx = getAppContext()!;
  /** Between the reader's own layers and Back. */
  const STEP = 'readerLayer';
  /** Bard asks at every waking, mostly for a moment: that needs no word. */
  const ASKING_SHOWS_MS = 700;
  const OPENING_SHOWS_MS = 500;
  /** So many turns after the one that counted, the way back to the old page stays. */
  const BACK_STAYS_TURNS = 3;

  const book = $derived($library.books[bookId]);
  const isNarrated = $derived($indexEntries[bookId]?.ebook?.narrated === true);
  const title = $derived(book?.title ?? $indexEntries[bookId]?.meta.title ?? '');

  let host: HTMLElement;
  let makeView = $state<typeof createBookView>();
  let view: BookView | null = null;
  let opened = $state.raw<OpenedBook | null>(null);
  let chapters = $state.raw<{ list: Chapter[]; counted: boolean }>({ list: [], counted: false });
  let toc = $state.raw<TocItem[]>([]);
  let search = $state.raw<BookSearch | null>(null);
  let pictures = $state.raw<BookPictures | null>(null);
  let look = $state.raw<Look>(defaultLook());
  let own = $state(false);
  let themes = $state.raw<Theme[]>([]);
  let families = $state.raw<OwnFamily[]>([]);
  const darkDevice = window.matchMedia?.('(prefers-color-scheme: dark)');
  let prefersDark = $state(darkDevice?.matches ?? true);
  const night = $derived(isNight(look.mode, prefersDark));
  /** Of the theme editor: on the page only, until it is saved. */
  let trial = $state.raw<Theme | null>(null);
  const drawn = $derived(
    trial
      ? draw({ ...look, theme: trial.id }, { prefersDark, themes: [trial], own: families, eInk: $eInk })
      : draw(look, { prefersDark, themes, own: families, eInk: $eInk }),
  );
  $effect(() => {
    const onChange = (): void => void (prefersDark = darkDevice!.matches);
    darkDevice?.addEventListener?.('change', onChange);
    return () => darkDevice?.removeEventListener?.('change', onChange);
  });
  $effect(() => ctx.fonts?.families.subscribe((f) => (families = f)));

  let problem = $state<Unreadable | null>(null);
  let slow = $state(false);
  let missing = $state<{ place: TextPlace | null; offline: boolean } | null>(null);
  let gone = false;

  let shown = $state.raw<Shown | null>(null);
  let placeState = $state.raw<PlaceState>({ drive: 'asking', bar: null });
  let askingShows = $state(false);
  let controls = $state(true);
  /** As tall as Android's own bars are while they show. None: they aren't over the page, and stay. */
  let bars = $state.raw<{ top: string; bottom: string } | null>(null);
  let layer = $state<'look' | 'contents' | 'search' | 'marks' | 'picture' | 'link' | 'word' | 'explain' | 'note' | null>(null);
  /** `place`: where it was held; none for one that was typed. */
  let word = $state.raw<{ word: string; language: string; place: TextPlace | null }>({ word: '', language: '', place: null });
  /** Plan 8: of the word's sentence. */
  let explaining = $state.raw<Explaining | null>(null);
  let isTextMissing = $state(false);
  /** It is the story so far that is asked for, not a sentence. */
  let isRecap = $state(false);
  const canExplain = ctx.explain?.hasKey ?? readable(false);
  let footnote = $state.raw<Note | null>(null);
  let picture = $state.raw<{ src: string; alt: string } | null>(null);
  /** The picture that is open was chosen in the list of them all. */
  let listed = $state.raw<BookPicture | null>(null);
  let part = $state<'chapters' | 'pictures'>('chapters');
  let leaving = $state('');

  let unsorted = $state.raw<Bookmark[]>([]);
  let pane = $state(false);
  let usedPins = $state.raw<string[]>([]);

  let width = $state(window.innerWidth);
  let height = $state(window.innerHeight);
  const isBeside = $derived(width >= 900 || width > height * 1.3);

  /** Plan 6.1: on a large screen, what stays left of the page. Pinned pages lie there too. */
  let panels = $state.raw<Panels>(NO_PANELS);
  /** Android's keyboard makes the page lower: the panel that is typed in stays all the same. */
  let across = window.innerWidth;
  let tall = $state(window.innerHeight);
  function onResize(): void {
    tall = isTyping() && window.innerWidth === across ? Math.max(tall, window.innerHeight) : window.innerHeight;
    across = window.innerWidth;
  }
  const docks = $derived(canDock(width, tall));
  const side = $derived(opened ? panelWidth(panels, width, tall) : 0);
  const paneShows = $derived(pane && !docks);

  // ---- opening and closing ------------------------------------------------------

  const text = (p: FilePlace): TextPlace => toTextPlace(p, opened!.book.epub!.fileId, chapters.list);
  const filed = (p: TextPlace): FilePlace => toFilePlace(p, opened!.book.epub!.fileId, chapters.list);

  /** The first page has been drawn, or tried: from then on Bard may move it. */
  let ready: Promise<void>;
  let isReady: () => void;

  async function open(): Promise<void> {
    problem = null;
    missing = null;
    ready = new Promise((resolve) => (isReady = resolve));
    const waited = setTimeout(() => (slow = true), OPENING_SHOWS_MS);
    try {
      const goTo = async (p: FilePlace): Promise<void> => {
        await ready;
        view?.settle();
        isAway = false;
        const wasBehind = behind;
        behind = false;
        if (!(await show(text(p)))) {
          behind = wasBehind;
          throw new Error('This chapter is not here');
        }
        backTo = null;
        if (offer) offer = { ...offer, place: text(p) };
      };
      void ctx.fonts?.load();
      const [seen, mine, beside, now, make] = await Promise.all([
        loadLook(ctx.local, bookId),
        loadThemes(ctx.local),
        loadPanels(ctx.local),
        ctx.reading.open(bookId, goTo),
        createView ?? import('./bookView').then((m) => m.createBookView),
      ]);
      if (gone) return now.close();
      ({ look, own } = seen);
      themes = mine;
      panels = beside;
      opened = now;
      makeView = make;
      search = createBookSearch(now.files, () => chapters.list);
      const found = (pictures = createBookPictures(now.files, () => chapters.list, (now.engine as EPUB | undefined)?.resources?.cover?.href ?? null));
      stops.push(found.close);
      stops.push(
        now.chapters.subscribe((c) => (chapters = c)),
        now.toc.subscribe((t) => (toc = t)),
        now.place.state.subscribe((s) => (placeState = s)),
      );
      const count = (pageCount = ctx.stats?.open(bookId) ?? null);
      if (count) stops.push(count.close);
      void loadMarks();
      view = make(host, now, { look: drawn });
      view.onShown(onShown);
      view.onTap(onTap);
      view.onKey((e) => {
        onKey(e);
        for (const wants of bookKeys) wants(e);
      });
      view.onLink((link) => {
        if ('inside' in link) return void jump(link.inside);
        if ('note' in link) {
          footnote = link.note;
          layer = 'note';
          return;
        }
        leaving = link.outside;
        layer = 'link';
      });
      view.onPicture(showPicture);
      view.onSlide(slide);
      view.onWord((w) => {
        if (layer || !ctx.dictionary) return;
        view?.mark(w.place, w.length);
        word = w;
        layer = 'word';
      });
      view.onMissing((_, error) => {
        missing = { place: wanted, offline: error instanceof NotOnDeviceError };
        endWait(false);
      });
      // Known also when its page can't be shown: a jump from there leads back to it.
      // While the voice speaks, the page opens where it is.
      const spoken = ctx.voice?.spokenNow(bookId)?.place;
      counted = spoken ?? (now.start ? text(now.start) : null);
      await show(counted ?? { chapter: Math.max(0, chapters.list.findIndex((c) => c.units > 0)), unit: 0 });
    } catch (err) {
      if (!gone) problem = err instanceof Error && 'why' in err ? (err.why as Unreadable) : 'damaged';
      endWait(false);
    } finally {
      clearTimeout(waited);
      slow = false;
      isReady();
    }
  }

  // ---- for the statistics
  let pageCount: PageCount | null = null;
  /** Where a page is in the book is only known once all chapters are counted, which takes a while the first time. */
  function countPage(isStep: boolean): void {
    if (!shown || !chapters.counted || skim || flip) return;
    pageCount?.shown(unitsAt(shown.place, chapters.list), unitsAt(shown.end, chapters.list), isStep);
  }
  $effect(() => {
    if (chapters.counted) untrack(() => countPage(false));
  });

  const stops: Array<() => void> = [];
  function closeBook(): void {
    clearTimeout(skimSoon);
    clearTimeout(flipRests);
    if (backTo?.canStay) pageCount?.forget();
    view?.destroy();
    view = null;
    stops.splice(0).forEach((stop) => stop());
    opened?.close();
    opened = null;
  }

  // The library may come a moment after the page, and a book in it later still.
  let started = false;
  $effect(() => {
    if (started || (!book && $libraryStatus === 'refreshing')) return;
    started = true;
    untrack(() => void open());
  });

  /** Before the page leaves the document: what still moves counts. */
  const settle = (): void => view?.settle();
  function close(): void {
    settle();
    onClose();
  }

  function barsOver(): { top: string; bottom: string } | null {
    const probe = host.parentElement!.appendChild(document.createElement('i'));
    probe.style.cssText = 'position:absolute;visibility:hidden;padding:env(safe-area-inset-top) 0 env(safe-area-inset-bottom)';
    const { paddingTop: top, paddingBottom: bottom } = getComputedStyle(probe);
    probe.remove();
    return parseFloat(top) > 0 ? { top, bottom } : null;
  }

  onMount(() => {
    if (!layer) dropLeftStep(STEP);
    document.documentElement.classList.add('reader-open');
    if (ctx.hideSystemBars) bars = barsOver();
    host.focus({ preventScroll: true });
    const uncovered = openLayer(close); // below all that opens in it
    return () => {
      gone = true;
      if ($markToShow?.bookId === bookId) markToShow.set(null); // not at another time
      uncovered();
      ctx.systemBarsOver?.(get(appDark));
      if (bars) ctx.hideSystemBars?.(false);
      closeBook();
      document.documentElement.classList.remove('reader-open');
      const el = opener;
      if (el instanceof HTMLElement) queueMicrotask(() => document.contains(el) && el.focus({ preventScroll: true }));
    };
  });

  $effect(() => {
    const waits = placeState.drive === 'asking' && !!opened;
    if (!waits) return void (askingShows = false);
    const timer = setTimeout(() => (askingShows = true), ASKING_SHOWS_MS);
    return () => clearTimeout(timer);
  });

  $effect(() => ctx.systemBarsOver?.(drawn.dark));
  // Only the page while one reads. Again at each page: a swipe from the edge of the screen has brought them back.
  $effect(() => {
    void shown;
    if (bars) ctx.hideSystemBars?.(!controls);
  });
  // What Android's Back closes. The sheets see to themselves.
  $effect(() => (paneShows ? openLayer(() => (pane = false)) : undefined));
  $effect(() => (layer === 'picture' ? openLayer(closePicture) : undefined));

  // One step for all of them: from a word's sheet to its picture and back is no way of its own.
  const isCovered = $derived(layer !== null);
  /** Sheets of the app's own, opened from here: the page keeps still under them too. */
  const hasOver = $derived($detailsOf !== null || $editingBookId !== null || $statusOf !== null);
  $effect(() => {
    readerTakesKeys.set(!isCovered && !hasOver);
    return () => readerTakesKeys.set(false);
  });
  $effect(() => (isCovered ? historyStep(STEP, () => (layer = null)) : undefined));
  /** The word stays marked for as long as its meaning is asked for. */
  /** The picture that is open is the one of the word, not one of the book. */
  let ofWord = $state(false);
  const isAsking = $derived(!!word.place && (layer === 'word' || (layer === 'explain' && !isRecap) || (layer === 'picture' && ofWord)));
  $effect(() => (isAsking ? () => view?.mark(null) : undefined));

  function onOnline(): void {
    if (problem === 'offline') void open();
    else if (missing?.offline) retry();
  }

  // ---- pages ----------------------------------------------------------------------

  /** The page that counts: turned to, or where Bard went. Not one that was looked up. */
  let counted = $state.raw<TextPlace | null>(null);
  /** Where the way back leads, from the first jump on. */
  let backTo = $state.raw<{ place: TextPlace; page: number; isMark: boolean; /** Skimmed to: this page can become the place without turning one. */ canStay?: boolean } | null>(null);
  let turnsSince = 0;
  let isJump = false;
  let wanted: TextPlace | null = null;

  /** False when the page can't be shown; the one that shows stays. */
  async function show(p: TextPlace): Promise<boolean> {
    wanted = p;
    const isThere = (await view?.show(p)) ?? false;
    wanted = null;
    return isThere;
  }

  // Plan 4b: an e-ink screen keeps a trace of the pages before, until it is black and white once.
  let turnsKept = 0;
  let clearings = $state(0);
  function clearAfter(s: Shown): void {
    const from = shown?.place;
    if (!isEInk() || look.flow === 'scrolling' || !from || (from.chapter === s.place.chapter && from.unit === s.place.unit)) return;
    if (!clearDue(get(clearEvery), ++turnsKept, from.chapter !== s.place.chapter)) return;
    turnsKept = 0;
    clearings++;
  }

  function onShown(s: Shown, why: Why): void {
    if (flip && why === 'turn') return onFlipped(s);
    if (why !== 'layout' && !skim) clearAfter(s);
    shown = s;
    countPage(why !== 'layout');
    if (opened && (why === 'turn' || (said.playing && isSpokenHere()))) ctx.explain?.readTo(opened, s.place);
    if (why === 'turn') said.status === 'ready' || (quiet = true);
    if (skim) isAway = said.playing; // the page is under the finger, and doesn't go along with the voice
    else if (isAway && isSpokenHere()) isAway = false;
    else if (why === 'turn' && said.playing && !isSpokenHere()) isAway = true;
    else if (why === 'layout') follow();
    if (why !== 'layout') missing = null; // a turn that failed puts the old page back
    if (why === 'jump' && !isJump && !skim) counted = s.place;
    if (why === 'turn' || isJump) behind = false;
    if (why !== 'turn') return;
    controls = false;
    counted = s.place;
    if (isStoryOffered && ++storyTurns > STORY_STAYS_TURNS) isStoryOffered = false;
    if (offer && ++offer.turns > RECAP_STAYS_TURNS) offer = null;
    if (said.playing) backTo = null; // the way back is the one to the narrator
    if (backTo) backTo = ++turnsSince > BACK_STAYS_TURNS ? null : { ...backTo, canStay: false };
    void opened?.place.turned({ place: filed(s.place), atEnd: s.atEnd }).catch(() => {});
  }

  /** A look at another part of the book. It is no place until a page is turned there. */
  async function jump(p: TextPlace, { isMark = false } = {}): Promise<void> {
    view?.settle();
    const from = counted ?? shown?.place;
    if (!opened || !view) return;
    endWait(false); // it would speak from a page that is only looked at
    opened.place.jumped();
    isJump = true;
    try {
      if (!(await show(p))) return;
    } finally {
      isJump = false;
    }
    lookedAway(from, isMark);
  }

  /** Somewhere else in the book: the voice stays where it is, and so does the place. */
  function lookedAway(from: TextPlace | null | undefined, isMark: boolean): void {
    if (said.playing) isAway = !isSpokenHere();
    else leadBack(from, isMark);
  }

  /**
   * To the page before the first of several jumps; pages turned in between make a new one.
   */
  function leadBack(from: TextPlace | null | undefined, isMark: boolean): void {
    if (backTo && turnsSince === 0) backTo = { ...backTo, isMark, canStay: false };
    else if (from) backTo = { place: from, page: pageAt(from), isMark };
    turnsSince = 0;
  }

  async function goBack(): Promise<void> {
    swallowTap();
    const to = backTo;
    if (!to || !opened) return;
    // Pages were turned there: the old place has to be stored again.
    const wasRead = turnsSince > 0;
    if (to.canStay) pageCount?.forget();
    if (!(await show(to.place))) return;
    backTo = null;
    if (wasRead) await opened.place.turned({ place: filed(to.place), atEnd: false }).catch(() => {});
  }

  // ---- skimming (plan 11) ------------------------------------------------------------

  /** The page moves this long after the finger did, and no more often. */
  const SKIM_EVERY_MS = 120;
  /** An e-ink screen takes a while for each page: only where the finger rests. */
  const SKIM_RESTS_MS = 350;

  /** While the slider is held. `from`: the page that counts. `at`: in units of the whole book. */
  let skim = $state.raw<{ from: TextPlace | null; /** The page it was picked up at, which can be one that was only looked at. */ began: TextPlace; at: number } | null>(null);
  let skimSoon: ReturnType<typeof setTimeout> | undefined;
  let skimShows = false;
  let skimMoves = 0;

  function skimTo(at: number): void {
    if (!opened || !view || !shown) return;
    if (!skim) {
      view.settle();
      endWait(false);
      if (backTo?.canStay) pageCount?.forget(); // another look, from a page that was one too
      opened.place.jumped();
      if (said.playing) isAway = true;
    }
    skimMoves++;
    skim = skim ? { ...skim, at } : { from: counted ?? shown.place, began: shown.place, at };
    if (isEInk()) clearTimeout(skimSoon);
    else if (skimSoon !== undefined) return;
    skimSoon = setTimeout(() => void showSkimmed(), isEInk() ? SKIM_RESTS_MS : SKIM_EVERY_MS);
  }

  /** One after another: a chapter can take longer to come than the finger to go on. */
  async function showSkimmed(): Promise<void> {
    skimSoon = undefined;
    if (!skim || skimShows) return;
    const { at } = skim;
    skimShows = true;
    try {
      const to = placeAt(chapters.list, at);
      if (!isHere(to)) await show(to);
    } finally {
      skimShows = false;
    }
    if (skim && skim.at !== at && skimSoon === undefined) skimSoon = setTimeout(() => void showSkimmed(), 0);
  }

  /** The page stays where it was let go, as after any look at another part of the book. `isOver`: it goes back to where it was picked up. */
  async function endSkim(isOver = false): Promise<void> {
    if (!skim) return;
    clearTimeout(skimSoon);
    skimSoon = undefined;
    const { from, began, at } = skim;
    const to = isOver ? began : placeAt(chapters.list, at);
    const moves = ++skimMoves;
    if (skimShows || !isHere(to)) await show(to);
    if (gone || moves !== skimMoves) return; // picked up again
    skim = null;
    if (from && isHere(from)) {
      if (said.playing) isAway = !isSpokenHere();
      // Back at the page of before the first look: nothing leads anywhere.
      if (backTo?.canStay || (backTo && turnsSince === 0)) backTo = null;
      return;
    }
    lookedAway(from, false);
    if (backTo && !said.playing) backTo = { ...backTo, canStay: true };
    countPage(true);
    if (isEInk() && get(clearEvery) !== 'never') {
      turnsKept = 0;
      clearings++;
    }
  }

  /** The page that was skimmed to is where the book is now. Nobody read up to it, so it never ends the book. */
  async function stay(): Promise<void> {
    swallowTap();
    if (!opened || !shown) return;
    backTo = null;
    counted = shown.place;
    ctx.explain?.readTo(opened, shown.place);
    await opened.place.turned({ place: filed(shown.place), atEnd: false }).catch(() => {});
  }

  // ---- a page button that is held, on an e-ink screen ----------------------------------

  /** Without a word of the button it was let go: the repeats come much closer, and a device may not say when it is over. */
  const FLIP_RESTS_MS = 700;
  const pace = new Pace();
  /** Where the reader was when the button went down, and the way back that there was. */
  let pressed: { from: TextPlace; page: number; backTo: typeof backTo } | null = null;
  /** Pages go by, and none of them counts. `ends`: the button was let go while the next one was on its way. */
  let flip: { pages: number; isMoving: boolean; ends: boolean } | null = null;
  let flipRests: ReturnType<typeof setTimeout> | undefined;

  function pressPage(by: 1 | -1): unknown {
    endFlip();
    pace.press();
    const from = counted ?? shown?.place;
    pressed = from ? { from, page: pageAt(from), backTo } : null;
    return by > 0 ? view?.next() : view?.prev();
  }

  /** Again and again while it is held. It pages itself on, so that no page comes after the button was let go. */
  async function holdPage(by: 1 | -1): Promise<void> {
    if (!pressed || !view) return;
    clearTimeout(flipRests);
    flipRests = setTimeout(endFlip, FLIP_RESTS_MS);
    if (flip?.isMoving || !pace.isDue()) return;
    flip = { pages: flip?.pages ?? 0, isMoving: true, ends: false };
    const mine = flip;
    try {
      await (by > 0 ? view.next() : view.prev());
      view?.settle(); // a page that scrolls tells of it later
    } finally {
      pace.turned();
      mine.isMoving = false;
      if (mine.ends) endFlip();
    }
  }

  function onFlipped(s: Shown): void {
    if (!flip || !opened || !pressed) return;
    const isFirst = flip.pages++ === 0;
    shown = s;
    missing = null;
    if (said.playing) return void (isAway = true);
    if (!isFirst) return;
    // The page that the press itself turned was the first of them: that isn't where the book is either.
    opened.place.jumped();
    counted = pressed.from;
    void opened.place.turned({ place: filed(pressed.from), atEnd: false }).catch(() => {});
  }

  /** The same as after skimming: turning a page stays there, and so does "Stay here". */
  function endFlip(): void {
    clearTimeout(flipRests);
    if (flip?.isMoving) return void (flip.ends = true);
    const was = flip;
    flip = null;
    if (!was?.pages || !pressed || gone) return;
    if (said.playing) isAway = !isSpokenHere();
    else if (isHere(pressed.from)) backTo = null;
    else {
      // Looked further from a page that was only looked at: back leads to where all of it began.
      const { from, page } = pressed.backTo?.canStay ? { from: pressed.backTo.place, page: pressed.backTo.page } : pressed;
      backTo = { place: from, page, isMark: false, canStay: true };
      turnsSince = 0;
    }
    countPage(true);
    if (get(clearEvery) !== 'never') {
      turnsKept = 0;
      clearings++;
    }
  }
  const onKeyUp = (e: KeyboardEvent): void => void ((e.key === 'PageDown' || e.key === 'PageUp') && endFlip());

  // ---- the voice -------------------------------------------------------------------

  let said = $state.raw<VoiceState>({ bookId: null, playing: false, sentence: null, status: 'ready', speed: 1 });
  /** The reader looks at another page than the one that is spoken. */
  let isAway = $state(false);
  /** What the voice had to say was seen. */
  let quiet = $state(false);
  const isSpokenHere = (): boolean => !!said.sentence && !!shown && isOn(said.sentence, shown);

  // Whether it is narrated may be known a moment after it opened.
  $effect(() => {
    const now = opened;
    if (!now || !isNarrated) return;
    return untrack(() => {
      noteUse(ctx, bookId, 'read');
      const leave = ctx.voice.attach(now, pageNow);
      const stop = ctx.voice.state.subscribe(hear);
      return () => {
        stop();
        leave();
      };
    });
  });

  /** The voice can be that of a paired phone. */
  let phone = $state.raw<PhoneState | null>(null);
  $effect(() => ctx.voice?.phone?.state.subscribe((s) => (phone = s)));
  const phoneName = $derived(phone?.name || 'Your phone');

  /** The voice went on while nobody looked, and the page didn't turn along. */
  let behind = false;
  const isHidden = (): boolean => document.visibilityState === 'hidden';
  /** Listen was tapped after Play: the player comes as soon as it speaks. */
  let toPlayer = false;
  const pageNow = (): { place: TextPlace; end: TextPlace } | null => {
    const s = behind ? said.sentence : null;
    return s ? { place: s.place, end: { chapter: s.place.chapter, unit: s.place.unit + s.units } } : shown;
  };

  function hear(next: VoiceState): void {
    const before = said;
    said = next;
    pageCount?.spoken(next.playing, next.sentence ? unitsAt(next.sentence.place, chapters.list) : undefined);
    if (next.status !== before.status) quiet = false;
    if (next.sentence !== before.sentence || next.playing !== before.playing) mark();
    if (before.playing && !next.playing && next.sentence) {
      // From here on the page counts again: where the voice stopped is a way back.
      counted = next.sentence.place;
      // It read on, as turning does: a way back from before leads away from this place.
      turnsSince = Math.max(turnsSince, 1);
      if (isAway) leadBack(counted, false);
      isAway = false;
    } else {
      // A moment after a pause the exact sentence can be a later one.
      const wentOn = isHidden() && !!next.sentence && next.sentence.index !== before.sentence?.index;
      if (next.playing && isAway && !skim && isSpokenHere()) isAway = false;
      if (next.playing || behind || wentOn) follow(wentOn);
    }
    if (toPlayer && next.status !== 'getting') {
      toPlayer = false;
      if (next.playing) void openPlayer();
    }
  }

  function mark(): void {
    // Not on a page that is only looked at: all of it would be faint.
    const dim = drawn.voiceDim && said.playing && !isAway;
    view?.speak(look.voiceMark || dim ? (said.sentence?.place ?? null) : null, said.sentence?.units, dim);
  }
  $effect(() => {
    void isAway;
    untrack(mark);
  });

  /** To the page that is spoken, unless the reader looks at another one, or nobody looks. */
  function follow(wentOn = false): void {
    const { sentence, playing } = said;
    if (!(playing || behind || wentOn) || !sentence || isAway || skim || !shown) return;
    const { place } = sentence;
    // It turns when a sentence begins on another page, not for the end of a long one.
    const isHere = isUpTo(shown.place, place) && !isUpTo(shown.end, place);
    if (isHere || (isSpokenHere() && isJustOver(place))) return void (behind = false);
    if (isHidden()) return void (behind = true);
    void show(place).then((isThere) => isThere && (behind = false));
  }
  /** Begun on the page before, which was left at its last word. */
  const isJustOver = (p: TextPlace): boolean => !isUpTo(shown!.place, p);

  async function toNarrator(): Promise<void> {
    swallowTap();
    isAway = false;
    if (said.sentence) await show(said.sentence.place);
  }

  /** Play was tapped before the book was there, which on a slow device takes seconds: it waits for it, unless it can't be shown: sound that comes much later is a surprise. */
  let waits = $state(false);
  let goOn: ((isThere: boolean) => void) | null = null;
  function endWait(isThere: boolean): void {
    waits = false;
    goOn?.(isThere);
    goOn = null;
  }
  $effect(() => {
    if (opened && shown) untrack(() => endWait(true));
  });
  function bookThere(): Promise<boolean> {
    endWait(false);
    waits = true;
    return new Promise((resolve) => (goOn = resolve));
  }

  /** What waits for the book is Play, and not Listen. */
  let playWaits = false;
  async function canStart(plays: boolean): Promise<boolean> {
    if (!(opened && shown)) {
      if (problem || missing) return false;
      const isThere = bookThere();
      playWaits = plays;
      if (!(await isThere) || gone) return false;
    }
    view?.settle();
    quiet = false;
    isAway = false;
    return true;
  }

  async function play(): Promise<void> {
    if (await canStart(true)) await ctx.voice.play();
  }

  /** Google lies over the lower part of the page. */
  function searchOver(text: string): void {
    ctx.searchOver?.(googleFor(text), drawn.dark).catch(() => window.open(googleFor(text), '_blank', 'noopener'));
  }

  /** The sentence of the word that was held. */
  async function explain(place: TextPlace): Promise<void> {
    explaining = null;
    isTextMissing = false;
    isRecap = false;
    layer = 'explain';
    const held = word;
    const isStill = (): boolean => !gone && word === held && layer === 'explain';
    try {
      const it = await ctx.explain!.open(opened!, place, word.language);
      if (!isStill()) return;
      explaining = it;
      view?.mark(it.place, it.length);
    } catch {
      if (isStill()) isTextMissing = true;
    }
  }

  // ---- "Where was I?"

  /** `place`: where they had stopped. Not where they look now: that can be the end of the book, for its list of people. */
  let offer = $state.raw<{ says: string; place: TextPlace; turns: number } | null>(null);
  let offeredFor = 0;
  $effect(() => {
    const { drive, bar } = placeState;
    // Until Drive has answered, they may have read yesterday on another device.
    if (!shown || drive !== 'asked' || bar?.kind === 'elsewhere') return;
    untrack(() => {
      const since = opened?.place.readBefore;
      const now = Date.now();
      if (!since || since === offeredFor || !isLongAgo(since, now) || !counted || $progressByBook[bookId]?.finished) return;
      if (unitsAt(counted, chapters.list) < LEAST_READ) return;
      offeredFor = since;
      offer = { says: awayText(since, now), place: counted, turns: 0 };
    });
  });

  // ---- the story so far: at the start of the next book of a series
  /** By then they are past the cover and the title page, and have begun. */
  const STORY_STAYS_TURNS = 4;
  const story = $derived(hasStory(bookId));
  const earlier = $derived(earlierBooks(bookId));
  let isStoryOffered = $state(false);
  let storyTurns = 0;
  let wasStoryAsked = false;
  $effect(() => {
    if (!shown || wasStoryAsked || placeState.drive !== 'asked') return;
    wasStoryAsked = true;
    isStoryOffered = $story;
  });

  // ---- only tried, without counting as started
  let isTrySaid = $state(false);
  let tryFailed = $state(false);
  const isTried = $derived($triedBooks.has(bookId) && !$progressByBook[bookId]?.finished);
  async function countIt(): Promise<void> {
    tryFailed = false;
    await ctx.services.setTried(bookId, false).catch(() => (tryFailed = true));
    host.focus({ preventScroll: true });
  }

  async function tellWhereIWas(): Promise<void> {
    const { place } = offer!;
    explaining = null;
    isTextMissing = false;
    isRecap = true;
    layer = 'explain';
    const isStill = (): boolean => !gone && isRecap && layer === 'explain';
    try {
      const it = await ctx.explain!.recap(opened!, place, bookLanguage());
      if (isStill()) explaining = it;
    } catch {
      if (isStill()) isTextMissing = true;
    }
  }

  /** From a word that was held. */
  async function listenFrom(place: TextPlace): Promise<void> {
    view?.settle();
    quiet = false;
    isAway = false;
    await ctx.voice.playFrom(place);
  }

  async function skip(by: 1 | -1): Promise<void> {
    view?.settle();
    quiet = false;
    const to = await ctx.voice.skip(by);
    if (!to || gone) return;
    isAway = false;
    mark();
    if (!isHere(to.place)) await show(to.place);
  }
  const isHere = (place: TextPlace): boolean => !!shown && isUpTo(shown.place, place) && !isUpTo(shown.end, place);

  /** The player comes as the voice is, speaking or paused. The page stays when there is nothing to listen to from here. */
  async function listen(): Promise<void> {
    if (!said.playing || phone?.follows) {
      if (phone?.follows) ctx.voice.phone?.leave();
      if (said.status === 'getting') return void (toPlayer = true); // Play was tapped just before
      const plays = waits && playWaits;
      if (!(await canStart(plays))) return;
      const isReady = plays ? await ctx.voice.play().then(() => said.playing) : await ctx.voice.ready();
      if (gone || !isReady) return;
    }
    await openPlayer();
  }

  /** A sheet opened while the voice got ready goes first, with its step in the browser's history. */
  async function openPlayer(): Promise<void> {
    if (layer) {
      const left = history.state?.[STEP] ? new Promise((r) => window.addEventListener('popstate', () => setTimeout(r), { once: true })) : null;
      layer = null;
      await left;
      if (gone) return;
    }
    noteUse(ctx, bookId, 'listen');
    onListen?.();
  }

  const voiceText = $derived.by((): string | null => {
    if (quiet) return null;
    switch (said.status) {
      case 'ready': case 'getting': return null;
      case 'changed': return 'This book has a newer version in Drive. Close it and open it again to listen.';
      case 'phone': return `Bard can't reach ${inSentence(phoneName)}. Open Bard on it, and try again.`;
      case 'over': return 'Nothing more is read aloud from here on.';
      case 'offline': return 'Listening to this book needs a connection the first time.';
      case 'sound': return navigator.onLine === false ? 'The narration needs a connection.' : "Bard couldn't play the narration.";
      default: return "This book has no narration that Bard can play.";
    }
  });
  let gettingShows = $state(false);
  $effect(() => {
    if (said.status !== 'getting') return void (gettingShows = false);
    const timer = setTimeout(() => (gettingShows = true), OPENING_SHOWS_MS);
    return () => clearTimeout(timer);
  });

  function retry(): void {
    swallowTap();
    const place = missing?.place;
    missing = null;
    // With a page there, it is a look at another one, with a way back.
    if (place) void (shown ? jump(place) : show(place));
  }

  const position = $derived(bookPosition(chapters.list, shown));
  const pageAt = (p: TextPlace): number => pageOf(filed(p).bookPositionMs);

  const note = $derived.by(() => {
    if (gettingShows) return 'Getting the narration…';
    if (askingShows) return 'Checking your place…';
    return placeState.drive === 'offline' ? 'Offline, your place is kept here' : '';
  });
  const pagesLeft = $derived.by(() => {
    if (!shown) return '';
    const left = shown.pages - shown.page;
    return left <= 0 ? 'Last page of chapter' : left === 1 ? '1 page left in chapter' : `${left} pages left in chapter`;
  });

  // ---- fingers and keys --------------------------------------------------------------

  /**
   * The second tap of a double one lands on the page when the first closed what lay over it. The page is a document of
   * its own, so `swallowSecondTap` doesn't see it.
   */
  let deafUntil = 0;
  const swallowTap = (): void => void (deafUntil = performance.now() + 400);
  $effect(() => (layer || hasOver ? swallowTap : undefined));

  function onTap(zone: 'left' | 'middle' | 'right'): void {
    if (zone === 'middle') controls = !controls;
    else if (!look.tapTurns) controls = !controls;
    else if (performance.now() < deafUntil) return;
    else if (look.bothForward) void view?.next();
    else void ((zone === 'left') !== look.swapSides ? view?.left() : view?.right());
  }

  const hand = createSlide(ctx.screenLight);
  let slides = $state(false);
  let resting: ReturnType<typeof setTimeout> | undefined;
  const slide: Slide = {
    start() {
      if (!$slidesBrightness || $eInk || layer || hasOver) return false;
      clearTimeout(resting);
      slides = true;
      hand.start();
      return true;
    },
    by: hand.by,
    end() {
      hand.end();
      resting = setTimeout(() => (slides = false), 150);
    },
  };
  const level = $derived($eInk ? null : $brightness);
  const light = $derived(level === null ? null : lightOf(level));
  $effect(() => ctx.screenLight?.set(light));
  // The rest of Bard is as bright as the device.
  $effect(() => () => {
    clearTimeout(resting);
    ctx.screenLight?.set(null);
  });

  /** To a bar about another device. */
  function answer(act: () => void): void {
    swallowTap();
    act();
  }

  const SCROLLS = ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End'];

  /** From the page and from around it. A sheet that is open hears its keys itself, and closes after this. */
  function onKey(e: KeyboardEvent): void {
    if (layer === 'picture' && e.key === 'Escape') {
      e.stopImmediatePropagation(); // or the word's sheet below it closes with it
      return closePicture();
    } // the sheets do it themselves
    // A question over the reader, such as the one about two places.
    if (layer || hasOver || document.querySelector('.conflict') || (e.target as Element | null)?.closest?.('[aria-modal="true"]') || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
    // Around the page, some keys have a use of their own.
    const at = (e.target as Element | null)?.closest?.('button, a, input');
    if (at && at.ownerDocument === document && (e.key === ' ' || (at.matches('input') && !(e.key === 'Escape' && at.closest('.reader-side'))))) return;
    // These scroll a list that has the focus.
    if (SCROLLS.includes(e.key) && (e.target as Element | null)?.closest?.('.reader-side-body')) return;
    const by = e.key === 'PageDown' ? 1 : e.key === 'PageUp' ? -1 : 0;
    const act = by && isEInk() ? () => (e.repeat ? holdPage(by) : pressPage(by)) : keyAction(e);
    if (!act) return;
    e.preventDefault();
    act();
  }

  function keyAction(e: KeyboardEvent): (() => unknown) | null {
    switch (e.key) {
      case 'ArrowLeft': return () => view?.left();
      case 'ArrowRight': return () => view?.right();
      case 'ArrowUp': case 'PageUp': return () => view?.prev();
      case 'ArrowDown': case 'PageDown': return () => view?.next();
      case ' ': return () => (e.shiftKey ? view?.prev() : view?.next());
      case 'Home': return () => edge('start');
      case 'End': return () => edge('end');
      case 'p': return isNarrated ? () => (waits ? endWait(false) : said.playing ? ctx.voice.pause() : play()) : null;
      case 'Escape': return () => (paneShows ? (pane = false) : (e.target as Element | null)?.closest?.('.reader-side') ? closePanel() : close());
      default: return null;
    }
  }

  async function edge(which: 'start' | 'end'): Promise<void> {
    const from = counted;
    if (!opened || !view) return;
    endWait(false);
    opened.place.jumped();
    isJump = true;
    if (await view.edge(which).finally(() => (isJump = false))) lookedAway(from, false);
  }

  /** The picture lies over a word's meaning. */
  const closePicture = (): void => void (layer = ofWord ? 'word' : listed && !side ? 'contents' : null);

  function showPicture(src: string, alt: string, forWord = false): void {
    picture = { src, alt };
    ofWord = forWord;
    listed = null;
    layer = 'picture';
  }

  /** The reader is as far, or looks at it. What comes before the story is for the eyes at once. */
  function isKnownPicture({ place }: BookPicture): boolean {
    if ($progressByBook[bookId]?.finished || place.chapter < ($pictures?.firstChapter ?? 0)) return true;
    const isOnPage = !!shown && isUpTo(shown.place, place) && !isUpTo(shown.end, place);
    return isOnPage || (!!counted && isUpTo(place, counted));
  }
  /** Its own name, or that of its part of the book. */
  const nameOfPicture = (p: BookPicture): string => p.name || (toc[entryAt(p.place)]?.title ?? 'Picture');
  function openListed(p: BookPicture, src: string): void {
    showPicture(src, nameOfPicture(p));
    listed = p;
  }
  const markOfPicture = $derived.by(() => {
    if (!listed) return undefined;
    const { chapter, unit } = listed.place;
    return marks.find((m) => {
      const at = placeOfMark(m);
      return at.chapter === chapter && at.unit === unit;
    });
  });
  async function pinPicture(p: BookPicture): Promise<void> {
    const mark = markOfPicture;
    await changeMarks(mark ? ctx.services.editPageMark(bookId, mark.id, { pinned: !mark.pinned }) : ctx.services.addPageMark(bookId, filed(p.place), nameOfPicture(p), true));
  }

  function setPanels(change: Partial<Panels>): void {
    if (change.tab === 'pinned' || (change.left && panels.tab === 'pinned')) pinOrder = usedPins;
    panels = { ...panels, ...change };
    void savePanels(ctx.local, panels).catch(() => {});
  }
  function closePanel(): void {
    setPanels({ left: false });
    host.focus({ preventScroll: true }); // the button with the focus is gone
  }
  const TAB = '.reader-side [aria-selected="true"]';
  /** What had the focus is gone, or something new has come. */
  async function focusOn(selector: string): Promise<void> {
    await tick();
    host.parentElement?.querySelector<HTMLElement>(selector)?.focus();
  }
  function openPanel(): void {
    setPanels({ left: true });
    void focusOn(TAB);
  }
  /** In the panel beside the page where there is room for one, else over the page. */
  function openPart(tab: Exclude<PanelTab, 'pinned'>): void {
    if (tab === 'contents') part = 'chapters';
    if (!docks) return void (layer = tab);
    setPanels({ left: true, tab });
    void focusOn(tab === 'search' ? '.reader-side .reader-search' : TAB);
  }
  // The window has grown, and what lay over the page stands beside it now.
  $effect(() => {
    if (!side || (layer !== 'contents' && layer !== 'marks' && layer !== 'search')) return;
    const tab = layer;
    untrack(() => {
      layer = null;
      setPanels({ tab });
    });
  });

  /** Something was picked in a sheet: it closes first, so that the page is there when it moves. */
  function pick(go: () => unknown): void {
    layer = null;
    if (side) host.focus({ preventScroll: true }); // the next key turns the page
    void go();
  }

  // ---- the look ----------------------------------------------------------------------

  async function changeLook(next: Look, only: boolean): Promise<void> {
    if (own && !only) next = await dropOwnLook(ctx.local, bookId).catch(() => next);
    look = next;
    own = only;
    await saveLook(ctx.local, bookId, next, only).catch(() => {});
  }
  /** One tap between the light and the dark of the theme that is chosen, or black and white on an e-ink screen. */
  function swapLight(): void {
    void changeLook({ ...look, ...($eInk ? { inkNight: !drawn.dark } : { mode: drawn.dark ? 'light' : 'dark' }) }, own);
  }
  // Also when the device goes dark, a theme is changed, or a font comes.
  $effect(() => {
    const now = drawn;
    untrack(() => {
      view?.setLook(now);
      mark();
    });
  });
  function changeThemes(next: Theme[]): void {
    themes = next;
    void saveThemes(ctx.local, next).catch(() => {});
  }

  /** The device lets the screen go off again by itself when the page is hidden. */
  const screenLock = ctx.createScreenLock?.({ onRefused: () => {} });
  // Nobody touches the page while the phone reads it aloud.
  $effect(() => screenLock?.set((look.awake || (!!phone?.follows && said.playing)) && !!opened));
  onDestroy(() => screenLock?.dispose());

  interface Battery extends EventTarget {
    level: number;
  }
  let battery = $state<number | null>(null);
  $effect(() => {
    if (!look.battery && layer !== 'look') return;
    let from: Battery | null = null;
    let over = false;
    const tell = (): void => void (battery = from?.level ?? null);
    void (navigator as { getBattery?: () => Promise<Battery> }).getBattery?.().then((b) => {
      if (over) return;
      from = b;
      tell();
      b.addEventListener('levelchange', tell);
    }, () => {});
    return () => {
      over = true;
      from?.removeEventListener('levelchange', tell);
    };
  });

  const bookLanguage = (): string => {
    const said = [(opened?.engine as EPUB | undefined)?.metadata?.language].flat()[0];
    return typeof said === 'string' ? said : '';
  };
  /** An e-ink screen shows no colours, and another one may be at hand. */
  const others = ctx.links?.devices;
  let screen = $state.raw<LinkedDevice | null>(null);
  $effect(() => others?.subscribe((all) => (screen = colourScreen(all))));
  const other = $derived(screen && { name: nameOfDevice(screen), byItself: $eInk, show: () => ctx.links!.send(screen!.id, { t: 'word', word: word.word, language: word.language }) });
  $effect(() => {
    if (layer === 'word' && $eInk) ctx.links?.hurry();
  });
  function lookUpTyped(typed: string): void {
    word = { word: typed, language: bookLanguage(), place: null };
    layer = 'word';
  }

  // ---- contents, search, bookmarks -------------------------------------------------------

  const isUpTo = (a: TextPlace, b: TextPlace): boolean => a.chapter < b.chapter || (a.chapter === b.chapter && a.unit <= b.unit);
  const entryAt = (p: TextPlace): number => toc.map((item) => isUpTo(item.place, p)).lastIndexOf(true);
  const current = $derived(shown ? entryAt(shown.place) : -1);

  const skimMost = $derived(Math.max(1, bookUnits(chapters.list) - 1));
  const pagesInBook = $derived(pageOf(skimMost * UNIT_MS));
  const skimPlace = $derived(skim ? placeAt(chapters.list, skim.at) : (shown?.place ?? null));
  const skimPage = $derived(skimPlace ? `Page ${pageAt(skimPlace)} of ${pagesInBook}` : '');
  const skimPart = $derived(skimPlace ? (toc[entryAt(skimPlace)]?.title ?? '') : '');
  /** Of the outermost entries: more would be a grey line. */
  const skimStarts = $derived(toc.filter((t) => t.level === 0).map((t) => unitsAt(t.place, chapters.list)));
  const skimOrigin = $derived.by(() => {
    const p = skim?.from ?? backTo?.place;
    return p ? unitsAt(p, chapters.list) : null;
  });

  async function goToEntry(item: TocItem): Promise<void> {
    const place = (await opened?.placeOf(item.href)) ?? item.place;
    await jump(place);
  }
  async function goToHit(hit: Hit): Promise<void> {
    await jump(hit.place);
    view?.mark(hit.place, hit.units);
  }
  const groupOf = (hit: Hit): string => toc[entryAt(hit.place)]?.title ?? title;

  async function loadMarks(): Promise<void> {
    const [list, used] = await Promise.all([
      ctx.services.loadBookmarks(bookId).catch(() => []),
      ctx.local.get<string[]>(`reading-pins/${bookId}`).catch(() => undefined),
    ]);
    // In this order: the side panel may show the last used one at once.
    pinOrder = usedPins = used ?? [];
    unsorted = list;
  }
  const changeMarks = async (change: Promise<Bookmark[]>): Promise<void> => {
    const list = await change.catch(() => null);
    if (list && !gone) unsorted = list;
  };

  const placeOfMark = (m: Place): TextPlace => text({ partFileId: m.partFileId ?? '', partOffsetMs: m.partOffsetMs ?? 0, bookPositionMs: m.bookPositionMs });
  /** By their place in the text: what they say of the whole book may come from before it was counted. */
  // Chosen in the search from anywhere: a jump like one from the list, once the first page is there.
  $effect(() => {
    const asked = $markToShow;
    if (!opened || asked?.bookId !== bookId) return;
    void ready.then(() => {
      if (gone || !opened || get(markToShow) !== asked) return;
      markToShow.set(null);
      const at = placeOfMark(asked.mark);
      void jump(at, { isMark: true }).then(() => void (asked.units && view?.mark(at, asked.units)));
    });
  });
  const marks = $derived.by((): Bookmark[] => {
    if (!opened) return [];
    const placed = unsorted.map((m) => ({ m, p: placeOfMark(m) }));
    return placed.sort((a, b) => a.p.chapter - b.p.chapter || a.p.unit - b.p.unit).map(({ m }) => m);
  });
  const marked = $derived.by(() => {
    if (!shown || !opened) return undefined;
    const { place, end } = shown;
    return marks.find((m) => {
      const { chapter, unit } = placeOfMark(m);
      return chapter === place.chapter && (unit === place.unit || (unit > place.unit && unit < end.unit));
    });
  });

  async function markPage(pinned: boolean): Promise<void> {
    if (!opened || !shown) return;
    const { place, end } = shown;
    const name = (await opened.headingOf(place, end)) ?? toc[entryAt(place)]?.title ?? `Page ${pageAt(place)}`;
    await changeMarks(ctx.services.addPageMark(bookId, filed(place), name, pinned));
  }

  /** This page, whether it has a bookmark already or not. */
  async function markPin(): Promise<void> {
    if (marked) await changeMarks(ctx.services.editPageMark(bookId, marked.id, { pinned: true }));
    else await markPage(true);
    await focusOn(TAB);
  }

  async function unpin(m: Bookmark, docked: boolean): Promise<void> {
    await changeMarks(ctx.services.editPageMark(bookId, m.id, { pinned: false }));
    if (docked && pins.length === 0) await focusOn(TAB);
  }

  /** In the order of their last use when the pane opened: they don't change places under the finger. */
  let pinOrder = $state.raw<string[]>([]);
  const pins = $derived.by(() => {
    const rank = (m: Bookmark): number => (pinOrder.includes(m.id) ? pinOrder.indexOf(m.id) : pinOrder.length);
    return marks.filter((m) => m.pinned).sort((a, b) => rank(a) - rank(b));
  });
  $effect(() => {
    if (paneShows && pins.length === 0) pane = false;
  });
  function togglePane(): void {
    if (pane) pane = false;
    else if (!marks.some((m) => m.pinned)) layer = 'marks';
    else {
      pinOrder = usedPins;
      pane = true;
      controls = false;
    }
  }
  function usePin(m: Bookmark): void {
    usedPins = [m.id, ...usedPins.filter((id) => id !== m.id)].slice(0, 50);
    void ctx.local.set(`reading-pins/${bookId}`, usedPins).catch(() => {});
  }

  // ---- words ------------------------------------------------------------------------------

  const problemText = $derived.by(() => {
    if (problem === 'offline') return $authState === 'expired' ? 'Your Google session expired.' : 'This book needs a connection the first time you open it.';
    if (problem === 'fixed') return "This book has fixed pages, which Bard can't show yet.";
    if (problem === 'protected') return "Protected, can't be opened";
    if (problem === 'gone') return "This book isn't in your library.";
    return "Bard couldn't open this book.";
  });
  const leavingName = $derived.by(() => {
    try {
      const url = new URL(leaving);
      return url.protocol === 'mailto:' ? url.pathname : url.host;
    } catch {
      return leaving;
    }
  });

  async function signIn(): Promise<void> {
    await ctx.auth.signIn().catch(() => {});
    if (problem) void open();
  }

  const voiceButtons = $derived({
    said: waits ? { ...said, status: 'getting' as const } : said,
    onPlay: () => void play(),
    onPause: () => (waits ? endWait(false) : ctx.voice.pause()),
    onSkip: (by: 1 | -1) => void skip(by),
    onSpeed: phone?.follows ? undefined : (rate: number) => ctx.voice.setSpeed(rate),
  });
  const leftText = $derived(note || pagesLeft);
  const c = $derived(drawn.colours);
</script>

<svelte:document onvisibilitychange={() => follow()} />
<svelte:window onresize={onResize} onkeydown={onKey} onkeyup={onKeyUp} onpopstate={settle} ononline={onOnline} bind:innerWidth={width} bind:innerHeight={height} />

<div
  class={['reader', paneShows ? (isBeside ? 'pane-beside' : 'pane-below') : '', skim ? 'skims' : '', drawn.dark ? '' : 'light', bars ? 'full' : '', side ? 'docked' : '']}
  role="region"
  aria-label={title ? `Reading ${title}` : 'Reading'}
  style:--left={side ? `${side}px` : null}
  style:--page={c.bg}
  style:--ink={c.ink}
  style:--ink-dim={c.dim}
  style:--bar={c.bar}
  style:--line={c.line}
  style:--acc={c.acc}
  style:--on-acc={c.on}
  style:--bars-top={bars?.top}
  style:--bars-bottom={bars?.bottom}
>
  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <div class="reader-page" bind:this={host} tabindex="0" role="document" aria-label="The book's page"></div>

  {#if problem}
    <div class="reader-message">
      <p role="alert">{problemText}</p>
      <div class="reader-actions">
        {#if problem === 'offline' && $authState === 'expired'}
          <button class="reader-strong" onclick={() => void signIn()}>Sign in again</button>
        {:else if problem === 'offline' || problem === 'damaged'}
          <button class="reader-strong" onclick={() => void open()}>Try again</button>
        {/if}
        <button onclick={close}>Close book</button>
      </div>
    </div>
  {:else if slow}
    <p class="reader-message" role="status">Opening…</p>
  {/if}

  <!-- At the head; at the foot where a very narrow head has no room for it. -->
  {#snippet pinned(place: string)}
    <button class={['reader-icon', place, pane ? 'on' : '']} aria-label="Pinned pages" aria-pressed={pane} onclick={togglePane}><Icon name="pin" size={22} /></button>
  {/snippet}
  <!-- Where the title stands: in the head, or at the foot when Read and Listen are in the head. -->
  {#snippet about()}
    {#if book}<button class="reader-title" aria-label={`Details of ${title}${$syncSigns[bookId] ? `, ${$syncSigns[bookId]!.text}` : ''}`} aria-haspopup="dialog" onclick={() => detailsOf.set(bookId)}><span class="reader-name">{title}</span><HardcoverMark {bookId} silent /><Icon name="info" size={18} /></button>
    {:else}<span class="reader-title"><span class="reader-name">{title}</span></span>{/if}
  {/snippet}
  {#if controls}
    <header class={['reader-head', isNarrated ? 'narrated' : '']}>
      <div class="reader-head-start">
        <button class="reader-icon" aria-label="Close book" onclick={close}><Icon name="chevron-down" size={22} /></button>
        {#if opened && !docks}{@render pinned('reader-head-pin')}
        {:else if opened && !side}<button class="reader-icon" aria-label="Show side panel" onclick={() => openPanel()}><Icon name="panel-left" size={22} /></button>{/if}
      </div>
      {#if isNarrated}
        <ReadListen mode="read" busy={waits || said.status === 'getting'} onListen={() => void listen()} />
      {:else}
        {@render about()}
      {/if}
      <div class="reader-head-end">
        {#if opened && !side}<button class="reader-icon" aria-label="Search" aria-haspopup={docks ? undefined : 'dialog'} onclick={() => openPart('search')}><Icon name="search" size={22} /></button>{/if}
        {#if opened}<button class="reader-icon" aria-label="How the page looks" aria-haspopup="dialog" onclick={() => (layer = 'look')}><Icon name="letters" size={24} /></button>{/if}
      </div>
    </header>
  {/if}

  {#if opened && !controls && look.head}
    <div class="reader-line resting head" style:font-size={`${look.lineSize}px`} style:opacity={drawn.lineOpacity}>
      <span>{title}</span><span>{current >= 0 && toc[current]?.title !== title ? toc[current]?.title : ''}</span>
    </div>
  {/if}
  <div class="reader-bottom">
    {#if missing}
      <div class="reader-bar" role="alert">
        <span>{missing.offline ? "This chapter isn't on this device yet. Connect to read on." : "Bard can't show this part of the book. Contents leads past it."}</span>
        {#if missing.place || !shown}<button class="reader-strong" onclick={retry}>Try again</button>{/if}
      </div>
    {/if}
    <div role="status">
      {#if voiceText}
        <div class="reader-bar">
          <span>{voiceText}</span>
          <button aria-label="Dismiss" onclick={() => answer(() => (quiet = true))}><Icon name="close" size={18} /></button>
        </div>
      {/if}
    </div>
    {#if opened}
      <PlaceBar
        bar={placeState.bar}
        onUndo={() => answer(() => void opened?.place.undo())}
        onDismiss={() => answer(() => opened?.place.dismiss())}
        onGoThere={() => answer(() => void opened?.place.goThere())}
        onStayHere={() => answer(() => void opened?.place.stayHere())}
        onDone={() => host.focus({ preventScroll: true })}
      />
      <div role="status">
        {#if phone?.offers === 'asks' || (phone?.offers && controls)}
          <div class="reader-bar">
            <span>{phoneName} is reading this book aloud</span>
            <button class="reader-strong" onclick={() => answer(() => { isAway = false; ctx.voice.phone?.follow(); })}>Follow</button>
            {#if phone.offers === 'asks'}<button onclick={() => answer(() => ctx.voice.phone?.leave())}>Not now</button>{/if}
          </div>
        {:else if phone?.follows && (controls || phone.lost)}
          <div class="reader-bar">
            <span>{phone.lost ? `Bard can't hear ${inSentence(phoneName)} any more. It keeps trying.` : `The voice is on ${inSentence(phoneName)}`}</span>
            <button onclick={() => answer(() => ctx.voice.phone?.leave())}>Stop following</button>
          </div>
        {/if}
      </div>
      <EndBar {bookId} onDone={() => host.focus({ preventScroll: true })} />
      {#if offer && controls && $canExplain && !said.playing && !skim && !placeState.bar}
        <div class="reader-bar reader-recap" role="group" aria-label="After a while away">
          <span>{offer.says}</span>
          <button class="reader-strong" aria-haspopup="dialog" onclick={() => void tellWhereIWas()}>Where was I?</button>
          <button aria-label="Dismiss" onclick={() => answer(() => { offer = null; host.focus({ preventScroll: true }); })}><Icon name="close" size={18} /></button>
        </div>
      {/if}
      {#if isTried && !isTrySaid && controls && !skim && !placeState.bar && !offer}
        <div class="reader-bar" role="group" aria-label="Only trying">
          <span>{tryFailed ? "Couldn't store it. Try again." : "Only trying: this book doesn't count as started"}</span>
          <button class="reader-strong" onclick={() => answer(() => void countIt())}>Count it</button>
          <button aria-label="Dismiss" onclick={() => answer(() => { isTrySaid = true; host.focus({ preventScroll: true }); })}><Icon name="close" size={18} /></button>
        </div>
      {/if}
      {#if isStoryOffered && $earlier.length && controls && !said.playing && !skim && !placeState.bar}
        <div class="reader-bar reader-recap" role="group" aria-label="Before you begin">
          <span>Need a reminder of the last book?</span>
          <button class="reader-strong" aria-haspopup="dialog" onclick={() => storyOf.set(bookId)}>The story so far</button>
          <button aria-label="Dismiss" onclick={() => answer(() => { isStoryOffered = false; host.focus({ preventScroll: true }); })}><Icon name="close" size={18} /></button>
        </div>
      {/if}
      {#snippet back()}
        {#if isAway}
          <button class="reader-back" onclick={() => void toNarrator()}><Icon name="undo" size={20} />Back to narrator</button>
        {:else if backTo}
          <button class="reader-back" onclick={() => void goBack()}>
            <Icon name="undo" size={20} />{backTo.isMark ? 'Back to your page' : `Back to page ${backTo.page}`}
          </button>
          {#if backTo.canStay}<button class="reader-strong reader-stay" onclick={() => void stay()}>Stay here</button>{/if}
        {/if}
      {/snippet}
      {#if controls}
        <footer class="reader-foot">
          {#if isNarrated}{@render about()}{/if}
          <div class="reader-line">
            {#if skim}<span class="reader-skimmed">{skimPart}</span><span class="reader-skimmed page">{skimPage}</span>
            {:else}
              {#if isAway || backTo}{@render back()}{:else}<span>{leftText}</span>{/if}
              <span>{position.percent}%{backTo?.canStay ? '' : ' of book'}</span>
            {/if}
          </div>
          <SkimSlider
            at={!shown ? 0 : shown.atEnd ? skimMost : unitsAt(shown.place, chapters.list)}
            most={skimMost}
            origin={skimOrigin}
            starts={skimStarts}
            page={shown && shown.end.chapter === shown.place.chapter ? Math.max(PAGE_UNITS, shown.end.unit - shown.place.unit) : PAGE_UNITS}
            text={[skimPage, skimPart].filter(Boolean).join(', ')}
            onSkim={skimTo}
            onLetGo={() => void endSkim()}
            onCancel={() => void endSkim(true)}
            onDone={() => host.focus({ preventScroll: true })}
          />
          <div class="reader-tools">
            <button class="reader-icon" aria-label="Contents" aria-haspopup={docks ? undefined : 'dialog'} onclick={() => openPart('contents')}><Icon name="list" size={22} /></button>
            {#if isNarrated}
              <VoiceControls {...voiceButtons} />
            {/if}
            <button class={['reader-icon', marked ? 'on' : '']} aria-label="Bookmarks" aria-haspopup={docks ? undefined : 'dialog'} onclick={() => openPart('marks')}><Icon name="bookmark" size={22} /></button>
            {#if !docks}{@render pinned('reader-foot-pin')}{/if}
            <!-- Where the menu has its own, on an e-ink screen. -->
            <button class="reader-icon reader-light" aria-label={drawn.dark ? 'Light page' : 'Dark page'} onclick={swapLight}><Icon name={drawn.dark ? 'moon' : 'sun'} size={22} /></button>
          </div>
        </footer>
      {:else}
        <PageLines
          {bookId}
          look={drawn}
          {note}
          {pagesLeft}
          unitsLeft={shown ? Math.max(0, (chapters.list[shown.place.chapter]?.units ?? 0) - shown.place.unit) : 0}
          page={shown ? pageAt(shown.place) : 0}
          pages={pagesInBook}
          percent={position.percent}
          exact={position.exact}
          {battery}
          back={backTo || isAway ? back : undefined}
        />
      {/if}
    {/if}
  </div>

  {#key clearings}{#if clearings}<ScreenClearer />{/if}{/key}

  {#snippet pinnedPane(docked: boolean)}
    {#if opened && makeView}<PinnedPane
      {opened}
      {docked}
      {pins}
      look={drawn}
      createView={makeView}
      {placeOfMark}
      onGoTo={(m) => void jump(placeOfMark(m), { isMark: true })}
      onUnpin={(m) => void unpin(m, docked)}
      onPicture={showPicture}
      onClose={() => (pane = false)}
      onUsed={usePin}
    />{/if}
  {/snippet}
  {#if paneShows}{@render pinnedPane(false)}{/if}

  {#if opened}
    <LookSheet
      open={layer === 'look'}
      {look}
      {own}
      {isNarrated}
      {night}
      {themes}
      {families}
      fonts={ctx.fonts}
      width={width - side}
      {height}
      canKeepAwake={screenLock?.supported ?? false}
      hasSlide={navigator.maxTouchPoints > 0}
      screenLight={ctx.screenLight}
      hasBattery={battery !== null}
      onChange={(l, only) => void changeLook(l, only)}
      onThemes={changeThemes}
      onTry={(t) => (trial = t)}
      onClose={() => (layer = null)}
    />
    {#snippet bookPictures()}
      {#if pictures}<PictureList {pictures} isKnown={isKnownPicture} pageOfPicture={(p) => pageAt(p.place)} nameOf={nameOfPicture} onOpen={openListed} />{/if}
    {/snippet}
    {#snippet contents(docked: boolean)}
      <ContentsSheet
        {docked}
        open={docked || layer === 'contents' || (layer === 'picture' && !!listed)}
        items={toc}
        {current}
        pageOfItem={(item) => pageAt(item.place)}
        {part}
        onPart={(p) => (part = p)}
        pictures={bookPictures}
        onPick={(item) => pick(() => goToEntry(item))}
        onClose={() => (layer = null)}
      />
    {/snippet}
    {#snippet searching(docked: boolean)}
      {#if search}
        <SearchSheet {docked} open={docked || layer === 'search'} {search} {groupOf} pageOfHit={(hit) => pageAt(hit.place)} onPick={(hit) => pick(() => goToHit(hit))} onLookUp={ctx.dictionary ? lookUpTyped : undefined} onClose={() => (layer = null)} />
      {/if}
    {/snippet}
    {#snippet bookmarks(docked: boolean)}
      <MarksSheet
        {docked}
        open={docked || layer === 'marks'}
        {marks}
        {marked}
        pageOfMark={(m) => pageAt(placeOfMark(m))}
        onMark={(pinned) => void markPage(pinned)}
        onPick={(m) => pick(() => jump(placeOfMark(m), { isMark: true }))}
        onPin={(m, pinned) => void changeMarks(ctx.services.editPageMark(bookId, m.id, { pinned }))}
        onRename={(m, name) => void changeMarks(ctx.services.editPageMark(bookId, m.id, { name }))}
        onRemove={(m) => void changeMarks(ctx.services.deleteBookmark(bookId, m.id))}
        onClose={() => (layer = null)}
      />
    {/snippet}
    {#if side}
      <NavPanel tab={panels.tab} onTab={(tab) => setPanels({ tab })} onClose={closePanel} width={side} most={mostPanel(width)} onWidth={(wide) => setPanels({ wide })}>
        {#if panels.tab === 'contents'}{@render contents(true)}
        {:else if panels.tab === 'marks'}{@render bookmarks(true)}
        {:else if panels.tab === 'search'}{@render searching(true)}
        {:else if pins.length}{@render pinnedPane(true)}
        {:else}<p class="reader-note">Nothing is pinned yet. Go to a page you want to keep beside the text, such as a map or a list of people, then tap the button.</p>
          <button class="reader-outlined" onclick={() => void markPin()}>Pin this page</button>{/if}
      </NavPanel>
    {/if}
    {#if !side}{@render contents(false)}{@render searching(false)}{@render bookmarks(false)}{/if}
    <Sheet open={layer === 'link'} title="Outside link" onClose={() => (layer = null)}>
      <p class="reader-leaving">This link leaves Bard: {leavingName}</p>
      <a class="reader-strong reader-leave" href={leaving} target="_blank" rel="noopener noreferrer" onclick={() => (layer = null)}>Open</a>
    </Sheet>
    {#if ctx.dictionary}
      <WordSheet
        open={layer === 'word'}
        word={word.word}
        language={word.language}
        asked={word}
        dictionary={ctx.dictionary}
        onListen={isNarrated && word.place ? () => pick(() => word.place && listenFrom(word.place)) : undefined}
        {other}
        onSearch={ctx.searchOver ? () => searchOver(word.word) : undefined}
          onPicture={(src, alt) => showPicture(src, alt, true)}
        onExplain={$canExplain && word.place && chapters.list[word.place.chapter]?.units ? () => word.place && void explain(word.place) : undefined}
        onClose={() => (layer = null)}
      />
    {/if}
    {#if $canExplain}
      <ExplainSheet open={layer === 'explain'} {explaining} {isRecap} isMissing={isTextMissing} onClose={() => (layer = null)} />
    {/if}
    {#if footnote}
      <NoteSheet open={layer === 'note'} note={footnote} onGoTo={() => pick(() => footnote && jump(footnote.place))} onClose={() => (layer = null)} />
    {/if}
    {#if layer === 'picture' && picture}<PictureView
      src={picture.src}
      alt={picture.alt}
      outside={ofWord}
      page={listed ? pageAt(listed.place) : undefined}
      isPinned={!!markOfPicture?.pinned}
      onGoTo={() => {
        const to = listed?.place;
        if (to) pick(() => jump(to));
      }}
      onPin={() => listed && void pinPicture(listed)}
      onClose={closePicture}
    />{/if}
  {/if}
</div>

{#if !ctx.screenLight && level !== null}<div class="reader-veil" style:opacity={veilOf(level)} aria-hidden="true"></div>{/if}
{#if slides}
  <div class="reader-brightness" aria-hidden="true">
    <span>{level === null && ctx.screenLight ? '' : Math.round((level ?? 1) * 100)}</span>
    <div><i style:height={`${(level ?? (ctx.screenLight ? 0 : 1)) * 100}%`}></i></div>
    <Icon name="sun" size={20} />
  </div>
{/if}

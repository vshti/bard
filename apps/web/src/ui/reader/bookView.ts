/**
 * The book's page on the screen (plan 4.2 Task 4). The only file that knows the
 * reading engine: everybody else speaks of chapters and units.
 */
import { Paginator, type Relocated } from '../../vendor/foliate-js/paginator';
import type { EPUB, Section } from '../../vendor/foliate-js/epub';
import type { OpenedBook } from '../../app/reading';
import { OUTSIDE_LINK } from '../../core/reading/clean';
import type { Note } from '../../core/reading/notes';
import { rangeAt, unitsBefore, visibleAt, type TextPlace } from '../../core/reading/units';
import { chapterStyles, fitHeight, fitPage, type Drawn } from './look';
import { wordAt } from './wordAt';

/** `turn`: the reader turned here. `jump`: `show` led here. `layout`: the same place at another size. */
export type Why = 'turn' | 'jump' | 'layout';

export interface Shown {
  /** The first and the last thing on the page. */
  place: TextPlace;
  end: TextPlace;
  /** In the chapter, from 1. */
  page: number;
  pages: number;
  /** The last page of the book. */
  atEnd: boolean;
}

export type Zone = 'left' | 'middle' | 'right';
export type Link = { inside: TextPlace } | { outside: string } | { note: Note };

export interface HeldWord {
  word: string;
  place: TextPlace;
  length: number;
  /** What the book says it is written in. */
  language: string;
}

export interface Slide {
  /** False: not wanted, and the touch stays what it was. */
  start(): boolean;
  /** How far up from its start, in parts of a whole way (`SLIDE_WAY`). */
  by(share: number): void;
  end(): void;
}

export interface BookView {
  /** False when the chapter can't be shown, which `onMissing` then says. */
  show(p: TextPlace): Promise<boolean>;
  next(): Promise<void>;
  prev(): Promise<void>;
  /** To the side as it is on the screen: a book in Arabic goes on to the left, also one that only its chapters say so. */
  left(): Promise<void>;
  right(): Promise<void>;
  /** The first or last page of the chapter. */
  edge(which: 'start' | 'end'): Promise<boolean>;
  setLook(l: Drawn): void;
  /** Marks a found text, until the next turn. */
  mark(p: TextPlace | null, length?: number): void;
  /** A word was held. */
  onWord(cb: (w: HeldWord) => void): void;
  /** Marks what is spoken, on whatever page it is, until told otherwise. `dim`: the rest of its chapter is faint. */
  speak(p: TextPlace | null, length?: number, dim?: boolean): void;
  /** Tells now of a turn that still moves, and of a scroll that has only just ended. */
  settle(): void;
  onShown(cb: (s: Shown, why: Why) => void): void;
  onTap(cb: (zone: Zone) => void): void;
  onLink(cb: (l: Link) => void): void;
  onPicture(cb: (src: string, alt: string) => void): void;
  onKey(cb: (e: KeyboardEvent) => void): void;
  onMissing(cb: (chapter: number, error: unknown) => void): void;
  /** Two fingers or Ctrl and the wheel, on a quiet view only: how much larger, times what it was. */
  onZoom(cb: (factor: number) => void): void;
  /** A finger slides up or down on the left or right side of a page. */
  onSlide(slide: Slide): void;
  destroy(): void;
}

/** How much of the screen, at each side, turns the page. */
const SIDE = 0.28;
/** A scroll counts as read this long after it stopped; the engine waits half of it by itself. */
const SCROLL_REST_MS = 250;
/** A word held so long is looked up. Before the system's own wait is over, 400 or 500 ms, as it would select it. */
const HOLD_MS = 350;
/** A mouse rests longer before it selects. */
const HOLD_MOUSE_MS = 500;
/** After the finger has lifted. */
const CLICK_COMES_MS = 400;
const HOLD_PX = 10;
/** Where a finger slides for the brightness: at the left or right, and not where the system has gestures of its own. */
const SLIDE_SIDE = 0.2;
const SLIDE_SIDE_MOST_PX = 160;
const SLIDE_ENDS = 0.12;
/** The part of the page's height that goes from the darkest to the brightest. */
const SLIDE_WAY = 0.6;
/** More than a held word may move, so that one of the two is over before the other begins. */
const SLIDE_PX = HOLD_PX + 4;
/** Pulled so far past the end of a chapter, the next one opens. */
const PULL_PX = 90;

const FONT_BASE = (): string => new URL(`${import.meta.env.BASE_URL}fonts/`, location.href).href;

const isPicture = (el: Element | null): boolean => !!el && ['img', 'svg', 'video'].includes(el.localName);

/** Where a tap landed, on the screen's width. */
export function zoneOf(x: number, width: number): Zone {
  if (x < width * SIDE) return 'left';
  return x > width * (1 - SIDE) ? 'right' : 'middle';
}

/** Whether a touch there can become a slide, measured from the page's corner. */
export const canSlideFrom = (x: number, y: number, width: number, height: number): boolean =>
  Math.min(x, width - x) >= 0 && Math.min(x, width - x) < Math.min(width * SLIDE_SIDE, SLIDE_SIDE_MOST_PX) && y > height * SLIDE_ENDS && y < height * (1 - SLIDE_ENDS);

/**
 * `quiet`: a second view beside the first (a pinned page). It scrolls, whatever
 * the look says, and prepares nothing ahead.
 */
export function createBookView(host: HTMLElement, opened: OpenedBook, opts: { look: Drawn; quiet?: boolean }): BookView {
  const engine = opened.engine as EPUB;
  const { sections } = engine;
  const lastRead = sections.map((s) => s.linear !== 'no').lastIndexOf(true);
  const pager = new Paginator();
  let look = opts.look;
  let destroyed = false;
  let isDrawn = true;

  const shownListeners: Array<(s: Shown, why: Why) => void> = [];
  const tapListeners: Array<(z: Zone) => void> = [];
  const linkListeners: Array<(l: Link) => void> = [];
  const pictureListeners: Array<(src: string, alt: string) => void> = [];
  const keyListeners: Array<(e: KeyboardEvent) => void> = [];
  const missingListeners: Array<(chapter: number, error: unknown) => void> = [];
  const wordListeners: Array<(w: HeldWord) => void> = [];
  const zoomListeners: Array<(factor: number) => void> = [];
  let slide: Slide | null = null;

  // ---- the page's own size --------------------------------------------------

  const setAttribute = (name: string, value: string): void => {
    if (pager.getAttribute(name) !== value) pager.setAttribute(name, value);
  };

  let lastInner = '';
  function fit(): void {
    const { clientWidth: width, clientHeight: height } = host;
    if (!width || !height) return;
    const scrolling = opts.quiet || look.flow === 'scrolling';
    const { pad, gap, columns, columnWidth, columnHeight } = fitPage(look, width, height, scrolling);
    if (!opts.quiet) {
      const { top, bottom } = fitHeight(look, height);
      host.style.setProperty('--page-top', `${top}px`);
      host.style.setProperty('--page-bottom', `${bottom}px`);
    }
    pager.style.marginLeft = `${pad.left}px`;
    pager.style.width = `calc(100% - ${pad.left + pad.right}px)`;
    setAttribute('margin', scrolling ? '16px' : '0px');
    setAttribute('max-column-count', String(columns));
    setAttribute('max-block-size', `${columnHeight}px`);
    setAttribute('gap', `${((gap / (width - pad.left - pad.right)) * 100).toFixed(3)}%`);
    pager.toggleAttribute('animated', look.animate && !opts.quiet);
    pager.toggleAttribute('no-swipe', !look.swipeTurns);
    pager.toggleAttribute('no-scrollbar', look.hideScrollbar);
    setAttribute('flow', scrolling ? 'scrolled' : 'paginated');
    // Last: it lays the page out, also when only what stands between the columns has changed.
    const inner = `${columns} ${gap}`;
    if (inner !== lastInner) pager.setAttribute('max-inline-size', `${columnWidth}px`);
    else setAttribute('max-inline-size', `${columnWidth}px`);
    lastInner = inner;
  }

  // ---- what is on it ----------------------------------------------------------

  let last: Shown | null = null;
  let resting: { shown: Shown; timer: ReturnType<typeof setTimeout> } | null = null;

  const placeOf = (chapter: number, body: Element, node: Node, offset: number): TextPlace => {
    // The engine puts the point inside a picture; it is meant to be before it.
    if (node.nodeType === 1 && isPicture(node as Element) && node.parentNode) {
      return { chapter, unit: unitsBefore(body, node.parentNode, [...node.parentNode.childNodes].indexOf(node as ChildNode)) };
    }
    return { chapter, unit: unitsBefore(body, node, offset) };
  };

  const pagesIn = (): { page: number; pages: number } => {
    if (!pager.scrolled) return { page: Math.max(1, pager.page), pages: Math.max(1, pager.pages - 2) };
    const { size, end, viewSize } = pager;
    const left = size > 0 ? Math.max(0, Math.ceil((viewSize - end - 2) / size)) : 0;
    const pages = Math.max(1, Math.ceil((viewSize - 2) / (size || 1)));
    return { page: Math.max(1, pages - left), pages };
  };

  const tell = (shown: Shown, why: Why): void => {
    last = shown;
    for (const cb of shownListeners) cb(shown, why);
  };
  const rest = (): void => {
    if (!resting) return;
    clearTimeout(resting.timer);
    const { shown } = resting;
    resting = null;
    tell(shown, 'turn');
  };
  const settle = (): void => {
    pager.finish();
    rest();
  };

  const onRelocate = (e: Event): void => {
    if (destroyed) return;
    const { index, range, reason, turn } = (e as CustomEvent<Relocated>).detail;
    const body = range.startContainer.ownerDocument?.body;
    if (!body) return;
    const { page, pages } = pagesIn();
    const shown: Shown = {
      place: placeOf(index, body, range.startContainer, range.startOffset),
      end: placeOf(index, body, range.endContainer, range.endOffset),
      page,
      pages,
      atEnd: index === lastRead && page >= pages,
    };
    clearTimeout(resting?.timer);
    resting = null;
    // The engine tells of one way twice when it scrolled.
    const same = last && last.place.chapter === index && last.place.unit === shown.place.unit && last.page === page;
    if (reason === 'navigation') isDrawn = true;
    if (!turn) tell(shown, reason === 'navigation' ? 'jump' : 'layout');
    else if (same) return;
    else {
      clearMark();
      if (reason === 'scroll') resting = { shown, timer: setTimeout(rest, SCROLL_REST_MS) };
      else tell(shown, 'turn');
    }
    if (!opts.quiet) prepareAfter(index);
  };

  // ---- the next chapter, ahead of time ------------------------------------------

  let prepared: Section | null = null;
  let idle = 0;
  const later = globalThis.requestIdleCallback ?? ((cb: () => void) => setTimeout(cb, 300) as unknown as number);
  const notLater = globalThis.cancelIdleCallback ?? clearTimeout;

  function prepareAfter(index: number): void {
    const next = sections.find((s, i) => i > index && s.linear !== 'no') ?? null;
    if (next === prepared) return;
    notLater(idle);
    idle = later(() => {
      const before = prepared;
      prepared = next;
      void next?.load().then(
        () => {
          if (destroyed || prepared !== next) next.unload();
        },
        () => {
          if (prepared === next) prepared = null; // the turn itself says so
        },
      );
      before?.unload();
    });
  }

  // ---- fingers, mouse and keys --------------------------------------------------

  const tapAt = (x: number): void => {
    const box = host.getBoundingClientRect();
    const zone = zoneOf(x - box.left, box.width);
    for (const cb of tapListeners) cb(zone);
  };

  const onHostClick = (e: MouseEvent): void => tapAt(e.clientX);

  function onPageClick(e: MouseEvent, index: number): void {
    const target = (e.target as Node).nodeType === 1 ? (e.target as Element) : (e.target as Node).parentElement;
    const doc = target?.ownerDocument;
    if (!target || !doc) return;
    const link = target.closest(`a[href],a[${OUTSIDE_LINK}]`);
    if (link) {
      e.preventDefault();
      const outside = link.getAttribute(OUTSIDE_LINK);
      if (outside) for (const cb of linkListeners) cb({ outside });
      else void followLink(index, link);
      return;
    }
    if (e.button !== 0 || (doc.getSelection()?.type === 'Range' && doc.getSelection()?.toString().trim())) return;
    const picture = target.closest('svg') ?? (isPicture(target) ? target : null);
    if (picture) {
      const src = pictureSource(picture);
      if (src) {
        const alt = picture.getAttribute('alt') || picture.querySelector('title')?.textContent || picture.getAttribute('aria-label') || '';
        for (const cb of pictureListeners) cb(src, alt);
        return;
      }
    }
    const frame = doc.defaultView?.frameElement;
    if (frame) tapAt(frame.getBoundingClientRect().left + e.clientX);
  }

  async function followLink(index: number, link: Element): Promise<void> {
    const path = sections[index]?.resolveHref(link.getAttribute('href') ?? '');
    const note = path ? await opened.noteAt(link, path) : null;
    if (destroyed) return;
    if (note) {
      for (const cb of linkListeners) cb({ note });
      return;
    }
    const inside = path ? await opened.placeOf(path) : null;
    if (inside && !destroyed) for (const cb of linkListeners) cb({ inside });
  }

  /** While scrolling, past the end of a chapter goes to the next, and before its start to the one before. */
  function listenToPulls(doc: Document): void {
    let pulled = 0;
    let from: { y: number; top: boolean; bottom: boolean } | null = null;
    const ends = (): { top: boolean; bottom: boolean } => ({ top: pager.start <= 1, bottom: pager.viewSize - pager.end <= 2 });
    const go = (on: boolean): void => void (on ? next() : prev());
    doc.addEventListener('wheel', (e) => {
      if (!pager.scrolled || e.ctrlKey) return;
      const { top, bottom } = ends();
      pulled = (e.deltaY > 0 && bottom) || (e.deltaY < 0 && top) ? pulled + e.deltaY : 0;
      if (Math.abs(pulled) < PULL_PX * 2) return;
      go(pulled > 0);
      pulled = 0;
    }, { passive: true });
    doc.addEventListener('touchstart', (e) => {
      from = pager.scrolled && e.touches.length === 1 ? { y: e.touches[0]!.screenY, ...ends() } : null;
    }, { passive: true });
    doc.addEventListener('touchend', (e) => {
      const y = e.changedTouches[0]?.screenY;
      if (!from || y === undefined) return;
      const far = from.y - y;
      if (far > PULL_PX && from.bottom) go(true);
      else if (far < -PULL_PX && from.top) go(false);
      from = null;
    });
  }

  /** A word that is held for a moment. What the finger does after that is no swipe and no tap, and the browser selects nothing. */
  function listenToHolds(doc: Document, index: number): void {
    const html = doc.documentElement;
    /** The movement is that on the screen: the page goes along with the finger. */
    let waiting: { x: number; y: number; screenX: number; screenY: number; timer: ReturnType<typeof setTimeout> } | null = null;
    let held = false;
    let letting: ReturnType<typeof setTimeout> | undefined;
    const stop = (): void => {
      clearTimeout(waiting?.timer);
      waiting = null;
    };
    const hold = (): void => {
      if (!waiting || destroyed) return;
      const { x, y } = waiting;
      stop();
      const found = wordAt(doc, x, y);
      if (!found) return;
      held = true;
      // What the page has moved under the finger, it goes back: its own end of the touch won't come.
      pager.dispatchEvent(new Event('touchcancel'));
      html.style.setProperty('-webkit-user-select', 'none');
      html.style.setProperty('user-select', 'none');
      doc.getSelection()?.removeAllRanges();
      const { word, range, language } = found;
      const place = placeOf(index, doc.body, range.startContainer, range.startOffset);
      const end = placeOf(index, doc.body, range.endContainer, range.endOffset);
      for (const cb of wordListeners) cb({ word, place, length: end.unit - place.unit, language });
    };
    const swallow = (e: Event): void => {
      if (!held) return;
      if (e.cancelable) e.preventDefault();
      e.stopImmediatePropagation();
    };
    doc.addEventListener('pointerdown', (e) => {
      stop();
      clearTimeout(letting);
      held = false;
      html.style.removeProperty('-webkit-user-select');
      html.style.removeProperty('user-select');
      const target = e.target as Element;
      if (!e.isPrimary || e.button !== 0 || e.ctrlKey || target.closest?.(`a[href],a[${OUTSIDE_LINK}],svg`) || isPicture(target)) return;
      waiting = { x: e.clientX, y: e.clientY, screenX: e.screenX, screenY: e.screenY, timer: setTimeout(hold, e.pointerType === 'mouse' ? HOLD_MOUSE_MS : HOLD_MS) };
    }, true);
    doc.addEventListener('pointermove', (e) => {
      if (waiting && Math.hypot(e.screenX - waiting.screenX, e.screenY - waiting.screenY) > HOLD_PX) stop();
    }, true);
    for (const name of ['pointerup', 'pointercancel', 'scroll']) doc.addEventListener(name, stop, true);
    // The click of this touch comes at once. A later one is from a key or a screen reader.
    for (const name of ['pointerup', 'pointercancel']) doc.addEventListener(name, () => {
      clearTimeout(letting);
      letting = setTimeout(() => (held = false), CLICK_COMES_MS);
    }, true);
    doc.addEventListener('contextmenu', (e) => {
      if ((e as PointerEvent).pointerType === 'mouse') return stop();
      if (!waiting && !held) return;
      e.preventDefault();
      hold(); // the system was quicker
    }, true);
    for (const name of ['touchmove', 'touchend']) doc.addEventListener(name, swallow, { capture: true, passive: false });
    doc.addEventListener('click', swallow, true);
  }

  const unheard = new AbortController();
  /** The finger that may slide, or does. */
  let finger: { id: number; x: number; y: number; slides: boolean } | null = null;
  function endSlide(): void {
    const was = finger;
    finger = null;
    if (was?.slides) slide?.end();
  }
  /** Up or down at either side, on pages only: a text that scrolls needs that movement itself. `corner`: where `on` lies in the window. */
  function listenToSlides(on: Document, corner: () => { left: number; top: number }): void {
    const take = (e: Event): void => {
      if (e.cancelable) e.preventDefault();
      e.stopImmediatePropagation();
    };
    on.addEventListener('touchstart', (ev) => {
      const e = ev as TouchEvent;
      const [touch] = e.touches;
      if (finger?.slides && [...e.touches].some((t) => t.identifier === finger?.id)) return take(e); // a second finger changes nothing
      endSlide();
      // At the border of a chapter's frame Chrome can call the whole document what was touched.
      if (on === document && !host.contains(e.target as Node) && e.target !== document.documentElement) return;
      // A page that is zoomed in is moved by the finger.
      if (!slide || !touch || e.touches.length > 1 || pager.scrolled || (globalThis.visualViewport?.scale ?? 1) > 1) return;
      const box = host.getBoundingClientRect();
      const { left, top } = corner();
      if (!canSlideFrom(left + touch.clientX - box.left, top + touch.clientY - box.top, box.width, box.height)) return;
      finger = { id: touch.identifier, x: touch.screenX, y: touch.screenY, slides: false };
    }, { capture: true, passive: false, signal: unheard.signal });
    on.addEventListener('touchmove', (ev) => {
      const e = ev as TouchEvent;
      if (!finger) return;
      const touch = [...e.touches].find((t) => t.identifier === finger?.id);
      if (!touch || (!finger.slides && e.touches.length > 1)) return endSlide();
      const [right, up] = [touch.screenX - finger.x, finger.y - touch.screenY];
      if (finger.slides) {
        take(e);
        return slide?.by(up / (host.clientHeight * SLIDE_WAY));
      }
      // Beside the text the browser would begin to scroll, and keep the finger.
      if (e.cancelable) e.preventDefault();
      if (Math.hypot(right, up) < SLIDE_PX) return;
      // A text written from top to bottom turns its pages this way.
      const body = pager.getContents()[0]?.doc?.body;
      const isDown = body && getComputedStyle(body).writingMode.startsWith('vertical');
      if (Math.abs(up) < 2 * Math.abs(right) || isDown || !slide?.start()) return void (finger = null);
      // What the page has moved under the finger, it goes back. This is heard here too, so it comes first.
      const { id } = finger;
      pager.dispatchEvent(new Event('touchcancel'));
      finger = { id, x: touch.screenX, y: touch.screenY, slides: true }; // from here, without a jump
      take(e);
    }, { capture: true, passive: false, signal: unheard.signal });
    for (const name of ['touchend', 'touchcancel']) on.addEventListener(name, (ev) => {
      if (!finger) return;
      if (finger.slides) take(ev);
      if (![...((ev as TouchEvent).touches ?? [])].some((t) => t.identifier === finger?.id)) endSlide();
    }, { capture: true, passive: false, signal: unheard.signal });
  }

  function listenToZoom(doc: Document): void {
    let apart = 0;
    const tellZoom = (factor: number): void => zoomListeners.forEach((cb) => cb(factor));
    const spread = ({ touches: [a, b] }: TouchEvent): number => (a && b ? Math.hypot(a.screenX - b.screenX, a.screenY - b.screenY) : 0);
    doc.addEventListener('wheel', (e) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      tellZoom(Math.exp(-e.deltaY / 300));
    }, { passive: false });
    doc.addEventListener('touchstart', (e) => void (apart = spread(e)));
    doc.addEventListener('touchmove', (e) => {
      const now = spread(e);
      if (!now || !apart) return;
      e.preventDefault();
      tellZoom(now / apart);
      apart = now;
    }, { passive: false });
  }

  const onLoad = (e: Event): void => {
    const { doc, index } = (e as CustomEvent<{ doc: Document; index: number }>).detail;
    if (!opts.quiet) endSlide(); // the page under the finger is gone, and the end of its touch with it
    const html = doc.documentElement;
    if (!html.lang) {
      const language = [engine.metadata?.language ?? ''].flat()[0];
      html.lang = html.getAttribute('xml:lang') || (typeof language === 'string' ? language : '');
    }
    doc.addEventListener('click', (ev) => onPageClick(ev, index));
    // The middle button and Ctrl would open what no window can show.
    doc.addEventListener('auxclick', (ev) => ev.preventDefault());
    doc.addEventListener('dragstart', (ev) => ev.preventDefault());
    doc.addEventListener('keydown', (ev) => {
      for (const cb of keyListeners) cb(ev);
    });
    if (opts.quiet) listenToZoom(doc);
    else {
      listenToHolds(doc, index);
      listenToPulls(doc);
      listenToSlides(doc, () => doc.defaultView?.frameElement?.getBoundingClientRect() ?? { left: 0, top: 0 });
    }
    if (spoken?.place.chapter === index) paintSpoken();
  };

  // ---- marks --------------------------------------------------------------------

  type Highlights = { highlights?: Map<string, unknown> };
  let marked: Highlights | null = null;
  function clearMark(): void {
    marked?.highlights?.delete('bard-found');
    marked = null;
  }
  let spoken: { place: TextPlace; length: number; dim: boolean } | null = null;
  let spokenOn: Highlights | null = null;

  /** Null where the chapter isn't shown, or the browser knows no marks. */
  function paint(name: 'bard-found' | 'bard-spoken', p: TextPlace, length: number): Highlights | null {
    const doc = pager.getContents().find((c) => c.index === p.chapter)?.doc;
    const view = doc?.defaultView as (Window & { CSS?: Highlights; Highlight?: new (r: Range) => { priority: number } }) | null | undefined;
    if (!doc?.body || !view?.CSS?.highlights || !view.Highlight) return null;
    const range = rangeAt(doc.body, p.unit);
    const end = rangeAt(doc.body, p.unit + length);
    range.setEnd(end.startContainer, end.startOffset);
    const mark = new view.Highlight(range);
    if (name === 'bard-found') mark.priority = 1; // a word looked up in what is spoken shows
    view.CSS.highlights.set(name, mark);
    return view.CSS;
  }
  function paintSpoken(): void {
    spokenOn?.highlights?.delete('bard-spoken');
    spokenOn = spoken && paint('bard-spoken', spoken.place, spoken.length);
    // Only a chapter that shows which sentence it is.
    for (const { doc, index } of pager.getContents()) doc?.documentElement?.toggleAttribute('data-bard-dim', !!spokenOn && !!spoken?.dim && index === spoken.place.chapter);
  }

  const onMissing = (e: Event): void => {
    const { index, error } = (e as CustomEvent<{ index: number; error: unknown }>).detail;
    for (const cb of missingListeners) cb(index, error);
  };

  /** Bard goes to the background, or the page closes: what was scrolled to counts now. */
  const onHidden = (): void => {
    if (document.visibilityState === 'hidden') settle();
  };

  pager.addEventListener('relocate', onRelocate);
  pager.addEventListener('load', onLoad);
  pager.addEventListener('missing', onMissing);
  host.addEventListener('click', onHostClick);
  if (!opts.quiet) listenToSlides(document, () => ({ left: 0, top: 0 })); // the edge beside the text
  document.addEventListener('visibilitychange', onHidden, true);
  const observer = new ResizeObserver(fit);
  observer.observe(host);
  pager.className = 'reader-pager';
  host.append(pager);
  pager.open({ sections, dir: engine.dir, ...(opts.quiet ? {} : { transformTarget: engine.transformTarget }) });
  pager.setStyles(chapterStyles(look, FONT_BASE()));
  fit();

  // The engine turns one page at a time. A second tap while the first page still moves counts too.
  let turning = false;
  let wish: (() => Promise<void>) | null = null;
  /** On its way to a page. Once that page is there (`isDrawn`), a turn is one from it. */
  let going: Promise<unknown> | null = null;
  async function turn(go: () => Promise<void>): Promise<void> {
    if (!last || (going && !isDrawn)) return; // no page yet to turn from
    if (turning) return void (wish = go);
    turning = true;
    try {
      await going;
      if (destroyed) return;
      await go();
      while (wish && !destroyed) {
        const next: () => Promise<void> = wish;
        wish = null;
        await next();
      }
    } finally {
      turning = false;
      wish = null;
    }
  }
  const next = (): Promise<void> => turn(() => pager.next());
  const prev = (): Promise<void> => turn(() => pager.prev());

  return {
    show: async (p) => {
      wish = null;
      isDrawn = false;
      const went = pager.goTo({ index: p.chapter, anchor: p.unit > 0 ? (doc) => visibleAt(doc.body, p.unit) : 0 });
      const mine = (going = went.catch(() => {}));
      try {
        return (await went) ?? false;
      } finally {
        if (going === mine) isDrawn = true;
      }
    },
    next,
    prev,
    left: () => (pager.isRtl ? next() : prev()),
    right: () => (pager.isRtl ? prev() : next()),
    edge: async (which) => (last ? ((await pager.goTo({ index: last.place.chapter, anchor: which === 'start' ? 0 : 1 })) ?? false) : false),
    setLook(l) {
      const was = look;
      look = l;
      if (JSON.stringify(chapterStyles(was, '')) !== JSON.stringify(chapterStyles(l, ''))) pager.setStyles(chapterStyles(l, FONT_BASE()));
      fit();
    },
    mark(p, length = 0) {
      clearMark();
      if (p) marked = paint('bard-found', p, length);
    },
    speak(p, length = 0, dim = false) {
      if (spoken && p && spoken.place.chapter === p.chapter && spoken.place.unit === p.unit && spoken.length === length && spoken.dim === dim) return;
      spoken = p && { place: p, length, dim };
      paintSpoken();
    },
    settle,
    onShown: (cb) => void shownListeners.push(cb),
    onTap: (cb) => void tapListeners.push(cb),
    onLink: (cb) => void linkListeners.push(cb),
    onPicture: (cb) => void pictureListeners.push(cb),
    onWord: (cb) => void wordListeners.push(cb),
    onKey: (cb) => void keyListeners.push(cb),
    onMissing: (cb) => void missingListeners.push(cb),
    onZoom: (cb) => void zoomListeners.push(cb),
    onSlide: (s) => void (slide = s),
    destroy() {
      if (destroyed) return;
      settle();
      endSlide();
      unheard.abort();
      destroyed = true;
      notLater(idle);
      prepared?.unload();
      observer.disconnect();
      host.removeEventListener('click', onHostClick);
      document.removeEventListener('visibilitychange', onHidden, true);
      pager.destroy();
      pager.remove();
    },
  };
}

/** An address to show the picture by, larger. */
function pictureSource(picture: Element): string | null {
  if (picture.localName === 'img') return (picture as HTMLImageElement).currentSrc || picture.getAttribute('src');
  if (picture.localName !== 'svg') return null;
  // Only a picture in a frame of its own, as many covers are: that picture. Its blob can't be read from inside another image.
  const inner = picture.querySelectorAll('image');
  if (inner.length === 1 && !picture.querySelector('path,rect,circle,text,line,polyline,polygon,ellipse')) {
    return inner[0]!.getAttribute('href') ?? inner[0]!.getAttributeNS('http://www.w3.org/1999/xlink', 'href');
  }
  const copy = picture.cloneNode(true) as SVGSVGElement;
  const box = picture.getBoundingClientRect();
  if (!copy.getAttribute('viewBox')) copy.setAttribute('viewBox', `0 0 ${box.width} ${box.height}`);
  copy.setAttribute('width', String(box.width));
  copy.setAttribute('height', String(box.height));
  copy.removeAttribute('style');
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(copy))}`;
}

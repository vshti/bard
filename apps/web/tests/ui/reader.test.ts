// @vitest-environment jsdom
/** Plan 4.2 Tasks 4, 6 and 7: what stands around the page, and what counts as read. The page itself is a stand-in. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/svelte';
import { writable, type Writable } from 'svelte/store';
import { UnreadableError, type OpenedBook, type TocItem } from '../../src/app/reading';
import { NotOnDeviceError } from '../../src/core/reading/ebookFiles';
import type { PlaceState } from '../../src/core/reading/readingPlace';
import { PAGE_UNITS, toFilePlace, type Chapter, type TextPlace } from '../../src/core/reading/units';
import type { FilePlace } from '../../src/core/sync/place';
import Reader from '../../src/ui/reader/Reader.svelte';
import { brightness, setSlidesBrightness } from '../../src/ui/reader/brightness';
import type { BookView, createBookView, Shown, Slide, Why } from '../../src/ui/reader/bookView';
import { closeTopLayer } from '../../src/ui/openLayers';
import type { PhoneState, VoiceState } from '../../src/app/voice';
import { authState, indexEntries, library, progressByBook, type Bookmark } from '../../src/ui/stores/app';
import { setEInk } from '../../src/ui/stores/eInk';
import { Kv } from '../fakes/kv';

const h = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock('../../src/ui/stores/app', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/ui/stores/app')>()),
  getAppContext: () => h.ctx,
}));

/** Three chapters of four pages, and a note that is no part of the way through the book. */
const list: Chapter[] = [...['one', 'two', 'three'].map((n) => ({ path: `${n}.xhtml`, units: 4 * PAGE_UNITS })), { path: 'notes.xhtml', units: 0 }];
const at = (chapter: number, page = 0): TextPlace => ({ chapter, unit: page * PAGE_UNITS });
const filed = (p: TextPlace): FilePlace => toFilePlace(p, 'f', list);

/** Shows what it is told to. */
class FakeView {
  listeners: Record<string, (...a: never[]) => void> = {};
  shown: TextPlace[] = [];
  broken: unknown = null;
  setLook = vi.fn();
  mark = vi.fn();
  speak = vi.fn();
  settle = vi.fn();
  destroy = vi.fn();
  next = vi.fn(async () => {});
  prev = vi.fn(async () => {});
  left = vi.fn(async () => {});
  right = vi.fn(async () => {});
  tell(p: TextPlace, why: Why): void {
    const page = Math.floor(p.unit / PAGE_UNITS) + 1;
    const s: Shown = { place: p, end: { chapter: p.chapter, unit: p.unit + PAGE_UNITS }, page, pages: 4, atEnd: p.chapter === 2 && page === 4 };
    (this.listeners.onShown as unknown as (s: Shown, why: Why) => void)(s, why);
  }
  async show(p: TextPlace): Promise<boolean> {
    if (this.broken) {
      (this.listeners.onMissing as unknown as (c: number, e: unknown) => void)(p.chapter, this.broken);
      return false;
    }
    this.shown.push(p);
    this.tell(p, 'jump');
    return true;
  }
  async edge(which: 'start' | 'end'): Promise<boolean> {
    return this.show(at(this.shown.at(-1)!.chapter, which === 'start' ? 0 : 3));
  }
}
let view: FakeView;
const createView = (() => {
  view = new FakeView();
  const on = (name: string) => (cb: never) => void (view.listeners[name] = cb);
  return Object.assign(view, Object.fromEntries(['onShown', 'onTap', 'onLink', 'onPicture', 'onKey', 'onMissing', 'onWord', 'onZoom', 'onSlide'].map((n) => [n, on(n)]))) as unknown as BookView;
}) as unknown as typeof createBookView;

const toc: TocItem[] = ['One', 'Two', 'Three'].map((title, chapter) => ({ title, level: 0, href: `${title}.xhtml`, place: at(chapter) }));
let state: Writable<PlaceState>;
let place: Record<'turned' | 'jumped' | 'undo' | 'dismiss' | 'goThere' | 'stayHere', ReturnType<typeof vi.fn>>;
let goTo: (p: FilePlace) => Promise<void>;
let start: FilePlace | null;
let marks: Bookmark[];
let local: Kv;
let opened: OpenedBook;
const open = vi.fn();
const onClose = vi.fn();
const bars = vi.fn();

beforeEach(() => {
  // Too small for panels beside the page: its lists are sheets.
  Object.assign(window, { innerWidth: 700, innerHeight: 768 });
  local = new Kv();
  start = null;
  marks = [];
  state = writable<PlaceState>({ drive: 'asked', bar: null });
  const nothing = () => vi.fn(async () => {});
  place = { turned: nothing(), jumped: vi.fn(), undo: nothing(), dismiss: vi.fn(), goThere: nothing(), stayHere: nothing() };
  open.mockReset().mockImplementation(async (_: string, go: typeof goTo) => {
    goTo = go;
    return (opened = {
      book: { id: 'b', title: 'The Book', epub: { fileId: 'f' } },
      files: {},
      chapters: writable({ list, counted: true }),
      toc: writable(toc),
      place: { ...place, state },
      start,
      placeOf: async (href: string) => toc.find((t) => t.href === href)?.place ?? null,
      headingOf: async () => 'A heading',
      close: vi.fn(),
    } as unknown as OpenedBook);
  });
  onClose.mockReset();
  const change = (id: string, c: Partial<Bookmark>) => (marks = marks.map((m) => (m.id === id ? { ...m, ...c } : m)));
  h.ctx = {
    local,
    systemBarsOver: bars,
    reading: { open },
    auth: { signIn: vi.fn(async () => {}) },
    services: {
      loadBookmarks: async () => marks,
      addPageMark: vi.fn(async (_: string, p: FilePlace, name: string, pinned: boolean) => (marks = [...marks, { id: `m${marks.length}`, ...p, name, pinned, createdAt: '' }])),
      editPageMark: vi.fn(async (_: string, id: string, c: Partial<Bookmark>) => change(id, c)),
      deleteBookmark: vi.fn(async (_: string, id: string) => (marks = marks.filter((m) => m.id !== id))),
    },
  };
  library.set({ books: { b: { id: 'b', title: 'The Book', parts: [], epub: { fileId: 'f' } } }, series: {} } as never);
  authState.set('signed-in');
});
afterEach(cleanup);

async function read(): Promise<void> {
  render(Reader, { bookId: 'b', onClose, createView });
  await vi.waitFor(() => expect(view?.shown.length).toBe(1));
  await vi.waitFor(() => expect(screen.getByText(/chapter$/)).toBeInTheDocument());
}
const press = (name: string | RegExp): Promise<boolean> => fireEvent.click(screen.getByRole('button', { name }));
const line = (): string => document.querySelector('.reader-line')!.textContent!.replace(/\s+/g, ' ').trim();
const turn = async (p: TextPlace): Promise<void> => {
  view.tell(p, 'turn');
  await Promise.resolve();
};

describe('the line at the bottom', () => {
  it('pages left, and how far', async () => {
    await read();
    expect(line()).toContain('3 pages left in chapter');
    await turn(at(0, 2));
    await vi.waitFor(() => expect(line()).toContain('1 page left in chapter'));
    expect(line()).toContain('16%');
    await turn(at(0, 3));
    await vi.waitFor(() => expect(line()).toContain('Last page of chapter'));
    await turn(at(2, 3));
    await vi.waitFor(() => expect(line()).toContain('100%'));
    expect(place.turned).toHaveBeenLastCalledWith({ place: filed(at(2, 3)), atEnd: true });
  });

  it('asking shows only when it takes a while, being offline at once', async () => {
    await read();
    state.set({ drive: 'asking', bar: null });
    await new Promise((r) => setTimeout(r, 100));
    expect(line()).toContain('pages left');
    await vi.waitFor(() => expect(line()).toContain('Checking your place…'), 1500);
    state.set({ drive: 'offline', bar: null });
    await vi.waitFor(() => expect(line()).toContain('Offline, your place is kept here'));
  });
});

describe('what counts', () => {
  it('a turn, but no opening, jump, new size or going where Bard says', async () => {
    start = filed(at(1, 2));
    await read();
    expect(view.shown).toEqual([at(1, 2)]);
    view.tell(at(1, 2), 'layout');
    await goTo(filed(at(2, 1)));
    expect(view.shown.at(-1)).toEqual(at(2, 1));
    expect(place.turned).not.toHaveBeenCalled();
    await turn(at(2, 2));
    expect(place.turned).toHaveBeenCalledExactlyOnceWith({ place: filed(at(2, 2)), atEnd: false });
  });

  it('goTo fails when the page is not here, and the chapter can be tried again', async () => {
    await read();
    view.broken = new NotOnDeviceError('two.xhtml');
    await expect(goTo(filed(at(1)))).rejects.toThrow();
    expect(await screen.findByRole('alert')).toHaveTextContent("This chapter isn't on this device yet. Connect to read on.");
    view.broken = null;
    await fireEvent(window, new Event('online'));
    await vi.waitFor(() => expect(view.shown.at(-1)).toEqual(at(1)));
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('what must not count', () => {
  const alert = (): HTMLElement | null => screen.queryByRole('alert');
  it('a turn into a chapter that is not here: it says so until a page is turned', async () => {
    await read();
    (view.listeners.onMissing as unknown as (c: number, e: unknown) => void)(1, new NotOnDeviceError());
    view.tell(at(0, 3), 'layout'); // the engine puts the old page back
    await vi.waitFor(() => expect(alert()).toHaveTextContent("This chapter isn't on this device yet"));
    await turn(at(0, 2));
    await vi.waitFor(() => expect(alert()).toBeNull());
  });

  it('the first page can not be shown: a jump from there leads back to the stored one', async () => {
    start = filed(at(1, 2));
    const make = ((...a: Parameters<typeof createBookView>) => {
      const made = createView(...a);
      view.broken = new Error('damaged');
      return made;
    }) as typeof createBookView;
    render(Reader, { bookId: 'b', onClose, createView: make });
    await vi.waitFor(() => expect(alert()).toHaveTextContent("Bard can't show this part of the book"));
    (view as unknown as { edge(): Promise<boolean> }).edge = async () => false;
    await fireEvent.keyDown(window, { key: 'End' });
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByRole('button', { name: /^Back to/ })).toBeNull();
    view.broken = null;
    await press('Contents');
    await press(/^Three/);
    expect(await screen.findByRole('button', { name: `Back to page ${4 + 3}` })).toBeInTheDocument();
    expect(place.turned).not.toHaveBeenCalled();
  });

  it('the second tap of a double one, on a bar or on what lay over the page', async () => {
    const tap = (): void => (view.listeners.onTap as unknown as (z: string) => void)('right');
    await read();
    state.set({ drive: 'asked', bar: { kind: 'elsewhere', deviceName: 'Phone', toMs: 0 } as never });
    await fireEvent.click(await screen.findByRole('button', { name: 'Stay here' }));
    tap();
    expect(view.right).not.toHaveBeenCalled();
    await new Promise((r) => setTimeout(r, 420));
    tap();
    expect(view.right).toHaveBeenCalledOnce();
    await press('Contents');
    await press(/^Three/);
    tap();
    expect(view.right).toHaveBeenCalledOnce();
  });

  it('keys for a question that lies over the reader', async () => {
    await read();
    const prompt = document.body.appendChild(document.createElement('div'));
    prompt.setAttribute('aria-modal', 'true');
    const button = prompt.appendChild(document.createElement('button'));
    await fireEvent.keyDown(button, { key: 'ArrowRight' });
    await fireEvent.keyDown(button, { key: 'Escape' });
    prompt.remove();
    expect(view.right).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('but a page that still moves counts, however the book is closed', async () => {
    await read();
    view.settle.mockClear();
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(view.settle).toHaveBeenCalledOnce();
    onClose.mockImplementation(() => expect(view.settle).toHaveBeenCalledTimes(2));
    await press('Close book');
    expect(onClose).toHaveBeenCalledOnce();
  });
});

describe('the way back', () => {
  const toChapter = async (name: string): Promise<void> => {
    await press('Contents');
    await fireEvent.click(await screen.findByRole('button', { name: new RegExp(`^${name}`) }));
  };

  it('leads to the page before the first jump; nothing is written', async () => {
    start = filed(at(0, 2));
    await read();
    await toChapter('Two');
    await vi.waitFor(() => expect(view.shown.at(-1)).toEqual(at(1)));
    await toChapter('Three');
    await vi.waitFor(() => expect(view.shown.at(-1)).toEqual(at(2)));
    expect(place.jumped).toHaveBeenCalledTimes(2);
    await press('Back to page 3');
    await vi.waitFor(() => expect(view.shown.at(-1)).toEqual(at(0, 2)));
    expect(place.turned).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(screen.queryByRole('button', { name: /^Back to/ })).toBeNull());
  });

  it('stores the old page again after pages were turned, and goes after three more turns', async () => {
    start = filed(at(0, 2));
    await read();
    await toChapter('Two');
    await vi.waitFor(() => expect(view.shown.at(-1)).toEqual(at(1)));
    await turn(at(1, 1));
    await fireEvent.click(await screen.findByRole('button', { name: 'Back to page 3' }));
    await vi.waitFor(() => expect(place.turned).toHaveBeenLastCalledWith({ place: filed(at(0, 2)), atEnd: false }));

    view.tell(at(0, 2), 'layout');
    (view.listeners.onTap as unknown as (z: string) => void)('middle');
    await screen.findByRole('button', { name: 'Contents' });
    await toChapter('Two');
    await vi.waitFor(() => expect(view.shown.at(-1)).toEqual(at(1)));
    for (const p of [1, 2, 3]) await turn(at(1, p));
    expect(await screen.findByRole('button', { name: 'Back to page 3' })).toBeInTheDocument();
    await turn(at(2, 0));
    await vi.waitFor(() => expect(screen.queryByRole('button', { name: /^Back to/ })).toBeNull());
  });
});

describe('the bars about another device', () => {
  it('Moved to page … has Undo and goes by its cross', async () => {
    await read();
    state.set({ drive: 'asked', bar: { kind: 'moved', toMs: filed(at(1)).bookPositionMs, deviceName: 'Boox' } });
    expect(await screen.findByText('Moved to page 5 from Boox')).toBeInTheDocument();
    await press('Undo');
    expect(place.undo).toHaveBeenCalled();
    await press('Dismiss');
    expect(place.dismiss).toHaveBeenCalled();
  });
  it('another device further on has two answers', async () => {
    await read();
    state.set({ drive: 'asked', bar: { kind: 'elsewhere', toMs: filed(at(2)).bookPositionMs } });
    expect(await screen.findByText('Another device is at page 9')).toBeInTheDocument();
    await press('Go there');
    await press('Stay here');
    expect(place.goThere).toHaveBeenCalledOnce();
    expect(place.stayHere).toHaveBeenCalledOnce();
  });
});

describe('a book that can not be opened says why', () => {
  it.each([
    ['damaged', "Bard couldn't open this book."],
    ['fixed', "This book has fixed pages, which Bard can't show yet."],
    ['protected', "Protected, can't be opened"],
    ['gone', "This book isn't in your library."],
  ] as const)('%s', async (why, words) => {
    open.mockRejectedValueOnce(new UnreadableError(why));
    render(Reader, { bookId: 'b', onClose, createView });
    expect(await screen.findByRole('alert')).toHaveTextContent(words);
    await fireEvent.click(screen.getAllByRole('button', { name: 'Close book' }).at(-1)!);
    expect(onClose).toHaveBeenCalled();
  });

  it('no connection: opens by itself when it is back', async () => {
    open.mockRejectedValueOnce(new UnreadableError('offline'));
    render(Reader, { bookId: 'b', onClose, createView });
    expect(await screen.findByRole('alert')).toHaveTextContent('This book needs a connection the first time you open it.');
    await fireEvent(window, new Event('online'));
    await vi.waitFor(() => expect(line()).toContain('pages left'));
  });

  it('an expired session: sign in, then it opens', async () => {
    authState.set('expired');
    open.mockRejectedValueOnce(new UnreadableError('offline'));
    render(Reader, { bookId: 'b', onClose, createView });
    expect(await screen.findByRole('alert')).toHaveTextContent('Your Google session expired.');
    await press('Sign in again');
    await vi.waitFor(() => expect(line()).toContain('pages left'));
  });

  it('closed while it opens: what was opened is closed too', async () => {
    let answer!: () => void;
    const usual = open.getMockImplementation()!;
    open.mockImplementationOnce(async (...a: unknown[]) => {
      await new Promise<void>((r) => (answer = r));
      return usual(...a);
    });
    render(Reader, { bookId: 'b', onClose, createView });
    await vi.waitFor(() => expect(answer).toBeDefined());
    cleanup();
    answer();
    await vi.waitFor(() => expect(opened.close).toHaveBeenCalled());
  });
});

describe('keys and taps', () => {
  it('move, and Escape closes what lies on top first', async () => {
    await read();
    const key = (k: string, more = {}) => fireEvent.keyDown(window, { key: k, ...more });
    await key('ArrowLeft');
    await key('ArrowRight');
    await key('PageDown');
    await key(' ');
    await key(' ', { shiftKey: true });
    expect([view.left, view.right, view.next, view.prev].map((f) => f.mock.calls.length)).toEqual([1, 1, 2, 1]);
    await key('ArrowRight', { altKey: true });
    expect(view.right).toHaveBeenCalledOnce();
    await press('Contents');
    await screen.findByRole('dialog');
    await key('ArrowRight');
    expect(view.right).toHaveBeenCalledOnce();
    await key('Escape');
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(onClose).not.toHaveBeenCalled();
    await key('Escape');
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('Android’s own bars show with the buttons only, and always again after the book', async () => {
    const hide = vi.fn();
    (h.ctx as Record<string, unknown>).hideSystemBars = hide;
    await read(); // no bars lie over the page here
    expect(hide).not.toHaveBeenCalled();
    cleanup();
    expect(hide).not.toHaveBeenCalled();

    const real = window.getComputedStyle.bind(window);
    const styles = vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) => (el.localName === 'i' ? ({ paddingTop: '24px', paddingBottom: '16px' } as CSSStyleDeclaration) : real(el, pseudo)));
    try {
      await read();
      expect(hide).toHaveBeenLastCalledWith(false);
      await turn(at(0, 2));
      await vi.waitFor(() => expect(hide).toHaveBeenLastCalledWith(true));
      cleanup();
      expect(hide).toHaveBeenLastCalledWith(false);
    } finally {
      styles.mockRestore();
    }
  });

  it('Android’s Back closes what lies on top, a picture over its word’s meaning alone, and then the book', async () => {
    await read();
    expect(bars).toHaveBeenLastCalledWith(true);
    await press('Contents');
    await screen.findByRole('dialog');
    expect(closeTopLayer()).toBe(true);
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    (view.listeners.onPicture as unknown as (src: string, alt: string) => void)('blob:map', 'A map');
    await screen.findByRole('dialog', { name: 'A map' });
    closeTopLayer();
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(onClose).not.toHaveBeenCalled();
    closeTopLayer();
    expect(onClose).toHaveBeenCalledOnce();
    cleanup();
    expect(closeTopLayer()).toBe(false);
  });

  it('closing lets go of the page before the book', async () => {
    await read();
    cleanup();
    expect(view.destroy.mock.invocationCallOrder[0]).toBeLessThan((opened.close as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0]!);
  });
});

describe('bookmarks', () => {
  it('stand in the order of the text, whatever was stored before it was counted', async () => {
    const mark = (id: string, p: TextPlace, bookPositionMs: number): Bookmark => ({ id, name: id, createdAt: '', ...filed(p), bookPositionMs }) as Bookmark;
    marks = [mark('late', at(2), 10), mark('early', at(0, 1), 999_999), mark('middle', at(1), 20)];
    await read();
    await press('Bookmarks');
    const names = within(await screen.findByRole('dialog')).getAllByRole('button').map((b) => /early|middle|late/.exec(b.textContent ?? '')?.[0]).filter(Boolean);
    expect([...new Set(names)]).toEqual(['early', 'middle', 'late']);
  });

  it('this page: named by its heading, removed again, and pinned beside the text', async () => {
    start = filed(at(1, 1));
    await read();
    await press('Bookmarks');
    const sheet = await screen.findByRole('dialog', { name: 'Bookmarks' });
    await fireEvent.click(within(sheet).getByRole('button', { name: 'Bookmark this page' }));
    await within(sheet).findByText('A heading');
    expect(marks).toMatchObject([{ name: 'A heading', pinned: false, partFileId: 'f!two.xhtml' }]);
    await fireEvent.click(within(sheet).getByRole('button', { name: 'Pin A heading' }));
    await vi.waitFor(() => expect(marks[0]!.pinned).toBe(true));
    await fireEvent.click(await within(sheet).findByRole('button', { name: 'Remove bookmark' }));
    await vi.waitFor(() => expect(marks).toEqual([]));
  });

  it('a tap on one jumps, and the way back is called so', async () => {
    marks = [{ id: 'm', ...filed(at(2, 1)), name: 'The map', createdAt: '' }];
    await read();
    await press('Bookmarks');
    await fireEvent.click(await screen.findByRole('button', { name: /^The map/ }));
    await vi.waitFor(() => expect(view.shown.at(-1)).toEqual(at(2, 1)));
    await press('Back to your page');
    await vi.waitFor(() => expect(view.shown.at(-1)).toEqual(at(0)));
  });
});

/** Plan 4.3 Task 6. A sentence is a third of a page, and as many as are in the book are spoken. */
describe('a narrated book', () => {
  const sentence = (chapter: number, unit: number, units = 500) => ({ index: chapter * 1000 + unit / 500, place: { chapter, unit }, units, file: 0, beginMs: 0, endMs: 0 });
  let said: Writable<VoiceState>;
  let voice: Record<'attach' | 'play' | 'ready' | 'pause' | 'skip' | 'setSpeed' | 'spokenNow', ReturnType<typeof vi.fn>>;
  const leave = vi.fn();
  const say = async (change: Partial<VoiceState>): Promise<void> => {
    said.update((s) => ({ ...s, ...change }));
    await new Promise((r) => setTimeout(r));
  };
  const lastShown = () => view.shown.at(-1);

  beforeEach(() => {
    leave.mockReset();
    said = writable({ bookId: 'b', playing: false, sentence: null, status: 'ready', speed: 1 });
    voice = {
      attach: vi.fn(() => leave),
      play: vi.fn(async () => say({ playing: true, sentence: sentence(0, 0) })),
      ready: vi.fn(async () => true),
      pause: vi.fn(() => void say({ playing: false })),
      skip: vi.fn(async () => null),
      setSpeed: vi.fn(),
      spokenNow: vi.fn(() => null),
    };
    (h.ctx as Record<string, unknown>).voice = { ...voice, state: said };
    indexEntries.set({ b: { bookId: 'b', partsKey: '', meta: { title: 'The Book' }, ebook: { narrated: true }, parts: [], chapters: [] } } as never);
  });
  afterEach(() => indexEntries.set({}));

  it('has the switch, the voice’s buttons, and Search at the top; one of text only has not', async () => {
    await read();
    for (const name of ['Read', 'Listen', 'Previous sentence', 'Play narration', 'Next sentence', 'Search', 'Contents']) expect(screen.getByRole('button', { name })).toBeInTheDocument();
    cleanup();
    indexEntries.set({});
    await read();
    for (const name of ['Listen', 'Play narration']) expect(screen.queryByRole('button', { name })).toBeNull();
    expect(screen.getByRole('button', { name: 'Search' })).toBeInTheDocument();
  });

  it('Play tapped before the book is there waits for it, and a second tap calls that off', async () => {
    let come = (): void => {};
    const slowly = ((...args: Parameters<typeof createBookView>) => {
      const now = createView(...args);
      const { show } = view;
      view.show = async (p) => {
        await new Promise<void>((resolve) => (come = resolve));
        view.show = show;
        return view.show(p);
      };
      return now;
    }) as typeof createBookView;
    render(Reader, { bookId: 'b', onClose, createView: slowly });
    await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Play narration' })).toBeInTheDocument());
    await press('Play narration');
    expect(voice.play).not.toHaveBeenCalled();
    await press('Pause narration');
    await press('Play narration');
    come();
    await vi.waitFor(() => expect(voice.play).toHaveBeenCalledTimes(1));
    expect(view.shown.length).toBe(1);
  });

  it('Listen tapped while the book needs a connection: nothing speaks by itself when that comes', async () => {
    open.mockRejectedValueOnce(new UnreadableError('offline'));
    const onListen = vi.fn();
    render(Reader, { bookId: 'b', onClose, createView, onListen } as never);
    await screen.findByRole('alert');
    await press('Listen');
    await fireEvent(window, new Event('online'));
    await vi.waitFor(() => expect(view?.shown.length).toBe(1));
    await new Promise((r) => setTimeout(r, 50));
    expect(voice.ready).not.toHaveBeenCalled();
    expect(onListen).not.toHaveBeenCalled();
    await press('Listen');
    await vi.waitFor(() => expect(voice.ready).toHaveBeenCalledTimes(1));
  });

  it('Listen tapped while it opens shows that it waits, and an open that fails ends that', async () => {
    let fail = (): void => {};
    open.mockImplementationOnce(() => new Promise((_, reject) => (fail = () => reject(new UnreadableError('offline')))));
    render(Reader, { bookId: 'b', onClose, createView } as never);
    await press('Listen');
    expect(screen.getByRole('button', { name: 'Listen' })).toHaveAttribute('aria-busy', 'true');
    fail();
    await screen.findByRole('alert');
    expect(screen.getByRole('button', { name: 'Listen' })).toHaveAttribute('aria-busy', 'false');
    await fireEvent(window, new Event('online'));
    await vi.waitFor(() => expect(view?.shown.length).toBe(1));
    expect(voice.ready).not.toHaveBeenCalled();
  });

  it('marks what is spoken, and turns when a sentence begins on another page', async () => {
    await read();
    await press('Play narration');
    await vi.waitFor(() => expect(view.speak).toHaveBeenLastCalledWith(at(0), 500, false));
    expect(screen.getByRole('button', { name: 'Pause narration' })).toBeInTheDocument();
    const shows = view.shown.length;
    await say({ sentence: sentence(0, 1000, 900) }); // to the next page
    expect(view.shown.length).toBe(shows);
    await say({ sentence: sentence(0, 1900) });
    expect(lastShown()).toEqual({ chapter: 0, unit: 1900 });
    expect(place.turned).not.toHaveBeenCalled();
  });

  it('stays where the reader turned to, with a way back', async () => {
    await read();
    await press('Play narration');
    await turn(at(1, 2));
    await say({ sentence: sentence(0, 1500) });
    expect(lastShown()).toEqual(at(0));
    await press('Back to narrator');
    expect(lastShown()).toEqual({ chapter: 0, unit: 1500 });
    await vi.waitFor(() => expect(screen.queryByRole('button', { name: 'Back to narrator' })).toBeNull());
    await say({ sentence: sentence(0, 3000) });
    expect(lastShown()).toEqual({ chapter: 0, unit: 3000 });
  });

  it('follows again when the voice reaches the page that was turned to', async () => {
    await read();
    await press('Play narration');
    await turn(at(0, 1));
    expect(screen.getByRole('button', { name: 'Back to narrator' })).toBeInTheDocument();
    await say({ sentence: sentence(0, 1500) });
    await say({ sentence: sentence(0, 3000) });
    await vi.waitFor(() => expect(screen.queryByRole('button', { name: 'Back to narrator' })).toBeNull());
    expect(lastShown()).toEqual({ chapter: 0, unit: 3000 });
  });

  it('paused away from the voice, its page is the one to go back to', async () => {
    await read();
    await press('Play narration');
    await say({ sentence: sentence(0, 1500) });
    await turn(at(1, 2));
    await say({ playing: false });
    await press('Back to page 2');
    expect(lastShown()).toEqual({ chapter: 0, unit: 1500 });
  });

  it('paused while nobody looked, it shows where the voice stopped, and Play goes on there', async () => {
    const seen = vi.spyOn(document, 'visibilityState', 'get');
    try {
      await read();
      await press('Play narration');
      const page = voice.attach.mock.calls[0]![1] as () => { place: TextPlace; end: TextPlace };
      seen.mockReturnValue('hidden');
      await say({ sentence: sentence(1, 500) });
      expect(lastShown()).toEqual(at(0));
      await say({ playing: false });
      await say({ sentence: sentence(1, 1000) }); // the exact one, a moment later
      expect(page()).toEqual({ place: { chapter: 1, unit: 1000 }, end: { chapter: 1, unit: 1500 } });
      seen.mockReturnValue('visible');
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.waitFor(() => expect(lastShown()).toEqual({ chapter: 1, unit: 1000 }));
      await vi.waitFor(() => expect(page().end.unit).toBeGreaterThan(1500)); // the page itself again
      expect(place.turned).not.toHaveBeenCalled();
    } finally {
      seen.mockRestore();
    }
  });

  it('read on after a pause, or moved by Bard: out of sight and back changes nothing', async () => {
    const seen = vi.spyOn(document, 'visibilityState', 'get');
    const turnTo = (state: 'hidden' | 'visible') => {
      seen.mockReturnValue(state);
      document.dispatchEvent(new Event('visibilitychange'));
    };
    try {
      await read();
      const page = voice.attach.mock.calls[0]![1] as () => { place: TextPlace };
      await press('Play narration');
      await say({ playing: false });
      await turn(at(1, 2));
      const shows = view.shown.length;
      turnTo('hidden');
      await say({ status: 'getting' });
      await say({ status: 'ready' });
      expect(page().place).toEqual(at(1, 2));
      turnTo('visible');
      await say({});
      expect(view.shown.length).toBe(shows);

      await say({ playing: true, sentence: sentence(0, 0) });
      turnTo('hidden');
      await say({ sentence: sentence(0, 3000) });
      await say({ playing: false });
      await goTo(filed(at(2, 1)));
      expect(page().place).toEqual(at(2, 1));
      turnTo('visible');
      await say({});
      expect(lastShown()).toEqual(at(2, 1));
    } finally {
      seen.mockRestore();
    }
  });

  it('opens at the sentence that is spoken', async () => {
    voice.spokenNow.mockReturnValue(sentence(1, 2000));
    start = filed(at(0, 1));
    await read();
    expect(view.shown).toEqual([{ chapter: 1, unit: 2000 }]);
  });

  it('shows the sentence that was skipped to', async () => {
    await read();
    voice.skip.mockImplementation(async () => {
      const to = sentence(0, 2000);
      await say({ sentence: to });
      return to;
    });
    await press('Next sentence');
    await vi.waitFor(() => expect(lastShown()).toEqual({ chapter: 0, unit: 2000 }));
    expect(view.speak).toHaveBeenLastCalledWith({ chapter: 0, unit: 2000 }, 500, false);
  });

  it('goes to the player with nothing spoken, and stays when nothing can be', async () => {
    const onListen = vi.fn();
    render(Reader, { bookId: 'b', onClose, createView, onListen });
    await vi.waitFor(() => expect(screen.getByText(/chapter$/)).toBeInTheDocument());
    voice.ready.mockImplementationOnce(async () => (await say({ status: 'over' }), false));
    await press('Listen');
    await vi.waitFor(() => expect(screen.getByText('Nothing more is read aloud from here on.')).toBeInTheDocument());
    await say({});
    expect(onListen).not.toHaveBeenCalled();
    await press('Dismiss');
    expect(screen.queryByText(/Nothing more/)).toBeNull();
    await press('Listen');
    await vi.waitFor(() => expect(onListen).toHaveBeenCalledOnce());
    expect(voice.play).not.toHaveBeenCalled();
  });

  it('goes to the player at once while it speaks, and touches nothing', async () => {
    const onListen = vi.fn();
    render(Reader, { bookId: 'b', onClose, createView, onListen });
    await vi.waitFor(() => expect(screen.getByText(/chapter$/)).toBeInTheDocument());
    await press('Play narration');
    await press('Listen');
    await vi.waitFor(() => expect(onListen).toHaveBeenCalledOnce());
    expect(voice.ready).not.toHaveBeenCalled();
    expect(voice.pause).not.toHaveBeenCalled();
  });

  it('goes to the player when Play was tapped just before, with no sheet’s step left behind', async () => {
    const onListen = vi.fn(() => expect(history.state?.readerLayer).toBeUndefined());
    render(Reader, { bookId: 'b', onClose, createView, onListen });
    await vi.waitFor(() => expect(screen.getByText(/chapter$/)).toBeInTheDocument());
    voice.play.mockImplementation(async () => {});
    await say({ status: 'getting' });
    await press('Listen');
    await press('Contents');
    expect(history.state?.readerLayer).toBe(true);
    await say({ playing: true, status: 'ready', sentence: sentence(0, 0) });
    await vi.waitFor(() => expect(onListen).toHaveBeenCalledOnce());
  });

  it('dims the rest of the page while it speaks, not when paused or on a page looked at', async () => {
    await local.set('reading-look', { voiceDim: true });
    await read();
    await press('Play narration');
    expect(view.speak).toHaveBeenLastCalledWith(at(0), 500, true);
    await turn(at(2, 1));
    await vi.waitFor(() => expect(view.speak).toHaveBeenLastCalledWith(at(0), 500, false));
    view.listeners.onTap!('middle' as never);
    await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Back to narrator' })).toBeInTheDocument());
    await press('Back to narrator');
    await vi.waitFor(() => expect(view.speak).toHaveBeenLastCalledWith(at(0), 500, true));
    await press('Pause narration');
    expect(view.speak).toHaveBeenLastCalledWith(at(0), 500, false);
  });

  it('without the mark none is made; the speed goes round', async () => {
    await local.set('reading-look', { voiceMark: false });
    await read();
    await press('Play narration');
    expect(view.speak).toHaveBeenLastCalledWith(null, 500, false);
    await press('Speed 1×');
    expect(voice.setSpeed).toHaveBeenLastCalledWith(1.25);
    await say({ speed: 1.3 });
    await press('Speed 1.3×');
    expect(voice.setSpeed).toHaveBeenLastCalledWith(1.5);
    await say({ speed: 2 });
    await press('Speed 2×');
    expect(voice.setSpeed).toHaveBeenLastCalledWith(1);
  });

  describe('the voice on a paired phone', () => {
    let phone: Writable<PhoneState>;
    const [follow, leavePhone] = [vi.fn(), vi.fn()];
    const is = async (change: Partial<PhoneState>): Promise<void> => {
      phone.update((s) => ({ ...s, ...change }));
      await new Promise((r) => setTimeout(r));
    };
    beforeEach(async () => {
      follow.mockReset();
      leavePhone.mockReset();
      phone = writable({ name: 'Galaxy', follows: false, offers: null, lost: false });
      (h.ctx as Record<string, unknown>).voice = { ...voice, state: said, phone: { state: phone, follow, leave: leavePhone } };
      await read();
    });

    it('is offered over a page that is read, until it is answered', async () => {
      expect(screen.queryByText(/Galaxy/)).toBeNull();
      await is({ offers: 'asks' });
      await turn(at(3)); // the bars are away
      expect(screen.getByText('Galaxy is reading this book aloud')).toBeInTheDocument();
      await press('Not now');
      expect(leavePhone).toHaveBeenCalledTimes(1);
      await is({ offers: 'quietly' });
      expect(screen.queryByText(/Galaxy/)).toBeNull();
      (view.listeners.onTap as unknown as (z: string) => void)('middle');
      await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Follow' })).toBeInTheDocument());
      expect(screen.queryByRole('button', { name: 'Not now' })).toBeNull();
      await press('Follow');
      expect(follow).toHaveBeenCalledTimes(1);
    });

    it('while it is followed the page turns, the bar comes with the others, and the speed is the phone’s', async () => {
      await is({ follows: true });
      await say({ playing: true, sentence: sentence(1, 0) });
      expect(lastShown()).toEqual({ chapter: 1, unit: 0 });
      expect(screen.getByText('The voice is on Galaxy')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Speed 1×' })).toBeDisabled();
      (view.listeners.onTap as unknown as (z: string) => void)('middle');
      await vi.waitFor(() => expect(screen.queryByText('The voice is on Galaxy')).toBeNull());
      await is({ lost: true });
      expect(screen.getByText(/can't hear Galaxy/)).toBeInTheDocument();
      await press('Stop following');
      expect(leavePhone).toHaveBeenCalledTimes(1);
    });

    it('Listen leaves the phone, and the player here stands at the page', async () => {
      await is({ follows: true });
      await say({ playing: true, sentence: sentence(0, 0) });
      leavePhone.mockImplementation(() => void say({ playing: false }));
      await press('Listen');
      await vi.waitFor(() => expect(voice.ready).toHaveBeenCalledTimes(1));
      expect(leavePhone).toHaveBeenCalledTimes(1);
    });

    it('says when the phone doesn’t answer', async () => {
      await is({ follows: true });
      await say({ status: 'phone' });
      expect(screen.getByText("Bard can't reach Galaxy. Open Bard on it, and try again.")).toBeInTheDocument();
    });
  });

  it('lets go of the voice when it closes', async () => {
    await read();
    cleanup();
    expect(leave).toHaveBeenCalledOnce();
  });
});

/** Plan 6.1: with room for them. */
describe('panels beside the page', () => {
  const resize = async (width: number, height: number): Promise<void> => {
    Object.assign(window, { innerWidth: width, innerHeight: height });
    await fireEvent(window, new Event('resize'));
  };
  beforeEach(() => resize(1024, 768));
  const side = () => screen.queryByRole('complementary', { name: 'Side panel' });

  it('take the focus when they open, and the page when a place was picked', async () => {
    await read();
    await press('Show side panel');
    await vi.waitFor(() => expect(screen.getByRole('tab', { name: 'Contents' })).toHaveFocus());
    await fireEvent.click(within(side()!).getByRole('button', { name: /^Two/ }));
    expect(document.querySelector('.reader-page')!.contains(document.activeElement)).toBe(true);
    await vi.waitFor(() => expect(view.shown.at(-1)).toEqual(at(1)));
  });

  it('open from the buttons at the page’s head and foot too, and Escape closes them before the book (plan 10)', async () => {
    await read();
    await press('Search');
    await vi.waitFor(() => expect(screen.getByRole('tab', { name: 'Search' })).toHaveAttribute('aria-selected', 'true'));
    expect(screen.queryByRole('dialog')).toBeNull();
    await fireEvent.keyDown(side()!.querySelector('input')!, { key: 'Escape' });
    expect(side()).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('leave the keys that scroll a list to it, and the others to the page', async () => {
    await read();
    await press('Show side panel');
    const row = within(side()!).getByRole('button', { name: /^Two/ });
    await fireEvent.keyDown(row, { key: 'PageDown' });
    expect(view.next).not.toHaveBeenCalled();
    await fireEvent.keyDown(row, { key: 'ArrowRight' });
    expect(view.right).toHaveBeenCalledOnce();
    await fireEvent.keyDown(screen.getByRole('tab', { name: 'Contents' }), { key: 'ArrowLeft', altKey: true });
    expect(screen.getByRole('tab', { name: 'Contents' })).toHaveAttribute('aria-selected', 'true');
  });

  it('stay while a keyboard on the screen makes the window lower, and not when it is turned', async () => {
    await read();
    await press('Show side panel');
    await fireEvent.click(screen.getByRole('tab', { name: 'Search' }));
    const field = within(side()!).getByRole('searchbox');
    field.focus();
    await resize(1024, 400);
    expect(field).toHaveFocus();
    await resize(400, 768);
    expect(side()).toBeNull();
  });

  it('are dragged wider by the edge or the keys, and stay so', async () => {
    await read();
    await press('Show side panel');
    const edge = screen.getByRole('separator', { name: 'Width of the side panel' });
    edge.setPointerCapture = () => {};
    const by = (type: string, x: number) => fireEvent(edge, Object.assign(new MouseEvent(type, { bubbles: true, clientX: x }), { pointerId: 1 }));
    const wide = async () => (await local.get<{ wide: number }>('reading-panels'))!.wide;
    await by('pointerdown', 320);
    await by('pointermove', 400);
    expect(edge).toHaveAttribute('aria-valuenow', '400');
    expect(await wide()).toBe(320);
    await by('pointercancel', 400);
    expect(edge).toHaveAttribute('aria-valuenow', '320');
    await by('pointerdown', 320);
    await by('pointermove', 2000);
    await by('pointerup', 2000);
    expect(await wide()).toBe(624); // 400 are left for the page
    await fireEvent.keyDown(edge, { key: 'ArrowLeft' });
    expect(await wide()).toBe(604);
    expect(view.left).not.toHaveBeenCalled();
  });

  it('take over what lay over the page when the window grows', async () => {
    await local.set('reading-panels', { left: true, tab: 'search' });
    await resize(600, 768);
    await read();
    await press('Bookmarks');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await resize(1024, 768);
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByRole('tab', { name: 'Bookmarks' })).toHaveAttribute('aria-selected', 'true');
    await fireEvent.keyDown(document.body, { key: 'ArrowRight' });
    expect(view.right).toHaveBeenCalledOnce();
  });
});

it('a second try to get to a chapter has a way back too', async () => {
  start = filed(at(1));
  await read();
  view.broken = new NotOnDeviceError('three.xhtml');
  (view.listeners.onLink as unknown as (l: unknown) => void)({ inside: at(2) });
  await vi.waitFor(() => screen.getByRole('button', { name: 'Try again' }));
  view.broken = null;
  await press('Try again');
  await vi.waitFor(() => expect(view.shown.at(-1)).toEqual(at(2)));
  await vi.waitFor(() => screen.getByRole('button', { name: /^Back to page/ }));
});

describe('a finger that slides at the side', () => {
  const slide = (): Slide => view.listeners.onSlide as unknown as Slide;
  const veil = (): number => Number(document.querySelector<HTMLElement>('.reader-veil')?.style.opacity ?? 0);
  afterEach(() => brightness.set(null));

  it('on the web makes the page darker, and at the top it is as it was', async () => {
    await read();
    expect(slide().start()).toBe(true);
    slide().by(-0.4);
    await vi.waitFor(() => expect(veil()).toBeCloseTo(0.28));
    slide().by(0.1);
    await vi.waitFor(() => expect(document.querySelector('.reader-veil')).toBeNull());
    expect(document.querySelector('.reader-brightness')).not.toBeNull();
    slide().end();
    await vi.waitFor(() => expect(document.querySelector('.reader-brightness')).toBeNull(), { timeout: 400 });
  });

  it('in the app sets the screen, from how bright it is now, and gives it back with the book', async () => {
    const light = { now: vi.fn(async () => 0.25), set: vi.fn() };
    (h.ctx as Record<string, unknown>).screenLight = light;
    await read();
    slide().start();
    slide().by(0.2);
    await vi.waitFor(() => expect(light.set.mock.lastCall![0]).toBeCloseTo((0.25 ** (1 / 2.2) + 0.2) ** 2.2));
    slide().end();
    expect(document.querySelector('.reader-veil')).toBeNull();
    cleanup();
    expect(light.set).toHaveBeenLastCalledWith(null);
  });

  it('does nothing while a sheet is open, or when it is turned off', async () => {
    await read();
    view.tell(at(0), 'jump');
    setSlidesBrightness(false);
    expect(slide().start()).toBe(false);
    setSlidesBrightness(true);
    expect(slide().start()).toBe(true);
    slide().end();
    (view.listeners.onLink as unknown as (l: unknown) => void)({ outside: 'https://example.com/' });
    expect(slide().start()).toBe(false);
  });
});

describe('the pictures', () => {
  const lookFor = async (texts: Record<string, string>): Promise<void> => {
    vi.stubGlobal('IntersectionObserver', class { observe(): void {} disconnect(): void {} });
    await read();
    Object.assign(opened.files, {
      has: () => true,
      size: () => 9000,
      text: async (path: string) => {
        if (!(path in texts)) throw new NotOnDeviceError(path);
        return `<html xmlns="http://www.w3.org/1999/xhtml"><body>${texts[path]}</body></html>`;
      },
    });
    await press('Contents');
    await fireEvent.click(await screen.findByRole('tab', { name: 'Pictures' }));
  };
  afterEach(() => vi.unstubAllGlobals());
  const none = { 'one.xhtml': 'a', 'two.xhtml': 'b', 'three.xhtml': 'c', 'notes.xhtml': 'd' };

  it('a book without any says so, and so does one that is not all here', async () => {
    await lookFor(none);
    expect(await screen.findByText('No pictures in this book')).toBeInTheDocument();
    cleanup();
    await lookFor({ 'one.xhtml': 'a', 'two.xhtml': 'b', 'three.xhtml': 'c' });
    expect(await screen.findByText(/1 chapter isn't on this device yet and couldn't be looked through/)).toBeInTheDocument();
  });

  it('those after the page that was read are covered, also when a later page is only looked at', async () => {
    start = filed(at(1));
    const img = (name: string): string => `<img src="${name}.jpg" alt="${name}"/>`;
    await lookFor({ ...none, 'one.xhtml': img('Before'), 'two.xhtml': `${'x'.repeat(3 * PAGE_UNITS)}${img('After')}` });
    expect(await screen.findByRole('button', { name: /^Before/ })).toBeInTheDocument();
    const covered = (): HTMLElement | null => screen.queryByRole('button', { name: /^Show the picture on page/ });
    expect(covered()).toBeInTheDocument();
    expect(screen.queryByText('After')).toBeNull();
    await turn(at(1, 3));
    await vi.waitFor(() => expect(covered()).toBeNull());
    await turn(at(0));
    await vi.waitFor(() => expect(covered()).toBeInTheDocument());
  });
});

describe('“Where was I?”', () => {
  const DAY = 24 * 3_600_000;
  const recap = vi.fn(async () => ({ sentence: '', place: at(2), length: 0, turns: writable([]), step: writable({ is: 'rest' }), ask: vi.fn(), again: vi.fn() }));
  const hasKey = writable(true);
  const button = () => screen.queryByRole('button', { name: 'Where was I?' });
  const shows = () => vi.waitFor(() => expect(button()).toBeInTheDocument());
  /** Opened at the third chapter, read last so many days ago. */
  async function back(days: number, p: TextPlace = at(2)): Promise<void> {
    start = filed(p);
    (h.ctx as Record<string, unknown>).explain = { hasKey, recap, readTo: vi.fn() };
    Object.assign(place, { readBefore: Date.now() - days * DAY });
    await read();
  }
  beforeEach(() => {
    recap.mockClear();
    hasKey.set(true);
    progressByBook.set({});
  });

  it('is offered after weeks, and asks nobody before it is tapped', async () => {
    await back(36);
    await shows();
    screen.getByText('Last read 5 weeks ago.');
    expect(recap).not.toHaveBeenCalled();
    await press('Where was I?');
    expect(recap).toHaveBeenCalledWith(opened, at(2), '');
    expect(screen.getByRole('dialog', { name: 'Where was I?' })).toBeInTheDocument();
  });

  it('tells no more than up to where they had stopped, wherever they look since', async () => {
    await back(36);
    await shows();
    await turn(at(2, 3));
    (view.listeners.onTap as unknown as (z: string) => void)('middle');
    await shows();
    await press('Where was I?');
    expect(recap).toHaveBeenCalledWith(opened, at(2), '');
  });

  it('follows when Bard goes to another place', async () => {
    await back(36);
    await shows();
    await goTo(filed(at(1, 2)));
    await press('Where was I?');
    expect(recap).toHaveBeenCalledWith(opened, at(1, 2), '');
  });

  it('waits for Drive, which may know of yesterday', async () => {
    state.set({ drive: 'asking', bar: null });
    await back(36);
    expect(button()).toBeNull();
    Object.assign(opened.place, { readBefore: Date.now() - DAY });
    state.set({ drive: 'asked', bar: null });
    await new Promise((r) => setTimeout(r, 20));
    expect(button()).toBeNull();
  });

  it('goes when it is dismissed, and with the pages that are turned', async () => {
    await back(36);
    await shows();
    await press('Dismiss');
    expect(button()).toBeNull();
    cleanup();
    await back(36);
    await shows();
    for (let i = 0; i < 11; i++) await turn(at(2, i % 3));
    (view.listeners.onTap as unknown as (z: string) => void)('middle');
    await vi.waitFor(() => expect(document.querySelector('.reader-foot')).toBeInTheDocument());
    expect(button()).toBeNull();
  });

  it.each<[string, () => Promise<void>]>([
    ['read last week', () => back(7)],
    ['hardly begun', () => back(36, at(0, 2))],
    ['no key', () => (hasKey.set(false), back(36))],
    ['finished', () => (progressByBook.set({ b: { finished: true } } as never), back(36))],
  ])('is not offered: %s', async (_, go) => {
    await go();
    await new Promise((r) => setTimeout(r, 20));
    expect(button()).toBeNull();
  });
});

describe('a page button that is held, on an e-ink screen', () => {
  let now = 0;
  let page = 0;
  /** Three pages into the first chapter; each turn is one page. */
  const readInk = async (): Promise<void> => {
    now = 10_000;
    page = 1;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    setEInk(true);
    start = filed(at(0, 1));
    await read();
    const turn = (by: number) => async (): Promise<void> => {
      if (page + by < 0 || page + by > 11) return;
      page += by;
      view.tell(at(Math.floor(page / 4), page % 4), 'turn');
    };
    view.next.mockImplementation(turn(1));
    view.prev.mockImplementation(turn(-1));
  };
  const down = (key: string, repeat = false): Promise<boolean> => fireEvent.keyDown(window, { key, repeat });
  const hold = async (key: string, ms: number): Promise<void> => {
    await down(key);
    for (let t = 0; t < ms; t += 150) {
      now += 150;
      await down(key, true);
      await Promise.resolve();
    }
  };
  const letGo = (key: string): Promise<boolean> => fireEvent.keyUp(window, { key });
  const buttons = () => screen.queryByRole('button', { name: 'Stay here' });
  afterEach(() => {
    vi.restoreAllMocks();
    setEInk(false);
  });

  it('a press is one page, also a slow one', async () => {
    await readInk();
    await hold('PageDown', 450);
    await letGo('PageDown');
    expect(page).toBe(2);
    expect(place.turned).toHaveBeenCalledTimes(1);
    expect(place.turned).toHaveBeenCalledWith({ place: filed(at(0, 2)), atEnd: false });
    expect(buttons()).toBeNull();
  });

  it('pages go by for as long as it is held, and the place stays where it was', async () => {
    await readInk();
    await hold('PageDown', 1500);
    expect(page).toBe(5);
    await letGo('PageDown');
    expect(await screen.findByRole('button', { name: 'Stay here' })).toBeInTheDocument();
    expect(place.turned).toHaveBeenLastCalledWith({ place: filed(at(0, 1)), atEnd: false });
    await fireEvent.click(screen.getByRole('button', { name: 'Back to page 2' }));
    await vi.waitFor(() => expect(view.shown.at(-1)).toEqual(at(0, 1)));
    expect(place.turned).toHaveBeenLastCalledWith({ place: filed(at(0, 1)), atEnd: false });
  });

  it('too far: held the other way it goes back, and the way to the start is still there', async () => {
    await readInk();
    await hold('PageDown', 1950);
    await letGo('PageDown');
    expect(page).toBe(6);
    await hold('PageUp', 600);
    await letGo('PageUp');
    expect(page).toBe(4);
    expect(await screen.findByRole('button', { name: 'Back to page 2' })).toBeInTheDocument();
    expect(place.turned).toHaveBeenLastCalledWith({ place: filed(at(0, 1)), atEnd: false });
    await down('PageDown');
    expect(place.turned).toHaveBeenLastCalledWith({ place: filed(at(1, 1)), atEnd: false });
  });

  it('the last page never ends the book that way', async () => {
    await readInk();
    await hold('PageDown', 9000);
    await letGo('PageDown');
    expect(page).toBe(11);
    await fireEvent.click(await screen.findByRole('button', { name: 'Stay here' }));
    expect(place.turned).toHaveBeenLastCalledWith({ place: filed(at(2, 3)), atEnd: false });
    expect(place.turned.mock.calls.every(([p]) => !(p as { atEnd: boolean }).atEnd)).toBe(true);
  });

  it('it ends too when nobody says that the button was let go', async () => {
    await readInk();
    await hold('PageDown', 1500);
    expect(buttons()).toBeNull();
    await vi.waitFor(() => expect(buttons()).not.toBeNull(), { timeout: 2000 });
  });

  it('elsewhere a held key turns as before, and every page counts', async () => {
    await readInk();
    setEInk(false);
    await down('PageDown');
    await down('PageDown', true);
    await letGo('PageDown');
    expect(place.turned).toHaveBeenLastCalledWith({ place: filed(at(0, 3)), atEnd: false });
    expect(buttons()).toBeNull();
  });
});

describe('skimming', () => {
  const slider = (): HTMLInputElement => screen.getByRole('slider', { name: 'Skim through the book' });
  /** Drags to this page of the book, from 0. */
  const drag = async (page: number): Promise<void> => {
    await fireEvent.pointerDown(slider());
    await fireEvent.input(slider(), { target: { value: String(page * PAGE_UNITS) } });
  };
  const letGo = (): Promise<boolean> => fireEvent.pointerUp(slider());
  const last = (): TextPlace => view.shown.at(-1)!;

  it('shows the page under the finger, and says which one it is', async () => {
    await read();
    await drag(6);
    expect(line()).toContain('Page 7 of 12');
    expect(line()).toContain('Two');
    await vi.waitFor(() => expect(last()).toEqual(at(1, 2)));
    expect(place.turned).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Stay here' })).toBeNull();
  });

  it('back leads to the page before all of it, with nothing stored and nothing read', async () => {
    const pages = { shown: vi.fn(), spoken: vi.fn(), forget: vi.fn(), close: vi.fn() };
    (h.ctx as Record<string, unknown>).stats = { open: () => pages };
    start = filed(at(0, 1));
    await read();
    pages.shown.mockClear();
    await drag(6);
    await vi.waitFor(() => expect(last()).toEqual(at(1, 2)));
    expect(pages.shown).not.toHaveBeenCalled(); // under the finger nothing is read
    await letGo();
    expect(await screen.findByRole('button', { name: 'Stay here' })).toBeInTheDocument();
    expect(pages.shown).toHaveBeenCalledTimes(1);
    await drag(9);
    await letGo();
    await vi.waitFor(() => expect(last()).toEqual(at(2, 1)));
    await press('Back to page 2');
    await vi.waitFor(() => expect(last()).toEqual(at(0, 1)));
    expect(pages.forget).toHaveBeenCalledTimes(2);
    expect(place.turned).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: /^Back to|^Stay/ })).toBeNull();
  });

  it('Stay here makes it the place, and never ends the book', async () => {
    await read();
    await drag(11);
    await letGo();
    await fireEvent.click(await screen.findByRole('button', { name: 'Stay here' }));
    expect(place.turned).toHaveBeenCalledWith({ place: filed(at(2, 3)), atEnd: false });
    await vi.waitFor(() => expect(screen.queryByRole('button', { name: /^Back to|^Stay/ })).toBeNull());
  });

  it('a page turned there is a place too, and only the way back stays', async () => {
    await read();
    await drag(6);
    await letGo();
    await screen.findByRole('button', { name: 'Stay here' });
    await turn(at(1, 3));
    await vi.waitFor(() => expect(screen.queryByRole('button', { name: 'Stay here' })).toBeNull());
    expect(screen.getByRole('button', { name: 'Back to page 1' })).toBeInTheDocument();
    expect(place.turned).toHaveBeenCalledWith({ place: filed(at(1, 3)), atEnd: false });
  });

  it('dragged back to where it began, or called off, it was no look at all', async () => {
    await read();
    await drag(6);
    await vi.waitFor(() => expect(last()).toEqual(at(1, 2)));
    await fireEvent.input(slider(), { target: { value: '0' } });
    await letGo();
    await vi.waitFor(() => expect(last()).toEqual(at(0)));
    await drag(6);
    await vi.waitFor(() => expect(last()).toEqual(at(1, 2)));
    await fireEvent.keyDown(slider(), { key: 'Escape' });
    await vi.waitFor(() => expect(last()).toEqual(at(0)));
    await new Promise((r) => setTimeout(r, 200));
    expect(screen.queryByRole('button', { name: /^Back to|^Stay/ })).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('by keys: a page, a chapter, and the end', async () => {
    await read();
    for (const key of ['ArrowRight', 'ArrowRight', 'PageUp']) await fireEvent.keyDown(slider(), { key });
    expect(line()).toContain('Page 5 of 12');
    await fireEvent.keyDown(slider(), { key: 'End' });
    await fireEvent.keyDown(slider(), { key: 'Enter' });
    await vi.waitFor(() => expect(last()).toEqual({ chapter: 2, unit: 4 * PAGE_UNITS - 1 }));
    await screen.findByRole('button', { name: 'Stay here' });
  });

  it('a part that is not on this device says so, and leads back all the same', async () => {
    await read();
    await drag(6);
    await vi.waitFor(() => expect(last()).toEqual(at(1, 2)));
    view.broken = new NotOnDeviceError('three.xhtml');
    await drag(9);
    await letGo();
    await screen.findByText(/isn't on this device yet/);
    view.broken = null;
    await press('Back to page 1');
    await vi.waitFor(() => expect(last()).toEqual(at(0)));
  });

  it('while the voice speaks it reads on where it was, and the way back is to the narrator', async () => {
    const said = writable<VoiceState>({ bookId: 'b', playing: false, sentence: null, status: 'ready', speed: 1 });
    (h.ctx as Record<string, unknown>).voice = { attach: () => () => {}, state: said, spokenNow: () => null };
    indexEntries.set({ b: { bookId: 'b', partsKey: '', meta: { title: 'The Book' }, ebook: { narrated: true }, parts: [], chapters: [] } } as never);
    await read();
    const speak = (page: number) => said.update((s) => ({ ...s, playing: true, sentence: { index: page, place: at(0, page), units: 50 } as never }));
    speak(0);
    await drag(6);
    await vi.waitFor(() => expect(last()).toEqual(at(1, 2)));
    speak(1);
    await new Promise((r) => setTimeout(r, 200));
    expect(last()).toEqual(at(1, 2));
    await letGo();
    expect(await screen.findByRole('button', { name: 'Back to narrator' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Stay here' })).toBeNull();
    indexEntries.set({});
  });
});

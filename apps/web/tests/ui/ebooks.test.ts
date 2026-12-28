// @vitest-environment jsdom
/** Plan 4.1 Task 6: ebooks in the library: their tiles and words, the filter, the menu, and the sheet a tap opens. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/svelte';
import { get } from 'svelte/store';
import '@testing-library/jest-dom/vitest';
import {
  DEFAULT_SETTINGS,
  askedHow,
  continueBook,
  controllerState,
  coverUrls,
  downloadStates,
  downloadedIds,
  filterBooks,
  indexEntries,
  library,
  libraryStatus,
  openAndShow,
  progressByBook,
  resetAppContext,
  setAppContext,
  settings,
  shownEbook,
  type AppContext,
  type Book,
  type ControllerState,
  type IndexEntry,
  type LibraryFilter,
  platformHas,
} from '../../src/ui/stores/app';
import { bookStatusText, recentBooks, seriesCountText, seriesSummary, type LibraryState } from '../../src/ui/libraryView';
import { closeTopLayer } from '../../src/ui/openLayers';
import EbookSheet from '../../src/ui/components/EbookSheet.svelte';
import ChapterDrawer from '../../src/ui/components/player/ChapterDrawer.svelte';
import LibraryScreen from '../../src/ui/screens/Library.svelte';
import SeriesScreen from '../../src/ui/screens/Series.svelte';
import { FLAME, KINDLING, LANTERN, nestedIndex, nestedLibrary, rec } from './nestedFixture';

const NAMES = { plain: 'Paper Compass', narrated: 'Tidewater', locked: 'Glass Orchard', broken: 'Torn Page' } as const;

function ebook(id: string, title: string): Book {
  const epub = { fileId: id, name: `${title}.epub`, size: 1000 };
  return { id, kind: 'file', title, parts: [], epub, seriesId: null, seriesIndex: null, sidecars: {} };
}
function entry(id: string, author: string, about: IndexEntry['ebook'], more: Partial<IndexEntry> = {}): IndexEntry {
  return { bookId: id, partsKey: `${id}:k`, meta: { title: id, author }, parts: [], chapters: [], ebook: about, ...more };
}
const ENTRIES = {
  plain: entry('plain', 'Ida Marlow', { narrated: false }),
  narrated: entry('narrated', 'Jonas Reed', { narrated: true, narrationMs: (8 * 60 + 10) * 60_000 }),
  locked: entry('locked', 'Mira Holt', { narrated: false, locked: 'protected' }),
  broken: entry('broken', '', { narrated: false, locked: 'damaged' }),
};

/** The nested library with four ebooks at the top. */
function seed(): void {
  const lib = nestedLibrary();
  for (const [id, title] of Object.entries(NAMES)) {
    lib.books[id] = ebook(id, title);
    lib.top.push({ type: 'book', id });
  }
  library.set(lib);
  indexEntries.set({ ...nestedIndex(), ...ENTRIES });
}
/** Puts one of them into The Ember Trilogy, between its first and second audiobook. */
function intoEmber(id: keyof typeof NAMES, seriesIndex: number): void {
  library.update((lib) => {
    lib.books[id] = { ...lib.books[id]!, seriesId: 'ember', seriesIndex };
    lib.series.ember!.bookIds.push(id);
    return { ...lib, top: lib.top.filter((t) => t.id !== id) };
  });
}
const state = (): LibraryState => ({
  library: get(library),
  index: get(indexEntries),
  progress: get(progressByBook),
  downloaded: get(downloadedIds),
  reader: get(platformHas).reader,
});
/** The Android app until plan 4.5: everything as in plan 4.1. */
const withoutReader = (): void => platformHas.update((has) => ({ ...has, reader: false }));

const openBook = vi.fn(async (): Promise<{ kind: string }> => ({ kind: 'none' }));
const dropOpening = vi.fn();
const playOpened = vi.fn(async () => {});
beforeEach(async () => {
  location.hash = '#/library';
  await new Promise((r) => setTimeout(r)); // its `hashchange` comes late
  seed();
  progressByBook.set({});
  downloadedIds.set(new Set());
  downloadStates.set({});
  coverUrls.set({});
  controllerState.set(null);
  settings.set({ ...DEFAULT_SETTINGS });
  libraryStatus.set('ok');
  shownEbook.set(null);
  platformHas.update((has) => ({ ...has, reader: true }));
  const services = { canMerge: () => true, loadBookmarks: async () => [] };
  const scanner = { cached: async () => ({ trees: [], old: [] }) };
  setAppContext({ openBook, dropOpening, local: { get: async () => undefined, set: async () => {} }, services, scanner, getRootIds: () => [], controller: { playOpened } } as unknown as AppContext);
  openBook.mockClear();
  playOpened.mockClear();
});
afterEach(() => {
  cleanup();
  resetAppContext();
});

const tile = (title: string) => screen.getByRole('button', { name: new RegExp(`^${title}`) });
const chip = (name: string) => screen.queryByRole('button', { name });
const icons = (el: HTMLElement) => [...el.querySelectorAll('[data-icon]')].map((i) => i.getAttribute('data-icon'));

describe('tiles', () => {
  it.each([
    ['plain', 'Ebook', ['book']],
    ['narrated', 'Ebook with narration', ['book', 'headphones']],
    ['locked', "Protected, can't be opened", ['book']],
    ['broken', "Damaged, can't be opened", ['book']],
  ] as const)('%s: "%s" under the title and in the label, and its picture in the corner', (id, words, pictures) => {
    render(LibraryScreen, { mode: 'library' });
    const el = tile(NAMES[id]);
    expect(el).toHaveAccessibleName(`${NAMES[id]}, ${words}`);
    expect(el.querySelector('.tile-sub')).toHaveTextContent(words);
    expect(icons(el)).toEqual(pictures);
  });

  it('without the reader nothing of a place or a download shows on one, whatever is stored for it', () => {
    withoutReader();
    progressByBook.set({ narrated: rec('narrated', 5000), plain: rec('plain', 9000, true) });
    downloadedIds.set(new Set(['narrated']));
    downloadStates.set({ plain: { state: 'downloading', bytesDone: 1, bytesTotal: 2 } });
    render(LibraryScreen, { mode: 'library' });
    for (const title of [NAMES.plain, NAMES.narrated]) {
      expect(tile(title).querySelector('.status, .ring')).toBeNull();
      expect(tile(title)).not.toHaveAccessibleName(/download|stream|left|Finished/);
    }
  });

  it('an audiobook keeps its badge and words', () => {
    render(LibraryScreen, { mode: 'library' });
    expect(tile('The Lantern Road')).toHaveAccessibleName('The Lantern Road, Not started, streaming');
    expect(icons(tile('The Lantern Road'))).toEqual(['cloud']);
  });

  it('one that was not read yet is an ebook, and is not called damaged on a guess', () => {
    const { plain: _, ...others } = ENTRIES;
    indexEntries.set({ ...others, broken: { ...ENTRIES.broken, unread: true } });
    const words = (id: string) => bookStatusText(state(), get(library).books[id]!);
    expect(words('plain')).toBe('Ebook');
    expect(words('broken')).toBe('Ebook');
  });

  it('that it is protected counts though its cover could not be read', () => {
    indexEntries.set({ locked: { ...ENTRIES.locked, unread: true, namesRead: true } });
    expect(bookStatusText(state(), get(library).books.locked!)).toBe("Protected, can't be opened");
  });
});

describe('the filter', () => {
  const titles = (filter: LibraryFilter, query = '') => filterBooks(state(), filter, query).map((b) => b.id);
  const EBOOKS = ['plain', 'narrated', 'locked', 'broken'];

  it('Audiobooks and Ebooks take the library apart, and All has both', () => {
    expect(titles('ebooks')).toEqual(EBOOKS);
    expect(titles('all')).toHaveLength(titles('audiobooks').length + EBOOKS.length);
    expect(titles('audiobooks').some((id) => EBOOKS.includes(id))).toBe(false);
  });

  it('Not started, Finished and Downloaded are of audiobooks only where nothing can be read', () => {
    withoutReader();
    progressByBook.set({ plain: rec('plain', 5, true), lantern: rec('lantern', 5, true) });
    downloadedIds.set(new Set(['plain', 'lantern']));
    expect(titles('finished')).toEqual(['lantern']);
    expect(titles('downloaded')).toEqual(['lantern']);
    expect(titles('notStarted')).not.toContain('narrated');
    expect(titles('notStarted')).toContain('kindling');
  });

  it('search finds an ebook by its author', () => {
    expect(titles('all', 'jonas')).toEqual(['narrated']);
    expect(titles('ebooks', 'MARLOW')).toEqual(['plain']);
  });

  it('Ebooks shows tall covers, every other list square ones', async () => {
    render(LibraryScreen, { mode: 'library' });
    expect(document.querySelector('.tall')).toBeNull();
    await fireEvent.click(chip('Ebooks')!);
    expect(document.querySelectorAll('.tile')).toHaveLength(4);
    expect(document.querySelectorAll('.tile .cover-art.tall')).toHaveLength(4);
    await fireEvent.click(chip('Audiobooks')!);
    expect(document.querySelector('.tall')).toBeNull();
    expect(screen.queryByRole('button', { name: /^Tidewater/ })).toBeNull();
    expect(tile('The Lantern Road')).toBeInTheDocument();
  });

  it.each([
    ['audiobooks', () => library.set(nestedLibrary())],
    ['ebooks', () => library.update((lib) => ({ ...lib, books: { plain: lib.books.plain! }, series: {}, top: [{ type: 'book', id: 'plain' }] }))],
  ])('with only %s there are no such chips', (_, only) => {
    only();
    render(LibraryScreen, { mode: 'library' });
    expect(chip('All')).toBeInTheDocument();
    expect(chip('Audiobooks')).toBeNull();
    expect(chip('Ebooks')).toBeNull();
  });

  it('is All when the chosen kind is the only one left', async () => {
    render(LibraryScreen, { mode: 'library' });
    await fireEvent.click(chip('Ebooks')!);
    library.set(nestedLibrary());
    await vi.waitFor(() => expect(chip('All')).toHaveAttribute('aria-pressed', 'true'));
    expect(tile('The Lantern Road')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open series The Ember Trilogy' })).toBeInTheDocument();
  });

  it('an empty library names .epub too', () => {
    library.set({ rootId: 'r', rootName: 'Audiobooks', books: {}, series: {}, top: [] });
    render(LibraryScreen, { mode: 'library' });
    expect(screen.getByRole('region', { name: 'Welcome' })).toHaveTextContent('.epub');
  });
});

describe('nothing takes one for an audiobook', () => {
  it('not Continue, nor Recent, even with a stray place, without the reader', () => {
    withoutReader();
    progressByBook.set({
      narrated: rec('narrated', 5, false, '2026-12-05T00:00:00Z'),
      lantern: rec('lantern', 5, false, '2026-12-01T00:00:00Z'),
    });
    expect(continueBook(state())).toBe(LANTERN);
    expect(recentBooks(state(), undefined)).toEqual([LANTERN]);
  });

  it('not the next in a series, and the number of the next audiobook stays', () => {
    intoEmber('narrated', 1.5);
    controllerState.set({ bookId: KINDLING.id, chapterIndex: 0 } as ControllerState);
    render(ChapterDrawer, { open: true, onClose: () => {} });
    const next = document.querySelector<HTMLElement>('.drawer-next')!;
    expect(next).toHaveTextContent(FLAME.title);
    expect(next).toHaveTextContent('Book 2');
    expect(next).not.toHaveTextContent(NAMES.narrated);
  });

  it('a tap opens the reader, or the sheet of one that no reader can open; nothing is played', async () => {
    render(LibraryScreen, { mode: 'library' });
    await fireEvent.click(tile(NAMES.plain));
    expect([get(shownEbook), location.hash]).toEqual([null, '#/read/plain']);
    location.hash = '#/library';
    await fireEvent.click(tile(NAMES.locked));
    expect([get(shownEbook), location.hash]).toEqual(['locked', '#/library']);
    platformHas.update((has) => ({ ...has, reader: false }));
    await fireEvent.click(tile(NAMES.plain));
    expect([get(shownEbook), location.hash]).toEqual(['plain', '#/library']);
    platformHas.update((has) => ({ ...has, reader: true }));
    expect(openBook).not.toHaveBeenCalled();
    await openAndShow(LANTERN);
    expect(openBook).toHaveBeenCalledTimes(1);
  });
});

describe('a tap on one while an audiobook is still opening', () => {
  it.each(['opens', 'fails'])('counts: the book that then %s neither plays nor covers the page', async (how) => {
    let answer!: { opens: () => void; fails: () => void };
    openBook.mockImplementationOnce(
      () => new Promise((resolve, reject) => (answer = { opens: () => resolve({ kind: 'ok' }), fails: () => reject(new Error('no')) })),
    );
    const slow = openAndShow(LANTERN);
    await openAndShow(get(library).books.plain!);
    expect(dropOpening).toHaveBeenCalled();
    answer[how as 'opens' | 'fails']();
    await slow;
    expect([get(shownEbook), location.hash, playOpened.mock.calls]).toEqual([null, '#/read/plain', []]);
  });
});

describe('in a series', () => {
  it('it counts as a book, gives the cover when it is the first, and its row says what it is', async () => {
    intoEmber('narrated', 0);
    const summary = seriesSummary(get(library), 'ember');
    expect(seriesCountText(summary)).toBe('6 books');
    expect(summary.coverBookId).toBe('narrated');
    coverUrls.set({ narrated: 'blob:narrated' });
    render(LibraryScreen, { mode: 'library' });
    const front = screen.getByRole('button', { name: 'Open series The Ember Trilogy' }).querySelector('.stack-front')!;
    expect(front.getAttribute('style')).toContain('blob:narrated');
    expect(front).not.toHaveClass('tall');
    cleanup();
    render(SeriesScreen, { seriesId: 'ember' });
    await fireEvent.click(screen.getByRole('button', { name: 'Tidewater · Ebook with narration · #0' }));
    await vi.waitFor(() => expect(get(askedHow)).toBe('narrated'));
    expect(openBook).not.toHaveBeenCalled();
  });
});

it('its menu has only Edit book, without the reader', async () => {
  withoutReader();
  intoEmber('narrated', 0);
  render(LibraryScreen, { mode: 'library' });
  await fireEvent.click(chip('Ebooks')!);
  await fireEvent.contextMenu(tile(NAMES.narrated));
  const menu = screen.getByRole('navigation', { name: 'Actions for Tidewater' });
  expect(within(menu).getAllByRole('button')).toHaveLength(1);
  expect(menu).toHaveTextContent(/^\s*Edit book\s*$/);
});

describe('where ebooks can be read', () => {
  const read = (id: string, pages: number, finished = false, at?: string) => rec(id, pages * 90_000, finished, at);
  const withLength = (): void => indexEntries.set({ ...get(indexEntries), plain: entry('plain', 'Ida Marlow', { narrated: false, textMs: 100 * 90_000 }) });

  it('Home goes on with the one that was read last', async () => {
    withLength();
    progressByBook.set({ plain: read('plain', 42, false, '2026-12-05T00:00:00Z'), lantern: rec('lantern', 5, false, '2026-12-01T00:00:00Z') });
    expect(continueBook(state())!.id).toBe('plain');
    expect(recentBooks(state(), 'plain')).toEqual([LANTERN]);
    render(LibraryScreen, { mode: 'home' });
    const hero = screen.getByRole('region', { name: 'Continue reading' });
    expect(hero).toHaveTextContent('42% read');
    await fireEvent.click(within(hero).getByRole('button', { name: 'Read' }));
    expect(location.hash).toBe('#/read/plain');
  });

  it.each([
    ['nothing', undefined, 'Ebook'],
    ['a place', read('plain', 42), '42% read'],
    ['the first page', read('plain', 0.1), '1% read'],
    ['the last page, not finished', read('plain', 100), '99% read'],
    ['finished', read('plain', 100, true), 'Finished'],
  ])('%s is said on its tile', (_, record, words) => {
    withLength();
    if (record) progressByBook.set({ plain: record });
    render(LibraryScreen, { mode: 'library' });
    expect(tile(NAMES.plain)).toHaveAccessibleName(`${NAMES.plain}, ${words}`);
    expect(tile(NAMES.plain).querySelector('.ring') !== null).toBe(record !== undefined && !record.finished);
    expect(tile(NAMES.plain).querySelector('.status-finished') !== null).toBe(words === 'Finished');
  });

  it('Started while the length is not known', () => {
    progressByBook.set({ plain: read('plain', 42) });
    expect(bookStatusText(state(), get(library).books.plain!)).toBe('Started');
  });

  it('Not started and Finished take them in, Downloaded does not', () => {
    progressByBook.set({ plain: read('plain', 5, true) });
    downloadedIds.set(new Set(['plain']));
    const ids = (f: LibraryFilter) => filterBooks(state(), f, '').map((b) => b.id);
    expect(ids('finished')).toEqual(['plain']);
    expect(ids('notStarted')).toContain('narrated');
    expect(ids('notStarted')).not.toContain('plain');
    expect(ids('downloaded')).toEqual([]);
  });

  it('its menu marks it finished; one that is locked has no such row', async () => {
    const markFinished = vi.fn(async () => {});
    setAppContext({ services: { canMerge: () => true, markFinished }, scanner: { cached: async () => ({ trees: [], old: [] }) }, getRootIds: () => [] } as unknown as AppContext);
    render(LibraryScreen, { mode: 'library' });
    await fireEvent.contextMenu(tile(NAMES.plain));
    const menu = screen.getByRole('navigation', { name: 'Actions for Paper Compass' });
    expect(within(menu).getAllByRole('button').map((b) => b.textContent?.trim())).toEqual(['Mark finished', 'Edit book']);
    await fireEvent.click(within(menu).getByRole('button', { name: 'Mark finished' }));
    expect(markFinished).toHaveBeenCalledWith('plain', true);
    cleanup();
    render(LibraryScreen, { mode: 'library' });
    await fireEvent.contextMenu(tile(NAMES.locked));
    expect(within(screen.getByRole('navigation', { name: 'Actions for Glass Orchard' })).getAllByRole('button')).toHaveLength(1);
  });
});

describe('the sheet', () => {
  const NEXT_PART = 'Reading comes to the Android app in a later part of Bard.';
  const sheet = () => screen.queryByRole('dialog');
  async function show(id: string): Promise<HTMLElement> {
    render(EbookSheet);
    shownEbook.set(id);
    return screen.findByRole('dialog', { name: get(library).books[id]!.title });
  }

  it('a plain one: cover, title, author, and when it can be read', async () => {
    const el = await show('plain');
    expect(within(el).getByRole('heading', { name: NAMES.plain })).toBeInTheDocument();
    expect(el.querySelector('.cover-art')).toHaveClass('tall');
    expect(el).toHaveTextContent('Ida Marlow');
    expect(el).toHaveTextContent(NEXT_PART);
    expect(el).not.toHaveTextContent('narration');
  });

  it('a narrated one also says how long the narration is', async () => {
    const el = await show('narrated');
    expect(el).toHaveTextContent('8h 10m of narration');
    expect(el).toHaveTextContent(NEXT_PART);
  });

  it('and leaves the length out when it is not known', async () => {
    indexEntries.set({ narrated: entry('narrated', 'Jonas Reed', { narrated: true }) });
    expect(await show('narrated')).not.toHaveTextContent('narration');
  });

  it.each([
    ['locked', "Protected, can't be opened"],
    ['broken', "Damaged, can't be opened"],
  ])('a %s one says why instead', async (id, why) => {
    const el = await show(id);
    expect(el).toHaveTextContent(why);
    expect(el).not.toHaveTextContent(NEXT_PART);
  });

  it.each<[string, () => unknown]>([
    ["Android's Back", () => closeTopLayer()],
    ['the browser Back', () => history.back()],
    ['Escape', () => fireEvent.keyDown(window, { key: 'Escape' })],
    ['a tap outside', () => fireEvent.click(document.querySelector('.sheet-backdrop')!)],
    ['Close', () => fireEvent.click(screen.getByRole('button', { name: 'Close' }))],
  ])('%s closes it, on the same screen and with the history as it was', async (_, close) => {
    history.replaceState({ here: true }, '');
    const heard = vi.fn();
    window.addEventListener('hashchange', heard);
    await show('plain');
    close();
    await vi.waitFor(() => expect(sheet()).toBeNull());
    await vi.waitFor(() => expect(history.state).toEqual({ here: true }));
    expect(get(shownEbook)).toBeNull();
    expect(location.hash).toBe('#/library');
    expect(heard).not.toHaveBeenCalled();
    window.removeEventListener('hashchange', heard);
  });

  it('a step that a reload left behind goes, and one of a sheet that is open stays', async () => {
    history.replaceState({ here: true }, '');
    history.pushState({ ebookSheet: true }, '');
    render(EbookSheet);
    await vi.waitFor(() => expect(history.state).toEqual({ here: true }));
    cleanup();
    await show('plain');
    await new Promise((r) => setTimeout(r, 30));
    expect(history.state).toEqual({ ebookSheet: true });
    expect(sheet()).toBeInTheDocument();
  });

  it('focus goes back to the tile', async () => {
    render(LibraryScreen, { mode: 'library' });
    tile(NAMES.plain).focus();
    const el = await show('plain');
    await vi.waitFor(() => expect(el.contains(document.activeElement)).toBe(true));
    await fireEvent.keyDown(window, { key: 'Escape' });
    expect(tile(NAMES.plain)).toHaveFocus();
  });

  it('going to another screen closes it and stays there', async () => {
    await show('plain');
    location.hash = '#/settings';
    await vi.waitFor(() => expect(sheet()).toBeNull());
    await new Promise((r) => setTimeout(r, 30)); // a step back would come by now
    expect(location.hash).toBe('#/settings');
  });

  it('goes when the book is no longer there', async () => {
    await show('plain');
    library.set(nestedLibrary());
    await vi.waitFor(() => expect(sheet()).toBeNull());
    expect(get(shownEbook)).toBeNull();
  });
});

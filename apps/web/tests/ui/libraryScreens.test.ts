// @vitest-environment jsdom
/**
 * Plan 1.2 Task 10: tiles, empty and error states, Home vs Library, the
 * Series chip and the Series screen (H2, M1, M7, M11, L6, L9; nested folders).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/svelte';
import { tick } from 'svelte';
import '@testing-library/jest-dom/vitest';
import {
  DEFAULT_SETTINGS,
  authState,
  controllerState,
  coverUrls,
  downloadStates,
  downloadedIds,
  indexEntries,
  knownTitles,
  library,
  libraryStatus,
  progressByBook,
  settings,
  folderProblems,
} from '../../src/ui/stores/app';
import LibraryScreen from '../../src/ui/screens/Library.svelte';
import SeriesScreen from '../../src/ui/screens/Series.svelte';
import { nestedIndex, nestedLibrary, rec } from './nestedFixture';
import { get } from 'svelte/store';
import { libraryChoice, librarySort } from '../../src/ui/stores/libraryChoice';
import { EVERYTHING, LIBRARY_ORDER } from '../../src/ui/libraryChoice';
beforeEach(() => libraryChoice.set(EVERYTHING));

const h = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock('../../src/ui/stores/app', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/ui/stores/app')>();
  return { ...actual, getAppContext: () => h.ctx };
});

function makeCtx() {
  return {
    refreshLibrary: vi.fn(async () => {}),
    services: { forget: vi.fn(), canMerge: () => false },
  };
}

beforeEach(() => {
  window.location.hash = '';
  library.set(nestedLibrary());
  indexEntries.set(nestedIndex());
  progressByBook.set({});
  downloadedIds.set(new Set());
  downloadStates.set({});
  knownTitles.set({});
  coverUrls.set({});
  controllerState.set(null);
  settings.set({ ...DEFAULT_SETTINGS });
  authState.set('signed-in');
  libraryStatus.set('ok');
  folderProblems.set({});
  h.ctx = makeCtx();
});

afterEach(() => {
  cleanup();
  h.ctx = null;
});

async function search(text: string): Promise<void> {
  await fireEvent.input(screen.getByRole('searchbox', { name: 'Search books' }), { target: { value: text } });
}

describe('tiles', () => {
  it('tile shows ✓ for finished over ⬇ downloaded', async () => {
    progressByBook.set({ lantern: rec('lantern', 3_600_000, true) });
    downloadedIds.set(new Set(['lantern', 'kindling']));
    render(LibraryScreen, { mode: 'library' });
    await search('the lantern');
    const lantern = screen.getByRole('button', { name: /^The Lantern Road,/ });
    expect(lantern.querySelector('.status [data-icon]')).toHaveAttribute('data-icon', 'check');
    await search('kindling');
    expect(screen.getByRole('button', { name: /^Book 1 - Kindling,/ }).querySelector('.status [data-icon]')).toHaveAttribute('data-icon', 'download');
    await search('flame');
    expect(screen.getByRole('button', { name: /^Book 2 - Flame,/ }).querySelector('.status')).toBeNull();
  });

  it('a downloading tile shows its percentage and an error shows !', async () => {
    downloadStates.set({
      kindling: { state: 'downloading', bytesDone: 250, bytesTotal: 1_000 },
      flame: { state: 'error', message: 'no space' },
    });
    render(LibraryScreen, { mode: 'library' });
    await search('book');
    expect(screen.getByRole('button', { name: /^Book 1 - Kindling,/ }).querySelector('.status')).toHaveTextContent('25%');
    expect(screen.getByRole('button', { name: /^Book 2 - Flame,/ }).querySelector('.status')).toHaveTextContent('!');
  });

  it('tile accessible name carries status', async () => {
    progressByBook.set({ frost: rec('frost', 60_000) });
    downloadedIds.set(new Set(['frost']));
    render(LibraryScreen, { mode: 'library' });
    await search('winter');
    expect(screen.getByRole('button', { name: 'Book 1 - Frost, 6h 9m left, downloaded' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Book 2 - Thaw, Not started, streaming' })).toBeInTheDocument();
  });

  it('every book tile has a title and a status caption', async () => {
    progressByBook.set({ frost: rec('frost', 60_000) });
    render(LibraryScreen, { mode: 'library' });
    await search('winter');
    const tile = screen.getByRole('button', { name: /^Book 1 - Frost,/ });
    expect(tile.querySelector('.tile-title')).toHaveTextContent('Book 1 - Frost');
    expect(tile.querySelector('.tile-sub')).toHaveTextContent('6h 9m left');
  });

  it("a series of series shows the nested books' count and the first book's cover", () => {
    coverUrls.set({ frost: 'blob:frost', thaw: 'blob:thaw' });
    render(LibraryScreen, { mode: 'library' });
    const tile = screen.getByRole('button', { name: /Open series Tales of the North/ });
    expect(within(tile).getByText('2 books · 1 series')).toBeInTheDocument();
    expect((tile.querySelector('.stack-front') as HTMLElement).style.backgroundImage).toContain('blob:frost');
  });
});

describe('library states', () => {
  it('empty library shows Welcome with both actions', async () => {
    library.set({ rootId: 'root-1', rootName: 'Audiobooks', books: {}, series: {}, top: [] });
    render(LibraryScreen, { mode: 'library' });
    const card = screen.getByRole('region', { name: 'Welcome' });
    // Plan 1.2 Task 15: the Bard wording.
    expect(card).toHaveTextContent('No tales found in Audiobooks yet.');
    expect(card).toHaveTextContent('.m4b, .m4a, .mp3 and .epub');
    expect(within(card).getByRole('link', { name: 'Library folders' })).toHaveAttribute('href', '#/settings/folders');
    await fireEvent.click(within(card).getByRole('button', { name: 'Scan again' }));
    expect((h.ctx as ReturnType<typeof makeCtx>).refreshLibrary).toHaveBeenCalled();
    expect(screen.queryByText(/No books match/)).toBeNull();
  });

  it('a search with no results says No books match, not Welcome', async () => {
    render(LibraryScreen, { mode: 'library' });
    await search('zzzz');
    expect(screen.getByText(/No books match/)).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Welcome' })).toBeNull();
  });

  it('error status shows Retry banner', async () => {
    libraryStatus.set('error');
    render(LibraryScreen, { mode: 'library' });
    const banner = screen.getByRole('alert');
    expect(banner).toHaveTextContent("Couldn't reach Google Drive.");
    await fireEvent.click(within(banner).getByRole('button', { name: 'Retry' }));
    expect((h.ctx as ReturnType<typeof makeCtx>).refreshLibrary).toHaveBeenCalled();
  });

  it('with no library folder, the screen links into Setup', () => {
    library.set({ rootId: '', books: {}, series: {}, top: [] });
    render(LibraryScreen, { mode: 'library' });
    expect(screen.getByRole('link', { name: /Choose a library folder/ })).toHaveAttribute('href', '#/setup/folder');
  });

  it('a chosen folder that could not be read yet is no missing folder', () => {
    library.set({ rootId: '', books: {}, series: {}, top: [] });
    settings.set({ ...DEFAULT_SETTINGS, libraryRootId: 'a', libraryRootIds: ['a'] });
    render(LibraryScreen, { mode: 'library' });
    expect(screen.queryByText(/Your library is empty/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Scan again' })).toBeInTheDocument();
  });

  describe('a folder that cannot be read', () => {
    const roots = ['a', 'b'].map((id) => ({ id, name: id, location: null, bookIds: [] }));
    const link = () => screen.queryByRole('link', { name: 'See library folders' });

    it('one line links to the folders, and the books show', () => {
      library.set({ ...nestedLibrary(), roots });
      folderProblems.set({ b: 'gone' });
      render(LibraryScreen, { mode: 'library' });
      expect(link()).toHaveAttribute('href', '#/settings/folders');
      expect(link()!.closest('p')).toHaveTextContent("Bard can't read one of your library folders.");
      expect(screen.getByRole('button', { name: /^The Lantern Road,/ })).toBeInTheDocument();
      cleanup();
      folderProblems.set({ a: 'later', b: 'gone' });
      render(LibraryScreen, { mode: 'library' });
      expect(link()!.closest('p')).toHaveTextContent("Bard can't read 2 of your library folders.");
    });

    it('with no books at all there is nothing to search, but a way to scan again', async () => {
      library.set({ rootId: '', books: {}, series: {}, top: [] });
      settings.set({ ...DEFAULT_SETTINGS, libraryRootId: 'a', libraryRootIds: ['a'] });
      folderProblems.set({ a: 'later' });
      render(LibraryScreen, { mode: 'library' });
      expect(link()!.closest('p')).toHaveTextContent("Bard can't read your library folder.");
      expect(screen.queryByText(/No books match|No tales found/)).toBeNull();
      expect(screen.queryByRole('searchbox')).toBeNull();
      await fireEvent.click(screen.getByRole('button', { name: 'Scan again' }));
      expect((h.ctx as ReturnType<typeof makeCtx>).refreshLibrary).toHaveBeenCalled();
    });

    it('offline keeps its own message, and is not said twice', () => {
      library.set({ rootId: '', books: {}, series: {}, top: [] });
      settings.set({ ...DEFAULT_SETTINGS, libraryRootId: 'a', libraryRootIds: ['a'] });
      libraryStatus.set('offline');
      folderProblems.set({ a: 'later' });
      render(LibraryScreen, { mode: 'library' });
      expect(screen.getByText(/You're offline/)).toBeInTheDocument();
      expect(screen.getByText(/No cached books yet/)).toBeInTheDocument();
      expect(link()).toBeNull();
    });

    it('when Drive did not answer, a library without books is not told to try another filter', () => {
      library.set({ rootId: '', books: {}, series: {}, top: [] });
      settings.set({ ...DEFAULT_SETTINGS, libraryRootId: 'a', libraryRootIds: ['a'] });
      libraryStatus.set('error');
      render(LibraryScreen, { mode: 'library' });
      expect(screen.getByRole('alert')).toHaveTextContent("Couldn't reach Google Drive.");
      expect(screen.queryByText(/No books match/)).toBeNull();
    });
  });

  it('the search field has a label', () => {
    render(LibraryScreen, { mode: 'library' });
    expect(screen.getByRole('searchbox', { name: 'Search books' })).toBeInTheDocument();
  });

  it('Series chip filters to series', async () => {
    render(LibraryScreen, { mode: 'library' });
    await fireEvent.click(screen.getByRole('button', { name: 'Series' }));
    expect(screen.getByRole('button', { name: /Open series The Ember Trilogy/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Open series Tales of the North/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^The Lantern Road,/ })).toBeNull();
  });
});

describe('Home and Library', () => {
  it('Home shows the hero and shelves; Library shows the grid without the hero', () => {
    progressByBook.set({
      frost: rec('frost', 60_000, false, '2026-12-03T00:00:00Z'),
      lantern: rec('lantern', 60_000, false, '2026-12-02T00:00:00Z'),
    });
    const home = render(LibraryScreen, { mode: 'home' });
    // Plan 1.2 Task 15: the hero is the "Continue listening" region; its eyebrow reads "Continue the tale".
    expect(screen.getByRole('region', { name: 'Continue listening' })).toBeInTheDocument();
    const reading = screen.getByRole('region', { name: 'Also in progress' });
    expect(within(reading).getByRole('button', { name: /^The Lantern Road,/ })).toHaveTextContent('59m left');
    const added = screen.getByRole('region', { name: 'Recently added' });
    expect(within(added).getByRole('button', { name: /^Book 1 - Kindling, R. Ember, Not started/ })).toHaveTextContent('R. Ember');
    expect(screen.queryByRole('button', { name: /^Book 1 - Frost,/ })).toBeNull(); // it is the hero
    expect(screen.queryByRole('button', { name: /Open series The Ember Trilogy/ })).toBeNull();
    home.unmount();
    render(LibraryScreen, { mode: 'library' });
    expect(screen.queryByRole('region', { name: 'Continue listening' })).toBeNull();
    expect(screen.getByRole('button', { name: /Open series The Ember Trilogy/ })).toBeInTheDocument();
  });

  it('Home with nothing played yet shows the library', () => {
    render(LibraryScreen, { mode: 'home' });
    expect(screen.getByRole('button', { name: /Open series The Ember Trilogy/ })).toBeInTheDocument();
  });
});

it('the address can ask for the books that were not begun, and another filter can still be chosen', async () => {
  progressByBook.set({ lantern: rec('lantern', 60_000) });
  const { rerender } = render(LibraryScreen, { mode: 'library', asked: 'notStarted' });
  expect(screen.getByRole('button', { name: 'Not started' })).toHaveAttribute('aria-pressed', 'true');
  expect(screen.queryByRole('button', { name: /^The Lantern Road,/ })).toBeNull();
  await rerender({ mode: 'library', asked: undefined }); // the menu's Library
  expect(screen.getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'true');
  await fireEvent.click(screen.getByRole('button', { name: 'Finished' }));
  await search('frost');
  await rerender({ mode: 'home', asked: undefined });
  await rerender({ mode: 'library', asked: 'notStarted' });
  expect(screen.getByRole('button', { name: 'Not started' })).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByRole('searchbox')).toHaveValue('');
  await fireEvent.click(screen.getByRole('button', { name: 'Finished' }));
  expect(screen.getByRole('button', { name: 'Finished' })).toHaveAttribute('aria-pressed', 'true');
});

describe('Series screen', () => {
  it('series rows ordered by index then name', () => {
    progressByBook.set({ flame: rec('flame', 0, true) });
    render(SeriesScreen, { seriesId: 'ember' });
    const rows = screen.getAllByRole('listitem').map((li) => li.textContent?.replace(/\s+/g, ' ').trim());
    expect(rows).toEqual([
      expect.stringContaining('1 Book 1 - KindlingNot started · 1h 0m'),
      expect.stringContaining('Book 2 - FlameFinished'),
      expect.stringContaining('AshNot started'),
      expect.stringContaining('Ash 9Not started'),
      expect.stringContaining('Ash 10Not started'),
    ]);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('The Ember Trilogy');
    expect(screen.getByText('R. Ember')).toBeInTheDocument();
    // Not how long: of some of them it isn't known.
    expect(screen.getByText('1 of 5 finished')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Go on with book 1' })).toBeInTheDocument();
  });

  it('the series screen lists child series and opens them', async () => {
    render(SeriesScreen, { seriesId: 'north' });
    const child = screen.getByRole('link', { name: /Winter Cycle/ });
    expect(child.querySelector('[data-icon="chevron-right"]')).toBeInTheDocument();
    expect(child).toHaveAttribute('href', '#/series/winter');
    cleanup();
    render(SeriesScreen, { seriesId: 'winter' });
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Winter Cycle');
    expect(screen.getByText('2 books, 7h 10m')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start book 1' })).toBeInTheDocument();
    expect(screen.getAllByRole('listitem')[0]).toHaveTextContent('Book 1 - Frost');
  });

  it('a finished series has nothing to go on with, and one under way says what is left', () => {
    progressByBook.set({ frost: rec('frost', 0, true), thaw: rec('thaw', 1_800_000) });
    render(SeriesScreen, { seriesId: 'winter' });
    expect(screen.getByText('1 of 2 finished, 30m left')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Go on with book 2' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Book 2, Book 2 - Thaw, 30m left' })).toBeInTheDocument();
    cleanup();
    progressByBook.set({ frost: rec('frost', 0, true), thaw: rec('thaw', 0, true) });
    render(SeriesScreen, { seriesId: 'winter' });
    expect(screen.getByText('Finished, 2 books')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^(Go on|Start)/ })).toBeNull();
  });

  it('back goes up one level when there is no in-app history', async () => {
    render(SeriesScreen, { seriesId: 'winter' });
    await fireEvent.click(screen.getByRole('button', { name: /Back/ }));
    expect(window.location.hash).toBe('#/series/north');
  });

  it('series index tiles get covers', () => {
    coverUrls.set({ frost: 'blob:frost', kindling: 'blob:kindling' });
    render(SeriesScreen, {});
    const tile = screen.getByRole('button', { name: /Open series The Ember Trilogy/ });
    expect((tile.querySelector('.stack-front') as HTMLElement).style.backgroundImage).toContain('blob:kindling');
  });
});

function fire(el: Element, type: string, y: number): void {
  el.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      pointerId: 1,
      pointerType: 'touch',
      button: 0,
      buttons: type === 'pointerup' ? 0 : 1,
      clientX: 100,
      clientY: y,
    }),
  );
}

/** A finger on `el` from y to y, as a browser tells it: pointer and touch events both. */
async function swipe(el: Element, ys: number[], lift = true): Promise<void> {
  const send = (name: string, type: string, y: number): void => {
    fire(el, type, y);
    const touch = new Event(name, { bubbles: true, cancelable: true });
    const points = [{ clientX: 100, clientY: y }];
    Object.defineProperty(touch, 'touches', { value: name === 'touchend' ? [] : points });
    el.dispatchEvent(touch);
  };
  send('touchstart', 'pointerdown', ys[0]!);
  for (const y of ys.slice(1)) send('touchmove', 'pointermove', y);
  if (lift) send('touchend', 'pointerup', ys.at(-1)!);
  await tick();
}

describe('pull to refresh', () => {
  const scrolledTo = (y: number): void => void Object.defineProperty(window, 'scrollY', { configurable: true, value: y });
  const refreshes = () => (h.ctx as ReturnType<typeof makeCtx>).refreshLibrary;

  afterEach(() => {
    scrolledTo(0);
    vi.unstubAllGlobals();
  });

  const indicator = () => document.querySelector<HTMLElement>('.pull-indicator');
  /** Where the pull listens: all that the screen holds. */
  const area = (): Element => screen.getByRole('main').firstElementChild!;
  const reduceMotion = (): void => void vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduced-motion') }));

  /** A finger that goes to the ys and stays down. */
  const hold = (el: Element, ...ys: number[]): Promise<void> => swipe(el, ys, false);

  it('at the top, 100 px refreshes once; the indicator comes half as far', async () => {
    reduceMotion();
    render(LibraryScreen, { mode: 'library' });
    const main = area();
    await hold(main, 200, 260);
    expect(indicator()!.style.transform).toBe('translateY(30px)');
    expect(indicator()).not.toHaveClass('ready');
    expect(indicator()).toHaveAttribute('aria-hidden', 'true');
    fire(main, 'pointermove', 280);
    await tick();
    expect(indicator()).toHaveClass('ready');
    expect(indicator()!.querySelector('[data-icon]')).toHaveAttribute('data-icon', 'refresh');
    expect(refreshes()).not.toHaveBeenCalled();
    fire(main, 'pointerup', 300);
    await tick();
    expect(refreshes()).toHaveBeenCalledTimes(1);
    expect(indicator()).toBeNull();
  });

  it('just under 80 px, or 100 px and back to 20 px, does not refresh and leaves nothing', async () => {
    reduceMotion();
    render(LibraryScreen, { mode: 'library' });
    for (const ys of [[200, 260], [200, 279], [200, 300, 220]]) {
      await swipe(area(), ys);
      expect(indicator()).toBeNull();
    }
    expect(refreshes()).not.toHaveBeenCalled();
  });

  it('goes back in settleMs, and at once with reduced motion', async () => {
    vi.useFakeTimers();
    try {
      render(LibraryScreen, { mode: 'library' });
      const main = area();
      await swipe(main, [200, 240]); // half of the 80: 150 + 300 × 0.5
      expect(indicator()).toHaveClass('back');
      expect(indicator()!.style.transitionDuration).toBe('300ms');
      expect(indicator()!.style.transform).toBe('translateY(0px)');
      await vi.advanceTimersByTimeAsync(300);
      expect(indicator()).toBeNull();
      reduceMotion();
      await swipe(main, [200, 240]);
      expect(indicator()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does nothing while refreshing', async () => {
    libraryStatus.set('refreshing');
    render(LibraryScreen, { mode: 'library' });
    await hold(area(), 200, 300);
    expect(indicator()).toBeNull();
    fire(area(), 'pointerup', 300);
    expect(refreshes()).not.toHaveBeenCalled();
  });

  it('a pull on a tile while refreshing does not click it', async () => {
    libraryStatus.set('refreshing');
    render(LibraryScreen, { mode: 'library' });
    const tile = document.querySelector('.tile')!;
    const clicked = vi.fn();
    tile.addEventListener('click', clicked);
    await swipe(tile, [200, 300]);
    await fireEvent.click(tile);
    expect(clicked).not.toHaveBeenCalled();
    expect(refreshes()).not.toHaveBeenCalled();
  });

  it('back where the finger started, or above, nothing is left to see', async () => {
    render(LibraryScreen, { mode: 'library' });
    const main = area();
    await hold(main, 200, 260);
    expect(indicator()).not.toBeNull();
    for (const y of [210, 200, 150]) {
      fire(main, 'pointermove', y);
      await tick();
      expect(indicator()).toBeNull();
    }
    fire(main, 'pointerup', 150);
  });

  it('a failed refresh leaves the next pull working', async () => {
    refreshes().mockRejectedValueOnce(new Error('offline'));
    render(LibraryScreen, { mode: 'library' });
    await swipe(area(), [200, 300]);
    await vi.waitFor(() => expect(screen.queryByText('Refreshing…')).toBeNull());
    await swipe(area(), [200, 300]);
    expect(refreshes()).toHaveBeenCalledTimes(2);
  });

  it('a long press selects the book, and a pull from there on does not refresh', async () => {
    vi.useFakeTimers();
    try {
      render(LibraryScreen, { mode: 'library' });
      await search('winter');
      const tile = screen.getByRole('button', { name: /^Book 1 - Frost,/ });
      fire(tile, 'pointerdown', 200);
      await fireEvent.touchStart(tile);
      await vi.advanceTimersByTimeAsync(600);
      expect(tile).toHaveAttribute('aria-pressed', 'true');
      expect(screen.queryByRole('dialog')).toBeNull();
      fire(tile, 'pointermove', 300);
      fire(tile, 'pointerup', 300);
      await tick();
      expect(indicator()).toBeNull();
      expect(refreshes()).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('a slow swipe from an unavailable book does not ask to forget it', async () => {
    vi.useFakeTimers();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    try {
      progressByBook.set({ gone: rec('gone', 60_000) });
      render(LibraryScreen, { mode: 'library' });
      const row = screen.getByRole('listitem');
      await fireEvent.touchStart(row);
      await fireEvent.touchMove(row);
      await vi.advanceTimersByTimeAsync(700);
      expect(confirm).not.toHaveBeenCalled();
    } finally {
      confirm.mockRestore();
      vi.useRealTimers();
    }
  });

  it('a swipe on a scrolled page does not refresh', async () => {
    render(LibraryScreen, { mode: 'library' });
    scrolledTo(300);
    await swipe(area(), [200, 300, 400]);
    expect(refreshes()).not.toHaveBeenCalled();
  });
});

describe('the sheet to sort and filter', () => {
  const openSheet = () => fireEvent.click(screen.getByRole('button', { name: 'Sort and filter' }));
  const sheet = () => screen.queryByRole('dialog', { name: 'Sort and filter' });
  afterEach(() => librarySort.set(LIBRARY_ORDER));

  it('offers the genres a book was given in Edit book, also without Hardcover', async () => {
    indexEntries.update((all) => ({ ...all, frost: { ...all.frost!, meta: { ...all.frost!.meta, genres: ['Winter tales'] } } }));
    render(LibraryScreen, { mode: 'library' });
    await openSheet();
    await fireEvent.click(within(sheet()!).getByRole('button', { name: /^Winter tales/ }));
    expect(screen.getByRole('button', { name: /^Book 1 - Frost,/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^The Lantern Road,/ })).toBeNull();
  });

  it('is closed when Home was shown in between', async () => {
    progressByBook.set({ lantern: rec('lantern', 60_000) });
    const { rerender } = render(LibraryScreen, { mode: 'library' });
    await openSheet();
    expect(sheet()).toBeInTheDocument();
    await rerender({ mode: 'home' });
    await rerender({ mode: 'library' });
    expect(sheet()).toBeNull();
  });

  it("a link's page keeps the Library's own filters and order, and Reset there brings its own books back", async () => {
    progressByBook.set({ lantern: rec('lantern', 60_000, true) });
    libraryChoice.set({ ...EVERYTHING, authors: ['R. Ember'] });
    librarySort.set({ by: 'author', turned: false });
    render(LibraryScreen, { mode: 'finished' });
    expect(screen.getByRole('button', { name: /^The Lantern Road,/ })).toBeInTheDocument();
    await openSheet();
    await fireEvent.click(within(sheet()!).getByRole('button', { name: 'In progress' }));
    expect(screen.queryByRole('button', { name: /^The Lantern Road,/ })).toBeNull();
    await fireEvent.click(within(sheet()!).getByRole('button', { name: 'Reset' }));
    expect(screen.getByRole('button', { name: /^The Lantern Road,/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Book 1 - Frost,/ })).toBeNull();
    expect(get(libraryChoice).authors).toEqual(['R. Ember']);
    expect(get(librarySort).by).toBe('author');
  });
});

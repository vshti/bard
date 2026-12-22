// @vitest-environment jsdom
/**
 * Plan 1.2 Task 10: tiles, empty and error states, Home vs Library, the
 * Series chip and the Series screen (H2, M1, M7, M11, L6, L9; nested folders).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/svelte';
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
} from '../../src/ui/stores/app';
import LibraryScreen from '../../src/ui/screens/Library.svelte';
import SeriesScreen from '../../src/ui/screens/Series.svelte';
import { nestedIndex, nestedLibrary, rec } from './nestedFixture';

const h = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock('../../src/ui/stores/app', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/ui/stores/app')>();
  return { ...actual, getAppContext: () => h.ctx };
});

function makeCtx() {
  return { refreshLibrary: vi.fn(async () => {}), services: { forget: vi.fn() } };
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
    expect(screen.getByRole('button', { name: /^Book 2 - Flame,/ }).querySelector('.status [data-icon]')).toHaveAttribute('data-icon', 'cloud');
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
    expect(card).toHaveTextContent('.m4b, .m4a and .mp3');
    expect(within(card).getByRole('link', { name: 'Choose a different folder' })).toHaveAttribute('href', '#/setup/folder');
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
  it('Home shows the hero and recent books; Library shows the grid without the hero', () => {
    progressByBook.set({
      frost: rec('frost', 60_000, false, '2026-12-03T00:00:00Z'),
      lantern: rec('lantern', 60_000, false, '2026-12-02T00:00:00Z'),
    });
    const home = render(LibraryScreen, { mode: 'home' });
    // Plan 1.2 Task 15: the hero is the "Continue listening" region; its eyebrow reads "Continue the tale".
    expect(screen.getByRole('region', { name: 'Continue listening' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Recent' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^The Lantern Road,/ })).toBeInTheDocument();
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

describe('Series screen', () => {
  it('series rows ordered by index then name', () => {
    progressByBook.set({ flame: rec('flame', 0, true) });
    render(SeriesScreen, { seriesId: 'ember' });
    const rows = screen.getAllByRole('listitem').map((li) => li.textContent?.replace(/\s+/g, ' ').trim());
    expect(rows).toEqual([
      expect.stringContaining('Book 1 - Kindling · Not started · #1'),
      expect.stringContaining('Book 2 - Flame · Finished · #2'),
      expect.stringContaining('Ash · Not started'),
      expect.stringContaining('Ash 9 · Not started'),
      expect.stringContaining('Ash 10 · Not started'),
    ]);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('The Ember Trilogy · R. Ember · 5 books');
  });

  it('the series screen lists child series and opens them', async () => {
    render(SeriesScreen, { seriesId: 'north' });
    const child = screen.getByRole('link', { name: /Winter Cycle/ });
    expect(child.querySelector('[data-icon="chevron-right"]')).toBeInTheDocument();
    expect(child).toHaveAttribute('href', '#/series/winter');
    cleanup();
    render(SeriesScreen, { seriesId: 'winter' });
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Winter Cycle · Ingrid Vale · 2 books');
    expect(screen.getAllByRole('listitem')[0]).toHaveTextContent('Book 1 - Frost');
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

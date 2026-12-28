// @vitest-environment jsdom
/**
 * Task 16: BookMenu (plan Task 16, Step 1: "BookMenu split writes id into
 * overrides.split + library re-renders with N books").
 *
 * The split path is exercised end-to-end through the Library screen: a
 * fixture Drive tree is cached by the scanner, the library is
 * built from it, and right-clicking (contextmenu) the folder book's tile
 * opens the menu whose Split action writes overrides.json and rebuilds.
 */
import { withServices } from '../fakes/services';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { get } from 'svelte/store';

import type { AppContext, Book, Series } from '../../src/ui/stores/app';
import {
  DEFAULT_SETTINGS,
  coverUrls,
  downloadStates,
  downloadedIds,
  platformHas,
  WEB_FEATURES,
  indexEntries,
  library,
  progressByBook,
  settings,
} from '../../src/ui/stores/app';
import type { DownloadStatus } from '../../src/platform/types';
import type { DriveNode } from '../../src/core/types';
import type { AppDataStore } from '../../src/core/sync/syncEngine';
import { buildLibrary } from '../../src/core/library/classify';
import { loadOverrides } from '../../src/core/sync/settingsStore';
import LibraryScreen from '../../src/ui/screens/Library.svelte';
import BookMenu from '../../src/ui/components/BookMenu.svelte';

// ---------------------------------------------------------------- fake context

const h = vi.hoisted(() => ({ ctx: null as unknown, wrap: (c: unknown) => c }));
h.wrap = withServices;

vi.mock('../../src/ui/stores/app', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/ui/stores/app')>();
  return { ...actual, getAppContext: () => h.wrap(h.ctx) };
});

// ---------------------------------------------------------------- helpers

/** Minimal in-memory KeyValueStore (same shape as the app's IdbStore). */
function memStore() {
  const map = new Map<string, unknown>();
  return {
    async get<T>(key: string): Promise<T | undefined> {
      return map.get(key) as T | undefined;
    },
    async set<T>(key: string, v: T): Promise<void> {
      map.set(key, v);
    },
    async del(key: string): Promise<void> {
      map.delete(key);
    },
    async keys(prefix: string): Promise<string[]> {
      return [...map.keys()].filter((k) => k.startsWith(prefix));
    },
  };
}

function fakeRemote(files: Record<string, { text: string; version: string }>): AppDataStore {
  return {
    async get(name: string) {
      return files[name] ?? null;
    },
    async put(name: string, text: string) {
      files[name] = { text, version: `v${Object.keys(files).length}` };
      return { version: files[name]!.version };
    },
    async del(name: string) {
      delete files[name];
    },
    async list(prefix: string) {
      return Object.entries(files)
        .filter(([name]) => name.startsWith(prefix))
        .map(([name, f]) => ({ name, version: f.version }));
    },
  } as unknown as AppDataStore;
}

function node(p: Partial<DriveNode> & { id: string; name: string; isFolder: boolean }): DriveNode {
  return {
    mimeType: p.isFolder ? 'application/vnd.google-apps.folder' : 'audio/mp4',
    modifiedTime: '2026-01-01T00:00:00Z',
    parentId: null,
    ...p,
  };
}

/** root → Dune/ → three mp3s: without overrides this is one folder book. */
const TREE: DriveNode = node({
  id: 'root-1',
  name: 'Audiobooks',
  isFolder: true,
  children: [
    node({
      id: 'folder-1',
      name: 'Dune',
      isFolder: true,
      parentId: 'root-1',
      children: [
        node({ id: 'f1', name: 'Dune 01.mp3', isFolder: false, parentId: 'folder-1', size: '1000' }),
        node({ id: 'f2', name: 'Dune 02.mp3', isFolder: false, parentId: 'folder-1', size: '1000' }),
        node({ id: 'f3', name: 'Dune 03.mp3', isFolder: false, parentId: 'folder-1', size: '1000' }),
      ],
    }),
  ],
});

const FILE_BOOK: Book = {
  id: 'tress',
  kind: 'file',
  title: 'Tress of the Emerald Sea',
  parts: [{ fileId: 'f-tress', name: 'Tress.m4b', ext: 'm4b', size: 800_000_000 }],
  seriesId: null,
  seriesIndex: null,
  sidecars: {},
};

const META_BOOK: Book = {
  ...FILE_BOOK,
  id: 'meta-book',
  title: 'Meta Book',
  sidecars: { metadataJson: 'sidecar-json-id' },
};

const FOLDER_BOOK: Book = {
  id: 'folder-1',
  kind: 'folder',
  title: 'Dune',
  parts: [
    { fileId: 'f1', name: 'Dune 01.mp3', ext: 'mp3', size: 1000 },
    { fileId: 'f2', name: 'Dune 02.mp3', ext: 'mp3', size: 1000 },
    { fileId: 'f3', name: 'Dune 03.mp3', ext: 'mp3', size: 1000 },
  ],
  seriesId: null,
  seriesIndex: null,
  sidecars: {},
};

const SERIES: Series = {
  id: 'stormlight',
  title: 'Stormlight Archive',
  parentSeriesId: null,
  bookIds: ['wok'],
  childSeriesIds: [],
};

// ---------------------------------------------------------------- setup

beforeEach(() => {
  window.location.hash = '';
  h.ctx = null;
  library.set({ rootId: '', books: {}, series: {}, top: [] });
  indexEntries.set({});
  progressByBook.set({});
  downloadedIds.set(new Set());
  coverUrls.set({});
  settings.set({ ...DEFAULT_SETTINGS });
});

afterEach(() => {
  cleanup();
  h.ctx = null;
});

// ---------------------------------------------------------------- split flow

describe('BookMenu split', () => {
  it('writes the folder id into overrides.split and re-renders the library as separate books', async () => {
    const local = memStore();
    const files: Record<string, { text: string; version: string }> = {};
    const remote = fakeRemote(files);

    const lib = buildLibrary(TREE, { schemaVersion: 1, split: [], merge: [] });
    expect(Object.keys(lib.books)).toEqual(['folder-1']); // sanity: one folder book
    library.set(lib);

    h.ctx = {
      local,
      remote,
      getRootIds: () => [TREE.id],
      scanner: { cached: async () => ({ trees: [{ ...TREE, id: 'gone', name: 'Gone' }, { ...TREE, id: 'other', children: [] }, TREE], old: ['gone'] }) },
      loadCachedLibrary: async () => {
        library.set(buildLibrary(TREE, await loadOverrides(remote)));
        return true;
      },
      downloads: { download: vi.fn(async () => {}), remove: vi.fn(async () => {}) },
      controller: {},
      sync: {},
    } as unknown as AppContext;

    render(LibraryScreen);
    const tile = screen.getByRole('button', { name: /^Dune,/ });
    await fireEvent.contextMenu(tile);

    // The menu is open: the folder book offers Split, and details are shown.
    const splitBtn = await screen.findByRole('button', { name: 'Split into separate books' });
    expect(splitBtn).toBeEnabled();
    expect(screen.getByText('3 files')).toBeInTheDocument();
    expect(screen.getByText('3 KB')).toBeInTheDocument();
    expect(screen.getByText('filename')).toBeInTheDocument();
    expect(await screen.findByText('Audiobooks / Dune')).toBeInTheDocument();

    await fireEvent.click(splitBtn);

    await vi.waitFor(() => {
      expect(Object.keys(get(library).books)).toHaveLength(3);
    });
    expect(JSON.parse(files['overrides.json']!.text)).toMatchObject({
      schemaVersion: 1,
      split: ['folder-1'],
    });
    // The library re-renders: the folder became a series of three books.
    expect(await screen.findByText('3 books')).toBeInTheDocument();
    expect(get(library).series['folder-1']?.bookIds).toHaveLength(3);
  });
});

describe('BookMenu split offline (plan 1.1 Task 9)', () => {
  it('a failed overrides read shows an error and changes nothing', async () => {
    const local = memStore();
    const lib = buildLibrary(TREE, { schemaVersion: 1, split: [], merge: [] });
    library.set(lib);
    const put = vi.fn();
    const loadCachedLibrary = vi.fn();
    h.ctx = {
      local,
      remote: {
        get: async () => {
          throw new TypeError('Failed to fetch');
        },
        put,
        del: async () => {},
        list: async () => [],
      },
      loadCachedLibrary,
      downloads: { download: vi.fn(async () => {}), remove: vi.fn(async () => {}) },
      controller: {},
      sync: {},
    } as unknown as AppContext;

    render(LibraryScreen);
    await fireEvent.contextMenu(screen.getByRole('button', { name: /^Dune,/ }));
    await fireEvent.click(await screen.findByRole('button', { name: 'Split into separate books' }));

    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't reach Google Drive");
    expect(put).not.toHaveBeenCalled();
    expect(loadCachedLibrary).not.toHaveBeenCalled();
    expect(Object.keys(get(library).books)).toEqual(['folder-1']);
  });
});

describe('BookMenu merge (plan 1.6 Task 3)', () => {
  const inSeries = (seriesId: string | null): Book => ({ ...FILE_BOOK, seriesId });
  const lib = (series: Series[], book: Book) => ({
    rootId: 'root-1',
    books: { [book.id]: book },
    series: Object.fromEntries(series.map((s) => [s.id, s])),
    top: [],
  });
  const MADE: Series = { ...SERIES, id: 'made-in-bard', title: 'Made' };
  const scanned = lib([SERIES, { ...SERIES, id: 'other', title: 'Other' }], inSeries('stormlight'));
  const merge = () => screen.getByRole('button', { name: 'Merge into one book' });
  function menu(props: { book?: Book; series?: Series }): void {
    h.ctx = { local: memStore(), books: { rawLibrary: () => scanned } } as unknown as AppContext;
    library.set(lib([SERIES, MADE], inSeries('made-in-bard')));
    render(BookMenu, { props });
  }

  it.each([
    ['a scanned series', { series: SERIES }, true],
    ['a series made in Bard', { series: MADE }, false],
    ['a book in its own series', { book: inSeries('stormlight'), series: SERIES }, true],
    ['a book moved to a made series', { book: inSeries('made-in-bard'), series: MADE }, false],
    ['a book moved to a scanned series', { book: inSeries('other'), series: { ...SERIES, id: 'other' } }, false],
    ['a book without a series', { book: inSeries(null) }, false],
  ])('%s', (_, props, offered) => {
    menu(props);
    if (offered) expect(merge()).toBeEnabled();
    else expect(merge()).toBeDisabled();
  });
});

// ---------------------------------------------------------------- menu states

describe('BookMenu applicability and details', () => {
  it('disables Split and Merge for a single-file book and shows its details', () => {
    render(BookMenu, { props: { book: FILE_BOOK } });
    expect(screen.getByRole('button', { name: 'Download (800 MB)' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Mark finished' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Split into separate books' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Merge into one book' })).toBeDisabled();
    expect(screen.getByText('1 file')).toBeInTheDocument();
    expect(screen.getByText('800 MB')).toBeInTheDocument();
    expect(screen.getByText('filename')).toBeInTheDocument();
  });

  it('enables Split for a multi-part folder book', () => {
    render(BookMenu, { props: { book: FOLDER_BOOK } });
    expect(screen.getByRole('button', { name: 'Split into separate books' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Merge into one book' })).toBeDisabled();
  });

  it('enables Merge for a series and shows the metadata source from sidecars', () => {
    h.ctx = { local: memStore() } as unknown as AppContext;
    library.set({ rootId: 'root-1', books: { [META_BOOK.id]: { ...META_BOOK, seriesId: SERIES.id } }, series: { [SERIES.id]: SERIES }, top: [] });
    render(BookMenu, { props: { book: META_BOOK, series: SERIES } });
    expect(screen.getByRole('button', { name: 'Merge into one book' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Split into separate books' })).toBeDisabled();
    expect(screen.getByText('metadata.json')).toBeInTheDocument();
  });

  it('labels the download and finished actions from state', () => {
    render(BookMenu, { props: { book: FILE_BOOK, downloaded: true, finished: true } });
    expect(screen.getByRole('button', { name: 'Remove download' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Mark unfinished' })).toBeInTheDocument();
  });

  it('a series-only menu offers Merge and describes the series', () => {
    h.ctx = { local: memStore() } as unknown as AppContext;
    library.set({ rootId: 'root-1', books: { [META_BOOK.id]: { ...META_BOOK, seriesId: SERIES.id } }, series: { [SERIES.id]: SERIES }, top: [] });
    render(BookMenu, { props: { series: SERIES } });
    expect(screen.getByRole('button', { name: 'Merge into one book' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Split into separate books' })).toBeDisabled();
    // Plan 1.2 Task 13 (L5): the sheet's header shows the title; the menu describes it.
    expect(screen.queryByText('Stormlight Archive')).toBeNull();
    expect(screen.getByText('1 book')).toBeInTheDocument();
  });
});
describe('BookMenu downloads (plan 1.2 Task 12, H3)', () => {
  it('menu closes right after starting a download', async () => {
    let finish: () => void = () => {};
    const download = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    h.ctx = { downloads: { download, remove: vi.fn(), cancel: vi.fn() } } as unknown as AppContext;
    const onClose = vi.fn();
    render(BookMenu, { props: { book: FILE_BOOK, onClose } });
    await fireEvent.click(screen.getByRole('button', { name: 'Download (800 MB)' }));
    expect(download).toHaveBeenCalledWith(FILE_BOOK);
    expect(onClose).toHaveBeenCalled(); // before the download finishes
    finish();
  });

  it('failed download shows Retry', async () => {
    const download = vi.fn(async () => {
      throw new Error('quota');
    });
    h.ctx = { downloads: { download, remove: vi.fn(), cancel: vi.fn() } } as unknown as AppContext;
    downloadStates.set({ tress: { state: 'error', message: 'quota' } });
    render(BookMenu, { props: { book: FILE_BOOK, onClose: vi.fn() } });
    const retry = screen.getByRole('button', { name: 'Download failed · Retry' });
    await fireEvent.click(retry);
    expect(download).toHaveBeenCalledWith(FILE_BOOK);
    downloadStates.set({});
  });
});

describe('BookMenu layout (plan 1.2 Task 13, L5)', () => {
  it('shows the title once and keeps details behind Details', () => {
    render(BookMenu, { props: { book: FILE_BOOK } });
    const nav = screen.getByRole('navigation');
    expect(nav.textContent).not.toContain(FILE_BOOK.title); // the sheet's header has it
    const summary = screen.getByText('Details');
    expect(summary.tagName).toBe('SUMMARY');
    expect(summary.closest('details')).not.toHaveAttribute('open');
    expect(screen.getByRole('button', { name: 'Mark finished' }).querySelector('[aria-hidden="true"]')).not.toBeNull();
  });
});

describe('an ebook in its menu (plan 4.5 Task 6)', () => {
  const MB = 1_000_000;
  const EMMA = { id: 'emma', kind: 'file', title: 'Emma', parts: [], seriesId: null, seriesIndex: null, sidecars: {}, epub: { fileId: 'emma', name: 'emma.epub', size: 200 * MB } } as Book;
  const download = vi.fn(async () => {});
  const remove = vi.fn(async () => {});
  const show = async (narrated: boolean, phone: boolean, state: DownloadStatus = { state: 'none' }): Promise<string[]> => {
    h.ctx = { downloads: { download, remove, cancel: vi.fn() }, reading: { sizeOf: async () => 3 * MB } };
    indexEntries.set({ emma: { ebook: { narrated } } } as never);
    platformHas.set({ ...WEB_FEATURES, ebookSound: phone });
    downloadStates.set({ emma: state });
    render(BookMenu, { props: { book: EMMA, downloaded: state.state === 'done', onClose: vi.fn() } });
    await new Promise((resolve) => setTimeout(resolve));
    return screen.getAllByRole('button').map((b) => b.textContent!.trim()).filter((t) => /ownload/.test(t));
  };
  afterEach(() => {
    platformHas.set(WEB_FEATURES);
    downloadStates.set({});
    indexEntries.set({});
    vi.clearAllMocks();
  });

  it('the phone offers its text, or that and its narration, each with its size', async () => {
    expect(await show(true, true)).toEqual(['Download text only (3 MB)', 'Download text and narration (203 MB)']);
    await fireEvent.click(screen.getByRole('button', { name: /narration/ }));
    expect(download).toHaveBeenLastCalledWith(EMMA, { narration: true });
    await fireEvent.click(screen.getByRole('button', { name: /text only/ }));
    expect(download).toHaveBeenLastCalledWith(EMMA, { narration: false });
  });

  it('the web can keep only the text, and says so of a book with a narration', async () => {
    expect(await show(true, false)).toEqual(['Download text only (3 MB)']);
    cleanup();
    expect(await show(false, true)).toEqual(['Download (3 MB)']);
  });

  it('kept as text, its narration can still come; kept whole, it can only go', async () => {
    expect(await show(true, true, { state: 'done', bytes: 1, textOnly: true })).toEqual(['Download narration (200 MB)', 'Remove download']);
    cleanup();
    expect(await show(true, true, { state: 'done', bytes: 1 })).toEqual(['Remove download']);
    await fireEvent.click(screen.getByRole('button', { name: 'Remove download' }));
    expect(remove).toHaveBeenCalledWith('emma');
  });
});

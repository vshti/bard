// @vitest-environment jsdom
/**
 * Task 15: library stores and screens (plan Task 15, Step 1 + Addendum A15).
 *
 * Pure helpers (`continueBook`, `filterBooks`, `sourcesFor`, device
 * identity, refresh schedule, progress load) are tested directly; the
 * Library screen is rendered with @testing-library/svelte against the
 * same fixtures seeded into the exported stores.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';

import type { Book, BookMeta, IndexEntry, Library, ProgressRecord } from '../../src/ui/stores/app';
import {
  DEFAULT_SETTINGS,
  authState,
  continueBook,
  controllerState,
  coverUrls,
  defaultDeviceName,
  downloadedIds,
  filterBooks,
  indexEntries,
  knownTitles,
  library,
  loadDeviceIdentity,
  loadProgressRecords,
  progressByBook,
  resetAppContext,
  setAppContext,
  setDeviceName,
  settings,
  sourcesFor,
  startAutoRefresh,
  unavailableIds,
} from '../../src/ui/stores/app';
import LibraryScreen from '../../src/ui/screens/Library.svelte';
import { libraryChoice } from '../../src/ui/stores/libraryChoice';
import { EVERYTHING } from '../../src/ui/libraryChoice';
beforeEach(() => libraryChoice.set(EVERYTHING));

// ------------------------------------------------------------------ fixtures

const WOK: Book = {
  id: 'wok',
  kind: 'folder',
  title: 'The Way of Kings',
  parts: [{ fileId: 'f-wok', name: 'The Way of Kings.m4b', ext: 'm4b', size: 2_200_000_000 }],
  seriesId: 'stormlight',
  seriesIndex: 1,
  sidecars: {},
};

const WOR: Book = {
  id: 'wor',
  kind: 'file',
  title: 'Words of Radiance',
  parts: [
    { fileId: 'f-wor-1', name: 'WOR 01.m4b', ext: 'm4b', size: 1_000_000 },
    { fileId: 'f-wor-2', name: 'WOR 02.mp3', ext: 'mp3', size: 500_000 },
  ],
  seriesId: 'stormlight',
  seriesIndex: 2,
  sidecars: {},
};

const TRESS: Book = {
  id: 'tress',
  kind: 'file',
  title: 'Tress of the Emerald Sea',
  parts: [{ fileId: 'f-tress', name: 'Tress.m4b', ext: 'm4b', size: 800_000_000 }],
  seriesId: null,
  seriesIndex: null,
  sidecars: {},
};

function fixtureLibrary(): Library {
  return {
    rootId: 'root-1',
    books: { wok: WOK, wor: WOR, tress: TRESS },
    series: {
      stormlight: {
        id: 'stormlight',
        title: 'Stormlight Archive',
        parentSeriesId: null,
        bookIds: ['wok', 'wor'],
        childSeriesIds: [],
      },
    },
    top: [
      { type: 'series', id: 'stormlight' },
      { type: 'book', id: 'tress' },
    ],
  };
}

function entry(bookId: string, meta: BookMeta): IndexEntry {
  return {
    bookId,
    partsKey: `${bookId}:md5||2026-01-01T00:00:00Z`,
    meta,
    parts: [{ fileId: `f-${bookId}`, durationMs: 3_600_000 }],
    chapters: [{ title: 'Chapter 1', startMs: 0 }],
  };
}

function fixtureIndex(): Record<string, IndexEntry> {
  return {
    wok: entry('wok', {
      title: 'The Way of Kings',
      author: 'Brandon Sanderson',
      series: 'Stormlight Archive',
      seriesIndex: 1,
    }),
    tress: entry('tress', { title: 'Tress of the Emerald Sea', author: 'Patrick Rothfuss' }),
  };
}

function rec(
  bookId: string,
  updatedAt: string,
  finished: boolean,
  positionMs: number,
): ProgressRecord {
  return {
    schemaVersion: 1,
    bookId,
    partFileId: `f-${bookId}`,
    partOffsetMs: 0,
    bookPositionMs: positionMs,
    speed: 1,
    finished,
    updatedAt,
    deviceId: 'dev-1',
    deviceName: 'Test device',
  };
}

function fixtureProgress(): Record<string, ProgressRecord> {
  return {
    wok: rec('wok', '2026-12-01T10:00:00Z', false, 3_600_000),
    wor: rec('wor', '2026-12-02T10:00:00Z', false, 7_200_000),
    tress: rec('tress', '2026-11-01T10:00:00Z', true, 0),
    // A8/mockup §6: a record whose book is gone from the library.
    'ghost-book': rec('ghost-book', '2026-10-01T10:00:00Z', false, 0),
  };
}

function seedStores(): void {
  library.set(fixtureLibrary());
  indexEntries.set(fixtureIndex());
  progressByBook.set(fixtureProgress());
  downloadedIds.set(new Set(['tress']));
  authState.set('signed-in');
  coverUrls.set({});
  controllerState.set(null);
  settings.set({ ...DEFAULT_SETTINGS });
}

function makeState() {
  return {
    library: fixtureLibrary(),
    index: fixtureIndex(),
    progress: fixtureProgress(),
    downloaded: new Set(['tress']),
  };
}

/** Minimal in-memory KeyValueStore for the device-identity tests. */
function memStore() {
  const map = new Map<string, unknown>();
  return {
    map,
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

// ------------------------------------------------------------------ setup

beforeEach(() => {
  window.location.hash = '';
  seedStores();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// ------------------------------------------------------------------ pure helpers

describe('continueBook', () => {
  it('returns the most recently updated unfinished book', () => {
    expect(continueBook(makeState())?.id).toBe('wor');
  });

  it('ignores finished records and books missing from the library', () => {
    const state = makeState();
    delete state.progress['wor']; // tress is finished, ghost-book is not in the library
    expect(continueBook(state)?.id).toBe('wok');
    state.progress['wok'].finished = true;
    expect(continueBook(state)).toBeUndefined();
  });

  it('ignores a book that was reset', () => {
    const state = makeState();
    Object.assign(state.progress['wor'], { partFileId: '', bookPositionMs: 0 });
    expect(continueBook(state)?.id).not.toBe('wor');
  });
});

describe('filterBooks', () => {
  it('a search for "sanderson" matches by author', () => {
    expect(filterBooks(makeState(), 'sanderson').map((b) => b.id)).toEqual(['wok']);
  });

  it('matches title and series case-insensitively too', () => {
    expect(filterBooks(makeState(), 'TRESS').map((b) => b.id)).toEqual(['tress']);
    // Series books come back in reading order (seriesIndex 1 before 2).
    expect(filterBooks(makeState(), 'stormlight').map((b) => b.id)).toEqual(['wok', 'wor']);
  });
});

describe('unavailableIds', () => {
  it('lists progress records whose book is gone', () => {
    expect(unavailableIds(makeState())).toEqual(['ghost-book']);
  });
});

describe('sourcesFor', () => {
  it('uses /stream/ with ext and size for books that are not downloaded', () => {
    expect(sourcesFor(WOR, false, '/bard/')).toEqual([
      { fileId: 'f-wor-1', url: '/bard/stream/f-wor-1?ext=m4b&size=1000000' },
      { fileId: 'f-wor-2', url: '/bard/stream/f-wor-2?ext=mp3&size=500000' },
    ]);
  });

  it('uses /local/<bookId>/<fileId> for downloaded books', () => {
    expect(sourcesFor(WOR, true, '/bard/')).toEqual([
      { fileId: 'f-wor-1', url: '/bard/local/wor/f-wor-1?ext=m4b' },
      { fileId: 'f-wor-2', url: '/bard/local/wor/f-wor-2?ext=mp3' },
    ]);
  });
});

describe('device identity', () => {
  it('defaultDeviceName maps user agents', () => {
    expect(defaultDeviceName('Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)')).toBe('iPad');
    expect(defaultDeviceName('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)')).toBe('iPhone');
    expect(defaultDeviceName('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe('Windows');
    expect(defaultDeviceName('Mozilla/5.0 (Linux; Android 14; Pixel 8)')).toBe('Android');
    expect(defaultDeviceName('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)')).toBe('Browser');
    expect(defaultDeviceName('')).toBe('Browser');
  });

  it('knows an iPad, whose Safari says it is a Mac, also where it was taken for a browser before', async () => {
    const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Version/26.0 Safari/605.1.15';
    const store = memStore();
    const before = await loadDeviceIdentity(store, mac);
    expect(before.name).toBe('Browser');
    Object.defineProperty(navigator, 'maxTouchPoints', { value: 5, configurable: true });
    try {
      expect(await loadDeviceIdentity(store, mac)).toEqual({ id: before.id, name: 'iPad' });
      await setDeviceName(store, 'Kitchen');
      expect((await loadDeviceIdentity(store, mac)).name).toBe('Kitchen');
    } finally {
      delete (navigator as { maxTouchPoints?: number }).maxTouchPoints;
    }
  });

  it('loadDeviceIdentity creates once and reuses the id', async () => {
    const store = memStore();
    const first = await loadDeviceIdentity(store, 'Mozilla/5.0 (iPad; CPU OS 17_0)');
    expect(first.name).toBe('iPad');
    expect(first.id).toMatch(/[0-9a-f-]{36}/);
    const second = await loadDeviceIdentity(store, 'Mozilla/5.0 (Windows NT 10.0)');
    expect(second.id).toBe(first.id);
    expect(second.name).toBe('iPad'); // stored name wins over a new UA
  });

  it('setDeviceName updates the name but keeps the id', async () => {
    const store = memStore();
    const before = await loadDeviceIdentity(store, 'Mozilla/5.0 (iPhone)');
    const after = await setDeviceName(store, 'My iPad');
    expect(after.id).toBe(before.id);
    expect(after.name).toBe('My iPad');
    expect((await loadDeviceIdentity(store, 'Mozilla/5.0 (iPhone)')).name).toBe('My iPad');
  });
});

describe('startAutoRefresh', () => {
  it('refreshes every 15 minutes while visible and stops on cleanup', async () => {
    vi.useFakeTimers();
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'visible',
    });
    let calls = 0;
    const stop = startAutoRefresh(async () => {
      calls++;
    });
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    expect(calls).toBe(2);
    stop();
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(calls).toBe(2);
    delete (document as unknown as { visibilityState?: string }).visibilityState;
  });

  it('skips refreshes while the document is hidden, refreshes when it becomes visible', async () => {
    vi.useFakeTimers();
    let visible = false;
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => (visible ? 'visible' : 'hidden'),
    });
    let calls = 0;
    const stop = startAutoRefresh(async () => {
      calls++;
    });
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    expect(calls).toBe(0); // hidden: the interval ticks do nothing
    visible = true;
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(1); // stale on becoming visible → immediate refresh
    stop();
    delete (document as unknown as { visibilityState?: string }).visibilityState;
  });
});

describe('loadProgressRecords', () => {
  function fakeRemote(files: Record<string, { text: string; version: string }>) {
    const gets: string[] = [];
    return {
      gets,
      async get(name: string) {
        gets.push(name);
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
    };
  }

  it('loads remote records, using its own view cache, and never touches sync keys (#9)', async () => {
    const files = {
      'progress/a.json': {
        text: JSON.stringify(rec('a', '2026-12-01T00:00:00Z', false, 1000)),
        version: 'v5',
      },
      'progress/b.json': {
        text: JSON.stringify(rec('b', '2026-12-02T00:00:00Z', false, 2000)),
        version: 'v3',
      },
      'settings.json': { text: '{}', version: 'v1' }, // not under progress/
    };
    const remote = fakeRemote(files);
    const local = memStore();
    // `a` is in the view cache at the current version → no remote get for it.
    await local.set('progressview/progress/a.json', {
      version: 'v5',
      record: rec('a', '2026-12-01T00:00:00Z', false, 1000),
    });

    const out = await loadProgressRecords(remote, local);

    expect(Object.keys(out).sort()).toEqual(['a', 'b']);
    expect(out['b']!.bookPositionMs).toBe(2000);
    expect(remote.gets).toEqual(['progress/b.json']);
    // The fresh record lands in the view cache only.
    expect(await local.get('progressview/progress/b.json')).toMatchObject({ version: 'v3' });
    // The sync engine's own keys are untouched.
    expect(await local.get('syncbase/progress/b.json')).toBeUndefined();
    expect(await local.get('progress/b')).toBeUndefined();
  });

  it('skips corrupt files without throwing', async () => {
    const remote = fakeRemote({
      'progress/bad.json': { text: 'not json', version: 'v1' },
    });
    const out = await loadProgressRecords(remote, memStore());
    expect(out).toEqual({});
  });
});

// ------------------------------------------------------------------ Library screen

describe('Library screen', () => {
  it('a failed refresh while offline shows the offline notice over the cached library', async () => {
    const { libraryStatus } = await import('../../src/ui/stores/app');
    libraryStatus.set('offline');
    try {
      render(LibraryScreen);
      expect(screen.getByRole('status')).toHaveTextContent(/offline/i);
      expect(screen.getByText('Words of Radiance')).toBeInTheDocument();
    } finally {
      libraryStatus.set('ok');
    }
  });

  it('the hero shows the most recently updated unfinished book', () => {
    render(LibraryScreen);
    // Plan 1.2 Task 15: the visible eyebrow is the Bard wording; the region keeps its plain name.
    expect(screen.getByText('Continue the tale')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Continue listening' })).toBeInTheDocument();
    expect(screen.getByText('Words of Radiance')).toBeInTheDocument();
    expect(screen.queryByText('Tress of the Emerald Sea')).toBeInTheDocument(); // grid tile
  });

  it('the Finished filter shows only finished books and hides the hero', async () => {
    // Plan 1.2 Task 10 (L9): filters live on Library, not Home.
    render(LibraryScreen, { mode: 'library' });
    await fireEvent.click(screen.getByRole('button', { name: 'Finished' }));
    expect(screen.getByText('Tress of the Emerald Sea')).toBeInTheDocument();
    expect(screen.queryByText('Words of Radiance')).not.toBeInTheDocument();
    expect(screen.queryByText('Stormlight Archive')).not.toBeInTheDocument();
  });

  it('a search for "sanderson" narrows the grid to the matching book', async () => {
    render(LibraryScreen, { mode: 'library' });
    await fireEvent.input(screen.getByPlaceholderText(/search/i), {
      target: { value: 'sanderson' },
    });
    expect(screen.getByText('The Way of Kings')).toBeInTheDocument();
    expect(screen.queryByText('Words of Radiance')).not.toBeInTheDocument();
    expect(screen.queryByText('Tress of the Emerald Sea')).not.toBeInTheDocument();
  });

  it('a series renders as one tile and clicking it navigates to #/series/<id>', async () => {
    render(LibraryScreen, { mode: 'library' });
    expect(screen.getByText('Stormlight Archive')).toBeInTheDocument();
    expect(screen.getByText('2 books')).toBeInTheDocument();
    // Individual series books are not tiled separately in the "all" view
    // (plan 1.2 Task 10, L9: Library has no hero, so WOR does not appear).
    expect(screen.queryAllByText('Words of Radiance')).toHaveLength(0);
    const tile = screen.getByText('Stormlight Archive').closest('button');
    expect(tile).not.toBeNull();
    await fireEvent.click(tile!);
    expect(window.location.hash).toBe('#/series/stormlight');
  });

  it('unavailable row shows the last known title', () => {
    knownTitles.set({ 'ghost-book': { title: 'The Lost Volume', author: 'A. Writer' } });
    render(LibraryScreen, { mode: 'library' });
    expect(screen.getByText('The Lost Volume')).toBeInTheDocument();
    expect(screen.queryByText('ghost-book')).toBeNull();
  });

  it('Home and Finished have no such section', () => {
    render(LibraryScreen);
    render(LibraryScreen, { mode: 'finished' });
    expect(screen.queryByText('Unavailable')).toBeNull();
  });

  it('an unavailable row with no known title says Unknown book', () => {
    knownTitles.set({});
    render(LibraryScreen, { mode: 'library' });
    expect(screen.getByText('Unknown book')).toBeInTheDocument();
  });

  it('a progress record for a missing book renders in an Unavailable section', () => {
    knownTitles.set({});
    render(LibraryScreen, { mode: 'library' });
    expect(screen.getByText('Unavailable')).toBeInTheDocument();
    // Plan 1.2 Task 5 (M6): never the raw id.
    expect(screen.queryByText('ghost-book')).toBeNull();
  });

  it('the section says that the places are kept, and nothing of deleted files', () => {
    render(LibraryScreen, { mode: 'library' });
    expect(screen.getByText("These books have a saved place but aren't in your library folders now. Their places are kept.")).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/deleted|moved/);
  });

  it('Forget asks first, and says that the place goes on every device', async () => {
    const forget = vi.fn(async () => {});
    setAppContext({ services: { forget } } as never);
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    knownTitles.set({ 'ghost-book': { title: 'The Lost Volume', author: 'A. Writer' } });
    render(LibraryScreen, { mode: 'library' });
    await fireEvent.click(screen.getByRole('button', { name: 'Forget' }));
    expect(confirm).toHaveBeenCalledWith('Forget your place in “The Lost Volume”? It is deleted on all your devices.');
    expect(forget).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    await fireEvent.click(screen.getByRole('button', { name: 'Forget' }));
    expect(forget).toHaveBeenCalledWith('ghost-book');
    confirm.mockRestore();
    resetAppContext();
  });

  it('a book with no cover renders the generated placeholder showing its title', () => {
    render(LibraryScreen);
    // coverUrls is empty: every tile falls back to the seeded gradient.
    expect(screen.getByText('Tress of the Emerald Sea')).toBeInTheDocument();
    // Plan 1.2 Task 15: with a serif drop cap of the title's first letter.
    const tile = screen.getByRole('button', { name: /^Tress of the Emerald Sea,/ });
    expect(tile.querySelector('.cover.placeholder')).toHaveAttribute('data-initial', 'T');
  });
});
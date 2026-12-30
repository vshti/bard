// @vitest-environment jsdom
/**
 * Plan 1.4 Task 4: the desktop chapter drawer — Chapters, Bookmarks and Up
 * next. Its place, focus and scrolling are in tests/e2e/drawer.spec.ts.
 */
import { withServices } from '../fakes/services';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { tick } from 'svelte';

import type { Book, IndexEntry, Library } from '../../src/ui/stores/app';
import {
  DEFAULT_SETTINGS,
  controllerState,
  coverUrls,
  downloadedIds,
  indexEntries,
  library,
  openResult,
  progressByBook,
  settings,
} from '../../src/ui/stores/app';
import ChapterDrawer from '../../src/ui/components/player/ChapterDrawer.svelte';

// ---------------------------------------------------------------- fake context

const h = vi.hoisted(() => ({ ctx: null as unknown, wrap: (c: unknown) => c }));
h.wrap = withServices;

vi.mock('../../src/ui/stores/app', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/ui/stores/app')>();
  return { ...actual, getAppContext: () => h.wrap(h.ctx) };
});

type FakeCtx = {
  controller: {
    canSetVolume: boolean;
    setVolume: ReturnType<typeof vi.fn>;
    togglePlay: ReturnType<typeof vi.fn>;
    skip: ReturnType<typeof vi.fn>;
    seekBook: ReturnType<typeof vi.fn>;
    seekPlace: ReturnType<typeof vi.fn>;
    applyPosition: ReturnType<typeof vi.fn>;
    setSpeed: ReturnType<typeof vi.fn>;
    setSleepTimer: ReturnType<typeof vi.fn>;
    nextChapter: ReturnType<typeof vi.fn>;
    previousChapter: ReturnType<typeof vi.fn>;
    markFinished: ReturnType<typeof vi.fn>;
    saveNow: ReturnType<typeof vi.fn>;
    setVisualizer: ReturnType<typeof vi.fn>;
    readFrequency: ReturnType<typeof vi.fn>;
  };
  sync: {
    loadBookmarks: ReturnType<typeof vi.fn>;
    saveBookmarks: ReturnType<typeof vi.fn>;
    resolve: ReturnType<typeof vi.fn>;
  };
  downloads: {
    download: ReturnType<typeof vi.fn>;
    remove: ReturnType<typeof vi.fn>;
  };
  persistSettings: ReturnType<typeof vi.fn>;
};

function makeFakeCtx(): FakeCtx {
  return {
    controller: {
      canSetVolume: true,
      setVolume: vi.fn(),
      togglePlay: vi.fn(async () => {}),
      skip: vi.fn(async () => {}),
      seekBook: vi.fn(async () => {}),
      seekPlace: vi.fn(async () => {}),
      applyPosition: vi.fn(async () => {}),
      setSpeed: vi.fn(),
      setSleepTimer: vi.fn(),
      nextChapter: vi.fn(async () => {}),
      previousChapter: vi.fn(async () => {}),
      markFinished: vi.fn(async () => {}),
      saveNow: vi.fn(async () => {}),
      setVisualizer: vi.fn(),
      readFrequency: vi.fn((into: Uint8Array) => {
        into.fill(0);
        return 44100;
      }),
    },
    sync: {
      loadBookmarks: vi.fn(async () => []),
      saveBookmarks: vi.fn(async () => {}),
      resolve: vi.fn(async () => {}),
    },
    downloads: {
      download: vi.fn(async () => {}),
      remove: vi.fn(async () => {}),
    },
    persistSettings: vi.fn(async () => {}),
  };
}

function fakeCtx(): FakeCtx {
  return h.ctx as FakeCtx;
}

// ---------------------------------------------------------------- fixtures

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
  parts: [{ fileId: 'f-wor', name: 'WOR.m4b', ext: 'm4b', size: 1_800_000_000 }],
  seriesId: 'stormlight',
  seriesIndex: 2,
  sidecars: {},
};

function fixtureLibrary(nextBook?: Book): Library {
  const books: Record<string, Book> = { wok: WOK };
  if (nextBook) books[nextBook.id] = nextBook;
  return {
    rootId: 'root-1',
    books,
    series: {
      stormlight: {
        id: 'stormlight',
        title: 'Stormlight Archive',
        parentSeriesId: null,
        bookIds: nextBook ? ['wok', 'wor'] : ['wok'],
        childSeriesIds: [],
      },
    },
    top: [{ type: 'book', id: 'wok' }],
  };
}

function fixtureEntry(): IndexEntry {
  return {
    bookId: 'wok',
    partsKey: 'wok:md5||2026-01-01T00:00:00Z',
    meta: { title: 'The Way of Kings', author: 'Brandon Sanderson' },
    parts: [{ fileId: 'f-wok', durationMs: 120_000 }],
    chapters: [
      { title: 'The Storm', startMs: 0 },
      { title: 'The Darkness', startMs: 30_000 },
    ],
  };
}

// ---------------------------------------------------------------- setup

beforeEach(() => {
  window.location.hash = '';
  library.set(fixtureLibrary());
  indexEntries.set({ wok: fixtureEntry() });
  progressByBook.set({});
  downloadedIds.set(new Set());
  coverUrls.set({});
  settings.set({ ...DEFAULT_SETTINGS });
  controllerState.set({
    bookId: 'wok',
    bookMs: 10_000,
    totalMs: 90_000,
    chapterIndex: 0,
    playing: false,
    speed: 1,
    sleepRemainingMs: null,
    awaitingDecision: false,
  });
  openResult.set(null);
  h.ctx = makeFakeCtx();
});

afterEach(() => {
  cleanup();
  h.ctx = null;
});

// ---------------------------------------------------------------- tests

const onClose = vi.fn();

function open() {
  onClose.mockClear();
  return render(ChapterDrawer, { props: { open: true, onClose } });
}

async function openBookmarks(): Promise<void> {
  open();
  await fireEvent.click(screen.getByRole('tab', { name: 'Bookmarks' }));
}

describe('ChapterDrawer', () => {
  it('is only in the page while open', () => {
    render(ChapterDrawer, { props: { open: false, onClose } });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    cleanup();
    open();
    expect(screen.getByRole('dialog', { name: 'Chapters, bookmarks and history' })).toBeInTheDocument();
  });

  it('has Chapters and Bookmarks tabs, and opens on Chapters', async () => {
    open();
    expect(screen.getAllByRole('tab').map((t) => t.textContent?.trim())).toEqual(['Chapters', 'Bookmarks', 'History']);
    expect(screen.getByRole('tab', { selected: true })).toHaveTextContent('Chapters');
    await fireEvent.click(screen.getByRole('tab', { name: 'Bookmarks' }));
    expect(screen.queryByRole('button', { name: /The Storm/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Add at/ })).toBeInTheDocument();
  });

  it('marks the current chapter and dims the finished ones', () => {
    controllerState.update((s) => ({ ...s!, bookMs: 40_000, chapterIndex: 1 }));
    open();
    const current = screen.getByRole('button', { current: true });
    expect(current).toHaveTextContent('The Darkness');
    expect(current).not.toHaveClass('done');
    expect(screen.getByRole('button', { name: /The Storm/ })).toHaveClass('done');
  });

  it('picking a chapter jumps there and leaves the drawer open', async () => {
    open();
    await fireEvent.click(screen.getByRole('button', { name: /The Darkness/ }));
    expect(fakeCtx().controller.seekBook).toHaveBeenCalledWith(30_000);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('× and Escape ask to close', async () => {
    open();
    await fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    await fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('up next is hidden for a book with no next in series', () => {
    open();
    expect(screen.queryByText(/Up next/i)).not.toBeInTheDocument();
  });

  it('up next shows the next book in the series, opens it and closes the drawer', async () => {
    library.set(fixtureLibrary(WOR));
    open();
    expect(screen.getByText(/Up next/i)).toBeInTheDocument();
    await fireEvent.click(screen.getByRole('button', { name: /Words of Radiance/ }));
    // openAndShow navigates to the player; the hash lands there.
    expect(window.location.hash).toBe('#/player');
    expect(onClose).toHaveBeenCalled();
  });

  it('up next: a book without a number comes last, as on the series page', () => {
    library.set(fixtureLibrary({ ...WOR, seriesIndex: null }));
    open();
    expect(screen.getByRole('button', { name: /Words of Radiance/ })).toBeInTheDocument();
  });

  it('bookmarks load, add and jump through the services', async () => {
    fakeCtx().sync.loadBookmarks.mockResolvedValue([
      { id: 'bm-1', bookPositionMs: 5_000, createdAt: '2026-12-01T00:00:00Z' },
    ]);
    await openBookmarks();
    await screen.findByRole('button', { name: /^0:05/ });
    // Add a bookmark at the current position.
    const add = screen.getByRole('button', { name: /Add bookmark|＋ Add at/ });
    await fireEvent.click(add);
    // The real services.addBookmark loads the existing list and appends, so
    // the save carries both the loaded bookmark and the new one.
    expect(fakeCtx().sync.saveBookmarks).toHaveBeenCalledWith(
      'wok',
      expect.arrayContaining([expect.objectContaining({ bookPositionMs: 10_000 })]),
    );
    // Jump to the existing one.
    await fireEvent.click(screen.getByRole('button', { name: /^0:05/ }));
    expect(fakeCtx().controller.seekPlace).toHaveBeenCalledWith(expect.objectContaining({ bookPositionMs: 5_000 }));
  });

  it('bookmarks load once per book, not on every controller tick', async () => {
    await openBookmarks();
    await screen.findByRole('button', { name: /Add bookmark|＋ Add at/ });
    expect(fakeCtx().sync.loadBookmarks).toHaveBeenCalledTimes(1);
    // The controller pushes a fresh state object every playback tick (Task 7
    // review): the list must track only bookId, so ticks that keep the same
    // book never reload — a reload is an uncached Drive GET plus two
    // IndexedDB writes, repeated per tick.
    controllerState.update((s) => ({ ...s!, bookMs: 20_000 }));
    controllerState.update((s) => ({ ...s!, bookMs: 30_000 }));
    await tick();
    expect(fakeCtx().sync.loadBookmarks).toHaveBeenCalledTimes(1);
  });
});
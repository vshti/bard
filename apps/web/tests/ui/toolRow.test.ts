// @vitest-environment jsdom
/**
 * Plan 1.3 Task 7: the tool row and volume panel.
 *
 * The tools (Sleep, Speed, Mark, Skip silence, Volume, Screen on) are tested here
 * through their accessible names and labels; the menus they open are covered
 * in player.test.ts.
 */
import { withServices } from '../fakes/services';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';

import type { Book, IndexEntry, Library } from '../../src/ui/stores/app';
import {
  DEFAULT_SETTINGS,
  bookSounds,
  controllerState,
  coverUrls,
  downloadedIds,
  indexEntries,
  library,
  openResult,
  progressByBook,
  settings,
} from '../../src/ui/stores/app';
import { get } from 'svelte/store';
import { keepScreenOn } from '../../src/ui/stores/playerPrefs';
import ToolRow from '../../src/ui/components/player/ToolRow.svelte';
import VolumePanel from '../../src/ui/components/player/VolumePanel.svelte';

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
    volume: number;
    setVolume: ReturnType<typeof vi.fn>;
    togglePlay: ReturnType<typeof vi.fn>;
    skip: ReturnType<typeof vi.fn>;
    seekBook: ReturnType<typeof vi.fn>;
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
      volume: 1,
      setVolume: vi.fn((v: number) => {
        fakeCtx().controller.volume = v;
      }),
      togglePlay: vi.fn(async () => {}),
      skip: vi.fn(async () => {}),
      seekBook: vi.fn(async () => {}),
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

function fixtureLibrary(): Library {
  return {
    rootId: 'root-1',
    books: { wok: WOK },
    series: {
      stormlight: {
        id: 'stormlight',
        title: 'Stormlight Archive',
        parentSeriesId: null,
        bookIds: ['wok'],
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
  bookSounds.set({});
});

afterEach(() => {
  cleanup();
  h.ctx = null;
});

// ---------------------------------------------------------------- tests

describe('ToolRow', () => {
  it('tool row labels show speed and sleep values', () => {
    controllerState.update((s) => ({ ...s!, speed: 1.25, sleepRemainingMs: 754_000, sleep: { kind: 'minutes', minutes: 15 } }));
    render(ToolRow);
    expect(screen.getByRole('button', { name: 'Speed' })).toHaveTextContent('1.25×');
    expect(screen.getByRole('button', { name: 'Sleep timer' })).toHaveTextContent('12:34');
  });

  it('Mark adds a bookmark at the current position and shows "Bookmark added"', async () => {
    render(ToolRow);
    await fireEvent.click(screen.getByRole('button', { name: 'Add bookmark' }));
    expect(fakeCtx().sync.saveBookmarks).toHaveBeenCalledWith('wok', [
      expect.objectContaining({ bookPositionMs: 10_000 }),
    ]);
    expect(await screen.findByText('Bookmark added')).toBeInTheDocument();
  });

  it('Skip silence is for this book, and leaves the setting alone', async () => {
    render(ToolRow);
    await fireEvent.click(screen.getByRole('button', { name: 'Skip silence' }));
    expect(get(bookSounds)).toEqual({ wok: { skipSilence: true } });
    expect(await screen.findByText('Skips silence in this book')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Skip silence' })).toHaveClass('on');
    await fireEvent.click(screen.getByRole('button', { name: 'Skip silence' }));
    expect(get(bookSounds)).toEqual({ wok: { skipSilence: false } });
    expect(fakeCtx().persistSettings).not.toHaveBeenCalled();
  });

  it('compact mode labels the silence tool "Silence"', () => {
    render(ToolRow, { props: { compact: true } });
    expect(screen.getByRole('button', { name: 'Skip silence' })).toHaveTextContent('Silence');
  });

  it('active tools get the .on class', () => {
    controllerState.update((s) => ({ ...s!, sleepRemainingMs: 60_000, sleep: { kind: 'minutes', minutes: 1 } }));
    settings.set({ ...DEFAULT_SETTINGS, skipSilence: true });
    render(ToolRow);
    expect(screen.getByRole('button', { name: 'Sleep timer' }).className).toContain('on');
    expect(screen.getByRole('button', { name: 'Skip silence' }).className).toContain('on');
  });
});

describe('the Volume tool (fix F5)', () => {
  const tool = () => screen.getByRole('button', { name: 'Volume' });

  it('shows a level of its own and is highlighted once it is not 100%', async () => {
    render(ToolRow);
    expect(tool()).toHaveTextContent('Volume');
    expect(tool()).not.toHaveClass('on');
    render(VolumePanel);
    await fireEvent.input(screen.getByRole('slider', { name: 'Volume' }), { target: { value: '0.2' } });
    expect(tool()).toHaveTextContent('20%');
    expect(tool()).toHaveClass('on');
  });

  it('is highlighted while Boost is on', () => {
    settings.set({ ...DEFAULT_SETTINGS, volumeBoost: true });
    render(ToolRow);
    expect(tool()).toHaveClass('on');
  });

  it('shows no level where the platform cannot set one', () => {
    fakeCtx().controller.canSetVolume = false;
    render(ToolRow);
    expect(tool()).toHaveTextContent('Volume');
  });
});

describe('the Screen tool (plan 1.5 Task 4)', () => {
  const tool = () => screen.getByRole('button', { name: 'Keep screen on' });
  beforeEach(() => keepScreenOn.set(false));

  it('toggles the preference and shows its state', async () => {
    render(ToolRow, { props: { screenLock: true } });
    expect(tool()).toHaveTextContent(/^Screen on$/);
    expect(tool()).toHaveAttribute('aria-pressed', 'false');
    expect(tool()).not.toHaveClass('on');
    await fireEvent.click(tool());
    expect(get(keepScreenOn)).toBe(true);
    expect(tool()).toHaveAttribute('aria-pressed', 'true');
    expect(tool()).toHaveClass('on');
    await fireEvent.click(tool());
    expect(get(keepScreenOn)).toBe(false);
  });

  it('comes after Volume, and is labelled "Screen" when compact', () => {
    render(ToolRow, { props: { screenLock: true, compact: true } });
    expect(tool()).toHaveTextContent(/^Screen$/);
    expect(tool().previousElementSibling).toBe(screen.getByRole('button', { name: 'Volume' }));
  });

  it('is absent where the platform cannot do it', () => {
    render(ToolRow);
    expect(screen.queryByRole('button', { name: 'Keep screen on' })).not.toBeInTheDocument();
    expect(screen.getAllByRole('button')).toHaveLength(5);
  });
});

describe('VolumePanel', () => {
  it('the volume panel opens at the current volume', () => {
    fakeCtx().controller.volume = 0.2;
    render(VolumePanel);
    expect(screen.getByRole('slider', { name: 'Volume' })).toHaveValue('0.2');
  });

  it('volume panel hides the slider when the platform can\'t set volume', () => {
    fakeCtx().controller.canSetVolume = false;
    render(VolumePanel);
    expect(screen.queryByLabelText('Volume')).not.toBeInTheDocument();
  });

  it('the volume slider drives the controller', async () => {
    render(VolumePanel);
    const slider = screen.getByLabelText('Volume') as HTMLInputElement;
    await fireEvent.input(slider, { target: { value: '0.5' } });
    expect(fakeCtx().controller.setVolume).toHaveBeenCalledWith(0.5);
  });

  it('the boost switch is for this book, and leaves the setting alone', async () => {
    render(VolumePanel);
    const boost = screen.getByRole('checkbox', { name: 'Boost quiet narration' }) as HTMLInputElement;
    await fireEvent.change(boost, { target: { checked: true } });
    expect(get(bookSounds)).toEqual({ wok: { volumeBoost: true } });
    expect(fakeCtx().persistSettings).not.toHaveBeenCalled();
  });

  it('so is the switch for loud scenes, which is off at first', async () => {
    render(VolumePanel);
    const calm = screen.getByRole('checkbox', { name: 'Calm loud scenes' }) as HTMLInputElement;
    expect(calm).not.toBeChecked();
    await fireEvent.click(calm);
    expect(get(bookSounds)).toEqual({ wok: { calmLoud: true } });
    expect(calm).toBeChecked();
  });
});
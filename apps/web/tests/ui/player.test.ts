// @vitest-environment jsdom
/**
 * Task 16: the Player screen (plan Task 16, Step 1 + Addendum A12).
 *
 * The screen reads the controller state, the library/index stores and the
 * app context; the context is stubbed through a hoisted holder so each test
 * can install spies on the controller/sync/downloads surfaces.
 */
import { withServices } from '../fakes/services';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/svelte';

import type { Book, IndexEntry, Library } from '../../src/ui/stores/app';
import { get } from 'svelte/store';
import { bedtime, controlsMode, sleepLengths, tapHintCount } from '../../src/ui/stores/playerPrefs';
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
import PlayerScreen from '../../src/ui/screens/Player.svelte';
import { playerLayer } from '../../src/ui/playerLayer';
import { playerSheet, sheetAnchor } from '../../src/ui/stores/layout';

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
    togglePlay: ReturnType<typeof vi.fn>;
    skip: ReturnType<typeof vi.fn>;
    seekBook: ReturnType<typeof vi.fn>;
    seekPlace: ReturnType<typeof vi.fn>;
    applyPosition: ReturnType<typeof vi.fn>;
    setSpeed: ReturnType<typeof vi.fn>;
    setSleepTimer: ReturnType<typeof vi.fn>;
    extendSleep: ReturnType<typeof vi.fn>;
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
};

function makeFakeCtx(): FakeCtx {
  return {
    controller: {
      canSetVolume: true,
      togglePlay: vi.fn(async () => {}),
      skip: vi.fn(async () => {}),
      seekBook: vi.fn(async () => {}),
      seekPlace: vi.fn(async () => {}),
      applyPosition: vi.fn(async () => {}),
      setSpeed: vi.fn(),
      setSleepTimer: vi.fn(),
      extendSleep: vi.fn(),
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

function fixtureLibrary(): Library {
  return {
    rootId: 'root-1',
    books: { wok: WOK, wor: WOR },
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
      { type: 'book', id: 'wor' },
    ],
  };
}

function fixtureEntry(): IndexEntry {
  return {
    bookId: 'wok',
    partsKey: 'wok:md5||2026-01-01T00:00:00Z',
    meta: {
      title: 'The Way of Kings',
      author: 'Brandon Sanderson',
      series: 'Stormlight Archive',
      seriesIndex: 1,
    },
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
  // Plan 1.3 Task 7: the sheet store and its anchor outlive cleanup(); reset
  // both per test, or a stale anchor from an earlier test sends the next
  // sheet down the Popover branch (which then closes on the removed anchor).
  playerSheet.set('');
  sheetAnchor.set(null);
  library.set(fixtureLibrary());
  indexEntries.set({ wok: fixtureEntry() });
  progressByBook.set({});
  downloadedIds.set(new Set());
  coverUrls.set({});
  settings.set({ ...DEFAULT_SETTINGS });
  // 10 s into a 90 s book; chapter 1 spans 0–30 s.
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

describe('Player screen', () => {
  it('counts a book without a number after the numbered ones, as the series page does', () => {
    const lib = fixtureLibrary();
    library.set({ ...lib, books: { ...lib.books, wor: { ...WOR, seriesIndex: null } } });
    render(PlayerScreen);
    expect(screen.getByText('Stormlight Archive · Book 1')).toBeInTheDocument();
  });

  it('shows the series line, title, author and progress from controller state', () => {
    // Plan 1.3 Task 7: title and author are separate lines; a cover is set so
    // the placeholder (which repeats the title) does not collide.
    coverUrls.set({ wok: '/cover.jpg' });
    render(PlayerScreen);
    expect(screen.getByText('Stormlight Archive · Book 1')).toBeInTheDocument();
    // The focus view names the chapter; the pill also counts (spec, "Progress").
    expect(screen.getByText('Chapter 1 · The Storm')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Chapters' })).toHaveTextContent(/^Chapter 1 of \d+/);
    expect(screen.getByText('The Way of Kings')).toBeInTheDocument();
    expect(screen.getByText('Brandon Sanderson')).toBeInTheDocument();
    // Chapter 1 spans 0–30 s and we are 10 s in → 0:20 remaining in the chapter.
    expect(screen.getByText('−0:20')).toBeInTheDocument();
    // 90 s book, 10 s played → Book · 11%, 1:20 left.
    expect(screen.getByText('Book · 11%')).toBeInTheDocument();
    expect(screen.getByText('−1:20')).toBeInTheDocument();
  });

  it('shows the elapsed chapter time next to the remaining time', () => {
    render(PlayerScreen);
    // Plan 1.3 Task 7: both progress bars show the elapsed time (book + chapter).
    expect(screen.getAllByText('0:10')).toHaveLength(2);
  });

  it('calling the bottom-row controls drives the controller', async () => {
    render(PlayerScreen);
    await fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    expect(fakeCtx().controller.togglePlay).toHaveBeenCalled();
    await fireEvent.click(screen.getByRole('button', { name: /skip back/i }));
    expect(fakeCtx().controller.skip).toHaveBeenCalledWith(-15_000);
    await fireEvent.click(screen.getByRole('button', { name: /skip forward/i }));
    expect(fakeCtx().controller.skip).toHaveBeenCalledWith(30_000);
    await fireEvent.click(screen.getByRole('button', { name: 'Next chapter' }));
    expect(fakeCtx().controller.nextChapter).toHaveBeenCalled();
    await fireEvent.click(screen.getByRole('button', { name: 'Previous chapter' }));
    expect(fakeCtx().controller.previousChapter).toHaveBeenCalled();
  });

  it('"End of chapter" in the sleep sheet calls setSleepTimer({kind: endOfChapter})', async () => {
    render(PlayerScreen);
    await fireEvent.click(screen.getByRole('button', { name: 'Sleep timer' }));
    await fireEvent.click(await screen.findByRole('button', { name: 'End of chapter' }));
    expect(fakeCtx().controller.setSleepTimer).toHaveBeenCalledWith({ kind: 'endOfChapter' });
  });

  it('the sleep sheet offers 15/30/45/60 minutes and Off', async () => {
    render(PlayerScreen);
    await fireEvent.click(screen.getByRole('button', { name: 'Sleep timer' }));
    for (const label of ['15 min', '30 min', '45 min', '60 min', 'Off']) {
      expect(await screen.findByRole('button', { name: label })).toBeInTheDocument();
    }
    await fireEvent.click(screen.getByRole('button', { name: '30 min' }));
    expect(fakeCtx().controller.setSleepTimer).toHaveBeenCalledWith({
      kind: 'minutes',
      minutes: 30,
    });
  });

  it('the sleep sheet takes any length, and offers the usual one first', async () => {
    const usual = get(sleepLengths);
    render(PlayerScreen);
    await fireEvent.click(screen.getByRole('button', { name: 'Sleep timer' }));
    const own = await screen.findByLabelText('Any length');
    const start = screen.getByRole('button', { name: 'Start' });
    await fireEvent.input(own, { target: { value: '0' } });
    expect(start).toBeDisabled();
    await fireEvent.input(own, { target: { value: '25' } });
    await fireEvent.click(start);
    expect(fakeCtx().controller.setSleepTimer).toHaveBeenCalledWith({ kind: 'minutes', minutes: 25 });
    sleepLengths.set([25]);
    await fireEvent.click(screen.getByRole('button', { name: 'Sleep timer' }));
    expect((await screen.findAllByRole('button', { name: /^\d+ min$/ })).map((b) => b.textContent?.trim())).toEqual(['25 min', '15 min', '30 min', '45 min', '60 min']);
    sleepLengths.set(usual);
  });

  it('a running timer gets 5 minutes more, and the end of the next chapter can be chosen', async () => {
    controllerState.update((s) => ({ ...s!, sleepRemainingMs: 60_000, sleep: { kind: 'minutes', minutes: 15 } }));
    render(PlayerScreen);
    await fireEvent.click(screen.getByRole('button', { name: 'Sleep timer' }));
    await fireEvent.click(await screen.findByRole('button', { name: '+5 min' }));
    expect(fakeCtx().controller.extendSleep).toHaveBeenCalledWith(5);
    const next = get(controllerState)!.chapterIndex + 1;
    await fireEvent.click(screen.getByRole('button', { name: 'End of next chapter' }));
    expect(fakeCtx().controller.setSleepTimer).toHaveBeenCalledWith({ kind: 'endOfChapter', chapter: next });
  });

  it('bedtime is switched on in the sleep sheet', async () => {
    render(PlayerScreen);
    await fireEvent.click(screen.getByRole('button', { name: 'Sleep timer' }));
    await fireEvent.click(await screen.findByRole('checkbox', { name: 'Start by itself at night' }));
    await fireEvent.change(await screen.findByLabelText('From'), { target: { value: '21:30' } });
    expect(get(bedtime)).toMatchObject({ isOn: true, from: 21 * 60 + 30, to: 6 * 60 });
    bedtime.update((b) => ({ ...b, isOn: false }));
  });

  it('the speed sheet applies the preset speed', async () => {
    render(PlayerScreen);
    await fireEvent.click(screen.getByRole('button', { name: 'Speed' }));
    await fireEvent.click(await screen.findByRole('button', { name: '1.25×' }));
    expect(fakeCtx().controller.setSpeed).toHaveBeenCalledWith(1.25);
  });

  it('the speed slider spans 0.5–3.0 in 0.1 steps', async () => {
    render(PlayerScreen);
    await fireEvent.click(screen.getByRole('button', { name: 'Speed' }));
    const slider = (await screen.findByLabelText('Playback speed')) as HTMLInputElement;
    expect(slider.min).toBe('0.5');
    expect(slider.max).toBe('3');
    expect(slider.step).toBe('0.1');
  });

  it('adding a bookmark saves it at the current position (plan 1.2 M4: tool row action)', async () => {
    render(PlayerScreen);
    // Plan 1.3 Task 7: the tool row's Mark button adds at the current position.
    await fireEvent.click(screen.getByRole('button', { name: 'Add bookmark' }));
    expect(fakeCtx().sync.saveBookmarks).toHaveBeenCalledWith('wok', [
      expect.objectContaining({ bookPositionMs: 10_000 }),
    ]);
    expect(await screen.findByText('Bookmark added')).toBeInTheDocument();
  });

  it('bookmarks sorted by position and note editable', async () => {
    fakeCtx().sync.loadBookmarks.mockResolvedValue([
      { id: 'bm-b', bookPositionMs: 40_000, createdAt: '2026-12-01T00:00:00Z', note: 'later' },
      { id: 'bm-a', bookPositionMs: 5_000, createdAt: '2026-12-02T00:00:00Z' },
    ]);
    render(PlayerScreen);
    // Plan 1.3 Task 7: the sheet opens from the side panel (desktop) or the
    // store directly in tests — the phone opener returns in Task 8.
    playerSheet.set('bookmarks');
    const rows = await screen.findAllByRole('listitem');
    expect(rows[0]).toHaveTextContent('0:05 · The Storm');
    expect(rows[1]).toHaveTextContent("0:40 · The Darkness 'later'");
    await fireEvent.click(screen.getAllByRole('button', { name: 'Edit note' })[0]!);
    const input = screen.getByRole('textbox', { name: 'Bookmark note' });
    await fireEvent.input(input, { target: { value: 'start here' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Save note' }));
    expect(fakeCtx().sync.saveBookmarks).toHaveBeenLastCalledWith(
      'wok',
      expect.arrayContaining([expect.objectContaining({ id: 'bm-a', note: 'start here' })]),
    );
  });

  it('an empty bookmark list says so', async () => {
    render(PlayerScreen);
    playerSheet.set('bookmarks');
    expect(await screen.findByText('No bookmarks yet.')).toBeInTheDocument();
  });

  it('tool row shows speed and sleep remaining', () => {
    controllerState.update((s) => ({ ...s!, speed: 1.5, sleepRemainingMs: 754_000, sleep: { kind: 'minutes', minutes: 15 } }));
    render(PlayerScreen);
    // Plan 1.3 Task 7: the tool row replaces the old chips; icons carry the
    // labels, so the text is the value alone.
    expect(screen.getByRole('button', { name: 'Speed' })).toHaveTextContent('1.5×');
    expect(screen.getByRole('button', { name: 'Sleep timer' })).toHaveTextContent('12:34');
    expect(screen.getByRole('button', { name: 'Add bookmark' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Skip back 15 seconds/ })).toHaveTextContent('15');
  });

  it('the sleep tool has its name when no timer is set', () => {
    render(PlayerScreen);
    expect(screen.getByRole('button', { name: 'Sleep timer' })).toHaveTextContent('Sleep');
  });

  it('sheet moves focus in and back out', async () => {
    render(PlayerScreen);
    const opener = screen.getByRole('button', { name: 'Speed' });
    opener.focus();
    await fireEvent.click(opener);
    const dialog = await screen.findByRole('dialog');
    await vi.waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    await fireEvent.keyDown(window, { key: 'Escape' });
    await vi.waitFor(() => expect(document.activeElement).toBe(opener));
  });

  it('the play button is disabled while awaiting a decision', () => {
    controllerState.update((s) => ({ ...s!, awaitingDecision: true }));
    render(PlayerScreen);
    expect(screen.getByRole('button', { name: 'Play' })).toBeDisabled();
  });

  it('a chapter title that has its own number is shown alone', () => {
    indexEntries.set({ wok: { ...fixtureEntry(), chapters: [{ title: 'Chapter 1: The Storm', startMs: 0 }, { title: 'Chapter 2', startMs: 30_000 }] } });
    render(PlayerScreen);
    // The focus view's line; the pill counts chapters instead.
    expect(screen.getByText('Chapter 1: The Storm')).toBeInTheDocument();
    expect(screen.queryByText(/Chapter 1 · Chapter 1/)).toBeNull();
  });

  it('deleting a bookmark saves a tombstone', async () => {
    fakeCtx().sync.loadBookmarks.mockResolvedValue([
      { id: 'bm-1', bookPositionMs: 5_000, createdAt: '2026-12-01T00:00:00Z' },
    ]);
    render(PlayerScreen);
    playerSheet.set('bookmarks');
    await fireEvent.click(await screen.findByRole('button', { name: /delete/i }));
    expect(fakeCtx().sync.saveBookmarks).toHaveBeenCalledWith('wok', [
      expect.objectContaining({ id: 'bm-1', deleted: true }),
    ]);
  });

  it('jumping to a bookmark seeks within the book, never reloads (plan 1.2 m12)', async () => {
    fakeCtx().sync.loadBookmarks.mockResolvedValue([
      { id: 'bm-1', bookPositionMs: 5_000, createdAt: '2026-12-01T00:00:00Z' },
    ]);
    render(PlayerScreen);
    playerSheet.set('bookmarks');
    await fireEvent.click(await screen.findByRole('button', { name: /^0:05/ }));
    expect(fakeCtx().controller.seekPlace).toHaveBeenCalledWith(expect.objectContaining({ bookPositionMs: 5_000 }));
    expect(fakeCtx().controller.applyPosition).not.toHaveBeenCalled();
  });

  it('the chapters sheet lists chapters and seeks to the picked one', async () => {
    render(PlayerScreen);
    await fireEvent.click(screen.getByRole('button', { name: 'Chapters' }));
    expect(await screen.findByText('1. The Storm')).toBeInTheDocument();
    expect(screen.getByText('2. The Darkness')).toBeInTheDocument();
    await fireEvent.click(screen.getByRole('button', { name: /The Darkness/ }));
    expect(fakeCtx().controller.seekBook).toHaveBeenCalledWith(30_000);
  });

  it('shows the volume slider when the player can set volume', async () => {
    render(PlayerScreen);
    // Plan 1.3 Task 7: volume lives in its own panel, opened from the tool row.
    await fireEvent.click(screen.getByRole('button', { name: 'Volume' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('slider', { name: 'Volume' })).toBeInTheDocument();
  });

  it('hides the volume slider when the player cannot set volume (iOS web, A12)', async () => {
    fakeCtx().controller.canSetVolume = false;
    render(PlayerScreen);
    await fireEvent.click(screen.getByRole('button', { name: 'Volume' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByRole('slider', { name: 'Volume' })).not.toBeInTheDocument();
  });

  it('the collapse button returns to the library', async () => {
    // Plan 1.2 Task 9 (L1): collapse goes back in history when there is an
    // in-app page, else to '#/'; either way this lands on the library.
    vi.spyOn(history, 'back').mockImplementation(() => {
      window.location.hash = '#/';
    });
    render(PlayerScreen);
    await fireEvent.click(screen.getByRole('button', { name: 'Collapse player' }));
    expect(window.location.hash).toBe('#/');
  });

  it('renders an empty state with no book open', () => {
    controllerState.set(null);
    render(PlayerScreen);
    expect(screen.getByText(/nothing playing/i)).toBeInTheDocument();
  });
});

// ------------------------------------------------- Plan 1.3 Task 8: phone player

describe('Plan 1.3 Task 8: phone player', () => {
  const realMatchMedia = window.matchMedia;

  /** jsdom reports 1024 px, so stub matchMedia to force the narrow branch. */
  function stubNarrow(): void {
    window.matchMedia = ((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
  }

  beforeEach(() => {
    stubNarrow();
    tapHintCount.set(0);
  });

  afterEach(() => {
    window.matchMedia = realMatchMedia;
  });

  it('the narrow player opens in the resting view with the controls hidden', () => {
    render(PlayerScreen);
    // Exact token: the wide class is `resting`, which must not match here.
    expect(screen.getByRole('main').classList.contains('rest')).toBe(true);
    expect(document.querySelector('.ctl-group')?.classList.contains('ctl-hidden')).toBe(true);
    expect(screen.getByText(/Tap to show controls/)).toBeInTheDocument();
  });

  it('the tap hint shows for the first three opens only and counts each open', () => {
    tapHintCount.set(2);
    const first = render(PlayerScreen);
    expect(screen.getByText(/Tap to show controls/)).toBeInTheDocument();
    expect(get(tapHintCount)).toBe(3);
    first.unmount();

    tapHintCount.set(3);
    render(PlayerScreen);
    expect(screen.queryByText(/Tap to show controls/)).not.toBeInTheDocument();
    expect(get(tapHintCount)).toBe(4);
  });

  it('a player that is only on its way is not counted, however often it stops (plan 1.7 Task 2)', async () => {
    const { rerender } = render(PlayerScreen, { phase: 'dragging' });
    await rerender({ phase: 'settling' });
    expect(get(tapHintCount)).toBe(0);
    await rerender({ phase: 'open' });
    expect(get(tapHintCount)).toBe(1);
    await rerender({ phase: 'dragging' }); // springs back
    await rerender({ phase: 'open' });
    expect(get(tapHintCount)).toBe(1);
  });

  it('chapters sheet scrolls current chapter into view', async () => {
    const spy = vi.fn();
    Element.prototype.scrollIntoView = spy;
    controllerState.update((s) => ({ ...s!, bookMs: 40_000, chapterIndex: 1 }));
    render(PlayerScreen);
    await fireEvent.click(screen.getByRole('button', { name: 'Chapters' }));
    await vi.waitFor(() => expect(spy).toHaveBeenCalled());
    const current = screen.getByRole('button', { current: true });
    expect(current).toHaveTextContent('0:10 / 1:00');
    expect(screen.getByRole('button', { name: /The Storm/ }).className).toContain('done');
  });

  it('the chapter sheet has Chapters and Bookmarks tabs', async () => {
    playerSheet.set('chapters');
    render(PlayerScreen);
    const tabs = await screen.findAllByRole('tab');
    expect(tabs.map((t) => t.textContent?.trim())).toEqual(['Chapters', 'Bookmarks', 'History']);
    expect(screen.getByText('1. The Storm')).toBeInTheDocument();
    await fireEvent.click(screen.getByRole('tab', { name: 'Bookmarks' }));
    expect(screen.queryByText('1. The Storm')).not.toBeInTheDocument();
    expect(await screen.findByText('No bookmarks yet.')).toBeInTheDocument();
  });
});

describe('Plan 1.7 Task 3: a tap shows the controls, a drag does not', () => {
  const press = (name: string, at: { x: number; y: number; isPrimary?: boolean; buttons?: number }) =>
    fireEvent(
      document.querySelector('.player-cover-wrap')!,
      new PointerEvent(name, {
        bubbles: true, cancelable: true, pointerId: 1, pointerType: 'touch', isPrimary: at.isPrimary ?? true,
        clientX: at.x, clientY: at.y, buttons: at.buttons ?? (name === 'pointerup' ? 0 : 1),
      }),
    );
  const realMatchMedia = window.matchMedia;
  const resting = () => screen.getByRole('main').className.split(' ').some((c) => c === 'rest' || c === 'resting');

  beforeEach(() => {
    controlsMode.set('auto');
    window.matchMedia = ((query: string) => ({
      matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {},
    })) as unknown as typeof window.matchMedia;
  });

  afterEach(() => {
    window.matchMedia = realMatchMedia;
  });

  it('at the end of the press, not at its start', async () => {
    render(PlayerScreen);
    expect(resting()).toBe(true);
    await press('pointerdown', { x: 100, y: 100 });
    expect(resting()).toBe(true);
    await press('pointerup', { x: 100, y: 100 });
    expect(resting()).toBe(false);
  });

  it('not after a drag, a scroll or a second finger', async () => {
    playerLayer.routeChanged(true, true);
    render(PlayerScreen);
    await press('pointerdown', { x: 100, y: 100 });
    await press('pointermove', { x: 100, y: 140 });
    expect(get(playerLayer.phase)).toBe('dragging');
    playerLayer.cancel(true); // open again before the finger leaves
    await press('pointerup', { x: 100, y: 140 });
    expect(resting()).toBe(true);
    await press('pointerdown', { x: 100, y: 100 });
    await press('pointercancel', { x: 100, y: 100 });
    await press('pointerup', { x: 100, y: 100 });
    expect(resting()).toBe(true);
    await press('pointerdown', { x: 100, y: 100, isPrimary: false });
    await press('pointerup', { x: 100, y: 100, isPrimary: false });
    expect(resting()).toBe(true);
    playerLayer.routeChanged(false, true);
  });

  it('nor does the mouse on its way with the button held', async () => {
    render(PlayerScreen);
    await fireEvent.mouseMove(window, { buttons: 1 });
    expect(resting()).toBe(true);
    await fireEvent.mouseMove(window, { buttons: 0 });
    expect(resting()).toBe(false);
  });
});

describe('Plan 1.7 Task 2: a player on its way', () => {
  it('its menus close as it leaves, and nothing on it can be pressed', async () => {
    const { rerender } = render(PlayerScreen);
    await fireEvent.click(screen.getByRole('button', { name: 'Sleep timer' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    await rerender({ phase: 'settling' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Sleep timer' }));
    expect(fakeCtx().controller.togglePlay).not.toHaveBeenCalled();
    expect(get(playerSheet)).toBe('');
  });

  it('its sliders seek nothing, by key or by a release that comes late', async () => {
    const { rerender } = render(PlayerScreen);
    const { seekBook } = fakeCtx().controller;
    const sliders = ['Chapter position', 'Book position'].map((name) => screen.getByRole<HTMLInputElement>('slider', { name }));
    const was = sliders.map((s) => s.value);
    for (const phase of ['settling', 'dragging'] as const) {
      await rerender({ phase });
      for (const slider of sliders) {
        await fireEvent.input(slider, { target: { value: slider.max } });
        await fireEvent.change(slider);
      }
    }
    expect(seekBook).not.toHaveBeenCalled();
    await rerender({ phase: 'open' });
    expect(sliders.map((s) => s.value)).toEqual(was);
    await fireEvent.change(sliders[0]!, { target: { value: '20000' } });
    expect(seekBook).toHaveBeenCalledTimes(1);
  });

  it('the wave runs, and the background drifts, only when it is open', async () => {
    const { rerender } = render(PlayerScreen, { phase: 'settling' });
    expect(fakeCtx().controller.setVisualizer).not.toHaveBeenCalledWith(true);
    expect(document.querySelector('.player-backdrop')).toHaveClass('paused');
    await rerender({ phase: 'open' });
    expect(fakeCtx().controller.setVisualizer).toHaveBeenLastCalledWith(true);
    expect(document.querySelector('.player-backdrop')).not.toHaveClass('paused');
    await rerender({ phase: 'dragging' });
    expect(fakeCtx().controller.setVisualizer).toHaveBeenLastCalledWith(false);
  });

  it('nothing playing offers the way back too', () => {
    controllerState.set(null);
    render(PlayerScreen);
    expect(screen.getByRole('button', { name: 'Collapse player' })).toBeInTheDocument();
  });
});

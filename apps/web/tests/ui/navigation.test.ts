// @vitest-environment jsdom
/**
 * Plan 1.1 Task 8 (findings #14, #19): navigation below 900 px and the
 * desktop player bar at ≥ 900 px. jsdom evaluates no CSS media queries, so
 * the layout switch reads `matchMedia('(min-width: 900px)')`, stubbed here
 * per Addendum A1.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { straight } from '../fakes/services';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/svelte';

import type { Book, Library } from '../../src/ui/stores/app';
import {
  DEFAULT_SETTINGS,
  authState,
  controllerState,
  coverUrls,
  downloadedIds,
  indexEntries,
  library,
  openResult,
  progressByBook,
  settings,
} from '../../src/ui/stores/app';
import App from '../../src/App.svelte';
import { cancelDrag } from '../../src/ui/gestures/drag';
import { playerLayer } from '../../src/ui/playerLayer';

const h = vi.hoisted(() => ({ ctx: null as unknown }));

vi.mock('../../src/ui/stores/app', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/ui/stores/app')>();
  return { ...actual, startApp: vi.fn(async () => {}), getAppContext: () => h.ctx };
});

const WOK: Book = {
  id: 'wok',
  kind: 'folder',
  title: 'The Way of Kings',
  parts: [{ fileId: 'f-wok', name: 'The Way of Kings.m4b', ext: 'm4b', size: 2_200_000_000 }],
  seriesId: null,
  seriesIndex: null,
  sidecars: {},
};

function fixtureLibrary(): Library {
  return { rootId: 'root-1', books: { wok: WOK }, series: {}, top: [{ type: 'book', id: 'wok' }] };
}

function makeCtx(canSetVolume: boolean) {
  return {
    getRootId: () => 'root-1',
    controller: {
      canSetVolume,
      volume: 0.35,
      togglePlay: vi.fn(async () => {}),
      skip: vi.fn(async () => {}),
      seekBook: vi.fn(async () => {}),
      setSpeed: vi.fn(),
      setSleepTimer: vi.fn(),
      setVolume: vi.fn(),
      nextChapter: vi.fn(async () => {}),
      touched: vi.fn(),
      previousChapter: vi.fn(async () => {}),
      setVisualizer: vi.fn(),
      readFrequency: vi.fn((into: Uint8Array) => {
        into.fill(0);
        return 44100;
      }),
    },
    jumps: straight,
  };
}

function setWidth(wide: boolean): void {
  window.matchMedia = ((query: string) => ({
    matches: query.includes('min-width: 900px') ? wide : false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const realMatchMedia = window.matchMedia;

beforeEach(() => {
  library.set(fixtureLibrary());
  indexEntries.set({
    wok: {
      bookId: 'wok',
      partsKey: 'f-wok',
      meta: { title: 'The Way of Kings' },
      parts: [{ fileId: 'f-wok', durationMs: 90_000 }],
      chapters: [
        { title: 'Prelude', startMs: 0 },
        { title: 'Stormblessed', startMs: 45_000 },
      ],
    },
  });
  progressByBook.set({});
  downloadedIds.set(new Set());
  coverUrls.set({});
  openResult.set(null);
  settings.set({ ...DEFAULT_SETTINGS });
  authState.set('signed-in');
  controllerState.set({
    bookId: 'wok',
    bookMs: 10_000,
    totalMs: 90_000,
    chapterIndex: 0,
    playing: false,
    speed: 1.3,
    sleepRemainingMs: null,
    awaitingDecision: false,
  });
  location.hash = '#/library';
});

afterEach(() => {
  cleanup();
  window.matchMedia = realMatchMedia;
  h.ctx = null;
  controllerState.set(null);
});

describe('below 900 px', () => {
  it('below 900px a tab bar has four places, and downloads are a part of the Library', async () => {
    setWidth(false);
    h.ctx = makeCtx(true);
    render(App);
    const tabs = await screen.findByRole('navigation', { name: 'Tabs' });
    expect(within(tabs).getByRole('link', { name: /Settings/ })).toHaveAttribute('href', '#/settings');
    expect(within(tabs).getAllByRole('link').map((l) => l.textContent?.trim())).toEqual(['Home', 'Library', 'Statistics', 'Settings']);
    const parts = screen.getByRole('navigation', { name: 'Library' });
    expect(within(parts).getAllByRole('link').map((l) => l.getAttribute('href'))).toEqual(['#/library', '#/series', '#/downloads']);
    expect(within(parts).getByRole('link', { current: 'page' })).toHaveTextContent('Books');
    expect(within(tabs).getByRole('link', { name: /Home/ })).toHaveAttribute('href', '#/');
    expect(within(tabs).getByRole('link', { name: /Library/ })).toHaveAttribute('href', '#/library');
    // The mini player still shows; the desktop bar does not.
    expect(screen.getByRole('button', { name: 'Open player for The Way of Kings' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Player bar' })).not.toBeInTheDocument();
  });
});

describe('mini player (plan 1.2 Task 9, M5)', () => {
  it('mini player Enter on play does not navigate', async () => {
    setWidth(false);
    const ctx = makeCtx(true);
    h.ctx = ctx;
    window.location.hash = '#/library';
    render(App);
    const play = await screen.findByRole('button', { name: 'Play' });
    expect(play.closest('[role="button"]')).toBeNull(); // no interactive wrapper
    await fireEvent.keyDown(play, { key: 'Enter' });
    expect(window.location.hash).toBe('#/library');
    await fireEvent.click(screen.getByRole('button', { name: 'Open player for The Way of Kings' }));
    expect(window.location.hash).toBe('#/player');
  });

  it('it names the book and its chapter, and goes back by the skip that is set', async () => {
    setWidth(false);
    const ctx = makeCtx(true);
    h.ctx = ctx;
    render(App);
    const open = await screen.findByRole('button', { name: 'Open player for The Way of Kings' });
    expect(within(open).getByText('The Way of Kings')).toBeInTheDocument();
    expect(within(open).getByText('Prelude')).toBeInTheDocument();
    await fireEvent.click(screen.getByRole('button', { name: 'Skip back 15 seconds' }));
    expect(ctx.controller.skip).toHaveBeenCalledWith(-15_000);
    expect(window.location.hash).toBe('#/library');
  });

  it('the tab bar is hidden on the player', async () => {
    setWidth(false);
    h.ctx = makeCtx(true);
    window.location.hash = '#/player';
    render(App);
    await screen.findByRole('button', { name: 'Collapse player' });
    expect(screen.queryByRole('navigation', { name: 'Tabs' })).not.toBeInTheDocument();
  });
});

describe('setup shell (plan 1.2 Task 13, M10)', () => {
  it.each(['#/setup/key', '#/guide'])('%s hides the sidebar', async (hash) => {
    setWidth(true);
    // Setup reads the auth state and Drive on mount.
    h.ctx = {
      ...makeCtx(true),
      auth: { state: () => 'no-credentials', signIn: vi.fn(), setCredentials: vi.fn() },
      drive: { listChildren: vi.fn(async () => []) },
      getRootId: () => null,
    };
    window.location.hash = hash;
    render(App);
    await screen.findByRole('main');
    expect(screen.queryByRole('navigation', { name: 'Main' })).not.toBeInTheDocument();
  });
});

describe('desktop bar scrubber (plan 1.2 Task 9, L4)', () => {
  it('dragging updates the times; the seek happens on change', async () => {
    setWidth(true);
    const ctx = makeCtx(true);
    h.ctx = ctx;
    render(App);
    const bar = await screen.findByRole('region', { name: 'Player bar' });
    const scrubber = within(bar).getByRole('slider', { name: 'Seek' });
    await fireEvent.input(scrubber, { target: { value: '30000' } });
    expect(within(bar).getByText('0:30')).toBeInTheDocument();
    expect(ctx.controller.seekBook).not.toHaveBeenCalled();
  });

  /** Dragged to 0:30, from where the book is. */
  async function dragged() {
    setWidth(true);
    const ctx = makeCtx(true);
    h.ctx = ctx;
    render(App);
    const bar = await screen.findByRole('region', { name: 'Player bar' });
    const scrubber = within(bar).getByRole<HTMLInputElement>('slider', { name: 'Seek' });
    await fireEvent.input(scrubber, { target: { value: '30000' } });
    expect(within(bar).getByText('0:30')).toBeInTheDocument();
    return { bar, scrubber, seekBook: ctx.controller.seekBook };
  }

  it.each(['pointerUp', 'pointerCancel', 'blur'] as const)('%s without a change gives the time back to the book', async (how) => {
    const { bar, scrubber, seekBook } = await dragged();
    await fireEvent[how](scrubber);
    await vi.waitFor(() => expect(within(bar).getByText('0:10')).toBeInTheDocument());
    expect(scrubber).toHaveValue('10000');
    expect(seekBook).not.toHaveBeenCalled();
  });

  it('the change that comes after the release still seeks', async () => {
    const { scrubber, seekBook } = await dragged();
    scrubber.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
    await Promise.resolve(); // as between two events of one release
    scrubber.dispatchEvent(new Event('change', { bubbles: true }));
    expect(seekBook.mock.calls).toEqual([[30_000]]);
  });

  it("Android's Back takes it from the finger, and the late release seeks nothing", async () => {
    const { bar, scrubber, seekBook } = await dragged();
    await fireEvent.pointerDown(scrubber);
    expect(cancelDrag()).toBe(true);
    await vi.waitFor(() => expect(within(bar).getByText('0:10')).toBeInTheDocument());
    await fireEvent.input(scrubber, { target: { value: '31000' } });
    scrubber.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
    scrubber.dispatchEvent(new Event('change', { bubbles: true }));
    expect(seekBook).not.toHaveBeenCalled();
    expect(cancelDrag()).toBe(false);
  });

  it('a player that opens takes the time back, and the late release seeks nothing', async () => {
    const { bar, scrubber, seekBook } = await dragged();
    try {
      playerLayer.grab();
      await vi.waitFor(() => expect(within(bar).getByText('0:10')).toBeInTheDocument());
      await fireEvent.input(scrubber, { target: { value: '31000' } });
      await fireEvent.change(scrubber);
      expect(within(bar).getByText('0:10')).toBeInTheDocument();
      expect(scrubber).toHaveValue('10000');
      expect(seekBook).not.toHaveBeenCalled();
    } finally {
      playerLayer.cancel(true);
    }
  });
});

describe('at 900 px and up', () => {
  it('the rail names every link and the current one is marked (plan 1.4 Task 2)', async () => {
    setWidth(true);
    h.ctx = makeCtx(true);
    render(App);
    const rail = await screen.findByRole('navigation', { name: 'Main' });
    const links = within(rail).getAllByRole('link');
    expect(links.map((l) => l.querySelector('.nav-label')?.textContent)).toEqual([
      'Home', 'Library', 'Series', 'Statistics', 'Downloads', 'Finished', 'Settings',
    ]);
    expect(within(rail).getByRole('link', { current: 'page' })).toHaveAccessibleName('Library');
    expect(rail.querySelector('.logo .nav-label')).toHaveTextContent('Bard');
  });

  it('at 900px the player bar shows skip, scrubber, speed', async () => {
    setWidth(true);
    const ctx = makeCtx(true);
    h.ctx = ctx;
    render(App);
    const bar = await screen.findByRole('region', { name: 'Player bar' });
    expect(screen.queryByRole('navigation', { name: 'Tabs' })).not.toBeInTheDocument();
    expect(document.querySelector('.mini')).toBeNull(); // the bar replaces the mini player

    expect(within(bar).getByText('Prelude')).toBeInTheDocument();
    await fireEvent.click(within(bar).getByRole('button', { name: 'Skip back 15 seconds' }));
    expect(ctx.controller.skip).toHaveBeenCalledWith(-15_000);
    await fireEvent.click(within(bar).getByRole('button', { name: 'Skip forward 30 seconds' }));
    expect(ctx.controller.skip).toHaveBeenCalledWith(30_000);
    await fireEvent.click(within(bar).getByRole('button', { name: 'Play' }));
    expect(ctx.controller.togglePlay).toHaveBeenCalled();
    await fireEvent.click(within(bar).getByRole('button', { name: 'Next chapter' }));
    expect(ctx.controller.nextChapter).toHaveBeenCalled();

    // Plan 1.2 Task 9 (L4): the bar's scrubber spans the current chapter (0–45 s).
    const scrubber = within(bar).getByRole('slider', { name: 'Seek' });
    expect(scrubber).toHaveAttribute('max', '45000');
    await fireEvent.change(scrubber, { target: { value: '20000' } });
    expect(ctx.controller.seekBook).toHaveBeenCalledWith(20_000);
    expect(within(bar).getByText('0:10')).toBeInTheDocument(); // elapsed in the chapter
    expect(within(bar).getByText('−0:35')).toBeInTheDocument(); // remaining in the chapter

    await fireEvent.click(within(bar).getByRole('button', { name: 'Speed 1.3×' }));
    expect(await screen.findByRole('slider', { name: 'Playback speed' })).toBeInTheDocument();
    expect(within(bar).getByRole('slider', { name: 'Volume' })).toBeInTheDocument();
  });

  it('the player bar slider starts at the current volume (fix F5)', async () => {
    setWidth(true);
    h.ctx = makeCtx(true);
    render(App);
    const bar = await screen.findByRole('region', { name: 'Player bar' });
    expect(within(bar).getByRole('slider', { name: 'Volume' })).toHaveValue('0.35');
  });

  it('the player bar has no volume slider where volume is read-only (A12)', async () => {
    setWidth(true);
    h.ctx = makeCtx(false);
    render(App);
    const bar = await screen.findByRole('region', { name: 'Player bar' });
    expect(within(bar).queryByRole('slider', { name: 'Volume' })).not.toBeInTheDocument();
  });

  it('clicking the cover or chapter opens the full player', async () => {
    setWidth(true);
    h.ctx = makeCtx(true);
    render(App);
    const bar = await screen.findByRole('region', { name: 'Player bar' });
    await fireEvent.click(within(bar).getByRole('button', { name: 'Open player for The Way of Kings' }));
    expect(location.hash).toBe('#/player');
  });
});

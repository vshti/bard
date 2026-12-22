// @vitest-environment jsdom
/**
 * Task 16: the conflict / other-device prompt (plan Task 16, Step 1).
 *
 * `CoverGrid.openBook` stores the `OpenResult` in the `openResult` store;
 * the app-wide `ConflictHost` (plan 1.1 Task 3: modal over every screen)
 * renders `ConflictPrompt` from it and resolves through `SyncEngine.resolve`
 * + `controller.choose` (speed and finished state included, #20).
 */
import { withServices } from '../fakes/services';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';

import type { Book, Library } from '../../src/ui/stores/app';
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
import type { ConflictEntry, ProgressRecord } from '../../src/core/sync/records';
import ConflictHost from '../../src/ui/components/ConflictHost.svelte';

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
    applyPosition: ReturnType<typeof vi.fn>;
    choose: ReturnType<typeof vi.fn>;
    decisionToken: ReturnType<typeof vi.fn>;
    setSpeed: ReturnType<typeof vi.fn>;
    setSleepTimer: ReturnType<typeof vi.fn>;
    seekBook: ReturnType<typeof vi.fn>;
    togglePlay: ReturnType<typeof vi.fn>;
    skip: ReturnType<typeof vi.fn>;
    nextChapter: ReturnType<typeof vi.fn>;
    previousChapter: ReturnType<typeof vi.fn>;
    markFinished: ReturnType<typeof vi.fn>;
    saveNow: ReturnType<typeof vi.fn>;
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
      applyPosition: vi.fn(async () => {}),
      // Like the real controller: choosing ends the decision, which the store mirrors.
      choose: vi.fn(async () => {
        openResult.set(null);
      }),
      // Final review: choices carry the open they answer.
      decisionToken: vi.fn(() => ({ bookId: 'wok', gen: 1 })),
      setSpeed: vi.fn(),
      setSleepTimer: vi.fn(),
      seekBook: vi.fn(async () => {}),
      togglePlay: vi.fn(async () => {}),
      skip: vi.fn(async () => {}),
      nextChapter: vi.fn(async () => {}),
      previousChapter: vi.fn(async () => {}),
      markFinished: vi.fn(async () => {}),
      saveNow: vi.fn(async () => {}),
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
  seriesId: null,
  seriesIndex: null,
  sidecars: {},
};

function fixtureLibrary(): Library {
  return {
    rootId: 'root-1',
    books: { wok: WOK },
    series: {},
    top: [{ type: 'book', id: 'wok' }],
  };
}

function rec(
  bookPositionMs: number,
  deviceName: string,
  deviceId: string,
  updatedAt: string,
): ProgressRecord {
  return {
    schemaVersion: 1,
    bookId: 'wok',
    partFileId: 'f-wok',
    partOffsetMs: 0,
    bookPositionMs,
    speed: 1.4,
    finished: false,
    updatedAt,
    deviceId,
    deviceName,
  };
}

const ENTRY_OLD: ConflictEntry = {
  bookPositionMs: 30_000,
  partFileId: 'f-wok',
  partOffsetMs: 0,
  deviceId: 'dev-old',
  deviceName: 'Older Phone',
  listenedAt: '2026-12-01T10:00:00Z',
};

const ENTRY_NEW: ConflictEntry = {
  bookPositionMs: 75_000,
  partFileId: 'f-wok',
  partOffsetMs: 5_000,
  deviceId: 'dev-new',
  deviceName: 'Newer iPad',
  listenedAt: '2026-12-02T10:00:00Z',
};

// ---------------------------------------------------------------- setup

beforeEach(() => {
  window.location.hash = '';
  library.set(fixtureLibrary());
  indexEntries.set({});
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

describe('ConflictPrompt', () => {
  it('shows no time for a position that was never listened to (plan 1.5 Task 1)', () => {
    openResult.set({
      kind: 'conflict',
      record: rec(75_000, 'Newer iPad', 'dev-new', '2026-12-02T10:00:00Z'),
      entries: [ENTRY_NEW, { ...ENTRY_OLD, bookPositionMs: 0, listenedAt: '1970-01-01T00:00:00.000Z', offline: true }],
    });
    render(ConflictHost);
    const never = screen.getByRole('button', { name: /Older Phone/ });
    expect(never.textContent?.replace(/\s+/g, ' ').trim()).toBe('0:00 on Older Phone (was offline)');
    expect(never.querySelector('time')).toBeNull();
    expect(screen.getByRole('button', { name: /Newer iPad/ }).querySelector('time')).not.toBeNull();
  });

  it('renders both devices for a conflict, newest first, and resolves with the chosen entry', async () => {
    openResult.set({
      kind: 'conflict',
      record: rec(75_000, 'Newer iPad', 'dev-new', '2026-12-02T10:00:00Z'),
      entries: [ENTRY_OLD, ENTRY_NEW], // oldest first on purpose; the UI sorts
    });
    render(ConflictHost);
    expect(
      screen.getByText(/You were at 1:15 on Newer iPad and 0:30 on Older Phone\. Which one\?/),
    ).toBeInTheDocument();

    const buttons = screen.getAllByRole('button');
    const iPadIdx = buttons.findIndex((b) => b.textContent?.includes('Newer iPad'));
    const phoneIdx = buttons.findIndex((b) => b.textContent?.includes('Older Phone'));
    expect(iPadIdx).toBeGreaterThanOrEqual(0);
    expect(phoneIdx).toBeGreaterThanOrEqual(0);
    expect(iPadIdx).toBeLessThan(phoneIdx); // newest first, no cancel button

    await fireEvent.click(buttons[iPadIdx]!);
    await vi.waitFor(() => {
      expect(fakeCtx().sync.resolve).toHaveBeenCalledWith('wok', {
        bookPositionMs: 75_000,
        partFileId: 'f-wok',
        partOffsetMs: 5_000,
      });
    });
    expect(fakeCtx().controller.choose).toHaveBeenCalledWith(
      expect.objectContaining({ bookPositionMs: 75_000, speed: 1.4 }),
      { bookId: 'wok', gen: 1 },
    );
    expect(screen.queryByText(/Which one\?/)).not.toBeInTheDocument();
  });

  it('asks to resume on the other device and seeks there when confirmed', async () => {
    openResult.set({
      kind: 'other-device',
      local: rec(60_000, 'This device', 'dev-me', '2026-12-01T10:00:00Z'),
      remote: rec(120_000, 'iPad', 'dev-ipad', '2026-12-02T10:00:00Z'),
    });
    render(ConflictHost);
    expect(screen.getByText('Resume from 2:00 on iPad?')).toBeInTheDocument();
    await fireEvent.click(screen.getByRole('button', { name: 'Resume there' }));
    await vi.waitFor(() => {
      expect(fakeCtx().controller.choose).toHaveBeenCalledWith(
        expect.objectContaining({ bookPositionMs: 120_000, speed: 1.4 }),
        { bookId: 'wok', gen: 1 },
      );
    });
    expect(screen.queryByText(/Resume from/)).not.toBeInTheDocument();
  });

  it('"Stay here" keeps the local position and dismisses the prompt', async () => {
    openResult.set({
      kind: 'other-device',
      local: rec(60_000, 'This device', 'dev-me', '2026-12-01T10:00:00Z'),
      remote: rec(120_000, 'iPad', 'dev-ipad', '2026-12-02T10:00:00Z'),
    });
    render(ConflictHost);
    await fireEvent.click(screen.getByRole('button', { name: 'Stay here' }));
    await vi.waitFor(() => {
      expect(fakeCtx().controller.choose).toHaveBeenCalledWith(
        expect.objectContaining({ bookPositionMs: 60_000 }),
        { bookId: 'wok', gen: 1 },
      );
    });
    expect(fakeCtx().controller.choose).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/Resume from/)).not.toBeInTheDocument();
  });

  it('has no way to dismiss it without choosing (Escape and backdrop do nothing)', async () => {
    openResult.set({
      kind: 'other-device',
      local: rec(60_000, 'This device', 'dev-me', '2026-12-01T10:00:00Z'),
      remote: rec(120_000, 'iPad', 'dev-ipad', '2026-12-02T10:00:00Z'),
    });
    render(ConflictHost);
    await fireEvent.keyDown(window, { key: 'Escape' });
    await fireEvent.click(screen.getByRole('alertdialog'));
    expect(screen.getByText('Resume from 2:00 on iPad?')).toBeInTheDocument();
    expect(screen.getByRole('alertdialog')).toHaveAttribute('aria-modal', 'true');
  });

  it('conflict prompt shows when and where', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-02T12:00:00Z'));
    try {
      openResult.set({
        kind: 'conflict',
        record: rec(75_000, 'Newer iPad', 'dev-new', '2026-12-02T10:00:00Z'),
        entries: [{ ...ENTRY_OLD, deviceId: 'dev-here', offline: true }, ENTRY_NEW],
      });
      h.ctx = { ...makeFakeCtx(), device: { id: 'dev-here', name: 'This laptop' } };
      render(ConflictHost);
      const dialog = screen.getByRole('alertdialog');
      const heading = screen.getByRole('heading', { name: 'Which position?' });
      expect(dialog).toHaveAttribute('aria-labelledby', heading.id);
      const ipad = screen.getByRole('button', { name: /Newer iPad/ });
      expect(ipad).toHaveTextContent('1:15 on Newer iPad');
      expect(ipad).toHaveTextContent('2 hours ago');
      expect(ipad.querySelector('time')).toHaveAttribute('datetime', '2026-12-02T10:00:00Z');
      const mine = screen.getByRole('button', { name: /Older Phone/ });
      expect(mine).toHaveTextContent('(was offline)');
      expect(dialog).toHaveTextContent('On this device: 0:30');
      await vi.waitFor(() => expect(document.activeElement).toBe(ipad));
    } finally {
      vi.useRealTimers();
    }
  });

  it('renders no prompt for a plain open result', () => {
    openResult.set(null);
    render(ConflictHost);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });
});
describe('conflict prompt focus (final review)', () => {
  it('Tab and Shift+Tab stay inside the prompt', async () => {
    openResult.set({
      kind: 'other-device',
      local: rec(60_000, 'This device', 'dev-me', '2026-12-01T10:00:00Z'),
      remote: rec(120_000, 'iPad', 'dev-ipad', '2026-12-02T10:00:00Z'),
    });
    render(ConflictHost);
    const first = screen.getByRole('button', { name: 'Resume there' });
    const last = screen.getByRole('button', { name: 'Stay here' });
    await vi.waitFor(() => expect(document.activeElement).toBe(first));
    last.focus();
    await fireEvent.keyDown(last, { key: 'Tab' });
    expect(document.activeElement).toBe(first);
    await fireEvent.keyDown(first, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(last);
  });
});

// @vitest-environment jsdom
/** The history of the open book, and the bar with the way back after a jump. */
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { tick } from 'svelte';
import { readable } from 'svelte/store';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Stretch } from '../../src/core/stats/stretch';
import JumpBar from '../../src/ui/components/JumpBar.svelte';
import HistoryList from '../../src/ui/components/player/HistoryList.svelte';
import { controllerState, DEFAULT_SETTINGS, indexEntries, jumpOffer, library, napOffer, progressByBook, settings, type Book, type ControllerState, type IndexEntry, type ProgressRecord } from '../../src/ui/stores/app';
import { straight } from '../fakes/services';

const HOUR = 3600;
const now = new Date();
const at = (daysAgo: number, hour: number): number => new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysAgo, hour).getTime() / 1000;
const h = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock('../../src/ui/stores/app', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/ui/stores/app')>();
  return { ...actual, getAppContext: () => h.ctx };
});

const heard = (from: number, to: number, when: number): Stretch => ({ book: 'b', way: 'L', from, to, at: when, secs: to - from, speed: 1 });
let rows: Record<string, Stretch[]>;
const settle = vi.fn(async () => {});
const seekPlace = vi.fn(async () => true);
const jumps = { by: vi.fn(straight.by), goBack: vi.fn(async () => {}), dismiss: vi.fn() };

beforeEach(() => {
  rows = {};
  h.ctx = {
    device: { id: 'here', name: 'Laptop' },
    controller: { placeAt: (ms: number) => ({ partFileId: 'f', partOffsetMs: ms, bookPositionMs: ms }), seekPlace },
    jumps,
    stats: {
      settle,
      changes: readable(0),
      store: { all: async () => ({ logs: Object.entries(rows).map(([device, r]) => ({ device, books: {}, rows: r })), marks: { v: 1, goneBefore: 0, books: {} } }) },
    },
  };
  settings.set(DEFAULT_SETTINGS);
  library.set({ rootId: 'r', books: { b: { id: 'b', kind: 'folder', title: 'Dune' } as unknown as Book }, series: {}, top: [] });
  indexEntries.set({ b: { bookId: 'b', parts: [], chapters: [{ title: 'One', startMs: 0 }, { title: 'Two', startMs: HOUR * 1000 }] } as unknown as IndexEntry });
  controllerState.set({ bookId: 'b', bookMs: 0, totalMs: 8 * HOUR * 1000, chapterIndex: 0, playing: false, speed: 1, sleepRemainingMs: null, awaitingDecision: false } as ControllerState);
  progressByBook.set({ b: { bookId: 'b', deviceId: 'phone', deviceName: 'Pixel' } as ProgressRecord });
});
afterEach(() => {
  cleanup();
  jumpOffer.set(null);
  napOffer.set(null);
  controllerState.set(null);
  library.set({ rootId: null, books: {}, series: {}, top: [] } as never);
  indexEntries.set({});
  progressByBook.set({});
  vi.clearAllMocks();
});

it('lists each stretch, newest first, and both of its ends lead there', async () => {
  rows = { here: [heard(0, 1200, at(1, 9))], phone: [heard(4000, 5800, at(0, 0))], old: [heard(100, 700, at(40, 9))] };
  render(HistoryList);
  const [newest, before, old] = await screen.findAllByRole('listitem');
  expect(settle).toHaveBeenCalled();
  expect(newest).toHaveTextContent(/^Today, 12:00 to 12:30 AM Listened 30m · Two · on Pixel/);
  expect(before).toHaveTextContent(/^Yesterday, 9:00 to 9:20 AM Listened 20m · One Start/);
  expect(old).toHaveTextContent('on another device');
  await fireEvent.click(screen.getByRole('button', { name: 'Go to where this began, 1:06:40' }));
  expect(jumps.by).toHaveBeenCalledOnce();
  expect(seekPlace).toHaveBeenLastCalledWith({ partFileId: 'f', partOffsetMs: 4_000_000, bookPositionMs: 4_000_000 });
  await fireEvent.click(screen.getByRole('button', { name: 'Go to where this ended, 1:36:37' }));
  expect(seekPlace).toHaveBeenLastCalledWith({ partFileId: 'f', partOffsetMs: 5_797_000, bookPositionMs: 5_797_000 });
});

it('says when there is nothing, and when nothing is counted', async () => {
  render(HistoryList);
  expect(await screen.findByText(/^Nothing yet/)).toBeInTheDocument();
  settings.set({ ...DEFAULT_SETTINGS, countReading: false });
  await tick();
  expect(screen.queryByText(/^Nothing yet/)).toBeNull();
  expect(screen.getByText(/^History needs/)).toBeInTheDocument();
});

it('says so when the narration of an ebook cannot be read', async () => {
  library.set({ rootId: 'r', books: { b: { id: 'b', kind: 'epub', title: 'Tidewater', epub: { fileId: 'b' } } as unknown as Book }, series: {}, top: [] });
  Object.assign(h.ctx as object, { reading: { narrationOf: async () => Promise.reject(new Error('offline')) } });
  render(HistoryList);
  expect(await screen.findByText(/couldn't read this book's narration/)).toBeInTheDocument();
});

it('the bar leads back and can be dismissed; the sleep timer has its place first', async () => {
  jumpOffer.set({ toMs: 5_400_000, backMs: 600_000 });
  render(JumpBar);
  expect(screen.getByRole('status')).toHaveTextContent('Jumped to 1:30:00');
  await fireEvent.click(screen.getByRole('button', { name: 'Back to 10:00' }));
  expect(jumps.goBack).toHaveBeenCalledOnce();
  await fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
  expect(jumps.dismiss).toHaveBeenCalledOnce();
  napOffer.set({ kind: 'went', ms: 1 });
  await tick();
  expect(screen.getByRole('status')).toBeEmptyDOMElement();
});

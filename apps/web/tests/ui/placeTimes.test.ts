// @vitest-environment jsdom
/**
 * Plan 1.6.1: every time on screen is by the file lengths of this device. The
 * place is 10 minutes into the second of three one-hour files, saved by a
 * device that took them for two-hour ones: 2:10:00 there, 1:10:00 here.
 */
import { cleanup, render, screen } from '@testing-library/svelte';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import BookTile from '../../src/ui/components/BookTile.svelte';
import ConflictPrompt from '../../src/ui/components/ConflictPrompt.svelte';
import Hero from '../../src/ui/components/Hero.svelte';
import BookmarkList from '../../src/ui/components/player/BookmarkList.svelte';
import {
  controllerState,
  indexEntries,
  progressByBook,
  type Book,
  type IndexEntry,
  type ProgressRecord,
} from '../../src/ui/stores/app';

const MIN = 60_000;
const h = vi.hoisted(() => ({
  ctx: { controller: { seekPlace: vi.fn() }, jumps: { by: (move: () => unknown) => move() }, services: { loadBookmarks: vi.fn() }, device: { id: 'here' } },
}));
vi.mock('../../src/ui/stores/app', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/ui/stores/app')>();
  return { ...actual, getAppContext: () => h.ctx };
});

const book = { id: 'b', kind: 'folder', title: 'Book', parts: [], seriesId: null, seriesIndex: null, sidecars: {} } as unknown as Book;
const entry: IndexEntry = {
  bookId: 'b',
  partsKey: '',
  meta: { title: 'Book' },
  parts: ['f1', 'f2', 'f3'].map((fileId) => ({ fileId, durationMs: 60 * MIN })),
  chapters: ['One', 'Two', 'Three'].map((title, i) => ({ title, startMs: i * 60 * MIN })),
};
const record = {
  schemaVersion: 1,
  bookId: 'b',
  bookPositionMs: 130 * MIN,
  partFileId: 'f2',
  partOffsetMs: 10 * MIN,
  speed: 1,
  finished: false,
  updatedAt: '2026-12-22T10:00:00.000Z',
  listenedAt: '2026-12-22T10:00:00.000Z',
  deviceId: 'there',
  deviceName: 'iPad',
} as ProgressRecord;

beforeEach(() => {
  indexEntries.set({ b: entry });
  progressByBook.set({ b: record });
});
afterEach(() => {
  cleanup();
  indexEntries.set({});
  progressByBook.set({});
  controllerState.set(null);
});

it('the tile: time left and the ring', () => {
  const noop = () => {};
  render(BookTile, { book, onOpen: noop, onMenu: noop, onPressStart: noop, onPressEnd: noop });
  expect(screen.getByRole('button', { name: /1h 50m left/ })).toBeInTheDocument();
});

it('the Continue hero: chapter and time left', () => {
  render(Hero, { book, entry, record });
  expect(document.querySelector('.hero-sub')).toHaveTextContent('Two · 1h 50m left');
});

it('the question: each time is where that choice lands', () => {
  const here = { ...record, deviceId: 'here', deviceName: 'Windows', partFileId: 'f3', partOffsetMs: 0, listenedAt: '2026-12-22T09:00:00.000Z' };
  render(ConflictPrompt, { result: { kind: 'other-device', local: here, remote: record } });
  expect(screen.getByRole('heading')).toHaveTextContent('Resume from 1:10:00?');
  expect(screen.getByText('On this device: 2:00:00')).toBeInTheDocument();
  cleanup();
  render(ConflictPrompt, { result: { kind: 'conflict', record, entries: [record, here] as never } });
  expect(screen.getByRole('button', { name: /^1:10:00 on iPad/ })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: /^2:00:00 on Windows/ })).toBeInTheDocument();
});

it('bookmarks: by file where they have one, in the order of the book', async () => {
  controllerState.set({ bookId: 'b', bookMs: 0 } as never);
  const at = { createdAt: '2026-12-22T10:00:00.000Z' };
  h.ctx.services.loadBookmarks.mockResolvedValue([
    { ...at, id: 'old', bookPositionMs: 90 * MIN },
    { ...at, id: 'new', bookPositionMs: 130 * MIN, partFileId: 'f2', partOffsetMs: 10 * MIN },
  ]);
  render(BookmarkList);
  const first = await screen.findByRole('button', { name: '1:10:00 · Two' });
  expect([...document.querySelectorAll('.bm-jump')].map((b) => b.textContent!.trim())).toEqual(['1:10:00 · Two', '1:30:00 · Two']);
  first.click();
  expect(h.ctx.controller.seekPlace).toHaveBeenCalledWith(expect.objectContaining({ partFileId: 'f2', partOffsetMs: 10 * MIN }));
});

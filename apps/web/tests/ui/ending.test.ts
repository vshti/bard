// @vitest-environment jsdom
/** The ending of a book: when it comes, and what it says. */
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { tick } from 'svelte';
import { get } from 'svelte/store';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ending } from '../../src/ui/bookEnd.svelte';
import EndBar from '../../src/ui/components/EndBar.svelte';
import EndingHost from '../../src/ui/components/EndingHost.svelte';
import { controllerState, hiddenBooks, jumpOffer, justHidden, library, progressByBook, upNext } from '../../src/ui/stores/app';
import { addUpNext, NOTHING_NEXT } from '../../src/core/library/upNext';
import { nestedLibrary, rec } from './nestedFixture';

const h = vi.hoisted(() => ({ openAndShow: vi.fn(async () => {}) }));
vi.mock('../../src/ui/stores/app', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/ui/stores/app')>();
  return { ...actual, getAppContext: () => ({ device: { id: 'dev-1' } }), openAndShow: h.openAndShow };
});

const start = () => render(EndingHost, { reading: false, inPlayer: true });
const shown = () => screen.queryByRole('dialog');
const inPlayer = (bookId: string) => controllerState.set({ bookId } as never);
const know = async (...records: ReturnType<typeof rec>[]) => {
  progressByBook.set(Object.fromEntries(records.map((r) => [r.bookId, r])));
  await tick();
};

beforeEach(() => library.set(nestedLibrary()));
afterEach(() => {
  cleanup();
  ending.set(null);
  controllerState.set(null as never);
  progressByBook.set({});
  upNext.set(NOTHING_NEXT);
  hiddenBooks.set(new Set());
  justHidden.set(null);
  jumpOffer.set(null);
  vi.clearAllMocks();
});

it('offers the next one when the book in the player ends, and plays it', async () => {
  inPlayer('kindling');
  await know(rec('kindling', 5));
  start();
  expect(shown()).toBeNull();
  await know(rec('kindling', 9, true));
  expect(shown()).toHaveTextContent(/Next in The Ember Trilogy\s*Book 2 - Flame/);
  await fireEvent.click(screen.getByRole('button', { name: 'Play' }));
  expect(h.openAndShow).toHaveBeenCalledWith(expect.objectContaining({ id: 'flame' }));
  expect(shown()).toBeNull();
});

it('offers the first of Up next where the series has no more', async () => {
  upNext.set(addUpNext(NOTHING_NEXT, ['thaw', 'lantern'], new Date('2026-12-01T00:00:00Z')));
  inPlayer('thaw');
  await know(rec('frost', 9, true), rec('thaw', 5));
  start();
  await know(rec('frost', 9, true), rec('thaw', 9, true, '2026-12-03T00:00:00Z'));
  expect(screen.getByRole('region', { name: 'Up next' })).toHaveTextContent('The Lantern Road');
  await fireEvent.click(screen.getByRole('button', { name: 'Play' }));
  expect(h.openAndShow).toHaveBeenCalledWith(expect.objectContaining({ id: 'lantern' }));
});

it('says nothing of a book that was finished before, also while Bard still learns of it', async () => {
  inPlayer('kindling');
  start();
  await know(rec('kindling', 9, true));
  expect(shown()).toBeNull();
  inPlayer('frost');
  await know(rec('kindling', 9, true), rec('frost', 5));
  inPlayer('kindling');
  await tick();
  expect(shown()).toBeNull();
});

it('comes once: closed, it is gone, also with Escape', async () => {
  inPlayer('kindling');
  await know(rec('kindling', 5));
  start();
  await know(rec('kindling', 9, true));
  await fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  expect(shown()).toBeNull();
  await know(rec('kindling', 9, true, '2026-12-02T00:00:00Z'));
  expect(shown()).toBeNull();
  await know(rec('kindling', 5));
  await know(rec('kindling', 9, true));
  await fireEvent.keyDown(shown()!, { key: 'Escape' });
  expect(shown()).toBeNull();
});

it('is not for a book that another device finished', async () => {
  inPlayer('kindling');
  await know(rec('kindling', 5));
  start();
  await know({ ...rec('kindling', 9, true), deviceId: 'dev-2' });
  expect(shown()).toBeNull();
});

it('is not for a mark by hand outside the player, unless the book has just been playing', async () => {
  inPlayer('kindling');
  await know(rec('kindling', 5));
  render(EndingHost, { reading: false, inPlayer: false });
  await know(rec('kindling', 9, true));
  expect(shown()).toBeNull();
  await know(rec('kindling', 5));
  controllerState.set({ bookId: 'kindling', playing: true } as never);
  await tick();
  controllerState.set({ bookId: 'kindling', playing: false } as never);
  await know(rec('kindling', 9, true));
  expect(shown()).not.toBeNull();
});

it('waits while an ebook is read', async () => {
  inPlayer('kindling');
  await know(rec('kindling', 5));
  const { rerender } = render(EndingHost, { reading: true, inPlayer: true });
  await know(rec('kindling', 9, true));
  expect(shown()).toBeNull();
  await rerender({ reading: false, inPlayer: false });
  expect(shown()).not.toBeNull();
});

it('never names a hidden book, and lets what was just hidden speak first', async () => {
  hiddenBooks.set(new Set(['flame', 'ash']));
  justHidden.set({ ids: ['x'], what: 'X' } as never);
  inPlayer('kindling');
  await know(rec('kindling', 5));
  start();
  await know(rec('kindling', 9, true));
  expect(shown()).toBeNull();
  justHidden.set(null);
  await tick();
  expect(shown()).toHaveTextContent('Kindling');
  expect(shown()).not.toHaveTextContent('Flame');
  hiddenBooks.set(new Set());
  await tick();
  expect(shown()).toHaveTextContent('Flame');
});

it('leaves the last page of an ebook clear, and comes when it is asked for or the book closes', async () => {
  inPlayer('frost');
  await know(rec('kindling', 5), rec('frost', 5));
  const onDone = vi.fn();
  const first = render(EndBar, { bookId: 'kindling', onDone });
  await know(rec('kindling', 9, true), rec('frost', 5));
  expect(document.querySelector('.reader-bar')).toHaveTextContent('You finished');
  await fireEvent.click(screen.getByRole('button', { name: "What's next" }));
  expect(get(ending)).toBe('kindling');
  ending.set(null);
  first.unmount();
  expect(get(ending)).toBeNull();

  await know(rec('kindling', 5));
  const second = render(EndBar, { bookId: 'kindling', onDone });
  await know(rec('kindling', 9, true));
  await fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
  expect(onDone).toHaveBeenCalledOnce();
  second.unmount();
  expect(get(ending)).toBeNull();

  await know(rec('kindling', 5));
  const third = render(EndBar, { bookId: 'kindling', onDone });
  await know(rec('kindling', 9, true));
  third.unmount();
  expect(get(ending)).toBe('kindling');
});

it('offers it after a book so short that nothing of it was stored before its end', async () => {
  controllerState.set({ bookId: 'kindling', playing: true } as never);
  start();
  await tick();
  controllerState.set({ bookId: 'kindling', playing: false } as never);
  await tick();
  await know(rec('kindling', 9, true));
  expect(shown()).toHaveTextContent('Flame');
});

it('comes after the way back from a jump, which hangs in the same place', async () => {
  inPlayer('kindling');
  await know(rec('kindling', 5));
  start();
  jumpOffer.set({ toMs: 9_000_000, backMs: 5_000 });
  await know(rec('kindling', 9, true));
  expect(shown()).toBeNull();
  jumpOffer.set(null);
  await tick();
  expect(shown()).toHaveTextContent('Next in The Ember Trilogy');
});

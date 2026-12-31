// @vitest-environment jsdom
/** Reset progress: the item in the book's menu, and the bar that takes it back. */
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { tick } from 'svelte';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { positionMove, progressByBook, resetDone, type Book, type PositionMove, type ProgressRecord } from '../../src/ui/stores/app';
import BookMenu from '../../src/ui/components/BookMenu.svelte';
import NapBar from '../../src/ui/components/NapBar.svelte';
import ResetBar from '../../src/ui/components/ResetBar.svelte';
import { napOffer } from '../../src/ui/stores/app';

const h = vi.hoisted(() => ({ openAndShow: vi.fn(async () => {}), services: { resetProgress: vi.fn(async () => {}), undoReset: vi.fn(async () => {}), readAgain: vi.fn(async () => {}) } }));
vi.mock('../../src/ui/stores/app', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/ui/stores/app')>();
  return { ...actual, getAppContext: () => ({ services: h.services }), openAndShow: h.openAndShow };
});

const book = { id: 'b', title: 'Dune', kind: 'file', seriesId: null, seriesIndex: null, coverFileId: null, pdfs: [], sidecars: {}, parts: [] } as unknown as Book;
const at = (bookPositionMs: number, more: Partial<ProgressRecord> = {}) =>
  progressByBook.set({
    b: { bookId: 'b', partFileId: bookPositionMs ? 'f' : '', partOffsetMs: bookPositionMs, bookPositionMs, finished: false, updatedAt: '2026-12-20T00:00:00Z', ...more } as ProgressRecord,
  });
const item = () => screen.queryByRole('button', { name: 'Reset progress' });
const done = () => resetDone.set({ bookId: 'b', title: 'Dune', place: { partFileId: 'f', partOffsetMs: 5, bookPositionMs: 5 }, finished: false });

beforeEach(() => progressByBook.set({}));
afterEach(() => {
  cleanup();
  resetDone.set(null);
  positionMove.set(null);
  napOffer.set(null);
  vi.clearAllMocks();
  vi.useRealTimers();
});

it('the menu offers it for a begun or finished book only', async () => {
  render(BookMenu, { props: { book } });
  expect(item()).toBeNull();
  at(0);
  await tick();
  expect(item()).toBeNull();
  at(0, { finished: true });
  await tick();
  expect(item()).not.toBeNull();
  at(5);
  await tick();
  expect(item()).not.toBeNull();
});

it('it resets the book and closes the menu; when it fails, the menu stays and says so', async () => {
  at(5);
  const onClose = vi.fn();
  render(BookMenu, { props: { book, onClose } });
  h.services.resetProgress.mockRejectedValueOnce(new Error('full'));
  await fireEvent.click(item()!);
  expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't reset this book. Try again.");
  expect(onClose).not.toHaveBeenCalled();
  await fireEvent.click(item()!);
  await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  expect(h.services.resetProgress).toHaveBeenLastCalledWith('b');
});

it('the bar offers Undo, says when that fails, and goes with ✕ or after 30 seconds', async () => {
  vi.useFakeTimers();
  at(0);
  done();
  render(ResetBar);
  expect(screen.getByRole('status')).toHaveTextContent('Dune is back to not started');
  h.services.undoReset.mockRejectedValueOnce(new Error('full'));
  await fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
  await vi.waitFor(() => expect(screen.getByRole('status')).toHaveTextContent("Couldn't undo it. Try again."));
  await fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
  expect(screen.queryByRole('button')).toBeNull();
  done();
  await tick();
  expect(screen.getByRole('status')).toHaveTextContent('Dune is back to not started');
  await vi.advanceTimersByTimeAsync(30_000);
  expect(screen.queryByRole('button')).toBeNull();
});

it('the bar goes when the book is begun again, and waits for the "Moved" bar; the nap bar waits for it', async () => {
  at(0);
  done();
  napOffer.set({ kind: 'went', ms: 5 });
  positionMove.set({ bookId: 'x' } as PositionMove);
  render(ResetBar);
  const nap = render(NapBar);
  expect(screen.queryByText(/back to not started/)).toBeNull();
  positionMove.set(null);
  await tick();
  expect(screen.queryByText(/back to not started/)).not.toBeNull();
  expect(nap.container.querySelector('.nap-bar')).toBeNull();
  at(7);
  await tick();
  expect(screen.queryByText(/back to not started/)).toBeNull();
});

it('a finished book can be listened to again from the menu: it starts anew and opens', async () => {
  at(5);
  const onClose = vi.fn();
  render(BookMenu, { props: { book, onClose } });
  expect(screen.queryByRole('button', { name: 'Listen again' })).toBeNull();
  at(5, { finished: true });
  await tick();
  h.services.readAgain.mockRejectedValueOnce(new Error('full'));
  await fireEvent.click(screen.getByRole('button', { name: 'Listen again' }));
  expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't start this book again. Try again.");
  expect(h.openAndShow).not.toHaveBeenCalled();
  await fireEvent.click(screen.getByRole('button', { name: 'Listen again' }));
  await vi.waitFor(() => expect(h.openAndShow).toHaveBeenCalledWith(book));
  expect(onClose).toHaveBeenCalledOnce();
});

it('the bar of a book that is read again stays once it plays', async () => {
  at(0);
  done();
  resetDone.update((d) => ({ ...d!, again: 9 }));
  render(ResetBar);
  at(7);
  await tick();
  expect(screen.getByRole('status')).toHaveTextContent('Dune starts again. Its earlier dates are kept.');
});

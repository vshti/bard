// @vitest-environment jsdom
/** The next book of the series, offered as one ends. */
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { tick } from 'svelte';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import NextBar from '../../src/ui/components/NextBar.svelte';
import { controllerState, hiddenBooks, jumpOffer, justHidden, library, progressByBook } from '../../src/ui/stores/app';
import { nestedLibrary, rec } from './nestedFixture';

const h = vi.hoisted(() => ({ openAndShow: vi.fn(async () => {}) }));
vi.mock('../../src/ui/stores/app', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/ui/stores/app')>();
  return { ...actual, getAppContext: () => ({}), openAndShow: h.openAndShow };
});

const inPlayer = (bookId: string) => controllerState.set({ bookId } as never);
const know = async (...records: ReturnType<typeof rec>[]) => {
  progressByBook.set(Object.fromEntries(records.map((r) => [r.bookId, r])));
  await tick();
};

beforeEach(() => library.set(nestedLibrary()));
afterEach(() => {
  cleanup();
  controllerState.set(null as never);
  progressByBook.set({});
  hiddenBooks.set(new Set());
  justHidden.set(null);
  jumpOffer.set(null);
  vi.clearAllMocks();
});

it('offers the next one when the book in the player ends, and plays it', async () => {
  inPlayer('kindling');
  await know(rec('kindling', 5));
  render(NextBar);
  expect(screen.getByRole('status')).toBeEmptyDOMElement();
  await know(rec('kindling', 9, true));
  expect(screen.getByRole('status')).toHaveTextContent('Next in The Ember Trilogy: Book 2 - Flame');
  await fireEvent.click(screen.getByRole('button', { name: 'Play' }));
  expect(h.openAndShow).toHaveBeenCalledWith(expect.objectContaining({ id: 'flame' }));
  expect(screen.getByRole('status')).toBeEmptyDOMElement();
});

it('says nothing of a book that was finished before, also while Bard still learns of it', async () => {
  inPlayer('kindling');
  render(NextBar);
  await know(rec('kindling', 9, true));
  expect(screen.getByRole('status')).toBeEmptyDOMElement();
  inPlayer('frost');
  await know(rec('kindling', 9, true), rec('frost', 5));
  inPlayer('kindling');
  await tick();
  expect(screen.getByRole('status')).toBeEmptyDOMElement();
});

it('goes with ✕, with another book, and when the book is no longer finished', async () => {
  inPlayer('kindling');
  await know(rec('kindling', 5));
  render(NextBar);
  await know(rec('kindling', 9, true));
  await fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
  expect(screen.getByRole('status')).toBeEmptyDOMElement();
  await know(rec('kindling', 5));
  await know(rec('kindling', 9, true));
  expect(screen.getByRole('status')).not.toBeEmptyDOMElement();
  await know(rec('kindling', 5));
  expect(screen.getByRole('status')).toBeEmptyDOMElement();
  await know(rec('kindling', 9, true));
  inPlayer('lantern');
  await tick();
  expect(screen.getByRole('status')).toBeEmptyDOMElement();
});

it('never names a hidden book, and lets what was just hidden speak first', async () => {
  inPlayer('thaw');
  hiddenBooks.set(new Set(['flame', 'ash']));
  await know(rec('kindling', 5));
  inPlayer('kindling');
  render(NextBar);
  await know(rec('kindling', 9, true));
  expect(screen.getByRole('status')).not.toHaveTextContent('Flame');
  hiddenBooks.set(new Set());
  justHidden.set({ ids: ['x'], what: 'X' } as never);
  await tick();
  expect(screen.getByRole('status')).toBeEmptyDOMElement();
  justHidden.set(null);
  await tick();
  expect(screen.getByRole('status')).toHaveTextContent('Flame');
});

it('goes by the ebook on the page, whatever is in the player', async () => {
  inPlayer('frost');
  await know(rec('kindling', 5), rec('frost', 5));
  const onDone = vi.fn();
  render(NextBar, { reading: 'kindling', onDone });
  await know(rec('kindling', 9, true), rec('frost', 5));
  expect(document.querySelector('.reader-bar')).toHaveTextContent('Flame');
  await fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
  expect(onDone).toHaveBeenCalledOnce();
});

it('offers it after a book so short that nothing of it was stored before its end', async () => {
  controllerState.set({ bookId: 'kindling', playing: true } as never);
  render(NextBar);
  await tick();
  controllerState.set({ bookId: 'kindling', playing: false } as never);
  await tick();
  await know(rec('kindling', 9, true));
  expect(screen.getByRole('status')).toHaveTextContent('Flame');
});

it('comes after the way back from a jump, which hangs in the same place', async () => {
  inPlayer('kindling');
  await know(rec('kindling', 5));
  render(NextBar);
  jumpOffer.set({ toMs: 9_000_000, backMs: 5_000 });
  await know(rec('kindling', 9, true));
  expect(screen.getByRole('status')).toBeEmptyDOMElement();
  jumpOffer.set(null);
  await tick();
  expect(screen.getByRole('status')).toHaveTextContent('Next in The Ember Trilogy');
});

// @vitest-environment jsdom
/** Plan 6.2: the bar that asks "Fell asleep?". */
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { tick } from 'svelte';
import { afterEach, expect, it, vi } from 'vitest';
import { napOffer, positionMove, type PositionMove } from '../../src/ui/stores/app';
import type { NapOffer } from '../../src/app/naps';
import NapBar from '../../src/ui/components/NapBar.svelte';

const h = vi.hoisted(() => ({ naps: { goBack: vi.fn(async () => {}), undo: vi.fn(async () => {}), dismiss: vi.fn() } }));
vi.mock('../../src/ui/stores/app', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/ui/stores/app')>();
  return { ...actual, getAppContext: () => ({ naps: h.naps }) };
});

const place = (ms: number) => ({ partFileId: 'f', partOffsetMs: ms, bookPositionMs: ms });
const ASK: NapOffer = {
  kind: 'ask',
  stoppedMs: 5_400_000,
  ways: [{ what: 'set', ms: 3_600_000, place: place(3_600_000) }, { what: 'touched', ms: 4_000_000, place: place(4_000_000) }],
};

afterEach(() => {
  cleanup();
  napOffer.set(null);
  positionMove.set(null);
  vi.clearAllMocks();
});

it('names both places, and each goes there', async () => {
  napOffer.set(ASK);
  render(NapBar);
  expect(screen.getByRole('status')).toHaveTextContent('Fell asleep? The timer stopped at 1:30:00. Go back to:');
  expect(screen.getByRole('button', { name: 'Timer set 1:00:00' })).toBeInTheDocument();
  await fireEvent.click(screen.getByRole('button', { name: 'Last touched 1:06:40' }));
  expect(h.naps.goBack).toHaveBeenCalledWith((ASK as { ways: unknown[] }).ways[1]);
});

it('then offers Undo; ✕ takes it away', async () => {
  napOffer.set({ kind: 'went', ms: 4_000_000 });
  render(NapBar);
  expect(screen.getByRole('status')).toHaveTextContent('Back at 1:06:40');
  await fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
  expect(h.naps.undo).toHaveBeenCalledOnce();
  await fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
  expect(h.naps.dismiss).toHaveBeenCalledOnce();
});

it('waits while the "Moved" bar is there', async () => {
  napOffer.set(ASK);
  positionMove.set({ bookId: 'b' } as PositionMove);
  render(NapBar);
  expect(document.querySelector('.nap-bar')).toBeNull();
  positionMove.set(null);
  await tick();
  expect(document.querySelector('.nap-bar')).not.toBeNull();
});

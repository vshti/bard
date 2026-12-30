// @vitest-environment jsdom
/**
 * Plan 1.3 Task 3: BookProgress and ChapterProgress components.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { straight } from '../fakes/services';
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';

import type { ControllerState } from '../../src/ui/stores/app';
import { controllerState, indexEntries } from '../../src/ui/stores/app';
import BookProgress from '../../src/ui/components/player/BookProgress.svelte';
import ChapterProgress from '../../src/ui/components/player/ChapterProgress.svelte';

// ---------------------------------------------------------------- fake context

const h = vi.hoisted(() => ({ ctx: null as unknown }));

vi.mock('../../src/ui/stores/app', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/ui/stores/app')>();
  return { ...actual, getAppContext: () => h.ctx };
});

// ---------------------------------------------------------------- helpers

function makeCtx(seekBook = vi.fn(async () => {})) {
  return { controller: { seekBook }, jumps: straight };
}

const CHAPTERS = [
  { startMs: 0, title: 'Chapter 1' },
  { startMs: 300_000, title: 'Chapter 2' },
  { startMs: 600_000, title: 'Chapter 3' },
];

function setState(partial: Partial<ControllerState> = {}): ControllerState {
  return {
    bookId: 'test-book',
    bookMs: 150_000, // 2:30
    totalMs: 900_000, // 15:00
    chapterIndex: 0,
    playing: true,
    speed: 1,
    sleepRemainingMs: null,
    awaitingDecision: false,
    ...partial,
  };
}

describe('when it ends', () => {
  const at = (h: number, m: number) => vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: new Date(2026, 11, 30, h, m, 0) });
  const middle = () => document.querySelector('.bp-mid, .cp-mid')!.textContent;
  afterEach(() => vi.useRealTimers());

  it('goes by the speed, for the book and for the chapter', () => {
    at(23, 30);
    controllerState.set(setState({ speed: 1.25 }));
    render(BookProgress);
    expect(middle()).toBe('Book · 17% · ends 11:40 PM');
    cleanup();
    render(ChapterProgress);
    expect(middle()).toBe('Chapter · ends 11:32 PM');
  });

  it('moves on with the clock in a pause', async () => {
    at(9, 0);
    controllerState.set(setState({ playing: false }));
    render(BookProgress);
    expect(middle()).toBe('Book · 17% · ends 9:12 AM');
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(middle()).toBe('Book · 17% · ends 9:14 AM');
  });

  it('is left out when that is most of a day away, and at the end', () => {
    at(9, 0);
    controllerState.set(setState({ totalMs: 30 * 3_600_000 }));
    render(BookProgress);
    expect(middle()).toBe('Book · 0%');
    cleanup();
    controllerState.set(setState({ bookMs: 900_000 }));
    render(BookProgress);
    expect(middle()).toBe('Book · 100%');
  });
});

// ---------------------------------------------------------------- setup

beforeEach(() => {
  h.ctx = makeCtx();
  controllerState.set(setState());
  indexEntries.set({
    'test-book': {
      bookId: 'test-book',
      partsKey: 'k',
      meta: { title: 'Test Book' },
      parts: [{ fileId: 'f1', durationMs: 900_000 }],
      chapters: CHAPTERS,
    },
  });
});

afterEach(() => {
  cleanup();
  h.ctx = null;
  controllerState.set(null);
  indexEntries.set({});
});

// ---------------------------------------------------------------- BookProgress

describe('BookProgress', () => {
  it('shows elapsed, percent and left', () => {
    render(BookProgress);
    // bookMs=150000 → "2:30", totalMs=900000 → 16.67% ≈ 17%, left=750000 → "12:30"
    expect(screen.getByText('2:30')).toBeInTheDocument();
    expect(screen.getByText(/Book · \d+%/)).toBeInTheDocument();
    expect(screen.getByText('−12:30')).toBeInTheDocument();
  });

  it('has an accessible range input named "Book position"', () => {
    render(BookProgress);
    const slider = screen.getByRole('slider', { name: 'Book position' });
    expect(slider).toBeInTheDocument();
    expect(slider.tagName).toBe('INPUT');
  });

  it('releasing the book slider seeks the controller to that point', async () => {
    const seekBook = vi.fn(async () => {});
    h.ctx = makeCtx(seekBook);
    render(BookProgress);
    const slider = screen.getByRole('slider', { name: 'Book position' }) as HTMLInputElement;
    // Drag to 50% → bookMsAt(0.5, 900000) = 450000
    await fireEvent.input(slider, { target: { value: '0.5' } });
    await fireEvent.change(slider);
    expect(seekBook).toHaveBeenCalledWith(450_000);
  });

  it('shows the dragged value on input without seeking', async () => {
    const seekBook = vi.fn(async () => {});
    h.ctx = makeCtx(seekBook);
    render(BookProgress);
    const slider = screen.getByRole('slider', { name: 'Book position' }) as HTMLInputElement;
    // Input to 75% → elapsed should show 11:15 (0.75 * 900000 = 675000)
    await fireEvent.input(slider, { target: { value: '0.75' } });
    expect(screen.getByText('11:15')).toBeInTheDocument();
    // No seek yet
    expect(seekBook).not.toHaveBeenCalled();
  });

  it('fires onDragStart and onDragEnd', async () => {
    const onDragStart = vi.fn();
    const onDragEnd = vi.fn();
    render(BookProgress, { props: { onDragStart, onDragEnd } });
    const slider = screen.getByRole('slider', { name: 'Book position' }) as HTMLInputElement;
    await fireEvent.pointerDown(slider);
    expect(onDragStart).toHaveBeenCalledOnce();
    await fireEvent.pointerUp(slider);
    expect(onDragEnd).toHaveBeenCalledOnce();
  });

  it('renders chapter ticks', () => {
    const { container } = render(BookProgress);
    // 3 chapters → 2 ticks (at 1/3 and 2/3)
    const ticks = container.querySelectorAll('.bp-tick');
    expect(ticks.length).toBe(2);
  });
});

// ---------------------------------------------------------------- ChapterProgress

describe('ChapterProgress', () => {
  it('shows elapsed, "Chapter" label and remaining', () => {
    render(ChapterProgress);
    // chapterIndex=0 → chStart=0, chEnd=300000; bookMs=150000
    // elapsed = 150000 → "2:30", remaining = 150000 → "−2:30"
    expect(screen.getByText('2:30')).toBeInTheDocument();
    expect(screen.getByText('Chapter')).toBeInTheDocument();
    expect(screen.getByText('−2:30')).toBeInTheDocument();
  });

  it('has an accessible range input', () => {
    render(ChapterProgress);
    const slider = screen.getByRole('slider');
    expect(slider).toBeInTheDocument();
  });

  it('fires onDragStart and onDragEnd', async () => {
    const onDragStart = vi.fn();
    const onDragEnd = vi.fn();
    render(ChapterProgress, { props: { onDragStart, onDragEnd } });
    const slider = screen.getByRole('slider') as HTMLInputElement;
    await fireEvent.pointerDown(slider);
    expect(onDragStart).toHaveBeenCalledOnce();
    await fireEvent.pointerUp(slider);
    expect(onDragEnd).toHaveBeenCalledOnce();
  });
});

// ---------------------------------------------------------------- both

describe.each([
  ['BookProgress', BookProgress, '0.5', '7:30', '0.167'],
  ['ChapterProgress', ChapterProgress, '200000', '3:20', '150000'],
] as const)('%s let go', (_, Bar, to, shown, live) => {
  async function dragged(props = {}) {
    const seekBook = vi.fn(async () => {});
    h.ctx = makeCtx(seekBook);
    const view = render(Bar, { props });
    const slider = screen.getByRole<HTMLInputElement>('slider');
    await fireEvent.input(slider, { target: { value: to } });
    return { ...view, slider, seekBook };
  }

  it.each(['pointerUp', 'pointerCancel', 'blur'] as const)('by %s without a change, the time goes on', async (how) => {
    const { slider, seekBook } = await dragged();
    expect(screen.getByText(shown)).toBeInTheDocument();
    await fireEvent[how](slider);
    await vi.waitFor(() => expect(screen.getByText('2:30')).toBeInTheDocument());
    expect(seekBook).not.toHaveBeenCalled();
  });

  it('a change right after the release still seeks', async () => {
    const { slider, seekBook } = await dragged();
    slider.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
    await Promise.resolve();
    slider.dispatchEvent(new Event('change', { bubbles: true }));
    expect(seekBook).toHaveBeenCalledTimes(1);
  });

  it('a cancelled touch is the end of the drag too', async () => {
    const onDragEnd = vi.fn();
    const { slider } = await dragged({ onDragEnd });
    await fireEvent.pointerCancel(slider);
    expect(onDragEnd).toHaveBeenCalledOnce();
  });

  it('locked, it moves nothing and shows where the book is', async () => {
    const { slider, seekBook, rerender } = await dragged();
    await rerender({ locked: true });
    expect(screen.getByText('2:30')).toBeInTheDocument(); // the drag is over
    await fireEvent.input(slider, { target: { value: to } });
    await fireEvent.change(slider);
    expect(seekBook).not.toHaveBeenCalled();
    expect(screen.getByText('2:30')).toBeInTheDocument();
    expect(Number(slider.value)).toBeCloseTo(Number(live), 2);
  });
});

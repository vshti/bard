// @vitest-environment jsdom
/**
 * Plan 1.3 Task 3: BookProgress and ChapterProgress components.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
  return { controller: { seekBook } };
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
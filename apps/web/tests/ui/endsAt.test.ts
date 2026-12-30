// @vitest-environment jsdom
/** On an e-ink screen the end stays where it was drawn: the time left there is as old as the drawing. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { controllerState } from '../../src/ui/stores/app';
import { setEInk } from '../../src/ui/stores/eInk';
import { createEndsAt } from '../../src/ui/stores/endsAt';

beforeEach(() => vi.useFakeTimers({ now: new Date(2026, 11, 30, 23, 0, 30) }));
afterEach(() => {
  vi.useRealTimers();
  setEInk(false);
  controllerState.set(null as never);
});

it('does not move while the place that is drawn stays the same', () => {
  setEInk(true);
  controllerState.set({ bookId: 'b', bookMs: 0, totalMs: 600_000, playing: true, speed: 1, chapterIndex: 0, sleepRemainingMs: null, awaitingDecision: false });
  const endsAt = createEndsAt();
  const seen: string[] = [];
  const stop = endsAt.subscribe((at) => seen.push(at(600_000)));
  vi.advanceTimersByTime(50_000);
  stop();
  expect(seen.length).toBeGreaterThan(1);
  expect(new Set(seen).size).toBe(1);
});

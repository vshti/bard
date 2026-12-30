/** Plan 6.3: a sentence once more. The book is paused, and nobody moves it. */
import { get, writable } from 'svelte/store';
import { beforeEach, expect, it, vi } from 'vitest';
import { createSayAgain, type SayAgain } from '../../src/app/sayAgain';
import type { ControllerState } from '../../src/core/player/controller';
import type { Sentence } from '../../src/core/reading/narration';
import type { Clip } from '../../src/platform/types';

const s = (index: number, file = 0) => ({ index, file, beginMs: index * 1000, endMs: index * 1000 + 900 }) as Sentence;
const state = writable<ControllerState | null>(null);
const shows = (over: Partial<ControllerState>) => state.update((was) => ({ ...was!, ...over }));
let played: Clip[];
let ends: { over(): void; fail(): void };
let controller: { session: unknown; isStarting: boolean; pausePlaying: ReturnType<typeof vi.fn>; canSetVolume: boolean; volume: number };
let again: SayAgain;
const clips = {
  play: vi.fn((c: Clip) => {
    played.push(c);
    return new Promise<void>((over, fail) => (ends = { over, fail: () => fail(new Error('no')) }));
  }),
  stop: vi.fn(() => ends.over()),
};

beforeEach(() => {
  vi.clearAllMocks();
  played = [];
  state.set({ bookId: 'b', playing: false, speed: 1.5 } as ControllerState);
  // Any other call on it would fail: nothing here may move the book.
  controller = {
    session: { sources: [{ fileId: 'one', url: '/one' }, { fileId: 'two', url: '/two' }] },
    isStarting: false,
    pausePlaying: vi.fn(async () => shows({ playing: false })),
    canSetVolume: true,
    volume: 0.4,
  };
  again = createSayAgain({ controller: controller as never, state, clips });
});

it('plays that sentence of a paused book, and says which', async () => {
  const run = again.say(s(7, 1));
  expect(get(again.saying)).toBe(7);
  expect(played).toEqual([{ source: { fileId: 'two', url: '/two' }, beginMs: 7000, endMs: 7900, rate: 1.5, volume: 0.4 }]);
  expect(controller.pausePlaying).not.toHaveBeenCalled();
  ends.over();
  await run;
  expect(get(again.saying)).toBeNull();
});

it.each(['playing', 'starting'])('a book that is %s is paused first, and stays paused', async (how) => {
  if (how === 'playing') shows({ playing: true });
  else controller.isStarting = true;
  const run = again.say(s(1));
  expect(controller.pausePlaying.mock.invocationCallOrder[0]).toBeLessThan(clips.play.mock.invocationCallOrder[0]!);
  ends.over();
  await run;
  expect(controller.pausePlaying).toHaveBeenCalledTimes(1);
  expect(get(state)!.playing).toBe(false);
});

it('ends when the book plays again, and when another one comes', async () => {
  void again.say(s(1));
  shows({ playing: true });
  expect(clips.stop).toHaveBeenCalledTimes(1);
  expect(get(again.saying)).toBeNull();
  shows({ playing: false });
  void again.say(s(2));
  shows({ bookId: 'other' });
  expect(clips.stop).toHaveBeenCalledTimes(2);
});

it('the next tap takes over, and a failure is told only for the last one', async () => {
  const first = again.say(s(1));
  const { fail } = ends;
  const second = again.say(s(2));
  fail();
  await first;
  expect(get(again.saying)).toBe(2);
  ends.fail();
  await expect(second).rejects.toThrow();
  expect(get(again.saying)).toBeNull();
});

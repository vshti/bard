import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createBookSound } from '../../src/app/bookSound';
import type { BookSounds, OwnSound } from '../../src/core/library/bookSound';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void (vi.useRealTimers(), vi.restoreAllMocks()));

function made() {
  let tell: (all: BookSounds) => void = () => {};
  const writes: Array<{ choices: OwnSound; done(): void; fail(): void }> = [];
  const shown: Array<OwnSound | undefined> = [];
  const send = vi.fn();
  const sound = createBookSound({
    store: {
      load: async () => {},
      watch: (fn) => ((tell = fn), () => {}),
      change: (_id, choices) => new Promise<void>((done, fail) => void writes.push({ choices, done, fail: () => fail(new Error('full')) })),
    },
    onChange: (all) => void shown.push(all.b),
    send,
  });
  const stored = (own: OwnSound): void => tell({ schemaVersion: 1, books: { b: Object.fromEntries(Object.entries(own).map(([f, to]) => [f, { at: '2026-01-01T00:00:00.000Z', to }])) } });
  return { sound, writes, shown, send, stored };
}

test('a book has one speed until one is chosen on its page; that keeps the other as it was', () => {
  const { sound, shown } = made();
  sound.chooseSpeed('b', 1.5, 1);
  expect([shown, sound.speedOf('b')]).toEqual([[], null]);
  sound.readAlong('b');
  expect(sound.speedOf('b')).toBeNull();
  sound.chooseSpeed('b', 1.2, 1.5);
  expect(sound.speedOf('b')).toBe(1.2);
  sound.readAlong(null);
  expect(sound.speedOf('b')).toBe(1.5);
  sound.chooseSpeed('b', 2, 1.5);
  expect(sound.speedOf('b')).toBe(2);
  sound.readAlong('b');
  expect(sound.speedOf('b')).toBe(1.2);
});

test('a dragged slider: the last place counts at once, the ones between are not written, and Drive hears of it once', async () => {
  const { sound, writes, shown, send, stored } = made();
  sound.readAlong('b');
  for (const rate of [1.1, 1.2, 1.3, 1.4]) sound.chooseSpeed('b', rate, 1);
  expect(writes.map((w) => w.choices)).toEqual([{ along: 1.1, listen: 1 }]);
  stored({ along: 1.1, listen: 1 });
  writes[0]!.done();
  await vi.advanceTimersByTimeAsync(0);
  expect(writes[1]!.choices).toEqual({ along: 1.4 });
  expect(shown.at(-1)).toEqual({ along: 1.4, listen: 1 });
  writes[1]!.done();
  await vi.advanceTimersByTimeAsync(5000);
  expect([writes.length, send.mock.calls.length]).toEqual([2, 1]);
});

test('what can’t be stored counts all the same, and goes with the next choice', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const { sound, writes, shown } = made();
  sound.choose('b', { volumeBoost: true });
  writes[0]!.fail();
  await vi.advanceTimersByTimeAsync(0);
  expect(shown.at(-1)).toEqual({ volumeBoost: true });
  sound.choose('b', { skipSilence: true });
  expect(writes[1]!.choices).toEqual({ volumeBoost: true, skipSilence: true });
});

/** Plan 4.1: the open book is paused because its library folder was removed. Nothing may sound after it, as there are no controls. */
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Book } from '../../../src/core/types';
import { BOOK, Drive, MIN, at, device, real, savedAt, settle } from './placeDevices';

beforeEach(() => {
  vi.useFakeTimers();
  at(0);
});
afterEach(() => vi.useRealTimers());

const FILES = real(['f1', 'f2']);

/** As a browser with a slow stream: `play()` waits for the sound, and a pause makes it reject. */
function slow(d: ReturnType<typeof device>) {
  const { play, pause } = d.player;
  let abort: (() => void) | null = null;
  let sound!: () => void;
  d.player.play = () =>
    new Promise<void>((resolve, reject) => {
      abort = () => reject(new DOMException('interrupted by a call to pause()', 'AbortError'));
      sound = () => {
        if (abort) void play.call(d.player).then(resolve);
      };
    });
  d.player.pause = () => {
    abort?.();
    abort = null;
    pause.call(d.player);
  };
  return { comes: () => sound() };
}

test('a Play whose sound has yet to come is called off, without an error', async () => {
  const d = device(new Drive(), 'phone');
  await d.open(FILES);
  const sound = slow(d);
  const playing = d.controller.togglePlay();
  await settle();
  expect(d.state().playing).toBe(false);
  await d.controller.pausePlaying();
  sound.comes();
  await expect(playing).resolves.toBeUndefined();
  expect(d.state().playing).toBe(false);
});

test('a Play that is still going back a little is called off', async () => {
  const d = device(new Drive(), 'phone');
  await d.open(FILES);
  await d.hear(0, 10);
  at(30); // long enough for a rewind; Drive was asked just now
  await d.controller.recheck();
  let there!: () => void;
  const { seek } = d.player;
  d.player.seek = async (...to: Parameters<typeof seek>) => {
    await new Promise<void>((resolve) => (there = resolve));
    return seek.apply(d.player, to);
  };
  const play = vi.spyOn(d.player, 'play');
  const playing = d.controller.togglePlay();
  await vi.waitFor(() => expect(there).toBeDefined());
  await d.controller.pausePlaying();
  there();
  await playing;
  expect([play.mock.calls.length, d.state().playing]).toEqual([0, false]);
});

test('Play works again afterwards', async () => {
  const d = device(new Drive(), 'phone');
  await d.open(FILES);
  await d.controller.pausePlaying();
  await d.controller.togglePlay();
  expect(d.state().playing).toBe(true);
});

test('while the native part has the place, a pause is asked for whatever shows', async () => {
  const d = device(new Drive(), 'phone');
  await d.open(FILES);
  await d.hear(0, 10);
  await d.controller.detach();
  d.controller.listen();
  await d.controller.pausePlaying();
  await d.player.play(); // it played natively all along, and nobody knew here
  const live = { fileIds: ['f1', 'f2'], partIndex: 0, offsetMs: 10 * MIN, playing: true, speed: 1, finished: false, sleep: null, pausedAtMs: null, lookedAtMs: null };
  await d.controller.attach({ id: BOOK, title: BOOK } as Book, FILES, live);
  await settle();
  expect([d.state().playing, d.player.state]).toEqual([false, 'paused']);
});

test('a tapped book that still asks Drive for its place does not play after it', async () => {
  const d = device(new Drive(), 'phone');
  await d.open(FILES);
  vi.spyOn(d.sync, 'lookFailed').mockReturnValue(true);
  let answer!: () => void;
  vi.spyOn(d.controller, 'recheck').mockReturnValue(new Promise<void>((resolve) => (answer = resolve)));
  const play = vi.spyOn(d.player, 'play');
  const opened = d.controller.playOpened(BOOK);
  await settle();
  expect(answer).toBeDefined();
  await d.controller.pausePlaying();
  answer();
  await opened;
  await settle();
  expect([play.mock.calls.length, d.state().playing]).toEqual([0, false]);
});

test('a pause while the next file loads is stored at once, at the last place heard, and counts for the rewind', async () => {
  const d = device(new Drive(), 'phone');
  await d.open(FILES);
  await d.controller.togglePlay();
  d.player.hear(0, 59);
  d.player.emit('loading'); // the next file
  d.player.pause();
  await settle();
  expect(savedAt(d.local())).toBe('f1@59');
  at(30);
  await d.controller.recheck();
  await d.controller.togglePlay();
  expect(d.player.where()).toMatch(/^f1@58\./);
});

test('a book that is only opened is not stored', async () => {
  const d = device(new Drive(), 'phone');
  const save = vi.spyOn(d.sync, 'save');
  await d.open(FILES); // the player says `loading`, then `paused`
  await settle();
  expect(save).not.toHaveBeenCalled();
});

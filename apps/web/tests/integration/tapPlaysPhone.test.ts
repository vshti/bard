// @vitest-environment jsdom
/** On the phone, a tap on a book plays it, unless the listener has been elsewhere since (owner, 2026-12-25). */
import { get } from 'svelte/store';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { controllerState, library, openAndShow } from '../../src/ui/stores/app';
import { Phone, rest, wait } from './androidPhone';
import { BOOK } from './devices';
import { FakeDrive } from './fakeDrive';

const MIN = 60_000;
const OTHER = 'f-wok-file';
let drive: FakeDrive;
let phone: Phone;
const book = (id = BOOK) => get(library).books[id]!;
const state = () => get(controllerState)!;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  vi.setSystemTime(Date.parse('2026-12-24T10:00:00.000Z'));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  location.hash = '#/library';
  drive = new FakeDrive();
  phone = new Phone(drive);
});
afterEach(() => {
  phone.kill();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** The book was heard on screen, up to 10 min. */
async function heard(): Promise<void> {
  await phone.boot();
  await phone.open();
  await phone.toggle();
  phone.player.reach(10 * MIN);
  await rest();
}

test.each([true, false])('tapped while Drive is slow, then locked for an hour (heard meanwhile: %s): coming back starts nothing', async (listens) => {
  const inner = drive.fetch;
  let slow: Promise<void> | null = null;
  Object.defineProperty(drive, 'fetch', {
    value: async (input: RequestInfo | URL, init?: RequestInit) => {
      if (slow && (init?.method ?? 'GET') === 'GET') await slow;
      return inner(input, init);
    },
  });
  await heard();
  await phone.toggle();
  await wait(3_000);
  let answer!: () => void;
  slow = new Promise((resolve) => (answer = resolve));
  const tap = openAndShow(book());
  await rest();
  await phone.leave();
  await wait(20_000);
  slow = null;
  answer();
  await rest();
  if (listens) {
    phone.native.play();
    phone.native.hear(20 * MIN);
    phone.native.stop();
  }
  await wait(60 * MIN);
  await phone.comeBack();
  await wait(5_000);
  await tap;
  expect([state().playing, phone.player.state === 'playing']).toEqual([false, false]);
});

test('paused on the lock screen, and tapped before the place is back: it plays', async () => {
  await heard();
  await phone.leave();
  await wait(16_000);
  phone.native.hear(20 * MIN);
  phone.native.stop();
  await wait(MIN);
  phone.native.latencyMs = 400;
  phone.native.showAgain();
  await wait(100);
  const tap = openAndShow(book());
  await wait(6_000);
  await tap;
  expect([state().playing, phone.player.state, location.hash]).toEqual([true, 'playing', '#/player']);
});

test('the last book is still being opened when another one is tapped: that one is not paused by it', async () => {
  await heard();
  await phone.ctx.index.ensure(phone.ctx.books.rawBook(OTHER)!);
  await phone.toggle();
  await wait(3_000);
  await phone.leave();
  await wait(16_000);
  phone.native.restart();
  await wait(1_000);
  const { sync } = phone.ctx;
  const open = sync.open.bind(sync);
  let answer: (() => void) | undefined;
  sync.open = (async (id: string) => {
    if (id === BOOK) await new Promise<void>((resolve) => (answer = resolve));
    return open(id);
  }) as typeof sync.open;
  await phone.comeBack();
  await wait(1_000);
  expect(answer).toBeDefined();
  const tap = openAndShow(book(OTHER));
  await wait(1_000);
  await tap;
  expect([state().bookId, state().playing]).toEqual([OTHER, true]);
  answer!();
  await wait(1_000);
  expect([state().bookId, state().playing]).toEqual([OTHER, true]);
});

test.each([100, 600, 5_000])('paused on the lock screen until the service ended, and tapped %d ms after unlocking: it plays', async (after) => {
  await heard();
  await phone.leave();
  await wait(16_000);
  phone.native.hear(20 * MIN);
  phone.native.stop();
  await wait(MIN);
  phone.native.restart();
  await wait(1_000);
  phone.native.latencyMs = 400;
  phone.native.showAgain();
  await wait(after);
  const tap = openAndShow(book());
  await wait(8_000);
  await tap;
  expect([state().playing, phone.player.state, state().bookMs >= 19 * MIN]).toEqual([true, 'playing', true]);
});

test('it plays on natively, and is tapped before the place is back: the sound goes on', async () => {
  await heard();
  await phone.leave();
  await wait(16_000);
  phone.native.hear(20 * MIN);
  phone.native.latencyMs = 400;
  phone.player.calls.length = 0;
  phone.native.showAgain();
  await wait(100);
  const tap = openAndShow(book());
  await wait(8_000);
  await tap;
  expect([state().playing, phone.player.state, phone.player.calls]).toEqual([true, 'playing', []]);
});

/** A tap on a book in the library plays it (owner, 2026-12-25): from its place, once that is known, and nothing else. */
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Book } from '../../../src/core/types';
import type { PendingOpenResult } from '../../../src/core/player/controller';
import { BOOK, Drive, MIN, at, device, real, savedAt, settle } from './placeDevices';

beforeEach(() => {
  vi.useFakeTimers();
  at(0);
});
afterEach(() => vi.useRealTimers());

const FILES = real(['f1', 'f2']);
const END = 120 * MIN;

/** The iPad was heard up to f1@40, after this device's f1@10. */
async function heardElsewhere(follow: boolean) {
  const drive = new Drive();
  const phone = device(drive, 'phone', { follow });
  await phone.open(FILES);
  await phone.hear(0, 10);
  at(5);
  const ipad = device(drive, 'ipad');
  await ipad.open(FILES);
  await ipad.hear(0, 40);
  await settle();
  at(10);
  return { drive, phone };
}

test('it plays from the place of the book', async () => {
  const d = device(new Drive(), 'phone');
  await d.open(FILES);
  await d.controller.playOpened(BOOK);
  expect([d.state().playing, d.player.where()]).toEqual([true, 'f1@0']);
});

test('it plays from where another device was heard last', async () => {
  const { phone } = await heardElsewhere(true);
  await phone.open(FILES);
  await phone.controller.playOpened(BOOK);
  expect(phone.state().playing).toBe(true);
  expect(phone.player.where()).toMatch(/^f1@(39\.|40)/); // some seconds back, after a pause
});

test('a question about the place is answered first, and then it plays from there', async () => {
  const { phone } = await heardElsewhere(false);
  await phone.open(FILES);
  await phone.controller.playOpened(BOOK);
  const asked = phone.asked()!;
  expect([asked.kind, phone.state().playing]).toEqual(['other-device', false]);
  if (asked.kind !== 'other-device') return;
  await phone.answer(asked.remote);
  await settle();
  expect(phone.state().playing).toBe(true);
  expect(phone.player.where()).toMatch(/^f1@(39\.|40)/);
});

test('an answer plays nothing when the question came by itself', async () => {
  const { phone } = await heardElsewhere(false);
  await phone.open(FILES);
  const asked = phone.asked()!;
  if (asked.kind !== 'other-device') throw new Error(asked.kind);
  await phone.answer(asked.remote);
  await settle();
  expect(phone.state().playing).toBe(false);
});

test('a question of a book that was tapped before does not play the next one', async () => {
  const { phone } = await heardElsewhere(false);
  await phone.open(FILES);
  await phone.controller.playOpened(BOOK);
  await phone.controller.open({ id: 'book-2', title: 'B' } as Book, { ...real(['g1']), bookId: 'book-2' });
  await settle();
  await phone.controller.playOpened(BOOK);
  expect([phone.state().bookId, phone.state().playing]).toEqual(['book-2', false]);
});

test('one that plays is not stopped', async () => {
  const d = device(new Drive(), 'phone');
  await d.open(FILES);
  await d.controller.togglePlay();
  await d.controller.playOpened(BOOK);
  expect(d.state().playing).toBe(true);
});

test('at its very end it stays there: the last file would begin anew, and that would be its place', async () => {
  const drive = new Drive();
  const d = device(drive, 'phone');
  await d.open(FILES);
  await d.controller.seekBook(END);
  await d.controller.playOpened(BOOK);
  expect([d.state().playing, d.state().bookMs]).toEqual([false, END]);
});

test('a book marked as finished, but heard again since, plays', async () => {
  const d = device(new Drive(), 'phone');
  await d.open(FILES);
  await d.hear(0, 10);
  await d.controller.markFinished(true);
  await d.open(FILES);
  await d.controller.playOpened(BOOK);
  expect([d.state().playing, savedAt(d.local())]).toEqual([true, 'f1@10']);
});

test('a browser that wants another tap gets one: the book is open, and Play works', async () => {
  const d = device(new Drive(), 'phone');
  await d.open(FILES);
  d.player.refuse = true;
  await d.controller.playOpened(BOOK);
  expect([d.state().playing, d.state().awaitingDecision]).toEqual([false, false]);
  d.player.refuse = false;
  await d.controller.togglePlay();
  expect(d.state().playing).toBe(true);
});

test('a question that a look has settled leaves nothing behind: a later answer plays nothing', async () => {
  const { drive, phone } = await heardElsewhere(false);
  const theirs = drive.record();
  await phone.open(FILES);
  await phone.controller.playOpened(BOOK);
  expect(phone.asked()).not.toBeNull();
  await drive.put(`progress/${BOOK}.json`, JSON.stringify(phone.local()));
  await phone.controller.recheck();
  await settle();
  expect(phone.asked()).toBeNull();
  at(300);
  const now = new Date().toISOString();
  await drive.put(`progress/${BOOK}.json`, JSON.stringify({ ...theirs, partOffsetMs: 50 * MIN, bookPositionMs: 50 * MIN, listenedAt: now, updatedAt: now }));
  await phone.controller.requestDecision((await phone.sync.open(BOOK)) as PendingOpenResult);
  await settle();
  const asked = phone.asked()!;
  if (asked.kind !== 'other-device') throw new Error(asked.kind);
  await phone.answer(asked.remote);
  await settle();
  expect([phone.state().bookMs, phone.state().playing]).toEqual([50 * MIN, false]);
});

test('beyond a length that was guessed too short there is more to hear, so it plays', async () => {
  const d = device(new Drive(), 'phone');
  const guessed = { ...FILES, unread: true };
  await d.open(guessed);
  await d.controller.seekBook(70 * MIN);
  await d.hear(1, 75);
  await d.open(guessed);
  await d.controller.playOpened(BOOK);
  expect([d.state().playing, d.player.where()]).toEqual([true, 'f2@75']);
});

test('a place whose file is missing is only shown: the first sound at about the same place would replace it', async () => {
  const drive = new Drive();
  const ipad = device(drive, 'ipad');
  await ipad.open(real(['f1', 'f2', 'f3']));
  await ipad.hear(2, 10);
  await settle();
  at(5);
  const d = device(drive, 'phone', { lookAgain: async () => null });
  await d.open(FILES);
  await d.controller.playOpened(BOOK);
  await settle();
  expect([d.state().playing, d.moved()?.missing, savedAt(drive.record())]).toEqual([false, 'unknown', 'f3@10']);
  await d.controller.togglePlay();
  expect(d.state().playing).toBe(true);
});

// Owner, 2026-12-26: "Play anyway", as for the listener's own Play.
test.each([true, false])('without a network it plays from the place on this device (following: %s)', async (follow) => {
  const { drive, phone } = await heardElsewhere(follow);
  phone.net.offline = true;
  await phone.open(FILES);
  const tapped = phone.controller.playOpened(BOOK);
  await vi.advanceTimersByTimeAsync(3_000);
  await tapped;
  expect([phone.state().playing, savedAt(drive.record())]).toEqual([true, 'f1@40']);
  expect(phone.player.where()).toMatch(/^f1@9\.96/); // 2 s back after a pause
});

test('when Drive gives no answer at all, the tap waits for one look, not for two', async () => {
  const { phone } = await heardElsewhere(true);
  phone.net.offline = true;
  await phone.open(FILES);
  phone.sync.open = () => new Promise(() => {});
  void phone.controller.playOpened(BOOK);
  await vi.advanceTimersByTimeAsync(2_500);
  expect(phone.state().playing).toBe(true);
});

test('a device that knows it is offline plays at once', async () => {
  const { phone } = await heardElsewhere(true);
  phone.net.offline = true;
  await phone.open(FILES);
  phone.sync.open = () => new Promise(() => {});
  vi.stubGlobal('navigator', { onLine: false });
  try {
    await phone.controller.playOpened(BOOK);
    expect(phone.state().playing).toBe(true);
  } finally {
    vi.unstubAllGlobals();
  }
});

test('when Drive answers at the second try, it plays from the newer place', async () => {
  const { phone } = await heardElsewhere(true);
  phone.net.offline = true;
  await phone.open(FILES);
  phone.net.offline = false;
  const tapped = phone.controller.playOpened(BOOK);
  await vi.advanceTimersByTimeAsync(10_000);
  await tapped;
  expect(phone.state().playing).toBe(true);
  expect(phone.player.where()).toMatch(/^f1@(39\.|40)/);
});

test('a book whose length nobody knows is not at its end', async () => {
  const d = device(new Drive(), 'phone');
  const unknown = { ...real(['f1']), unread: true };
  unknown.parts = unknown.parts.map((part) => ({ ...part, durationMs: 0 }));
  await d.open(unknown);
  await d.controller.playOpened(BOOK);
  expect(d.state().playing).toBe(true);
});

test('beyond a length that was guessed too short, a book that was heard out stays at its end', async () => {
  const d = device(new Drive(), 'phone');
  const guessed = { ...FILES, unread: true };
  await d.open(guessed);
  await d.controller.seekBook(70 * MIN);
  await d.hear(1, 75);
  await d.controller.togglePlay();
  d.player.emit('ended');
  await settle();
  await d.open(guessed);
  await d.controller.playOpened(BOOK);
  expect(d.state().playing).toBe(false);
});

test('what the listener does while Drive is asked again counts: a pause stays a pause', async () => {
  const phone = device(new Drive(), 'phone', { follow: false });
  await phone.open(FILES);
  await phone.hear(0, 10);
  await settle();
  phone.net.offline = true;
  await phone.open(FILES);
  phone.net.offline = false;
  const open = phone.sync.open.bind(phone.sync);
  phone.sync.open = async (id) => {
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    return open(id);
  };
  const tapped = phone.controller.playOpened(BOOK);
  await vi.advanceTimersByTimeAsync(200);
  await phone.controller.togglePlay();
  expect(phone.state().playing).toBe(true);
  await phone.controller.togglePlay();
  await vi.advanceTimersByTimeAsync(10_000);
  await tapped;
  expect(phone.state().playing).toBe(false);
});

/** A new book is open, and Play began while Drive was still asked. */
async function playsBeforeTheAnswer() {
  const drive = new Drive();
  const d = device(drive, 'phone');
  await d.open(FILES);
  await settle();
  const ask = d.sync.open.bind(d.sync);
  let answer!: () => void;
  const asked = new Promise<void>((resolve) => (answer = resolve));
  d.sync.open = async (id) => {
    await asked;
    return ask(id);
  };
  const looked = d.controller.recheck();
  const tapped = d.controller.togglePlay();
  await vi.advanceTimersByTimeAsync(2_500);
  await tapped;
  expect(d.state().playing).toBe(true);
  return { d, drive, looked, answer };
}

test('a new book has no place before anything of it was heard, though Drive answers after the sound began', async () => {
  const { d, drive, looked, answer } = await playsBeforeTheAnswer();
  answer();
  await looked;
  await vi.advanceTimersByTimeAsync(3_000);
  expect([d.local(), drive.files.size]).toEqual([undefined, 0]);
  d.player.hear(0, 1);
  d.player.pause();
  await settle();
  expect(savedAt(d.local())).toBe('f1@1');
});

test('what was heard before Drive answered is stored with the answer', async () => {
  const { d, looked, answer } = await playsBeforeTheAnswer();
  d.player.hear(0, 1);
  answer();
  await looked;
  await settle();
  expect(savedAt(d.local())).toBe('f1@1');
});

test('a new book that is opened and started has no place before it is heard, nor when it is paused while it still loads', async () => {
  const d = device(new Drive(), 'phone');
  await d.open(FILES); // `loading`, then `paused`
  await d.controller.togglePlay();
  await settle();
  expect(d.local()).toBeUndefined();
  d.player.emit('loading');
  d.player.emit('paused');
  await settle();
  expect([d.state().playing, d.local()]).toEqual([false, undefined]);
});

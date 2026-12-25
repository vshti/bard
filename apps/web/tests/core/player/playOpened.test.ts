/** A tap on a book in the library plays it (owner, 2026-12-25): from its place, once that is known, and nothing else. */
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Book } from '../../../src/core/types';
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

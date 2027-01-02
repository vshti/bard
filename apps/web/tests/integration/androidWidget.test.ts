// @vitest-environment jsdom
/** Plan 3.3: a tap on Android's widget, in the real app over a scripted phone. */
import { get } from 'svelte/store';
import { cleanup, render } from '@testing-library/svelte';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import App from '../../src/App.svelte';
import { playerLayer } from '../../src/ui/playerLayer';
import { controllerState, library, openAndShow, openResult } from '../../src/ui/stores/app';
import { Phone, rest, wait } from './androidPhone';
import { BOOK, remoteRecord } from './devices';
import { FakeDrive } from './fakeDrive';

const MIN = 60_000;
const OTHER = 'f-wok-file';
let phone: Phone;
const { phase } = playerLayer;
const state = () => get(controllerState)!;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  vi.setSystemTime(Date.parse('2026-12-24T10:00:00.000Z'));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  window.matchMedia = ((q: string) => ({ matches: q.includes('reduced-motion'), media: q, addEventListener() {}, removeEventListener() {} })) as never;
  window.scrollTo = () => {};
  location.hash = '#/library';
  phone = new Phone(new FakeDrive());
});
afterEach(() => {
  cleanup();
  phone.kill();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function show(): Promise<void> {
  render(App);
  await rest();
}

test('the book that is open comes up, and plays on', async () => {
  await phone.boot();
  await show();
  await phone.open();
  await phone.toggle();
  phone.page.tapWidget(BOOK);
  await wait(1_000);
  expect([location.hash, get(phase), state().playing]).toEqual(['#/player', 'open', true]);
});

/** Drive may take its time to answer, and there is nothing to ask it. */
test('the open book in a pause comes up without being opened again', async () => {
  await phone.boot();
  await show();
  await phone.open();
  await wait(1_000);
  const opens = vi.spyOn(phone.ctx.controller, 'open');
  phone.requests.length = 0;
  phone.page.tapWidget(BOOK);
  await wait(1_000);
  expect([location.hash, get(phase), state().playing]).toEqual(['#/player', 'open', false]);
  expect(opens).not.toHaveBeenCalled();
  expect(phone.requests).toEqual([]);
});

// ---- the later of two taps wins (C1 in `compose.ts`)

test('a tap on another book after the one on the widget wins, though the place is not back yet', async () => {
  await phone.boot();
  await show();
  await phone.open(OTHER);
  await phone.toggle();
  await phone.leave();
  await wait(16_000);
  phone.native.latencyMs = 400;
  await phone.comeBack();
  let back = false;
  void phone.ctx.handover!.ready().then(() => (back = true));
  phone.page.tapWidget(BOOK);
  await rest();
  expect(back).toBe(false);
  void openAndShow(get(library).books[OTHER]!, { plays: false });
  await wait(10_000);
  expect([location.hash, state().bookId]).toEqual(['#/player', OTHER]);
});

test('a tap on the widget wins over an earlier one on a book that is still being read', async () => {
  await phone.boot();
  await show();
  await phone.open();
  const { index } = phone.ctx;
  const ensure = index.ensure.bind(index);
  let read!: () => void;
  const reading = new Promise<void>((resolve) => (read = resolve));
  vi.spyOn(index, 'ensure').mockImplementation(async (book) => {
    if (book.id === OTHER) await reading;
    return ensure(book);
  });
  void openAndShow(get(library).books[OTHER]!);
  await rest();
  phone.page.tapWidget(BOOK);
  await wait(1_000);
  expect([location.hash, state().bookId]).toEqual(['#/player', BOOK]);
  read();
  await wait(5_000);
  expect([location.hash, state().bookId, state().playing]).toEqual(['#/player', BOOK, false]);
});

/** The controller has begun with the other book, and still shows this one. */
test('a tap on the widget wins over an earlier one on a book that is about to take its place', async () => {
  await phone.boot();
  await show();
  await phone.open();
  const { player } = phone.ctx.controller as unknown as { player: { pause(): Promise<void> } };
  let paused!: () => void;
  vi.spyOn(player, 'pause').mockImplementationOnce(() => new Promise<void>((resolve) => (paused = resolve)));
  void openAndShow(get(library).books[OTHER]!);
  await rest();
  expect([paused !== undefined, state().bookId]).toEqual([true, BOOK]);
  phone.page.tapWidget(BOOK);
  await wait(1_000);
  paused();
  await wait(5_000);
  expect([location.hash, state().bookId, state().playing]).toEqual(['#/player', BOOK, false]);
});

// ---- which place?

/** Another device went on from here while native did too, so Bard has to ask. */
async function asked(): Promise<number[]> {
  const { drive, native } = phone;
  await phone.boot();
  await show();
  await phone.open();
  await phone.toggle();
  phone.player.reach(10 * MIN);
  await rest();
  await phone.toggle();
  await phone.leave();
  const at = new Date().toISOString();
  const place = { partOffsetMs: 40 * MIN, bookPositionMs: 40 * MIN, listenedAt: at, updatedAt: at };
  drive.writeAppData(`progress/${BOOK}.json`, JSON.stringify({ ...remoteRecord(drive)!, ...place, deviceId: 'ipad', deviceName: 'iPad' }));
  native.play();
  native.hear(12 * MIN);
  native.stop();
  native.moved = { from: { ...native.kept!, partOffsetMs: 10 * MIN, bookPositionMs: 10 * MIN }, toMs: 11 * MIN, deviceName: 'iPad' };
  await phone.comeBack();
  await wait(6_000);
  return places();
}
function places(): number[] {
  const question = get(openResult);
  const all = !question ? [] : question.kind === 'conflict' ? question.entries : [question.local!, question.remote];
  return all.map((place) => place.partOffsetMs / MIN).sort();
}

test.each([true, false])('a tap while Bard asks for the place leaves the question (with a connection: %s)', async (online) => {
  expect(await asked()).toEqual([12, 40]);
  if (!online) vi.spyOn(phone.drive, 'fetch').mockRejectedValue(new TypeError('offline'));
  phone.page.tapWidget(BOOK);
  await wait(30_000);
  expect([location.hash, places()]).toEqual(['#/player', [12, 40]]);
  expect([state().bookId, state().awaitingDecision, state().playing]).toEqual([BOOK, true, false]);
});

test('a book that is not open is opened, and stays paused', async () => {
  await phone.boot();
  await show();
  expect(get(controllerState)?.bookId ?? null).toBeNull();
  phone.page.tapWidget(BOOK);
  await wait(1_000);
  expect([location.hash, get(phase), state().bookId, state().playing]).toEqual(['#/player', 'open', BOOK, false]);
});

test('a tap that starts Bard waits until Bard is there, and counts once', async () => {
  await phone.boot();
  phone.page.tapWidget(BOOK);
  await rest();
  await show();
  await wait(1_000);
  expect([location.hash, state().bookId]).toEqual(['#/player', BOOK]);
  location.hash = '#/';
  await wait(1_000);
  cleanup();
  await show();
  await wait(1_000);
  expect(location.hash).toBe('#/');
});

test('a book that is gone leaves Bard where it is', async () => {
  await phone.boot();
  await show();
  phone.page.tapWidget('gone');
  await wait(1_000);
  expect(location.hash).toBe('#/library');
});

// ---- the menu of Bard's icon

test('a book in the menu of the icon opens and plays, also when Bard starts with it', async () => {
  await phone.boot();
  phone.page.tapLastBook(BOOK);
  await show();
  await wait(2_000);
  expect([location.hash, get(phase), state().bookId, state().playing]).toEqual(['#/player', 'open', BOOK, true]);
});

test('a book that somebody asks for by voice plays', async () => {
  await phone.boot();
  await show();
  await wait(1_000);
  phone.page.askFor(BOOK);
  await wait(2_000);
  expect([state().bookId, state().playing]).toEqual([BOOK, true]);
});

test('the phone gets the last books once one was begun', async () => {
  await phone.boot();
  await show();
  await phone.open();
  await phone.toggle();
  await wait(1_000);
  phone.player.reach(MIN);
  await wait(30_000);
  expect(phone.page.lastBooks.map((b) => b.bookId)).toEqual([BOOK]);
});

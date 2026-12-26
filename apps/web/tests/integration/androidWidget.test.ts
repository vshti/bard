// @vitest-environment jsdom
/** Plan 3.3: a tap on Android's widget, in the real app over a scripted phone. */
import { get } from 'svelte/store';
import { cleanup, render } from '@testing-library/svelte';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import App from '../../src/App.svelte';
import { playerLayer } from '../../src/ui/playerLayer';
import { controllerState } from '../../src/ui/stores/app';
import { Phone, rest, wait } from './androidPhone';
import { BOOK } from './devices';
import { FakeDrive } from './fakeDrive';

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
  const opens = vi.spyOn(phone.ctx, 'openBook');
  phone.page.tapWidget(BOOK);
  await wait(1_000);
  expect([location.hash, get(phase), state().playing]).toEqual(['#/player', 'open', false]);
  expect(opens).not.toHaveBeenCalled();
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

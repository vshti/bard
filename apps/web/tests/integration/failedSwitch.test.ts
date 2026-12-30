// @vitest-environment jsdom
/** Plan 3.1, final review I1: on the web too, a tap on a book that can't open yet says why, and loses no place. */
import { get } from 'svelte/store';
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, expect, test } from 'vitest';
import PhoneNotices from '../../src/ui/components/PhoneNotices.svelte';
import type { ProgressRecord } from '../../src/core/sync/records';
import { controllerState, library, openAndShow, resetAppContext } from '../../src/ui/stores/app';
import { Kv } from '../core/player/placeDevices';
import { BOOK, bootDevice, openPlain, type Device } from './devices';
import { FakeDrive } from './fakeDrive';

const MIN = 60_000;
const alerts = (): string[] => screen.queryAllByRole('alert').map((e) => e.textContent!.replace(/\s+/g, ' ').trim());

afterEach(() => {
  cleanup();
  resetAppContext();
});

/** A book is open in a full browser, paused at a place that is not stored yet, and another one is tapped. */
async function refused() {
  location.hash = '#/library';
  const kv = new Kv();
  const app = await bootDevice(new FakeDrive(), { kv, name: 'PC' } as unknown as Device);
  render(PhoneNotices);
  await openPlain(app);
  await app.ctx.controller.seekBook(12 * MIN);
  const { set } = kv;
  kv.set = async (key, v) => {
    if (key.startsWith('progress/')) throw new DOMException('full', 'QuotaExceededError');
    return set(key, v);
  };
  const { [BOOK]: open, 'f-wok-file': other } = get(library).books;
  await openAndShow(other!);
  return {
    app,
    other: other!,
    message: `“${other!.title}” wasn't opened, because your place in “${open!.title}” couldn't be saved. If this device is full, free some space, then try again.`,
    local: () => kv.map.get(`progress/${BOOK}`) as ProgressRecord | undefined,
    works: () => void (kv.set = set),
  };
}
const shown = () => [location.hash, get(controllerState)!.bookId, get(controllerState)!.bookMs];

test('it says why, stays where the listener is, and Try again stores the place and opens the book', async () => {
  const { message, local, works } = await refused();
  expect(alerts()).toEqual([expect.stringContaining(message)]);
  expect(shown()).toEqual(['#/library', BOOK, 12 * MIN]);
  works();
  await fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await expect.poll(() => location.hash).toBe('#/player');
  expect([get(controllerState)!.bookId, local()!.bookPositionMs, alerts()]).toEqual(['f-wok-file', 12 * MIN, []]);
});

test('the message goes when the listener plays the open book', async () => {
  const { app, works } = await refused();
  works();
  await app.ctx.controller.togglePlay();
  app.player.emitState('playing');
  await expect.poll(alerts).toEqual([]);
});

test('without another book too: it says that the place is not saved', async () => {
  location.hash = '#/library';
  const kv = new Kv();
  const app = await bootDevice(new FakeDrive(), { kv, name: 'PC' } as unknown as Device);
  render(PhoneNotices);
  await openPlain(app);
  const { set } = kv;
  kv.set = async (key, v) => {
    if (key.startsWith('progress/')) throw new DOMException('full', 'QuotaExceededError');
    return set(key, v);
  };
  await app.ctx.controller.seekBook(12 * MIN);
  await app.ctx.controller.saveNow().catch(() => {});
  await expect.poll(alerts).toEqual([expect.stringMatching(/^Bard can't save your place on this device/)]);
  kv.set = set;
  await fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await expect.poll(alerts).toEqual([]);
  expect((kv.map.get(`progress/${BOOK}`) as ProgressRecord).bookPositionMs).toBe(12 * MIN);
});

test('a book that fails for another reason is no news here: the player shows it, as before', async () => {
  const { app, other, works } = await refused();
  works();
  await app.ctx.controller.saveNow();
  app.ctx.index.ensure = () => Promise.reject(new TypeError('Failed to fetch'));
  await openAndShow(other);
  expect([location.hash, alerts()]).toEqual(['#/player', []]);
});

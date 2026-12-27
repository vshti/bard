// @vitest-environment jsdom
/** Plan 4.1 Task 7: the folder of the book that plays is removed on the phone, where the native part has the sound. */
import { get } from 'svelte/store';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { controllerState, library } from '../../src/ui/stores/app';
import { ids } from '../fixtures/library-tree';
import { Phone, rest, wait } from './androidPhone';
import { BOOK } from './devices';
import { FakeDrive, MY_DRIVE_ID } from './fakeDrive';

const MIN = 60_000;
let phone: Phone;
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  vi.setSystemTime(Date.parse('2026-12-27T10:00:00.000Z'));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const drive = new FakeDrive();
  drive.addFolder(MY_DRIVE_ID, 'More books', 'f-second');
  phone = new Phone(drive);
  await phone.boot();
  await phone.ctx.services.addLibraryFolder('f-second');
  await phone.open();
  await phone.toggle();
  phone.player.reach(10 * MIN);
  await rest();
  expect(phone.player.state).toBe('playing');
});
afterEach(() => {
  phone.kill();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test('it is paused and its place kept, and it goes on from there once the folder is back', async () => {
  const removing = phone.ctx.services.removeLibraryFolder(ids.root);
  await rest();
  await removing;
  expect([phone.player.state === 'playing', get(controllerState)!.playing, phone.local().bookPositionMs]).toEqual([false, false, 10 * MIN]);
  await phone.ctx.services.addLibraryFolder(ids.root);
  expect(get(library).books[BOOK]).toBeDefined();
  await phone.open();
  expect(get(controllerState)!.bookMs).toBe(10 * MIN);
});

test('while the place is still with the native part, it is paused once that gave it back', async () => {
  await phone.leave();
  await wait(16_000);
  phone.native.hear(12 * MIN);
  phone.native.latencyMs = 400;
  phone.native.showAgain();
  await wait(100);
  const removing = phone.ctx.services.removeLibraryFolder(ids.root);
  await wait(8_000);
  await removing;
  expect([phone.player.state === 'playing', get(controllerState)!.playing]).toEqual([false, false]);
  expect(phone.local().bookPositionMs).toBeGreaterThanOrEqual(12 * MIN);
});

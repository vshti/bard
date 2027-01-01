// @vitest-environment jsdom
/**
 * Plan 3.1 Task 11: the two settings of the phone reach the part that plays whether or not a book is open on the
 * page. The real app over a scripted phone.
 */
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { pauseOnUnplug, resumeAfterCall } from '../../src/ui/stores/playerPrefs';
import { Phone, rest, wait } from './androidPhone';
import { FakeDrive } from './fakeDrive';

const MIN = 60_000;
let phone: Phone;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  vi.setSystemTime(Date.parse('2026-12-24T10:00:00.000Z'));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  pauseOnUnplug.set(false);
  resumeAfterCall.set(true);
  phone = new Phone(new FakeDrive());
  await phone.boot();
});
afterEach(() => {
  phone.kill();
  pauseOnUnplug.set(true);
  resumeAfterCall.set(true);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** A book was listened to with the old setting; Android ended Bard, and it starts again with nothing open. */
async function nothingOpen(): Promise<void> {
  await phone.open();
  await phone.toggle();
  phone.player.reach(10 * MIN);
  await rest();
  await phone.toggle();
  await phone.leave();
  await wait(16_000);
  phone.kill();
  phone.native.restart();
  await phone.boot();
  expect(phone.ctx.controller.currentBookId).toBeNull();
}

test('changed with no book open: the headphones are pulled, and it stops', async () => {
  await nothingOpen();
  const { handoff, handoffs } = phone.native;
  const before = handoffs.length;
  pauseOnUnplug.set(true);
  await rest();
  expect(phone.native.phone).toEqual({ resumeAfterCall: true, pauseOnUnplug: true, shake: true, bedtime: null, lines: false });
  expect([phone.native.handoff, handoffs.length]).toEqual([handoff, before]); // the place was not touched
  await phone.leave();
  await wait(16_000);
  phone.page.press('play');
  phone.native.hear(11 * MIN);
  phone.native.unplug();
  expect(phone.player.state).toBe('paused');
  expect(phone.native.kept!.partOffsetMs).toBe(11 * MIN);
});

test('the start tells them, and only a change tells them again', async () => {
  const told = (): number => phone.page.calls.filter((c) => c === 'setPhone').length;
  expect([phone.native.phone, told()]).toEqual([{ resumeAfterCall: true, pauseOnUnplug: false, shake: true, bedtime: null, lines: false }, 1]);
  resumeAfterCall.set(true);
  await phone.open();
  expect(told()).toBe(1);
  resumeAfterCall.set(false);
  await rest();
  expect([phone.native.phone, told()]).toEqual([{ resumeAfterCall: false, pauseOnUnplug: false, shake: true, bedtime: null, lines: false }, 2]);
});

test('what did not arrive is told again, and the last word counts', async () => {
  phone.page.fails.setPhone = 'disk';
  pauseOnUnplug.set(true);
  await wait(3_000);
  resumeAfterCall.set(false);
  await wait(3_000);
  delete phone.page.fails.setPhone;
  await wait(5_000);
  expect(phone.native.phone).toEqual({ resumeAfterCall: false, pauseOnUnplug: true, shake: true, bedtime: null, lines: false });
});

test('off screen it does not go on trying, but once Bard is back', async () => {
  phone.page.fails.setPhone = 'disk';
  pauseOnUnplug.set(true);
  await rest();
  await phone.leave();
  await wait(5_000);
  const told = phone.page.calls.filter((c) => c === 'setPhone').length;
  await wait(60_000);
  expect(phone.page.calls.filter((c) => c === 'setPhone')).toHaveLength(told);
  delete phone.page.fails.setPhone;
  await phone.comeBack();
  await wait(3_000);
  expect(phone.native.phone!.pauseOnUnplug).toBe(true);
});

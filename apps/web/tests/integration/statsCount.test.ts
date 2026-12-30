// @vitest-environment jsdom
/** Plan 8: what is counted for the statistics, in the whole app and on the phone, where native plays on by itself. */
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Stretch } from '../../src/core/stats/stretch';
import { settings } from '../../src/ui/stores/app';
import { Phone, rest, wait } from './androidPhone';
import { BOOK } from './devices';
import { FakeDrive } from './fakeDrive';

const SECOND = 1000;
let drive: FakeDrive;
let phone: Phone;
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  vi.setSystemTime(Date.parse('2026-12-24T22:00:00.000Z'));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  location.hash = '#/library';
  drive = new FakeDrive();
  phone = new Phone(drive);
  await phone.boot();
  await phone.open();
});
afterEach(() => {
  phone.kill();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const rows = async (): Promise<Stretch[]> => (await phone.ctx.stats.store.all()).logs.flatMap((l) => l.rows);
/** Sound for so many seconds, from where it is. */
async function hears(from: number, secs: number): Promise<void> {
  for (let s = 0; s <= secs; s++) {
    phone.player.reach((from + s) * SECOND);
    await vi.advanceTimersByTimeAsync(s < secs ? SECOND : 0);
  }
  await rest();
}

test('listening is counted, and sent a little after the pause', async () => {
  await phone.toggle();
  await hears(0, 90);
  await phone.toggle();
  await wait(6000);
  const [row, ...more] = await rows();
  expect(more).toEqual([]);
  expect(row).toMatchObject({ book: BOOK, way: 'L', from: 0, speed: 1 });
  expect(row!.to).toBeGreaterThanOrEqual(88);
  expect(row!.secs).toBeGreaterThanOrEqual(85);
  expect(row!.secs).toBeLessThanOrEqual(95);
  const name = `stats/${phone.ctx.sync.deviceId}/2026-12.json`;
  expect(JSON.parse(drive.appData(name)!.text).rows).toHaveLength(1);
});

test('turned off, nothing is', async () => {
  settings.update((s) => ({ ...s, countReading: false }));
  await phone.toggle();
  await hears(0, 30);
  await phone.toggle();
  await wait(6000);
  expect(await rows()).toEqual([]);
});

test('what native heard is taken over when Bard is back, once', async () => {
  const at = Math.floor(Date.now() / SECOND) * SECOND;
  phone.page.heardThere = [{ book: BOOK, file: BOOK, fromMs: 60_000, toMs: 120_000, at, tookMs: 60_000, speed: 1 }];
  await phone.leave();
  await phone.comeBack();
  await wait(1000);
  expect(await rows()).toEqual([{ book: BOOK, way: 'L', from: 60, to: 120, at: at / SECOND, secs: 60, speed: 1 }]);
  expect(phone.page.heardThere).toEqual([]);
  await phone.leave();
  await phone.comeBack();
  await wait(1000);
  expect(await rows()).toHaveLength(1);
});

test('off the screen the page does not count what native does', async () => {
  await phone.toggle();
  await hears(0, 20);
  await phone.leave();
  await wait(60_000);
  await phone.comeBack();
  await wait(1000);
  const all = await rows();
  expect(all.reduce((sum, r) => sum + r.secs, 0)).toBeLessThan(30);
});

test('a book marked as finished is listed once', async () => {
  await phone.ctx.services.markFinished(BOOK, true);
  await rest();
  await phone.ctx.services.markFinished(BOOK, true);
  await rest();
  expect((await rows()).map((r) => r.way)).toEqual(['F']);
});

test('sleeping through some of it is noted, and Undo too', async () => {
  const place = (partOffsetMs: number) => ({ bookPositionMs: partOffsetMs, partFileId: 'f-tress', partOffsetMs });
  phone.ctx.stats.sleptThrough(BOOK, place(60_000), place(90_000), false);
  phone.ctx.stats.sleptThrough(BOOK, place(90_000), place(90_000), true);
  await rest();
  expect((await rows()).map((r) => [r.way, r.from, r.to])).toEqual([['N', 60, 90], ['U', 90, 90]]);
});

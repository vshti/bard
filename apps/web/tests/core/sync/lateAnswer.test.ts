/**
 * Plan 3.1 Task 4, fix round 1: an answer counts from the moment the user made
 * it. What is stored once Drive has answered, or has not, is no later listening.
 */
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { ProgressRecord } from '../../../src/core/sync/records';
import { BOOK, Drive, MIN, PROGRESS, START, THREE, at, device, real, savedAt, settle } from '../player/placeDevices';

const iso = (min: number) => new Date(START + min * MIN).toISOString();
const place = (min: number) => ({ partFileId: 'f1', partOffsetMs: min * MIN, bookPositionMs: min * MIN });
let drive: Drive;
beforeEach(() => {
  vi.useFakeTimers();
  drive = new Drive();
});
afterEach(() => vi.useRealTimers());

async function heardTo10(opts: Parameters<typeof device>[2] = {}) {
  at(0);
  const d = device(drive, 'phone', opts);
  await d.open(real(THREE));
  await d.hear(0, 10);
  return d;
}
/** The iPad was at f3@30, five minutes in. */
function ipad(): ProgressRecord {
  const theirs = { ...drive.record(), partFileId: 'f3', partOffsetMs: 30 * MIN, bookPositionMs: 150 * MIN, listenedAt: iso(5), updatedAt: iso(5), deviceId: 'ipad', deviceName: 'ipad' };
  drive.files.set(PROGRESS, { text: JSON.stringify(theirs), version: 'theirs' });
  return theirs;
}

test.each([undefined, iso(20)])('a choice keeps its time through a slow read (at: %s)', async (tap) => {
  const d = await heardTo10();
  at(20);
  let answer!: () => void;
  const slow = new Promise<void>((resolve) => (answer = resolve));
  const get = drive.get;
  drive.get = async (n) => (await slow, get(n));
  const done = d.sync.resolve(BOOK, place(3), { asked: {}, ...(tap ? { at: tap } : {}) });
  await settle();
  expect(d.local().listenedAt).toBe(iso(20));
  vi.setSystemTime(START + 45 * MIN);
  answer();
  await done;
  expect(savedAt(d.local())).toBe('f1@3');
  expect([d.local().listenedAt, drive.record().listenedAt]).toEqual([iso(20), iso(20)]);
});

test('a choice is later than a save that began before it and ended after it', async () => {
  const d = await heardTo10();
  at(20);
  await d.sync.save({ bookId: BOOK, ...place(11), speed: 1, finished: false });
  await d.sync.resolve(BOOK, place(3), { asked: {}, at: iso(19) });
  expect(savedAt(d.local())).toBe('f1@3');
  expect(Date.parse(d.local().listenedAt!)).toBe(START + 20 * MIN + 1);
});

test('"Stay here" too, and it is stored at the time of the tap', async () => {
  const d = await heardTo10();
  const theirs = ipad();
  at(30);
  const mine = d.local();
  const stored = await d.sync.answered(BOOK, mine, { version: 'theirs' }, { at: iso(29) });
  expect(stored).toMatchObject({ ...place(10), listenedAt: iso(29) });
  expect(theirs.deviceId).toBe('ipad');
});

test('"Resume there" with a hand-over: the chosen place is stored at once, not with the next save', async () => {
  const d = await heardTo10({ follow: false, owns: () => true });
  const theirs = ipad();
  at(30);
  const token = d.controller.decisionToken()!;
  const result = await d.sync.open(BOOK);
  if (result.kind !== 'other-device') throw new Error(result.kind);
  await d.controller.requestDecision(result, token);
  await d.answer(theirs);
  expect(d.local()).toMatchObject({ partFileId: 'f3', listenedAt: iso(5), deviceId: 'ipad' });
});

test('playing while Drive is asked: the place is recorded at the time it was heard', async () => {
  const d = await heardTo10({ owns: () => true });
  at(20);
  void d.controller.togglePlay();
  await vi.advanceTimersByTimeAsync(0);
  d.player.emit('playing');
  d.player.hear(0, 12);
  const open = d.sync.open.bind(d.sync);
  vi.spyOn(d.sync, 'open').mockImplementationOnce(async (id) => {
    const result = await open(id);
    vi.setSystemTime(START + 50 * MIN); // the page was stopped here
    return result;
  });
  const recorded = vi.spyOn(d.sync, 'resolve');
  ipad();
  await d.controller.recheck();
  for (const [, , opts] of recorded.mock.calls) expect(Date.parse(opts!.listenedAt!)).toBeLessThanOrEqual(START + 21 * MIN);
  expect(recorded).toHaveBeenCalled();
});

test('a choice made while an automatic answer reads Drive is not covered by that', async () => {
  const d = await heardTo10({ follow: false });
  const theirs = ipad();
  at(20);
  await d.sync.open(BOOK);
  let answer!: () => void;
  const slow = new Promise<void>((resolve) => (answer = resolve));
  const get = drive.get;
  drive.get = async (n) => (await slow, get(n));
  const adopting = d.sync.adopt(theirs).then(() => 'adopted', (e: Error) => e.name);
  await settle();
  const choosing = d.sync.resolve(BOOK, place(3), { asked: {} });
  answer();
  expect(await adopting).toBe('RemoteMovedError');
  await choosing;
  expect([savedAt(d.local()), savedAt(drive.record())]).toEqual(['f1@3', 'f1@3']);
});

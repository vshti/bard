/** A book marked as finished while two places are apart: whatever is chosen, or followed, it stays finished on both sides. */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { entryOf, type ProgressRecord } from '../../../src/core/sync/records';
import { Drive, MIN, PROGRESS, START, THREE, at, device, real, savedAt, settle } from './placeDevices';

const iso = (min: number) => new Date(START + min * MIN).toISOString();
let drive: Drive;
beforeEach(() => {
  vi.useFakeTimers();
  drive = new Drive();
});
afterEach(() => vi.useRealTimers());

/** This device is at f1@10; the iPad was at f3@30 later. */
async function apart(follow: boolean, markOffline: boolean, conflict = false) {
  at(0);
  const d = device(drive, 'pc', { follow });
  await d.open(real(THREE));
  await d.hear(0, 10);
  const mine = drive.record();
  if (markOffline) {
    d.net.offline = true;
    await d.controller.markFinished(true);
    await settle();
    d.net.offline = false;
  }
  const theirs: ProgressRecord = { ...mine, partFileId: 'f3', partOffsetMs: 30 * MIN, bookPositionMs: 150 * MIN, listenedAt: iso(50), updatedAt: iso(50), deviceId: 'ipad', deviceName: 'ipad' };
  if (conflict) theirs.pendingConflict = [entryOf(mine)];
  drive.files.set(PROGRESS, { text: JSON.stringify(theirs), version: 'theirs' });
  at(61);
  const again = device(drive, 'pc', { follow, kv: d.kv });
  await again.open(real(THREE));
  await settle();
  return again;
}
async function choose(d: Awaited<ReturnType<typeof apart>>, file: 'f1' | 'f3') {
  const q = d.asked()!;
  const places = q.kind === 'conflict' ? q.entries : [q.remote, q.local!];
  await d.answer(places.find((e) => e.partFileId === file)!);
  await settle();
}
async function goesOn(d: Awaited<ReturnType<typeof apart>>, where: string) {
  await d.controller.saveNow();
  await d.sync.flush();
  await settle();
  expect([d.asked(), savedAt(drive.record()), drive.record().finished, d.local().finished]).toEqual([null, where, true, true]);
}

describe('marked before the question', () => {
  for (const file of ['f1', 'f3'] as const) {
    test(`and ${file} is chosen`, async () => {
      const d = await apart(false, true);
      await choose(d, file);
      await goesOn(d, file === 'f1' ? 'f1@10' : 'f3@30');
    });
  }
  test('and the later place is followed', async () => {
    const d = await apart(true, true);
    expect(d.player.where()).toBe('f3@30');
    await goesOn(d, 'f3@30');
  });
});

for (const conflict of [false, true]) {
  describe(`marked while the question is up, ${conflict ? 'a conflict' : 'another device'}`, () => {
    for (const file of ['f1', 'f3'] as const) {
      test(`and ${file} is chosen`, async () => {
        const d = await apart(false, false, conflict);
        expect(d.asked()).not.toBeNull();
        await d.controller.markFinished(true);
        await choose(d, file);
        await goesOn(d, file === 'f1' ? 'f1@10' : 'f3@30');
      });
    }
  });
}

test('a mark that was sent long ago does not go over a newer one from the other device', async () => {
  at(0);
  const d = device(drive, 'pc', { follow: false });
  await d.open(real(THREE));
  await d.hear(0, 10);
  await d.controller.markFinished(true);
  await d.controller.markFinished(false);
  await d.sync.flush();
  await settle();
  const mine = drive.record();
  expect(mine.finished).toBe(false);
  const theirs: ProgressRecord = { ...mine, partFileId: 'f3', partOffsetMs: 30 * MIN, bookPositionMs: 150 * MIN, finished: true, listenedAt: iso(50), updatedAt: iso(50), deviceId: 'ipad', deviceName: 'ipad' };
  drive.files.set(PROGRESS, { text: JSON.stringify(theirs), version: 'theirs' });
  at(61);
  await d.controller.recheck();
  await settle();
  await choose(d, 'f3');
  await goesOn(d, 'f3@30');
});

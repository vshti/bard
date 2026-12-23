/**
 * Something decided before a wait is applied after it: an answer whose upload
 * is slow, a look, a seek. What was listened to meanwhile must stay. Web parts
 * only.
 */
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { entryOf, type ProgressRecord } from '../../../src/core/sync/records';
import { BOOK, Drive, MIN, PROGRESS, START, THREE, at, device, real, savedAt, settle } from './placeDevices';

const iso = (min: number) => new Date(START + min * MIN).toISOString();

/** Uploads can be slow. */
class SlowDrive extends Drive {
  private slow: Promise<void> | null = null;
  private end = () => {};
  hold() {
    this.slow = new Promise((resolve) => (this.end = resolve));
  }
  async land() {
    this.slow = null;
    this.end();
    await settle();
  }
  constructor() {
    super();
    const put = this.put;
    this.put = async (name, text) => {
      await this.slow;
      return put(name, text);
    };
  }
}

let drive: SlowDrive;
beforeEach(() => {
  vi.useFakeTimers();
  drive = new SlowDrive();
});
afterEach(() => vi.useRealTimers());

/** This device is at f1@10; the iPad was at f3@30 at minute 50. */
async function pc(follow: boolean, conflict: boolean) {
  at(0);
  const d = device(drive, 'pc', { follow });
  await d.open(real(THREE));
  await d.hear(0, 10);
  const place = { partFileId: 'f3', partOffsetMs: 30 * MIN, bookPositionMs: 150 * MIN };
  const theirs: ProgressRecord = { ...drive.record(), ...place, listenedAt: iso(50), updatedAt: iso(50), deviceId: 'ipad', deviceName: 'ipad' };
  if (conflict) Object.assign(theirs, { pendingConflict: [entryOf(d.local())], speed: 1.4 });
  drive.files.set(PROGRESS, { text: JSON.stringify(theirs), version: 'theirs' });
  at(61);
  return d;
}
/** Plays on to f1@30 and pauses; the upload under way ends only then. */
async function playOn(d: Awaited<ReturnType<typeof pc>>) {
  at(90);
  await d.hear(0, 30);
  expect(savedAt(d.local())).toBe('f1@30');
  await drive.land();
  await vi.advanceTimersByTimeAsync(1_000);
  await d.controller.saveNow();
  await d.sync.flush();
  await settle();
  expect([d.player.where(), savedAt(d.local()), savedAt(drive.record()), d.asked()]).toEqual(['f1@30', 'f1@30', 'f1@30', null]);
}

for (const conflict of [true, false]) {
  for (const follow of [true, false]) {
    test(`${conflict ? 'a conflict choice' : '"Stay here"'} with a slow upload, following ${follow ? 'on' : 'off'}, a second look, and playing on`, async () => {
      const d = await pc(follow, conflict);
      d.player.failLoad = true; // or following on answers by itself
      const first = d.controller.recheck();
      const second = d.controller.recheck();
      await first;
      const q = d.asked()!;
      d.player.failLoad = false;
      drive.hold();
      void d.answer(q.kind === 'conflict' ? q.entries.find((e) => e.partFileId === 'f1')! : q.local);
      await second;
      await settle();
      await d.controller.recheck();
      expect([d.player.where(), d.asked(), d.state().awaitingDecision]).toEqual(['f1@10', null, false]);
      expect(d.state().speed).toBe(conflict ? 1.4 : 1);
      await playOn(d);
    });
  }
}

test('Undo with a slow upload, a second look, and playing on', async () => {
  const d = await pc(true, false);
  await d.controller.recheck();
  expect(d.player.where()).toBe('f3@30');
  drive.hold();
  void d.controller.undoMove();
  await settle();
  void d.controller.recheck();
  await settle();
  expect([d.player.where(), d.state().awaitingDecision]).toEqual(['f1@10', false]);
  await playOn(d);
});

test('a tap at any moment of a look: the place chosen, never the one the look found before', async () => {
  for (const conflict of [false, true]) {
    for (const file of ['f1', 'f3']) {
      for (let n = 0; n < 80; n++) {
        drive = new SlowDrive();
        const d = await pc(true, conflict);
        d.player.failLoad = true;
        await d.controller.recheck();
        d.player.failLoad = false;
        const looking = d.controller.recheck();
        for (let i = 0; i < n; i++) await Promise.resolve();
        const now = d.asked();
        if (!now) break; // the audio loads now: following on has settled it by itself
        await d.answer((now.kind === 'conflict' ? now.entries : [now.local!, now.remote]).find((e) => e.partFileId === file)!);
        await looking;
        await settle();
        const where = file === 'f1' ? 'f1@10' : 'f3@30';
        expect([conflict, n, d.player.where(), d.asked(), d.state().awaitingDecision]).toEqual([conflict, n, where, null, false]);
      }
    }
  }
});

test('a tap on the old question while a look finds that the iPad listened on: that is not written over', async () => {
  for (let n = 0; n < 60; n++) {
    drive = new SlowDrive();
    const d = await pc(false, false);
    await d.controller.recheck();
    const q = d.asked()!;
    if (q.kind !== 'other-device') throw new Error(q.kind);
    const later = { ...drive.record(), partOffsetMs: 50 * MIN, bookPositionMs: 170 * MIN, listenedAt: iso(70), updatedAt: iso(70) };
    drive.files.set(PROGRESS, { text: JSON.stringify(later), version: 'later' });
    at(80);
    const looking = d.controller.recheck();
    for (let i = 0; i < n; i++) await Promise.resolve();
    if (d.asked() !== q) break; // the new question is up
    drive.hold();
    await d.answer(q.remote);
    await looking;
    at(90);
    if (!d.asked()) await d.hear(2, 35);
    await drive.land();
    await vi.advanceTimersByTimeAsync(1_000);
    const places = [drive.record(), ...(drive.record().pendingConflict ?? [])].map((e) => savedAt(e as ProgressRecord));
    expect([n, places.includes('f3@50')]).toEqual([n, true]);
  }
});

test.each([true, false])('a slow look from before the answer, following on: %s: the place chosen stays, and is not asked about again', async (follow) => {
  const d = await pc(follow, false);
  d.net.offline = true;
  d.player.failLoad = true;
  await d.controller.requestDecision((await askedOnline(d)) as never);
  d.player.failLoad = false;
  const q = d.asked();
  if (q?.kind !== 'other-device') throw new Error(`${q?.kind}`);
  const { open } = d.sync;
  let release!: () => void;
  vi.spyOn(d.sync, 'open').mockImplementationOnce(async (id) => {
    const found = await open.call(d.sync, id);
    await new Promise<void>((resolve) => (release = resolve));
    return found;
  });
  d.net.offline = false;
  const looking = d.controller.recheck();
  await settle();
  drive.hold(); // nothing in Drive tells the look that it is late
  await d.answer(q.local);
  release();
  await looking;
  await settle();
  expect([d.player.where(), savedAt(d.local()), d.asked()]).toEqual(['f1@10', 'f1@10', null]);
});

/** What a look finds, though Bard is offline again by the time it is acted on. */
async function askedOnline(d: Awaited<ReturnType<typeof pc>>) {
  d.net.offline = false;
  const found = await d.sync.open(BOOK);
  d.net.offline = true;
  return found;
}

test('a question found before the answer and asked after it: Drive is looked at again, and the book is not stopped', async () => {
  const d = await pc(false, false);
  const token = d.controller.decisionToken()!;
  const found = await d.sync.open(BOOK);
  if (found.kind !== 'other-device') throw new Error(found.kind);
  await d.controller.recheck();
  await d.answer((d.asked() as { remote: ProgressRecord }).remote);
  at(90);
  await d.hear(2, 50);
  await d.controller.requestDecision(found, token);
  await settle();
  expect([d.asked(), d.player.where(), savedAt(d.local())]).toEqual([null, 'f3@50', 'f3@50']);
});

test("another window's record, applied after the user moved on here", async () => {
  const d = await pc(false, false);
  const token = d.controller.decisionToken()!;
  const record = { ...d.local(), partOffsetMs: 5 * MIN, bookPositionMs: 5 * MIN };
  at(90);
  await d.hear(0, 30);
  await d.controller.choose({ ...record, record }, token);
  expect(d.player.where()).toBe('f1@30');
});

test('a slow seek that ends after the book moved to later listening: it stays there', async () => {
  const d = await pc(true, false);
  let sought!: () => void;
  vi.spyOn(d.player, 'seek').mockImplementationOnce(() => new Promise<void>((resolve) => (sought = resolve)));
  void d.controller.skip(5 * MIN);
  await d.controller.recheck();
  expect(d.player.where()).toBe('f3@30');
  sought();
  await settle();
  await d.controller.saveNow();
  expect([d.state().bookMs, savedAt(d.local())]).toEqual([150 * MIN, 'f3@30']);
});

/**
 * Plan 3.1: a place listened to natively comes back while the controller asks,
 * weighs or answers. Whatever the moment, it is where the book ends, or it is
 * among the places asked about.
 */
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { entryOf, type PendingOpenResult, type ProgressRecord } from '../../../src/core/sync/records';
import type { NativeReturn } from '../../../src/platform/capacitor/bridge';
import { BOOK, Drive, MIN, PROGRESS, START, THREE, at, device, real, savedAt, settle } from './placeDevices';

const iso = (min: number) => new Date(START + min * MIN).toISOString();
const place = (partFileId: string, min: number) => ({
  partFileId,
  partOffsetMs: min * MIN,
  bookPositionMs: (THREE.indexOf(partFileId) * 60 + min) * MIN,
});
const native = (heard: number): Pick<NativeReturn, 'bookId' | 'known' | 'kept'> => ({
  bookId: BOOK,
  known: null,
  kept: { ...place('f2', 20), speed: 1, finished: false, listenedAt: iso(heard), base: 'v1' },
});

let drive: Drive;
beforeEach(() => {
  vi.useFakeTimers();
  drive = new Drive();
});
afterEach(() => vi.useRealTimers());

/** The phone is at f1@10 (minute 0, v1); the iPad wrote f3@30 at minute 50. */
async function phone(follow: boolean) {
  at(0);
  const d = device(drive, 'phone', { follow });
  await d.open(real(THREE));
  await d.hear(0, 10);
  expect(savedAt(drive.record())).toBe('f1@10');
  expect(drive.files.get(PROGRESS)!.version).toBe('v1');
  const theirs: ProgressRecord = { ...drive.record(), ...place('f3', 30), listenedAt: iso(50), updatedAt: iso(50), deviceId: 'ipad', deviceName: 'ipad' };
  drive.files.set(PROGRESS, { text: JSON.stringify(theirs), version: 'theirs' });
  at(61);
  return d;
}
const turns = async (n: number) => {
  for (let i = 0; i < n; i++) await Promise.resolve();
};

test('at any moment of a look: the book goes on where the native part was', async () => {
  for (let n = 0; n < 160; n++) {
    drive = new Drive();
    const d = await phone(true);
    d.sync.setUploadGate(async () => false); // the native part still has the book
    const looking = d.controller.recheck();
    await turns(n);
    await d.sync.takeBack(native(60));
    d.sync.setUploadGate(null);
    await looking;
    await d.controller.recheck();
    await settle();
    expect([n, d.player.where(), savedAt(d.local())]).toEqual([n, 'f2@20', 'f2@20']);
  }
});

test('a look that waits behind a gate without an answer', async () => {
  const d = await phone(true);
  await d.sync.setFinished(BOOK, true); // something to send
  d.sync.setUploadGate(() => new Promise(() => {}));
  void d.sync.flush();
  const looking = d.controller.recheck();
  await vi.advanceTimersByTimeAsync(5_000);
  await d.sync.takeBack(native(60));
  d.sync.setUploadGate(null);
  await vi.advanceTimersByTimeAsync(60_000);
  await looking;
  expect([d.player.where(), savedAt(d.local())]).toEqual(['f2@20', 'f2@20']);
});

test('the iPad listened later still: the book moves there, and Undo is the native place', async () => {
  const d = await phone(true);
  d.sync.setUploadGate(async () => false);
  const looking = d.controller.recheck();
  await turns(12); // weighed, not answered yet
  await d.sync.takeBack(native(40));
  d.sync.setUploadGate(null);
  await looking;
  await settle();
  expect(d.player.where()).toBe('f3@30');
  expect(d.moved()?.previous && savedAt(d.moved()!.previous as never)).toBe('f2@20');
});

test('it comes back just after the book moved to the later place of the iPad, with a mark still to send: Undo goes to it', async () => {
  const d = await phone(true);
  d.sync.setUploadGate(async () => false);
  await d.sync.setFinished(BOOK, true);
  await d.controller.recheck();
  expect([d.player.where(), d.moved()?.deviceName]).toEqual(['f3@30', 'ipad']);
  await d.sync.takeBack(native(40));
  d.sync.setUploadGate(null);
  await d.sync.flush();
  await settle();
  expect(d.player.where()).toBe('f3@30');
  expect(d.moved()?.previous && savedAt(d.moved()!.previous as never)).toBe('f2@20');
});

test('it comes back after the book moved to the later place of the iPad: Undo goes to it', async () => {
  const d = await phone(true);
  await d.controller.recheck();
  expect([d.player.where(), savedAt(d.local())]).toEqual(['f3@30', 'f3@30']);
  d.sync.setUploadGate(async () => false); // or a flush asks first, in another way
  await d.sync.takeBack(native(40));
  await d.controller.recheck();
  await settle();
  expect(d.player.where()).toBe('f3@30');
  expect(d.moved()?.previous && savedAt(d.moved()!.previous as never)).toBe('f2@20');
});

test('the question that offered the native place is closed by a later look: Undo offers it', async () => {
  const d = await phone(true);
  await d.sync.takeBack(native(40));
  d.player.failLoad = true;
  await d.controller.recheck(); // the later place of the iPad is taken over, and does not load
  expect(shown(d.asked()).map((e) => savedAt(e as ProgressRecord)).sort()).toEqual(['f2@20', 'f3@30']);
  await d.controller.recheck(); // nor does it now: the question stays, or nothing could be played
  expect(shown(d.asked()).map((e) => savedAt(e as ProgressRecord)).sort()).toEqual(['f2@20', 'f3@30']);
  d.player.failLoad = false;
  await d.controller.recheck();
  expect([d.asked(), d.player.where()]).toEqual([null, 'f3@30']);
  expect(d.moved()?.previous && savedAt(d.moved()!.previous as never)).toBe('f2@20');
});

for (const there of [true, false]) {
  test(`${there ? '"Resume there"' : '"Stay here"'} on a question from before the return: asked again, with the native place`, async () => {
    const d = await phone(false);
    d.sync.setUploadGate(async () => false); // or a flush would ask again by itself
    await d.controller.recheck();
    const question = d.asked()!;
    if (question.kind !== 'other-device') throw new Error(question.kind);
    await d.sync.takeBack(native(60));
    await d.controller.choose(there ? question.remote : question.local!, d.controller.decisionToken()!);
    await settle();
    const again = d.asked();
    if (again?.kind !== 'other-device') throw new Error(`${again?.kind}`);
    expect([again.local!, again.remote].map(savedAt)).toEqual(['f2@20', 'f3@30']);
    expect(d.state().awaitingDecision).toBe(true);
    await d.controller.choose(again.local!, d.controller.decisionToken()!);
    await settle();
    expect([d.player.where(), d.asked()]).toEqual(['f2@20', null]);
  });
}

test('Undo of a move from before the return: the native place is not lost', async () => {
  const d = await phone(true);
  await d.controller.recheck();
  expect(d.player.where()).toBe('f3@30');
  await d.sync.takeBack({ ...native(60), kept: { ...native(60).kept!, base: 'theirs' } });
  await d.controller.undoMove();
  await d.controller.recheck();
  await settle();
  expect([d.player.where(), savedAt(d.local())]).toEqual(['f2@20', 'f2@20']);
});

test('a conflict answered elsewhere meanwhile: a look asks about what there is now', async () => {
  const d = await phone(false);
  const theirs = drive.record();
  const conflict = { ...theirs, pendingConflict: [entryOf(d.local())] };
  drive.files.set(PROGRESS, { text: JSON.stringify(conflict), version: 'conflict' });
  await d.controller.recheck();
  expect(d.asked()?.kind).toBe('conflict');
  drive.files.set(PROGRESS, { text: JSON.stringify(theirs), version: 'answered' });
  await d.sync.takeBack(native(60));
  await d.controller.recheck();
  const now = d.asked();
  expect(now?.kind === 'other-device' && [now.local!, now.remote].map(savedAt)).toEqual(['f2@20', 'f3@30']);
});

test('a conflict answered elsewhere, where the native part was too: an old question is not left up to be answered', async () => {
  const d = await phone(false);
  const theirs = drive.record();
  drive.files.set(PROGRESS, { text: JSON.stringify({ ...theirs, pendingConflict: [entryOf(d.local())] }), version: 'conflict' });
  await d.controller.recheck();
  drive.files.set(PROGRESS, { text: JSON.stringify({ ...theirs, ...place('f2', 20.2), listenedAt: iso(70), updatedAt: iso(70) }), version: 'answered' });
  await d.sync.takeBack(native(60));
  await d.controller.recheck();
  expect([d.asked(), d.player.where()]).toEqual([null, 'f2@20.2']);
});

const shown = (q: PendingOpenResult | null) => (q?.kind === 'conflict' ? q.entries : q ? [q.local!, q.remote] : []);

/** A question from before the return, on screen. With following on it shows because the audio did not load. */
async function questioned(follow: boolean, kind: PendingOpenResult['kind']) {
  const d = await phone(follow);
  if (kind === 'conflict') {
    drive.files.set(PROGRESS, { text: JSON.stringify({ ...drive.record(), pendingConflict: [entryOf(d.local())] }), version: 'conflict' });
  }
  d.player.failLoad = follow;
  await d.controller.recheck();
  d.player.failLoad = false;
  expect([d.asked()?.kind, shown(d.asked()).map((e) => savedAt(e as ProgressRecord)).sort()]).toEqual([kind, ['f1@10', 'f3@30']]);
  return d;
}

for (const follow of [false, true]) {
  for (const kind of ['other-device', 'conflict'] as const) {
    for (const tap of ['f1@10', 'f3@30']) {
      test(`offline, following ${follow ? 'on' : 'off'}, ${kind}: ${tap} tapped twice, and the native place was asked about`, async () => {
        const d = await questioned(follow, kind);
        await d.sync.takeBack(native(60));
        d.net.offline = true;
        const first = shown(d.asked()).find((e) => savedAt(e as ProgressRecord) === tap)!;
        await d.answer(first);
        await settle();
        const again = d.asked();
        expect(shown(again).map((e) => savedAt(e as ProgressRecord))).toContain('f2@20');
        expect([savedAt(d.local()), d.state().awaitingDecision]).toEqual(['f2@20', true]);
        // The same button again: "Stay here" is the native place now.
        const second = again?.kind === 'other-device' && tap === 'f1@10' ? again.local : shown(again).find((e) => savedAt(e as ProgressRecord) === tap)!;
        await d.answer(second);
        await settle();
        expect([d.asked(), d.player.where()]).toEqual([null, second === (again as { local?: unknown }).local ? 'f2@20' : tap]);
      });
    }
  }
}

test('offline, and the native part went on where the other device was: nothing is left to ask', async () => {
  const d = await questioned(false, 'other-device');
  await d.sync.takeBack({ ...native(60), kept: { ...native(60).kept!, ...place('f3', 30.2), base: 'theirs' } });
  d.net.offline = true;
  await d.controller.recheck();
  expect([d.asked(), d.player.where(), d.state().awaitingDecision]).toEqual([null, 'f3@30.2', false]);
});

test('a look of the app itself while offline does not make an old question a new one', async () => {
  const d = await questioned(false, 'other-device');
  await d.sync.takeBack(native(60));
  d.net.offline = true;
  await d.sync.open(BOOK); // as after a flush that found a conflict
  await d.answer(shown(d.asked())[0]!);
  await settle();
  expect(shown(d.asked()).map((e) => savedAt(e as ProgressRecord))).toEqual(['f2@20', 'f3@30']);
});

test('at any moment of a look: a tap on the old question never gives the native place away', async () => {
  for (const offline of [false, true]) {
    for (let n = 0; n < 60; n++) {
      drive = new Drive();
      const d = await questioned(false, 'other-device');
      const old = shown(d.asked());
      await d.sync.takeBack(native(60));
      d.net.offline = offline;
      const looking = d.controller.recheck();
      await turns(n);
      const before = d.asked();
      const back = shown(before).find((e) => savedAt(e as ProgressRecord) === 'f2@20');
      if (before) await d.answer(back ?? old[0]!);
      await looking;
      await settle();
      const kept = d.asked() ? shown(d.asked()).map((e) => savedAt(e as ProgressRecord)) : [d.player.where()];
      expect([offline, n, kept.includes('f2@20')]).toEqual([offline, n, true]);
    }
  }
});

test('at any moment of a look: Undo of a bar from before the return never gives the native place away', async () => {
  for (let n = 0; n < 160; n++) {
    drive = new Drive();
    const d = await phone(true);
    await d.controller.recheck();
    expect(d.player.where()).toBe('f3@30');
    await d.sync.takeBack({ ...native(60), kept: { ...native(60).kept!, base: 'theirs' } });
    const looking = d.controller.recheck();
    await turns(n);
    const there = d.player.where() === 'f2@20';
    if (there) break;
    await Promise.all([looking, d.controller.undoMove()]);
    await settle();
    expect([n, d.player.where()]).toEqual([n, 'f2@20']);
  }
});

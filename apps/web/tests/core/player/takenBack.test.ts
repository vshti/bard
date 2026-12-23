/**
 * Plan 3.1: a place listened to natively comes back while the controller asks,
 * weighs or answers. Whatever the moment, it is where the book ends, or it is
 * among the places asked about.
 */
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { entryOf, type ProgressRecord } from '../../../src/core/sync/records';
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

test.each([false, true])('a conflict answered elsewhere, where the native part was too, offline: %s: an old question is not left up to be answered', async (offline) => {
  const d = await phone(false);
  const theirs = drive.record();
  drive.files.set(PROGRESS, { text: JSON.stringify({ ...theirs, pendingConflict: [entryOf(d.local())] }), version: 'conflict' });
  await d.controller.recheck();
  drive.files.set(PROGRESS, { text: JSON.stringify({ ...theirs, ...place('f2', 20.2), listenedAt: iso(70), updatedAt: iso(70) }), version: 'answered' });
  d.sync.setUploadGate(async () => false);
  await d.sync.takeBack(native(60));
  d.net.offline = offline;
  await d.controller.recheck();
  if (offline) expect(d.asked()?.kind).toBe('conflict'); // nothing new is known
  else expect([d.asked(), d.player.where()]).toEqual([null, 'f2@20.2']);
});

// @vitest-environment jsdom
/**
 * Plan 1.1 Task 3 — sync safety (findings #6, #8, #9, #20).
 *
 * Two simulated devices share one FakeDrive. No code path may write a
 * position the user didn't reach, and a conflict, once recorded, stays
 * until the user resolves it.
 */
import { get } from 'svelte/store';
import { expect, it, vi } from 'vitest';
import { controllerState, library, openAndShow, openResult, streamingAvailable } from '../../src/ui/stores/app';
import { ASK, BOOK, bootDevice, newDevice, openPlain, remoteRecord, placeAt, totalMs } from './devices';
import { FakeDrive } from './fakeDrive';

/** B listens briefly, then A moves well ahead and syncs: B's next open must prompt. */
async function aMovesAheadOfB(drive: FakeDrive) {
  const a = newDevice('A');
  const b = newDevice('B');

  let app = await bootDevice(drive, b, ASK);
  await openPlain(app);
  const early = Math.round(totalMs() * 0.1);
  await app.ctx.controller.seekBook(early);
  await app.ctx.controller.saveNow();
  await app.ctx.sync.flush();

  app = await bootDevice(drive, a, ASK);
  await openPlain(app);
  const ahead = Math.round(totalMs() * 0.8);
  app.ctx.controller.setSpeed(1.6);
  await app.ctx.controller.seekBook(ahead);
  await app.ctx.controller.saveNow();
  await app.ctx.sync.flush();
  expect(remoteRecord(drive)!.bookPositionMs).toBe(ahead);

  return { a, b, early, ahead };
}

it('B launches after A moved on → opening the book shows the other-device prompt', async () => {
  const drive = new FakeDrive();
  const { b, ahead } = await aMovesAheadOfB(drive);
  const app = await bootDevice(drive, b, ASK);
  const result = await app.ctx.openBook(get(library).books[BOOK]!);
  expect(result.kind).toBe('other-device');
  if (result.kind === 'other-device') expect(result.remote.bookPositionMs).toBe(ahead);
});

it('unanswered other-device prompt never writes a position', async () => {
  const drive = new FakeDrive();
  const { b, ahead } = await aMovesAheadOfB(drive);
  const app = await bootDevice(drive, b, ASK);
  const result = await app.ctx.openBook(get(library).books[BOOK]!);
  expect(result.kind).toBe('other-device');
  expect(get(controllerState)!.awaitingDecision).toBe(true);

  // Play is refused and nothing is saved while the prompt is unanswered…
  await app.ctx.controller.togglePlay();
  expect(app.player.calls).not.toContain('play');
  await app.ctx.controller.saveNow();
  // …and opening another book discards the pending open without saving it.
  const other = Object.values(get(library).books).find((bk) => bk.id !== BOOK)!;
  await app.ctx.openBook(other).catch(() => undefined);
  await app.ctx.sync.flush();

  const rec = remoteRecord(drive)!;
  expect(rec.bookPositionMs).toBe(ahead);
  expect(rec.deviceName).not.toBe('B');
});

it('Resume there applies the remote record, speed included', async () => {
  const drive = new FakeDrive();
  const { b, ahead } = await aMovesAheadOfB(drive);
  const app = await bootDevice(drive, b, ASK);
  const result = await app.ctx.openBook(get(library).books[BOOK]!);
  if (result.kind !== 'other-device') throw new Error(`expected other-device, got ${result.kind}`);

  await app.ctx.controller.choose(result.remote);
  const s = get(controllerState)!;
  expect(s.awaitingDecision).toBe(false);
  expect(s.speed).toBe(1.6);
  expect(s.bookMs).toBe(ahead);
  await app.ctx.controller.saveNow();
  await app.ctx.sync.flush();
  expect(remoteRecord(drive)!.speed).toBe(1.6);
});

it('offline listening on B then online creates pendingConflict, and B keeps it until resolved', async () => {
  const drive = new FakeDrive();
  const a = newDevice('A');
  const b = newDevice('B');

  // A starts the book; B picks it up from A.
  let app = await bootDevice(drive, a, ASK);
  await openPlain(app);
  const total = totalMs();
  await app.ctx.controller.seekBook(Math.round(total * 0.1));
  await app.ctx.controller.saveNow();
  await app.ctx.sync.flush();

  app = await bootDevice(drive, b, ASK);
  await openPlain(app);
  // B goes offline and listens further; the write waits in B's queue.
  drive.offline = true;
  const bPos = Math.round(total * 0.5);
  await app.ctx.controller.seekBook(bPos);
  await app.ctx.controller.saveNow();
  await app.ctx.sync.flush();
  drive.offline = false;

  // Meanwhile A listens elsewhere and syncs.
  app = await bootDevice(drive, a, ASK);
  await openPlain(app);
  const aPos = Math.round(total * 0.8);
  await app.ctx.controller.seekBook(aPos);
  await app.ctx.controller.saveNow();
  await app.ctx.sync.flush();

  // B comes back online: its flush records the conflict instead of overwriting.
  app = await bootDevice(drive, b, ASK);
  await app.ctx.sync.flush();
  let rec = remoteRecord(drive)!;
  expect(rec.bookPositionMs).toBe(aPos);
  expect(rec.pendingConflict?.map((e) => e.bookPositionMs)).toEqual([bPos]);

  // B's later saves (a stray tick) must neither drop the conflict nor overwrite A.
  await app.ctx.sync.save({
    bookId: BOOK,
    partFileId: rec.partFileId,
    partOffsetMs: bPos + 5000,
    bookPositionMs: bPos + 5000,
    speed: 1,
    finished: false,
  });
  await app.ctx.sync.flush();
  rec = remoteRecord(drive)!;
  expect(rec.bookPositionMs).toBe(aPos);
  expect(rec.pendingConflict?.length).toBe(1);

  // Opening shows the conflict, newest first; choosing an entry resolves it everywhere.
  const result = await app.ctx.openBook(get(library).books[BOOK]!);
  if (result.kind !== 'conflict') throw new Error(`expected conflict, got ${result.kind}`);
  expect(result.entries.map((e) => e.bookPositionMs)).toEqual([aPos, bPos]);
  await app.ctx.sync.resolve(BOOK, result.entries[1]);
  await app.ctx.controller.choose({ ...result.record, ...result.entries[1] });
  rec = remoteRecord(drive)!;
  expect(rec.bookPositionMs).toBe(bPos);
  expect(rec.pendingConflict).toBeUndefined();
});

it('a conflict recorded while the book is open here raises the prompt and stops saving', async () => {
  const drive = new FakeDrive();
  const b = newDevice('B');
  const app = await bootDevice(drive, b, ASK);
  await openPlain(app);
  const total = totalMs();
  await app.ctx.controller.seekBook(Math.round(total * 0.1));
  await app.ctx.controller.saveNow();
  await app.ctx.sync.flush();

  // B drops offline mid-session and keeps listening.
  drive.offline = true;
  const bPos = Math.round(total * 0.4);
  await app.ctx.controller.seekBook(bPos);
  await app.ctx.controller.saveNow();
  drive.offline = false;

  // Meanwhile another device writes a newer position.
  const theirs = { ...remoteRecord(drive)!, bookPositionMs: Math.round(total * 0.9), deviceId: 'dev-a', deviceName: 'A', updatedAt: new Date(Date.now() + 60_000).toISOString() };
  drive.writeAppData(`progress/${BOOK}.json`, JSON.stringify(theirs));

  await app.ctx.sync.flush();
  await vi.waitFor(() => expect(get(openResult)?.kind).toBe('conflict'));
  expect(get(controllerState)!.awaitingDecision).toBe(true);
  await app.ctx.controller.togglePlay();
  expect(app.player.calls).not.toContain('play');
});

it('openAndShow (cover grid and Continue hero) raises the prompt for an other-device result', async () => {
  const drive = new FakeDrive();
  const app = await bootDevice(drive, newDevice('B'), ASK);
  await openPlain(app);
  await app.ctx.controller.saveNow();
  await app.ctx.sync.flush();
  const theirs = { ...remoteRecord(drive)!, ...placeAt(Math.round(totalMs() * 0.7)), deviceId: 'dev-a', deviceName: 'A', updatedAt: new Date(Date.now() + 60_000).toISOString() };
  drive.writeAppData(`progress/${BOOK}.json`, JSON.stringify(theirs));
  openResult.set(null);
  location.hash = '#/';

  await openAndShow(get(library).books[BOOK]!);
  expect(get(openResult)?.kind).toBe('other-device');
  expect(location.hash).toBe('#/player');
});

it('openAndShow stays put when streaming is unavailable', async () => {
  const drive = new FakeDrive();
  await bootDevice(drive, newDevice('A'), ASK);
  streamingAvailable.set(false);
  location.hash = '#/library';
  try {
    await openAndShow(get(library).books[BOOK]!);
    expect(location.hash).toBe('#/library');
  } finally {
    streamingAvailable.set(true);
  }
});
